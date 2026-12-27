# Mirro

Realtime collaborative whiteboard with an infinite Canvas 2D surface, Yjs CRDT synchronization, offline editing (`y-indexeddb`), server-enforced 4-role RBAC, comments with `@mentions`, version history, and an async AI facilitator.

## Architecture

```text
apps/web (React + Canvas 2D + rbush + Yjs + y-indexeddb)
   ├── REST (Bearer JWT) ────────► apps/api (Fastify + Drizzle + RBAC + /api/eval/*)
   └── WS (Sync/Awareness/Events) ► apps/sync (Yjs doc cache + Redis pub/sub + compaction)
                                         ▲
                                         │ Internal RPC (single CRDT write path)
                                         │
                                    apps/worker (BullMQ + mock|openai|gemini|groq + dagre)

Infrastructure: PostgreSQL 16 + Redis 7 (+ optional infra/nginx.conf for 2-node sync)
```

- **`packages/shared`**: Strict TypeScript types, Zod DTOs, WS message enums (`0=SYNC`, `1=AWARENESS`, `2=APP_EVENT`), CRDT origins, and RBAC helpers.
- **`apps/api`**: Auth (JWT), owner-scoped workspaces, boards, share links, optional email invites (`email.ts` via SMTP/Resend), server-enforced `owner`/`editor`/`commenter`/`viewer` RBAC, comments/`@mentions`/notifications, version history, AI job enqueue/undo, and env-gated `/api/eval/*`.
- **`apps/sync`**: In-memory `Y.Doc` cache (`objects: Y.Map<Y.Map<unknown>>`), WebSocket RBAC enforcement, Redis pub/sub bridging doc updates, awareness, app events, and live role changes across replicas, `BIGSERIAL`-watermark compaction, forward-diff version restore, and commit-time AI undo manifests.
- **`apps/worker`**: Async BullMQ worker implementing `cluster_stickies`, `text_to_diagram` (`dagre` layout), `summarize_board`, and bonus `critique_design`. Uses `LLM_PROVIDER=mock|openai|gemini|groq` (default model `llama-3.3-70b-versatile`).
- **`apps/web`**: DPR-scaled Canvas 2D renderer with bulk `rbush.load()`, cached text wrapping, flat offset shadows (no `shadowBlur`), LOD below `zoom < 0.35`, inline HTML `<textarea>` editor, connector auto-follow, frame child drag, `Retro`/`User Journey` templates, clamped PNG/SVG/PDF export, and bonus Voice-to-Sticky.

## Quick Start (Local)

```bash
# 1. Configure environment
cp .env.example .env
# Set ENABLE_EVAL_HOOKS=true to enable /api/eval/*

# 2. Start PostgreSQL 16 & Redis 7
docker compose up -d

# 3. Install dependencies & run migration
pnpm install
pnpm db:migrate

# 4. Run services (separate terminals)
pnpm dev:sync
pnpm dev:api
pnpm dev:worker
pnpm dev:web
```

Build & type-check everything:

```bash
pnpm typecheck && pnpm build
```

Benchmark a 2,000-object board:

```bash
pnpm seed:2k
```

Run tests:

```bash
pnpm test
pnpm test:e2e
```

## Cloud Deployment (Render + Vercel + Neon + Redis Cloud)

- **Frontend (`apps/web`) → Vercel:** Configured via `vercel.json` (repo root) and `apps/web/vercel.json` (SPA rewrites + `@mirro/shared` workspace build). Set `VITE_API_URL=https://<render-service>.onrender.com` and `VITE_SYNC_WS_URL=wss://<render-service>.onrender.com`.
- **Backend (`api` + `sync` + `worker`) → Render Free (Docker):** Configured via `Dockerfile`, `render.yaml`, and `infra/render-start.mjs`. Runs all 3 backend processes in one container behind a lightweight Node HTTP/WS proxy:
  - Routes `/ws/*` and WebSocket upgrades → `apps/sync` (`127.0.0.1:4001`)
  - Exposes `/ping` (liveness check that avoids waking Neon Postgres) and `/health/sync`
  - Blocks public `/internal/*` RPC routes (`404`)
  - Uses `--conditions=production` so Node loads compiled `packages/shared/dist/index.js`
  - Uses Neon **pooled** (`-pooler`) URL for `DATABASE_URL` (run `pnpm db:migrate` once with the **direct** URL) and Redis Cloud (`noeviction` policy) for `REDIS_URL`

## Automated Eval Hooks (`ENABLE_EVAL_HOOKS=true`)

- `POST /api/eval/session` → creates a workspace, board, and 4 users with UUID-unique emails; returns `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`.
- `GET /api/boards/:board_id/objects` → returns `{ objects: [{ id, type, x, y, w, h, text, ... }] }` from live `apps/sync` state.
- `POST /api/boards/:board_id/objects` → (`owner`/`editor`; `403` otherwise) routes through `apps/sync`, returns `{ id }`.
- `PATCH /api/boards/:board_id/objects/:id` → (`owner`/`editor`; `403` otherwise; `404` if missing) field-level `Y.Map` update through `apps/sync`.

All browser clients also support `/boards/:boardId?token=<jwt>` and `/share/:token`.

## Design Highlights

1. **How the CRDT resolves conflicts:** Each object is a field-level `Y.Map` inside `objects`. Concurrent edits to different fields (e.g., `text` and `x`) merge cleanly; same-field conflicts converge deterministically via Yjs Lamport timestamp + clientID ordering. Numeric `zIndex` replaces a `Y.Array` `zOrder` to prevent duplicate/orphan IDs during concurrent offline edits.
2. **How snapshots and updates are stored:** Full `Y.encodeStateAsUpdate` binaries are stored in `board_snapshots.state_bytes` (`is_version` separates manual checkpoints from auto-compaction). Incremental deltas are appended to `board_updates`. Compaction runs under a Redis lock strictly up to `BIGSERIAL` watermark `maxId` and deletes only `id <= maxId`, so concurrent writes on another sync replica are never dropped. Version restore computes a forward CRDT diff against the target snapshot so deleted objects are never resurrected.
3. **How AI edits stay undoable for everyone:** Local `Ctrl+Z` (`Y.UndoManager`) tracks only `'local'` origin so users never undo peers. Each AI action commits atomically inside `apps/sync` (`origin: ai:<jobId>`), skipping targets deleted while the LLM ran and recording commit-time `prev_fields` + `post_fields` in `ai_batches.undo_manifest`. Clicking **Undo AI Edit** claims `WHERE undone_at IS NULL` idempotently and reverts each field only if its live value still equals `post_fields` (preserving later manual edits) in a forward transaction (`origin: ai_undo:<jobId>`).
