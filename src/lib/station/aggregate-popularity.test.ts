import { describe, it, expect, vi } from 'vitest';
import { aggregatePopularity } from './aggregate-popularity';
import { PGlite } from '@electric-sql/pglite';
import type { PrismaClient } from '@prisma/client';

// Execute the actual production query against an isolated PostgreSQL engine.
// No credentials, network or production tables are involved.
function localPrisma(db: PGlite): PrismaClient {
  return {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.reduce((sql, part, i) => sql + (i ? '$' + i : '') + part, '');
      return (await db.query(query, values)).rows;
    },
  } as unknown as PrismaClient;
}

describe('aggregatePopularity', () => {
  it('reports a failed query without pretending to have computed cells', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockRejectedValue(new Error('relation does not exist')),
    } as unknown as PrismaClient;
    const result = await aggregatePopularity({ prisma });
    expect(result.ok).toBe(false);
    expect(result.cellsComputed).toBe(0);
    expect(result.popularityRowsUpserted).toBe(0);
    expect(result.errors[0]).toContain('aggregation');
  });

  it('rebuilds the Vietnam hour, avoids rewriting unchanged cells, handles empty input, and reconciles only on request', async () => {
    const db = new PGlite();
    await db.waitReady;
    try {
      await db.exec(`
        CREATE TABLE "StationStatusObservation" ("stationId" text, status text, "observedAt" timestamp NOT NULL);
        CREATE TABLE "StationPopularity" ("stationId" text, "dayOfWeek" int, hour int,
          "busyProbability" numeric(3,2), "sampleCount" int, "updatedAt" timestamp,
          PRIMARY KEY ("stationId", "dayOfWeek", hour));
      `);
      const prisma = localPrisma(db);
      const now = new Date('2026-12-26T02:00:00Z');
      expect(await aggregatePopularity({ prisma, now })).toMatchObject({
        ok: false, cellsComputed: 0, popularityRowsUpserted: 0,
      });
      // 17:00 UTC Friday = Saturday midnight in Vietnam.
      await db.exec(`
        INSERT INTO "StationStatusObservation" VALUES
        ('station-a', 'ACTIVE', '2026-12-25 17:00:00'),
        ('station-a', 'BUSY', '2026-12-25 17:30:00'),
        ('expired', 'BUSY', '2026-09-01 17:00:00');
        INSERT INTO "StationPopularity" VALUES ('legacy',5,10,0.5,1,'2026-12-25 23:00:00');
      `);
      const first = await aggregatePopularity({ prisma, now });
      expect(first).toMatchObject({ ok: true, cellsComputed: 1, popularityRowsUpserted: 1, obsoleteCellsRemoved: 0 });
      const row = (await db.query<{ dayOfWeek: number; hour: number; busyProbability: string; sampleCount: number }>(
        'SELECT "dayOfWeek", hour, "busyProbability", "sampleCount" FROM "StationPopularity" WHERE "stationId" = $1', ['station-a'],
      )).rows[0]!;
      expect(row).toEqual({ dayOfWeek: 6, hour: 0, busyProbability: '0.50', sampleCount: 2 });
      const second = await aggregatePopularity({ prisma, now });
      expect(second).toMatchObject({ ok: true, cellsComputed: 1, popularityRowsUpserted: 0 });
      await db.exec(`INSERT INTO "StationStatusObservation" VALUES ('station-a','BUSY','2026-12-25 17:45:00')`);
      expect(await aggregatePopularity({ prisma, now, reconcileLegacy: true })).toMatchObject({
        ok: true, cellsComputed: 1, popularityRowsUpserted: 1, obsoleteCellsRemoved: 1,
      });
      expect((await db.query('SELECT * FROM "StationPopularity"')).rows).toHaveLength(1);
      // A stale window cannot mutate or reconcile the last known good rows.
      expect(await aggregatePopularity({
        prisma, now: new Date('2026-12-28T02:00:00Z'), reconcileLegacy: true,
      })).toMatchObject({ ok: false, popularityRowsUpserted: 0, obsoleteCellsRemoved: 0 });
      expect((await db.query('SELECT * FROM "StationPopularity"')).rows).toHaveLength(1);
      await db.exec('DELETE FROM "StationStatusObservation"');
      expect(await aggregatePopularity({ prisma, now, reconcileLegacy: true })).toMatchObject({ ok: false, obsoleteCellsRemoved: 0 });
      expect((await db.query('SELECT * FROM "StationPopularity"')).rows).toHaveLength(1);
    } finally {
      await db.close();
    }
  }, 30000);
});
