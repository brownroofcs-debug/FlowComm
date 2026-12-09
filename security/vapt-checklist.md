# Flow Comm — VAPT & Compliance Readiness Checklist

This checklist tracks security, privacy, white-label, and operational controls implemented in Flow Comm and identifies the DBA/infrastructure tasks required prior to external VAPT sign-off.

## 1. Hard White-Label Isolation
- [x] Zero external partner names (`Claritel`, `Voxket`, `Aurexion`, `Sarvam`, `Murf`, `OpenAI`) in tenant-facing UI components or Vite client bundle (`driverCatalog` fetched exclusively via Super Admin `/api/admin/partners`).
- [x] Tenant API payloads return only `Flow Comm` branded agent IDs, opaque call IDs (`FC-{id}`), and mapped `FC_*` error codes (`src/shared/error-codes.ts`).
- [x] Exported CSV, 2-sheet Excel (`.xlsx`), and PDF reports are branded with tenant `brandTitle` / `Flow Comm` and scrub upstream adapter/provider references.
- [x] Webhook ingress uses opaque routing tokens (`/webhooks/v1/:opaqueToken`) with no provider names in URL paths.

## 2. Authentication, Session & Access Control (OWASP ASVS L2)
- [x] Firebase Authentication ID tokens verified server-side via `firebase-admin` on every protected route (`src/server/middleware/auth.ts`).
- [x] Auth tokens stored strictly in React memory (`AuthContext.tsx`); never persisted in `localStorage` or `sessionStorage`.
- [x] RFC 6238 TOTP authenticator app 2FA (`/api/auth/totp/setup`, `/api/auth/totp/verify`) with AES-256-GCM encrypted TOTP secrets (`src/server/lib/crypto.ts`).
- [x] Global session revocation (`/api/auth/sign-out-everywhere`) increments `session_version` checked on every request.
- [x] Four-tier role hierarchy (`SUPER_ADMIN`, `PLATFORM_ADMIN`, `TENANT_ADMIN`, `TENANT_USER`) + preset roles + per-user permission overrides enforced server-side.
- [x] Tenant Admins can view agent prompts read-only (`view_prompts`) but are blocked (`403`) from editing prompts or viewing partner integrations.
- [x] Audited Super/Platform Admin tenant impersonation requires a written reason, logs immutable audit events, and restricts `X-Active-Tenant-Id` to privileged platform roles.

## 3. Multi-Tenant Data Isolation & Encryption
- [x] Application-layer `tenant_id` scoping + `withTenantContext` (`SET LOCAL app.current_tenant_id`) on tenant queries.
- [x] PostgreSQL Row-Level Security (RLS) policy SQL authored in `/infra/postgres/rls-and-partitions.sql` (apply via privileged DBA migration role).
- [x] AES-256-GCM field-level encryption for PII (`phone_e164_enc`, `transcript_enc`), TOTP secrets, and partner API credentials (`credentials_enc`).
- [x] Deterministic HMAC-SHA256 phone hashing (`phone_hash`) for deduplication and DND/opt-out suppression without storing plaintext numbers in indexes.
- [x] Role-gated call recording playback (`GET /api/calls/:id/recording` requires `listen_recordings`, checks tenant retention cutoff, and logs `CALL_RECORDING_ACCESSED`).

## 4. CERT-In, DPDP & Operational Hardening
- [x] UTC timestamps stored in PostgreSQL (`withTimezone: true`) and formatted in IST (`Asia/Kolkata`) across UI and exports.
- [x] Append-only `audit_logs` table with SHA-256 `prev_hash` chaining and sensitive-key redaction (`password`, `token`, `secret`, `apiKey`, `phone`, `prompt`).
- [x] Configurable per-tenant retention policy (default **180 days**) and automated purge execution (`POST /api/admin/retention/run`).
- [x] Security HTTP headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, HSTS in production) and Zod input validation.
- [ ] **Production Pending**: Enable KMS envelope encryption for `APP_ENCRYPTION_KEY`, attach Redis/BullMQ worker cluster for lakh-scale dialing, move binary audio blobs from `recording_audio_base64` to private GCS/S3 buckets with short-lived signed URLs, and apply `/infra/postgres/rls-and-partitions.sql` via DBA role.
