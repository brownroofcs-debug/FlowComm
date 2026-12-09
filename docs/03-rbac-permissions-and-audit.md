# Flow Comm — Phase 2: RBAC, Granular Permissions, Impersonation & Immutable Audit

**Document Status:** Phase 2 Architecture & Governance Handover  
**Scope:** User lifecycle, platform capabilities, tenant role/permission enforcement, PII masking, audited impersonation, and automated isolation verification.

---

## 1. Role Hierarchy & Permission Model

Flow Comm enforces defense-in-depth authorization in `src/server/middleware/auth.ts` (`requireAuth`, `requireAdminAccess`, `requireTenantPermission`) backed by shared definitions in `src/shared/permissions.ts`. UI controls mirror server checks, while every API endpoint remains strictly authoritative.

### 1.1 Platform Roles (`users.system_role`)

| Role | Scope | Governance |
| --- | --- | --- |
| `SUPER_ADMIN` | Global platform | Immutable full access across all tenants, partners, native voice engine, billing/margins, audit logs, and Platform Admin management. |
| `PLATFORM_ADMIN` | Global (capability-scoped) | Controlled by `platform_permissions_json`. Can only access modules explicitly granted by a `SUPER_ADMIN`. |
| `TENANT_ADMIN` | Single `tenant_id` | Full workspace governance for their assigned tenant (team, leads, campaigns, reports, billing if enabled, tenant-scoped audit logs). Can view agent prompts **read-only**, never edit prompts or access `/api/admin/*`. |
| `TENANT_USER` | Single `tenant_id` | Inherits defaults from `preset_role` plus explicit per-user overrides stored in `user_permissions` and `users.permissions_json`. |

### 1.2 Platform Admin Granular Capabilities (`PLATFORM_PERMISSIONS`)

| Capability Key | Enforced Endpoints | Purpose |
| --- | --- | --- |
| `manage_tenants` | `/api/admin/tenants*`, `/api/admin/agents*`, `/api/admin/retention/run` | Create, edit, suspend, delete tenants; configure themes/domains; version/rollback agent prompts. |
| `manage_partners` | `/api/admin/partners*`, `/api/admin/dlq*` | Configure external voice partners & modular native voicebot drivers (hidden from all tenant surfaces). |
| `view_billing` | `/api/billing` (margin fields) | Inspect platform internal telephony cost and net margin metrics. |
| `view_audit_logs` | `GET /api/admin/audit-logs` | Inspect cross-tenant or tenant-filtered CERT-In hash-chained audit logs. |
| `impersonate_tenant` | `POST /api/admin/impersonate/start` | Initiate time-bounded "View as tenant" support mode with mandatory reason and audit trail. |

---

## 2. Tenant Preset Roles & 11 Granular Permission Matrix

Resolved via `resolveEffectivePermissions(systemRole, presetRole, overrides)`:

| Permission Key | Endpoint(s) Enforced | `TENANT_ADMIN` | `CAMPAIGN_MANAGER` | `ANALYST` | `VIEWER` |
| --- | --- | :---: | :---: | :---: | :---: |
| `upload_leads` | `POST /api/leads/import` | Yes | Yes | No | No |
| `edit_leads` | `POST /api/leads/fields`, `POST /api/leads/dnc`, `PATCH /api/calls/:id/disposition` | Yes | Yes | No | No |
| `start_pause_stop_campaigns` | `POST /api/campaigns`, `POST /api/campaigns/:id/control`, `POST /api/dispositions`, `POST /api/dispositions/reclassify`, `POST /api/inbound`, `POST /api/followups/templates` | Yes | Yes | No | No |
| `view_prompts` | `GET /api/agents` (`activePromptText` redaction when `false`) | Yes (Read-Only) | Yes (Read-Only) | Yes (Read-Only) | No |
| `view_reports` | `GET /api/dashboard`, `GET /api/calls*`, `GET /api/reports`, `GET /api/campaigns`, `GET /api/leads/*`, `GET /api/dispositions*`, `GET /api/inbound`, `GET /api/followups` | Yes | Yes | Yes | Yes |
| `download_reports` | `POST /api/reports/export`, `POST /api/reports/save` | Yes | Yes | Yes | No |
| `listen_recordings` | `GET /api/calls/:id/recording` (`hasRecordingAccess` flag) | Yes | Yes | Yes | No |
| `read_transcripts` | `GET /api/calls/:id` (`transcript: null` when `false`) | Yes | Yes | Yes | No |
| `view_unmasked_phone` | `?unmask=true` on `/api/calls`, `/api/leads/overview`, `/api/calls/:id`, `/api/reports/export` | Yes | No | No | No |
| `manage_users` | `GET /api/team`, `POST /api/team/invite`, `PATCH /api/team/:id/permissions`, `PATCH /api/settings/tenant`, `GET /api/audit-logs` | Yes | No | No | No |
| `view_billing` | `GET /api/billing` (respects `tenants.show_usage_to_tenant`) | Yes | No | Yes | No |

### 2.1 Strict PII Masking & Privilege Escalation Safeguards
- Phone numbers are stored AES-256-GCM encrypted (`phone_e164_enc`) and pre-masked (`phone_masked`, e.g., `+91 98XXXXXX11`).
- Requesting `?unmask=true` on `/api/calls` or `/api/leads/overview` without `view_unmasked_phone` returns **`403 Forbidden`**. Authorized unmasked reads emit an `UNMASKED_PII_ACCESSED` audit entry.
- `POST /api/team/invite` explicitly rejects any email already belonging to a `SUPER_ADMIN`, `PLATFORM_ADMIN`, or a different tenant (`403 Forbidden`), preventing cross-tenant account hijacking via invite upsert.
- `POST /api/campaigns` and `POST /api/inbound` verify that referenced `agentId` and `listId` rows belong to `req.auth.effectiveTenantId` (`404` otherwise).

---

## 3. "View as Tenant" Audited Impersonation Rules

1. **Eligibility**: Only `SUPER_ADMIN` or `PLATFORM_ADMIN` with `impersonate_tenant: true` may invoke `POST /api/admin/impersonate/start`. Unauthorized calls return `403 Forbidden`.
2. **Time-Bounded Sessions**: Every `impersonation_sessions` row requires a mandatory minimum 5-character `reason`, validates that `targetTenantId` exists, closes prior open sessions for the actor, and hard-expires after **60 minutes**.
3. **High-Visibility Persistent Banner**: While `req.auth.impersonation.active` is `true`, `/api/auth/me` exposes impersonation state and the application renders a persistent warning banner across the workspace with a one-click **Exit Impersonation** trigger (`POST /api/admin/impersonate/end`).
4. **Cross-Tenant Audit Propagation**: `auditFromRequest(req, ...)` automatically attaches `impersonator_user_id` and `actor_role` to every action performed while impersonating, visible both in global `/api/admin/audit-logs` and in the target tenant's scoped `GET /api/audit-logs`.

---

## 4. Immutable Audit Log & Event Catalog

Table: `audit_logs` (`src/db/schema.ts`, writer: `src/server/lib/audit.ts`).  
Each row chains onto the preceding entry via SHA-256 `prev_hash`, captures UTC `occurred_at`, `actor_user_id`, `actor_role`, `impersonator_user_id`, `tenant_id`, `ip_address`, `user_agent`, `before_sanitized`, `after_sanitized`, and `metadata_sanitized`.

### 4.1 Automatic Secret & PII Redaction Policy
`redactMetadata()` recursively traverses nested objects and arrays and replaces values with `"[REDACTED]"` whenever a property key contains any of:
`password`, `token`, `secret`, `apikey`, `credentials`, `phone`, `prompt`, `hash`, `salt`, `authorization`, `cookie`, `totp`, `enc`.

### 4.2 Audit Event Catalog

| Action Code | Resource Type | Trigger |
| --- | --- | --- |
| `SUPER_ADMIN_CLAIMED` | `user` | First-run Super Admin password claimed |
| `AUTH_LOGIN_SUCCESS` / `AUTH_LOGIN_FAILED` / `AUTH_ACCOUNT_LOCKED` | `session` / `user` | Email/password sign-in outcome & 5-failure lockout |
| `AUTH_2FA_LOGIN_VERIFIED` | `session` | TOTP second factor verified during login |
| `TOTP_SETUP_INITIATED` / `TOTP_ENABLED` / `TOTP_DISABLED` | `user` | User TOTP 2FA lifecycle |
| `SIGN_OUT_EVERYWHERE` | `user` | `session_version` incremented & active sessions revoked |
| `USER_INVITE_ACTIVATED` | `user` | One-time invite token redeemed with strong password |
| `PASSWORD_RESET_REQUESTED` / `PASSWORD_RESET_COMPLETED` | `user` | Password recovery flow |
| `TEAM_USER_INVITED` | `user` | Tenant user/admin invited (`before`/`after` roles & permissions) |
| `USER_PERMISSIONS_UPDATED` | `user` | Role/override/status mutated (`before`/`after` diff) |
| `TENANT_BRANDING_UPDATED` | `tenant` | Workspace title/accent/timezone/masking updated |
| `ADMIN_TENANT_CREATED` / `ADMIN_TENANT_POLICY_UPDATED` / `ADMIN_TENANT_DELETED` | `tenant` | Super/Platform Admin tenant provisioning & policy changes |
| `ADMIN_TENANT_THEME_UPDATED` | `tenant_theme` | White-label theme updated |
| `ADMIN_TENANT_DOMAIN_ADDED` / `ADMIN_TENANT_DOMAIN_REMOVED` | `tenant_domain` | Custom hostname bound or removed |
| `ADMIN_TENANT_ADMIN_INVITED` | `user` | Initial Tenant Admin invitation issued |
| `PLATFORM_ADMIN_GRANTED` / `PLATFORM_ADMIN_UPDATED` / `PLATFORM_ADMIN_REVOKED` | `user` | Platform Admin capability & status mutations (`SUPER_ADMIN` only) |
| `IMPERSONATION_STARTED` / `IMPERSONATION_ENDED` | `impersonation_session` / `user` | Support view-as-tenant session boundaries |
| `LEADS_BATCH_IMPORTED` / `LEAD_FIELD_CREATED` / `DND_OPT_OUT_ADDED` | `lead_list` / `lead_field_definition` / `dnc_opt_out` | Lead upload, custom schema, and DND suppression |
| `UNMASKED_PII_ACCESSED` | `leads` / `call_logs` | Explicit `?unmask=true` PII view |
| `CAMPAIGN_CREATED` / `CAMPAIGN_START` / `CAMPAIGN_PAUSE` / `CAMPAIGN_STOP` / `CAMPAIGN_RUN_BATCH` | `campaign` | Campaign lifecycle and control-epoch transitions |
| `CALL_RECORDING_ACCESSED` | `call_log` | Audio stream accessed |
| `CALL_DISPOSITION_OVERRIDDEN` / `DISPOSITIONS_RECLASSIFIED` | `call_log` / `call_logs` | Manual override or automated rule reclassification |
| `INBOUND_ROUTE_CREATED` | `inbound_route` | DID routing rule added |
| `REPORT_EXPORTED` | `export_job` | Branded XLSX/CSV/PDF report generated |
| `ADMIN_PARTNER_MAPPING_UPDATED` / `ADMIN_AGENT_PROMPT_UPDATED` | `tenant_provider_config` / `agent` | Restricted engine driver or prompt changes |
| `DLQ_EVENT_REPLAYED` / `DLQ_EVENT_DISMISSED` | `dead_letter_event` | Operational dead-letter resolution |
| `RETENTION_PURGE_EXECUTED` | `system` | Automated DPDP retention cleanup |

---

## 5. Automated Isolation & RBAC Test Suite

Execute the automated security regression suite against the Express application and PostgreSQL database:

```bash
npm test
```

Covered assertions in `tests/security/tenant-isolation-rbac.test.ts`:
- Cross-tenant read & mutation isolation (Tenant A cannot inspect Tenant B calls, recordings, leads, campaigns, team members, or override Tenant B dispositions/campaigns/teams, and cannot reference Tenant B agents/lists when creating campaigns).
- Least-privilege enforcement (`403 Forbidden`) for `VIEWER` on lead import, DND edits, campaign control, report export, recording streaming, unmasked phone queries, prompt viewing, user management, billing, and `/api/admin/*`.
- `TENANT_ADMIN` boundary enforcement (`403 Forbidden` on `/api/admin/*` and prompt edits; scoped read-only `GET /api/audit-logs` strictly excluding other tenants; cross-tenant email invite hijack protection).
- Scoped `PLATFORM_ADMIN` capability enforcement (`403 Forbidden` on ungranted capabilities such as `manage_partners` and `impersonate_tenant`), `SUPER_ADMIN` Platform Admin CRUD/revoke, and audited impersonation propagating `impersonator_user_id` into `audit_logs` plus recursive secret redaction.
