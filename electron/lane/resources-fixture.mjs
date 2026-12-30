// Shared fixture for the resource-lane suites: isolated HOME, fake HTTP services, a repo with three lanes.
// Import it before anything that loads supervisor.mjs (the run registry lives under the HOME set here).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated profile: the run registry lives under this HOME, never the user's ~/.plenum.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-rup-home-')));
process.env.HOME = HOME;
export const supervisor = await import('./supervisor.mjs');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
export function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

/** Commit `name` on the checked-out branch: the baseline runs committed files only. */
export function commitFile(root, name) {
  sh(['add', name], root);
  sh(['commit', '-m', name], root);
}

// Fake service: HTTP on PLENUM_PORT_<argv[2]>; answers with its pid, cwd and port env.
// `fail-<NAME>` in its cwd makes it exit 3, `delay-<NAME>` (ms) delays its listen; PIDFILE collects every pid started.
export const SERVER = `
import fs from 'node:fs';
import http from 'node:http';
const name = process.argv[2];
if (process.env.PIDFILE) fs.appendFileSync(process.env.PIDFILE, name + ' ' + process.pid + '\\n');
if (fs.existsSync('fail-' + name)) { console.error('boom-' + name + ' cannot start'); process.exit(3); }
const env = { API: process.env.PLENUM_PORT_API, DB: process.env.PLENUM_PORT_DB, WEB: process.env.PLENUM_PORT_WEB, LANE: process.env.PLENUM_LANE, URL_API: process.env.PLENUM_URL_API };
const delay = fs.existsSync('delay-' + name) ? Number(fs.readFileSync('delay-' + name, 'utf8')) : 0;
const srv = http.createServer((q, s) => s.end(JSON.stringify({ name, pid: process.pid, cwd: process.cwd(), env })));
setTimeout(() => srv.listen(Number(process.env['PLENUM_PORT_' + name])), delay);
`;

export function recipe(base, { cycle = false, stop = '', cache = false, root = '' } = {}) {
  return [
    'version: 1',
    'run: node server.mjs WEB',
    'ports:',
    '  offset: 100',
    '  slots: 8',
    '  expose:',
    `    db: ${base}`,
    '    api:',
    `      port: ${base + 1}`,
    '      kind: backend',
    '    web:',
    `      port: ${base + 2}`,
    '      kind: frontend',
    ...(cache ? [`    cache: ${base + 3}`] : []),
    'resources:',
    // An owned resource with no needs; its key sorts before the borrowed ones (root dir is ovl-rup-z-*).
    ...(cache ? [
      '  cache:',
      '    run: node server.mjs CACHE',
      '    ready: ["http://127.0.0.1:{port.cache}/"]',
      '    expose: [cache]',
      `    stop: node ${path.join(root, 'stop.mjs')}`,
    ] : []),
    '  infra:',
    '    run: node server.mjs DB',
    '    ready: ["http://127.0.0.1:{port.db}/"]',
    '    shared: true',
    '    expose: [db]',
    '  backend:',
    '    run: node server.mjs API',
    `    needs: [infra${cycle ? ', web' : ''}]`,
    '    ready: ["http://127.0.0.1:{port.api}/"]',
    '    expose: [api]',
    ...(stop ? [`    stop: ${stop}`] : []),
    '  web:',
    '    run: node server.mjs WEB',
    '    needs: [backend]',
    '    ready: ["http://127.0.0.1:{port.web}/"]',
    '    expose: [web]',
    '',
  ].join('\n');
}

export async function fixture(opts = {}) {
  // Spread bases so parallel test-file processes rarely collide (slots×100 + expose span ~800).
  const stride = 800;
  const base = 20000
    + ((process.pid * 17 + Math.floor(Math.random() * 1000)) % 40) * stride
    + Math.floor(Math.random() * 40);
  const root = supervisor.canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-rup-z-')));
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'server.mjs'), SERVER);
  fs.writeFileSync(path.join(root, 'stop.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(new URL('./stops.log', import.meta.url), 'stop\\n');\n");
  sh(['add', 'server.mjs'], root);
  sh(['commit', '-m', 'init'], root);
  const lanes = {};
  for (const n of ['a', 'b', 'c']) {
    const wt = path.join(os.tmpdir(), `ovl-rup-wt-${n}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    sh(['worktree', 'add', '-b', `feat/${n}`, wt], root);
    lanes[n] = supervisor.canonicalPath(wt);
  }
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), opts.manifest ?? recipe(base, { ...opts, root }));
  const pidfile = path.join(root, 'pids');
  process.env.PIDFILE = pidfile;
  return { root, base, lanes, pidfile, port: (name, slot) => base + { db: 0, api: 1, web: 2 }[name] + 100 * slot };
}

export function spawnedPids(f) {
  try {
    return fs.readFileSync(f.pidfile, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
      const [name, pid] = l.split(' ');
      return { name, pid: Number(pid) };
    });
  } catch { return []; }
}

export async function get(port) {
  const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
  return res.json();
}

export async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error('timed out');
}

export async function cleanup(f) {
  for (const p of [f.root, ...Object.values(f.lanes)]) { try { await supervisor.down(f.root, p); } catch { /* ignore */ } }
  for (const { pid } of spawnedPids(f)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  for (const [k, row] of Object.entries(supervisor.getInstances(f.root))) {
    if (row.pid) { try { process.kill(-row.pid, 'SIGKILL'); } catch { /* gone */ } }
    void k;
  }
  fs.rmSync(supervisor.registryPathFor(f.root), { force: true, recursive: true });
  fs.rmSync(f.root, { recursive: true, force: true });
  for (const wt of Object.values(f.lanes)) fs.rmSync(wt, { recursive: true, force: true });
}

export const reg = (f) => JSON.parse(fs.readFileSync(supervisor.registryPathFor(f.root), 'utf8'));
export const byResource = (f, name) => Object.entries(supervisor.getInstances(f.root)).filter(([, r]) => r.resource === name);
