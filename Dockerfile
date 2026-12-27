# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate

# Copy workspace manifests first for layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/sync/package.json apps/sync/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile --ignore-scripts

# Copy source for shared + backend services
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/sync apps/sync
COPY apps/worker apps/worker

RUN pnpm --filter @mirro/shared build \
  && pnpm --filter @mirro/api build \
  && pnpm --filter @mirro/sync build \
  && pnpm --filter @mirro/worker build

# --- Runtime stage ---
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=10000

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder /app/apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder /app/apps/api/src/db/migrations ./apps/api/src/db/migrations
COPY --from=builder /app/apps/sync/package.json ./apps/sync/
COPY --from=builder /app/apps/sync/dist ./apps/sync/dist
COPY --from=builder /app/apps/sync/node_modules ./apps/sync/node_modules
COPY --from=builder /app/apps/worker/package.json ./apps/worker/
COPY --from=builder /app/apps/worker/dist ./apps/worker/dist
COPY --from=builder /app/apps/worker/node_modules ./apps/worker/node_modules
COPY infra/render-start.mjs ./infra/render-start.mjs

EXPOSE 10000

CMD ["node", "--max-old-space-size=64", "infra/render-start.mjs"]
