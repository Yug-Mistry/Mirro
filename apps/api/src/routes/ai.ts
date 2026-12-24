import { Queue } from 'bullmq';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import { canEditBoard, createAiJobSchema } from '@mirro/shared';
import { db } from '../db/index.js';
import { aiJobs } from '../db/schema.js';
import { env } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { requireBoardRole } from '../middleware/rbac.js';

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue('mirro-ai-jobs', { connection: redis });

  app.addHook('onClose', async () => {
    await queue.close();
    redis.disconnect();
  });

  app.get<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/ai/jobs',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const jobs = await db
        .select()
        .from(aiJobs)
        .where(eq(aiJobs.boardId, request.params.boardId))
        .orderBy(desc(aiJobs.createdAt))
        .limit(25);

      return { jobs };
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/ai/jobs',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const parsed = createAiJobSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid AI job payload', details: parsed.error.flatten() });
      }

      const { job_type, idempotency_key, input } = parsed.data;
      const userId = request.user!.sub;

      let jobRow: typeof aiJobs.$inferSelect | undefined;
      try {
        const [inserted] = await db
          .insert(aiJobs)
          .values({
            boardId: request.params.boardId,
            requestedBy: userId,
            jobType: job_type,
            idempotencyKey: idempotency_key,
            status: 'QUEUED',
            progress: 0,
            stage: 'queued',
            inputJson: input,
          })
          .returning();
        jobRow = inserted;
      } catch (err: unknown) {
        // Handle Postgres 23505 unique idempotency violation by returning existing job
        const pgCode =
          typeof err === 'object' && err && 'code' in err
            ? (err as { code?: string }).code
            : typeof err === 'object' && err && 'cause' in err && (err as { cause?: { code?: string } }).cause?.code;
        if (pgCode === '23505') {
          const [existing] = await db
            .select()
            .from(aiJobs)
            .where(
              and(
                eq(aiJobs.boardId, request.params.boardId),
                eq(aiJobs.requestedBy, userId),
                eq(aiJobs.idempotencyKey, idempotency_key),
              ),
            )
            .limit(1);
          if (existing) {
            return reply.code(200).send({ job: existing, deduplicated: true });
          }
        }
        throw err;
      }

      if (!jobRow) {
        return reply.code(500).send({ error: 'Failed to create AI job' });
      }

      await queue.add(
        job_type,
        {
          jobId: jobRow.id,
          boardId: request.params.boardId,
          requestedBy: userId,
          jobType: job_type,
          input,
        },
        {
          attempts: 1,
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );

      return reply.code(202).send({ job: jobRow });
    },
  );

  app.get<{ Params: { boardId: string; jobId: string } }>(
    '/api/boards/:boardId/ai/jobs/:jobId',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const [job] = await db
        .select()
        .from(aiJobs)
        .where(
          and(
            eq(aiJobs.id, request.params.jobId),
            eq(aiJobs.boardId, request.params.boardId),
          ),
        )
        .limit(1);

      if (!job) {
        return reply.code(404).send({ error: 'AI job not found' });
      }
      return { job };
    },
  );

  app.post<{ Params: { boardId: string; jobId: string } }>(
    '/api/boards/:boardId/ai/jobs/:jobId/undo',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const res = await fetch(
        `${env.SYNC_INTERNAL_URL}/internal/docs/${encodeURIComponent(request.params.boardId)}/ai-undo`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-secret': env.SYNC_INTERNAL_SECRET,
          },
          body: JSON.stringify({
            jobId: request.params.jobId,
            actorId: request.user!.sub,
          }),
        },
      );

      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return reply.code(res.status).send(data);
    },
  );
}
