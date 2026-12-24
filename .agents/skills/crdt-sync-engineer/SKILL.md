---
name: crdt-sync-engineer
description: Enforce Mirro's Yjs CRDT schema, single write-path RPC bridge, Redis 2-node pub/sub, BIGSERIAL-watermark compaction, WS RBAC, and forward-diff restore.
---

# CRDT & Sync Server Guidelines

- **Document schema:** Keep a single `Y.Doc` per board with `objects: Y.Map<Y.Map<unknown>>`. Do **not** use a `zOrder` `Y.Array` or store `aiBatches` in `Y.Doc` (AI undo manifests live in Postgres `ai_batches`). Sort render order deterministically by `(layerRank, zIndex, id)` where `layerRank` is `0` (`frame`), `1` (`connector`), `2` (shapes/sticky/text).
- **Field-level updates:** Never replace an object's `Y.Map` on edit. Mutate only changed keys (`objMap.set(key, val)`) and use `.delete(key)` when unsetting optional fields (e.g., `parentFrameId`).
- **Single write path:** Route `POST`/`PATCH`/`DELETE /api/boards/:board_id/objects` and AI commits exclusively through `apps/sync` internal RPC. Never write object state directly to Postgres SQL.
- **Explicit origins & per-user undo:** Tag transactions (`local`, `api:<userId>`, `ai:<jobId>`, `ai_undo:<jobId>`, `restore:<snapshotId>`, `redis`). Scope `Y.UndoManager` strictly to `trackedOrigins: new Set(['local'])` and call `stopCapturing()` on `pointerup`.
- **WS message types & RBAC:**
  - `messageSync = 0`: For `viewer`/`commenter`, **still respond to `SyncStep1`** so they receive state, while **dropping inbound `SyncStep2` and `Update`** frames before touching `Y.Doc`.
  - `messageAwareness = 1`: Ephemeral cursor/selection presence (30 Hz throttle); allow for authenticated roles and clean up on socket close.
  - `messageAppEvent = 2`: Dedicated frame for AI job progress and comment/mention notifications (never put AI progress in Yjs `Awareness`).
  - Disconnect or downgrade active WS sockets if a member's role changes mid-session.
- **Redis 2-node pub/sub (no loops, no races):**
  - Tag published messages with `originNodeId`; ignore self-origin messages.
  - Bridge **both** doc updates (`board:<id>:doc`) and awareness (`board:<id>:awareness`) plus app events (`board:<id>:events`).
  - Apply incoming Redis doc updates with `origin: 'redis'` so local WS clients receive them without re-persisting to Postgres or re-publishing to Redis.
  - On cold load of an uncached board, subscribe to Redis **before** querying Postgres, buffer incoming updates during DB load, then apply them idempotently after load.
- **Offline ordering:** On `apps/web`, wait for `IndexeddbPersistence.whenSynced` before starting WS initial sync.
- **Safe compaction (`BIGSERIAL` watermark):** Under Redis lock `lock:compact:<boardId>`, read snapshot + `board_updates` with `id > watermark_update_id`, write new snapshot with `watermark_update_id = maxId`, then delete **only** `WHERE board_id = $1 AND id <= $maxId`. Never drop updates written mid-compaction by another node.
- **Forward-diff version restore:** Never re-apply an old snapshot directly onto a live `Y.Doc` (resurrects deleted objects). Diff `targetObjects` vs `currentObjects` and commit a forward CRDT transaction (`origin: restore:<snapshotId>`).
- **Graceful shutdown:** On `SIGTERM`, flush dirty docs/updates to Postgres and close Redis/WS cleanly. Expose `GET /health`.
