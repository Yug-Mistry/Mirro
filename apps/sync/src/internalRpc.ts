import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  CRDT_ORIGIN,
  boardRoleSchema,
  createObjectSchema,
  patchObjectSchema,
} from '@mirro/shared';
import { env } from './env.js';
import type { DocManager } from './docManager.js';

const mutateBodySchema = z.object({
  actorId: z.string().min(1),
  origin: z.string().min(1).optional(),
  object: createObjectSchema,
});

const patchBodySchema = z.object({
  actorId: z.string().min(1),
  origin: z.string().min(1).optional(),
  patch: patchObjectSchema,
});

const deleteBodySchema = z.object({
  actorId: z.string().min(1),
  origin: z.string().min(1).optional(),
});

const aiCommitBodySchema = z.object({
  jobId: z.string().uuid(),
  actorId: z.string().min(1),
  creates: z.array(createObjectSchema).default([]),
  updates: z
    .array(
      z.object({
        id: z.string().min(1),
        patch: patchObjectSchema,
      }),
    )
    .default([]),
});

const aiUndoBodySchema = z.object({
  jobId: z.string().uuid(),
  actorId: z.string().min(1),
});

const restoreBodySchema = z.object({
  snapshotId: z.string().uuid(),
  actorId: z.string().min(1),
});

const snapshotBodySchema = z.object({
  label: z.string().trim().min(1).max(120),
  createdBy: z.string().uuid(),
});

const appEventBodySchema = z.object({
  type: z.enum(['ai_progress', 'ai_complete', 'ai_undone', 'notification']),
  boardId: z.string().min(1),
  jobId: z.string().optional(),
  status: z.string().optional(),
  progress: z.number().optional(),
  stage: z.string().optional(),
  userId: z.string().optional(),
  notificationId: z.string().optional(),
});

async function requireInternalSecret(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const secret = request.headers['x-internal-secret'];
  if (typeof secret !== 'string') {
    await reply.code(403).send({ error: 'Forbidden: invalid internal secret' });
    return;
  }
  const actual = Buffer.from(secret, 'utf8');
  const expected = Buffer.from(env.SYNC_INTERNAL_SECRET, 'utf8');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    await reply.code(403).send({ error: 'Forbidden: invalid internal secret' });
  }
}

export async function registerInternalRpc(
  app: FastifyInstance,
  docManager: DocManager,
): Promise<void> {
  app.get<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/objects',
    { preHandler: requireInternalSecret },
    async (request) => {
      const objects = await docManager.getObjects(request.params.boardId);
      return { objects };
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/mutate',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = mutateBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid mutate payload', details: parsed.error.flatten() });
      }
      const origin = parsed.data.origin ?? CRDT_ORIGIN.api(parsed.data.actorId);
      const created = await docManager.createObject(
        request.params.boardId,
        parsed.data.object,
        origin,
      );
      return reply.code(201).send(created);
    },
  );

  app.patch<{ Params: { boardId: string; id: string } }>(
    '/internal/docs/:boardId/objects/:id',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = patchBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid patch payload', details: parsed.error.flatten() });
      }
      const origin = parsed.data.origin ?? CRDT_ORIGIN.api(parsed.data.actorId);
      const updated = await docManager.patchObject(
        request.params.boardId,
        request.params.id,
        parsed.data.patch,
        origin,
      );
      if (!updated) {
        return reply.code(404).send({ error: `Object '${request.params.id}' not found` });
      }
      return reply.code(200).send({ id: request.params.id, updated: true });
    },
  );

  app.delete<{ Params: { boardId: string; id: string } }>(
    '/internal/docs/:boardId/objects/:id',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = deleteBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid delete payload' });
      }
      const origin = parsed.data.origin ?? CRDT_ORIGIN.api(parsed.data.actorId);
      const deleted = await docManager.deleteObject(
        request.params.boardId,
        request.params.id,
        origin,
      );
      if (!deleted) {
        return reply.code(404).send({ error: `Object '${request.params.id}' not found` });
      }
      return reply.code(200).send({ id: request.params.id, deleted: true });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/ai-commit',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = aiCommitBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid ai-commit payload', details: parsed.error.flatten() });
      }
      const res = await docManager.commitAiBatch(request.params.boardId, parsed.data);
      return reply.code(200).send(res);
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/ai-undo',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = aiUndoBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid ai-undo payload', details: parsed.error.flatten() });
      }
      const res = await docManager.undoAiBatch(
        request.params.boardId,
        parsed.data.jobId,
        parsed.data.actorId,
      );
      if (res.notFound) return reply.code(404).send({ error: 'AI batch not found' });
      if (res.alreadyUndone) return reply.code(200).send({ undone: false, already_undone: true });
      return reply.code(200).send({ undone: true });
    },
  );

  app.get<{ Params: { snapshotId: string } }>(
    '/internal/snapshots/:snapshotId/objects',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const objects = await docManager.getSnapshotObjects(request.params.snapshotId);
      if (!objects) {
        return reply.code(404).send({ error: 'Snapshot not found' });
      }
      return reply.code(200).send({ objects });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/restore',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = restoreBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid restore payload', details: parsed.error.flatten() });
      }
      const res = await docManager.restoreSnapshot(
        request.params.boardId,
        parsed.data.snapshotId,
        CRDT_ORIGIN.restore(parsed.data.snapshotId),
      );
      if (res.notFound) return reply.code(404).send({ error: 'Snapshot not found' });
      return reply.code(200).send({ restored: true });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/snapshot',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = snapshotBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid snapshot payload', details: parsed.error.flatten() });
      }
      const snap = await docManager.createNamedSnapshot(
        request.params.boardId,
        parsed.data.label,
        parsed.data.createdBy,
      );
      return reply.code(201).send(snap);
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/events',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const parsed = appEventBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid event payload' });
      }
      await docManager.emitAppEvent(request.params.boardId, parsed.data);
      return reply.code(200).send({ ok: true });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/clear',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const schema = z.object({
        actorId: z.string().min(1),
        origin: z.string().min(1).optional(),
      });
      const parsed = schema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid clear payload' });
      }
      const origin = parsed.data.origin ?? CRDT_ORIGIN.api(parsed.data.actorId);
      const res = await docManager.clearBoard(request.params.boardId, origin);
      return reply.code(200).send(res);
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/internal/docs/:boardId/role-change',
    { preHandler: requireInternalSecret },
    async (request, reply) => {
      const schema = z.object({
        userId: z.string().min(1),
        role: boardRoleSchema.nullable(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid role-change payload' });
      }
      await docManager.applyRoleChange(
        request.params.boardId,
        parsed.data.userId,
        parsed.data.role,
      );
      return reply.code(200).send({ ok: true });
    },
  );
}
