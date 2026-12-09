# 05 · Campaign Engine, Hybrid Queue, Inbound Routing & Prompt Governance

## 1. Hybrid Calling Engine & Queue Topology
Flow Comm separates campaign scheduling governance from telephony/voice execution through a unified adapter layer (`src/server/adapters/*`) and a dual-mode dispatch queue (`src/server/lib/queue.ts`, `src/server/lib/campaign-engine.ts`):

- **Primary Production Driver (`bullmq` + `ioredis`)**: Activated automatically when `REDIS_URL` is configured. Uses job IDs equal to the deterministic idempotency key (`fc_dial_<campaignId>_<leadId>_att_<attemptNumber>`), exponential backoff configuration, and concurrency caps.
- **Resilient Preview / Fallback Driver (`campaign_dispatch_jobs`)**: When `REDIS_URL` is absent (such as local dev or single-container Cloud Run staging), jobs are persisted and scheduled inside Cloud SQL PostgreSQL (`campaign_dispatch_jobs`) with identical idempotency enforcement (`uq_cdj_idempotency`), exponential backoff timestamps (`next_run_at`), and dead-letter escalation.

## 2. Calling Windows, DND & Retry/DLQ Runbook
1. **Calling Windows & Scheduled Start**:
   - `evaluateTimeWindow(now, { timezone, startHHMM, endHHMM, days })` evaluates weekday (`mon`..`sun`) and local `HH:MM` inside the tenant's configured IANA timezone (default `Asia/Kolkata`) using `Intl.DateTimeFormat`.
   - Scheduled campaigns enforce `scheduled_start_at <= now` before batch dispatch unless manually overridden for QA testing (`bypassWindowCheck: true`).
2. **DND / Opt-Out Exclusions**:
   - Before every dial, the engine checks both lead-level flags (`dnd_flag`, `opt_out_flag`) and the tenant's HMAC-indexed `dnc_opt_outs` table. Matching numbers are marked `suppressed` and never dialed.
3. **Exponential Backoff & Dead-Letter Queue (DLQ)**:
   - Call outcomes (`busy`, `no_answer`, `failed`) are checked against `campaigns.retryable_statuses_json` and `attemptNumber < 1 + max_retries`.
   - Retry delay formula: `retry_interval_min * 2^(attemptNumber - 1)` when `retry_backoff_type === 'exponential'` (or flat `retry_interval_min` for `fixed`).
   - Exhausted retries or unrecoverable adapter errors escalate to `dead_letter_events` (`queue_name = 'campaign_outbound_dial'`) with sanitized/masked payloads (never exposing raw phones or external partner names).
   - Super/Platform Admins can inspect and **Replay** DLQ items via `POST /api/admin/dlq/:id/action`, resetting the lead to `pending` and re-queuing its dispatch job cleanly.
4. **<60s Pause, Resume & Stop SLA**:
   - Every control action (`start`, `resume`, `pause`, `stop`) atomically increments `campaigns.control_epoch` and updates `campaign_dispatch_jobs` statuses (`paused` / `cancelled` / `queued`).
   - Inside `processCampaignBatch`, `campaigns.status` and `control_epoch` are re-queried immediately before each lead dial so pauses and stops halt active loops in sub-second time.

## 3. Live Campaign Monitor
- Endpoint: `GET /api/campaigns/:id/monitor` (auto-polled in `CampaignsView.tsx` every 2.5s while `status === 'running'`).
- Computes real-time counters: `pending`, `dialed`, `connected`, `completed`, `failed`, `suppressed`, `queuedJobs`, `retryWaiting`, `dlqCount`, `dispositionCounts`, and `followupStats`.

## 4. Inbound Call Routing & Fallback
- Table: `inbound_routes` (`did_number`, `agent_id`, `business_hours_start`, `business_hours_end`, `business_days_json`, `timezone`, `fallback_action`, `fallback_message`, `active`).
- Evaluation (`evaluateAndRouteInboundCall`, `POST /api/inbound/simulate`):
  - Within business hours and active: routes inbound audio/turn through the assigned agent's adapter (`direction = 'inbound'`), evaluates disposition rules, computes usage billing, and triggers matching follow-up messages.
  - Outside business hours, paused, or on routing failure: plays/returns `fallback_message`, logs `INBOUND_FALLBACK_TRIGGERED` in the hash-chained audit trail, and records an inbound callback log cleanly.

## 5. Follow-Up Messaging & Cost Accounting
- Disposition-triggered rules (`followup_templates`) match call dispositions case-insensitively and interpolate `{{lead_name}}`, `{{disposition}}`, and tenant custom field keys (`{{field_key}}`).
- Deduplicated per call + template using `idempotency_key = fu_<callId>_<templateId>`.
- Delivery status transitions (`queued -> sent -> delivered | failed`) via `PATCH /api/followups/messages/:id/status` track `delivered_at` and calculate total messaging INR spend (`GET /api/followups` and `GET /api/billing`).

## 6. Browser Web Test Calls & Billing Exclusion
- `POST /api/agents/:id/web-test-call` lets authorized workspace users test any voice agent in-browser over native STT/LLM/TTS or mapped partner adapters.
- Saved test logs (`saveLog: true`) are strictly flagged `is_test_call = true`, `direction = 'web_test'`, `billable_sec = 0`, `tenant_charge_inr = '0.0000'`.
- All production reports (`/api/dashboard`, `/api/calls` default filter, `/api/billing`, `/api/reports/export`, and `/api/campaigns/:id/monitor`) enforce `is_test_call = false`.

## 7. White-Label Prompt Management, Diff & Engine Sync
- **Tenant Workspaces**: View prompts strictly read-only (`view_prompts` gated) with zero partner metadata or edit controls.
- **Super / Platform Admin Console**:
  - `POST /api/admin/agents/:id/prompt` creates an immutable entry in `agent_prompt_versions` and invokes `adapter.updateAgent(...)` when `syncToProvider` is true.
  - `GET /api/admin/agents/:id/versions?compareA=1&compareB=2` returns LCS line-by-line diff metadata (`src/shared/prompt-diff.ts`), `source_of_truth` (`platform | provider`), and `sync_status` (`synced | pending | failed`).
  - `POST /api/admin/agents/:id/sync` pushes the active prompt directly to the mapped voice engine; `POST /api/admin/agents/:id/rollback/:version` restores any historical revision and syncs it immediately.
