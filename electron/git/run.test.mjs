import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, resolveGitBin, resetGitBinCache } from './run.mjs';
import { applyShellPathAsync, resetShellPathCache } from '../shell-path.mjs';

test('resolveGitBin finds git on PATH', () => {
  resetGitBinCache();
  const bin = resolveGitBin({ useCache: false });
  assert.ok(bin);
  assert.equal(fs.existsSync(bin) || bin === 'git' || bin === 'git.exe', true);
});

test('resolveGitBin finds a system git when PATH is empty', () => {
  const bin = resolveGitBin({ pathEnv: '', useCache: false });
  if (process.platform === 'win32') {
    assert.ok(bin);
    return;
  }
  assert.equal(fs.existsSync(bin), true);
  assert.match(bin, /git$/);
});

test('git on a missing folder is not spawn git ENOENT', async () => {
  const missing = path.join(os.tmpdir(), `plenum-missing-cwd-${Date.now()}`);
  await assert.rejects(
    () => git(['rev-parse', '--is-inside-work-tree'], missing),
    (err) => {
      assert.match(String(err.message), /folder not found/i);
      assert.doesNotMatch(String(err.message), /spawn git/i);
      return true;
    },
  );
});

test('git still runs in a real folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-git-run-'));
  try {
    const out = await git(['--version'], dir);
    assert.match(out, /git version/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('git waits for the startup PATH read before running', async () => {
  resetShellPathCache();
  const before = process.env.PATH;
  let release;
  applyShellPathAsync({ read: () => new Promise((r) => { release = r; }), basePath: before });
  try {
    let done = false;
    const run = git(['--version'], os.tmpdir()).then((out) => { done = true; return out; });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(done, false, 'git must not run while the PATH read is pending');
    release(null);
    assert.match(await run, /git version/);
  } finally {
    process.env.PATH = before;
    resetShellPathCache();
  }
});
