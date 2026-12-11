# Flow Comm — Phase 5: Unified Voice Adapters, Media Storage & White-Label Guarantees

## 1. Architecture Overview

Flow Comm isolates all voice engine and telephony partner integrations behind one strict TypeScript adapter contract (`VoiceProviderAdapter` in `src/server/adapters/types.ts`). Every tenant interacts exclusively with internal domain models (`agents`, `campaigns`, `call_logs`, `followup_messages`, `tenantDispositions`) and never sees partner names, vendor URLs, internal cost structures, or external call reference prefixes.

```
Tenant / Campaign Engine
        │
        ▼ (Unified Domain Models)
VoiceProviderAdapter Registry (src/server/adapters/registry.ts)
  ├── NativeVoicebotAdapter   (Gemini / Sarvam / Murf / OpenAI modular pipeline)
  ├── ClaritelAdapter         (External REST + HMAC Webhooks + Polling + Sandbox)
  ├── VoxketAdapter           (External partner stub)
  ├── AurexionAdapter         (External partner stub)
  └── CustomPartnerStubAdapter (Dynamic Admin-registered partner stub)
```

---

## 2. Unified Adapter Interface Contract

`src/server/adapters/types.ts` defines the canonical methods every voice adapter implements:

1. `createAgent(ctx, input)` — Creates or registers an agent definition in the provider/engine store and returns `NormalizedAgent`.
2. `updateAgent(ctx, externalAgentRef, input)` — Syncs prompt, greeting, voice, or variable definitions.
3. `listAgents(ctx)` — Enumerates engine agents for reconciliation.
4. `pushLeadBatch(ctx, campaignId, leads)` — Dispatches normalized E.164 leads and `pass_to_agent` variables.
5. `startCampaign(ctx, campaign)` / `pauseCampaign(ctx, campaignId)` / `stopCampaign(ctx, campaignId)` — Propagates campaign control state and `controlEpoch`.
6. `startCallSession(ctx, params)` — Initiates an outbound, inbound, or web-test session lifecycle and returns `NormalizedCallSessionStart`.
7. `fetchCalls(ctx, sinceIso)` — Polling fallback to reconcile missed/delayed call logs.
8. `fetchRecording(ctx, externalCallRef)` / `fetchTranscript(ctx, externalCallRef)` — Retrieves call audio and structured turns for archival.
9. `handleWebhook(ctx, rawBody, headers)` — Verifies upstream HMAC/token signatures and produces `NormalizedWebhookEvent`.
10. `startWebCall(ctx, params)` — Executes interactive browser/inbound turn inference + optional audio synthesis, capturing server-only `costMetadata`.
11. `sendMessage(ctx, params)` — Dispatches WhatsApp/SMS follow-up notifications with idempotency keys.
12. `checkHealth(ctx)` — Runs live or sandbox capability diagnostics and returns latency and mode (`live | sandbox | stub`).

---

## 3. Native Voicebot Adapter (`NativeVoicebotAdapter`)

- **Modular Driver Selection**: Reads defaults from environment (`NATIVE_VOICEBOT_DEFAULT_STT`, `NATIVE_VOICEBOT_DEFAULT_LLM`, `NATIVE_VOICEBOT_DEFAULT_TTS`, `NATIVE_VOICEBOT_DEFAULT_TELEPHONY`) and per-tenant overrides from `tenant_provider_configs.engine_config_json` and `agents.engine_profile_json`.
- **Supported Drivers**:
  - **STT**: `gemini_transcribe`, `sarvam_saarika`, `openai_whisper`
  - **LLM**: `gemini_4_hydrogen`, `gemini_4_live`, `openai_gpt4o_mini`
  - **TTS**: `gemini_38_tts`, `sarvam_bulbul`, `murf_studio`
  - **Telephony**: `sip_trunk`, `webrtc`
- **Internal Compute & Margin Telemetry**: `calculateNativeCostMetadata` computes token estimates, synthesized character counts, STT/LLM/TTS/Telephony COGS in INR, and persists them inside `call_logs.cost_metadata_json`, `call_logs.internal_cost_inr`, and `call_logs.margin_inr`.
  - **Exposure Rule**: Cost metadata and margins are visible ONLY to `SUPER_ADMIN` / `PLATFORM_ADMIN` (with `manage_partners` or `view_billing`). Tenant responses automatically strip all internal cost fields.

---

## 4. Claritel Adapter (`ClaritelAdapter`) & External Stubs

### Claritel Endpoint & Credential Placeholders
Until external OpenAPI documentation is finalized, `src/server/adapters/claritel.ts` documents every upstream endpoint in `CLARITEL_ENDPOINTS` (`/v1/health`, `/v1/agents`, `/v1/campaigns/:id/leads`, `/v1/campaigns/:id/start|pause|stop`, `/v1/calls`, `/v1/calls/:ref/recording`, `/v1/calls/:ref/transcript`, `/v1/sessions`, `/v1/messages`).

- **Credentials**: Configured per tenant in **Super Admin -> Partners & Native Engine** (`baseUrl`, `apiKey`, `webhookSecret`) or via `CLARITEL_API_BASE_URL`, `CLARITEL_API_KEY`, `CLARITEL_WEBHOOK_SECRET`.
- **Local Sandbox Mode**: Automatically engages deterministic sandbox state when `baseUrl`/`apiKey` are absent so end-to-end dialing, webhook ingestion, polling fallback, and media archival work offline.
- **Security Controls**:
  - **SSRF Guard (`validatePartnerBaseUrl`)**: Enforces `https://` in production and blocks RFC1918/link-local/cloud metadata (`169.254.169.254`, `10.*`, `172.16-31.*`, `192.168.*`).
  - **Per-Tenant Sliding-Window Rate Limiter**: Enforces `tenant_provider_configs.rate_limit_per_sec` before dispatching HTTP requests.
  - **Retries & Idempotency**: Retries transient `5xx`/`429`/network failures with exponential backoff and caches lead-batch/session idempotency keys.
  - **Strict Webhook HMAC Verification**: When `webhookSecret` is configured, requests missing `x-claritel-signature` / `x-webhook-signature` or failing `crypto.timingSafeEqual` SHA-256 HMAC validation are rejected (`400`) and logged to `provider_sync_logs`.

### Normalization Mapping Tables (`src/server/adapters/mappings.ts`)
Each provider maintains explicit lookup tables for:
- `statusMap`: provider call status (`completed`, `ended`, `ringing_timeout`, `busy`, `declined`, `error`) → canonical status (`completed | no_answer | busy | failed`).
- `outcomeMap`: provider outcome tag (`interested`, `demo_booked`, `callback`, `not_interested`, `dnd_request`, `wrong_number`) → tenant disposition.
- `extractedFieldMap`: upstream custom variable names (`full_name`, `preferred_slot`, `company`) → normalized keys.

---

## 5. Adding a New External Voice Partner in Under 1 Day

1. **Create Adapter File**: Add `src/server/adapters/<partner>.ts` implementing `VoiceProviderAdapter` (start by copying `VoxketAdapter` or `ClaritelAdapter`).
2. **Add Normalization Mapping**: Add `<partner>` entry to `PROVIDER_MAPPINGS` in `src/server/adapters/mappings.ts`.
3. **Register Adapter & Leak Filter**:
   - Register in `ADAPTERS` inside `src/server/adapters/registry.ts`.
   - Add vendor names, domain prefixes, and reference prefixes (`<prefix>_*`) to `BASE_PARTNER_NAMES` / `REF_PREFIX_PATTERN` in `src/shared/error-codes.ts`.
4. **Provision or Register via Admin UI**: Either seed in `voice_providers` or click **Register External Partner** inside **Super Admin -> Partners & Native Engine**.
5. **Run Verification Suite**: Execute `npm test` to confirm automated white-label leak checks and webhook/polling checks pass cleanly.

---

## 6. Encrypted Media Storage & Signed URL Delivery

- **Storage Engine (`src/server/lib/media-storage.ts`)**:
  - Archives call recordings (`tenants/{tenantId}/calls/{callId}/recording.wav`) and transcripts (`.../transcript.json`).
  - Applies **AES-256-GCM envelope encryption** (`FCENC` header + random 12-byte IV + auth tag) prior to upload.
  - When `S3_BUCKET`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` are configured, uploads via AWS Signature V4 with `x-amz-server-side-encryption: AES256`.
  - Falls back cleanly to encrypted local object vault (`.storage/media/`) when S3 is not configured.
- **Short-Lived Signed Access**:
  - Tenants request `GET /api/calls/:id/recording-url` (`listen_recordings`) or `GET /api/calls/:id/transcript-url` (`read_transcripts`).
  - Platform enforces tenant scoping, DPDP retention window (`retention_days`), and logs issuance in `audit_logs`.
  - Returns `/api/media/signed/{hmacToken}` (default `120s` TTL). Tampered, expired, or retention-expired tokens are denied (`403` / `410`).

---

## 7. White-Label Sanitizer Middleware

`src/server/middleware/white-label-sanitizer.ts` wraps `res.json` on all `/api/*` endpoints (excluding `/api/admin/*` and `/api/webhooks/*`):
- Recursively strips restricted keys (`providerId`, `externalAgentRef`, `externalCallRef`, `engineProfileJson`, `engineSummary`, `credentialsEnc`, `costMetadata`, `opaqueWebhookToken`).
- Strips `internalCostInr`, `internalCostPerMinuteInr`, and `marginInr` except on `/api/billing` when authenticated as `SUPER_ADMIN` or `PLATFORM_ADMIN` with `view_billing`.
- Scrubs external partner names (`claritel`, `voxket`, `aurexion`, `sarvam`, `murf`, `openai`, `elevenlabs`, `plivo`, `exotel`, `twilio` plus any dynamically registered partner terms), external partner URLs, and upstream reference IDs (`clr_*`, `vx_*`, `aur_*`, `nv_agent_*`) from JSON payloads, error messages, and CSV/XLSX/PDF exports (`src/server/lib/exports.ts`).
