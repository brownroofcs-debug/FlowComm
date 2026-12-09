# Architecture & Data Flow

## Runtime Topology
- **Client SPA (`src/client/`)**: React 19 + TypeScript + Tailwind CSS v4. Holds Firebase ID tokens strictly in memory (`tokenRef`), never `localStorage`.
- **Express Backend (`server.ts` & `src/server/`)**: Serves API endpoints under `/api/*`, verifies Firebase ID tokens via `firebase-admin`, resolves tenant context, enforces RBAC permissions, and serves Vite middleware in dev or built static assets in production.
- **PostgreSQL (`src/db/`)**: Cloud SQL PostgreSQL accessed via Drizzle ORM and `pg.Pool` (Object Method).
- **White-Label Error Boundary (`src/shared/error-codes.ts`)**: All tenant-facing errors pass through `toWhiteLabelError()` and `sanitizeStringForWhiteLabel()` to strip any partner strings or SQL diagnostics.

## Campaign Control Loop (<60s Stop/Pause)
1. `POST /api/campaigns/:id/control` increments `campaigns.control_epoch` atomically and updates `status`.
2. Before dialing each lead in `src/server/lib/campaign-engine.ts`, the worker re-queries `status` and `control_epoch` (and checks Redis `control_epoch` when scaled to BullMQ clusters).
3. Any mismatch halts further dialing immediately (<1s in-process, <5s in distributed workers).
