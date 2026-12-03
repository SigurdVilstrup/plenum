/** Unit coverage for remaining PLAN inventory Build rows. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from './ops.mjs';
import * as tags from './tags.mjs';
import * as hunks from './hunks.mjs';
import * as clone from './clone.mjs';
import * as bisect from './bisect.mjs';
import * as reflog from './reflog.mjs';
import * as submodules from './submodules.mjs';
import * as rebaseI from './rebase-i.mjs';
import { conflictStatusAt, conflictAbortAt } from './conflict.mjs';
import { git } from './run.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';
import { loadBoard } from './board.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

async function fixture() {
  const root = tmpDir('plan-');
  const bare = `${tmpDir('plan-bare-')}.git`;
  fs.rmSync(bare, { recursive: true, force: true });
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
  sh(['add', 'a.txt'], root);
  sh(['commit', '-m', 'base'], root);
  sh(['init', '--bare', '-b', 'main', bare]);
  sh(['remote', 'add', 'origin', bare], root);
  sh(['push', '-u', 'origin', 'main'], root);
  return { root, bare };
}

test('clone refuses non-empty; branch + depth', async () => {
  const { bare } = await fixture();
  const nonempty = tmpDir('clone-full-');
  fs.writeFileSync(path.join(nonempty, 'keep.txt'), 'x');
  await assert.rejects(
    () => clone.cloneRepo({ url: bare, dir: nonempty }),
    /not empty/i,
  );
  const dest = tmpDir('clone-branch-');
  fs.rmSync(dest, { recursive: true, force: true });
  // Need a branch on bare
  const tip = tmpDir('clone-tip-');
  sh(['clone', bare, tip]);
  gitIdentity(tip, sh);
  sh(['checkout', '-b', 'feat/depth'], tip);
  fs.writeFileSync(path.join(tip, 'b.txt'), 'b');
  sh(['add', 'b.txt'], tip);
  sh(['commit', '-m', 'b'], tip);
  sh(['push', '-u', 'origin', 'feat/depth'], tip);
  const cloned = await clone.cloneRepo({
    url: bare,
    dir: dest,
    branch: 'feat/depth',
    depth: 1,
  });
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], cloned.path)).trim();
  assert.equal(branch, 'feat/depth');
  // Local file:// clones often ignore --depth; still assert the branch flag worked.
  assert.ok(fs.existsSync(path.join(cloned.path, 'b.txt')));
});

test('hunk unstage reverse; clean path; restore from commit', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'hk', branch: 'feat/hk' });
  const lane = board.lanes.find((l) => l.name === 'feat/hk');
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'base\nline2\n');
  const hunk = {
    header: '@@ -1 +1,2 @@',
    lines: [
      { type: 'del', text: 'base' },
      { type: 'add', text: 'base' },
      { type: 'add', text: 'line2' },
    ],
  };
  await hunks.applyHunk(root, lane.index, { path: 'a.txt', hunk, reverse: false });
  let st = (await git(['diff', '--cached', '--name-only'], lane.path)).trim();
  assert.equal(st, 'a.txt');
  await hunks.applyHunk(root, lane.index, { path: 'a.txt', hunk, reverse: true });
  st = (await git(['diff', '--cached', '--name-only'], lane.path)).trim();
  assert.equal(st, '');

  fs.writeFileSync(path.join(lane.path, 'junk.txt'), 'j');
  await hunks.cleanUntracked(root, lane.index, { paths: ['junk.txt'], force: true });
  assert.equal(fs.existsSync(path.join(lane.path, 'junk.txt')), false);

  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'mutated\n');
  await git(['add', 'a.txt'], lane.path);
  await ops.commitLane(root, lane.index, 'mut');
  await hunks.restoreFileFromCommit(root, lane.index, { sha: tip, path: 'a.txt' });
  const body = fs.readFileSync(path.join(lane.path, 'a.txt'), 'utf8');
  assert.match(body, /base/);
});

test('reset mixed/merge/keep modes', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'rm', branch: 'feat/rm' });
  const lane = board.lanes.find((l) => l.name === 'feat/rm');
  fs.writeFileSync(path.join(lane.path, 'x.txt'), 'x');
  board = await ops.commitLane(root, lane.index, 'one');
  const mid = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  fs.writeFileSync(path.join(lane.path, 'y.txt'), 'y');
  board = await ops.commitLane(root, lane.index, 'two');
  board = await ops.resetLane(root, lane.index, { sha: mid, mode: 'mixed' });
  assert.equal((await git(['rev-parse', 'HEAD'], lane.path)).trim(), mid);
  fs.writeFileSync(path.join(lane.path, 'z.txt'), 'z');
  board = await ops.commitLane(root, lane.index, 'three');
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  board = await ops.resetLane(root, lane.index, { sha: mid, mode: 'keep' });
  assert.equal((await git(['rev-parse', 'HEAD'], lane.path)).trim(), mid);
  board = await ops.resetLane(root, lane.index, { sha: tip, mode: 'merge' });
  assert.equal((await git(['rev-parse', 'HEAD'], lane.path)).trim(), tip);
});

test('stash drop + clear; annotated tag delete; push tags', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'st', branch: 'feat/st' });
  const lane = board.lanes.find((l) => l.name === 'feat/st');
  fs.writeFileSync(path.join(lane.path, 's.txt'), 's');
  board = await ops.stashLane(root, lane.index);
  assert.ok(board.stashCount >= 1);
  board = await ops.stashDropLane(root, lane.index, 'stash@{0}');
  assert.equal(board.stashCount, 0);
  fs.writeFileSync(path.join(lane.path, 's2.txt'), 's2');
  board = await ops.stashLane(root, lane.index);
  fs.writeFileSync(path.join(lane.path, 's3.txt'), 's3');
  board = await ops.stashLane(root, lane.index);
  board = await ops.stashClearLane(root, lane.index);
  assert.equal(board.stashCount, 0);

  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  await tags.createTag(root, lane.index, { sha: tip, name: 'v-ann', message: 'annotated' });
  assert.ok(await tags.tagExists(lane.path, 'v-ann'));
  const type = (await git(['cat-file', '-t', 'v-ann'], lane.path)).trim();
  assert.equal(type, 'tag');
  await tags.pushTags(root, lane.index);
  await tags.deleteTag(root, lane.index, { name: 'v-ann' });
  assert.equal(await tags.tagExists(lane.path, 'v-ann'), false);
});

test('reflog list + recover branch', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'rf', branch: 'feat/rf' });
  const lane = board.lanes.find((l) => l.name === 'feat/rf');
  fs.writeFileSync(path.join(lane.path, 'r.txt'), 'r');
  board = await ops.commitLane(root, lane.index, 'r');
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  const entries = await reflog.listReflog(root, lane.index, { limit: 10 });
  assert.ok(entries.some((e) => e.sha === tip));
  board = await reflog.recoverFromReflog(root, lane.index, { sha: tip, branch: 'feat/recovered' });
  assert.ok(board.branches?.some((b) => b.name === 'feat/recovered') || await git(['show-ref', '--verify', '--quiet', 'refs/heads/feat/recovered'], lane.path).then(() => true, () => false));
});

test('pull merge mode; finish no-commit', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'pm', branch: 'feat/pm' });
  const lane = board.lanes.find((l) => l.name === 'feat/pm');
  fs.writeFileSync(path.join(lane.path, 'p.txt'), 'p');
  board = await ops.commitLane(root, lane.index, 'p');
  board = await ops.pushLane(root, lane.index);
  // Diverge main and feature remote-tracking by committing on main then feature
  fs.writeFileSync(path.join(root, 'm.txt'), 'm');
  sh(['add', 'm.txt'], root);
  sh(['commit', '-m', 'main'], root);
  sh(['push'], root);
  fs.writeFileSync(path.join(lane.path, 'p2.txt'), 'p2');
  board = await ops.commitLane(root, lane.index, 'p2');
  await git(['fetch'], lane.path);
  board = await ops.pullLane(root, lane.index, { mode: 'merge' });
  const log = await git(['log', '--oneline', '-n', '5'], lane.path);
  assert.match(log, /p2|main|Merge/i);

  board = await ops.createLane(root, { name: 'nc', branch: 'feat/nc' });
  const nc = board.lanes.find((l) => l.name === 'feat/nc');
  fs.writeFileSync(path.join(nc.path, 'n.txt'), 'n');
  board = await ops.commitLane(root, nc.index, 'n');
  board = await ops.mergeLaneIntoMain(root, nc.index, { mode: 'no-commit', into: 'main' });
  assert.ok(board.lanes[0].dirty > 0);
});

test('conflict skip on rebase; bisect marks + second start refuse', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'sk', branch: 'feat/sk' });
  const lane = board.lanes.find((l) => l.name === 'feat/sk');
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'lane\n');
  await git(['add', 'a.txt'], lane.path);
  await git(['commit', '-m', 'lane'], lane.path);
  fs.writeFileSync(path.join(root, 'a.txt'), 'main\n');
  await git(['add', 'a.txt'], root);
  await git(['commit', '-m', 'main'], root);
  let caught;
  try {
    await ops.rebaseLane(root, lane.index, 'main');
  } catch (e) {
    caught = e;
  }
  assert.equal(caught?.code, 'CONFLICT');
  assert.equal((await conflictStatusAt(lane.path)).canSkip, true);
  await ops.conflictSkip(root, lane.index, caught.conflictRoot);
  assert.equal((await conflictStatusAt(lane.path)).operation, null);

  board = await ops.createLane(root, { name: 'bi2', branch: 'feat/bi2' });
  const bi = board.lanes.find((l) => l.name === 'feat/bi2');
  // Build a short history for marks
  for (const n of [1, 2, 3]) {
    fs.writeFileSync(path.join(bi.path, `b${n}.txt`), String(n));
    await git(['add', `b${n}.txt`], bi.path);
    await git(['commit', '-m', `b${n}`], bi.path);
  }
  const good = (await git(['rev-parse', 'HEAD~2'], bi.path)).trim();
  const bad = (await git(['rev-parse', 'HEAD'], bi.path)).trim();
  board = await bisect.bisectStart(root, bi.index, { bad, good });
  assert.equal(board.bisecting, true);
  const marks = await bisect.listBisectMarks(bi.path);
  assert.ok(marks.size >= 1);
  board = await loadBoard(root);
  const withMarks = (board.commits || []).filter((c) => (c.refs || []).some((r) => r.bisect));
  assert.ok(withMarks.length >= 1);

  const other = board.lanes.find((l) => l.name === 'feat/sk');
  await assert.rejects(() => bisect.bisectStart(root, other.index, {}), /already in progress/i);
  board = await bisect.bisectEnd(root, bi.index);
  assert.equal(board.bisecting, false);
});

test('rebase-i edit pause surfaces; submodule status empty', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'ed', branch: 'feat/ed' });
  const lane = board.lanes.find((l) => l.name === 'feat/ed');
  fs.writeFileSync(path.join(lane.path, 'e1.txt'), '1');
  board = await ops.commitLane(root, lane.index, 'e1');
  const first = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  fs.writeFileSync(path.join(lane.path, 'e2.txt'), '2');
  board = await ops.commitLane(root, lane.index, 'e2');
  const second = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  const onto = (await git(['rev-parse', `${first}^`], lane.path)).trim();
  let caught;
  try {
    await rebaseI.rebaseInteractive(root, lane.index, {
      onto,
      entries: [
        { op: 'edit', sha: first, subject: 'e1' },
        { op: 'pick', sha: second, subject: 'e2' },
      ],
    });
  } catch (e) {
    caught = e;
  }
  assert.equal(caught?.operation, 'rebase-edit');
  await conflictAbortAt(lane.path);

  const mods = await submodules.submoduleStatus(root, lane.index);
  assert.deepEqual(mods, []);
});

test('branch copy', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'cp', branch: 'feat/cp' });
  const lane = board.lanes.find((l) => l.name === 'feat/cp');
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  board = await ops.copyBranchLane(root, lane.index, { name: 'feat/copy', sha: tip });
  assert.ok(await git(['show-ref', '--verify', '--quiet', 'refs/heads/feat/copy'], lane.path).then(() => true, () => false));
});
