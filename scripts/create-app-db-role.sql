-- Least-privilege runtime Postgres role for Simple CRM.
--
-- Why: Keep the database owner role (`neondb_owner`) only for schema migrations
-- (`DATABASE_URL_UNPOOLED` / `npm run db:push`) and run the live Cloudflare Worker
-- with a restricted role that cannot DROP tables, ALTER schemas, modify roles,
-- or read other schemas such as `neon_auth`.
--
-- Usage:
--   1. Create the role with Neon CLI 8.18 or newer:
--        neon roles create --name crm_app --access read_write --branch <branch>
--      Do NOT create it in the Neon Console, API, or MCP, with an older CLI, or
--      without `--access read_write`. Those roles join `neon_superuser` and can
--      read and write every schema, whatever grants this script applies.
--   2. Run this script once as the database owner (`neondb_owner`) on that branch.
--      It fails if `crm_app` is missing or has admin rights, then applies the grants.
--   3. Set `DATABASE_URL` in `.env.local` to the pooled `crm_app` connection string:
--        neon connection-string <branch> --role-name crm_app --pooled
--      Leave `DATABASE_URL_UNPOOLED` on the owner role for migrations, and run
--      `npm run secrets:push`, which uploads secrets without `DATABASE_URL_UNPOOLED`.
--
-- Replacing an existing `crm_app` that has admin rights:
--   Deleting the role cuts off any Worker using it. To avoid downtime, create a
--   temporary role (`neon roles create --name crm_app_tmp --access read_write --branch <branch>`)
--   and point the Worker's `DATABASE_URL` at it first. Then run
--   `neon roles delete crm_app --branch <branch>`, repeat steps 1-3, and delete `crm_app_tmp`.
--   Don't skip step 2: it also closes stale pooled connections left by the old role.

BEGIN;

DO $$
DECLARE
  app_role pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO app_role FROM pg_roles WHERE rolname = 'crm_app';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Role crm_app does not exist. Create it with: neon roles create --name crm_app --access read_write';
  END IF;

  IF app_role.rolsuper OR app_role.rolcreaterole OR app_role.rolcreatedb
     OR app_role.rolbypassrls OR app_role.rolreplication
     -- A scoped role inherits from no other role, such as `neon_superuser`.
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = app_role.oid)
     OR EXISTS (SELECT 1 FROM pg_database WHERE datdba = app_role.oid)
     OR EXISTS (
       SELECT 1 FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relowner = app_role.oid
     )
  THEN
    RAISE EXCEPTION 'Role crm_app has admin or owner rights. Delete it and recreate it with: neon roles create --name crm_app --access read_write';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO crm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO crm_app;

-- Ensure future tables created by migrations (run as this owner) inherit the same runtime grants.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO crm_app;

-- Prevent the runtime app role from creating new objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM crm_app;

-- Connections opened by a deleted role can outlive it, and Neon's pooler hands
-- them to a recreated role with the same name, where queries fail. Close them.
SELECT CASE WHEN pg_has_role(current_user, 'pg_signal_backend', 'USAGE')
  THEN pg_terminate_backend(pid) END
FROM pg_stat_activity
WHERE backend_type = 'client backend'
  AND usesysid IS NOT NULL
  AND usename IS NULL;

COMMIT;
