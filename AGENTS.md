# Mirro — Project Ground Rules

- Follow [mirro_implementation_plan.md](./mirro_implementation_plan.md) as the source of truth for schema, API contracts, CRDT design, and 48-hour priorities.
- Use `pnpm workspaces + tsx` for dev (no Turborepo); compile production backend services with `tsc` and `apps/web` with Vite.
- Enforce **strict TypeScript** across `apps/web`, `apps/api`, `apps/sync`, `apps/worker`, and `packages/shared`.
- **Single CRDT write path:** Never write board objects straight to SQL. All REST eval hooks and AI commits route through `apps/sync` internal RPC.
- Use `LLM_PROVIDER=mock` in automated tests; keep `/api/eval/*` gated behind `ENABLE_EVAL_HOOKS === 'true'` (enabled on the eval deployment).
- Keep the repo clean and ready to push to the public GitHub repository created after the brief unlocked.
