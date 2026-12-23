import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as supervisor from './supervisor.mjs';
import { rememberProject } from '../project.mjs';

// Keep the project list and registries out of the real ~/.plenum.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-proj-home-'));

test('a lane gets the same port slot in every repo of a project', async () => {
  const dir = supervisor.canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-proj-slots-')));
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  for (const r of [a, b]) execFileSync('git', ['init', '-q', r]);
  const opts = { manifest: {}, checkFree: false };
  // Only repos opened together as a project share slots.
  assert.equal(await supervisor.ensurePortSlot(a, path.join(a, '.worktrees', 'zero'), opts), 1);
  assert.equal(await supervisor.ensurePortSlot(b, path.join(b, '.worktrees', 'other'), opts), 1);
  for (const r of [a, b]) fs.rmSync(supervisor.registryPathFor(r), { force: true });
  rememberProject(dir, [a, b]);
  try {
    assert.equal(await supervisor.ensurePortSlot(a, path.join(a, '.worktrees', 'one'), opts), 1);
    assert.equal(await supervisor.ensurePortSlot(a, path.join(a, '.worktrees', 'two'), opts), 2);
    // Same lane in the other repo: same slot.
    assert.equal(await supervisor.ensurePortSlot(b, path.join(b, '.worktrees', 'two'), opts), 2);
    // A new lane skips slots other lanes hold anywhere in the project.
    assert.equal(await supervisor.ensurePortSlot(b, path.join(b, '.worktrees', 'three'), opts), 3);
  } finally {
    fs.rmSync(process.env.HOME, { recursive: true, force: true });
  }
});
