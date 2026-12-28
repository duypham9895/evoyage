BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- eVoyage uses server-side PostgreSQL only. No public table policies.
DO $harden$
DECLARE
  tbl text;
  expected text[] := ARRAY[
    'ChargingStation','EVVehicle','Feedback','RouteCache','ShortUrl','StationPois',
    'StationPopularity','StationReliability','StationStatusObservation',
    'StationStatusReport','VinFastStationDetail','VinfastApiCookies'
  ];
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND NOT (c.relname = ANY(expected) AND c.relkind = 'r')
  ) OR EXISTS (
    SELECT 1 FROM unnest(expected) t(name)
    WHERE to_regclass(format('public.%I', t.name)) IS NULL
  ) THEN
    RAISE EXCEPTION 'Unexpected public relation inventory; review before applying';
  END IF;
  FOREACH tbl IN ARRAY expected LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM anon, authenticated, PUBLIC', tbl);
  END LOOP;
END
$harden$;

REVOKE ALL PRIVILEGES ON SEQUENCE public."StationStatusObservation_id_seq", public."VinfastApiCookies_id_seq" FROM anon, authenticated, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC;
-- Prisma creates tables as postgres. Do not touch managed Supabase roles/schema.
COMMIT;
