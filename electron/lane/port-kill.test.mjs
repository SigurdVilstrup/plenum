import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import {
  canForceKill,
  isRefusedPid,
  isVmProxyComm,
  killListeners,
  normalizePorts,
  parseLsofListeners,
} from './port-kill.mjs';
import { isPortFree } from './probes.mjs';

test('normalizePorts keeps unique valid TCP ports', () => {
  assert.deepEqual(normalizePorts([80, '443', 80, 0, -1, 70000, 'x', 22]), [80, 443, 22]);
  assert.deepEqual(normalizePorts(null), []);
});

test('parseLsofListeners reads pid and comm from -Fpc', () => {
  const text = ['p12345', 'cnode', 'p99', 'c', 'p1', 'croot', 'p4242', 'cvite'].join('\n');
  assert.deepEqual(parseLsofListeners(text), [
    { pid: 12345, comm: 'node' },
    { pid: 99, comm: '' },
    { pid: 4242, comm: 'vite' },
  ]);
});

test('isRefusedPid blocks self, parent, and pid ≤ 1', () => {
  assert.equal(isRefusedPid(1), true);
  assert.equal(isRefusedPid(0), true);
  assert.equal(isRefusedPid(process.pid, { selfPid: process.pid, parentPid: 999 }), true);
  assert.equal(isRefusedPid(888, { selfPid: process.pid, parentPid: 888 }), true);
  assert.equal(isRefusedPid(777, { selfPid: process.pid, parentPid: 888 }), false);
});

test('isVmProxyComm matches hypervisor forwarders', () => {
  assert.equal(isVmProxyComm('docker-proxy'), true);
  assert.equal(isVmProxyComm('com.docker.backend'), true);
  assert.equal(isVmProxyComm('orbstack'), true);
  assert.equal(isVmProxyComm('node'), false);
});

test('canForceKill hides unsupported and proxy-only cases', () => {
  assert.equal(canForceKill({ supported: false, listeners: [{ port: 80, pid: 9, comm: 'node' }] }), false);
  assert.equal(canForceKill({ supported: true, listeners: [] }), true);
  assert.equal(canForceKill({
    supported: true,
    listeners: [{ port: 80, pid: 9, comm: 'docker-proxy' }],
  }), false);
  assert.equal(canForceKill({
    supported: true,
    listeners: [{ port: 80, pid: 9, comm: 'node' }],
  }), true);
});

function listenEphemeral() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ srv, port });
    });
    srv.on('error', reject);
  });
}

/** Child listener so killListeners is not asked to signal the test process itself. */
function spawnListener() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `
      const net = require('net');
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => {
        process.stdout.write(String(s.address().port));
      });
      setInterval(() => {}, 60_000);
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (buf) => {
      out += buf;
      const port = Number(out.trim());
      if (Number.isInteger(port) && port > 0) resolve({ child, port });
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (!out.trim()) reject(new Error(`listener exited early: ${code}`));
    });
  });
}

test('killListeners frees a local TCP listener', async (t) => {
  if (process.platform === 'win32') {
    t.skip('lsof-based kill is not supported on Windows');
    return;
  }
  const { child, port } = await spawnListener();
  t.after(() => {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  });

  assert.equal(await isPortFree(port), false);
  const res = await killListeners([port]);
  assert.equal(res.ok, true, res.message || 'kill should succeed');
  assert.ok(res.killed.includes(child.pid));
  assert.equal(await isPortFree(port), true);
});

test('killListeners succeeds when the port is already free', async (t) => {
  if (process.platform === 'win32') {
    t.skip('lsof-based kill is not supported on Windows');
    return;
  }
  const { srv, port } = await listenEphemeral();
  await new Promise((r) => srv.close(() => r()));
  assert.equal(await isPortFree(port), true);
  const res = await killListeners([port]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.killed, []);
  assert.deepEqual(res.stillBusy, []);
});

test('killListeners refuses to signal this process when it holds the port', async (t) => {
  if (process.platform === 'win32') {
    t.skip('lsof-based kill is not supported on Windows');
    return;
  }
  const { srv, port } = await listenEphemeral();
  t.after(() => new Promise((r) => srv.close(() => r())));
  assert.equal(await isPortFree(port), false);
  const res = await killListeners([port]);
  assert.equal(res.ok, false);
  assert.ok(!res.killed.includes(process.pid));
  assert.ok(res.stillBusy.includes(port));
  assert.equal(await isPortFree(port), false);
});
