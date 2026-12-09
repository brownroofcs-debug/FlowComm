# Flow Comm — Phase 1: Architecture, Domain Resolution & Setup Guide

## 1. High-Level Architecture & White-Label Boundary
Flow Comm is a cloud-hosted, multi-tenant, white-label AI voice-campaign platform built with:
- **Frontend SPA (`src/App.tsx`, `src/client/`)**: React 19 + TypeScript + Tailwind CSS v4 using **Calm Enterprise Intelligence** design tokens (`src/index.css`), `Inter` + `JetBrains Mono` typography, and `Asia/Kolkata` (IST) / INR lakh-crore formatting.
- **API & Orchestration Server (`server.ts`, `src/server/`)**: Express + TypeScript serving Vite middleware in dev (`PORT=3000`) and compiled static assets (`dist/`) in production.
- **Database (`src/db/schema.ts`, `src/db/index.ts`)**: Cloud SQL PostgreSQL (`asia-southeast1`) via Drizzle ORM and `pg.Pool` (Object Method) with transaction-scoped `withTenantContext` (`app.current_tenant_id`, `app.current_user_id`, `app.current_role`).
- **Hard White-Label Isolation**: External partner names, driver codes, and upstream diagnostics never cross into tenant UI components, tenant API responses, exported files, or Vite client bundles (`src/shared/error-codes.ts`).

## 2. Phase 1 Database Tables
All core tables include compliance metadata (`data_classification`, `retention_days` where applicable, and UTC `created_at` / `updated_at` timestamps) plus indexes:
- `tenants`: Organization metadata, `brand_title`, `timezone` (`Asia/Kolkata` default), `retention_days` (`180` default), `rate_per_minute_inr`, `billing_pulse_sec`, `status` (`active` | `suspended`).
- `tenant_domains`: Custom hostnames (`voice.demostaffing.com`, `demostaffing.flowcomm.com`), `is_primary`, `verified`, `status`.
- `tenant_themes`: White-label branding (`product_name`, `logo_url`, `favicon_url`, `primary_color`, `accent_color`, `dark_primary_color`, `dark_accent_color`, `default_mode`).
- `users`: User identities, `system_role`, `preset_role`, `scrypt` `password_hash`, encrypted `totp_secret_enc`, `failed_login_attempts`, `locked_until`, `session_version`, `auth_provider`, `invite_token_hash`, `password_reset_token_hash`.
- `roles`, `permissions`, `user_permissions`: Normalized RBAC catalog + per-user permission overrides.
- `sessions`: Server-side opaque session ledger storing SHA-256 `token_hash`, `idle_expires_at`, `absolute_expires_at`, `two_factor_verified`, and `revoked_at`.
- `audit_logs`: Append-only hash-chained (`prev_hash`) security audit log.
- `partners` & `tenant_partner_accounts` (alongside `voice_providers` & `tenant_provider_configs`): Restricted Super/Platform Admin partner registry and AES-256-GCM encrypted credentials.

## 3. Domain-Based Tenant Resolution
1. Before rendering login, the client calls `GET /api/tenant/resolve` (supporting `?host=` / `?domain=` for preview testing or reading `X-Forwarded-Host` / `Host`).
2. Active mapped domains resolve the tenant's `tenant_themes` record and dynamically apply CSS variables (`--brand-primary`, `--brand-accent`), `document.title`, favicon, logo, and light/dark mode before login renders.
3. Unknown, unverified, or suspended domains/tenants return a neutral `404` `{ resolved: false, reason: 'unavailable' }` and render `UnknownDomainView` without leaking whether a domain exists or is suspended.

## 4. Environment Variables & Local/Cloud Setup
Configure secrets via environment variables (see `.env.example`):
- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` (plus `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` for Drizzle schema migrations).
- `GEMINI_API_KEY`: Server-side Gemini API credential.
- `ENCRYPTION_MASTER_KEY`: 32-byte hex/passphrase for AES-256-GCM field encryption and HMAC phone hashing.
- `SESSION_IDLE_MINUTES` (default `30`), `SESSION_ABSOLUTE_HOURS` (default `12`).
- `BOOTSTRAP_ADMIN_PASSWORD` (optional): When unset in preview, the login screen displays a one-time **First-Run Super Admin Setup** form that locks permanently once claimed.

## 5. Instructions to Run
1. Install dependencies: `npm install`
2. Push schema to PostgreSQL: `npx drizzle-kit push --config=src/db/drizzle.config.ts`
3. Apply DBA RLS & least-privilege script (`infra/postgres/rls-and-partitions.sql`) when running in production.
4. Start development server on port 3000: `npm run dev`
5. Build & verify production bundle: `npm run lint && npm run build && npm start`

## 6. Seeded Data (Idempotent Bootstrap)
- **Super Admin**: `superadmin@flowcomm.in` (claimable on first run or via `BOOTSTRAP_ADMIN_PASSWORD`; Google Sign-In auto-promotes the first workspace owner).
- **Demo Tenant**: `Demo Staffing Co` (`voice.demostaffing.com`, `demostaffing.flowcomm.com`, `Asia/Kolkata`, `180`-day retention) with:
  - **1 Tenant Admin**: `admin@demostaffing.in`
  - **2 Tenant Users**: `manager@demostaffing.in` (`CAMPAIGN_MANAGER`), `analyst@demostaffing.in` (`ANALYST`)
