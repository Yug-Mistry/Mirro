import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { BoardRole, EvalSessionResponse } from '@mirro/shared';
import { db } from '../db/index.js';
import { boardMembers, boards, users, workspaces } from '../db/schema.js';
import { signToken } from '../middleware/auth.js';

const EVAL_ROLES: BoardRole[] = ['owner', 'editor', 'commenter', 'viewer'];

export async function evalRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/eval/session', async (_request, reply) => {
    const runId = crypto.randomUUID();
    const dummyHash = await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 6);

    const createdUsers = new Map<BoardRole, { id: string; email: string; name: string }>();

    for (const role of EVAL_ROLES) {
      const email = `eval-${role}-${runId}@mirro.local`;
      const name = `Eval ${role[0]!.toUpperCase()}${role.slice(1)}`;
      const [user] = await db
        .insert(users)
        .values({ email, name, passwordHash: dummyHash })
        .returning({ id: users.id, email: users.email, name: users.name });

      if (!user) {
        return reply.code(500).send({ error: `Failed to provision ${role} user` });
      }
      createdUsers.set(role, user);
    }

    const owner = createdUsers.get('owner')!;
    const [workspace] = await db
      .insert(workspaces)
      .values({ name: `Eval Workspace ${runId.slice(0, 8)}`, ownerId: owner.id })
      .returning();

    if (!workspace) {
      return reply.code(500).send({ error: 'Failed to provision eval workspace' });
    }

    const [board] = await db
      .insert(boards)
      .values({
        workspaceId: workspace.id,
        title: `Eval Board ${runId.slice(0, 8)}`,
        createdBy: owner.id,
      })
      .returning();

    if (!board) {
      return reply.code(500).send({ error: 'Failed to provision eval board' });
    }

    await db.insert(boardMembers).values(
      EVAL_ROLES.map((role) => ({
        boardId: board.id,
        userId: createdUsers.get(role)!.id,
        role,
      })),
    );

    const tokens = await Promise.all(
      EVAL_ROLES.map(async (role) => {
        const u = createdUsers.get(role)!;
        return [role, await signToken({ sub: u.id, email: u.email, name: u.name })] as const;
      }),
    );
    const tokenMap = Object.fromEntries(tokens) as Record<BoardRole, string>;

    const response: EvalSessionResponse = {
      board_id: board.id,
      owner_token: tokenMap.owner,
      editor_token: tokenMap.editor,
      commenter_token: tokenMap.commenter,
      viewer_token: tokenMap.viewer,
    };

    return reply.code(201).send(response);
  });
}
