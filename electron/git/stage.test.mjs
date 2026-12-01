import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as ops from './ops.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function fixture() {
  const root = tmpDir('stage-');
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
  sh(['add', 'a.txt'], root);
  sh(['commit', '-m', 'base'], root);
  return root;
}

test('stage / unstage / index-only commit', async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, 'a.txt'), 'edit\n');
  fs.writeFileSync(path.join(root, 'b.txt'), 'new\n');
  let board = await ops.stageLaneFiles(root, 0, ['a.txt']);
  let dirty = board.lanes[0].dirtyFiles;
  assert.ok(dirty.find((f) => f.path === 'a.txt' && f.code[0] === 'M'));
  assert.ok(dirty.find((f) => f.path === 'b.txt' && f.code === '??'));

  board = await ops.commitLane(root, 0, 'only a', []);
  assert.equal(board.lanes[0].dirty, 1);
  assert.ok(board.lanes[0].dirtyFiles.every((f) => f.path === 'b.txt'));

  board = await ops.stageLaneFiles(root, 0, []);
  board = await ops.unstageLaneFiles(root, 0, ['b.txt']);
  dirty = board.lanes[0].dirtyFiles;
  assert.ok(dirty.find((f) => f.path === 'b.txt' && f.code === '??'));

  await assert.rejects(() => ops.commitLane(root, 0, 'empty', []), /Nothing staged/);
  await assert.rejects(() => ops.stageLaneFiles(root, 0, ['../escape.txt']), /not a current uncommitted/);
  await assert.rejects(() => ops.stageLaneFiles(root, 0, [path.join(root, 'b.txt')]), /not a current uncommitted/);
  await assert.rejects(() => ops.stageLaneFiles(root, 0, ['missing.txt']), /not a current uncommitted/);
});
