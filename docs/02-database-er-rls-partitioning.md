# Database Schema, Encryption & RLS / Partitioning

## Schema Location
All relational tables are defined in `src/db/schema.ts` and managed via `src/db/drizzle.config.ts`.

## Field-Level Encryption & Hashing (`src/server/lib/crypto.ts`)
- **AES-256-GCM**: `leads.phone_e164_enc`, `call_logs.phone_e164_enc`, `call_logs.transcript_enc`, `users.totp_secret_enc`, and `tenant_provider_configs.credentials_enc`.
- **HMAC-SHA256**: `leads.phone_hash` and `dnc_opt_outs.phone_hash` enable deterministic duplicate detection and DND suppression without exposing plaintext phone numbers in indexes.

## PostgreSQL RLS & Monthly Partitioning
- `src/db/index.ts` exports `withTenantContext(ctx, fn)` setting `app.current_tenant_id`, `app.current_user_id`, and `app.current_role` transaction-locally (`SET LOCAL`).
- For production DBA deployments with superuser privileges, apply `infra/postgres/rls-and-partitions.sql` to enforce PostgreSQL Row-Level Security policies and monthly range partitions on `call_logs` and `audit_logs`.
