# Flow Comm — Phase 1: Security, RLS & VAPT Compliance Design

## 1. PostgreSQL Row-Level Security (RLS) & Least-Privilege Role
- Reference DDL lives in `infra/postgres/rls-and-partitions.sql`.
- Runtime database access uses a dedicated non-superuser role `flowcomm_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`) with `REVOKE UPDATE, DELETE ON TABLE audit_logs` to enforce append-only audit integrity.
- Every tenant-scoped table (`tenants`, `tenant_domains`, `tenant_themes`, `users`, `user_permissions`, `sessions`, `audit_logs`, `tenant_partner_accounts`, `leads`, `campaigns`, `call_logs`, etc.) enforces `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`.
- Policies scope rows to `NULLIF(current_setting('app.current_tenant_id', true), '')::integer`, while permitting authorized `SUPER_ADMIN`, `PLATFORM_ADMIN`, or scoped pre-auth contexts (`DOMAIN_RESOLVER`, `AUTH_LOGIN`) set via transaction-local `set_config(..., true)` in `src/db/index.ts`.

## 2. Authentication, Sessions & Extensible Auth Architecture
- **Password Policy**: Minimum 12 characters requiring uppercase, lowercase, numeric, and special characters (`validateStrongPassword` in `src/server/lib/crypto.ts`). Passwords are salted and hashed with Node `crypto.scryptSync` and verified using `crypto.timingSafeEqual`.
- **TOTP 2FA**: Built-in RFC 6238 authenticator app enrollment (`/api/auth/totp/setup`, `/api/auth/totp/verify`) with AES-256-GCM encrypted TOTP secrets and an enforced 5-minute HMAC-signed `challengeToken` step (`/api/auth/login/2fa`) during login.
- **Brute-Force Lockout & Rate Limiting**: Consecutive failed password or 2FA attempts increment `failed_login_attempts`; 5 failures lock the account for 15 minutes (`locked_until`). Auth and domain-resolution routes are protected by sliding-window IP rate limiters (`src/server/middleware/rate-limit.ts`).
- **Session Lifecycle**: Server-issued opaque tokens (`fc_sess_*`) are stored only as SHA-256 digests in `sessions` and held exclusively in React memory on the client (never `localStorage` or `sessionStorage`). Every request validates and slides `idle_expires_at` (30 min default) within `absolute_expires_at` (12 hr default).
- **Password Reset & Sign Out Everywhere**: Reset tokens are single-use SHA-256 hashes with a 30-minute TTL (`POST /api/auth/password-reset/request` & `confirm`). `POST /api/auth/sign-out-everywhere` revokes all active `sessions` rows and increments `users.session_version`.
- **Extensible Auth Providers (`src/server/auth/providers.ts`)**: `AuthProviderAdapter` abstracts `LocalPasswordProvider` and `FirebaseGoogleProvider`, with ready plug-in slots (`SamlProviderStub`, `OidcProviderStub`) for future enterprise SSO without modifying core user/session logic.

## 3. OWASP ASVS, CERT-In & DPDP Baseline Controls
- **HTTP Security Headers (`server.ts`)**: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security`.
- **Input Validation & Parameterized SQL**: Zod validation schemas on all endpoints; Drizzle ORM parameterized queries throughout.
- **URL Safety**: Dynamic tenant logos and favicons are validated (`isSafeMediaUrl`) to allow only `https:`, `http:`, or `data:image/` schemes and block `javascript:` URIs.
- **Immutable Hash-Chained Audit Logging (`src/server/lib/audit.ts`)**: Records UTC timestamps, actor/impersonator IDs, client IP, user-agent, redacted metadata (stripping passwords, tokens, keys, phone numbers, prompts), and SHA-256 `prev_hash` chaining.
- **Data Classification & Retention**: Every Phase 1 table tags records with `data_classification` and supports configurable per-tenant retention (`180` days default) enforced via `POST /api/admin/retention/run`.
