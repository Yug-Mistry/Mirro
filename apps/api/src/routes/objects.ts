import type { FastifyInstance } from 'fastify';
import {
  canEditBoard,
  canManageBoard,
  createObjectSchema,
  patchObjectSchema,
} from '@mirro/shared';
import { env } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { requireBoardRole } from '../middleware/rbac.js';

async function proxyToSync(
  pathname: string,
  init: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${env.SYNC_INTERNAL_URL}${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-internal-secret': env.SYNC_INTERNAL_SECRET,
      ...(init.headers ?? {}),
    },
  });

  const text = await res.text();
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }
  return { status: res.status, body };
}

export async function objectRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/objects',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const { status, body } = await proxyToSync(
        `/internal/docs/${encodeURIComponent(request.params.boardId)}/objects`,
        { method: 'GET' },
      );
      return reply.code(status).send(body);
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/objects',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const parsed = createObjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid object payload', details: parsed.error.flatten() });
      }

      const { status, body } = await proxyToSync(
        `/internal/docs/${encodeURIComponent(request.params.boardId)}/mutate`,
        {
          method: 'POST',
          body: JSON.stringify({
            actorId: request.user!.sub,
            origin: `api:${request.user!.sub}`,
            object: parsed.data,
          }),
        },
      );
      return reply.code(status).send(body);
    },
  );

  app.patch<{ Params: { boardId: string; id: string } }>(
    '/api/boards/:boardId/objects/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const parsed = patchObjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid patch payload', details: parsed.error.flatten() });
      }

      const { status, body } = await proxyToSync(
        `/internal/docs/${encodeURIComponent(request.params.boardId)}/objects/${encodeURIComponent(request.params.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            actorId: request.user!.sub,
            origin: `api:${request.user!.sub}`,
            patch: parsed.data,
          }),
        },
      );
      return reply.code(status).send(body);
    },
  );

  app.get<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/role',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;
      return reply.code(200).send({ role });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/clear',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canManageBoard);
      if (!role) return;

      const { status, body } = await proxyToSync(
        `/internal/docs/${encodeURIComponent(request.params.boardId)}/clear`,
        {
          method: 'POST',
          body: JSON.stringify({
            actorId: request.user!.sub,
            origin: `api:${request.user!.sub}`,
          }),
        },
      );
      return reply.code(status).send(body);
    },
  );

  app.delete<{ Params: { boardId: string; id: string } }>(
    '/api/boards/:boardId/objects/:id',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canEditBoard);
      if (!role) return;

      const { status, body } = await proxyToSync(
        `/internal/docs/${encodeURIComponent(request.params.boardId)}/objects/${encodeURIComponent(request.params.id)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({
            actorId: request.user!.sub,
            origin: `api:${request.user!.sub}`,
          }),
        },
      );
      return reply.code(status).send(body);
    },
  );
}
