import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';

const PUBLIC_PORT = Number(process.env.PORT || 10000);
const API_PORT = Number(process.env.API_PORT || 4000);
const SYNC_PORT = Number(process.env.SYNC_PORT || 4001);
const LOCAL_HOST = '127.0.0.1';

const sharedEnv = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'production',
  API_PORT: String(API_PORT),
  SYNC_PORT: String(SYNC_PORT),
  SYNC_INTERNAL_URL: `http://${LOCAL_HOST}:${SYNC_PORT}`,
  // Prevent dotenv from looking for a local .env over Render env vars
};

const children = new Map();
let shuttingDown = false;

function startService(name, entry, maxOldSpaceMb) {
  const child = spawn(
    process.execPath,
    ['--conditions=production', `--max-old-space-size=${maxOldSpaceMb}`, entry],
    {
      env: sharedEnv,
      stdio: 'inherit',
    },
  );

  children.set(name, child);

  child.on('exit', (code, signal) => {
    console.log(`[supervisor] ${name} exited (code=${code}, signal=${signal})`);
    children.delete(name);

    if (!shuttingDown) {
      console.error(`[supervisor] unexpected exit of ${name}; shutting down container so Render restarts cleanly`);
      shutdown(code && code !== 0 ? code : 1);
    }
  });

  child.on('error', (err) => {
    console.error(`[supervisor] failed to spawn ${name}:`, err);
    if (!shuttingDown) shutdown(1);
  });

  return child;
}

function proxyHttp(req, res, targetPort, overridePath) {
  const headers = { ...req.headers };
  const clientIp = req.socket.remoteAddress || '';
  headers['x-forwarded-for'] = headers['x-forwarded-for']
    ? `${headers['x-forwarded-for']}, ${clientIp}`
    : clientIp;
  headers['x-forwarded-proto'] = headers['x-forwarded-proto'] || 'https';

  const proxyReq = http.request(
    {
      host: LOCAL_HOST,
      port: targetPort,
      path: overridePath ?? req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    },
  );

  proxyReq.on('error', (err) => {
    console.error(`[proxy] HTTP error targeting :${targetPort} ${req.url}:`, err.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Upstream service unavailable' }));
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq, { end: true });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Lightweight liveness endpoint — does NOT query Neon Postgres (protects 100 CU-hrs/mo)
  if (url.pathname === '/ping') {
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'cache-control': 'no-store',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }
    res.writeHead(200, { ...corsHeaders, 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // Optional sync health route for verification
  if (url.pathname === '/health/sync') {
    proxyHttp(req, res, SYNC_PORT, '/health');
    return;
  }

  // Never expose internal RPC publicly
  if (url.pathname.startsWith('/internal/')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
    return;
  }

  if (url.pathname.startsWith('/ws/')) {
    proxyHttp(req, res, SYNC_PORT);
    return;
  }

  proxyHttp(req, res, API_PORT);
});

// Forward WebSocket upgrades (/ws/:boardId?token=...) to apps/sync
server.on('upgrade', (req, clientSocket, head) => {
  const upstream = net.connect(SYNC_PORT, LOCAL_HOST, () => {
    const rawHeaders = Object.entries(req.headers)
      .map(([k, v]) => (Array.isArray(v) ? v.map((item) => `${k}: ${item}`).join('\r\n') : `${k}: ${v}`))
      .join('\r\n');

    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${rawHeaders}\r\n\r\n`);
    if (head && head.length > 0) upstream.write(head);

    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);
  });

  const closeBoth = () => {
    clientSocket.destroy();
    upstream.destroy();
  };

  upstream.on('error', (err) => {
    console.error(`[proxy] WS upstream error:`, err.message);
    if (!clientSocket.destroyed) {
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    }
    closeBoth();
  });

  clientSocket.on('error', closeBoth);
  clientSocket.on('close', () => upstream.destroy());
  upstream.on('close', () => clientSocket.destroy());
});

// Start sync first so internal RPC is coming up alongside api/worker
startService('sync', 'apps/sync/dist/index.js', 160);
startService('api', 'apps/api/dist/index.js', 128);
startService('worker', 'apps/worker/dist/index.js', 128);

server.listen(PUBLIC_PORT, '0.0.0.0', () => {
  console.log(
    `[supervisor] Mirro single-container proxy listening on :${PUBLIC_PORT} (api=:${API_PORT}, sync=:${SYNC_PORT}, worker=bg)`,
  );
});

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log('[supervisor] SIGTERM/SIGINT received — shutting down...');
  server.close();

  const waitPromises = [];
  for (const [name, child] of children.entries()) {
    waitPromises.push(
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          console.warn(`[supervisor] ${name} did not exit in time; sending SIGKILL`);
          child.kill('SIGKILL');
          resolve();
        }, 12000);

        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      }),
    );
  }

  await Promise.allSettled(waitPromises);
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));
