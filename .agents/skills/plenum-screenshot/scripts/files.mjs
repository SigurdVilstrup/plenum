// Final-state content for the "harbor" dogfood repo. `//#if X / //#else / //#endif` blocks are
// rendered per commit by build.mjs so files can grow naturally through the history.
export const FILES = {
'package.json': `{
  "name": "harbor",
  "version": "0.9.4",
  "private": true,
  "type": "module",
  "description": "Webhook delivery gateway: signed fan-out with retries, rate limits, and OAuth.",
  "scripts": {
    "start": "node src/server.mjs",
    "infra": "node infra/dev-infra.mjs",
    "test": "node --test test/"
  },
  "engines": { "node": ">=20" }
}
`,
'.gitignore': `node_modules/
.env
.env.local
*.log
.plenum/prepared
.plenum/applied-migrations
`,
'README.md': `# harbor

Webhook delivery gateway. Producers post events; harbor signs them, fans them out to
subscriber endpoints, retries with jittered backoff, and parks anything that keeps failing
in a dead-letter queue you can replay.

\`\`\`
producers ──▶ /v1/webhooks ──▶ queue ──▶ workers ──▶ subscribers
                                │            │
                                └── dead-letter bucket ◀── retries exhausted
\`\`\`

## Run it

\`\`\`bash
npm run infra   # postgres + redis stand-ins on :4432 / :4379
npm start       # API on :4301, dashboard on :4300
npm test
\`\`\`

## Layout

| Path | What |
| --- | --- |
| \`src/server.mjs\` | API and dashboard listeners, delivery workers |
| \`src/router.mjs\` | Route table, probes, error shape |
| \`src/queue.mjs\` | Delivery queue and dead-letter bucket |
| \`src/sign.mjs\` | HMAC signing and verification |
| \`src/limiter.mjs\` | Token-bucket rate limiter |
| \`src/auth/\` | Sessions, OAuth (PKCE, state, JWKS) |
| \`infra/\` | Local postgres and redis stand-ins |
| \`docs/\` | Architecture and API reference |
`,
'.github/workflows/ci.yml': `name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm test
`,
'.plenum/lane.yaml': `version: 1
setup: node scripts/bootstrap.mjs
# Fallback when resources are invalid.
run: node src/server.mjs
ready: http://localhost:{port.api}/healthz
test: npm test
protected: shared
env:
  set:
    HARBOR_API_PORT: "{port.api}"
    HARBOR_WEB_PORT: "{port.web}"
ports:
  offset: 100
  expose:
    web:
      port: 4300
      kind: frontend
    api:
      port: 4301
      kind: backend
resources:
  infra:
    run: node infra/dev-infra.mjs
    ready: [4432, 4379]
    shared: true
    icon: database
  backend:
    run: node src/server.mjs --api
    needs: [infra]
    ready: ["http://localhost:{port.api}/healthz"]
    expose: [api]
    icon: hard-drives
  web:
    run: node src/server.mjs --web
    needs: [backend]
    ready: ["{port.web}"]
    expose: [web]
    icon: browser
`,
'scripts/bootstrap.mjs': `// Per-worktree setup: nothing to install, just fail early on an old Node.
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(\`harbor needs Node 20+, found \${process.versions.node}\`);
  process.exit(1);
}
console.log('harbor bootstrap ok');
`,
'infra/dev-infra.mjs': `// Local stand-ins for postgres and redis: they accept connections and log like the real thing.
import net from 'node:net';

const stamp = () => new Date().toISOString().slice(11, 23);
const services = [
  { name: 'postgres', port: 4432, banner: 'database system is ready to accept connections' },
  { name: 'redis', port: 4379, banner: 'Ready to accept connections tcp' },
];

const servers = services.map(({ name, port, banner }) => {
  const server = net.createServer((socket) => socket.end());
  server.listen(port, '127.0.0.1', () => console.log(\`\${stamp()} [\${name}] \${banner} port=\${port}\`));
  return server;
});

setInterval(() => {
  const buffers = 18 + Math.floor(Math.random() * 40);
  console.log(\`\${stamp()} [postgres] checkpoint complete: wrote \${buffers} buffers (0.\${buffers % 10}%)\`);
}, 7000);
setInterval(() => console.log(\`\${stamp()} [redis] 1 changes in 3600 seconds. Saving...\`), 11000);

const stop = () => {
  for (const s of servers) s.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
`,
'src/config.mjs': `const int = (value, fallback) => (value === undefined || value === '' ? fallback : Number.parseInt(value, 10));

export const config = Object.freeze({
  apiPort: int(process.env.HARBOR_API_PORT, 4301),
  webPort: int(process.env.HARBOR_WEB_PORT, 4300),
  pgPort: int(process.env.HARBOR_PG_PORT, 4432),
  redisPort: int(process.env.HARBOR_REDIS_PORT, 4379),
  signingSecret: process.env.HARBOR_SIGNING_SECRET ?? 'dev-only-secret',
  maxAttempts: int(process.env.HARBOR_MAX_ATTEMPTS, 6),
  rateLimit: { perSecond: int(process.env.HARBOR_RATE, 50), burst: int(process.env.HARBOR_BURST, 100) },
  sessionTtlMs: int(process.env.HARBOR_SESSION_TTL_MS, 30 * 60 * 1000),
});
`,
'src/log.mjs': `const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const min = LEVELS[process.env.HARBOR_LOG ?? 'info'];

export function log(level, message, fields = {}) {
  if (LEVELS[level] < min) return;
  const time = new Date().toISOString().slice(11, 23);
  const pairs = Object.entries(fields).map(([k, v]) => \`\${k}=\${v}\`).join(' ');
  console.log(\`\${time} \${level.toUpperCase().padEnd(5)} \${message}\${pairs ? \` \${pairs}\` : ''}\`);
}
`,
'src/sign.mjs': `import crypto from 'node:crypto';

export const sign = (secret, timestamp, body) =>
  \`v1=\${crypto.createHmac('sha256', secret).update(\`\${timestamp}.\${body}\`).digest('hex')}\`;

export function verify(secret, timestamp, body, header, { toleranceSec = 300, nowSec = Date.now() / 1000 } = {}) {
  if (Math.abs(nowSec - Number(timestamp)) > toleranceSec) return false;
  const expected = Buffer.from(sign(secret, timestamp, body));
  const given = Buffer.from(String(header ?? ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
`,
'test/sign.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { sign, verify } from '../src/sign.mjs';

const now = 1_700_000_000;

test('round-trips a signature', () => {
  const header = sign('s3cret', now, '{"id":1}');
  assert.ok(verify('s3cret', now, '{"id":1}', header, { nowSec: now }));
});

test('rejects a tampered body', () => {
  const header = sign('s3cret', now, '{"id":1}');
  assert.equal(verify('s3cret', now, '{"id":2}', header, { nowSec: now }), false);
});

test('rejects a stale timestamp', () => {
  const header = sign('s3cret', now, 'x');
  assert.equal(verify('s3cret', now, 'x', header, { nowSec: now + 301 }), false);
});
`,
'src/queue.mjs': `import crypto from 'node:crypto';

export function createQueue({ maxAttempts = 6, capacity = 5000 } = {}) {
  const items = [];
  const dead = [];
  const find = (id) => items.find((item) => item.id === id);

  return {
    enqueue({ url, event, payload }) {
      const id = \`dlv_\${crypto.randomBytes(5).toString('hex')}\`;
      items.push({ id, url, event, payload, attempts: 0, status: 'pending', at: Date.now() });
      if (items.length > capacity) items.shift();
      return id;
    },
    complete(id, ms) {
      const item = find(id);
      if (item) Object.assign(item, { status: 'delivered', ms });
    },
    fail(id, reason) {
      const item = find(id);
      if (!item) return;
      item.attempts += 1;
      item.lastError = reason;
      if (item.attempts >= maxAttempts) {
        item.status = 'dead';
        dead.push(item);
      } else {
        item.status = 'retrying';
      }
    },
    recent: (n) => items.slice(-n).reverse(),
    deadLetters: () => dead.slice(),
    depth: () => items.filter((i) => i.status === 'pending' || i.status === 'retrying').length,
  };
}
`,
'test/queue.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/queue.mjs';

const hook = { url: 'https://hooks.example/in', event: 'order.created', payload: {} };

test('delivered items leave the pending depth', () => {
  const q = createQueue();
  const id = q.enqueue(hook);
  assert.equal(q.depth(), 1);
  q.complete(id, 42);
  assert.equal(q.depth(), 0);
});

test('items move to the dead-letter bucket after max attempts', () => {
  const q = createQueue({ maxAttempts: 2 });
  const id = q.enqueue(hook);
  q.fail(id, 'upstream 503');
  assert.equal(q.deadLetters().length, 0);
  q.fail(id, 'upstream 503');
  assert.equal(q.deadLetters().length, 1);
});
`,
'src/metrics.mjs': `//#if hist
const percentile = (values, p) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};
//#endif

export function createMetrics() {
  const routes = new Map();
  return {
    observe(route, ms) {
      const r = routes.get(route) ?? { count: 0, totalMs: 0, samples: [] };
      r.count += 1;
      r.totalMs += ms;
//#if hist
      r.samples.push(ms);
      if (r.samples.length > 512) r.samples.shift();
//#endif
      routes.set(route, r);
    },
    snapshot() {
      return Object.fromEntries([...routes].map(([route, r]) => [route, {
        count: r.count,
        avgMs: +(r.totalMs / r.count).toFixed(2),
//#if hist
        p95Ms: +percentile(r.samples, 0.95).toFixed(2),
//#endif
      }]));
    },
  };
}
`,
'src/backoff.mjs': `//#if unify
import { config } from './config.mjs';
//#endif

export function backoffMs(attempt, { baseMs = 500, maxMs = 5 * 60_000, jitter = 0.2, random = Math.random } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const spread = exp * jitter;
  return Math.round(exp - spread + random() * spread * 2);
}
//#if unify

/** One policy for every worker so retries line up across the fleet. */
export const retryPolicy = { baseMs: 500, maxMs: 5 * 60_000, jitter: 0.2, maxAttempts: config.maxAttempts };
//#endif
`,
'test/backoff.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs } from '../src/backoff.mjs';

test('doubles each attempt without jitter', () => {
  const opts = { jitter: 0, baseMs: 100 };
  assert.deepEqual([1, 2, 3, 4].map((n) => backoffMs(n, opts)), [100, 200, 400, 800]);
});

test('never exceeds the cap', () => {
  assert.equal(backoffMs(40, { jitter: 0, maxMs: 60_000 }), 60_000);
});

test('stays inside the jitter band', () => {
  const lo = backoffMs(3, { baseMs: 100, jitter: 0.2, random: () => 0 });
  const hi = backoffMs(3, { baseMs: 100, jitter: 0.2, random: () => 1 });
  assert.deepEqual([lo, hi], [320, 480]);
});
`,
'src/db.mjs': `import net from 'node:net';

/** Minimal connection pool: enough to show up in the postgres stand-in's log and drain on shutdown. */
export function createPool({ port, size = 4, idleMs = 10_000 }) {
  const idle = [];
  const open = new Set();

  const connect = () => new Promise((resolve, reject) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => { open.add(socket); resolve(socket); });
    socket.once('error', reject);
    socket.once('close', () => open.delete(socket));
  });

  return {
    async acquire() {
      const socket = idle.pop() ?? (open.size < size ? await connect() : null);
      if (!socket) throw new Error('pool exhausted');
      return socket;
    },
    release(socket) {
      idle.push(socket);
      socket.setTimeout(idleMs, () => socket.destroy());
    },
    drain() {
      for (const socket of open) socket.destroy();
      idle.length = 0;
    },
  };
}
`,
'src/limiter.mjs': `/** Token bucket per key: \`perSecond\` refill, \`burst\` ceiling. */
export function createLimiter({ perSecond, burst, now = Date.now }) {
  const buckets = new Map();
  return {
    take(key, cost = 1) {
      const t = now();
      const bucket = buckets.get(key) ?? { tokens: burst, at: t };
      bucket.tokens = Math.min(burst, bucket.tokens + ((t - bucket.at) / 1000) * perSecond);
      bucket.at = t;
      const ok = bucket.tokens >= cost;
      if (ok) bucket.tokens -= cost;
      buckets.set(key, bucket);
      return ok;
    },
  };
}
`,
'test/limiter.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/limiter.mjs';

test('allows a burst then refuses', () => {
  const limiter = createLimiter({ perSecond: 1, burst: 3, now: () => 0 });
  assert.deepEqual([1, 2, 3, 4].map(() => limiter.take('a')), [true, true, true, false]);
});

test('refills over time', () => {
  let t = 0;
  const limiter = createLimiter({ perSecond: 2, burst: 2, now: () => t });
  limiter.take('a');
  limiter.take('a');
  assert.equal(limiter.take('a'), false);
  t = 1000;
  assert.equal(limiter.take('a'), true);
});

test('keys do not share a bucket', () => {
  const limiter = createLimiter({ perSecond: 1, burst: 1, now: () => 0 });
  assert.ok(limiter.take('a'));
  assert.ok(limiter.take('b'));
});
`,
'src/auth/session.mjs': `import crypto from 'node:crypto';

/** Session store with sliding expiry and id rotation. Swap the Map for redis when the pool lands. */
export function createSessionStore({ ttlMs, now = Date.now }) {
  const sessions = new Map();
  return {
    create(userId) {
      const id = crypto.randomBytes(18).toString('base64url');
      sessions.set(id, { userId, expires: now() + ttlMs });
      return id;
    },
    get(id) {
      const s = sessions.get(id);
      if (!s) return null;
      if (s.expires <= now()) { sessions.delete(id); return null; }
      s.expires = now() + ttlMs;
      return s;
    },
    rotate(id) {
      const s = sessions.get(id);
      if (!s) return null;
      sessions.delete(id);
      const next = crypto.randomBytes(18).toString('base64url');
      sessions.set(next, s);
      return next;
    },
    fromCookie(header = '') {
      const match = /(?:^|;\\s*)harbor_sid=([^;]+)/.exec(header);
      return match ? this.get(match[1]) : null;
    },
  };
}
`,
'test/session.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionStore } from '../src/auth/session.mjs';

test('sessions expire after the ttl', () => {
  let t = 0;
  const store = createSessionStore({ ttlMs: 1000, now: () => t });
  const id = store.create('u1');
  t = 999;
  assert.ok(store.get(id));
  t = 3000;
  assert.equal(store.get(id), null);
});

test('rotation invalidates the old id', () => {
  const store = createSessionStore({ ttlMs: 1000 });
  const id = store.create('u1');
  const next = store.rotate(id);
  assert.equal(store.get(id), null);
  assert.equal(store.get(next).userId, 'u1');
});
`,
'src/router.mjs': `import crypto from 'node:crypto';
import net from 'node:net';
import { config } from './config.mjs';
import { log } from './log.mjs';

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

const readJson = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
};
//#if probes

const reachable = (port) => new Promise((resolve) => {
  const socket = net.connect({ port, host: '127.0.0.1', timeout: 400 });
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
  socket.once('timeout', () => { socket.destroy(); resolve(false); });
});
//#endif
//#if proxy

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
export const stripHopByHop = (headers) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.includes(name.toLowerCase())));
//#endif

export function createRouter({ queue, metrics, limiter, sessions }) {
  const routes = [
    ['GET', '/healthz', (_req, res) => json(res, 200, { ok: true })],
//#if probes
    ['GET', '/readyz', async (_req, res) => {
      const [postgres, redis] = await Promise.all([reachable(config.pgPort), reachable(config.redisPort)]);
      json(res, postgres && redis ? 200 : 503, { postgres, redis });
    }],
//#endif
    ['GET', '/metrics', (_req, res) => json(res, 200, metrics.snapshot())],
    ['GET', '/v1/deliveries', (_req, res) => json(res, 200, { depth: queue.depth(), deliveries: queue.recent(25) })],
    ['POST', '/v1/webhooks', async (req, res) => {
      const body = await readJson(req);
      if (!body.url) return json(res, 422, { error: 'url is required' });
      const id = queue.enqueue({ url: body.url, event: body.event ?? 'ping', payload: body.payload ?? {} });
      json(res, 202, { id });
    }],
  ];
//#if routecache
  const table = new Map(routes.map(([method, path, fn]) => [\`\${method} \${path}\`, fn]));
//#endif

  return {
    async handle(req, res) {
      const started = process.hrtime.bigint();
      const { pathname } = new URL(req.url, 'http://harbor.local');
//#if limit
      if (!limiter.take(req.socket.remoteAddress)) {
        return json(res, 429, { error: 'rate limited' }, { 'retry-after': '1' });
      }
//#endif
//#if sessions
      req.session = sessions.fromCookie(req.headers.cookie);
//#endif
//#if routecache
      const fn = table.get(\`\${req.method} \${pathname}\`);
//#else
      const fn = routes.find(([method, path]) => method === req.method && path === pathname)?.[2];
//#endif
      if (!fn) return json(res, 404, { error: 'not found' });
      try {
        await fn(req, res);
      } catch (err) {
//#if errors
        const requestId = crypto.randomUUID().slice(0, 8);
        log('error', 'unhandled', { requestId, message: err.message });
        if (!res.headersSent) json(res, 500, { error: 'internal error', requestId });
//#else
        json(res, 500, { error: 'internal error' });
//#endif
      } finally {
        metrics.observe(pathname, Number(process.hrtime.bigint() - started) / 1e6);
      }
    },
  };
}
`,
'src/server.mjs': `import http from 'node:http';
import { readFileSync } from 'node:fs';
import { config } from './config.mjs';
import { log } from './log.mjs';
import { createMetrics } from './metrics.mjs';
import { createQueue } from './queue.mjs';
import { createRouter } from './router.mjs';
//#if db
import { createPool } from './db.mjs';
//#endif
//#if limit
import { createLimiter } from './limiter.mjs';
//#endif
//#if sessions
import { createSessionStore } from './auth/session.mjs';
//#endif

const metrics = createMetrics();
const queue = createQueue({ maxAttempts: config.maxAttempts });
//#if limit
const limiter = createLimiter(config.rateLimit);
//#else
const limiter = null;
//#endif
//#if sessions
const sessions = createSessionStore({ ttlMs: config.sessionTtlMs });
//#else
const sessions = null;
//#endif
//#if db
const pool = createPool({ port: config.pgPort });
//#endif
const router = createRouter({ queue, metrics, limiter, sessions });

const dashboard = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const api = http.createServer((req, res) => router.handle(req, res));
const web = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(dashboard.replace('__API__', \`http://localhost:\${config.apiPort}\`));
});

// --api / --web let a lane run only what it owns; omit both for the combined process.
const mode = process.argv.includes('--api') ? 'api' : process.argv.includes('--web') ? 'web' : 'all';
if (mode === 'all' || mode === 'api') {
  api.listen(config.apiPort, () => log('info', 'api listening', { port: config.apiPort, lane: process.env.PLENUM_LANE ?? '-' }));
}
if (mode === 'all' || mode === 'web') {
  web.listen(config.webPort, () => log('info', 'dashboard listening', { port: config.webPort }));
}

const TARGETS = [
  'https://hooks.acme.example/in',
  'https://api.northwind.example/webhooks',
  'https://events.contoso.example/harbor',
  'https://ingest.globex.example/v2/events',
];
const EVENTS = ['order.created', 'order.paid', 'invoice.finalized', 'customer.updated', 'refund.issued'];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Stand-in for real workers so a running lane has something to say.
function deliverOne() {
  const url = pick(TARGETS);
  const event = pick(EVENTS);
  const target = new URL(url).host;
  const id = queue.enqueue({ url, event, payload: {} });
  if (Math.random() < 0.09) {
    queue.fail(id, 'upstream 503');
    log('warn', 'delivery failed, will retry', { id, event, target, status: 503, attempt: 1 });
    return;
  }
  const ms = 18 + Math.round(Math.random() * 190);
  queue.complete(id, ms);
  metrics.observe('deliver', ms);
  log('info', 'delivered', { id, event, target, status: 200, ms });
}
if (mode === 'all' || mode === 'api') setInterval(deliverOne, 1100);
//#if shutdown

const shutdown = () => {
  log('info', 'draining');
//#if db
  pool.drain();
//#endif
  api.close();
  web.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
//#endif
`,
'web/index.html': `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>harbor</title>
<style>
  :root { color-scheme: dark; --bg: #14151a; --card: #1c1e25; --line: #2a2d37; --fg: #e8e9ee; --dim: #8a8f9e; --ok: #4cc38a; --warn: #e5b04a; }
  body { margin: 0; font: 14px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  main { max-width: 760px; margin: 48px auto; padding: 0 24px; }
  h1 { font-size: 20px; margin: 0 0 24px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 24px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
  .card b { display: block; font-size: 22px; font-variant-numeric: tabular-nums; }
  .card span { color: var(--dim); font-size: 12px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 8px 4px; border-bottom: 1px solid var(--line); }
  .delivered { color: var(--ok); } .retrying { color: var(--warn); }
</style>
</head>
<body>
<main>
  <h1>harbor</h1>
  <div class="grid">
    <div class="card"><b id="depth">–</b><span>in flight</span></div>
    <div class="card"><b id="count">–</b><span>delivered</span></div>
    <div class="card"><b id="p95">–</b><span>p95 ms</span></div>
  </div>
  <table id="rows"></table>
</main>
<script>
  const api = '__API__';
  async function tick() {
    const [d, m] = await Promise.all([fetch(api + '/v1/deliveries').then((r) => r.json()), fetch(api + '/metrics').then((r) => r.json())]);
    depth.textContent = d.depth;
    count.textContent = m.deliver?.count ?? 0;
    p95.textContent = m.deliver?.p95Ms ?? '–';
    rows.innerHTML = d.deliveries.map((x) => '<tr><td>' + x.id + '</td><td>' + x.event + '</td><td class="' + x.status + '">' + x.status + '</td></tr>').join('');
  }
  tick(); setInterval(tick, 1500);
</script>
</body>
</html>
`,
'docs/architecture.md': `# Architecture

Harbor is one process with three jobs: accept events, deliver them, and report on both.

## Delivery path

1. \`POST /v1/webhooks\` validates the payload and enqueues a delivery.
2. A worker signs the body (\`src/sign.mjs\`, HMAC-SHA256 over \`timestamp.body\`) and posts it to the subscriber.
3. A non-2xx answer schedules a retry with jittered exponential backoff (\`src/backoff.mjs\`).
4. After \`HARBOR_MAX_ATTEMPTS\` failures the delivery lands in the dead-letter bucket.

## Infrastructure

Postgres and redis are one shared \`infra\` resource. Lanes declare \`backend\` and
\`web\` under \`resources:\` in \`.plenum/lane.yaml\`, run only what they change, and
borrow the rest from Protected (\`protected: shared\`).

## Rate limiting

A token bucket per client address (\`HARBOR_RATE\` per second, \`HARBOR_BURST\` ceiling).
Refused requests get \`429\` with \`Retry-After: 1\`.
`,
'docs/api.md': `# API

| Method | Path | Notes |
| --- | --- | --- |
| GET | \`/healthz\` | Liveness. Always 200 while the process is up |
| GET | \`/readyz\` | 200 when postgres and redis answer, otherwise 503 |
| GET | \`/metrics\` | Per-route count, average, and p95 latency |
| GET | \`/v1/deliveries\` | Last 25 deliveries and current queue depth |
| POST | \`/v1/webhooks\` | \`{ url, event?, payload? }\` → \`202 { id }\` |

Errors are \`{ error, requestId? }\`. Use the request id when you open an issue.
`,
'CHANGELOG.md': `# Changelog
`,
};

// Files only created by lane branches / late commits.
export const EXTRA = {
'src/auth/pkce.mjs': `import crypto from 'node:crypto';

const b64url = (buf) => buf.toString('base64url');

export const codeVerifier = () => b64url(crypto.randomBytes(32));
export const codeChallengeS256 = (verifier) => b64url(crypto.createHash('sha256').update(verifier).digest());
`,
'test/pkce.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { codeChallengeS256, codeVerifier } from '../src/auth/pkce.mjs';

test('matches the RFC 7636 appendix B vector', () => {
  assert.equal(
    codeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('verifiers are url-safe and long enough', () => {
  assert.match(codeVerifier(), /^[A-Za-z0-9_-]{43}$/);
});
`,
'src/auth/state.mjs': `import crypto from 'node:crypto';

/** One-shot state nonces for the OAuth callback. */
export function createStateStore({ ttlMs = 10 * 60_000, now = Date.now } = {}) {
  const pending = new Map();
  return {
    issue() {
      const nonce = crypto.randomBytes(16).toString('base64url');
      pending.set(nonce, now() + ttlMs);
      return nonce;
    },
    consume(nonce) {
      const expires = pending.get(nonce);
      pending.delete(nonce);
      return expires !== undefined && expires > now();
    },
  };
}
`,
'src/auth/jwks.mjs': `import crypto from 'node:crypto';

/** Verify RS256 tokens against a keyset, memoizing imported keys by kid. */
export function createVerifier(fetchKeys) {
  const keys = new Map();
  const keyFor = async (kid) => {
    if (!keys.has(kid)) {
      const jwk = (await fetchKeys()).find((k) => k.kid === kid);
      if (!jwk) throw new Error(\`unknown key \${kid}\`);
      keys.set(kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    }
    return keys.get(kid);
  };
  return async function verify(token) {
    const [head, body, sig] = token.split('.');
    const { kid } = JSON.parse(Buffer.from(head, 'base64url'));
    const ok = crypto.verify('RSA-SHA256', Buffer.from(\`\${head}.\${body}\`), await keyFor(kid), Buffer.from(sig, 'base64url'));
    if (!ok) throw new Error('bad signature');
    return JSON.parse(Buffer.from(body, 'base64url'));
  };
}
`,
'src/auth/redirects.mjs': `/** Exact-match allowlist for OAuth redirect URIs; no prefix or wildcard matching. */
export const isAllowedRedirect = (uri, allowed) => {
  try {
    const u = new URL(uri);
    return allowed.some((a) => new URL(a).href === u.href);
  } catch {
    return false;
  }
};
`,
'src/webhooks/retry.mjs': `import { backoffMs } from '../backoff.mjs';

/** Decide what happens to a failed delivery: retry later, or give up and dead-letter it. */
export function nextStep({ attempt, maxAttempts, random }) {
  if (attempt >= maxAttempts) return { action: 'dead-letter' };
  return { action: 'retry', afterMs: backoffMs(attempt, { random }) };
}
`,
'test/deadletter.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { nextStep } from '../src/webhooks/retry.mjs';

test('retries until the cap, then dead-letters', () => {
  assert.equal(nextStep({ attempt: 3, maxAttempts: 4 }).action, 'retry');
  assert.equal(nextStep({ attempt: 4, maxAttempts: 4 }).action, 'dead-letter');
});

test('retry delay grows with the attempt number', () => {
  const random = () => 0.5;
  const a = nextStep({ attempt: 1, maxAttempts: 6, random }).afterMs;
  const b = nextStep({ attempt: 3, maxAttempts: 6, random }).afterMs;
  assert.ok(b > a);
});
`,
'src/audit.mjs': `import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';

/** Append-only JSONL audit log; rotates once the file passes maxBytes. */
export function createAuditLog(file, { maxBytes = 5 * 1024 * 1024 } = {}) {
  return {
    write(actor, action, detail = {}) {
      if (existsSync(file) && statSync(file).size > maxBytes) renameSync(file, \`\${file}.1\`);
      appendFileSync(file, \`\${JSON.stringify({ at: new Date().toISOString(), actor, action, ...detail })}\\n\`);
    },
  };
}
`,
'test/audit.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAuditLog } from '../src/audit.mjs';

const tmp = () => path.join(mkdtempSync(path.join(tmpdir(), 'harbor-audit-')), 'audit.jsonl');

test('writes one json line per entry', () => {
  const file = tmp();
  const audit = createAuditLog(file);
  audit.write('mira', 'webhook.created', { id: 'wh_1' });
  const [line] = readFileSync(file, 'utf8').trim().split('\\n');
  assert.equal(JSON.parse(line).action, 'webhook.created');
});

test('rotates past the size cap', () => {
  const file = tmp();
  const audit = createAuditLog(file, { maxBytes: 10 });
  audit.write('a', 'one');
  audit.write('a', 'two');
  assert.ok(existsSync(\`\${file}.1\`));
});
`,
'docs/openapi.yaml': `openapi: 3.1.0
info:
  title: harbor
  version: 0.9.4
paths:
  /healthz:
    get: { summary: Liveness, responses: { '200': { description: ok } } }
  /readyz:
    get: { summary: Readiness, responses: { '200': { description: ready }, '503': { description: infra unreachable } } }
  /v1/webhooks:
    post:
      summary: Enqueue a delivery
      requestBody:
        content:
          application/json:
            schema: { type: object, required: [url], properties: { url: { type: string }, event: { type: string } } }
      responses: { '202': { description: queued }, '422': { description: invalid } }
`,
};
