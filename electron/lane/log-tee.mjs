#!/usr/bin/env node
/**
 * Prefix each stdout/stderr line with a local HH:mm:ss stamp and append to a log file.
 * Spawned as the supervised process so logging survives CLI `up` exit.
 *
 * Usage: node log-tee.mjs <logPath> <shell-command>
 */
import fs from 'node:fs';
import { spawnShellAsync } from './shell.mjs';

const logPath = process.argv[2];
const command = process.argv[3];
if (!logPath || command == null || command === '') {
  process.stderr.write('usage: log-tee <logPath> <shell-command>\n');
  process.exit(2);
}

// Set only so Electron runs this file as Node; the lane's own command (e.g. electron .) must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;

const out = fs.createWriteStream(logPath, { flags: 'a' });

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function attach(stream) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      out.write(`${stamp()} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buf) {
      out.write(`${stamp()} ${buf}\n`);
      buf = '';
    }
  });
}

let child;
try {
  child = spawnShellAsync(String(command), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    cwd: process.cwd(),
  });
} catch (err) {
  try { out.write(`${stamp()} [plenum] ${err.message}\n`); } catch { /* */ }
  out.end(() => process.exit(1));
}

if (child) {
  attach(child.stdout);
  attach(child.stderr);

  child.on('error', (err) => {
    try { out.write(`${stamp()} [plenum] ${err.message}\n`); } catch { /* */ }
    out.end(() => process.exit(1));
  });

  child.on('exit', (code, signal) => {
    const exit = () => process.exit(code == null ? (signal ? 1 : 0) : code);
    if (!out.writable || out.writableFinished) exit();
    else out.end(exit);
  });
}
