import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import type { PrismaClient } from '@prisma/client';
import { pruneStaleCaches } from './prune-stale-caches';

describe('retention SQL (isolated PostgreSQL)', () => {
  it('removes only expired rows and orphans, keeps active cells and legacy links', async () => {
    const db = new PGlite();
    await db.waitReady;
    try {
      await db.exec(`
        CREATE TABLE "RouteCache" ("createdAt" timestamp);
        CREATE TABLE "VinFastStationDetail" ("fetchedAt" timestamp);
        CREATE TABLE "ShortUrl" ("expiresAt" timestamp);
        CREATE TABLE "StationStatusReport" ("createdAt" timestamp);
        CREATE TABLE "ChargingStation" (id text PRIMARY KEY);
        CREATE TABLE "StationReliability" ("stationId" text, "computedAt" timestamp);
        CREATE TABLE "StationPopularity" ("stationId" text, "updatedAt" timestamp);
        CREATE TABLE "StationStatusObservation" ("observedAt" timestamp);
        INSERT INTO "ChargingStation" VALUES ('active'), ('old');
        INSERT INTO "RouteCache" VALUES (now() - interval '31 days'), (now());
        INSERT INTO "VinFastStationDetail" VALUES (now() - interval '31 days'), (now());
        INSERT INTO "ShortUrl" VALUES (NULL), (now() + interval '1 day'), (now() - interval '31 days');
        INSERT INTO "StationStatusReport" VALUES (now() - interval '181 days'), (now());
        INSERT INTO "StationReliability" VALUES ('orphan',now()), ('active',now()), ('old',now()-interval '61 days');
        INSERT INTO "StationPopularity" VALUES ('orphan',now()), ('active',now()),
          ('active',now()-interval '59 days'), ('old',now()-interval '151 days'),
          ('old',now()-interval '149 days');
        INSERT INTO "StationStatusObservation" VALUES (now() - interval '91 days'), (now() - interval '89 days');
      `);
      const prisma = {
        $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const query = strings.reduce((sql, part, i) => sql + (i ? '$' + i : '') + part, '');
          return (await db.query(query, values)).affectedRows ?? 0;
        },
      } as unknown as PrismaClient;
      const result = await pruneStaleCaches({ prisma });
      expect(result).toMatchObject({
        ok: true, routeCachePruned: 1, vinfastDetailPruned: 1, shortUrlPruned: 1,
        statusReportPruned: 1, reliabilityPruned: 2, popularityPruned: 2, observationsPruned: 1,
      });
      expect((await db.query('SELECT * FROM "ShortUrl"')).rows).toHaveLength(2);
      expect((await db.query('SELECT * FROM "StationPopularity"')).rows).toHaveLength(3);
      const second = await pruneStaleCaches({ prisma });
      expect(second).toMatchObject({ ok: true, observationsPruned: 0, popularityPruned: 0 });
    } finally {
      await db.close();
    }
  }, 30000);
});
