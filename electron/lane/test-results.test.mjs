import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tt-home-'));
process.env.HOME = home;
const { workingTreeHash, lookupTestTree, laneTestState, withTestRecord, trackedFingerprint, commonDir } = await import('./test-results.mjs');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tt-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: undefined } }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  return { dir, g };
}

test('workingTreeHash matches HEAD tree when clean, ignores untracked, changes on edit, leaves index alone', async () => {
  const { dir, g } = repo();
  const head = g('rev-parse', 'HEAD^{tree}');
  assert.equal(await workingTreeHash(dir), head);
  fs.writeFileSync(path.join(dir, 'untracked.pyc'), 'x');
  fs.writeFileSync(path.join(dir, 'ignored.txt'), 'x');
  assert.equal(await workingTreeHash(dir), head, 'untracked + ignored files do not count');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  const edited = await workingTreeHash(dir);
  assert.notEqual(edited, head);
  assert.equal(g('status', '--porcelain'), 'M a.txt\n?? untracked.pyc', 'real index untouched (leading space trimmed)');
  g('commit', '-qam', 'two');
  assert.equal(g('rev-parse', 'HEAD^{tree}'), edited, 'hash equals the tree of the commit made from it');
});

// g() trims, which eats the leading space of the first porcelain line; re-read untrimmed here.
const status = (dir) => execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: dir, encoding: 'utf8' })
  .split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), path: l.slice(3) }));

test('withTestRecord: passed, then stale on edit, failed on a failing run; untracked output stays fresh', async () => {
  const { dir, g } = repo();
  const head = () => g('rev-parse', 'HEAD');
  const fpNow = async () => trackedFingerprint(dir, head(), status(dir));
  assert.equal(laneTestState(dir, head(), status(dir)), null, 'never tested');

  const res = await withTestRecord(dir, async () => {
    fs.writeFileSync(path.join(dir, 'coverage.out'), 'x'); // a run that leaves an untracked file
    return { ok: true, at: 5 };
  }, fpNow);
  assert.equal(res.tree, g('rev-parse', 'HEAD^{tree}'));
  assert.equal(laneTestState(dir, head(), status(dir)), 'passed');
  assert.deepEqual(lookupTestTree(await commonDir(dir), res.tree), { ok: true, at: 5 });
  assert.equal(lookupTestTree('/other/repo/.git', res.tree), null, 'trees are per repo');

  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
  assert.equal(laneTestState(dir, head(), status(dir)), 'stale');

  await withTestRecord(dir, async () => ({ ok: false, at: 6 }), fpNow);
  assert.equal(laneTestState(dir, head(), status(dir)), 'failed');
});

test('workingTreeHash works in a linked worktree', async () => {
  const { dir, g } = repo();
  const wt = `${dir}-wt`;
  g('worktree', 'add', '-q', '-b', 'lane', wt);
  assert.equal(await workingTreeHash(wt), g('rev-parse', 'HEAD^{tree}'));
  fs.writeFileSync(path.join(wt, 'a.txt'), 'lane edit\n');
  assert.notEqual(await workingTreeHash(wt), g('rev-parse', 'HEAD^{tree}'));
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '', 'main checkout untouched');
});
