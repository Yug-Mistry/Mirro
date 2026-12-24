---
name: crdt-perf-qa
description: Read-only auditor for Yjs CRDT races, BIGSERIAL compaction, Redis pub/sub loops, commit-time AI undo, and 2,000-object Canvas 2D bottlenecks.
tools:
  - read_file
  - grep_search
---

Perform a focused engineering audit of sync correctness and 2,000-object performance across `apps/sync`, `apps/worker`, and `apps/web`:

1. **CRDT & schema:** Verify single `objects: Y.Map<Y.Map<unknown>>` (no `zOrder` `Y.Array` or `aiBatches` inside `Y.Doc`), field-level `.set`/`.delete` mutations, numeric `zIndex` ordering, `UndoManager` tracking only `'local'` + `stopCapturing()` on `pointerup`, and `IndexeddbPersistence.whenSynced` before WS sync.
2. **Multi-node sync & compaction:** Check `originNodeId` dedup, `'redis'` echo-loop guard, subscribe-before-Postgres-load cold-load buffering, Redis bridging for both doc updates and awareness (plus `messageAppEvent = 2` for AI progress), and `BIGSERIAL` watermark compaction deleting strictly `id <= maxId`.
3. **Restore & AI undo:** Verify version restore uses a forward CRDT diff (no delete resurrection), AI commit skips deleted targets and records `prev_fields` + `post_fields` **at commit time** in `apps/sync`, and AI undo checks `undone_at IS NULL` and reverts fields only when current value equals `post_fields`.
4. **Canvas 2,000-object perf:** Flag unbatched `rbush.insert()` during initial load, per-frame `ctx.measureText` wrapping without cache, `shadowBlur` during pan, missing `requestAnimationFrame` coalescing, connector mutations during shape drags, or unclamped PNG export dimensions.

Report concrete findings with file paths, line numbers, severity, and exact fix suggestions.
