# Flow Comm — Phase 3 Handover: Leads, Custom Fields, DND & Disposition Engine

**Document Scope:** Phase 3 Data Ingestion, Lead Hygiene, DND Enforcement & Disposition Engine  
**Last Updated:** December 2026  

---

## 1. Per-Tenant Custom Lead Fields

Tenants define typed custom lead schemas in `lead_field_definitions` (`GET/POST/PATCH/DELETE /api/leads/fields`, gated by `edit_leads` on mutations).

| Column / Property | Purpose | Notes |
| --- | --- | --- |
| `field_key` | Normalized snake_case identifier (`^[a-z][a-z0-9_]{1,40}$`) | Used as template variable `{{field_key}}` |
| `field_type` | `text \| number \| date \| boolean \| choice` | Strictly validated on CSV/Excel import and inline edits |
| `required` | Rejects import rows missing a value | Categorized under `missing_required` in validation reports |
| `is_agent_var` (`pass_to_agent`) | Controls AI Voice Agent context injection | Storage-only fields (`false`) are stored encrypted/persisted in `custom_data_json` and **excluded** from `processCampaignBatch()` agent variables |
| `options_json` | Allowed enum values for `choice` fields | Case-insensitive match normalized to canonical choice label |
| `validation_rules_json` | Type-specific constraints | `minLength`, `maxLength`, `pattern` (text); `min`, `max` (number); `minDate`, `maxDate` (date) |

---

## 2. High-Volume CSV / Excel Import Pipeline (1 Lakh+ Rows)

Supported file types: `.csv`, `.txt`, `.xlsx`, `.xlsm` (parsed via streaming-friendly RFC-4180 CSV parser and `ExcelJS`).

### 2.1 Column Inspection & Auto-Mapping (`POST /api/leads/import/inspect`)
1. Parses uploaded CSV text or base64 Excel workbook (`express.json({ limit: '45mb' })`).
2. Returns `headers`, `totalRows`, `sampleRows`, tenant `fields`, and `autoMapping`.
3. Auto-matching maps normalized header aliases (`phone`, `mobile`, `contact_number`, `full_name`, `tags`, `dnd`, and tenant custom `fieldKey`/`label`) automatically while letting operators override mappings interactively before queuing.

### 2.2 Asynchronous Chunked Worker (`POST /api/leads/import`)
- Creates a `lead_lists` record and a `lead_import_jobs` job row (`status: 'queued'`) and returns immediately (`awaitCompletion: false` default) unless synchronous completion is requested.
- Background worker (`runLeadImportWorker`):
  1. Loads existing tenant `phone_hash` values for the target list (`leads`) and tenant DND registry (`dnc_opt_outs`).
  2. Processes rows in **1,000-row batches**, persisting `processed_rows` progress to PostgreSQL and yielding with `setImmediate()` between chunks so 100,000+ row files do not block API request loops.
  3. Performs bulk PostgreSQL `INSERT ...` in batches up to 500 valid rows per insert.
  4. Tracks categorized validation metrics on `lead_import_jobs`:
     - `valid_rows`
     - `duplicate_rows` (intra-batch or existing list duplicates via HMAC-SHA256 `phone_hash`)
     - `dnd_suppressed_rows` (matched against `dnc_opt_outs` or row `dnd` column)
     - `invalid_phone_rows` (failed E.164 validation)
     - `missing_required_rows` (missing tenant-required fields)
     - `invalid_type_rows` (failed type coercion or validation rules)
  5. Builds a CSV-formula-safe error report (`'=`, `'@`, `'\t`, `'\r` neutralized) capped cleanly at 25,000 error rows in `error_report_csv`, downloadable via `GET /api/leads/import/:jobId/errors.csv`.

---

## 3. E.164 Phone Normalization & DND / Opt-Out Enforcement

### 3.1 Phone Normalization (`normalizePhoneE164(raw, defaultCountryCode = '+91')`)
Implemented in `src/server/lib/crypto.ts`:
- Strips whitespace, hyphens, parentheses, and formatting characters.
- Preserves explicit `+` international numbers (`+[1-9]\d{7,14}`).
- Converts `00`-prefixed international dialing strings (`001...` → `+1...`).
- Strips leading `0` trunk prefixes (`09820445511` → `9820445511`).
- For India default `+91`, enforces strict 10-digit mobile allocation (`^[6-9]\d{9}$` → `+91XXXXXXXXXX`); numbers starting with `0–5` or non-10-digit local strings are rejected as invalid.
- Storage security:
  - Raw E.164 is encrypted at rest with AES-256-GCM (`phone_e164_enc`).
  - Lookup & deduplication use a keyed HMAC-SHA256 digest (`phone_hash`).
  - Default UI/export display uses `******XXXX` masking (`phone_masked`), unmasked only when `view_unmasked_phone` permission is granted (logged to `audit_logs`).

### 3.2 DND & Opt-Out Controls
- **Registry (`dnc_opt_outs`)**: Stores hashed + masked numbers per tenant (`POST /api/leads/dnc`, `DELETE /api/leads/dnc/:id`).
- **Bulk Check (`POST /api/leads/dnc/bulk-check`)**: Validates up to 5,000 numbers against tenant suppression state (`suppressed | clear | invalid`).
- **Directory Re-scan (`POST /api/leads/dnc/rescan`)**: Retroactively marks any matching pending leads as `suppressed`.
- **Campaign Dialing Gate**: `processCampaignBatch()` re-checks `lead.dndFlag`, `lead.optOutFlag`, and live `dnc_opt_outs` lookups immediately before dispatching every call.

---

## 4. Lead Directory Search, Bulk Edits & Branded Exports

- **Search & Filtering (`GET /api/leads/overview`)**: Supports `listId`, free-text `q` (across name, masked phone, tags, and custom field values), `status`, `dnd` (`clear | suppressed`), and `tag`.
- **Single & Bulk Edits (`PATCH /api/leads/:id`, `POST /api/leads/bulk-edit`)**: Add/remove tags (`tags_json`), transition statuses (`pending | dialed | completed | suppressed`), or apply bulk opt-out suppression (automatically inserting into `dnc_opt_outs`).
- **Branded Exports (`POST /api/leads/export`)**: Exports filtered leads as `.csv` or multi-column `.xlsx` (`ExcelJS`) using tenant `brandTitle`, tenant timezone (`Asia/Kolkata`), CSV formula neutralization, and strict `view_unmasked_phone` gating.

---

## 5. Tenant Disposition Engine & Re-Classification Pipeline

### 5.1 Tenant Disposition Status Catalog (`tenant_dispositions`)
- Each tenant receives default statuses (`Interested`, `Callback Scheduled`, `Follow Up` [Fallback], `Not Interested`, `DND / Opt-Out`, `Busy / No Answer`, `Wrong Number`) and may add, rename (cascading updates across rules and historical `call_logs`), reorder, or designate a custom Fallback status (`POST/PATCH/PUT/DELETE /api/dispositions/statuses*`).
- Deletion of the active Fallback status is blocked until another status is designated as Fallback.

### 5.2 Strict 4-Tier Evaluation Priority (`evaluateCallDispositionPure`)
All calls and live simulations (`POST /api/dispositions/preview`) are evaluated in deterministic priority order:

1. **Tier 1 — Manual Override (`manual_override = true`)**: Locks the operator-selected disposition (`PATCH /api/calls/:id/disposition`). Preserved across all automated re-classification jobs unless explicitly unlocked (`manualOverride: false`).
2. **Tier 2 — Voice Engine Outcome (`provider_disposition`)**: Normalized outcome returned directly by the active voice execution layer (exposed in white-label UI strictly as `"Voice Engine Outcome"` / `"Voice Engine Signal"` — never external partner names).
3. **Tier 3 — Ordered Rules (`disposition_rules`, sorted ascending by `priority`)**: Evaluates active rules across:
   - `call_status_match` (`any | completed | busy | no_answer | failed`)
   - `min_duration_sec` / `max_duration_sec` (talk time range)
   - `ai_outcome_match` (AI intent/outcome substring match)
   - `signal_match` (`none | dnd_opt_out | wrong_number | busy_no_answer`)
   - `extracted_field_key` + `extracted_field_op` (`equals | contains | exists | gt | lt`) + `extracted_field_value`
   - `keywords_json` (case-insensitive transcript match)
4. **Tier 4 — Tenant Fallback Status**: Assigned when no higher tier matches.

Every evaluation generates a human-readable **`disposition_reason`** explaining the exact tier, rule priority, and matched conditions (stored on `call_logs.disposition_reason` and surfaced in the Call Log & Detail Drawer).

### 5.3 Background Re-Classification Jobs (`disposition_reclass_jobs`)
- Automatically queued whenever a disposition status or ordered rule is created, updated, reordered, or deleted — or triggered manually via `POST /api/dispositions/reclassify`.
- Re-evaluates all non-test tenant calls in batches of 100 with `setImmediate()` yields, updates `call_logs.disposition` and `call_logs.disposition_reason`, preserves `manual_override = true` calls (`skipped_manual_count`), records per-disposition counts (`counts_by_disposition_json`) + sample explanations (`sample_explanations_json`), and logs `DISPOSITIONS_RECLASSIFIED` to `audit_logs`.
