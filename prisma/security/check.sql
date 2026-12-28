-- Read-only release gate for the server-only database contract.
-- No row data is read. Fail closed on an unexpected object or grant.
DO $security_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  ) THEN
    RAISE EXCEPTION 'No application tables found; check database target';
  END IF;

  IF EXISTS (
    WITH tables AS MATERIALIZED (
      SELECT c.oid, c.relrowsecurity, c.relowner
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    )
    SELECT 1 FROM tables t CROSS JOIN (VALUES ('anon'), ('authenticated')) r(role_name)
    WHERE NOT t.relrowsecurity
      OR has_table_privilege(r.role_name, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR has_any_column_privilege(r.role_name, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
  ) THEN
    RAISE EXCEPTION 'Application tables must have RLS enabled and no public API privileges';
  END IF;

  IF EXISTS (
    WITH sequences AS MATERIALIZED (
      SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'S'
    )
    SELECT 1 FROM sequences s CROSS JOIN (VALUES ('anon'), ('authenticated')) r(role_name)
    WHERE has_sequence_privilege(r.role_name, s.oid, 'USAGE,SELECT,UPDATE')
  ) THEN
    RAISE EXCEPTION 'Application sequences must not grant public API privileges';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_default_acl d
    LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE pg_get_userbyid(d.defaclrole) = 'postgres'
      AND (n.nspname = 'public' OR d.defaclnamespace = 0)
      AND d.defaclobjtype IN ('r', 'S')
      AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'))
  ) THEN
    RAISE EXCEPTION 'New application tables and sequences must be private by default';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm', 'f')
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  ) THEN
    RAISE EXCEPTION 'Review new public-schema views, foreign tables or functions before release';
  END IF;
END
$security_check$;
