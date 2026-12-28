import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

const sql = (name: string) => readFileSync(new URL(`../../../prisma/security/${name}.sql`, import.meta.url), 'utf8');
const harden = sql('harden');
const check = sql('check');
const tables = [
  'ChargingStation', 'EVVehicle', 'Feedback', 'RouteCache', 'ShortUrl', 'StationPois',
  'StationPopularity', 'StationReliability', 'StationStatusObservation',
  'StationStatusReport', 'VinFastStationDetail', 'VinfastApiCookies',
];
const sequenceTables = new Set(['StationStatusObservation', 'VinfastApiCookies']);

describe('backend-only database permissions', () => {
  it('denies direct client data access while preserving server operations and future private defaults', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
          GRANT ALL ON TABLES TO anon, authenticated, service_role;
        ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
          GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
      `);
      for (const table of tables) {
        await db.exec(`
          CREATE TABLE public."${table}" (id ${sequenceTables.has(table) ? 'bigserial' : 'bigint'} PRIMARY KEY, payload text);
          INSERT INTO public."${table}" (id, payload) VALUES (100, 'synthetic');
        `);
      }
      await expect(db.exec(check)).rejects.toThrow('no public API privileges');
      await db.exec(harden);
      await db.exec(check);
      await db.exec(harden); // Safe to repeat.
      await db.exec(check);

      for (const role of ['anon', 'authenticated']) {
        await db.exec(`SET ROLE ${role}`);
        for (const table of tables) {
          await expect(db.query(`SELECT id FROM public."${table}"`)).rejects.toMatchObject({ code: '42501' });
          await expect(db.exec(`INSERT INTO public."${table}" (id,payload) VALUES (200,'synthetic')`))
            .rejects.toMatchObject({ code: '42501' });
        }
        await db.exec('RESET ROLE');
      }
      await db.exec(`UPDATE public."Feedback" SET payload='server' WHERE id=100;
        INSERT INTO public."StationStatusObservation" (payload) VALUES ('server');
        DELETE FROM public."StationStatusObservation" WHERE payload='server';`);
      expect((await db.query('SELECT payload FROM public."Feedback"')).rows).toEqual([{ payload: 'server' }]);
      await db.exec('SET ROLE service_role');
      expect((await db.query('SELECT payload FROM public."Feedback"')).rows).toEqual([{ payload: 'server' }]);
      await db.exec('RESET ROLE');

      // Each independent regression must fail the release gate.
      const regressions = [
        ['ALTER TABLE public."Feedback" DISABLE ROW LEVEL SECURITY', 'ALTER TABLE public."Feedback" ENABLE ROW LEVEL SECURITY'],
        ['GRANT SELECT ON public."Feedback" TO anon', 'REVOKE SELECT ON public."Feedback" FROM anon'],
        ['GRANT SELECT (payload) ON public."Feedback" TO authenticated', 'REVOKE SELECT (payload) ON public."Feedback" FROM authenticated'],
        ['GRANT USAGE ON SEQUENCE public."VinfastApiCookies_id_seq" TO anon', 'REVOKE USAGE ON SEQUENCE public."VinfastApiCookies_id_seq" FROM anon'],
        ['ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO anon', 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE SELECT ON TABLES FROM anon'],
        ['CREATE VIEW public."UnexpectedView" AS SELECT 1 AS id', 'DROP VIEW public."UnexpectedView"'],
        ['CREATE FUNCTION public."UnexpectedFunction"() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$', 'DROP FUNCTION public."UnexpectedFunction"()'],
      ];
      for (const [introduce, revert] of regressions) {
        await db.exec(introduce);
        await expect(db.exec(check)).rejects.toThrow();
        await db.exec(revert);
        await db.exec(check);
      }
      await db.exec('CREATE TABLE public."FutureTable" (id bigserial PRIMARY KEY)');
      await expect(db.exec(check)).rejects.toThrow('no public API privileges');
      await expect(db.exec(harden)).rejects.toThrow('Unexpected public relation inventory');
      await db.exec('ROLLBACK');
      await db.exec('ALTER TABLE public."FutureTable" ENABLE ROW LEVEL SECURITY');
      await db.exec(check);
    } finally {
      await db.close();
    }
  }, 30000);
});
