import Fastify from 'fastify';
import { pool } from './db.js';
import { DocManager } from './docManager.js';
import { env } from './env.js';
import { registerInternalRpc } from './internalRpc.js';
import { RedisBridge } from './redisBridge.js';
import { attachWsServer } from './wsServer.js';

const app = Fastify({
  logger: true,
  bodyLimit: 5 * 1024 * 1024, // 5MB for large AI commits / 2k boards
});

const redis = new RedisBridge();
const docManager = new DocManager(redis);

app.get('/health', async (_request, reply) => {
  const checks = { postgres: false, redis: false };
  try {
    await pool.query('SELECT 1');
    checks.postgres = true;
  } catch {
    checks.postgres = false;
  }
  checks.redis = await redis.ping();
  const ok = checks.postgres && checks.redis;
  return reply.code(ok ? 200 : 503).send({
    status: ok ? 'ok' : 'degraded',
    service: 'sync',
    nodeId: redis.originNodeId,
    checks,
  });
});

await registerInternalRpc(app, docManager);
attachWsServer(app.server, docManager);

const shutdown = async () => {
  app.log.info('Shutting down sync service (flushing pending CRDT writes)...');
  await docManager.flushAll();
  await app.close();
  await redis.close();
  await pool.end();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: env.SYNC_PORT, host: '0.0.0.0' });
app.log.info(`Sync node ${redis.originNodeId} listening on :${env.SYNC_PORT}`);
