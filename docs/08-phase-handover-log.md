# Flow Comm — 7-Phase Build & Handover Log

This log summarizes the completed implementation across all 7 delivery phases and points the receiving engineering team to the exact verification and production cutover steps.

## Phase Summary

| Phase | Scope Delivered | Primary Code & Handover Artifacts |
|---|---|---|
| **1. Infrastructure, DB & Security Baseline** | Cloud SQL PostgreSQL (`asia-southeast1`), 22 Drizzle tables, AES-256-GCM + HMAC crypto, SHA-256 hash-chained audit logs, white-label error mapper, RLS & monthly partition DDL | `src/db/schema.ts`, `src/db/index.ts`, `src/server/lib/crypto.ts`, `src/server/lib/audit.ts`, `src/shared/error-codes.ts`, `infra/postgres/rls-and-partitions.sql`, `docs/01-architecture-dataflow.md`, `docs/02-database-er-rls-partitioning.md` |
| **2. Auth, RBAC & Tenant Isolation** | Firebase Google Auth verification, RFC 6238 TOTP 2FA, "Sign Out Everywhere" session version control, 4-tier RBAC + per-user permission overrides, audited tenant impersonation | `src/server/middleware/auth.ts`, `src/shared/permissions.ts`, `src/client/context/AuthContext.tsx`, `src/client/features/TeamSecurityView.tsx`, `docs/03-security-vapt-compliance.md` |
| **3. Native Voicebot & Partner Adapters** | Unified `VoiceProviderAdapter` interface, modular Native Voicebot (`Gemini` + `OpenAI`/`Sarvam`/`Murf` driver slots), Claritel sandbox & webhook HMAC validation, Voxket/Aurexion stubs, opaque webhook router | `src/server/adapters/types.ts`, `src/server/adapters/native-voicebot.ts`, `src/server/adapters/claritel.ts`, `src/server/adapters/stubs.ts`, `src/server/adapters/registry.ts`, `docs/05-voice-adapters-and-native-bot.md` |
| **4. Leads, Custom Fields & Campaigns** | E.164 (`+91`) phone normalization, HMAC dedup & DND suppression, tenant custom fields, `<60s` `controlEpoch` campaign pause/stop, scheduled dispatch, real-time Gemini Web Test Call | `src/server/lib/campaign-engine.ts`, `src/client/features/LeadsView.tsx`, `src/client/features/CampaignsView.tsx`, `src/client/features/AgentsView.tsx` |
| **5. Dispositions, Inbound & Follow-Ups** | Ordered priority disposition rules, live transcript preview & bulk reclassification, manual override, inbound routing rules, WhatsApp/SMS follow-up templates & logs | `src/server/lib/dispositions.ts`, `src/client/features/CallsDispositionsView.tsx`, `src/client/features/InboundFollowupsView.tsx` |
| **6. Billing, Branded Exports & Admin Console** | Per-second INR billing (`Rs 3.30/min` + separate `18% GST`), 2-sheet `.xlsx` / `.csv` / `.pdf` exports, Super Admin console (Tenants, Retention, Platform Admins, Partners, Prompt Versioning & Rollback, Audit Logs, DLQ) | `src/server/lib/exports.ts`, `src/client/features/ReportsBillingView.tsx`, `src/client/features/AdminConsoleView.tsx`, `docs/04-api-and-permission-matrix.md` |
| **7. White-Label Polish, VAPT & Handover Docs** | Calm Enterprise Intelligence design tokens (Light/Dark), INR lakh/IST/DD MMM YYYY formatters, role-gated recording playback, zero partner leaks in client JS bundle, full runbooks & VAPT checklist | `src/index.css`, `src/shared/formatters.ts`, `docs/00-project-overview.md`, `docs/06-white-label-and-ui-standards.md`, `docs/07-environment-and-runbooks.md`, `security/vapt-checklist.md` |

## Engineering Handover Checklist
1. **Apply DBA DDL**: Execute `infra/postgres/rls-and-partitions.sql` as database owner to activate native PostgreSQL RLS policies and monthly `call_logs` partitioning.
2. **Provision Managed Secrets**: Store `APP_ENCRYPTION_KEY`, `HMAC_PEPPER`, `GEMINI_API_KEY`, and partner credentials in Cloud Secret Manager / KMS.
3. **Scale Out Async Workers**: Swap the in-process interval tick in `src/server/lib/campaign-engine.ts` to BullMQ/Redis worker pods sharing the `control_epoch` check before each dial.
4. **Object Storage Migration**: Configure GCS/S3 signed URL generation in `GET /api/calls/:id/recording` instead of base64 database blobs for production audio volume.
