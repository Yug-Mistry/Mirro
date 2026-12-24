import cors from '@fastify/cors';
import Fastify from 'fastify';
import { pool } from './db/index.js';
import { env, isEvalHooksEnabled } from './env.js';
import { aiRoutes } from './routes/ai.js';
import { authRoutes } from './routes/auth.js';
import { commentRoutes } from './routes/comments.js';
import { evalRoutes } from './routes/eval.js';
import { healthRoutes } from './routes/health.js';
import { objectRoutes } from './routes/objects.js';
import { versionRoutes } from './routes/versions.js';
import { workspaceRoutes } from './routes/workspaces.js';

const app = Fastify({
  logger: true,
  bodyLimit: 2 * 1024 * 1024, // 2MB
});

await app.register(cors, {
  origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
  credentials: true,
});

await app.register(healthRoutes);
await app.register(authRoutes);
await app.register(workspaceRoutes);
await app.register(objectRoutes);
await app.register(aiRoutes);
await app.register(commentRoutes);
await app.register(versionRoutes);

if (isEvalHooksEnabled()) {
  app.log.warn('ENABLE_EVAL_HOOKS=true — mounting /api/eval/* routes');
  await app.register(evalRoutes);
}

const shutdown = async () => {
  app.log.info('Shutting down API service...');
  await app.close();
  await pool.end();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
