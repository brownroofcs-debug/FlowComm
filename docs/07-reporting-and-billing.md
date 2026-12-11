# Flow Comm — Phase 6: Reporting, Streamed Branded Exports & Per-Tenant Billing

This document specifies the reporting, white-labeled export streaming, billing pulse calculation, and Super Admin governance analytics introduced in Phase 6 while maintaining full tenant isolation and white-label scrubbing.

---

## 1. Billing & GST Usage Engine (`src/shared/billing.ts`, `src/server/lib/billing-engine.ts`)

### Pulse-Based Telephony Calculation
- Each tenant configures:
  - `rate_per_minute_inr` (default `Rs 3.3000/min`, i.e., `Rs 0.0550/sec`)
  - `billing_pulse_sec` (`1`, `30`, or `60` seconds; default `1s`)
  - `gst_percent` (default `18.00%`)
  - `internal_cost_per_minute_inr` (restricted internal COGS for Super Admin margin tracking)
  - `show_usage_to_tenant` (boolean flag controlling tenant visibility of billing telemetry)
- Billable seconds formula:
  $$\text{billable\_sec} = \begin{cases} 0 & \text{if } \text{talk\_sec} = 0 \\ \text{talk\_sec} & \text{if } \text{pulse} = 1 \\ \lceil \text{talk\_sec} / \text{pulse} \rceil \times \text{pulse} & \text{otherwise} \end{cases}$$
- Call charge formula:
  - $\text{telephony\_charge\_inr} = \text{round}_4(\text{billable\_sec} \times \frac{\text{rate\_per\_minute\_inr}}{60})$
  - $\text{gst\_inr} = \text{round}_4(\text{telephony\_charge\_inr} \times \frac{\text{gst\_percent}}{100})$ (always itemized separately from voice rate)
  - $\text{total\_payable\_inr} = \text{telephony\_charge\_inr} + \text{messaging\_charge\_inr} + \text{gst\_inr}$
- Non-billable test calls (`is_test_call = true`) are automatically excluded from all dashboards, custom reports, exports, and billing statements.

### Indian Lakh Formatting & Monthly Statements
- Financial values render in `font-mono tabular-nums` using `formatInr` (`Rs 1,25,000.00`) and `formatInrLakhSummary` (`Rs 1.25 L`, `Rs 1.50 Cr`).
- `billing_statements` persists monthly per-tenant summaries (`period_month` in tenant timezone `YYYY-MM`, e.g., `2026-12`), unique `statement_number` (`FC-STMT-{SLUG}-{YYYYMM}`), itemized telephony, messaging, GST, total payable, and workflow states (`open` -> `finalized` -> `paid`).
- When `show_usage_to_tenant = false`, non-admin tenant users receive `403 FC_FORBIDDEN` on `GET /api/billing` and redacted (`null` / `0`) spend values across dashboards, calls, and exports.
- Internal COGS (`internalCostInr`, `internalCostPerMinuteInr`, `marginInr`, `marginPct`) are recursively stripped by `whiteLabelSanitizerMiddleware` for all non-admin roles.

---

## 2. Tenant Dashboard & Call Explorer (`src/server/lib/reporting.ts`)

- `GET /api/dashboard` aggregates strictly tenant-scoped production calls and supports filtering by `dateFrom`, `dateTo`, `campaignId`, and `disposition` (evaluated in `Asia/Kolkata` or the tenant's configured timezone):
  - **KPIs**: total calls, connected calls, connect rate %, total talk time, average duration, billable duration, active vs total campaigns, telephony spend (excl. GST), itemized GST.
  - **Charts & Breakdowns**: calls/day (`IST`), disposition breakdown with share %, lead conversion funnel (cohort -> dialed -> connected -> qualified -> follow-ups dispatched), best calling hours (`00:00..23:00` with peak highlights), per-campaign performance, and per-agent metrics.
- `GET /api/calls` & `GET /api/calls/:id`:
  - Full-text search (`q`) across `FC-{id}`, lead name, phone display, campaign, agent, and disposition; multi-filter (`status`, `disposition`, `direction`, `campaignId`, `dateFrom`, `dateTo`); server pagination (`page`, `pageSize`, `total`, `totalPages`).
  - Dynamic **Column Picker** on the UI (`Call ID`, `Lead & Phone`, `Campaign`, `Agent`, `Direction`, `Status`, `Disposition & Reason`, `Call Summary`, `Duration`, `Charge`, `Date & Time`).
  - **Call Detail Drawer** shows generated `summary`, structured `extractedVarsJson` viewer, manual disposition override, signed short-lived audio playback (`/api/calls/:id/recording-url`), and encrypted transcript turns.
  - Unmasked phone numbers require `view_unmasked_phone` and log `UNMASKED_PII_ACCESSED` in the hash-chained audit trail.

---

## 3. Custom Report Builder, Sharing & Scheduled Delivery

- `GET /api/reports` returns tenant `schemaColumns` dynamically merging `STANDARD_CALL_REPORT_COLUMNS` with all tenant custom lead fields (`cf_<field_key>` from `lead_field_definitions`).
- `POST /api/reports/run` executes flat or grouped (`none | day | campaign | agent | disposition | hour`) report queries with filter predicates, custom column projection, and dynamic sorting.
- `POST /api/reports/save` & `PATCH /api/reports/:id`:
  - Validates that `sharedUserIds` belong strictly to the active tenant (cross-tenant IDs are discarded).
  - Tenant Admins see all saved reports in their workspace; non-admin users see reports they created or reports explicitly shared with them via `shared_user_ids_json`.
- `POST /api/reports/:id/deliver-now` runs the saved report query, appends an immutable delivery snapshot to `report_deliveries`, updates `last_delivered_at` and `next_run_at`, and records `SCHEDULED_REPORT_DELIVERED` in `audit_logs`.

---

## 4. Streamed Branded Exports (1 Lakh+ Rows) (`src/server/lib/exports.ts`, `export-worker.ts`)

- `POST /api/reports/export` supports two execution modes:
  - `mode: 'sync'`: streams immediately to HTTP response and archives the encrypted artifact to the tenant vault.
  - `mode: 'async'`: enqueues a job (`202 Accepted`) processed in background batches of 2,500 rows via keyset cursor pagination (`id < cursorId`, up to 150,000 rows) while updating `processed_rows` / `total_rows`.
- **Branded Excel (`.xlsx`)** via `ExcelJS.stream.xlsx.WorkbookWriter`:
  1. `Summary` sheet: tenant brand header with `primaryColor`, KPI table, visual bar indicators (`█`), and campaign/disposition summaries.
  2. `Call Details` sheet: frozen header row (`ySplit: 1`), Excel auto-filter across all columns, dynamic column widths, standard + custom lead fields (`cf_*`), and CSV/XLSX formula-injection neutralization (`'`).
- **CSV & Branded PDF**: RFC 4180 formula-safe CSV and `PDFDocument` branded summary report with tenant accent header, KPI summary, disposition bar chart, and call log table.
- Completed exports are encrypted at rest via `archiveExportArtifact` (AES-256-GCM under `.storage/media/tenants/{tenantId}/exports/...`) and served via short-lived HMAC-SHA256 signed URLs (`GET /api/reports/exports/signed/:token`).

---

## 5. Super Admin Platform Overview (`GET /api/admin/overview`)

- Enforces `requireAdminAccess()`. Financial fields (`revenueInr`, `gstInr`, `internalCostInr`, `marginInr`, `marginPct`, per-tenant COGS/margin, and `monthlyStatements`) are returned strictly when `SUPER_ADMIN` or `PLATFORM_ADMIN` holds `view_billing`.
- Aggregates active/suspended tenant counts, today's call volume (IST), active campaigns, voice adapter/partner health (`provider_sync_logs` + `tenant_provider_configs`), open DLQ / failed import & export jobs, per-tenant margin breakdown, and monthly statement settlement actions (`POST /api/admin/billing/statements/:id/status`).
