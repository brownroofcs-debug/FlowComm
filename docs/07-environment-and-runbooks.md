# Environment Reference & Operations Runbooks

## Required & Optional Environment Variables (`.env.example`)
- **Database (Managed by AI Studio Cloud SQL)**: `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`.
- **AI & Voice**: `GEMINI_API_KEY` (required for default Native Voicebot LLM/TTS), plus optional `OPENAI_API_KEY`, `SARVAM_API_KEY`, `MURF_API_KEY`.
- **Encryption**: `ENCRYPTION_MASTER_KEY` (recommended 64-char hex 256-bit key in production).
- **External Partners**: `CLARITEL_API_BASE_URL`, `CLARITEL_API_KEY`, `CLARITEL_WEBHOOK_SECRET`.

## Runbooks
1. **Local Development**: `npm run dev` (starts Express + Vite on port `3000`).
2. **Schema Push**: `npx drizzle-kit push --config=src/db/drizzle.config.ts` (or `UpdateSchema` in AI Studio).
3. **DLQ Troubleshooting**: Open `Platform Admin -> Dead Letter Queue` to inspect sanitized payloads and `Replay` or `Dismiss` failed jobs.
4. **Retention Purge**: Trigger `Run Retention Purge Now` from `Platform Admin` or schedule via cron hitting `/api/admin/retention/run`.
