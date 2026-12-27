# Mirro — Architecture Overview

Mirro is a multi-service, realtime collaborative whiteboard built around a **single Yjs CRDT write path**, PostgreSQL 16 snapshot + delta persistence, Redis 7 pub/sub & BullMQ queueing, an async AI facilitator worker, and an HTML5 Canvas 2D client tuned for 2,000-object boards.

---

## 1. System Topology

```mermaid
flowchart LR
  subgraph Client["apps/web (React + Vite + Canvas 2D)"]
    UI["Toolbar / SideDrawers / <textarea> Overlay"]
    Canvas["Canvas 2D + rbush + TextWrapCache"]
    YClient["Y.Doc + UndoManager + y-indexeddb"]
  end

  subgraph Edge["Optional 2-Node Proxy"]
    Nginx["infra/nginx.conf (:4005, ip_hash)"]
  end

  subgraph Services["Backend Services (Node.js + TypeScript)"]
    API["apps/api (:4000)\nFastify + JWT + RBAC + /api/eval/*"]
    Sync["apps/sync (:4001)\nY.Doc cache + WS + Internal RPC"]
    Worker["apps/worker\nBullMQ + LLM adapter + dagre"]
  end

  subgraph Infra["Data & Messaging"]
    PG[("PostgreSQL 16\nUsers, RBAC, Comments,\nSnapshots & Deltas, AI Jobs")]
    Redis[("Redis 7\nBullMQ Queue, Compaction Locks,\nDoc/Awareness/Events Pub/Sub")]
  end

  UI <--> Canvas
  Canvas <--> YClient
  YClient -- "REST (Bearer JWT)" --> API
  YClient <-- "WS (0=SYNC, 1=AWARENESS, 2=APP_EVENT)" --> Nginx
  Nginx <--> Sync
  API -- "Internal HTTP RPC\n(x-internal-secret, timingSafeEqual)" --> Sync
  Worker -- "Internal HTTP RPC\n(get objects / ai-commit / events)" --> Sync
  API -- "SQL (Drizzle ORM)" --> PG
  Sync -- "SQL (pg Pool)" --> PG
  Worker -- "SQL (pg Pool)" --> PG
  API -- "BullMQ Enqueue" --> Redis
  Worker <-- "BullMQ Consume" --> Redis
  Sync <-- "Pub/Sub (doc, awareness, events)" --> Redis
```

---

## 2. Workspace Packages & Responsibilities

| Package | Port | Role |
| :--- | :--- | :--- |
| `packages/shared` | — | Strict TS types, Zod schemas, WS message enums (`0/1/2`), CRDT origin helpers, `LAYER_RANK`, default object sizes/colors, RBAC capability helpers. |
| `apps/web` | `5173` | Infinite Canvas 2D whiteboard, `rbush` spatial index, `TextWrapCache`, inline `<textarea>` editor, `y-indexeddb` offline persistence, per-user `Y.UndoManager`, templates (`Retro`, `User Journey`), clamped PNG/SVG/PDF export, AI/Comments/History drawers, and bonus Voice-to-Sticky. |
| `apps/api` | `4000` | Auth (`jose` JWT + `bcryptjs`), owner-scoped workspaces, boards, share links, optional invite emails (`email.ts` via SMTP/Resend), 4-role RBAC + IDOR enforcement, comments/`@mentions`/notifications, version history, AI job enqueue/status/undo, env-gated `/api/eval/*`, and `GET /health`. |
| `apps/sync` | `4001` | In-memory `Y.Doc` cache per board, WS server with RBAC enforcement, Redis 2-node pub/sub bridge, `BIGSERIAL`-watermark snapshot compaction, forward-diff version restore, commit-time AI undo manifest writer, `GET /health`, and `SIGTERM` flush. |
| `apps/worker` | — | Async BullMQ worker (`mirro-ai-jobs`) running `cluster_stickies`, `text_to_diagram` (`dagre`), `summarize_board`, and bonus `critique_design` via `LLM_PROVIDER=mock|openai|gemini|groq`. |

All backend services (`apps/api`, `apps/sync`, `apps/worker`) load the repository root `.env` explicitly; `apps/web` sets `envDir: '../..'` in `vite.config.ts`.

---

## 3. Single CRDT Write Path

Board object state is **never** written directly to Postgres SQL by REST routes or AI workers. Every mutation flows through `apps/sync` internal RPC (`x-internal-secret` verified with `crypto.timingSafeEqual`):

- `GET /internal/docs/:boardId/objects`
- `POST /internal/docs/:boardId/mutate`
- `PATCH /internal/docs/:boardId/objects/:id` (returns `404` if missing — never creates phantom objects)
- `DELETE /internal/docs/:boardId/objects/:id` (also clears orphaned `parentFrameId`)
- `POST /internal/docs/:boardId/ai-commit`
- `POST /internal/docs/:boardId/ai-undo`
- `POST /internal/docs/:boardId/restore`
- `POST /internal/docs/:boardId/snapshot`
- `POST /internal/docs/:boardId/events`
- `POST /internal/docs/:boardId/role-change`

This guarantees automated REST eval tests, AI facilitator jobs, and live browser WebSocket clients converge on the exact same in-memory `Y.Doc`.

---

## 4. Yjs CRDT Model & Wire Protocol

### Document Schema
```ts
objects: Y.Map<Y.Map<unknown>> // keyed by objectId
```
Each object `Y.Map` stores exact keys `id`, `type`, `x`, `y`, `w`, `h`, `text`, plus `color`, `zIndex`, `createdAt`, `updatedAt`, and optional `parentFrameId`, `fromId`, `toId`.

- **Conflict resolution:** Edits mutate individual fields via `.set(k, v)` / `.delete(k)`. Concurrent edits to different fields (e.g., `text` and `x`) merge cleanly; same-field conflicts converge deterministically via Yjs Lamport timestamp + clientID ordering.
- **Deterministic draw order:** Render order sorts by `(LAYER_RANK[type], zIndex, id)` (`frame=0`, `connector=1`, shapes/sticky/text=`2`), avoiding `Y.Array` duplicate/orphan bugs from concurrent offline pushes.
- **Per-user undo/redo:** `Y.UndoManager` tracks only `trackedOrigins: new Set(['local'])` and calls `stopCapturing()` on `pointerup`, so pressing `Ctrl/Cmd+Z` never reverts teammates' edits, REST hooks, or AI commits.

### WebSocket Framing (`WS /ws/:boardId?token=<jwt>`)
| Type ID | Name | Behavior |
| :--- | :--- | :--- |
| `0` | `SYNC` | Yjs `SyncStep1`, `SyncStep2`, `Update`. Read-only roles (`viewer`, `commenter`) **still receive `SyncStep1` responses**; inbound `SyncStep2`/`Update` frames are dropped before touching `Y.Doc`. |
| `1` | `AWARENESS` | Ephemeral cursor/selection presence (throttled to 30 Hz), tracked per socket and removed on `close`/`error`. |
| `2` | `APP_EVENT` | JSON events for AI progress/completion/undo and notifications (kept separate from Yjs `Awareness`). |

### Offline Ordering (`apps/web`)
Clients hydrate `IndexeddbPersistence('mirro-board-' + boardId, doc)` and wait for `whenSynced` **before** opening the WebSocket, then exchange state vectors idempotently to merge offline edits.

---

## 5. Multi-Node Redis Pub/Sub

Each `apps/sync` instance generates a unique `originNodeId = randomUUID()` and bridges four Redis channels per board:
- `board:<boardId>:doc` — binary Yjs updates
- `board:<boardId>:awareness` — ephemeral cursor/selection updates
- `board:<boardId>:events` — `APP_EVENT` JSON frames
- `board:<boardId>:roles` — live role update / socket revocation broadcasts

Guards:
- **Dedup & echo-loop guard:** Messages with `originNodeId === self` are ignored. Incoming remote doc updates apply with `origin: 'redis'`, broadcasting to local WS clients **without** re-persisting to Postgres or re-publishing to Redis.
- **Cold-load race guard:** When loading an uncached board, `apps/sync` subscribes to Redis *before* reading Postgres, buffers incoming deltas during DB load, drains them idempotently, and deletes the buffer synchronously before registering the board in memory.
- **Live role updates:** `PUT /api/boards/:boardId/members/:userId` notifies `apps/sync` via `/internal/docs/:boardId/role-change` to update `conn.role` or close revoked sockets (`1008`).

---

## 6. Persistence, Compaction & Restore

- **`board_updates` (`BIGSERIAL id`):** Append-only incremental Yjs binary deltas (`BYTEA`).
- **`board_snapshots` (`watermark_update_id`):** Full `Y.encodeStateAsUpdate(doc)` binaries (`BYTEA`). `is_version = true` marks manual named checkpoints shown in Version History; `is_version = false` marks automatic compaction snapshots.

```mermaid
sequenceDiagram
  participant S as apps/sync
  participant R as Redis Lock
  participant PG as PostgreSQL

  S->>R: Acquire lock:compact:<boardId>
  S->>PG: Load latest snapshot (watermark, state_bytes)
  S->>PG: SELECT updates WHERE id > watermark AND created_at < now() - 5s
  Note over S: Merge updates into temp Y.Doc (maxId = last row id)
  S->>PG: BEGIN
  S->>PG: INSERT new snapshot (watermark_update_id = maxId)
  S->>PG: DELETE board_updates WHERE id <= maxId
  S->>PG: DELETE old auto snapshots (is_version=false, watermark < maxId)
  S->>PG: COMMIT
  S->>R: Release lock
```

- **MVCC safety:** The 5-second settlement window prevents dropping an in-flight insert whose `BIGSERIAL` ID was allocated before a faster concurrent commit.
- **Forward-diff version restore:** Restoring a snapshot loads the target bytes into a temp `Y.Doc`, diffs `targetObjects` vs live `objects`, and commits a forward transaction (`origin: restore:<snapshotId>`) so objects created after the snapshot are deleted rather than resurrected.

---

## 7. Async AI Facilitator & Collaborative Undo

1. Client calls `POST /api/boards/:boardId/ai/jobs` with an `idempotency_key` (Postgres `UNIQUE (board_id, requested_by, idempotency_key)` deduplicates retries).
2. `apps/worker` pulls the job from BullMQ, fetches live board objects from `apps/sync`, runs `LLM_PROVIDER=mock|openai|gemini|groq` with Zod validation (1 retry on schema failure), runs deterministic collision-free layout (`dagre` for diagrams, cluster grid at `maxX + 120` for clustering/summary), and emits progress via `APP_EVENT`.
3. `apps/worker` calls `POST /internal/docs/:boardId/ai-commit`:
   - Idempotent: checks if `ai_batches` already exists for `job_id`.
   - Skips objects deleted while the LLM ran (no resurrection).
   - Captures **commit-time** `prev_fields` and `post_fields` into `ai_batches.undo_manifest`.
   - Applies all creates & updates in **one atomic Yjs transaction** tagged `origin: ai:<jobId>`.
4. Clicking **Undo AI Edit** (`POST /api/boards/:boardId/ai/jobs/:jobId/undo`):
   - Claims `UPDATE ai_batches SET undone_at = now(), undone_by = $3 WHERE job_id = $1 AND board_id = $2 AND undone_at IS NULL RETURNING undo_manifest`.
   - Applies a forward transaction (`origin: ai_undo:<jobId>`): deletes `created_ids` (clearing orphaned `parentFrameId` references), and reverts each mutated field **only if its live value still equals `post_fields`** so subsequent manual edits are preserved.

---

## 8. Canvas 2D Performance (2,000 Objects)

- **Startup:** Bulk `rbush.load(items)` once on initial sync rather than 2,000 individual `insert()` calls.
- **Frame loop:** Viewport culling via `rbush.search()`, `requestAnimationFrame`-coalesced repaints, and LOD simplification at `zoom < 0.35`.
- **Rendering:** Cached wrapped text lines (`TextWrapCache`), `ctx.textAlign = 'center'` for `rect`/`ellipse`, flat offset shadows on stickies (no `shadowBlur`), and dynamic connector endpoints computed from `fromId`/`toId` bounds at render time.
- **Editing & Export:** Native HTML `<textarea>` overlay positioned over the active object; offscreen PNG/PDF export clamped to `4096×4096`.

---

## 9. Security & RBAC

| Role | Read Board / Comments | Create / Resolve Comments | Edit Objects / Versions / AI Jobs | Manage Members / Share Links / Delete Board |
| :--- | :---: | :---: | :---: | :---: |
| `owner` | Yes | Yes | Yes | Yes |
| `editor` | Yes | Yes | Yes | No (`403`) |
| `commenter` | Yes | Yes | No (`403` REST, WS dropped) | No (`403`) |
| `viewer` | Yes | No (`403`) | No (`403` REST, WS dropped) | No (`403`) |

- Production startup rejects default `dev-only-*` secrets (`JWT_SECRET`, `SYNC_INTERNAL_SECRET`).
- All board-scoped endpoints enforce IDOR checks (`comment.board_id`, `job.board_id`, `snapshot.board_id`, `notification.user_id`, `workspace.owner_id`).
- `/api/eval/*` is mounted **only** when `ENABLE_EVAL_HOOKS === 'true'`.

---

## 10. Single-Container Cloud Deployment (Free Tier)

For zero-cost PaaS deployment without a separate worker plan (`render.yaml`, `Dockerfile`, `infra/render-start.mjs`, `vercel.json`, `apps/web/vercel.json`):
- **Vercel** hosts the static `apps/web` Vite SPA (with SPA rewrites to `/index.html`).
- **Render Free (Docker)** runs `apps/sync` (`127.0.0.1:4001`), `apps/api` (`127.0.0.1:4000`), and `apps/worker` in a single container behind a zero-dependency Node HTTP/WS proxy that exposes `/ping` (no DB hit), `/health`, `/health/sync`, and `/ws/*` while returning `404` for public `/internal/*`.
- **Neon** provides managed PostgreSQL (pooled URL at runtime, direct URL for `pnpm db:migrate`).
- **Redis Cloud** provides managed Redis with `maxmemory-policy noeviction` for BullMQ and pub/sub.
