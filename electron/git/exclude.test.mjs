import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendExcludeFor, removeExcludeLines } from './exclude.mjs';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-ex-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1');
  g('add', '-A'); g('commit', '-qm', 'i');
  return { dir, g };
}

test('appendExcludeFor writes shared info/exclude from a linked worktree, dedupes, undoes', async () => {
  const { dir, g } = repo();
  const wt = path.join(dir, '..', `${path.basename(dir)}-wt`);
  g('worktree', 'add', '-q', '-b', 'lane', wt);
  fs.mkdirSync(path.join(wt, 's/__pycache__'), { recursive: true });
  fs.writeFileSync(path.join(wt, 's/__pycache__/x.pyc'), 'x');
  fs.writeFileSync(path.join(wt, 'notes-local.md'), 'x');
  const added = await appendExcludeFor(wt, ['s/__pycache__/x.pyc', 'notes-local.md', 'src/real.js']);
  assert.deepEqual(added, ['__pycache__/', '/notes-local.md']);
  const exclude = path.join(dir, '.git/info/exclude');
  assert.match(fs.readFileSync(exclude, 'utf8'), /__pycache__\/\n\/notes-local\.md\n$/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' }), '', 'hidden in the lane');
  assert.deepEqual(await appendExcludeFor(wt, ['notes-local.md']), [], 'already there');
  await removeExcludeLines(wt, added);
  assert.doesNotMatch(fs.readFileSync(exclude, 'utf8'), /__pycache__|notes-local/);
});

test('appendExcludeFor rejects unsafe paths', async () => {
  const { dir } = repo();
  for (const bad of ['../x.pyc', '/abs.pyc', 'a\nb.pyc', '']) {
    await assert.rejects(appendExcludeFor(dir, [bad]), /Invalid path/);
  }
});
