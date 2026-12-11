-- =============================================================================
-- Flow Comm — PostgreSQL Row-Level Security (RLS), Least-Privilege App Role &
-- Monthly Partitioning Reference Script (Phase 7 Hardened)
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
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM flowcomm_app;

-- 2. Enable & Force Row-Level Security across ALL tenant-scoped & sensitive tables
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

ALTER TABLE impersonation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE impersonation_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE voice_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE voice_providers FORCE ROW LEVEL SECURITY;

ALTER TABLE partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE partners FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_provider_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_provider_configs FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_partner_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_partner_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents FORCE ROW LEVEL SECURITY;

ALTER TABLE agent_prompt_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_prompt_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE lead_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_field_definitions FORCE ROW LEVEL SECURITY;

ALTER TABLE lead_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_lists FORCE ROW LEVEL SECURITY;

ALTER TABLE lead_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_import_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;

ALTER TABLE dnc_opt_outs ENABLE ROW LEVEL SECURITY;
ALTER TABLE dnc_opt_outs FORCE ROW LEVEL SECURITY;

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;

ALTER TABLE campaign_dispatch_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_dispatch_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE tenant_dispositions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_dispositions FORCE ROW LEVEL SECURITY;

ALTER TABLE disposition_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE disposition_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE disposition_reclass_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE disposition_reclass_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE inbound_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_routes FORCE ROW LEVEL SECURITY;

ALTER TABLE followup_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_templates FORCE ROW LEVEL SECURITY;

ALTER TABLE followup_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_messages FORCE ROW LEVEL SECURITY;

ALTER TABLE call_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE saved_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_reports FORCE ROW LEVEL SECURITY;

ALTER TABLE report_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_deliveries FORCE ROW LEVEL SECURITY;

ALTER TABLE export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE export_jobs FORCE ROW LEVEL SECURITY;

ALTER TABLE billing_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_statements FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;

ALTER TABLE dead_letter_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE dead_letter_events FORCE ROW LEVEL SECURITY;

ALTER TABLE provider_sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_sync_logs FORCE ROW LEVEL SECURITY;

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

CREATE POLICY admin_only_impersonation ON impersonation_sessions
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN'));

CREATE POLICY admin_only_voice_providers ON voice_providers
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

CREATE POLICY admin_only_partners ON partners
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

CREATE POLICY admin_only_provider_configs ON tenant_provider_configs
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

CREATE POLICY tenant_isolation_partner_accounts ON tenant_partner_accounts
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

CREATE POLICY admin_only_provider_sync_logs ON provider_sync_logs
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

CREATE POLICY admin_only_dlq ON dead_letter_events
  USING (current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER'));

-- Standard tenant-scoped policy macro equivalents for remaining tables
CREATE POLICY tenant_isolation_agents ON agents
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_agent_prompt_versions ON agent_prompt_versions
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_lead_fields ON lead_field_definitions
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_lead_lists ON lead_lists
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_lead_import_jobs ON lead_import_jobs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_leads ON leads
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_dnc ON dnc_opt_outs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_campaigns ON campaigns
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_dispatch_jobs ON campaign_dispatch_jobs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_dispositions ON tenant_dispositions
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_disposition_rules ON disposition_rules
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_reclass_jobs ON disposition_reclass_jobs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_inbound_routes ON inbound_routes
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_followup_templates ON followup_templates
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_followup_messages ON followup_messages
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_call_logs ON call_logs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_saved_reports ON saved_reports
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_report_deliveries ON report_deliveries
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_export_jobs ON export_jobs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_billing_statements ON billing_statements
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

CREATE POLICY tenant_isolation_audit_logs ON audit_logs
  USING (
    current_setting('app.current_role', true) IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SYSTEM_WORKER')
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::integer
  );

-- 4. Declarative Monthly Range Partitioning for 5L+ Calls & Audit Retention
-- Use during greenfield high-scale provisioning or maintenance cutover:
--
-- CREATE TABLE call_logs_partitioned (
--   LIKE call_logs INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES
-- ) PARTITION BY RANGE (started_at);
--
-- ALTER TABLE call_logs_partitioned DROP CONSTRAINT IF EXISTS call_logs_pkey;
-- ALTER TABLE call_logs_partitioned ADD PRIMARY KEY (id, started_at);
--
-- CREATE TABLE call_logs_y2026m12 PARTITION OF call_logs_partitioned
--   FOR VALUES FROM ('2026-12-01 00:00:00+00') TO ('2027-01-01 00:00:00+00');
-- CREATE TABLE call_logs_y2027m01 PARTITION OF call_logs_partitioned
--   FOR VALUES FROM ('2027-01-01 00:00:00+00') TO ('2027-02-01 00:00:00+00');
-- CREATE TABLE call_logs_default PARTITION OF call_logs_partitioned DEFAULT;
--
-- Same pattern for audit_logs partitioned by RANGE (occurred_at) so retention
-- purges can execute instant DROP TABLE audit_logs_yYYYYmMM instead of heavy VACUUM.
