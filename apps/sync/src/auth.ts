import { jwtVerify } from 'jose';
import type { BoardRole, JwtPayload } from '@mirro/shared';
import { pool } from './db.js';
import { env } from './env.js';

const secretKey = new TextEncoder().encode(env.JWT_SECRET);

export async function verifyJwt(token: string): Promise<JwtPayload> {
  const { payload } = await jwtVerify(token, secretKey);
  if (!payload.sub || typeof payload.email !== 'string' || typeof payload.name !== 'string') {
    throw new Error('Invalid token payload');
  }
  return {
    sub: payload.sub,
    email: payload.email,
    name: payload.name,
    isGuest: typeof payload.isGuest === 'boolean' ? payload.isGuest : undefined,
    guestBoardId: typeof payload.guestBoardId === 'string' ? payload.guestBoardId : undefined,
    guestRole:
      payload.guestRole === 'editor' ||
      payload.guestRole === 'commenter' ||
      payload.guestRole === 'viewer'
        ? payload.guestRole
        : undefined,
  };
}

export async function resolveBoardRole(
  user: JwtPayload,
  boardId: string,
): Promise<BoardRole | null> {
  if (user.isGuest) {
    return user.guestBoardId === boardId && user.guestRole ? user.guestRole : null;
  }

  const res = await pool.query<{ role: BoardRole }>(
    'SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2 LIMIT 1',
    [boardId, user.sub],
  );
  return res.rows[0]?.role ?? null;
}
