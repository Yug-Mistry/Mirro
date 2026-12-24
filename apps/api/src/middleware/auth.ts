import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { JwtPayload } from '@mirro/shared';
import { env } from '../env.js';

const secretKey = new TextEncoder().encode(env.JWT_SECRET);

declare module 'fastify' {
  interface FastifyRequest {
    user?: JwtPayload;
  }
}

export async function signToken(payload: JwtPayload, expiresIn = '7d'): Promise<string> {
  return new SignJWT({
    email: payload.email,
    name: payload.name,
    isGuest: payload.isGuest,
    guestBoardId: payload.guestBoardId,
    guestRole: payload.guestRole,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secretKey);
}

export async function verifyToken(token: string): Promise<JwtPayload> {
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

export async function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    await reply.code(401).send({ error: 'Missing or invalid Authorization header' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    await reply.code(401).send({ error: 'Empty bearer token' });
    return;
  }
  try {
    request.user = await verifyToken(token);
  } catch {
    await reply.code(401).send({ error: 'Invalid or expired token' });
  }
}
