# Mirro — Implementation Plan (`PLAN.md`)

**Product:** Mirro — Realtime Collaborative Whiteboard with an AI Facilitator  
**Timebox:** 48 hours (2-day sprint)  
**Objective:** Deliver a production-ready, multi-service, Yjs CRDT-backed whiteboard that satisfies all mandatory requirements (M1–M6), high-ROI good-to-haves (G1–G2), bonus features (AI critique, voice-to-sticky, 2-node Redis pub/sub), exact automated REST/CRDT evaluation hooks, and live walkthrough inspections.

---

## 1. Executive Decisions & Scope Boundaries

To eliminate ambiguity and keep a 2-day build focused on the 100 base + 30 bonus evaluation points:

| Decision | Chosen Standard | Rationale |
| :--- | :--- | :--- |
| **CRDT Engine** | **Yjs** (`yjs` + `lib0` + `y-protocols`) | Mature binary encoding, compact payloads at 2,000 objects, built-in `UndoManager` origin filtering, clean IndexedDB offline persistence (`y-indexeddb`). |
| **Monorepo** | **pnpm workspaces + `tsx`** (skip Turborepo) | Shares TypeScript types, Zod schemas, and Yjs helpers across client, API, sync server, and AI worker without extra build-cache config overhead. |
| **Language** | **TypeScript (strict mode)** across all services | Single language reduces context switching and guarantees schema parity between REST, CRDT, and AI JSON outputs. |
| **Database** | **PostgreSQL 16 + Drizzle ORM** | Owns auth, RBAC, workspaces, boards, comments, mentions, notifications, AI jobs, version pointers, incremental CRDT update logs, and compacted snapshots (`BYTEA`). |
| **Cache / Queue / PubSub** | **Redis 7 + BullMQ** | Powers async AI job queueing, progress events, compaction locks, and **2-node sync server pub/sub** (doc updates + awareness). |
| **Canvas Renderer** | **HTML5 Canvas 2D + `rbush` spatial index + `<textarea>` overlay** | Meets `<2s` load and smooth panning at 2,000 objects with culling, text-wrap caching, and native DOM text/IME editing (no canvas caret/selection reinventing). |
| **AI Provider** | **`LLM_PROVIDER=mock\|openai\|gemini`** thin adapter | Keeps worker vendor-agnostic, enforces Zod validation before any CRDT write, and gives deterministic mock mode for CI/Playwright tests. |
| **Eval Hooks** | Env-gated via `ENABLE_EVAL_HOOKS` | `false` by default; **must be set to `true` on the eval deployment**. Routes directly through `apps/sync` so headless tests and browsers share the exact same live CRDT state. |

**Hour-0 Pre-flight Check:** Confirm the **public GitHub repository** was created *after* the brief unlocked.

**Out of scope for v1:** Real-time video/audio calling, `workspace_members` RBAC (workspaces are owner-managed; sharing happens via board-level `board_members` and share links), enterprise SSO/SCIM, custom plugins, third-party Jira/Slack integrations, and billing.

---

## 2. Multi-Service Architecture

```text
                       ┌──────────────────────────────────────────┐
                       │         Web Client (apps/web)            │
                       │  React + Canvas 2D + rbush + Yjs client  │
                       │  <textarea> editor + y-indexeddb offline │
                       └──────┬────────────────────────────┬──────┘
                              │ HTTPS (REST + Bearer)      │ WSS (Yjs + Awareness + AppEvents)
                              ▼                            ▼
┌────────────────────────────────────────┐   ┌──────────────────────────────────────┐
│           API Service (apps/api)       │   │     CRDT Sync Server (apps/sync)     │
│  Fastify + JWT/Share-Link RBAC         │◄─►│  WebSocket + Yjs doc cache           │
│  Workspaces, boards, comments, @ment.  │RPC│  Internal REST/AI-to-CRDT bridge     │
│  /api/eval/* + AI job enqueue/status   │   │  Commit-time AI undo manifest writer │
│  GET /health                           │   │  Redis Pub/Sub (doc + awareness)     │
└──────────┬──────────────────┬──────────┘   │  GET /health + SIGTERM flush         │
           │ SQL              │ BullMQ       └───────────────┬──────────────┬───────┘
           ▼                  ▼                              │ Snapshot/    │ Pub/Sub
┌──────────────────────┐  ┌──────────────────────────────────▼───┐  │ Delta I/O    ▼
│   PostgreSQL 16      │  │          AI Worker (apps/worker)     │  │    ┌───────────────┐
│  Auth, RBAC, boards, │  │  Clustering, text-to-diagram,        │  │    │    Redis 7    │
│  comments, mentions, │◄─┤  board summary, design critique      │◄─┴────┤  BullMQ jobs, │
│  versions, yjs_logs  │  │  Calls apps/sync internal RPC to     │       │  Yjs+aware    │
└──────────────────────┘  │  commit single tagged Yjs tx         │       │  pub/sub,lock │
                          └──────────────────────────────────────┘       └───────────────┘
```

### Service Responsibilities
1. **`apps/web` (Frontend):** Infinite pan/zoom canvas, 6 primitives (`sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`), sticky/stroke colors, inline `<textarea>` overlay editing, multi-select/move/resize, connector auto-follow, frame child dragging, per-user undo/redo, live cursors/names, offline editing queue via `y-indexeddb` + connection status pill, comments/`@mentions`/notifications UI, version history drawer, AI facilitator controls + progress bar, templates (`Retro`, `User Journey`), voice-to-sticky (bonus), and PNG/SVG/PDF export.
2. **`apps/api` (Core API):** Auth (JWT + password hash), workspaces (owner-scoped), boards, share links, server-enforced 4-role RBAC (`owner`, `editor`, `commenter`, `viewer`) with strict IDOR checks, comments/`@mentions`/notifications, `/api/eval/session`, `/api/boards/:boardId/objects` (proxied to `apps/sync` internal RPC), version history endpoints, AI job enqueue/status/undo endpoints, and `GET /health`.
3. **`apps/sync` (CRDT Sync Server):** Hosts active `Y.Doc` instances in memory, enforces RBAC on WebSocket upgrade and inbound sync messages, broadcasts Yjs updates, ephemeral awareness, and app events (`messageAppEvent = 2` for AI progress & notifications), runs **Redis pub/sub** fanout (both doc updates and awareness) across 2+ replicas, performs `BIGSERIAL`-watermark snapshot compaction, exposes internal HTTP RPC (`GET /internal/docs/:boardId/objects`, `POST /internal/docs/:boardId/mutate`, `PATCH /internal/docs/:boardId/objects/:id`, `DELETE /internal/docs/:boardId/objects/:id`, `POST /internal/docs/:boardId/ai-commit`, `POST /internal/docs/:boardId/restore`), records commit-time `ai_batches.undo_manifest`, exposes `GET /health`, and flushes dirty state on `SIGTERM`.
4. **`apps/worker` (Async AI Worker):** Consumes BullMQ jobs (`cluster_stickies`, `text_to_diagram`, `summarize_board`, and bonus `critique_design`), fetches the live board snapshot via `apps/sync`, runs LLM (or mock) structured generation + Zod validation + deterministic auto-layout, and posts proposed mutations to `apps/sync` (`ai-commit`), which skips any deleted objects, computes the **commit-time** `undo_manifest`, persists `ai_batches`, and commits a **single atomic Yjs transaction** tagged `ai:<jobId>`.
5. **`packages/shared` (Shared Library):** Zod schemas, TypeScript DTOs, Yjs document schema helpers, CRDT origin constants, WS message type enums, and deterministic layout/color constants.

---

## 3. Repository Structure

```text
mirro/
├── apps/
│   ├── web/                    # React 18 + Vite + Tailwind + Canvas 2D + Yjs
│   │   └── src/
│   │       ├── canvas/         # renderer.ts, textCache.ts, spatialIndex.ts, gestures.ts, export.ts, templates.ts
│   │       ├── collab/         # yjsClient.ts, undoManager.ts, awareness.ts, appEvents.ts
│   │       ├── components/     # Toolbar, TextEditorOverlay, SelectionBar, CommentsPanel, AiDrawer, HistoryModal, ConnectionBadge, VoiceButton
│   │       └── api/            # typed REST client + WS connector
│   ├── api/                    # Fastify REST API
│   │   └── src/
│   │       ├── routes/         # auth, workspaces, boards, objects, eval, comments, versions, ai, health
│   │       ├── middleware/     # auth.ts, rbac.ts, evalGate.ts
│   │       └── db/             # Drizzle schema, migrations, queries
│   ├── sync/                   # Fastify + ws + Yjs + ioredis
│   │   └── src/
│   │       ├── docManager.ts   # in-memory Y.Doc cache, cold-load buffer, compaction, SIGTERM flush
│   │       ├── wsServer.ts     # Yjs sync + awareness + appEvents + RBAC enforcement
│   │       ├── redisBridge.ts  # 2-node pub/sub for doc updates, awareness, app events & originNodeId dedup
│   │       └── internalRpc.ts  # single write path for API & Worker (incl. commit-time AI undo manifest)
│   └── worker/                 # BullMQ worker
│       └── src/
│           ├── jobs/           # clusterStickies.ts, textToDiagram.ts, summarizeBoard.ts, critiqueDesign.ts
│           ├── layout/         # clusterGrid.ts, dagLayout.ts, placement.ts
│           └── llm/            # provider.ts (mock|openai|gemini), schemas.ts
├── packages/
│   └── shared/                 # Zod schemas, Yjs helpers, WS enums, types, constants
├── scripts/
│   └── seed-2k.ts              # seeds a 2,000-object board & measures load time
├── infra/
│   └── nginx.conf              # local reverse proxy routing WS/RPC across sync-1 & sync-2
├── tests/
│   ├── unit/                   # layout, RBAC, Yjs merge, conditional AI undo, UndoManager tests
│   ├── integration/            # REST-to-CRDT, watermark compaction, restore, AI job lifecycle
│   └── e2e/                    # Playwright: 6-browser concurrent edit, offline merge, 2k perf, 2-node sync
├── docker-compose.yml          # postgres, redis, api, sync-1, sync-2, nginx, worker, web
├── pnpm-workspace.yaml
└── mirro_implementation_plan.md
```

---

## 4. Database Design (PostgreSQL 16 + Drizzle ORM)

```sql
CREATE TYPE board_role AS ENUM ('owner', 'editor', 'commenter', 'viewer');
CREATE TYPE ai_job_status AS ENUM ('QUEUED', 'RUNNING', 'COMMITTING', 'COMPLETED', 'FAILED', 'UNDONE');

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Workspaces are owner-scoped in v1 (sharing happens at the board level to stay within 2 days).
CREATE TABLE workspaces (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  owner_id   UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE boards (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  created_by   UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE board_members (
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       board_role NOT NULL,
  PRIMARY KEY (board_id, user_id)
);
CREATE INDEX idx_board_members_user ON board_members(user_id);

CREATE TABLE share_links (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  role       board_role NOT NULL CHECK (role <> 'owner'),
  expires_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CRDT Persistence: Snapshots + Incremental Updates (BIGSERIAL watermark prevents multi-node loss)
CREATE TABLE board_updates (
  id           BIGSERIAL PRIMARY KEY,
  board_id     UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  origin       TEXT NOT NULL,
  update_bytes BYTEA NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_updates_board_id ON board_updates(board_id, id ASC);

CREATE TABLE board_snapshots (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id            UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  watermark_update_id BIGINT NOT NULL DEFAULT 0, -- max board_updates.id merged into state_bytes
  label               TEXT,
  is_version          BOOLEAN NOT NULL DEFAULT false, -- true = manual named checkpoint shown in Version History
  state_bytes         BYTEA NOT NULL,               -- Y.encodeStateAsUpdate(doc)
  created_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_snapshots_board_watermark ON board_snapshots(board_id, watermark_update_id DESC);
CREATE INDEX idx_snapshots_versions ON board_snapshots(board_id, is_version, created_at DESC);

-- Comments, Mentions, Notifications
CREATE TABLE comments (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  object_id  TEXT NOT NULL,
  parent_id  UUID REFERENCES comments(id) ON DELETE CASCADE,
  author_id  UUID NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL,
  resolved   BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_comments_board_object ON comments(board_id, object_id, created_at ASC);

CREATE TABLE comment_mentions (
  comment_id        UUID NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  mentioned_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, mentioned_user_id)
);

CREATE TABLE notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id   UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,            -- 'mention' | 'comment_reply' | 'ai_complete'
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);

-- Async AI Jobs & Commit-Time Collaborative Undo Manifests
CREATE TABLE ai_jobs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id        UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  requested_by    UUID NOT NULL REFERENCES users(id),
  job_type        TEXT NOT NULL,       -- 'cluster_stickies' | 'text_to_diagram' | 'summarize_board' | 'critique_design'
  idempotency_key TEXT NOT NULL,
  status          ai_job_status NOT NULL DEFAULT 'QUEUED',
  progress        INT NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  stage           TEXT NOT NULL DEFAULT 'queued',
  input_json      JSONB NOT NULL,
  result_json     JSONB,
  error_message   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (board_id, requested_by, idempotency_key)
);
CREATE INDEX idx_ai_jobs_board_created ON ai_jobs(board_id, created_at DESC);

CREATE TABLE ai_batches (
  job_id        UUID PRIMARY KEY REFERENCES ai_jobs(id) ON DELETE CASCADE,
  board_id      UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  origin_tag    TEXT NOT NULL,         -- 'ai:<job_id>'
  undo_manifest JSONB NOT NULL,        -- captured AT COMMIT TIME: { created_ids: string[], mutated: [{ id, prev_fields, post_fields }] }
  undone_by     UUID REFERENCES users(id),
  undone_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 5. API Contracts

All protected routes require `Authorization: Bearer <jwt>`. Browser sessions also accept `/boards/:boardId?token=<jwt>` (immediately persisted to session/local storage and stripped from URL) and `/share/:token` (exchanges share link token for a scoped guest JWT and redirects to `/boards/:boardId`).

### Mandatory Eval Test Hooks (Env-Gated: `ENABLE_EVAL_HOOKS=true`)
* **`POST /api/eval/session`**
  * Creates a workspace, board, and 4 users with unique UUID-based emails (`eval-<role>-<uuid>@mirro.local` so concurrent calls never collide).
  * Returns `201`:
    ```json
    {
      "board_id": "uuid",
      "owner_token": "jwt",
      "editor_token": "jwt",
      "commenter_token": "jwt",
      "viewer_token": "jwt"
    }
    ```
* **`GET /api/boards/:board_id/objects`** (Roles: `owner`, `editor`, `commenter`, `viewer`)
  * Reads live objects from `apps/sync` internal RPC.
  * Returns `200`: `{"objects": [{"id", "type", "x", "y", "w", "h", "text", ...}]}`.
  * **Strict key guarantee:** Always include exact keys `id`, `type`, `x`, `y`, `w`, `h`, `text` (default `text: ""` and numeric bounds even for `connector`s—never rename `w`/`h` to `width`/`height`).
* **`POST /api/boards/:board_id/objects`** (Roles: `owner`, `editor`; others `403`)
  * Body: `{"type": "sticky|rect|ellipse|text|connector|frame", "x": 0, "y": 0, "w": 200, "h": 120, "text": "..."}` (sensible defaults if `w`, `h`, or `text` are omitted).
  * Applies through `apps/sync` CRDT transaction (`origin: api:<userId>`).
  * Returns `201`: `{"id": "obj_id"}`.
* **`PATCH /api/boards/:board_id/objects/:id`** (Roles: `owner`, `editor`; others `403`)
  * Body: partial object fields (`x`, `y`, `w`, `h`, `text`, `color`, `zIndex`, `parentFrameId`, `fromId`, `toId`).
  * Returns **`404`** if `:id` does not exist in the board's live `Y.Map` (never create phantom objects).
  * Applies field-level `Y.Map.set` through `apps/sync`.
  * Returns `200`: `{"id": "obj_id", "updated": true}`.
* **`DELETE /api/boards/:board_id/objects/:id`** (Roles: `owner`, `editor`; others `403`) — helper endpoint for completeness.

### Core Product APIs
* **Health:** `GET /health` on both `apps/api` and `apps/sync` (checks Postgres + Redis readiness).
* **Auth & Workspaces:** `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `GET/POST /api/workspaces`, `GET/POST /api/workspaces/:id/boards` (enforces `workspace.owner_id === req.user.id`), `DELETE /api/boards/:boardId` (`owner` only).
* **Permissions & Share Links:** `POST /api/boards/:boardId/share-links` (`owner` only), `GET /api/share/:token` (exchanges link for scoped JWT), `PUT /api/boards/:boardId/members/:userId` (`owner` only; disconnects/downgrades active WS sockets on role downgrade).
* **Comments & Notifications:**
  * `GET /api/boards/:boardId/comments` (all 4 roles)
  * `POST /api/boards/:boardId/comments` (`owner`, `editor`, `commenter`; `viewer` gets `403`) — parses `@mentions` against `board_members`, inserts `comment_mentions` + `notifications`, pushes `appEvent` via Redis.
  * `PATCH /api/comments/:id/resolve` (must verify caller has `owner|editor|commenter` on `comment.board_id`; `viewer` gets `403`).
  * `GET /api/notifications`, `POST /api/notifications/:id/read` (must verify `notification.user_id === req.user.id`).
* **Version History:**
  * `GET /api/boards/:boardId/versions` (returns manual versions `is_version = true` by default; optional `?includeAuto=true`).
  * `POST /api/boards/:boardId/versions` (`owner`, `editor` — creates named snapshot).
  * `POST /api/boards/:boardId/versions/:snapshotId/restore` (`owner`, `editor` — must verify `snapshot.board_id === boardId`).
* **AI Facilitator:**
  * `POST /api/boards/:boardId/ai/jobs` (`owner`, `editor`; handles unique `23505` idempotency conflict by returning the existing job).
  * `GET /api/boards/:boardId/ai/jobs/:jobId` (verifies board membership AND `job.board_id === boardId`).
  * `POST /api/boards/:boardId/ai/jobs/:jobId/undo` (`owner`, `editor`; idempotent collaborative undo).

---

## 6. Yjs CRDT Implementation Strategy

### Document Schema (Conflict-Free & Duplicate-Free)
```ts
// Root Y.Doc structure
objects: Y.Map<Y.Map<unknown>> // keyed by objectId
```
Each object `Y.Map` holds: `id`, `type`, `x`, `y`, `w`, `h`, `text`, `color`, `zIndex` (numeric), `createdAt`, `updatedAt`, plus optional `parentFrameId`, `fromId`, `toId`.
* **Why numeric `zIndex` instead of a `Y.Array`:** Render order is sorted deterministically by `(layerRank, zIndex, id)` where `layerRank` is `0` (`frame`), `1` (`connector`), `2` (shapes/sticky/text). Eliminates CRDT array duplicate/orphan ID bugs during concurrent offline edits and deletes.
* **Field-level updates:** Never replace an object's `Y.Map` on edit. Set only changed keys (`objMap.set('x', nextX)`). Concurrent edits to `text` and `x` merge cleanly; concurrent writes to the same field converge deterministically via Yjs Lamport timestamp + clientID LWW ordering.

### Wire Protocol & WS Message Types
* `messageSync = 0`: Yjs `SyncStep1`, `SyncStep2`, `Update`.
  * **RBAC subtlety:** For `viewer`/`commenter`, the server **must still respond to their `SyncStep1`** (so they receive initial board state and live broadcasts), while **dropping inbound `SyncStep2` and `Update` frames** before touching `Y.Doc`.
* `messageAwareness = 1`: Ephemeral presence `{ user: { id, name, color }, cursor: { x, y }, selection: string[] }` throttled to 30 Hz. Cleaned up on socket close. Explicitly permitted for all authenticated roles so participants can see each other (or optionally read-only cursors).
* `messageAppEvent = 2`: Dedicated custom frame for **AI job progress** (`{ type: 'ai_progress', jobId, status, progress, stage }`), **AI batch completion/undo**, and **comment/mention notifications**. Kept *out* of Yjs `Awareness` so progress isn't tied to socket lifetime.

### Multi-Node Redis Pub/Sub Rules (No Loops, No Races)
* Each `apps/sync` instance generates a unique `originNodeId = randomUUID()`.
* Publish doc updates on `board:<boardId>:doc`, awareness on `board:<boardId>:awareness`, and app events on `board:<boardId>:events` with `{ originNodeId, payloadBase64 }`.
* **Echo-loop guard:** Ignore messages where `originNodeId === self`. Apply incoming Redis doc updates with `origin: 'redis'` so local WS clients receive the broadcast **without** re-persisting to Postgres or re-publishing to Redis.
* **Cold-load race guard:** When loading an uncached `boardId`, subscribe to `board:<boardId>:doc` **before** querying Postgres; buffer any incoming Redis updates during the DB load; after loading snapshot + deltas, apply buffered updates idempotently.

### Offline, Reconnect & Per-User Undo/Redo
* **Offline ordering:** Client initializes `IndexeddbPersistence(boardId, ydoc)` and waits for `whenSynced` before starting WS initial sync, avoiding redundant empty state-vector roundtrips. Display a clear **Connection Status Pill** (`Connected` / `Reconnecting` / `Offline — edits queued`).
* **Per-user undo/redo:**
  ```ts
  const undoManager = new Y.UndoManager([objects], {
    trackedOrigins: new Set(['local']),
    captureTimeout: 400,
  });
  ```
  Peer updates (`sync`), REST updates (`api:<userId>`), and AI commits (`ai:<jobId>`) are excluded from local `Ctrl+Z`. Call `undoManager.stopCapturing()` on `pointerup` so an entire drag/resize gesture is **one** undo step.

### Safe Compaction (`BIGSERIAL` Watermark) & Forward-Diff Restore
* Trigger compaction when `board_updates` count for a board reaches `200` (or idle flush / manual named version), guarded by Redis distributed lock `lock:compact:<boardId>`.
* **Safe multi-node algorithm:**
  1. Read the latest snapshot `(watermark_update_id, state_bytes)`.
  2. Query `SELECT id, update_bytes FROM board_updates WHERE board_id = $1 AND id > $2 ORDER BY id ASC`.
  3. Apply snapshot + deltas into a temp `Y.Doc` (using `Y.mergeUpdates` when large), compute `maxId = lastRow.id`, and insert the new `board_snapshots` row with `watermark_update_id = maxId`.
  4. Delete only `DELETE FROM board_updates WHERE board_id = $1 AND id <= $2` (`maxId`) — **never** delete rows inserted by another node during compaction.
* **Forward-diff version restore (no delete resurrection):** Never re-apply an old snapshot directly onto a live `Y.Doc`. Instead, `apps/sync` loads the target snapshot bytes into a temp `Y.Doc`, diffs `targetObjects` vs `currentObjects`, and applies a **forward CRDT transaction** (`origin: restore:<snapshotId>`) that deletes objects added after that snapshot, recreates/restores changed fields, and removes keys via `.delete(k)` when absent in the target snapshot.

---

## 7. Frontend Implementation (`apps/web`)

* **Canvas 2D Engine + 2,000-Object Performance Budget:**
  * Single `<canvas>` scaled to `devicePixelRatio` with camera `{ x, y, zoom }` (wheel zoom toward cursor, zoom %, reset/fit-to-screen).
  * **Batch `rbush.load()`:** On initial sync (`synced` event), bulk-load all bounding boxes once with `rbush.load(items)` rather than 2,000 individual inserts. Update incrementally on subsequent Yjs `observeDeep` events and coalesce repaints via `requestAnimationFrame`.
  * **Text-wrap cache:** Never call `ctx.measureText` + word-wrapping per frame; cache wrapped lines keyed by `(objectId, text, w, fontSize)`.
  * **No `shadowBlur` while panning:** Use flat crisp offset shadows (or skip shadows/arrowheads/full text at `zoom < 0.35`).
* **Interactions & Editing:**
  * Tools: Select/marquee, pan (space/middle-drag), sticky note (with color picker), rectangle, ellipse, text, connector, frame.
  * **Inline `<textarea>` overlay:** Position a single HTML `<textarea>` over the active object using the screen transform for editing text (native IME, caret, selection, copy/paste). Commit to Yjs on edit/blur.
  * **Connector auto-follow:** Compute connector endpoints dynamically at render time from `fromId`/`toId` object bounds (zero CRDT writes while dragging connected shapes!).
  * **Frame & delete behavior:** Dragging a `frame` moves its children (`parentFrameId === frame.id`) in the same `'local'` Yjs transaction. Deleting a shape/frame clears orphaned `parentFrameId` references and renders/skips dangling connectors safely.
  * **Drag throttling:** Coalesce pointermove updates via `requestAnimationFrame` and call `undoManager.stopCapturing()` on `pointerup`.
  * Keyboard shortcuts: `V`, `S`, `R`, `O`, `T`, `C`, `F`, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Delete`.
* **Comments, Templates & Export:**
  * Comments drawer anchored to `object_id` (shows a *"target object deleted"* badge if missing), `@mention` autocomplete from board members, unread notification bell.
  * **Templates (G1):** `Retro` (Start/Stop/Continue frames + starter stickies) and `User Journey` inserted as a **single `'local'` Yjs transaction** so they sync live and undo cleanly.
  * **Export (G1):** PNG via offscreen canvas (**clamped to max `4096×4096`** to prevent OOM on 2,000-object boards); SVG via primitive serializer; PDF via `jspdf` wrapping the clamped PNG render.
  * **Voice to Sticky (Bonus):** Browser Web Speech API (`SpeechRecognition`) button creates a sticky note via a normal `'local'` Yjs transaction (Chromium supported; graceful tooltip fallback if unavailable).

---

## 8. AI Facilitator Workflows (`apps/worker`)

All jobs run asynchronously via BullMQ, emit progress (`0–100%` + `stage`) via Redis → `apps/sync` `messageAppEvent = 2` (with `GET .../ai/jobs/:jobId` polling fallback), validate LLM output with Zod, and retry schema errors once before marking `FAILED` with zero partial CRDT writes. `LLM_PROVIDER=mock` provides deterministic offline/test outputs.

1. **Sticky-Note Clustering (`cluster_stickies`):**
   * Reads selected `sticky` IDs (or all stickies if none selected; requires ≥2).
   * LLM groups IDs into labelled themes. Worker intersects returned IDs against requested stickies (ignores hallucinated IDs; puts any missed sticky into an *"Other"* cluster).
   * Computes non-overlapping placement to the right of unaffected board bounds (`maxX + 120`), creates labelled `frame` objects, and moves each sticky's `x, y, parentFrameId` in **one atomic commit**.
2. **Text-to-Diagram (`text_to_diagram`):**
   * Input: prompt + optional anchor `(x, y)`.
   * LLM outputs nodes (`rect`/`ellipse`/`text`) and edges (`connector`). Zod verifies all edge `fromId`/`toId` exist. Worker runs layered DAG layout (`dagre`) for zero overlap, then commits in one transaction.
3. **Board Summary (`summarize_board`):**
   * Reads frames + sticky/text content (**capped/deduplicated/sampled** so a 2,000-object board never blows LLM context limits or latency).
   * Places a summary `frame` + action-item cards at `maxX + 120` in one atomic transaction.
4. **Bonus — Design Critique (`critique_design`):**
   * Reuses the worker to inspect system-design shapes/connectors and writes structured critique comments anchored to relevant `object_id`s directly into the `comments` table + notifies the requester. (Highest-ROI bonus: ~1.5 hrs!)

### Commit-Time Collaborative AI Undo (No Stale Overwrites)
1. Worker calls `POST /internal/docs/:boardId/ai-commit` with proposed `{ creates, updates }`.
2. **`apps/sync` executes atomically at commit time:**
   * Skips any object in `updates` that was **deleted** while the LLM was running (no resurrection).
   * Captures current live `prev_fields` (using `null`/absent marker for previously unset keys like `parentFrameId`) and `post_fields` into `ai_batches.undo_manifest`.
   * Applies all creates & updates inside **one Yjs transaction** tagged `origin: ai:<jobId>`.
3. When any `owner`/`editor` clicks **Undo AI Edit** (`POST /api/boards/:boardId/ai/jobs/:jobId/undo`):
   * Postgres runs `UPDATE ai_batches SET undone_at = now(), undone_by = $2 WHERE job_id = $1 AND undone_at IS NULL RETURNING *` (idempotent even if two users click simultaneously).
   * `apps/sync` applies a forward CRDT transaction (`origin: ai_undo:<jobId>`): deletes `created_ids`, and for each field in `mutated`, reverts it to `prev_fields` (using `.delete(k)` if previously absent) **only if the current live value still equals `post_fields`** so manual edits made after the AI run are never silently clobbered.

---

## 9. Security & Permissions

* **Server-side RBAC matrix:**
  * `owner`: full access, manage members/share links, delete board, restore versions, AI jobs/undo, comments.
  * `editor`: create/edit/delete objects, comments, AI jobs/undo, restore versions.
  * `commenter`: read board, create/reply/resolve comments; **`403` on object edits, version restore, and AI jobs; inbound WS `SyncStep2`/`Update` dropped**.
  * `viewer`: read-only board & comments (**`403` on all mutations including comments**).
* **IDOR & scope enforcement:** Verify `board_id` ownership/match on comment resolve, AI job lookup, version restore, and `user_id` ownership on notification read.
* **WebSocket enforcement:** Verify JWT on upgrade; attach role; drop inbound `SyncStep2`/`Update` from `viewer`/`commenter` while still serving `SyncStep1` responses; disconnect/downgrade socket on role change.
* **Payload limits & Eval gate:** Enforce sensible Fastify JSON body and WS frame size limits; mount `/api/eval/*` **only** when `process.env.ENABLE_EVAL_HOOKS === 'true'`.

---

## 10. Testing Strategy

* **Unit (`vitest`):** RBAC matrix, Zod AI schemas, DAG/cluster non-overlap assertions, `zIndex` ordering, Yjs field-level merge, forward-diff restore (with deletions & unset keys), conditional AI undo, and `UndoManager` origin isolation.
* **Integration (`vitest` + Postgres/Redis + `LLM_PROVIDER=mock`):**
  * Parallel `POST /api/eval/session` provisioning + concurrent `POST`/`PATCH` (`404` on missing ID, `403` on `commenter`/`viewer`) hitting live `apps/sync` doc.
  * `BIGSERIAL` watermark compaction while concurrent deltas are written (zero lost updates) + reload fidelity.
  * AI job enqueue → commit-time `ai_batches` → double-click undo idempotency → manual post-AI edit preserved on undo.
* **E2E (`Playwright`):**
  * **6-browser concurrent edit test:** 6 contexts editing simultaneously + REST hooks; assert zero lost edits and identical state across all 6.
  * **Offline merge test:** Toggle offline, add/edit stickies, reconnect, assert merge.
  * **2,000-object perf test:** Run `scripts/seed-2k.ts`, measure load-to-interactive (`<2000ms`), pan viewport, assert zero console errors.
  * **2-node sync test:** Connect 2 browsers to `sync-1` and 2 to `sync-2` (via `infra/nginx.conf` or explicit ports); assert both doc updates **and** live cursors converge via Redis pub/sub.

---

## 11. Deployment Plan

* **Local Development:** `docker-compose.yml` running `postgres`, `redis`, `api`, `sync-1`, `sync-2`, `nginx` (`infra/nginx.conf` routing WS/RPC for 2-node testing), `worker`, and `web`.
* **Production Deployment:**
  * `apps/web` → Vercel / Cloudflare Pages.
  * `apps/api`, `apps/sync` (1 replica first, then scale to 2 replicas once Redis bridge is verified), `apps/worker` → Railway / Fly.io / Render.
  * Managed PostgreSQL 16 + Managed Redis 7.
  * Configure health probes (`GET /health`) and `SIGTERM` graceful flush on `apps/sync`.
* **Required Environment Variables:** `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `SYNC_INTERNAL_URL`, `SYNC_INTERNAL_SECRET`, `LLM_PROVIDER` (`mock|openai|gemini`), `LLM_API_KEY`, `CORS_ORIGIN`, `ENABLE_EVAL_HOOKS` (**set `true` on eval deployment; `false` default**).

---

## 12. 48-Hour Execution Schedule & Cutlines

**Bonus ROI Ranking:** (1) **AI critique leaving comments** (~1.5 hrs, reuses worker + comments), (2) **Voice to sticky** (~1 hr, browser Web Speech API), (3) **2-node Redis pub/sub** (architected from Day 1, verified via Docker + cloud replicas).

| Window | Focus | Exit Gate / Cutline |
| :--- | :--- | :--- |
| **Day 1 · Hr 0–4** | Hour-0 public repo check, pnpm workspaces, Docker (`postgres`, `redis`), Drizzle migrations, auth, owner-scoped workspaces, RBAC middleware, `/api/eval/session`, `/health` | `eval/session` returns 4 working tokens; unauthorized roles return `403`. |
| **Day 1 · Hr 4–10** | `apps/sync` (`Y.Doc` cache, WS RBAC w/ `SyncStep1` reply, `redisBridge` w/ `originNodeId` + awareness + `appEvents`, internal RPC), `apps/api` `/objects` proxy, snapshot + delta persistence | Concurrent REST `POST`/`PATCH` + 2 WS clients converge live; `404` on unknown `PATCH`. |
| **Day 1 · Hr 10–18** | `apps/web` Canvas 2D + `rbush` + 6 primitives + `<textarea>` editor + move/resize/marquee + connector auto-follow + frame drag + `UndoManager` + live cursors + `y-indexeddb` + connection pill | 2+ browsers edit concurrently with live cursors; offline edits merge cleanly. |
| **Day 2 · Hr 18–26** | `apps/worker` BullMQ + `mock\|openai\|gemini` adapter + Zod + `dagre`/grid layout + `cluster_stickies`, `text_to_diagram`, `summarize_board` + progress events + commit-time `ai_batches` conditional undo | All 3 AI workflows run async with progress, sync to all clients, and undo cleanly. |
| **Day 2 · Hr 26–32** | `BIGSERIAL` watermark compaction, forward-diff restore, comments/`@mentions`/notifications, 2 templates, clamped PNG/SVG/PDF export | Restore doesn't resurrect deletes; mentions trigger notifications; exports work. |
| **Day 2 · Hr 32–38** | `seed-2k.ts` benchmark (`<2s` load + text-wrap cache smooth pan), then **AI critique** + **voice-to-sticky** + verify `sync-1`/`sync-2` pub/sub | 2k board loads `<2s`; bonus features verified live. *(Cut voice before cutting core QA if behind.)* |
| **Day 2 · Hr 38–48** | Playwright 6-browser + offline + 2k + 2-node tests, cloud deploy with `ENABLE_EVAL_HOOKS=true`, smoke test live URL, README & walkthrough rehearsal | All eval hooks green on deployed URL; public repo clean & documented. |

---

## 13. Technical Risks & Mitigations

1. **Split-brain REST vs. CRDT:** Every mutation goes through `apps/sync` internal RPC; no direct DB writes to object state.
2. **Multi-node compaction dropping writes:** Use `board_updates.id` (`BIGSERIAL`) watermark, delete only `id <= maxId`, and buffer Redis messages during cold load.
3. **Redis echo loops & missing cross-node cursors:** `originNodeId` dedup, `'redis'` origin guard, and separate `awareness` pub/sub channel.
4. **Global undo or stale AI undo clobbering peers:** `UndoManager` tracks `'local'` only; AI commits record `prev_fields` + `post_fields` **at commit time** and revert conditionally (`undone_at IS NULL`).
5. **Delete resurrection on version restore:** Compute a forward CRDT diff from the target snapshot instead of re-applying raw snapshot bytes.
6. **Frame drops at 2,000 objects:** Canvas 2D + `rbush.load()` bulk init + cached wrapped text lines + no `shadowBlur` during pan + zoom-threshold LOD.
7. **Unauthorized WS/IDOR/eval access:** WS RBAC on upgrade + inbound `SyncStep2`/`Update`, strict board/user scope checks on all REST handlers, and `ENABLE_EVAL_HOOKS` gate.

---

## 14. Evaluation Checklist & Walkthrough Cheat Sheet

* [ ] **Auth & permissions (10 pts):** Server enforces `owner`, `editor`, `commenter`, `viewer` on REST, WS, comments, AI jobs, and share links.
* [ ] **Canvas (15 pts):** Pan/zoom, 6 primitives, inline text edit, select/move/resize, connector follow, frame drag, and per-user undo/redo.
* [ ] **Realtime sync & presence (20 pts):** 6+ browsers editing simultaneously with live cursors/names; exact eval hooks update live CRDT state with zero lost edits.
* [ ] **Offline, reconnect & history (12 pts):** `y-indexeddb` offline edits merge cleanly; `BIGSERIAL`-watermark compaction and forward-diff restore work.
* [ ] **Performance (8 pts):** 2,000-object board loads `<2s` and pans smoothly.
* [ ] **Comments (5 pts):** Object-anchored threads, `@mentions`, and notifications function end-to-end.
* [ ] **AI facilitator (20 pts):** Clustering, text-to-diagram, and board summary run async with progress, sync to all clients, and undo conditionally for everyone.
* [ ] **Engineering (10 pts):** Automated tests pass, live deployment has `ENABLE_EVAL_HOOKS=true` and `/health`, public repo created post-brief with clean README.
* [ ] **Bonus (+30 pts):** AI critique comments, voice-to-sticky, and 2-node Redis pub/sub (doc + awareness).

### Walkthrough Quick Answers
1. **How does the CRDT resolve a conflict?** Field-level `Y.Map` mutations mean concurrent edits to different fields (e.g. `text` and `x`) merge cleanly; same-field edits converge deterministically via Yjs Lamport timestamp + clientID LWW ordering; offline edits merge idempotently via state-vector exchange; `zIndex` avoids `Y.Array` duplicate IDs.
2. **How are snapshots and updates stored?** Full `Y.encodeStateAsUpdate` binaries live in `board_snapshots.state_bytes` (`is_version` separates manual checkpoints from auto-compaction); incremental deltas live in `board_updates.update_bytes`. Compaction merges under a Redis lock up to `BIGSERIAL` watermark `maxId` and deletes only `id <= maxId`, so concurrent writes on another node are never lost.
3. **How does the AI edit stay undoable for everyone?** Local `Ctrl+Z` tracks only `'local'` origin so users never undo peers. Each AI action lands as one atomic Yjs transaction (`origin: ai:<jobId>`) with a **commit-time** `ai_batches.undo_manifest` (`created_ids`, `mutated: [{ id, prev_fields, post_fields }]`). Clicking Undo runs an idempotent (`undone_at IS NULL`), field-conditional forward CRDT transaction (`origin: ai_undo:<jobId>`) so every client converges without clobbering later manual edits.
