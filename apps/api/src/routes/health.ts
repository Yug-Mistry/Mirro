import type { FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import { pool } from '../db/index.js';
import { env } from '../env.js';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
  });

  app.addHook('onClose', async () => {
    redis.disconnect();
  });

  app.get('/ping', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { ok: true };
  });

  app.get('/health', async (_request, reply) => {
    const checks: { postgres: boolean; redis: boolean } = {
      postgres: false,
      redis: false,
    };

    try {
      await pool.query('SELECT 1');
      checks.postgres = true;
    } catch {
      checks.postgres = false;
    }

    try {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const pong = await redis.ping();
      checks.redis = pong === 'PONG';
    } catch {
      checks.redis = false;
    }

    const ok = checks.postgres && checks.redis;
    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      service: 'api',
      checks,
    });
  });
}
