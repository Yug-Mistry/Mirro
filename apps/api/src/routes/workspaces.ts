import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canManageBoard,
  createBoardSchema,
  createShareLinkSchema,
  createWorkspaceSchema,
  updateMemberRoleSchema,
} from '@mirro/shared';
import { db } from '../db/index.js';
import { boardMembers, boards, notifications, shareLinks, users, workspaces } from '../db/schema.js';
import { sendInviteEmail } from '../email.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { requireBoardRole } from '../middleware/rbac.js';
import { env } from '../env.js';

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

// Lightweight per-IP sliding-window rate limiter for unauthenticated share-link exchange
const SHARE_LIMIT_WINDOW_MS = 60_000;
const SHARE_LIMIT_MAX_REQUESTS = 20;
const shareHitsByIp = new Map<string, number[]>();

function isShareRateLimited(ip: string): boolean {
  const now = Date.now();
  const cutoff = now - SHARE_LIMIT_WINDOW_MS;
  const timestamps = (shareHitsByIp.get(ip) ?? []).filter((t) => t > cutoff);
  if (timestamps.length >= SHARE_LIMIT_MAX_REQUESTS) {
    shareHitsByIp.set(ip, timestamps);
    return true;
  }
  timestamps.push(now);
  shareHitsByIp.set(ip, timestamps);
  // Bounded map cleanup
  if (shareHitsByIp.size > 2000) {
    for (const [key, list] of shareHitsByIp) {
      const fresh = list.filter((t) => t > cutoff);
      if (fresh.length === 0) shareHitsByIp.delete(key);
      else shareHitsByIp.set(key, fresh);
    }
  }
  return false;
}

export async function workspaceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/workspaces', { preHandler: requireAuth }, async (request) => {
    const list = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, request.user!.sub));
    return { workspaces: list };
  });

  app.post('/api/workspaces', { preHandler: requireAuth }, async (request, reply) => {
    if (request.user?.isGuest) {
      return reply.code(403).send({ error: 'Forbidden: guests cannot create workspaces' });
    }
    const parsed = createWorkspaceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }
    const [ws] = await db
      .insert(workspaces)
      .values({ name: parsed.data.name, ownerId: request.user!.sub })
      .returning();
    return reply.code(201).send({ workspace: ws });
  });

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/boards',
    { preHandler: requireAuth },
    async (request, reply) => {
      const [ws] = await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, request.params.id))
        .limit(1);
      if (!ws || ws.ownerId !== request.user!.sub) {
        return reply.code(403).send({ error: 'Forbidden: workspace access denied' });
      }
      const list = await db.select().from(boards).where(eq(boards.workspaceId, ws.id));
      return { boards: list };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/boards',
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = createBoardSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
      }
      const [ws] = await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, request.params.id))
        .limit(1);
      if (!ws || ws.ownerId !== request.user!.sub) {
        return reply.code(403).send({ error: 'Forbidden: workspace access denied' });
      }

      const [board] = await db
        .insert(boards)
        .values({
          workspaceId: ws.id,
          title: parsed.data.title,
          createdBy: request.user!.sub,
        })
        .returning();

      if (!board) {
        return reply.code(500).send({ error: 'Failed to create board' });
      }

      await db.insert(boardMembers).values({
        boardId: board.id,
        userId: request.user!.sub,
        role: 'owner',
      });

      return reply.code(201).send({ board });
    },
  );

  app.delete<{ Params: { boardId: string } }>(
    '/api/boards/:boardId',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canManageBoard);
      if (!role) return;
      await db.delete(boards).where(eq(boards.id, request.params.boardId));
      return reply.code(200).send({ deleted: true });
    },
  );

  app.put<{ Params: { boardId: string; userId: string } }>(
    '/api/boards/:boardId/members/:userId',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canManageBoard);
      if (!role) return;

      const parsed = updateMemberRoleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
      }
      if (request.params.userId === request.user!.sub && parsed.data.role !== 'owner') {
        return reply.code(400).send({ error: 'Owners cannot demote themselves' });
      }

      const [target] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, request.params.userId))
        .limit(1);
      if (!target) {
        return reply.code(404).send({ error: 'User not found' });
      }

      await db
        .insert(boardMembers)
        .values({
          boardId: request.params.boardId,
          userId: request.params.userId,
          role: parsed.data.role,
        })
        .onConflictDoUpdate({
          target: [boardMembers.boardId, boardMembers.userId],
          set: { role: parsed.data.role },
        });

      await fetch(
        `${env.SYNC_INTERNAL_URL}/internal/docs/${encodeURIComponent(request.params.boardId)}/role-change`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-secret': env.SYNC_INTERNAL_SECRET,
          },
          body: JSON.stringify({
            userId: request.params.userId,
            role: parsed.data.role,
          }),
        },
      ).catch(() => { });

      return reply.code(200).send({
        board_id: request.params.boardId,
        user_id: request.params.userId,
        role: parsed.data.role,
      });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/invite',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canManageBoard);
      if (!role) return;

      const schema = z.object({
        email: z.string().email().max(255),
        role: z.enum(['editor', 'commenter', 'viewer']),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid invite payload', details: parsed.error.flatten() });
      }

      const email = parsed.data.email.toLowerCase();
      const [boardRow] = await db
        .select({ title: boards.title })
        .from(boards)
        .where(eq(boards.id, request.params.boardId))
        .limit(1);
      const boardTitle = boardRow?.title ?? 'Mirro Board';
      const appUrl = env.APP_URL.replace(/\/+$/, '');

      const [target] = await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      // Registered user -> add directly to board_members + send notification + optional email
      if (target) {
        const [existingMember] = await db
          .select({ role: boardMembers.role })
          .from(boardMembers)
          .where(
            and(
              eq(boardMembers.boardId, request.params.boardId),
              eq(boardMembers.userId, target.id),
            ),
          )
          .limit(1);

        if (existingMember?.role === 'owner') {
          return reply.code(400).send({ error: 'Cannot change an owner role via invite' });
        }

        await db
          .insert(boardMembers)
          .values({
            boardId: request.params.boardId,
            userId: target.id,
            role: parsed.data.role,
          })
          .onConflictDoUpdate({
            target: [boardMembers.boardId, boardMembers.userId],
            set: { role: parsed.data.role },
          });

        await db.insert(notifications).values({
          userId: target.id,
          boardId: request.params.boardId,
          type: 'board_invite',
        });

        await fetch(
          `${env.SYNC_INTERNAL_URL}/internal/docs/${encodeURIComponent(request.params.boardId)}/role-change`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-internal-secret': env.SYNC_INTERNAL_SECRET,
            },
            body: JSON.stringify({ userId: target.id, role: parsed.data.role }),
          },
        ).catch(() => {});

        const inviteUrl = `${appUrl}/boards/${encodeURIComponent(request.params.boardId)}`;
        const mail = await sendInviteEmail({
          to: target.email,
          inviterName: request.user!.name,
          boardTitle,
          role: parsed.data.role,
          inviteUrl,
        });

        return reply.code(200).send({
          status: 'added',
          board_id: request.params.boardId,
          user: target,
          role: parsed.data.role,
          invite_url: inviteUrl,
          email_sent: mail.sent,
          email_provider: mail.provider,
        });
      }

      // Unregistered user -> auto-create 7-day scoped share link + send email (or fallback URL)
      const rawToken = crypto.randomBytes(24).toString('base64url');
      const tokenHash = hashToken(rawToken);
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);

      await db.insert(shareLinks).values({
        boardId: request.params.boardId,
        tokenHash,
        role: parsed.data.role,
        expiresAt,
        createdBy: request.user!.sub,
      });

      const shareUrl = `${appUrl}/share/${rawToken}`;
      const mail = await sendInviteEmail({
        to: email,
        inviterName: request.user!.name,
        boardTitle,
        role: parsed.data.role,
        inviteUrl: shareUrl,
      });

      return reply.code(200).send({
        status: 'invited_by_link',
        board_id: request.params.boardId,
        email,
        role: parsed.data.role,
        share_url: shareUrl,
        expires_at: expiresAt,
        email_sent: mail.sent,
        email_provider: mail.provider,
      });
    },
  );

  app.post<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/share-links',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, canManageBoard);
      if (!role) return;

      const parsed = createShareLinkSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const rawToken = crypto.randomBytes(24).toString('base64url');
      const tokenHash = hashToken(rawToken);
      const expiresAt = parsed.data.expiresInHours
        ? new Date(Date.now() + parsed.data.expiresInHours * 3600 * 1000)
        : null;

      await db.insert(shareLinks).values({
        boardId: request.params.boardId,
        tokenHash,
        role: parsed.data.role,
        expiresAt,
        createdBy: request.user!.sub,
      });

      return reply.code(201).send({
        token: rawToken,
        role: parsed.data.role,
        expires_at: expiresAt,
      });
    },
  );

  app.get<{ Params: { token: string } }>('/api/share/:token', async (request, reply) => {
    if (isShareRateLimited(request.ip || 'unknown')) {
      return reply
        .code(429)
        .header('retry-after', '60')
        .send({ error: 'Too many share link requests. Please try again shortly.' });
    }

    const tokenHash = hashToken(request.params.token);
    const [link] = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.tokenHash, tokenHash))
      .limit(1);

    if (!link) {
      return reply.code(404).send({ error: 'Share link not found' });
    }
    if (link.expiresAt && link.expiresAt.getTime() < Date.now()) {
      return reply.code(410).send({ error: 'Share link expired' });
    }
    if (link.role === 'owner') {
      return reply.code(403).send({ error: 'Invalid share link role' });
    }

    const guestId = crypto.randomUUID();
    const guestEmail = `guest-${guestId}@mirro.local`;
    const guestName = `Guest (${link.role})`;
    // Guests authenticate solely via signed JWT; unmatchable sentinel avoids bcrypt CPU DoS.
    const guestPassHash = `!guest-disabled-${crypto.randomBytes(16).toString('hex')}`;

    // Persist guest row in users so FK constraints (comments, ai_jobs, snapshots) succeed
    await db.insert(users).values({
      id: guestId,
      email: guestEmail,
      name: guestName,
      passwordHash: guestPassHash,
    });

    const jwt = await signToken({
      sub: guestId,
      email: guestEmail,
      name: guestName,
      isGuest: true,
      guestBoardId: link.boardId,
      guestRole: link.role,
    });

    return reply.code(200).send({
      board_id: link.boardId,
      role: link.role,
      token: jwt,
    });
  });

  // Helper check for board membership queries in other routes
  app.get<{ Params: { boardId: string } }>(
    '/api/boards/:boardId/members',
    { preHandler: requireAuth },
    async (request, reply) => {
      const role = await requireBoardRole(request, reply, request.params.boardId, () => true);
      if (!role) return;

      const members = await db
        .select({
          user_id: users.id,
          name: users.name,
          email: users.email,
          role: boardMembers.role,
        })
        .from(boardMembers)
        .innerJoin(users, eq(boardMembers.userId, users.id))
        .where(and(eq(boardMembers.boardId, request.params.boardId)));

      return { members };
    },
  );
}
