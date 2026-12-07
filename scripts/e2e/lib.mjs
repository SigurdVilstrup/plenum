// E2E harness for lane resources: isolated Plenum profile, real services, evidence recording, cleanup.
// HOME is redirected BEFORE any Plenum module loads (electron/paths.mjs reads os.homedir() at import),
// so the supervisor, CLI and MCP all use tmp/e2e-stack/home/.plenum and never the user's ~/.plenum.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E, REPO, REPO_ROOT, addLane, buildRepo as build, git, useRecipe } from './build-repo.mjs';

export { E2E, REPO, REPO_ROOT, addLane, git, useRecipe };
export const ORIG_HOME = process.env.E2E_ORIG_HOME || os.homedir();
export const HOME = path.join(E2E, 'home');
fs.mkdirSync(HOME, { recursive: true });
process.env.E2E_ORIG_HOME = ORIG_HOME;
process.env.HOME = HOME;
process.env.PLENUM_DISABLE_AUTO_UPDATE = '1';
if (os.homedir() !== HOME) throw new Error(`HOME redirect failed: os.homedir() is ${os.homedir()}`);

const load = (rel) => import(pathToFileURL(path.join(REPO_ROOT, rel)).href);
/** The real supervisor API (registry under the isolated HOME). */
export const sup = await load('electron/lane/supervisor.mjs');
export const manifest = await load('electron/lane/manifest.mjs');
export const { isPortFree } = await load('electron/lane/probes.mjs');
if (!sup.registryPathFor(REPO).startsWith(HOME + path.sep)) throw new Error(`registry escapes the isolated HOME: ${sup.registryPathFor(REPO)}`);

/** Fixture ports: db 4600, api 4601, web 4602, offset 10, 8 slots. */
export const PORTS = { db: 4600, api: 4601, web: 4602, offset: 10, slots: 8 };
export const portFor = (name, slot) => PORTS[name] + PORTS.offset * slot;
export const FIXTURE_PORTS = Array.from({ length: PORTS.slots }, (_, s) => ['db', 'api', 'web'].map((n) => portFor(n, s))).flat();

// ---------- results ----------

const RESULTS_ROOT = path.join(E2E, 'results');
let run = null;

/** Start a results directory tmp/e2e-stack/results/<timestamp>/ with run.json metadata. */
export function startRun(meta) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(RESULTS_ROOT, ts);
  fs.mkdirSync(dir, { recursive: true });
  run = { dir, meta: { startedAt: new Date().toISOString(), sha: git(REPO_ROOT, 'rev-parse', 'HEAD'), dirty: git(REPO_ROOT, 'status', '--porcelain').split('\n').filter(Boolean), commands: [], ...meta }, results: [] };
  writeRun();
  return dir;
}
export const resultsDir = () => run?.dir;
function writeRun() {
  fs.writeFileSync(path.join(run.dir, 'run.json'), `${JSON.stringify(run.meta, null, 2)}\n`);
  fs.writeFileSync(path.join(run.dir, 'results.json'), `${JSON.stringify(run.results, null, 2)}\n`);
}
export function finishRun(extra = {}) {
  Object.assign(run.meta, { finishedAt: new Date().toISOString() }, extra);
  writeRun();
}
/** Note a command the harness ran (shown in the report). */
export function noteCommand(cmd) {
  if (run) { run.meta.commands.push(cmd); writeRun(); }
}

/**
 * Append one check to results.json. `evidence` is any JSON (HTTP bodies, ps rows, registry, log tails);
 * screenshots go in `evidence.screenshots` as paths, stored relative to the results directory.
 */
export function record(id, name, evidence, pass) {
  const ev = { ...evidence };
  if (Array.isArray(ev.screenshots)) ev.screenshots = ev.screenshots.map((p) => path.relative(run.dir, path.resolve(run.dir, p)));
  run.results.push({ id, name, pass: Boolean(pass), at: new Date().toISOString(), evidence: ev });
  writeRun();
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${name}`);
  return Boolean(pass);
}

/** Checks recorded so far in this run for scenario `id`. */
export const checks = (id) => (run ? run.results.filter((r) => r.id === id) : []);

// ---------- probes ----------

export function buildRepo(opts) {
  if (fixtureProcs().length) throw new Error('fixture processes are still running; run cleanup first');
  return build(opts);
}

export async function fetchJson(url, { timeoutMs = 3000 } = {}) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { url, status: res.status, body };
  } catch (err) {
    return { url, status: 0, error: err.cause?.code || err.message };
  }
}

/**
 * `ps` rows for a list of pids, or for every process whose command matches `pattern` (RegExp or string).
 * @returns {{ pid:number, ppid:number, pgid:number, rssKb:number, cpu:number, command:string }[]}
 */
export function psRows(pidsOrPattern) {
  const pids = Array.isArray(pidsOrPattern) ? pidsOrPattern.filter((p) => Number(p) > 0).map(Number) : null;
  if (pids && !pids.length) return [];
  const args = ['-o', 'pid=,ppid=,pgid=,rss=,%cpu=,command=', ...(pids ? ['-p', pids.join(',')] : ['-ax'])];
  let out = '';
  try { out = execFileSync('ps', args, { encoding: 'utf8' }); } catch (err) { out = err.stdout || ''; }
  const rows = out.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, pgid, rss, cpu, command]) => ({ pid: +pid, ppid: +ppid, pgid: +pgid, rssKb: +rss, cpu: +cpu.replace(',', '.'), command }));
  if (pids) return rows;
  const re = pidsOrPattern instanceof RegExp ? pidsOrPattern : new RegExp(pidsOrPattern);
  return rows.filter((r) => re.test(r.command));
}
export const sumRss = (rows) => rows.reduce((n, r) => n + r.rssKb, 0);

/** Process tree rooted at `pid` (the pid plus all descendants) as ps rows. */
export function treeRows(pid) {
  const all = psRows(/./);
  const keep = new Set([Number(pid)]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of all) if (keep.has(r.ppid) && !keep.has(r.pid)) { keep.add(r.pid); grew = true; }
  }
  return all.filter((r) => keep.has(r.pid));
}

/** Fixture processes (services/{db,backend,web,all}.mjs and Plenum's log-tee wrapper) whose cwd is under tmp/e2e-stack. */
export function fixtureProcs() {
  const cands = psRows(/services\/(db|backend|web|all)\.mjs|log-tee\.mjs/);
  if (!cands.length) return [];
  let out = '';
  try { out = execFileSync('lsof', ['-a', '-p', cands.map((r) => r.pid).join(','), '-d', 'cwd', '-Fpn'], { encoding: 'utf8' }); } catch (err) { out = err.stdout || ''; }
  const cwd = new Map();
  let pid = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) cwd.set(pid, line.slice(1));
  }
  const root = fs.realpathSync(E2E);
  return cands.filter((r) => (cwd.get(r.pid) || '').startsWith(root)).map((r) => ({ ...r, cwd: cwd.get(r.pid) }));
}

export async function busyPorts(ports = FIXTURE_PORTS) {
  const res = await Promise.all(ports.map(async (p) => ((await isPortFree(p)) ? null : p)));
  return res.filter(Boolean);
}

export async function waitFor(fn, { timeoutMs = 20_000, intervalMs = 200, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch (err) { last = err; }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

/** The run registry JSON for the e2e repo (or null). */
export function registry(root = REPO) {
  try { return JSON.parse(fs.readFileSync(sup.registryPathFor(root), 'utf8')); } catch { return null; }
}

export function logTail(target, lines = 20) {
  try { return fs.readFileSync(sup.logPathFor(REPO, target), 'utf8').trimEnd().split('\n').slice(-lines); } catch { return []; }
}

/** Service processes (not the log-tee wrappers) of `services/<name>.mjs` under tmp/e2e-stack. */
export const serviceProcs = (name) => fixtureProcs().filter((r) => new RegExp(`services/${name}\\.mjs`).test(r.command) && !/log-tee\.mjs/.test(r.command));

/** `sup.up` + track what it started. */
export async function upLane(lanePath, opts = {}) {
  noteCommand(`supervisor.up(repo, ${path.relative(REPO, lanePath) || 'protected'}, ${JSON.stringify(opts)})`);
  try {
    return await sup.up(REPO, lanePath, opts);
  } finally {
    trackRegistry();
  }
}

/** Instance rows of the e2e registry keyed by `<owner relative to repo>::<resource>` ('' = Protected). */
export function instanceRows() {
  const out = {};
  const top = fs.realpathSync(REPO);
  for (const [k, v] of Object.entries(registry()?.instances || {})) out[`${path.relative(top, k.slice(0, k.lastIndexOf('::'))) || 'protected'}::${v.resource}`] = v;
  return out;
}

// ---------- process bookkeeping (kill only what the harness started) ----------

const PGID_FILE = path.join(E2E, 'pgids.json');
const ownPgid = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
const readPgids = () => { try { return new Set(JSON.parse(fs.readFileSync(PGID_FILE, 'utf8'))); } catch { return new Set(); } };

/** Remember the process groups of `pids` (persisted, so a crashed run can still be cleaned up). */
export function track(pids) {
  const set = readPgids();
  for (const r of psRows([].concat(pids))) if (r.pgid > 1 && r.pgid !== ownPgid) set.add(r.pgid);
  fs.writeFileSync(PGID_FILE, JSON.stringify([...set]));
}

/** Track every pid in the e2e registry (lanes and shared); everything there was started by the harness. */
export function trackRegistry() {
  const reg = registry();
  if (!reg) return;
  const pids = [reg.shared?.pid, ...Object.values(reg.lanes || {}).map((l) => l?.pid)];
  for (const inst of Object.values(reg.instances || {})) pids.push(inst?.pid);
  track(pids.filter(Boolean));
}

/**
 * Stop everything the harness started: supervisor down for registered lanes and shared, then SIGTERM/SIGKILL
 * to each recorded process group. Returns `{ ok, procs, busyPorts }`; ok means no fixture process and no busy port.
 */
export async function cleanup() {
  trackRegistry();
  const reg = registry();
  if (reg) {
    // Lanes (run processes, and resource lanes' own instances), then what Plenum started for them.
    const owners = Object.keys(reg.instances || {}).map((k) => k.slice(0, k.lastIndexOf('::')));
    for (const p of new Set([...Object.keys(reg.lanes || {}), ...Object.keys(reg.active || {}), ...owners])) await sup.down(REPO, p).catch(() => {});
    for (const k of Object.keys(registry()?.instances || {})) await sup.stopInstance(REPO, k).catch(() => {});
    if (reg.shared) await sup.sharedDown(REPO).catch(() => {});
  }
  // A recorded pgid is signalled only if that group still holds a fixture process under tmp/e2e-stack;
  // otherwise it is stale (process gone, pgid reused after a crash or reboot) and is dropped unsignalled.
  const ours = new Set(fixtureProcs().map((r) => r.pgid));
  const groups = [...readPgids()].filter((g) => ours.has(g));
  const alive = (g) => { try { process.kill(-g, 0); return true; } catch { return false; } };
  for (const g of groups.filter(alive)) { try { process.kill(-g, 'SIGTERM'); } catch { /* gone */ } }
  await waitFor(() => !groups.some(alive), { timeoutMs: 5000 }).catch(() => {
    for (const g of groups.filter(alive)) { try { process.kill(-g, 'SIGKILL'); } catch { /* gone */ } }
  });
  fs.rmSync(PGID_FILE, { force: true });
  // Each scenario starts from an empty registry (no active flags or rows from the last one).
  fs.rmSync(sup.registryPathFor(REPO), { force: true });
  const procs = await waitFor(() => (fixtureProcs().length ? null : []), { timeoutMs: 3000 }).catch(() => fixtureProcs());
  const busy = await busyPorts();
  return { ok: !procs.length && !busy.length, procs, busyPorts: busy };
}

// ---------- CLI and MCP ----------

const CLI = path.join(REPO_ROOT, 'bin/plenum.mjs');

/** Run `node bin/plenum.mjs ...args` with the isolated HOME; parses stdout as JSON when it is. */
export function runCli(args, { cwd = REPO, timeoutMs = 120_000 } = {}) {
  noteCommand(`plenum ${args.join(' ')}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      let json = null;
      try { json = JSON.parse(stdout); } catch { /* text output */ }
      trackRegistry();
      resolve({ code, stdout, stderr, json });
    });
  });
}

/** Spawn `plenum mcp` (stdio JSON-RPC), `initialize`, then `tools/call` once. Returns the result (text content parsed). */
export function mcpCall(tool, args = {}, { cwd = REPO, timeoutMs = 120_000 } = {}) {
  noteCommand(`mcp ${tool} ${JSON.stringify(args)}`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`mcp ${tool} timed out: ${stderr}`)); }, timeoutMs);
    let replied = false;
    child.stderr.on('data', (d) => { stderr += d; });
    child.once('exit', (code, sig) => {
      if (replied) return;
      clearTimeout(timer);
      reject(new Error(`mcp ${tool}: server exited (${code ?? sig}) before replying: ${stderr.slice(-2000)}`));
    });
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // stray log line on stdout
        if (msg.id === 1) {
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
        } else if (msg.id === 2) {
          replied = true;
          clearTimeout(timer);
          child.kill('SIGTERM');
          trackRegistry();
          const text = msg.result?.content?.[0]?.text;
          let data = text;
          try { data = JSON.parse(text); } catch { /* plain text */ }
          resolve({ isError: Boolean(msg.result?.isError), data, raw: msg });
        }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } } });
  });
}
