#!/usr/bin/env node
/**
 * Stop a leftover `npm run dev` (Vite + Electron) for this checkout.
 * Safe: only signals process groups whose command is scripts/dev.mjs with cwd here.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';
import { DEFAULT_DEV_PORT } from './dev-port.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** True only for a real `node scripts/dev.mjs` argv, not a shell that merely mentions the path. */
function isDevScript(command) {
  return /(?:^|[/\s])node(?:\.exe)?\s+(?:\.[/\\])?scripts[/\\]dev\.mjs(?:\s|$)/.test(command);
}

function vitePort() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
    const m = src.match(/port:\s*(\d+)/);
    if (m) return Number(m[1]);
  } catch { /* ignore */ }
  return DEFAULT_DEV_PORT;
}

function psRows() {
  const out = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) return null;
      return { pid: Number(m[1]), pgid: Number(m[2]), command: m[3] };
    })
    .filter(Boolean);
}

function cwdOf(pid) {
  try {
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
    const n = out.split('\n').find((l) => l.startsWith('n'));
    return n ? n.slice(1) : '';
  } catch {
    return '';
  }
}

function isAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portListenerPids(port) {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
    return [...new Set(out.split(/\s+/).map(Number).filter(Boolean))];
  } catch {
    return [];
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(true));
  });
}

const rootReal = fs.realpathSync(ROOT);
const ownPgid = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());

const candidates = psRows().filter((r) => r.pid !== process.pid && isDevScript(r.command));
const ours = [];
for (const r of candidates) {
  if (r.pgid === ownPgid || r.pgid <= 1) continue;
  const cwd = cwdOf(r.pid);
  let real = '';
  try {
    real = cwd ? fs.realpathSync(cwd) : '';
  } catch {
    real = cwd;
  }
  if (real === rootReal || real.startsWith(`${rootReal}${path.sep}`)) {
    ours.push({ ...r, cwd: real });
  }
}

const groups = [...new Set(ours.map((r) => r.pgid))];
if (!groups.length) {
  const port = vitePort();
  const listeners = portListenerPids(port);
  if (listeners.length) {
    console.log(`[plenum] no scripts/dev.mjs for ${rootReal}, but port ${port} is held by pid(s) ${listeners.join(', ')}`);
    console.log('[plenum] refuse to kill unknown processes; stop them yourself, then retry');
    process.exit(1);
  }
  console.log('[plenum] nothing to clean');
  process.exit(0);
}

console.log(`[plenum] stopping ${groups.length} dev group${groups.length === 1 ? '' : 's'}: ${groups.join(', ')}`);
for (const g of groups) {
  if (!isAlive(g)) continue;
  try {
    process.kill(-g, 'SIGTERM');
  } catch { /* gone */ }
}

const deadline = Date.now() + 5000;
while (Date.now() < deadline && groups.some(isAlive)) await sleep(100);
for (const g of groups.filter(isAlive)) {
  try {
    process.kill(-g, 'SIGKILL');
  } catch { /* gone */ }
}

const port = vitePort();
if (!(await isPortFree(port))) {
  const listeners = portListenerPids(port);
  console.error(`[plenum] port ${port} still busy${listeners.length ? ` (pid ${listeners.join(', ')})` : ''}`);
  process.exit(1);
}

console.log(`[plenum] cleaned; port ${port} is free`);
