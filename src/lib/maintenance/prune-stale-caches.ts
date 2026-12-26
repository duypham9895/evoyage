/**
 * Independent retention job. Each statement deletes at most one batch so
 * locks and WAL stay bounded; a capped backlog can resume the next run.
 * Never touch Feedback or unexpired/legacy ShortUrl rows.
 */
import type { PrismaClient } from '@prisma/client';

export interface PruneStaleCachesDeps {
  readonly prisma: PrismaClient;
}

export interface PruneStaleCachesResult {
  readonly ok: boolean;
  readonly observationsPruned: number;
  readonly routeCachePruned: number;
  readonly vinfastDetailPruned: number;
  readonly shortUrlPruned: number;
  readonly statusReportPruned: number;
  readonly reliabilityPruned: number;
  readonly popularityPruned: number;
  readonly durationMsByTable: Readonly<Record<string, number>>;
  readonly errors: readonly string[];
}

export const PRUNE_BATCH_SIZE = 10_000;
const MAX_BATCHES = 10;

export async function pruneStaleCaches(
  deps: PruneStaleCachesDeps,
): Promise<PruneStaleCachesResult> {
  const { prisma } = deps;
  const errors: string[] = [];
  const durationMsByTable: Record<string, number> = {};

  async function prune(table: string, execute: () => Promise<number>): Promise<number> {
    let total = 0;
    const start = Date.now();
    try {
      for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const deleted = await execute();
        total += deleted;
        if (deleted < PRUNE_BATCH_SIZE) return total;
      }
      errors.push(`${table} prune hit batch limit; backlog will resume on next run`);
    } catch (err) {
      errors.push(`${table} prune failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      durationMsByTable[table] = Date.now() - start;
    }
    return total;
  }

  const routeCachePruned = await prune('RouteCache', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT ctid FROM "RouteCache"
      WHERE "createdAt" < NOW() - INTERVAL '30 days' LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "RouteCache" WHERE ctid IN (SELECT ctid FROM batch)
  `);
  const vinfastDetailPruned = await prune('VinFastStationDetail', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT ctid FROM "VinFastStationDetail"
      WHERE "fetchedAt" < NOW() - INTERVAL '30 days' LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "VinFastStationDetail" WHERE ctid IN (SELECT ctid FROM batch)
  `);
  const shortUrlPruned = await prune('ShortUrl', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT ctid FROM "ShortUrl"
      WHERE "expiresAt" IS NOT NULL AND "expiresAt" < NOW() - INTERVAL '30 days'
      LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "ShortUrl" WHERE ctid IN (SELECT ctid FROM batch)
  `);
  const statusReportPruned = await prune('StationStatusReport', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT ctid FROM "StationStatusReport"
      WHERE "createdAt" < NOW() - INTERVAL '180 days' LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "StationStatusReport" WHERE ctid IN (SELECT ctid FROM batch)
  `);

  // Relative to latest aggregate, not wall clock: if the pipeline stalls and
  // all rows age together, never empty its last known good data.
  const reliabilityPruned = await prune('StationReliability', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT r.ctid FROM "StationReliability" r
      WHERE NOT EXISTS (SELECT 1 FROM "ChargingStation" s WHERE s."id" = r."stationId")
         OR r."computedAt" < (SELECT MAX("computedAt") FROM "StationReliability") - INTERVAL '60 days'
      LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "StationReliability" WHERE ctid IN (SELECT ctid FROM batch)
  `);

  // updatedAt now represents the newest UTC observation in a cell, not the
  // nightly rewrite time. Keep at least the old 90-day grace after the cell
  // leaves the 60-day window (60 + 90), and retain outage-safe relative aging.
  const popularityPruned = await prune('StationPopularity', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT p.ctid FROM "StationPopularity" p
      WHERE NOT EXISTS (SELECT 1 FROM "ChargingStation" s WHERE s."id" = p."stationId")
         OR p."updatedAt" < (SELECT MAX("updatedAt") FROM "StationPopularity") - INTERVAL '150 days'
      LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "StationPopularity" WHERE ctid IN (SELECT ctid FROM batch)
  `);

  // Raw observation retention is unchanged; run independently of aggregation.
  const observationsPruned = await prune('StationStatusObservation', () => prisma.$executeRaw`
    WITH batch AS (
      SELECT ctid FROM "StationStatusObservation"
      WHERE "observedAt" < (NOW() AT TIME ZONE 'UTC') - INTERVAL '90 days'
      ORDER BY "observedAt" LIMIT ${PRUNE_BATCH_SIZE}
    )
    DELETE FROM "StationStatusObservation" WHERE ctid IN (SELECT ctid FROM batch)
  `);

  return {
    ok: errors.length === 0,
    observationsPruned, routeCachePruned, vinfastDetailPruned,
    shortUrlPruned, statusReportPruned, reliabilityPruned, popularityPruned,
    durationMsByTable, errors,
  };
}
