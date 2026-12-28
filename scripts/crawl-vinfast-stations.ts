/**
 * Crawl VinFast charging stations from vinfastauto.com using Playwright.
 *
 * Uses a real Chromium browser to navigate the locator page (solving any
 * Cloudflare JS challenges), then reads the CDN locator file set through the
 * same browser context, which carries the Cloudflare clearance cookie.
 *
 * Runs on the Ubuntu image pinned in crawl-stations.yml.
 *
 * Run: npx tsx scripts/crawl-vinfast-stations.ts
 */
import { createPrismaClient } from '../src/lib/prisma';
import { chromium } from 'playwright';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VINFAST_BROWSER_USER_AGENT } from '../src/lib/station/vinfast-browser-client';
import { fetchVinfastCarChargingStationsFromCdn } from '../src/lib/station/vinfast-cdn-locators';
import {
  markExistingOutOfService,
  partitionOutOfService,
} from '../src/lib/station/partition-out-of-service';
import { assertPlausibleStationCount } from '../src/lib/station/station-count-plausibility';
import { hasEnoughStatusCoverage } from '../src/lib/station/status-coverage';
import { isInNeighbourCountry } from '../src/lib/geo/neighbour-country';
import { partitionPlaceholderCoordinates } from '../src/lib/station/placeholder-coordinates';
import {
  getErrorMessage,
  isRecoverableVinfastBrowserAccessError,
} from '../src/lib/station/vinfast-upstream-error';
import { VinfastApiError, type VinfastLocatorRaw } from '../src/lib/station/vinfast-api-client';

const prisma = createPrismaClient();

const BATCH_SIZE = 1000;
const MAX_ATTEMPTS = 3;
const STALE_STATION_GRACE_DAYS = 3;

function isInVietnam(lat: number, lng: number): boolean {
  return lat >= 8.0 && lat <= 23.5 && lng >= 102.0 && lng <= 110.0;
}

function buildOperatingHours(open?: string, close?: string): string | null {
  if (open === '00:00' && close === '23:59') return '24/7';
  if (open && close) return `${open} - ${close}`;
  return null;
}

function inferProvince(lat: number): string {
  if (lat > 20.5) return 'Northern Vietnam';
  if (lat > 15.5) return 'Central Vietnam';
  if (lat > 11.5) return 'Central Highlands';
  if (lat > 10.5) return 'Southern Vietnam';
  return 'Mekong Delta';
}

/**
 * Reads the station count this same script last wrote, so a fresh run can be
 * checked for plausibility against it. Returns `undefined` on first run,
 * missing file, or a count field that isn't a number — treated by
 * `assertPlausibleStationCount` as "nothing trustworthy to compare against",
 * never as a reason to fail the crawl.
 */
function readPreviousStationCount(statsPath: string): number | undefined {
  if (!existsSync(statsPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(statsPath, 'utf-8')) as { count?: unknown };
    return typeof parsed.count === 'number' ? parsed.count : undefined;
  } catch {
    return undefined;
  }
}

async function fetchVinFastLocators(): Promise<readonly VinfastLocatorRaw[]> {
  console.log('  Launching Chromium browser...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: VINFAST_BROWSER_USER_AGENT,
    viewport: { width: 1280, height: 720 },
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  try {
    const page = await context.newPage();
    console.log('  Fetching VinFast locators from the CDN file set...');
    // The data file is ~73MB, well past Playwright's 30s request default.
    const request = { get: (url: string) => context.request.get(url, { timeout: 120_000 }) };
    return await fetchVinfastCarChargingStationsFromCdn(page, request);
  } finally {
    await browser.close();
  }
}

/**
 * Retry recoverable upstream failures: timeout, network error, 5xx/408/429, and
 * Cloudflare challenges. The Cloudflare case matters most - the shared client
 * labels a challenge body `cloudflare_blocked` regardless of its HTTP status, so
 * gating on transient-only would skip retries for the single most likely failure
 * mode. This matches scripts/poll-vinfast-station-status.ts; the two paths
 * diverging is what let this crawl stay broken for ~70 days.
 *
 * Retries do not make failure silent. Once the attempts are exhausted the error
 * propagates and the crawl exits non-zero, so the downstream README
 * station-count sync never runs against a partial crawl.
 */
async function fetchVinFastLocatorsWithRetry(): Promise<readonly VinfastLocatorRaw[]> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await fetchVinFastLocators();
    } catch (err) {
      lastErr = err;
      console.error(
        `  Attempt ${attempt}/${MAX_ATTEMPTS} failed: ${getErrorMessage(err)}`,
      );
      if (attempt < MAX_ATTEMPTS && isRecoverableVinfastBrowserAccessError(err)) {
        const delaySec = 5 * attempt;
        console.log(`  Retrying in ${delaySec}s...`);
        await new Promise((r) => setTimeout(r, delaySec * 1000));
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(`VinFast crawl exhausted ${MAX_ATTEMPTS} attempts`);
}

function buildStationData(s: VinfastLocatorRaw) {
  const lat = parseFloat(s.lat);
  const lng = parseFloat(s.lng);
  return {
    ocmId: `vinfast-${s.store_id}`,
    name: s.name,
    address: s.address,
    province: s.province_id || inferProvince(lat),
    latitude: lat,
    longitude: lng,
    chargerTypes: '[]',
    connectorTypes: '[]',
    portCount: 0,
    maxPowerKw: 0,
    stationType: s.access_type === 'Restricted' ? 'restricted' : 'public',
    isVinFastOnly: true,
    provider: 'VinFast',
    operatingHours: buildOperatingHours(s.open_time_service, s.close_time_service),
    scrapedAt: new Date(),
    entityId: s.entity_id,
    stationCode: s.code,
    storeId: s.store_id,
    hotline: s.hotline || null,
    hotlineService: s.hotline_xdv || null,
    chargingStatus: s.charging_status ?? null,
    parkingFee: s.parking_fee ?? null,
    accessType: s.access_type ?? null,
    partyId: s.party_id ?? null,
    hasLink: s.has_link ?? false,
    categoryName: s.category_name,
    categorySlug: s.category_slug,
    markerIcon: s.marker_icon || null,
    rawData: JSON.stringify(s),
  };
}

/**
 * Bulk upsert stations using raw SQL INSERT ... ON CONFLICT.
 * ~100x faster than individual Prisma operations over network.
 */
async function bulkUpsertStations(
  stations: readonly VinfastLocatorRaw[],
  existingByOcmId: Map<string, string>,
  existingByEntityId: Map<string, string>,
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;

  for (let i = 0; i < stations.length; i += BATCH_SIZE) {
    const batch = stations.slice(i, i + BATCH_SIZE);

    const values: string[] = [];
    const params: unknown[] = [];
    let paramIdx = 1;

    for (const s of batch) {
      const data = buildStationData(s);
      const existingId =
        existingByOcmId.get(data.ocmId) ?? existingByEntityId.get(s.entity_id);

      if (existingId) {
        updated++;
      } else {
        created++;
      }

      const id = existingId ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

      values.push(`($${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::double precision, $${paramIdx++}::double precision, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::int, $${paramIdx++}::double precision, $${paramIdx++}, $${paramIdx++}::boolean, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::timestamptz, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::boolean, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}::boolean, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++})`);

      params.push(
        id, data.ocmId, data.name, data.address, data.province,
        data.latitude, data.longitude, data.chargerTypes, data.connectorTypes,
        data.portCount, data.maxPowerKw, data.stationType, data.isVinFastOnly,
        data.provider, data.operatingHours, data.scrapedAt,
        data.entityId, data.stationCode, data.storeId, data.hotline,
        data.hotlineService, data.chargingStatus, data.parkingFee,
        data.accessType, data.partyId, data.hasLink,
        data.categoryName, data.categorySlug, data.markerIcon, data.rawData,
      );
    }

    const sql = `
      INSERT INTO "ChargingStation" (
        "id", "ocmId", "name", "address", "province",
        "latitude", "longitude", "chargerTypes", "connectorTypes",
        "portCount", "maxPowerKw", "stationType", "isVinFastOnly",
        "provider", "operatingHours", "scrapedAt",
        "entityId", "stationCode", "storeId", "hotline",
        "hotlineService", "chargingStatus", "parkingFee",
        "accessType", "partyId", "hasLink",
        "categoryName", "categorySlug", "markerIcon", "rawData"
      ) VALUES ${values.join(', ')}
      ON CONFLICT ("ocmId") DO UPDATE SET
        -- COALESCE on every column the CDN feed does not carry.
        --
        -- The 2026-10 migration to the static CDN dropped charging_status,
        -- parking_fee, access_type, party_id, hotline_xdv, open/close_time_service
        -- and has_link. Those columns were previously assigned EXCLUDED.* here,
        -- so the first successful crawl would have nulled all of them across
        -- every one of the ~19,951 existing VinFast rows.
        --
        -- chargingStatus is the one that bites: it is the SOLE input to the
        -- out-of-service filter in src/app/api/route/route.ts. Production
        -- currently holds UNAVAILABLE on 149 and INACTIVE on 29 of a 500-row
        -- sample, so nulling it would have made ~36% of stations silently
        -- eligible as charging stops again — routing drivers to dead chargers.
        --
        -- COALESCE keeps the existing value when the feed has nothing, and
        -- resumes updating automatically if VinFast ever restores the field.
        "name" = EXCLUDED."name",
        "address" = EXCLUDED."address",
        "province" = EXCLUDED."province",
        "latitude" = EXCLUDED."latitude",
        "longitude" = EXCLUDED."longitude",
        -- "chargerTypes", "connectorTypes", "portCount" and "maxPowerKw" are
        -- deliberately NOT updated, for the same reason as "stationType" below:
        -- the CDN feed carries no power, port or connector data, so
        -- buildStationData inserts unknown sentinels (0 / '[]').
        -- scripts/enrich-vinfast-detail.ts owns the real values; overwriting
        -- them here would wipe its output every day.
        -- See docs/bugs/2026-11-01-p2-station-data-integrity.md (Finding 1).
        -- "stationType" deliberately NOT updated: it is NOT NULL in the schema,
        -- and the CDN feed carries no access_type, so buildStationData can only
        -- guess 'public'. Overwriting would discard a real value with a guess.
        -- New rows still get it on INSERT.
        "operatingHours" = COALESCE(EXCLUDED."operatingHours", "ChargingStation"."operatingHours"),
        "scrapedAt" = EXCLUDED."scrapedAt",
        "entityId" = EXCLUDED."entityId",
        "stationCode" = EXCLUDED."stationCode",
        "storeId" = EXCLUDED."storeId",
        "hotline" = EXCLUDED."hotline",
        "hotlineService" = COALESCE(EXCLUDED."hotlineService", "ChargingStation"."hotlineService"),
        "chargingStatus" = COALESCE(EXCLUDED."chargingStatus", "ChargingStation"."chargingStatus"),
        "parkingFee" = COALESCE(EXCLUDED."parkingFee", "ChargingStation"."parkingFee"),
        "accessType" = COALESCE(EXCLUDED."accessType", "ChargingStation"."accessType"),
        "partyId" = COALESCE(EXCLUDED."partyId", "ChargingStation"."partyId"),
        "hasLink" = COALESCE(EXCLUDED."hasLink", "ChargingStation"."hasLink"),
        "categoryName" = EXCLUDED."categoryName",
        "categorySlug" = EXCLUDED."categorySlug",
        "markerIcon" = EXCLUDED."markerIcon",
        "rawData" = EXCLUDED."rawData"
    `;

    await prisma.$executeRawUnsafe(sql, ...params);
    const processed = Math.min(i + BATCH_SIZE, stations.length);
    console.log(`  ${processed}/${stations.length} stations processed`);
  }

  return { created, updated };
}

async function main() {
  const crawlStartedAt = new Date();
  console.log('=== VinFast Station Crawl ===\n');

  // Step 1: Fetch from VinFast
  console.log('[1/3] Fetching stations from vinfastauto.com...');
  const allStations = await fetchVinFastLocatorsWithRetry();
  console.log(`  Total from API: ${allStations.length}`);

  // Step 2: Filter valid car charging stations
  // Category selection happens in fetchVinfastCarChargingStationsFromCdn, which
  // throws `empty_result` rather than returning zero rows. Only coordinate
  // validity is left to check here.
  const inVietnam = allStations.filter((s) => {
    const lat = parseFloat(s.lat);
    const lng = parseFloat(s.lng);
    if (isNaN(lat) || isNaN(lng)) return false;
    // The bbox alone contains most of Laos and Cambodia.
    return isInVietnam(lat, lng) && !isInNeighbourCountry(lat, lng);
  });
  // The feed sends some out-of-region stations at a placeholder point in HCM
  // District 1; skip them rather than store a location hundreds of km wrong.
  // Existing placeholder rows fall out of seenOcmIds and are retired below.
  const { kept: valid, dropped: placeholderRows } = partitionPlaceholderCoordinates(inVietnam);

  // partitionOutOfService trusts charging_status to mark existing stations
  // OUTOFSERVICE; a feed that silently drops the field would otherwise make
  // that marking go inert without the crawl ever failing. Same guard and
  // threshold as scripts/poll-vinfast-station-status.ts.
  //
  // hasEnoughStatusCoverage([]) is true (0 of 0 is vacuously "enough") — an
  // empty `valid` does not throw here. It is still caught below: `toProcess`
  // would then also be empty, and assertPlausibleStationCount rejects a
  // non-positive count before anything is written.
  if (!hasEnoughStatusCoverage(valid)) {
    const withStatus = valid.filter((s) => s.charging_status).length;
    throw new VinfastApiError(
      'empty_result',
      `Only ${withStatus} of ${valid.length} locator rows carry charging_status`,
    );
  }

  const existing = await prisma.chargingStation.findMany({
    where: { provider: 'VinFast' },
    select: { id: true, ocmId: true, entityId: true },
  });

  const existingByOcmId = new Map(
    existing.filter((e) => e.ocmId).map((e) => [e.ocmId!, e.id]),
  );
  const existingByEntityId = new Map(
    existing.filter((e) => e.entityId).map((e) => [e.entityId!, e.id]),
  );

  const { toUpsert: toProcess, outOfServiceExistingIds, skippedNew } =
    partitionOutOfService(valid, existingByOcmId);
  const skippedOutOfService = valid.length - toProcess.length;
  console.log(`  Car charging stations in Vietnam: ${valid.length} (${skippedOutOfService} out of service)`);

  // Guard the public station count BEFORE any DB write or stats-file write.
  // `activeCount` is what gets upserted below and is also what
  // src/data/station-stats.json (and from there the README) will report, so
  // a collapsed feed must be caught here, not after the DB already has it.
  const activeCount = toProcess.length;
  const statsPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src/data/station-stats.json');
  const previousCount = readPreviousStationCount(statsPath);
  try {
    assertPlausibleStationCount(activeCount, previousCount);
  } catch (err) {
    throw new VinfastApiError('empty_result', getErrorMessage(err));
  }

  // Step 3: Bulk upsert stations
  console.log('\n[2/3] Syncing stations to database (bulk upsert)...');
  const { created, updated } = await bulkUpsertStations(toProcess, existingByOcmId, existingByEntityId);
  const markedOutOfService = await markExistingOutOfService(prisma, outOfServiceExistingIds, BATCH_SIZE);

  // Retire VinFast rows absent from a plausible feed past the grace window so
  // temporary CDN omissions do not mark active stations out of service.
  const seenOcmIds = new Set(valid.map((s) => `vinfast-${s.store_id}`));
  const absentExistingIds = existing
    .filter((e) => !e.ocmId || !seenOcmIds.has(e.ocmId))
    .map((e) => e.id);
  const retiredCutoff = new Date(
    crawlStartedAt.getTime() - STALE_STATION_GRACE_DAYS * 86_400_000,
  );
  let retiredAbsent = 0;
  for (let i = 0; i < absentExistingIds.length; i += BATCH_SIZE) {
    const { count } = await prisma.chargingStation.updateMany({
      where: {
        id: { in: absentExistingIds.slice(i, i + BATCH_SIZE) },
        provider: 'VinFast',
        scrapedAt: { lt: retiredCutoff },
        OR: [{ chargingStatus: null }, { chargingStatus: { not: 'OUTOFSERVICE' } }],
      },
      data: { chargingStatus: 'OUTOFSERVICE' },
    });
    retiredAbsent += count;
  }

  // Step 4: Sync entity_id → store_id mappings (bulk)
  console.log('\n[3/3] Syncing entity mappings...');
  const withIds = valid.filter((s) => s.entity_id && s.store_id);
  let mappingsSaved = 0;

  for (let i = 0; i < withIds.length; i += BATCH_SIZE) {
    const batch = withIds.slice(i, i + BATCH_SIZE);

    const mValues: string[] = [];
    const mParams: unknown[] = [];
    let mIdx = 1;

    for (const s of batch) {
      const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      mValues.push(`($${mIdx++}, $${mIdx++}, $${mIdx++}, $${mIdx++}, $${mIdx++}::timestamptz)`);
      mParams.push(id, s.entity_id, s.store_id, '{}', new Date(0));
    }

    await prisma.$executeRawUnsafe(`
      INSERT INTO "VinFastStationDetail" ("id", "entityId", "storeId", "detail", "fetchedAt")
      VALUES ${mValues.join(', ')}
      ON CONFLICT ("entityId") DO UPDATE SET "storeId" = EXCLUDED."storeId"
    `, ...mParams);

    mappingsSaved += batch.length;
  }

  console.log('\n=== Summary ===');
  console.log(`  Created: ${created}`);
  console.log(`  Updated: ${updated}`);
  console.log(`  Out of service in feed: ${skippedOutOfService}`);
  console.log(`  Marked out of service (existing): ${markedOutOfService}`);
  console.log(`  Retired (absent from feed > ${STALE_STATION_GRACE_DAYS}d): ${retiredAbsent}`);
  console.log(`  Skipped (out of service, not in DB): ${skippedNew}`);
  console.log(`  Skipped (placeholder coordinates): ${placeholderRows.length}`);
  console.log(`  Mappings saved: ${mappingsSaved}`);

  writeFileSync(
    statsPath,
    `${JSON.stringify({ count: activeCount, lastUpdated: new Date().toISOString() }, null, 2)}\n`,
  );
  console.log(`  Wrote ${statsPath} (count=${activeCount})`);
}

main()
  .catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
