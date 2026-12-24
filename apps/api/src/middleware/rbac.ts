import { and, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { BoardRole } from '@mirro/shared';
import { db } from '../db/index.js';
import { boardMembers } from '../db/schema.js';

export async function getBoardRole(
  request: FastifyRequest,
  boardId: string,
): Promise<BoardRole | null> {
  const user = request.user;
  if (!user) return null;

  if (user.isGuest) {
    return user.guestBoardId === boardId && user.guestRole ? user.guestRole : null;
  }

  const rows = await db
    .select({ role: boardMembers.role })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, user.sub)))
    .limit(1);

  return rows[0]?.role ?? null;
}

export async function requireBoardRole(
  request: FastifyRequest,
  reply: FastifyReply,
  boardId: string,
  allowed: (role: BoardRole) => boolean,
): Promise<BoardRole | null> {
  const role = await getBoardRole(request, boardId);
  if (!role) {
    await reply.code(403).send({ error: 'Forbidden: no access to this board' });
    return null;
  }
  if (!allowed(role)) {
    await reply.code(403).send({ error: `Forbidden: role '${role}' cannot perform this action` });
    return null;
  }
  return role;
}
