-- =============================================================================
-- Flow Comm — Least-Privilege PostgreSQL Roles & Grants
-- =============================================================================
-- Apply once as the cluster superuser / Cloud SQL postgres admin during bootstrap.
-- Separate the schema migration role (used only in CI/CD migrations) from the
-- runtime application role (used by server.ts / workers).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowcomm_migrator') THEN
    CREATE ROLE flowcomm_migrator LOGIN PASSWORD 'REPLACE_WITH_KMS_MIGRATOR_SECRET'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowcomm_app') THEN
    CREATE ROLE flowcomm_app LOGIN PASSWORD 'REPLACE_WITH_KMS_APP_SECRET'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

-- Restrict public schema creation to migrator role
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO flowcomm_migrator;
GRANT USAGE ON SCHEMA public TO flowcomm_app;

-- Runtime least-privilege DML permissions
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO flowcomm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO flowcomm_app;

ALTER DEFAULT PRIVILEGES FOR ROLE flowcomm_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO flowcomm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE flowcomm_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO flowcomm_app;

-- Enforce append-only CERT-In audit trail for application runtime
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM flowcomm_app;

-- Restrict partner & provider tables strictly to privileged platform contexts (via RLS)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM flowcomm_app;
