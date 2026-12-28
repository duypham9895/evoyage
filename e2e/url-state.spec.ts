import { test, expect } from 'playwright/test';
import { mockAPIs, waitForAppReady, switchToTab } from './helpers/app';

test.describe('F10: URL State — Share Link Restoration', () => {
  test.beforeEach(async ({ page }) => {
    await mockAPIs(page);
  });

  test('restores trip state from URL parameters', async ({ page, isMobile }) => {
    // Step 2: Navigate to /plan with URL parameters
    await page.goto('/plan?start=Ho+Chi+Minh+City&end=Da+Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&vid=vf8-plus');
    await waitForAppReady(page);

    // Switch to the route form tab to see inputs
    // Desktop: "Plan Trip" | Mobile: "Route" (locations are on Route tab)
    await switchToTab(page, isMobile ? 'Route' : 'Plan Trip');

    // Step 3: Verify form auto-filled — start location (combobox named by its visible label)
    const startInput = page.getByRole('combobox', { name: /^(Điểm đi|Starting point)$/ });
    await expect(startInput).toHaveValue(/Ho Chi Minh|HCM|Hồ Chí Minh/i, { timeout: 5_000 });

    // Verify end location
    const endInput = page.getByRole('combobox', { name: /^(Điểm đến|Destination)$/ });
    await expect(endInput).toHaveValue(/Da Lat|Đà Lạt/i, { timeout: 5_000 });

    // Wait for useUrlState's 300ms debounce to rewrite normalized 6-decimal coordinates
    await expect.poll(() => page.url()).toContain('slat=10.776900');
    expect(page.url()).toContain('slng=106.700900');
    expect(page.url()).toContain('elat=11.940400');
    expect(page.url()).toContain('elng=108.458300');
    expect(page.url()).toContain('vid=vf8-plus');

    const planButton = page.locator(
      'button:has-text("Calculate route"), button:has-text("Tính lộ trình"), button:has-text("Plan this trip"), button:has-text("Xem lịch trình")',
    );
    await expect(planButton).toBeEnabled({ timeout: 5_000 });

    // On mobile, vehicle info may be on Vehicle tab
    if (isMobile) {
      await switchToTab(page, 'Vehicle');
    }
    await expect(page.getByRole('button', { name: /VF 8/, pressed: true }).first()).toBeVisible({ timeout: 5_000 });
  });

  test('short URL redirect resolves correctly', async ({ page, browserName, isMobile }) => {
    // WebKit doesn't support route.fulfill with redirect status codes
    // Use route.fulfill with 200 + meta refresh as a cross-browser alternative
    await page.route('**/s/aBcD1e2', (route) => {
      const redirectUrl = '/plan?start=Ho+Chi+Minh+City&end=Da+Lat&slat=10.7769&slng=106.7009&elat=11.9404&elng=108.4583&vid=vf8-plus';
      if (browserName === 'webkit') {
        // Serve HTML that redirects via meta refresh + JS
        return route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: `<html><head><meta http-equiv="refresh" content="0;url=${redirectUrl}"><script>window.location.replace("${redirectUrl}")</script></head></html>`,
        });
      }
      return route.fulfill({
        status: 307,
        headers: { Location: redirectUrl },
      });
    });

    // Navigate to short URL
    await page.goto('/s/aBcD1e2');

    // Verify redirect happened and trip state was restored
    await page.waitForURL('**/plan**', { timeout: 10_000 });
    await waitForAppReady(page);
    await switchToTab(page, isMobile ? 'Route' : 'Plan Trip');
    const startInput = page.getByRole('combobox', { name: /^(Điểm đi|Starting point)$/ });
    await expect(startInput).toHaveValue(/Ho Chi Minh/i, { timeout: 5_000 });
    const endInput = page.getByRole('combobox', { name: /^(Điểm đến|Destination)$/ });
    await expect(endInput).toHaveValue(/Da Lat/i, { timeout: 5_000 });
    await expect.poll(() => page.url()).toContain('slat=10.776900');
    expect(page.url()).toContain('slng=106.700900');
    expect(page.url()).toContain('elat=11.940400');
    expect(page.url()).toContain('elng=108.458300');
    expect(page.url()).toContain('vid=vf8-plus');
    const planButton = page.locator(
      'button:has-text("Calculate route"), button:has-text("Tính lộ trình"), button:has-text("Plan this trip"), button:has-text("Xem lịch trình")',
    );
    await expect(planButton).toBeEnabled({ timeout: 5_000 });
    if (isMobile) {
      await switchToTab(page, 'Vehicle');
    }
    await expect(page.getByRole('button', { name: /VF 8/, pressed: true }).first()).toBeVisible({ timeout: 5_000 });
  });
});
