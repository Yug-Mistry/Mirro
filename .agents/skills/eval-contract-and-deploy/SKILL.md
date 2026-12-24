---
name: eval-contract-and-deploy
description: Protect Mirro's exact automated eval test hooks, browser token handoff, health/shutdown hooks, 2-node Docker proxy, 2k benchmark script, and deployment checklist.
---

# Eval Contract & Deployment Guidelines

- **Exact env-gated eval hooks (`ENABLE_EVAL_HOOKS === 'true'`):**
  - `POST /api/eval/session`: Provision workspace, board, and 4 users with unique UUID-based emails (`eval-<role>-<uuid>@mirro.local`) to survive parallel calls. Return `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`.
  - `GET /api/boards/:board_id/objects`: Return `{ objects: [{ id, type, x, y, w, h, text, ... }] }` from live `apps/sync` state. Always include exact keys `id`, `type`, `x`, `y`, `w`, `h`, `text` (never `width`/`height`; default `text: ""` and numeric bounds even on connectors).
  - `POST /api/boards/:board_id/objects`: Roles `owner`/`editor` (`403` otherwise); sensible defaults if optional fields omitted; returns `{ id }`.
  - `PATCH /api/boards/:board_id/objects/:id`: Roles `owner`/`editor` (`403` otherwise); return **`404`** if `:id` does not exist (never create phantom objects).
- **Browser auth handoff:** Support `/boards/:boardId?token=<jwt>` (persist then strip from URL) and `/share/:token` (exchange share link for scoped guest JWT and redirect).
- **Health & ops:** Expose `GET /health` on both `apps/api` and `apps/sync` (checking Postgres + Redis), flush dirty docs on `SIGTERM`, enforce sensible Fastify body and WS payload limits, and keep `ENABLE_EVAL_HOOKS=true` set on the submitted eval deployment (`false` default).
- **2-node testing & 2k benchmark:**
  - Route `sync-1` and `sync-2` locally via `infra/nginx.conf` (or explicit WS ports) in `docker-compose.yml` to verify Redis pub/sub for both doc updates and awareness.
  - Keep `scripts/seed-2k.ts` runnable to verify `<2s` load and smooth panning at 2,000 objects before deploy.
- **Public repo check:** Verify the public GitHub repo was created after the brief unlocked and has a concise README with setup, architecture, CRDT/compaction/AI-undo explanation, and test commands.
