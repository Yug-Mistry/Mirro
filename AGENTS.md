# Mirro — Project Ground Rules

- Follow [mirro_implementation_plan.md](./mirro_implementation_plan.md) as the source of truth for schema, API contracts, and CRDT design.
- Use `pnpm workspaces + tsx` for dev (no Turborepo); compile production backend services with `tsc` and `apps/web` with Vite.
- Enforce **strict TypeScript** across `apps/web`, `apps/api`, `apps/sync`, `apps/worker`, and `packages/shared`.
- **Single CRDT write path:** Never write board objects straight to SQL. All REST eval hooks and AI commits route through `apps/sync` internal RPC.
- Use `LLM_PROVIDER=mock` in automated tests; keep `/api/eval/*` gated behind `ENABLE_EVAL_HOOKS === 'true'` (enabled on the eval deployment).
- Keep the repository clean, documented, and free of secrets or local `.env` files.
