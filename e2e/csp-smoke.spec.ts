/**
 * CSP smoke regression test — catches the F6 class of bug from the
 * 2026-05-24 Phase 4 QA:
 *
 *   - Middleware imports Node-only APIs (e.g. node:crypto) that crash on
 *     Edge Runtime in production.
 *   - Statically-generated pages don't get the middleware-set nonce, so
 *     Next.js framework chunks load without nonces and `strict-dynamic`
 *     CSP blocks them all.
 *
 * Both shipped past 1300+ vitest cases and were only caught by an
 * in-browser console-error check. This test makes that check part of CI.
 */
import { expect, test, type Page, type ConsoleMessage } from 'playwright/test';
import { mockAPIs, waitForAppReady } from './helpers/app';

interface ConsoleFinding {
  readonly route: string;
  readonly text: string;
}

function collectConsoleErrors(page: Page, route: string, sink: ConsoleFinding[]): void {
  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // CSP violations carry the phrase "Content Security Policy"; Next.js
    // chunk-load failures phrase it as "violates the following Content
    // Security Policy directive". Either way, the substring `Content Security`
    // is the load-bearing one.
    if (text.includes('Content Security')) {
      sink.push({ route, text });
    }
  });
  page.on('pageerror', (err) => {
    // Surfacing page errors (e.g. middleware crashes that leak into the
    // HTML) is also valuable for catching the F6 class.
    if (err.message.includes('Content Security')) {
      sink.push({ route, text: err.message });
    }
  });
}

test.describe('CSP smoke — pages render without violations', () => {
  test('/ landing page', async ({ page }) => {
    const findings: ConsoleFinding[] = [];
    collectConsoleErrors(page, '/', findings);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    expect(findings, `CSP violations on /: ${JSON.stringify(findings, null, 2)}`).toEqual([]);
  });

  test('/plan with OSM map mode', async ({ page }) => {
    const findings: ConsoleFinding[] = [];
    collectConsoleErrors(page, '/plan?map=osm', findings);
    await mockAPIs(page);
    await page.goto('/plan?map=osm');
    // Give client components + Leaflet a beat to mount + load their chunks.
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2000);
    expect(findings, `CSP violations on /plan (OSM): ${JSON.stringify(findings, null, 2)}`).toEqual([]);
  });

  test('/plan with requested Mapbox map mode', async ({ page }) => {
    const findings: ConsoleFinding[] = [];
    collectConsoleErrors(page, '/plan?map=mapbox', findings);
    const mapboxRequests: string[] = [];
    // A tokenless build must actually render the OSM fallback instead of
    // just avoiding a thrown exception in an uninitialized map.
    const tokenless = !process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim().startsWith('pk.');
    await mockAPIs(page);
    if (tokenless) {
      await page.route('https://*.mapbox.com/**', (route) => {
        mapboxRequests.push(new URL(route.request().url()).hostname);
        return route.abort();
      });
    }
    const styleResponse = tokenless ? undefined : page.waitForResponse((response) => (
      response.url().includes('api.mapbox.com/styles/v1/mapbox/dark-v11') && response.status() === 200
    ));
    await page.goto('/plan?map=mapbox');
    await waitForAppReady(page);
    if (tokenless) {
      await expect(page.locator('.leaflet-container')).toBeVisible();
      await expect(page.locator('.mapboxgl-map')).toHaveCount(0);
      expect(mapboxRequests, 'Tokenless map must not call Mapbox').toEqual([]);
    } else {
      // Prove the intended Mapbox path is actually initialized by the fixture,
      // rather than silently falling back to Leaflet or accepting a 403.
      const response = await styleResponse;
      expect((await response?.json())?.name).toBe('eVoyage E2E fixture');
      await expect(page.locator('.mapboxgl-canvas')).toBeVisible();
    }
    expect(findings, `CSP violations on /plan (requested Mapbox): ${JSON.stringify(findings, null, 2)}`).toEqual([]);
  });
});

test.describe('CSP smoke — required security headers', () => {
  test('every response carries CSP + HSTS + frame-options + content-type-options', async ({ request }) => {
    const res = await request.get('/');
    expect(res.status()).toBe(200);

    const headers = res.headers();
    // Header keys are lowercased by Playwright's request API.
    expect(headers['content-security-policy'], 'CSP header missing').toBeDefined();
    expect(headers['content-security-policy']).toMatch(/script-src .*'nonce-[^']+'/);
    // Issue #93: mapbox-gl 3.33 compiles WASM (RTL text, draco, meshopt) and
    // needs 'wasm-unsafe-eval' in script-src, or that compile step is CSP-blocked.
    expect(headers['content-security-policy']).toMatch(/script-src [^;]*'wasm-unsafe-eval'/);
    expect(headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    // F5 / D.8b: hardenings that should be in the CSP
    expect(headers['content-security-policy']).toContain("object-src 'none'");
    expect(headers['content-security-policy']).toContain("form-action 'self'");
    expect(headers['content-security-policy']).toContain("base-uri 'self'");
  });

  test('/plan allows compiling WebAssembly (issue #93)', async ({ page }) => {
    // Minimal valid WASM module (header + version, no sections). Instantiating
    // it in-page is independent of the Mapbox token or any real .wasm asset —
    // it only proves the CSP lets the browser compile WASM at all.
    await mockAPIs(page);
    await page.goto('/plan');
    const result = await page.evaluate(async () => {
      try {
        const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
        await WebAssembly.instantiate(bytes);
        return { ok: true, error: null };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    expect(result.ok, `WebAssembly.instantiate failed: ${result.error}`).toBe(true);
  });

  test('admin routes are noindex even on auth-failure responses', async ({ request }) => {
    const res = await request.get('/admin/feedback', { failOnStatusCode: false });
    expect(res.status()).toBe(401);
    const headers = res.headers();
    expect(headers['x-robots-tag']).toContain('noindex');
    expect(headers['www-authenticate']).toContain('Basic');
  });
});
