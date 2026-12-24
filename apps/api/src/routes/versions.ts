import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { canEditBoard, createVersionSchema } from '@mirro/shared';
import { db } from '../db/index.js';
import { boardSnapshots } from '../db/schema.js';
import { env } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { requireBoardRole } from '../middleware/rbac.js';

export async function versionRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { boardId: string }; Querystring: { includeAuto?: string } }>(
    '/api/boards/:boardId/versions',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const includeAuto = request.query.includeAuto === 'true';
      const whereClause = includeAuto
        ? eq(boardSnapshots.boardId, request.params.boardId)
        : and(
            eq(boardSnapshots.boardId, request.params.boardId),
            eq(boardSnapshots.isVersion, true),
          );

      const list = await db
        .select({
          id: boardSnapshots.id,
          board_id: boardSnapshots.boardId,
          label: boardSnapshots.label,
          is_version: boardSnapshots.isVersion,
          watermark_update_id: boardSnapshots.watermarkUpdateId,
          created_by: boardSnapshots.createdBy,
          created_at: boardSnapshots.createdAt,
        })
        .from(boardSnapshots)
        .where(whereClause)
        .orderBy(desc(boardSnapshots.createdAt))
        .limit(50);

      return {
        versions: list.map((v) => ({
          ...v,
          watermark_update_id: v.watermark_update_id.toString(),
        })),
      };
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/versions',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const parsed = createVersionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid version label', details: parsed.error.flatten() });
      }

      const res = await fetch(
        `${env.SYNC_INTERNAL_URL}/internal/docs/${encodeURIComponent(request.params.boardId)}/snapshot`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-secret': env.SYNC_INTERNAL_SECRET,
          },
          body: JSON.stringify({
            label: parsed.data.label,
            createdBy: request.user!.sub,
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return reply.code(res.status).send({ version: body });
    },
  );

  app.post<{ Params: { boardId: string; snapshotId: string } }>(
    '/api/boards/:boardId/versions/:snapshotId/restore',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      // IDOR check: verify snapshot belongs to this boardId
      const [snap] = await db
        .select({ id: boardSnapshots.id })
        .from(boardSnapshots)
        .where(
          and(
            eq(boardSnapshots.id, request.params.snapshotId),
            eq(boardSnapshots.boardId, request.params.boardId),
          ),
        )
        .limit(1);

      if (!snap) {
        return reply.code(404).send({ error: 'Version snapshot not found' });
      }

      const res = await fetch(
        `${env.SYNC_INTERNAL_URL}/internal/docs/${encodeURIComponent(request.params.boardId)}/restore`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-secret': env.SYNC_INTERNAL_SECRET,
          },
          body: JSON.stringify({
            snapshotId: request.params.snapshotId,
            actorId: request.user!.sub,
          }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return reply.code(res.status).send(body);
    },
  );
}
