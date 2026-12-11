# Flow Comm — White-Label Multi-Tenant AI Voice Campaign Platform

Flow Comm is a cloud-hosted, white-label, multi-tenant AI voice-campaign platform supporting a modular **Native Voicebot** alongside external voice partners behind a single unified adapter interface.

---

## Architecture Highlights
- **Hard White-Label Isolation**: Tenants access branded custom domains (`voice.client.com`) resolved before login with per-tenant themes (light/dark, logo, favicon, palette). External partner names, IDs, upstream URLs, and internal COGS/margins are strictly stripped at the API serializer and UI layers.
- **Unified Adapter Interface**: `src/server/adapters/` routes calls, agents, transcripts, recordings, web test calls, and WhatsApp/SMS follow-ups across the Native Voicebot (`Gemini`, `OpenAI`, `Sarvam`, `Murf` driver slots) and external adapters (`Claritel` + extensible partner stubs) behind opaque `/api/webhooks/v1/:opaqueToken` ingress routes.
- **Security & Compliance**: PostgreSQL Row-Level Security (`infra/postgres/rls-and-partitions.sql`), AES-256-GCM field/credential encryption, HMAC-SHA256 phone deduplication, TOTP 2FA, idle/absolute session governance, CERT-In SHA-256 hash-chained audit logs, DPDP retention purge, CSP + security headers, rate limiting, and redacted structured JSON logging.
- **Scale Ready (1L Leads, 5L Calls, 50 Tenants)**: Composite B-tree indexes, background chunked CSV/Excel import worker, `<60s` `controlEpoch` campaign pause/stop, streamed multi-tab Excel/CSV/PDF exports, and declarative monthly date partitioning DDL.

---

## Quick Start (Local / Developer Onboarding)

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment**:
   ```bash
   cp .env.example .env
   # Populate DATABASE_URL (or SQL_*), ENCRYPTION_MASTER_KEY (openssl rand -hex 32), and GEMINI_API_KEY
   ```
3. **Push schema & verify indexes**:
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
4. **Run automated test suites** (RBAC/isolation, leads/dispositions, campaigns/routing, adapters/white-label, reporting/billing, Phase 7 hardening/scale):
   ```bash
   npm run lint
   npm run build
   npm test
   ```
5. **Start development or production server (port `3000`)**:
   ```bash
   npm run dev
   # or production:
   npm run start
   ```

---

## Non-Technical Cloud / Docker Deployment Guide

1. **Provision PostgreSQL 16+ & Redis 7+** (or run the bundled stack via Docker Compose):
   - Set strong unique passwords and generate a 32-byte encryption key (`openssl rand -hex 32`) for `ENCRYPTION_MASTER_KEY`.
   - Store secrets in your cloud secret manager (e.g., Google Cloud Secret Manager) or `.env` on your private host.
2. **Launch with Docker Compose**:
   ```bash
   docker compose up -d --build
   ```
3. **Apply Database Hardening (One-Time DBA Step)**:
   - Run `infra/postgres/least-privilege-roles.sql` and `infra/postgres/rls-and-partitions.sql` as the PostgreSQL admin user so the runtime app runs under the non-superuser `flowcomm_app` role with Row-Level Security enforced.
4. **Verify Health Probes**:
   - Liveness: `GET /health` -> `200 { "ok": true, "status": "alive" }`
   - Readiness: `GET /ready` -> `200 { "ok": true, "status": "ready" }`
5. **First-Run Setup**:
   - Open your platform URL in a browser, claim the Super Admin credentials (or set `BOOTSTRAP_ADMIN_PASSWORD`), configure your Native Voicebot or partner adapters in **Admin Console -> Partners & Native Engine**, and provision your first white-label tenant.
6. **Scheduled Backups**:
   - Schedule `infra/postgres/backup.sh` via cron/Cloud Scheduler for encrypted daily `pg_dump` backups with SHA-256 verification.

---

## Documentation Index
Detailed architecture, security, RBAC, adapter, reporting, and VAPT handover docs live in `/docs/` and `/security/vapt-checklist.md`.
