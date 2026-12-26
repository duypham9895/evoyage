/**
 * Rebuild the 60-day popularity heatmap without writing unchanged cells.
 * The UTC observation timestamp (not the wall clock of a successful cron)
 * is the cell's updatedAt; whole-job health is reported separately.
 */
import type { PrismaClient } from '@prisma/client';

export interface AggregatePopularityDeps {
  readonly prisma: PrismaClient;
  readonly now?: Date;
  /** One-time re-key of derived cells after correcting the timezone. Never prunes raw data. */
  readonly reconcileLegacy?: boolean;
}

export interface AggregatePopularityResult {
  readonly ok: boolean;
  readonly cellsComputed: number;
  readonly popularityRowsUpserted: number;
  readonly obsoleteCellsRemoved: number;
  readonly errors: readonly string[];
}

interface AggregateCounts {
  readonly acquired: boolean;
  readonly fresh: boolean;
  readonly cellsComputed: number;
  readonly popularityRowsUpserted: number;
  readonly obsoleteCellsRemoved: number;
}

export async function aggregatePopularity(
  deps: AggregatePopularityDeps,
): Promise<AggregatePopularityResult> {
  const { prisma, now = new Date(), reconcileLegacy = false } = deps;
  const failed = (error: string): AggregatePopularityResult => ({
    ok: false, cellsComputed: 0, popularityRowsUpserted: 0, obsoleteCellsRemoved: 0, errors: [error],
  });

  try {
    const [result] = await prisma.$queryRaw<AggregateCounts[]>`
      WITH bounds AS (
        SELECT ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC' AS cutoff
      ), gate AS MATERIALIZED (
        -- Same database lock for the HTTP fallback and direct runner. Released
        -- automatically at statement/transaction end, even on failure.
        SELECT pg_try_advisory_xact_lock(21894, 1) AS acquired
      ), cells AS MATERIALIZED (
        SELECT
          "stationId",
          EXTRACT(DOW FROM ("observedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::int AS "dayOfWeek",
          EXTRACT(HOUR FROM ("observedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::int AS "hour",
          ROUND(AVG(CASE WHEN "status" = 'BUSY' THEN 1.0 ELSE 0.0 END)::numeric, 2) AS "busyProbability",
          COUNT(*)::int AS "sampleCount",
          MAX("observedAt") AS "updatedAt"
        FROM "StationStatusObservation", bounds
        WHERE "observedAt" > cutoff - INTERVAL '60 days'
          AND "observedAt" <= cutoff
          AND (SELECT acquired FROM gate)
        GROUP BY 1, 2, 3
      ), stats AS MATERIALIZED (
        SELECT COUNT(*)::int AS "cellsComputed",
          COALESCE(MAX("updatedAt") >= (SELECT cutoff FROM bounds) - INTERVAL '24 hours', false) AS fresh
        FROM cells
      ), written AS (
        INSERT INTO "StationPopularity" AS p (
          "stationId", "dayOfWeek", "hour", "busyProbability", "sampleCount", "updatedAt"
        )
        SELECT c."stationId", c."dayOfWeek", c."hour", c."busyProbability", c."sampleCount", c."updatedAt"
        FROM cells c
        LEFT JOIN "StationPopularity" previous USING ("stationId", "dayOfWeek", "hour")
        WHERE (SELECT fresh FROM stats)
          AND (previous."stationId" IS NULL OR
            (previous."busyProbability", previous."sampleCount", previous."updatedAt")
              IS DISTINCT FROM (c."busyProbability", c."sampleCount", c."updatedAt"))
        ON CONFLICT ("stationId", "dayOfWeek", "hour") DO UPDATE SET
          "busyProbability" = EXCLUDED."busyProbability",
          "sampleCount" = EXCLUDED."sampleCount",
          "updatedAt" = EXCLUDED."updatedAt"
        WHERE (p."busyProbability", p."sampleCount", p."updatedAt")
          IS DISTINCT FROM (EXCLUDED."busyProbability", EXCLUDED."sampleCount", EXCLUDED."updatedAt")
        RETURNING 1
      ), removed AS (
        -- Only an explicitly requested, healthy re-key removes obsolete
        -- derived cells. Normal refreshes retain the existing grace policy.
        DELETE FROM "StationPopularity" AS p
        WHERE ${reconcileLegacy}::boolean
          AND (SELECT acquired FROM gate)
          AND (SELECT fresh FROM stats)
          AND NOT EXISTS (
            SELECT 1 FROM cells c WHERE
              c."stationId" = p."stationId" AND c."dayOfWeek" = p."dayOfWeek" AND c."hour" = p."hour"
          )
        RETURNING 1
      )
      SELECT (SELECT acquired FROM gate) AS acquired,
        stats.fresh, stats."cellsComputed",
        (SELECT COUNT(*)::int FROM written) AS "popularityRowsUpserted",
        (SELECT COUNT(*)::int FROM removed) AS "obsoleteCellsRemoved"
      FROM stats
    `;

    if (!result) return failed('aggregation returned no result');
    const { acquired, fresh, ...counts } = result;
    if (!acquired) return failed('another popularity aggregation is already running');
    return {
      ...counts,
      ok: fresh && counts.cellsComputed > 0,
      errors: fresh && counts.cellsComputed > 0 ? [] : ['no fresh observations in the 60-day window'],
    };
  } catch (err) {
    return failed(`aggregation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
