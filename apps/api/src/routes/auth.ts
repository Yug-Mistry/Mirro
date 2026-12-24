import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { loginSchema, registerSchema } from '@mirro/shared';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { requireAuth, signToken } from '../middleware/auth.js';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/auth/register', async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing.length > 0) {
      return reply.code(409).send({ error: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const [created] = await db
      .insert(users)
      .values({ email, name: parsed.data.name, passwordHash })
      .returning({ id: users.id, email: users.email, name: users.name });

    if (!created) {
      return reply.code(500).send({ error: 'Failed to create user' });
    }

    const token = await signToken({ sub: created.id, email: created.email, name: created.name });
    return reply.code(201).send({ user: created, token });
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }

    const email = parsed.data.email.toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }

    const match = await bcrypt.compare(parsed.data.password, user.passwordHash);
    if (!match) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }

    const token = await signToken({ sub: user.id, email: user.email, name: user.name });
    return reply.code(200).send({
      user: { id: user.id, email: user.email, name: user.name },
      token,
    });
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    return {
      user: {
        id: request.user!.sub,
        email: request.user!.email,
        name: request.user!.name,
        isGuest: Boolean(request.user!.isGuest),
        guestBoardId: request.user!.guestBoardId,
        guestRole: request.user!.guestRole,
      },
    };
  });
}
