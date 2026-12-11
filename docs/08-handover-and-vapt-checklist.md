# Flow Comm — Final QA, VAPT & Production Handover Verification Matrix

Use this verification pack during final staging QA, external VAPT review, and production cutover.

---

## 1. Multi-Tenant Isolation & RBAC Verification
- **Domain Resolution Pre-Login**: Request `GET /api/tenant/resolve?host=voice.client.com` -> returns only white-label theme tokens and domain status; unverified/unknown domains return `404` without listing other tenants.
- **Cross-Tenant Read/Write Block**: Authenticate as Tenant A (`Admin` or `Campaign Manager`) and attempt to read, patch, dial, export, or play recordings belonging to Tenant B -> must return `403` or `404` with `FC_*` error code.
- **Server-Side Permission Toggles**: Disable `view_unmasked_phone`, `listen_recordings`, `read_transcripts`, `download_reports`, `start_pause_stop_campaigns`, or `manage_users` for a Tenant User -> verify both UI buttons hide AND direct `curl`/API calls return `403 FC_FORBIDDEN`.
- **Prompt View vs Edit Boundary**: Verify Tenant Admins with `view_prompts` can inspect prompt text/versions read-only, while `PUT/POST` prompt mutations return `403`.
- **PostgreSQL RLS Verification**: Apply `infra/postgres/least-privilege-roles.sql` and `infra/postgres/rls-and-partitions.sql`, connect as `flowcomm_app`, set `app.current_tenant_id`, and confirm `SELECT` from `call_logs` / `leads` returns zero rows from other tenants and `UPDATE/DELETE` on `audit_logs` is denied by PostgreSQL.

## 2. White-Label & PII Leakage Verification
- **Client Bundle Audit**: Build production assets (`npm run build`) and grep `dist/assets/*.js` for `claritel`, `voxket`, `aurexion`, `sarvam`, `murf`, `elevenlabs`, `deepgram`, `plivo`, `exotel`, `twilio` -> **must return 0 matches**.
- **Tenant API & Export Audit**: Inspect responses from `/api/agents`, `/api/campaigns`, `/api/calls`, `/api/reports/*`, `/api/billing`, and downloaded `.csv`/`.xlsx`/`.pdf` exports via `findWhiteLabelLeaks()` -> zero partner names, upstream refs, internal COGS, or margin keys.
- **Phone Masking & Log Redaction**: Confirm users without `view_unmasked_phone` see masked numbers (`+91 ••••••3210`) everywhere; confirm structured JSON logs (`src/server/lib/logger.ts`) scrub tokens, passwords, API keys, and E.164 phone numbers.

## 3. Campaign Engine, Dispositions & Voice Adapter Failover
- **Calling Window & DND Exclusion**: Schedule a campaign outside the tenant's active timezone window or with DND/opted-out leads -> verify engine holds out-of-window jobs and skips suppressed leads with zero dials.
- **< 60-Second Pause / Stop**: Pause or stop a running campaign -> `controlEpoch` increments immediately, active/pending dispatch jobs cancel or park cleanly, and no stale queued batch dials execute.
- **Disposition Priority & Manual Override Protection**: Run `POST /api/dispositions/reclassify` after changing priority rules -> auto-classified calls re-evaluate while `manualOverride = true` calls remain untouched.
- **Adapter Health & Failover**: Verify **Admin Console -> Partners & Native Engine** health check & polling fallback (`/api/admin/partners/capability-check`, `/api/admin/partners/poll`) gracefully log failures to `provider_sync_logs` and route unrecoverable dial failures to `dead_letter_events` (replayable in **Queue & DLQ Monitor**).

## 4. High-Volume Scale & Streaming Verification (1L Leads / 5L Calls / 50 Tenants)
- **Lead Upload Validation**: Reject non-CSV/Excel extensions (`.exe`, `.html`, `.js`), invalid MIME types, corrupt `.xlsx` headers, and oversized payloads (`> 25 MB`).
- **Streamed Exports**: Generate background `.xlsx`/`.csv`/`.pdf` exports via `/api/exports` using keyset cursor pagination (`id > cursor`) and verify multi-tab branded workbook streaming without excessive heap spikes.
- **Index Utilization**: Run `EXPLAIN ANALYZE` on tenant-filtered `call_logs` and `leads` queries to confirm `idx_calls_tenant_test_started` and `idx_leads_tenant_status_flags` index scans.
- **Monthly Partition Cutover**: For 5L+ historical calls and 180-day CERT-In retention purges, provision monthly `RANGE (started_at)` partitions per `infra/postgres/rls-and-partitions.sql`.

## 5. Production Cutover & Backup Verification
- [ ] Replace `ENCRYPTION_MASTER_KEY` with a KMS/Secret Manager 32-byte key.
- [ ] Run `infra/postgres/backup.sh` and test restoring into a staging database with `infra/postgres/restore.sh`.
- [ ] Confirm `/health` and `/ready` return HTTP `200` behind the load balancer.
- [ ] Confirm `REDIS_URL` and private S3/GCS media bucket credentials are active in production.
