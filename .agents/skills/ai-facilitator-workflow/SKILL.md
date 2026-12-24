---
name: ai-facilitator-workflow
description: Implement async clustering, text-to-diagram, board summarization, and design critique as validated, atomic, collaboratively undoable CRDT edits.
---

# AI Facilitator Workflow Guidelines

- **Adapter & deterministic tests:** Route LLM calls through `apps/worker/src/llm/provider.ts` supporting `LLM_PROVIDER=mock|openai|gemini`. Validate every structured output with Zod; retry schema errors once, then mark `FAILED` with zero partial CRDT writes.
- **Job lifecycle & idempotency:** Persist `ai_jobs` status (`QUEUED`, `RUNNING`, `COMMITTING`, `COMPLETED`, `FAILED`, `UNDONE`), `progress` (0–100), `stage`, and `UNIQUE (board_id, requested_by, idempotency_key)`. Handle Postgres `23505` unique violations by returning the existing job.
- **Progress delivery:** Emit progress over Redis → `apps/sync` custom `messageAppEvent = 2` (never Yjs `Awareness`), with `GET /api/boards/:boardId/ai/jobs/:jobId` polling as fallback.
- **Workflow rules:**
  - `cluster_stickies`: Require ≥2 stickies. Intersect LLM-returned IDs against requested stickies (drop hallucinated IDs; place missed stickies in an `"Other"` cluster). Place labelled frames at `maxX + 120` of unaffected board bounds.
  - `text_to_diagram`: Validate all connector `fromId`/`toId` exist in the output graph. Run deterministic layered DAG layout (`dagre`) before commit.
  - `summarize_board`: Cap/deduplicate/sample content before prompting so a 2,000-object board never blows context limits or times out. Place summary frame + action items at `maxX + 120`.
  - `critique_design` *(bonus)*: Inspect system-design shapes/connectors and write anchored critique rows directly into `comments` + notify the requester.
- **Commit-time undo manifest (no stale overwrites):**
  - Worker posts proposed `{ creates, updates }` to `POST /internal/docs/:boardId/ai-commit`.
  - **`apps/sync` executes at commit time:** Skip any object in `updates` deleted while the LLM ran (no resurrection). Capture live `prev_fields` (marking absent keys so undo calls `.delete(k)`) and `post_fields` into `ai_batches.undo_manifest`. Apply everything in **one atomic Yjs transaction** tagged `origin: ai:<jobId>`.
- **Collaborative idempotent undo:**
  - Guard `POST /api/boards/:boardId/ai/jobs/:jobId/undo` with `UPDATE ai_batches SET undone_at = now(), undone_by = $2 WHERE job_id = $1 AND undone_at IS NULL RETURNING *`.
  - Apply a forward CRDT transaction (`origin: ai_undo:<jobId>`): delete `created_ids`, and revert each mutated field to `prev_fields` (`.delete(k)` if previously absent) **only if the live value still equals `post_fields`**, preserving later manual edits.
