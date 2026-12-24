import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  canCommentBoard,
  createCommentSchema,
  resolveCommentSchema,
} from '@mirro/shared';
import { db } from '../db/index.js';
import {
  boardMembers,
  commentMentions,
  comments,
  notifications,
  users,
} from '../db/schema.js';
import { requireAuth } from '../middleware/auth.js';
import { requireBoardRole } from '../middleware/rbac.js';

function extractMentionTokens(body: string): string[] {
  const matches = body.matchAll(/@([a-zA-Z0-9._-]+)/g);
  const tokens = new Set<string>();
  for (const m of matches) {
    if (m[1]) tokens.add(m[1].toLowerCase());
  }
  return Array.from(tokens);
}

export async function commentRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/comments',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const list = await db
        .select({
          id: comments.id,
          board_id: comments.boardId,
          object_id: comments.objectId,
          parent_id: comments.parentId,
          author_id: comments.authorId,
          author_name: users.name,
          body: comments.body,
          resolved: comments.resolved,
          created_at: comments.createdAt,
        })
        .from(comments)
        .innerJoin(users, eq(comments.authorId, users.id))
        .where(eq(comments.boardId, request.params.boardId))
        .orderBy(asc(comments.createdAt));

      return { comments: list };
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/comments',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canCommentBoard);
      if (!role) return;

      const parsed = createCommentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid comment payload', details: parsed.error.flatten() });
      }

      if (parsed.data.parent_id) {
        const [parentCheck] = await db
          .select({ id: comments.id })
          .from(comments)
          .where(
            and(
              eq(comments.id, parsed.data.parent_id),
              eq(comments.boardId, request.params.boardId),
            ),
          )
          .limit(1);
        if (!parentCheck) {
          return reply.code(404).send({ error: 'Parent comment not found on this board' });
        }
      }

      const [created] = await db
        .insert(comments)
        .values({
          boardId: request.params.boardId,
          objectId: parsed.data.object_id,
          parentId: parsed.data.parent_id ?? null,
          authorId: request.user!.sub,
          body: parsed.data.body,
        })
        .returning();

      if (!created) {
        return reply.code(500).send({ error: 'Failed to create comment' });
      }

      // Resolve @mentions against board_members (name prefix or email local-part)
      const tokens = extractMentionTokens(parsed.data.body);
      if (tokens.length > 0) {
        const members = await db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(boardMembers)
          .innerJoin(users, eq(boardMembers.userId, users.id))
          .where(eq(boardMembers.boardId, request.params.boardId));

        for (const member of members) {
          if (member.id === request.user!.sub) continue;
          const lowerName = member.name.toLowerCase().replace(/\s+/g, '');
          const emailLocal = member.email.split('@')[0]?.toLowerCase() ?? '';
          const firstWord = member.name.toLowerCase().split(/\s+/)[0] ?? '';

          if (tokens.some((t) => t === lowerName || t === emailLocal || t === firstWord)) {
            await db
              .insert(commentMentions)
              .values({ commentId: created.id, mentionedUserId: member.id })
              .onConflictDoNothing();
            await db.insert(notifications).values({
              userId: member.id,
              boardId: request.params.boardId,
              commentId: created.id,
              type: 'mention',
            });
          }
        }
      }

      // Notify parent comment author on reply
      if (parsed.data.parent_id) {
        const [parent] = await db
          .select({ authorId: comments.authorId })
          .from(comments)
          .where(
            and(
              eq(comments.id, parsed.data.parent_id),
              eq(comments.boardId, request.params.boardId),
            ),
          )
          .limit(1);
        if (parent && parent.authorId !== request.user!.sub) {
          await db.insert(notifications).values({
            userId: parent.authorId,
            boardId: request.params.boardId,
            commentId: created.id,
            type: 'comment_reply',
          });
        }
      }

      return reply.code(201).send({
        comment: {
          id: created.id,
          board_id: created.boardId,
          object_id: created.objectId,
          parent_id: created.parentId,
          author_id: created.authorId,
          author_name: request.user!.name,
          body: created.body,
          resolved: created.resolved,
          created_at: created.createdAt,
        },
      });
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/comments/:id/resolve',
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = resolveCommentSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid resolve payload' });
      }

      const [existing] = await db
        .select()
        .from(comments)
        .where(eq(comments.id, request.params.id))
        .limit(1);

      if (!existing) {
        return reply.code(404).send({ error: 'Comment not found' });
      }

      // IDOR check: caller must have owner|editor|commenter on comment.board_id
      const role = await requireBoardRole(request, reply, existing.boardId, canCommentBoard);
      if (!role) return;

      const [updated] = await db
        .update(comments)
        .set({ resolved: parsed.data.resolved })
        .where(eq(comments.id, existing.id))
        .returning();

      return reply.code(200).send({ comment: updated });
    },
  );

  app.get('/api/notifications', { preHandler: requireAuth }, async (request) => {
    const list = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, request.user!.sub))
      .orderBy(desc(notifications.createdAt))
      .limit(50);

    return { notifications: list };
  });

  app.post<{ Params: { id: string } }>(
    '/api/notifications/:id/read',
    { preHandler: requireAuth },
    async (request, reply) => {
      // IDOR check: strictly match user_id === req.user.sub
      const [updated] = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, request.params.id),
            eq(notifications.userId, request.user!.sub),
          ),
        )
        .returning();

      if (!updated) {
        return reply.code(404).send({ error: 'Notification not found' });
      }

      return reply.code(200).send({ notification: updated });
    },
  );
}
