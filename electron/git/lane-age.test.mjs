import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, gitIdentity } from './test-tmp.mjs';
import { loadBoard } from './board.mjs';
import { worktreeCreatedAt, ageHours } from './lane-age.mjs';

const sh = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

function fixture() {
  const root = tmpDir('plenum-age-');
  const wt = tmpDir('plenum-age-wt-');
  fs.rmSync(wt, { recursive: true, force: true });
  sh(['init', '-b', 'main'], root);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  sh(['add', '.'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/x', wt], root);
  return { root, wt, cleanup: () => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(wt, { recursive: true, force: true }); } };
}

test('worktreeCreatedAt reads the worktree admin dir', () => {
  const { wt, cleanup } = fixture();
  try {
    const d = worktreeCreatedAt(wt);
    assert.ok(d instanceof Date);
    assert.ok(Math.abs(Date.now() - d.getTime()) < 60e3);
  } finally { cleanup(); }
});

test('worktreeCreatedAt returns null for the main checkout', () => {
  const { root, cleanup } = fixture();
  try { assert.equal(worktreeCreatedAt(root), null); } finally { cleanup(); }
});

test('ageHours rounds to one decimal', () => {
  const now = Date.now();
  assert.equal(ageHours(new Date(now - 12.34 * 3600e3), now), 12.3);
  assert.equal(ageHours(null, now), null);
});

test('loadBoard exposes ageHours on every tier', async () => {
  const { root, cleanup } = fixture();
  try {
    for (const tier of ['full', 'medium', 'light', 'local']) {
      const { lanes } = await loadBoard(root, { tier });
      assert.equal(lanes[0].ageHours, null);
      assert.equal(lanes[0].createdAt, null);
      assert.equal(typeof lanes[1].ageHours, 'number');
      assert.equal(typeof lanes[1].createdAt, 'string');
    }
  } finally { cleanup(); }
});
