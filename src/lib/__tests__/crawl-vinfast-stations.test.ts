/**
 * Regression tests for scripts/crawl-vinfast-stations.ts (daily VinFast crawl).
 *
 * The script runs main() on import and exports nothing, so these tests drive
 * the whole crawl with only its external I/O mocked: Prisma (DB), Playwright
 * (browser), the CDN locator fetch (network) and node:fs (stats file). The
 * assertions read what the crawl tried to write to the DB.
 *
 * Lives under src/lib/__tests__ because vitest.config.ts only includes
 * src/**\/*.test.ts; a colocated scripts/*.test.ts would never run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VinfastLocatorRaw } from '@/lib/station/vinfast-api-client';

interface ExistingRow {
  readonly id: string;
  readonly ocmId: string;
  readonly entityId: string;
}

const state = vi.hoisted(() => ({
  feed: [] as unknown[],
  existing: [] as unknown[],
  rawCalls: [] as { sql: string; params: unknown[] }[],
  updateManyCalls: [] as unknown[],
  deleteManyCalls: [] as unknown[],
  taggedRawCalls: [] as unknown[],
  onDisconnect: () => {},
}));

vi.mock('@prisma/client', () => ({
  PrismaClient: class {
    chargingStation = {
      findMany: async () => state.existing,
      updateMany: async (args: unknown) => {
        state.updateManyCalls.push(args);
        return { count: 0 };
      },
      deleteMany: async (args: unknown) => {
        state.deleteManyCalls.push(args);
        return { count: 0 };
      },
    };
    $executeRawUnsafe = async (sql: string, ...params: unknown[]) => {
      state.rawCalls.push({ sql, params });
      return 0;
    };
    $executeRaw = async (...args: unknown[]) => {
      state.taggedRawCalls.push(args);
      return 0;
    };
    $disconnect = async () => {
      state.onDisconnect();
    };
  },
}));

vi.mock('playwright', () => ({
  chromium: {
    launch: async () => ({
      newContext: async () => ({
        addInitScript: async () => {},
        newPage: async () => ({}),
        request: { get: async () => ({}) },
      }),
      close: async () => {},
    }),
  },
}));

vi.mock('@/lib/station/vinfast-cdn-locators', () => ({
  fetchVinfastCarChargingStationsFromCdn: async () => state.feed,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, existsSync: () => false, writeFileSync: () => {} };
});

const SPEC_COLS = ['maxPowerKw', 'portCount', 'chargerTypes', 'connectorTypes'] as const;

// Placeholder coordinate the VinFast feed sends for ~108 out-of-region rows (prod, 2026-11-01).
const PLACEHOLDER_LAT = '10.773106';
const PLACEHOLDER_LNG = '106.694794';

function row(storeId: string, overrides: Partial<VinfastLocatorRaw> = {}): VinfastLocatorRaw {
  return {
    bundle: 'charging_station',
    entity_id: `e-${storeId}`,
    store_id: storeId,
    code: `vfc_${storeId}`,
    name: `Station ${storeId}`,
    address: 'Quận 1, Hồ Chí Minh',
    lat: '10.780000',
    lng: '106.700000',
    hotline: '1900232389',
    province_id: '5072',
    category_name: 'Trạm sạc ô tô điện',
    category_slug: 'car_charging_station',
    marker_icon: '',
    charging_status: 'ACTIVE',
    ...overrides,
  };
}

async function runCrawl(feed: VinfastLocatorRaw[], existing: ExistingRow[] = []): Promise<void> {
  state.feed = feed;
  state.existing = existing;
  const done = new Promise<void>((resolve) => {
    state.onDisconnect = resolve;
  });
  vi.resetModules();
  await import('../../../scripts/crawl-vinfast-stations');
  await done;
  // A crashed crawl must not count as "bug reproduced" inside an it.fails.
  if (exitSpy.mock.calls.length > 0) throw new Error('HARNESS: crawl exited non-zero');
}

type StoredRow = Record<string, unknown>;

/**
 * Reads the bulk upsert the crawl sent. Rows are keyed by column name, parsed
 * from the INSERT column list, so a fix that adds, drops or reorders INSERT
 * columns cannot shift values onto the wrong column. A column the INSERT no
 * longer writes reads as undefined.
 */
function stationUpsert(): { sql: string; rows: StoredRow[] } {
  const call = state.rawCalls.find((c) => c.sql.includes('INSERT INTO "ChargingStation"'));
  if (!call) throw new Error('crawl made no ChargingStation upsert');
  const header = /INSERT INTO "ChargingStation"\s*\(([^)]*)\)/.exec(call.sql);
  if (!header) throw new Error('HARNESS: could not parse the INSERT column list');
  const cols = [...header[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (call.params.length % cols.length !== 0) {
    throw new Error(`HARNESS: ${call.params.length} params do not split into rows of ${cols.length} columns`);
  }
  const rows: StoredRow[] = [];
  for (let i = 0; i < call.params.length; i += cols.length) {
    rows.push(Object.fromEntries(cols.map((c, j) => [c, call.params[i + j]])));
  }
  return { sql: call.sql, rows };
}

/** The `DO UPDATE SET` assignment for `col`, with SQL comments stripped; undefined if the column is not updated. */
function updateAssignment(sql: string, col: string): string | undefined {
  const at = sql.indexOf('DO UPDATE SET');
  if (at < 0) throw new Error('HARNESS: upsert has no DO UPDATE SET clause');
  const setClause = sql.slice(at + 'DO UPDATE SET'.length).replace(/--[^\n]*/g, '');
  // An assignment runs from `"col" =` to the next top-level `"other" =` or the end.
  const m = new RegExp(`(?:^|,)\\s*"${col}"\\s*=\\s*([\\s\\S]*?)\\s*(?=,\\s*"[^"]+"\\s*=|$)`).exec(setClause);
  return m?.[1];
}

let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state.rawCalls = [];
  state.updateManyCalls = [];
  state.deleteManyCalls = [];
  state.taggedRawCalls = [];
  vi.stubEnv('DATABASE_URL', 'postgresql://u:p@127.0.0.1:5432/test');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('crawl-vinfast-stations: harness sanity (passes today)', () => {
  it('upserts every in-feed station and exits cleanly', async () => {
    await runCrawl([row('C.HCM0001'), row('C.HCM0002')]);

    const ocmIds = stationUpsert().rows.map((r) => r.ocmId);
    expect(ocmIds).toEqual(['vinfast-C.HCM0001', 'vinfast-C.HCM0002']);
  });
});

describe('crawl-vinfast-stations: charger specs', () => {
  // Regression (p2-station-data-integrity, #211): unenriched locator rows carry no power/port data, so insert unknown sentinels (0 / '[]') instead of fabricated 150 kW / 4 ports.
  it('does not store a fabricated 150 kW / 4-port spec for a station whose feed row has no power data', async () => {
    await runCrawl([row('C.NQ0001', { name: 'Nhượng Quyền Bãi đỗ xe tư nhân' })]);

    const [stored] = stationUpsert().rows;
    expect(stored.maxPowerKw).toBe(0);
    expect(stored.portCount).toBe(0);
    expect(stored.chargerTypes).toBe('[]');
    expect(stored.connectorTypes).toBe('[]');
  });

  // Regression (p2-station-data-integrity Finding 1): ON CONFLICT used to assign EXCLUDED power/port/connector values, so each daily crawl wiped enriched specs.
  it('does not overwrite existing maxPowerKw / portCount / chargerTypes / connectorTypes on an existing station', async () => {
    await runCrawl([row('C.HCM0001')], [{ id: 'db-1', ocmId: 'vinfast-C.HCM0001', entityId: 'e-C.HCM0001' }]);

    // Any assignment that lets the crawl's own value win replaces whatever the
    // DB held (e.g. real specs from scripts/enrich-vinfast-detail.ts). Each
    // column passes only if the existing value provably survives:
    //  - the column is not in DO UPDATE SET at all, or
    //  - it is `COALESCE(EXCLUDED."col", "ChargingStation"."col")` AND the crawl
    //    inserts NULL for it (COALESCE keeps the old value only on NULL, so with
    //    a sentinel such as 0 it would still overwrite), or
    //  - it is a sentinel guard `CASE WHEN EXCLUDED."col" = <sentinel> THEN
    //    "ChargingStation"."col" ...` whose <sentinel> literal equals the value
    //    the crawl inserts. If you guard another way, extend this check; do not
    //    loosen it.
    const { sql, rows } = stationUpsert();
    const [inserted] = rows;
    const preserved = SPEC_COLS.filter((col) => {
      const expr = updateAssignment(sql, col);
      if (expr === undefined) return true;
      const existing = `"ChargingStation"."${col}"`;
      const flat = expr.replace(/\s+/g, ' ');
      if (flat === `COALESCE(EXCLUDED."${col}", ${existing})`) return inserted[col] === null;
      const guard = new RegExp(`^CASE WHEN EXCLUDED\\."${col}" = '?([^' ]*?)'?(?:::\\w+)? THEN ${existing.replace(/[."]/g, '\\$&')} `).exec(flat);
      return guard !== null && inserted[col] !== null && guard[1] === String(inserted[col]);
    });
    expect(preserved).toEqual([...SPEC_COLS]);
  });
});

describe('crawl-vinfast-stations: coordinate validation', () => {
  // Regression (p2-station-data-integrity Finding 2): feed rows with Hanoi/Da Nang addresses share one placeholder coordinate in HCM District 1 and used to be stored as-is.
  it('does not upsert out-of-region stations stacked on the feed placeholder coordinate', async () => {
    const real = [row('C.HCM0001'), row('C.HCM0002', { lat: '10.790000', lng: '106.710000' })];
    // Same shape as prod: many distinct Hanoi stations (province_id 2483), all
    // at one HCM coordinate. Any of the detection signals in the fix direction
    // (known placeholder, coordinate shared by many rows, lat vs province_id
    // mismatch) catches these.
    const stacked = Array.from({ length: 10 }, (_, i) =>
      row(`C.HNO70${String(i).padStart(2, '0')}`, {
        name: `NQ Tư nhân ${i}`,
        address: 'Thanh Xuân, Hà Nội',
        province_id: '2483',
        lat: PLACEHOLDER_LAT,
        lng: PLACEHOLDER_LNG,
      }),
    );

    await runCrawl([...real, ...stacked]);

    const atPlaceholder = stationUpsert().rows.filter(
      (r) => r.latitude === Number(PLACEHOLDER_LAT) && r.longitude === Number(PLACEHOLDER_LNG),
    );
    expect(atPlaceholder).toEqual([]);
  });
});

describe('crawl-vinfast-stations: retiring stations that left the feed', () => {
  // Regression (p2-station-data-integrity, #212): absent VinFast stations past the grace window are marked OUTOFSERVICE after the plausibility check passes.
  it('issues a retirement write for an existing VinFast station that is absent from a plausible feed', async () => {
    await runCrawl(
      [row('C.HCM0001'), row('C.HCM0002')],
      [
        { id: 'db-1', ocmId: 'vinfast-C.HCM0001', entityId: 'e-C.HCM0001' },
        { id: 'db-2', ocmId: 'vinfast-C.HCM0002', entityId: 'e-C.HCM0002' },
        { id: 'db-ghost', ocmId: 'vinfast-C.KHO0092', entityId: 'e-C.KHO0092' },
      ],
    );

    expect(state.updateManyCalls).toHaveLength(1);
    const call = state.updateManyCalls[0] as {
      where: { id: { in: string[] }; provider: string; scrapedAt: { lt: Date } };
      data: { chargingStatus: string };
    };
    expect(call.where.id.in).toEqual(['db-ghost']);
    expect(call.where.provider).toBe('VinFast');
    expect(call.where.scrapedAt.lt).toBeInstanceOf(Date);
    const ageMs = Date.now() - call.where.scrapedAt.lt.getTime();
    expect(ageMs).toBeGreaterThanOrEqual(3 * 86_400_000 - 5_000);
    expect(ageMs).toBeLessThanOrEqual(3 * 86_400_000 + 5_000);
    expect(call.data).toEqual({ chargingStatus: 'OUTOFSERVICE' });
  });

  it('does not retire absent stations when the feed is empty or fails plausibility', async () => {
    await expect(
      runCrawl(
        [],
        [{ id: 'db-ghost', ocmId: 'vinfast-C.KHO0092', entityId: 'e-C.KHO0092' }],
      ),
    ).rejects.toThrow(/HARNESS: crawl exited non-zero/);
    expect(state.updateManyCalls).toEqual([]);
  });
});
