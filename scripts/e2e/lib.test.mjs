// cleanup() signals a recorded process group only while it still holds a fixture process under tmp/e2e-stack.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { E2E, REPO_ROOT, cleanup, track, waitFor } from './lib.mjs';

const kids = [];
after(() => { for (const k of kids) { try { process.kill(-k.pid, 'SIGKILL'); } catch { /* gone */ } } });
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function startGroup(args, cwd) {
  const child = spawn(process.execPath, args, { cwd, detached: true, stdio: 'ignore', env: { ...process.env, PLENUM_PORT_DB: '0', HOG_MB: '1' } });
  kids.push(child);
  return child;
}

test('a recorded pgid of an unrelated live process is not signalled; a fixture group is', async () => {
  const stranger = startGroup(['-e', 'setInterval(() => {}, 1000)'], os.tmpdir());
  const fixture = startGroup([path.join(REPO_ROOT, 'fixtures/stack-demo/services/db.mjs')], E2E);
  await new Promise((r) => setTimeout(r, 500));
  track([stranger.pid, fixture.pid]); // detached: pgid === pid
  await cleanup();
  assert.ok(isAlive(stranger.pid), 'unrelated process group must survive cleanup');
  await waitFor(() => !isAlive(fixture.pid), { timeoutMs: 6000, label: 'fixture group to stop' });
});
