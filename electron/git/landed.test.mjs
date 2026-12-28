import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, gitIdentity } from './test-tmp.mjs';
import { loadBoard, isTreeLanded } from './board.mjs';

const sh = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

/** Repo with main and a lane worktree on feat/x holding two commits (a.txt, b.txt). */
function fixture({ commits = true } = {}) {
  const root = tmpDir('plenum-landed-');
  const wt = tmpDir('plenum-landed-wt-');
  fs.rmSync(wt, { recursive: true, force: true });
  sh(['init', '-b', 'main'], root);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'base.txt'), 'one\ntwo\nthree\n');
  sh(['add', '.'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/x', wt], root);
  if (commits) {
    for (const f of ['a.txt', 'b.txt']) {
      fs.writeFileSync(path.join(wt, f), `${f}\n`);
      sh(['add', f], wt);
      sh(['commit', '-m', `add ${f}`], wt);
    }
  }
  const cleanup = () => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  };
  return { root, wt, cleanup };
}

test('squash-merged lane is landed', async () => {
  const { root, cleanup } = fixture();
  try {
    sh(['merge', '--squash', 'feat/x'], root);
    sh(['commit', '-m', 'squash feat/x'], root);
    assert.equal(await isTreeLanded('feat/x', 'main', root), true);
    assert.equal((await loadBoard(root)).lanes[1].readiness, 'safe');
  } finally { cleanup(); }
});

test('rebased-with-edits lane is landed', async () => {
  const { root, cleanup } = fixture();
  try {
    sh(['cherry-pick', '-n', 'feat/x~1', 'feat/x'], root);
    sh(['commit', '-m', 'lane work, reworded'], root);
    fs.writeFileSync(path.join(root, 'other.txt'), 'unrelated\n');
    sh(['add', 'other.txt'], root);
    sh(['commit', '-m', 'unrelated later change'], root);
    assert.equal((await loadBoard(root)).lanes[1].readiness, 'safe');
  } finally { cleanup(); }
});

test('partially landed lane is not', async () => {
  const { root, wt, cleanup } = fixture();
  try {
    sh(['merge', '--squash', 'feat/x'], root);
    sh(['commit', '-m', 'squash feat/x'], root);
    fs.writeFileSync(path.join(wt, 'c.txt'), 'c\n');
    sh(['add', 'c.txt'], wt);
    sh(['commit', '-m', 'add c.txt'], wt);
    assert.equal(await isTreeLanded('feat/x', 'main', root), false);
    assert.equal((await loadBoard(root)).lanes[1].readiness, 'unmerged');
  } finally { cleanup(); }
});

test('conflicting lane is not landed', async () => {
  const { root, wt, cleanup } = fixture();
  try {
    fs.writeFileSync(path.join(wt, 'base.txt'), 'one\nLANE\nthree\n');
    sh(['commit', '-am', 'lane edit'], wt);
    fs.writeFileSync(path.join(root, 'base.txt'), 'one\nMAIN\nthree\n');
    sh(['commit', '-am', 'main edit'], root);
    assert.equal(await isTreeLanded('feat/x', 'main', root), false);
    assert.equal(sh(['status', '--porcelain'], root).trim(), '');
  } finally { cleanup(); }
});

test('fresh lane is not landed', async () => {
  const { root, cleanup } = fixture({ commits: false });
  try {
    assert.notEqual((await loadBoard(root)).lanes[1].readiness, 'safe');
  } finally { cleanup(); }
});
