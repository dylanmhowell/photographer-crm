-- Least-privilege runtime Postgres role for Simple CRM.
--
-- Why: Keep the database owner role (`neondb_owner`) only for schema migrations
-- (`DATABASE_URL_UNPOOLED` / `npm run db:push`) and run the live Cloudflare Worker
-- with a restricted role that cannot DROP tables, ALTER schemas, or modify roles.
--
-- Usage:
--   1. Create the role in Neon (`neon roles create --name crm_app` or via Console/MCP)
--      so Neon generates and stores a strong password for `crm_app`.
--   2. Run this script once as the database owner (`neondb_owner`) on your production branch.
--   3. Point the Worker's `DATABASE_URL` secret at the pooled `crm_app` connection string.

GRANT USAGE ON SCHEMA public TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO crm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO crm_app;

-- Ensure future tables created by migrations (`neondb_owner`) inherit the same runtime grants.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO crm_app;

-- Prevent the runtime app role from creating new objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM crm_app;
