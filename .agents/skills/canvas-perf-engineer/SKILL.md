---
name: canvas-perf-engineer
description: Build Mirro's HTML5 Canvas 2D whiteboard for smooth 2,000-object performance, reliable editing, offline UX, templates, exports, and voice-to-sticky.
---

# Canvas 2D & Frontend Performance Guidelines

- **2,000-object budget (`<2s` load, smooth panning):**
  - Single `<canvas>` scaled to `devicePixelRatio` with camera `{ x, y, zoom }` (wheel zoom toward cursor, fit-to-screen, zoom %).
  - On initial sync (`synced` event), bulk-load bounding boxes **once** via `rbush.load(items)` rather than 2,000 individual `insert()` calls. Maintain incrementally on subsequent Yjs `observeDeep` events and coalesce repaints with `requestAnimationFrame`.
  - **Cache wrapped text lines** keyed by `(objectId, text, w, fontSize)`—never run `ctx.measureText` word-wrapping per frame.
  - **No `shadowBlur` while panning:** Use flat offset shadows, and simplify text/arrowheads/shadows below `zoom < 0.35`.
- **Editing & interactions:**
  - Use a single positioned HTML `<textarea>` overlay synced to the selected object's screen transform for text editing (native IME, caret, selection, copy/paste). Commit to Yjs cleanly.
  - Compute **connector endpoints dynamically** at render time from `fromId`/`toId` bounds so dragging nodes sends zero connector mutations.
  - Dragging a `frame` moves its children (`parentFrameId === frame.id`) in the same `'local'` Yjs transaction. Deleting a frame clears orphaned `parentFrameId`; dangling connectors render/skip safely.
  - Coalesce drag/resize writes with `requestAnimationFrame` and call `undoManager.stopCapturing()` on `pointerup` so one drag = one undo step.
- **Offline & presence UX:** Show a clear connection badge (`Connected`, `Reconnecting`, `Offline — edits queued`), wait for `IndexeddbPersistence.whenSynced` before WS sync, and render remote cursors/names from awareness.
- **Templates & export (G1):**
  - Insert `Retro` and `User Journey` templates as a **single `'local'` Yjs transaction** so they sync live and undo cleanly.
  - Clamp offscreen PNG export dimensions (max `4096×4096`) to avoid OOM on 2,000-object boards; wrap PNG in `jspdf` for PDF; serialize primitives directly for SVG.
- **Voice to sticky (bonus):** Use browser Web Speech API (`SpeechRecognition`) to create a sticky note via a normal `'local'` Yjs transaction with graceful fallback if unsupported.
