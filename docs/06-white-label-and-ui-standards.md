# White-Label & UI Design Standards (Calm Enterprise Intelligence)

## Token Architecture (`src/index.css`)
- All components consume CSS variables (`--brand-primary`, `--brand-primary-hover`, `--brand-accent`, `--bg-canvas`, `--bg-surface`, `--bg-subtle`, `--text-primary`, `--text-secondary`, `--border-subtle`).
- Tenant overrides dynamically update `--brand-primary` and `--brand-primary-hover` on `:root` at hydration.
- Protected Semantic Status Tokens (`Success`, `Warning`, `Danger`, `Info`, `Neutral`) remain immutable across tenants.

## Locale & Formatting (`src/shared/formatters.ts`)
- **Currency**: Traditional Indian numbering (`Rs 1,25,000`).
- **Timezone**: Default `Asia/Kolkata` (IST), stored in UTC.
- **Dates**: Strict `DD MMM YYYY` format.
- **White-Label Exports**: ExcelJS (`Summary` + `Call Details`), CSV, and PDFKit headers use `tenant.brandTitle` and never embed partner names or host platform watermarks.
