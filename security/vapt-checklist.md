# Flow Comm — VAPT & Compliance Readiness Checklist (Phase 7 Verified)

This checklist tracks security, privacy, white-label, scale, and operational controls implemented in Flow Comm and identifies the final DBA/infrastructure tasks during production cutover.

## 1. Hard White-Label Isolation
- [x] Zero external partner names (`Claritel`, `Voxket`, `Aurexion`, `Sarvam`, `Murf`, `OpenAI`, `ElevenLabs`, `Deepgram`, `Plivo`, `Exotel`, `Twilio`) in tenant-facing UI components or Vite client JS bundle (`driverCatalog` and `mappingSpecs` fetched exclusively via Super Admin `/api/admin/partners`).
- [x] Tenant API payloads pass through `whiteLabelSanitizerMiddleware` stripping forbidden keys (`providerId`, `externalAgentRef`, `internalCostInr`, `marginInr`, etc.) and scrubbing upstream URLs/tokens.
- [x] Exported CSV, branded Excel (`.xlsx`), and PDF reports use tenant `brandTitle` / `Flow Comm` and scrub upstream references.
- [x] Webhook ingress uses opaque routing tokens (`/api/webhooks/v1/:opaqueToken`) with zero partner names in URL paths.

## 2. Authentication, Session & Access Control (OWASP ASVS L2)
- [x] Dual auth architecture supporting Local Email/Password (scrypt + strong 12+ char policy + 5-attempt lockout) and Firebase ID tokens verified server-side (`src/server/middleware/auth.ts`).
- [x] RFC 6238 TOTP authenticator app 2FA (`/api/auth/totp/setup`, `/api/auth/totp/verify`, `/api/auth/login/2fa`) with AES-256-GCM encrypted TOTP secrets.
- [x] Server-side idle timeout (`30m` sliding) + absolute timeout (`12h`) + global "Sign Out Everywhere" revocation (`/api/auth/sign-out-everywhere`).
- [x] Four-tier role hierarchy (`SUPER_ADMIN`, `PLATFORM_ADMIN`, `TENANT_ADMIN`, `TENANT_USER`) + preset roles + per-user granular toggles enforced on every route.
- [x] Tenant Admins can view agent prompts read-only (`view_prompts`) and are blocked (`403`) from editing prompts or accessing partner endpoints.
- [x] Audited Super/Platform Admin tenant impersonation requires a written reason, expires automatically, and writes immutable audit records.

## 3. HTTP Security Headers, Rate Limiting & Upload Validation
- [x] Strict security headers on every response: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: microphone=(self), camera=()`, `Strict-Transport-Security`, and `x-powered-by` disabled.
- [x] Rate limiting enforced on authentication (`authRateLimit`), pre-auth domain resolution (`resolveRateLimit`), lead file uploads (`importRateLimit`), and API write routes (`apiWriteRateLimit`).
- [x] Strict upload validation on `/api/leads/import/inspect` and `/api/leads/import`: extension allowlist (`.csv`, `.xlsx`, `.xls`, `.xlsm`), MIME allowlist, 25 MB decoded byte cap, XLSX ZIP (`PK`) header check, and CSV formula injection neutralization.
- [x] SSRF validation (`validatePartnerBaseUrl` & `isSafeWebhookUrl`) and theme asset URL scheme validation blocking `javascript:` and `data:text/html` URIs.

## 4. Multi-Tenant Data Isolation, Encryption & Backups
- [x] Application-layer `tenant_id` scoping + `withTenantContext` (`SET LOCAL app.current_tenant_id`).
- [x] Complete PostgreSQL Row-Level Security (RLS) policy DDL covering all 34 tables (`infra/postgres/rls-and-partitions.sql`) + least-privilege non-superuser `flowcomm_app` role (`infra/postgres/least-privilege-roles.sql`).
- [x] AES-256-GCM field-level encryption for PII (`phone_e164_enc`, `transcript_enc`), TOTP secrets, and partner API credentials (`credentials_enc`).
- [x] Deterministic HMAC-SHA256 phone hashing (`phone_hash`) for deduplication and DND/opt-out suppression without storing plaintext numbers in indexes.
- [x] Encrypted recording & export vault with short-lived HMAC-signed access tokens (`GET /api/calls/:id/recording`, `GET /api/exports/:jobId/download`).
- [x] Automated compressed & encrypted PostgreSQL backup/restore scripts with SHA-256 checksums (`infra/postgres/backup.sh`, `infra/postgres/restore.sh`).

## 5. Observability, Scale & CERT-In Compliance
- [x] Liveness (`/health`, `/api/health`) and readiness (`/ready`, `/api/ready`) endpoints validating live PostgreSQL connectivity, queue runtime, and media storage status.
- [x] Structured JSON logger (`src/server/lib/logger.ts`) with recursive secret/token redaction and E.164 phone/email PII masking.
- [x] Super Admin Queue & DLQ Monitor (`/api/admin/queues` + Governance Console UI) displaying campaign dial queues, background import/export/reclass jobs, and DLQ replay/dismiss controls.
- [x] Composite PostgreSQL scale indexes (`idx_calls_tenant_test_started`, `idx_calls_tenant_status_started`, `idx_calls_tenant_disp_started`, `idx_leads_tenant_status_flags`, `idx_ej_tenant_created`, `idx_rd_tenant_delivered`, `idx_dlq_tenant_status_created`) and monthly range partitioning DDL for 5L+ call scale.
- [ ] **Production Cutover Step**: Apply `infra/postgres/least-privilege-roles.sql` and `infra/postgres/rls-and-partitions.sql` via DBA role, inject KMS-managed `ENCRYPTION_MASTER_KEY`, attach Redis & private S3/GCS bucket, and schedule `infra/postgres/backup.sh`.
