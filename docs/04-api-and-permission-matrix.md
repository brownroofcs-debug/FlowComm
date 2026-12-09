# API & Permission Matrix

## System Roles
- `SUPER_ADMIN`: Full platform control, tenants, Platform Admins, Partners, billing margins, audit logs, DLQ.
- `PLATFORM_ADMIN`: Scoped by `platformPermissionsJson` (`manage_tenants`, `manage_partners`, `view_billing`, `view_audit_logs`, `impersonate_tenant`).
- `TENANT_ADMIN`: Full control over their own tenant's users, leads, campaigns, dispositions, inbound routes, reports. Read-only access to agent prompts.
- `TENANT_USER`: Preset role (`CAMPAIGN_MANAGER`, `ANALYST`, `VIEWER`) + per-user boolean overrides in `users.permissions_json`.

## Endpoint Guards (`src/server/routes/api.ts`)
- `GET /api/dashboard` -> `view_reports`
- `POST /api/leads/import` -> `upload_leads`
- `POST /api/leads/dnc`, `PATCH /api/calls/:id/disposition` -> `edit_leads`
- `POST /api/campaigns/:id/control` -> `start_pause_stop_campaigns`
- `POST /api/reports/export` -> `download_reports`
- `GET /api/billing` -> `view_billing`
- `GET/POST /api/team/*` -> `manage_users`
- `/api/admin/*` -> `SUPER_ADMIN` or `PLATFORM_ADMIN` with matching `platformPermissionsJson` flag (`403` for all tenant users).
