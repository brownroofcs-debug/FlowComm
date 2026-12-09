-- =============================================================================
-- Flow Comm — PostgreSQL Row-Level Security (RLS), Least-Privilege App Role &
-- Monthly Partitioning Reference Script
-- =============================================================================
-- Apply with a privileged DBA / schema-migration role during production setup.
-- Never run the application runtime using the database owner / superuser role.

-- 1. Non-superuser, least-privilege application runtime role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowcomm_app') THEN
    CREATE ROLE flowcomm_app LOGIN PASSWORD 'REPLACE_WITH_KMS_MANAGED_SECRET'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO flowcomm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO flowcomm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO flowcomm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO flowcomm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO flowcomm_app;

-- Restrict audit_logs to append-only for the runtime role (CERT-In immutability)
REVOKE UPDATE, DELETE ON TABLE audit_logs FROM flowcomm_app;

-- 2. Enable & Force Row-Level Security across all tenant-scoped tables
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_domains FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_themes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_themes FORCE ROW LEVEL SECURITY;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

ALTER TABLE user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_permissions FORCE ROW LEVEL SECURITY;

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_partner_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_partner_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;

ALTER TABLE call_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents FORCE ROW LEVEL SECURITY;

ALTER TABLE disposition_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE disposition_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE inbound_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_routes FORCE ROW LEVEL SECURITY;

ALTER TABLE followup_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE followup_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_messages FORCE ROW LEVEL SECURITY;

ALTER TABLE saved_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_reports FORCE ROW LEVEL SECURITY;

ALTER TABLE export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_jobs FORCE ROW LEVEL SECURITY;

-- 3. Policies scoped to app.current_tenant_id with authorized Platform/Super Admin context
CREATE POLICY tenant_isolation_tenants ON tenants
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'DOMAIN_RESOLVER')
    OR id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_domains ON tenant_domains
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'DOMAIN_RESOLVER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_themes ON tenant_themes
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'DOMAIN_RESOLVER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_users ON users
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'AUTH_LOGIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_user_permissions ON user_permissions
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'AUTH_LOGIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_sessions ON sessions
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'AUTH_LOGIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_partner_accounts ON tenant_partner_accounts
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
  );

CREATE POLICY tenant_isolation_audit_logs ON audit_logs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_leads ON leads
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_campaigns ON campaigns
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_call_logs ON call_logs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

-- 4. Partitioning Guidance for High-Volume Tables (Lakh+ calls/day)
-- Convert call_logs and audit_logs to declarative RANGE partitioning by month:
--   CREATE TABLE call_logs (...) PARTITION BY RANGE (created_at);
--   CREATE TABLE audit_logs (...) PARTITION BY RANGE (occurred_at);
-- Provision rolling monthly partitions via pg_partman or scheduled Cloud Run job.
