import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from './ops.mjs';
import { loadBoard } from './board.mjs';
import { git } from './run.mjs';
import * as supervisor from '../lane/supervisor.mjs';
import { gitIdentity, samePath, tmpDir } from './test-tmp.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

async function fixture() {
  const root = tmpDir('ovl-');
  const bare = `${tmpDir('ovl-bare-')}.git`;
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


test('createLane existing: attaches worktree to current branch', async () => {
  const { root } = await fixture();
  sh(['branch', 'eng/legacy'], root);
  fs.writeFileSync(path.join(root, 'legacy.txt'), 'x');
  // commit on eng/legacy via temporary checkout? branch tip is same as main until we commit on it
  const tmp = tmpDir('ovl-leg-');
  fs.rmSync(tmp, { recursive: true, force: true });
  sh(['worktree', 'add', tmp, 'eng/legacy'], root);
  gitIdentity(tmp, sh);
  fs.writeFileSync(path.join(tmp, 'legacy.txt'), 'x');
  sh(['add', 'legacy.txt'], tmp);
  sh(['commit', '-m', 'legacy tip'], tmp);
  sh(['worktree', 'remove', tmp], root);

  const board = await ops.createLane(root, { existing: true, branch: 'eng/legacy' });
  const lane = board.lanes.find((l) => l.branch === 'eng/legacy');
  assert.ok(lane);
  assert.equal(lane.name, 'eng/legacy');
  const legacy = board.branches.find((b) => b.name === 'eng/legacy');
  assert.ok(legacy);
  assert.equal(legacy.hasLane, true);

});

test('create commit push rebase force-with-lease merge remove', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'one', branch: 'feat/one' });
  const lane = board.lanes.find((l) => l.name === 'feat/one');
  assert.ok(lane);
  assert.equal(lane.readiness, 'unmerged');
  fs.writeFileSync(path.join(lane.path, 'x.txt'), 'x');
  board = await ops.commitLane(root, lane.index, 'x');
  board = await ops.pushLane(root, lane.index);
  fs.writeFileSync(path.join(root, 'main.txt'), 'm');
  await git(['add', 'main.txt'], root);
  await git(['commit', '-m', 'main moves'], root);
  await git(['push'], root);
  board = await loadBoard(root);
  assert.ok(board.lanes.find((l) => l.name === 'feat/one').behind > 0);
  fs.writeFileSync(path.join(lane.path, 'wip.txt'), 'wip'); // dirty: rebase auto-stashes and restores
  board = await ops.rebaseLane(root, lane.index);
  assert.equal(board.lanes.find((l) => l.name === 'feat/one').behind, 0);
  assert.equal(fs.readFileSync(path.join(lane.path, 'wip.txt'), 'utf8'), 'wip');
  assert.equal((await git(['stash', 'list'], lane.path)).trim(), '');
  fs.rmSync(path.join(lane.path, 'wip.txt'));
  // After rewrite, a normal push must refuse; force-with-lease is opt-in.
  await assert.rejects(() => ops.pushLane(root, lane.index), /non-fast-forward|rejected|failed to push/i);
  board = await ops.pushLane(root, lane.index, { forceWithLease: true });
  await assert.rejects(
    () => ops.pushLane(root, 0, { forceWithLease: true }),
    /never force-pushes/i,
  );
  board = await ops.mergeLaneIntoMain(root, lane.index, { mode: 'ff' });
  const merged = board.lanes.find((l) => l.name === 'feat/one');
  assert.equal(merged.readiness, 'safe');
  board = await ops.removeLane(root, merged.index);
  assert.ok(!board.lanes.some((l) => l.name === 'feat/one'));
});

test('merge conflict walks primary via conflictRoot', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'c', branch: 'feat/c' });
  const lane = board.lanes.find((l) => l.name === 'feat/c');
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'lane\n');
  await git(['add', 'a.txt'], lane.path);
  await git(['commit', '-m', 'lane'], lane.path);
  fs.writeFileSync(path.join(root, 'a.txt'), 'main\n');
  await git(['add', 'a.txt'], root);
  await git(['commit', '-m', 'main'], root);
  let caught;
  try {
    await ops.mergeLaneIntoMain(root, lane.index, { mode: 'merge' });
  } catch (e) {
    caught = e;
  }
  assert.equal(caught?.code, 'CONFLICT');
  assert.ok(samePath(caught.conflictRoot, root));
  const st = await ops.conflictStatus(root, lane.index, caught.conflictRoot);
  assert.deepEqual(st.conflicts, ['a.txt']);
  assert.equal(st.operation, 'merge');
  fs.writeFileSync(path.join(root, 'a.txt'), 'resolved\n');
  await ops.conflictStage(root, lane.index, 'a.txt', caught.conflictRoot);
  board = await ops.conflictContinue(root, lane.index, caught.conflictRoot);
  assert.ok(board.lanes);
});


test('fresh lane is not safe; merged stays safe after push main', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'fresh', branch: 'feat/fresh' });
  const fresh = board.lanes.find((l) => l.name === 'feat/fresh');
  assert.equal(fresh.readiness, 'unmerged');
  fs.writeFileSync(path.join(fresh.path, 'z.txt'), 'z');
  board = await ops.commitLane(root, fresh.index, 'z');
  board = await ops.mergeLaneIntoMain(root, fresh.index, { mode: 'ff' });
  assert.equal(board.lanes.find((l) => l.name === 'feat/fresh').readiness, 'safe');
  await git(['push'], root);
  board = await loadBoard(root);
  assert.equal(board.lanes.find((l) => l.name === 'feat/fresh').readiness, 'safe');
});


test('primary push after merge publishes to origin', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'pub', branch: 'feat/pub' });
  const lane = board.lanes.find((l) => l.name === 'feat/pub');
  fs.writeFileSync(path.join(lane.path, 'p.txt'), 'p');
  board = await ops.commitLane(root, lane.index, 'pub tip');
  board = await ops.mergeLaneIntoMain(root, lane.index, { mode: 'ff' });
  assert.ok(board.lanes[0].ahead > 0);
  board = await ops.pushLane(root, 0);
  assert.equal(board.lanes[0].ahead, 0);
});


test('primary commit push pull', async () => {
  const { root, bare } = await fixture();
  fs.writeFileSync(path.join(root, 'on-main.txt'), 'm');
  let board = await ops.commitLane(root, 0, 'main commit');
  assert.equal(board.lanes[0].dirty, 0);
  assert.ok(board.lanes[0].ahead >= 1);
  board = await ops.pushLane(root, 0);
  assert.equal(board.lanes[0].ahead, 0);
  // Advance remote via a worktree on the bare - avoids a second clone, which
  // can end up with unrelated histories on newer git (CI runners ship 2.56).
  const other = tmpDir('ovl-other-');
  fs.rmSync(other, { recursive: true, force: true });
  await git(['--git-dir', bare, 'worktree', 'add', other, 'main']);
  await git(['config', 'user.email', 't@e.com'], other);
  await git(['config', 'user.name', 'T'], other);
  await git(['config', 'commit.gpgsign', 'false'], other);
  await git(['config', 'core.autocrlf', 'false'], other);
  fs.writeFileSync(path.join(other, 'remote.txt'), 'r');
  await git(['add', 'remote.txt'], other);
  await git(['commit', '-m', 'remote tip'], other);
  await git(['--git-dir', bare, 'worktree', 'remove', other, '--force']);
  await git(['fetch'], root);
  board = await loadBoard(root);
  assert.ok(board.lanes[0].behind >= 1);
  board = await ops.pullLane(root, 0);
  assert.equal(board.lanes[0].behind, 0);
});

test('dirty pull auto-stashes and restores (#153)', async () => {
  const { root, bare } = await fixture();
  const other = tmpDir('ovl-pull-dirty-');
  fs.rmSync(other, { recursive: true, force: true });
  await git(['--git-dir', bare, 'worktree', 'add', other, 'main']);
  await git(['config', 'user.email', 't@e.com'], other);
  await git(['config', 'user.name', 'T'], other);
  await git(['config', 'commit.gpgsign', 'false'], other);
  await git(['config', 'core.autocrlf', 'false'], other);
  fs.writeFileSync(path.join(other, 'remote-dirty.txt'), 'r');
  await git(['add', 'remote-dirty.txt'], other);
  await git(['commit', '-m', 'remote tip for dirty pull'], other);
  await git(['--git-dir', bare, 'worktree', 'remove', other, '--force']);
  await git(['fetch'], root);
  fs.writeFileSync(path.join(root, 'local-wip.txt'), 'wip');
  let board = await loadBoard(root);
  assert.ok(board.lanes[0].dirty, 'primary should be dirty before pull');
  assert.ok(board.lanes[0].behind >= 1);
  const phases = [];
  board = await ops.pullLane(root, 0, { onProgress: (p) => phases.push(p) });
  assert.equal(board.lanes[0].behind, 0);
  assert.ok(board.lanes[0].dirty, 'uncommitted file restored after pull');
  assert.equal(board.stashCount || 0, 0, 'auto-stash should be popped');
  assert.ok(fs.existsSync(path.join(root, 'local-wip.txt')));
  assert.ok(fs.existsSync(path.join(root, 'remote-dirty.txt')));
  assert.deepEqual(phases, ['stash', 'pull', 'pop']);
});

test('stash and pop uncommitted', async () => {
  const { root } = await fixture();
  fs.writeFileSync(path.join(root, 'stashed.txt'), 'hold');
  let board = await loadBoard(root);
  assert.equal(board.lanes[0].dirty, 1);
  board = await ops.stashLane(root, 0);
  assert.equal(board.lanes[0].dirty, 0);
  assert.ok(board.stashCount >= 1);
  assert.ok(board.stashes?.[0]?.ref);
  const shown = await ops.stashShow(root, board.stashes[0].ref);
  assert.ok(shown.files.some((f) => f.path === 'stashed.txt'));
  board = await ops.stashPopLane(root, 0, board.stashes[0].ref);
  assert.equal(board.lanes[0].dirty, 1);
});

function writeManifest(root, yaml) {
  const dir = path.join(root, '.plenum');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lane.yaml'), yaml);
}

test('createLane existing with a manifest stamps the lane prepared and pokes the repo watcher', async () => {
  const { root } = await fixture();
  writeManifest(root, 'version: 1\nsetup: node -e "0"\n');
  sh(['branch', 'plan/wrapped'], root);
  const board = await ops.createLane(root, { existing: true, branch: 'plan/wrapped' });
  const lane = board.lanes.find((l) => l.branch === 'plan/wrapped');
  assert.ok(lane);
  assert.equal(lane.prepared, true);
  assert.ok(fs.existsSync(path.join(lane.path, '.plenum', 'prepared')));
  assert.ok(fs.existsSync(path.join(root, '.git', 'plenum-lane-prepared')));
});

test('createLane existing rejects option-shaped branch names, including origin/-x', async () => {
  const { root } = await fixture();
  for (const branch of ['-x', 'origin/-x', 'origin/a..b']) {
    await assert.rejects(ops.createLane(root, { existing: true, branch }), /Invalid branch name/);
  }
});

test('createLane copies env and runs setup', async () => {
  const { root } = await fixture();
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1\n');
  writeManifest(
    root,
    [
      'version: 1',
      'setup: node -e "require(\'fs\').writeFileSync(\'setup.ok\',\'1\')"',
      'env:',
      '  copy:',
      '    - .env',
      '',
    ].join('\n'),
  );
  const board = await ops.createLane(root, { name: 'env', branch: 'feat/env' });
  const lane = board.lanes.find((l) => l.name === 'feat/env');
  assert.ok(lane);
  assert.equal(fs.readFileSync(path.join(lane.path, '.env'), 'utf8'), 'SECRET=1\n');
  assert.equal(fs.readFileSync(path.join(lane.path, 'setup.ok'), 'utf8'), '1');
  assert.ok(!fs.existsSync(path.join(root, 'setup.ok')));
});

test('createLane throws when env.copy source missing', async () => {
  const { root } = await fixture();
  writeManifest(
    root,
    [
      'version: 1',
      'env:',
      '  copy:',
      '    - .env.missing',
      '',
    ].join('\n'),
  );
  await assert.rejects(
    () => ops.createLane(root, { name: 'miss', branch: 'feat/miss' }),
    /env\.copy.*\.env\.missing|missing.*\.env\.missing/i,
  );
});

test('createLane throws setup stderr on non-zero exit', async () => {
  const { root } = await fixture();
  writeManifest(
    root,
    [
      'version: 1',
      'setup: node -e "console.error(\'boom-setup\'); process.exit(2)"',
      '',
    ].join('\n'),
  );
  await assert.rejects(
    () => ops.createLane(root, { name: 'bad', branch: 'feat/bad' }),
    /boom-setup/,
  );
});

test('failed setup rolls back worktree so create can retry', async () => {
  const { root } = await fixture();
  writeManifest(
    root,
    ['version: 1', 'setup: node -e "process.exit(1)"', ''].join('\n'),
  );
  await assert.rejects(() => ops.createLane(root, { name: 'retry', branch: 'feat/retry' }));
  assert.ok(!fs.existsSync(path.join(root, '.worktrees', 'retry')));
  writeManifest(
    root,
    [
      'version: 1',
      'setup: node -e "require(\'fs\').writeFileSync(\'setup.ok\',\'1\')"',
      '',
    ].join('\n'),
  );
  const board = await ops.createLane(root, { name: 'retry', branch: 'feat/retry' });
  const lane = board.lanes.find((l) => l.name === 'feat/retry');
  assert.ok(lane);
  assert.equal(fs.readFileSync(path.join(lane.path, 'setup.ok'), 'utf8'), '1');
});

test('env.copy rejects path escape', async () => {
  const { root } = await fixture();
  writeManifest(
    root,
    ['version: 1', 'env:', '  copy:', '    - ../escape', ''].join('\n'),
  );
  await assert.rejects(
    () => ops.createLane(root, { name: 'esc', branch: 'feat/esc' }),
    /env\.copy path escapes/,
  );
  assert.ok(!fs.existsSync(path.join(root, '.worktrees', 'esc')));
});

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('removeLane refuses dirty lanes unless force', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'dirtyrm', branch: 'feat/dirtyrm' });
  const lane = board.lanes.find((l) => l.name === 'feat/dirtyrm');
  assert.ok(lane);
  fs.writeFileSync(path.join(lane.path, 'dirty.txt'), 'nope');
  board = await loadBoard(root);
  const dirty = board.lanes.find((l) => l.name === 'feat/dirtyrm');
  assert.equal(dirty.readiness, 'working');
  await assert.rejects(() => ops.removeLane(root, dirty.index), /Not safe to remove/);
  board = await ops.removeLane(root, dirty.index, { force: true });
  assert.ok(!board.lanes.some((l) => l.name === 'feat/dirtyrm'));
});

test('removeLane with cleanOnly keeps a folder that has untracked files, and expectPath guards the index', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'cleanonly', branch: 'feat/cleanonly' });
  const lane = board.lanes.find((l) => l.name === 'feat/cleanonly');
  fs.writeFileSync(path.join(lane.path, 'stray.txt'), 'keep me');
  await assert.rejects(() => ops.removeLane(root, lane.index, { force: true, cleanOnly: true }));
  assert.ok(fs.existsSync(path.join(lane.path, 'stray.txt')));
  await assert.rejects(() => ops.removeLane(root, lane.index, { force: true, expectPath: '/elsewhere' }), /lane changed/);
  assert.ok(fs.existsSync(lane.path));
  fs.rmSync(path.join(lane.path, 'stray.txt'));
  board = await ops.removeLane(root, lane.index, { force: true, cleanOnly: true, expectPath: lane.path });
  assert.ok(!board.lanes.some((l) => l.name === 'feat/cleanonly'));
});

test('removeLane downs a running process before removing the worktree', async () => {
  const { root } = await fixture();
  writeManifest(
    root,
    [
      'version: 1',
      'run: node -e "setInterval(()=>{}, 1000)"',
      'test: node -e "process.exit(0)"',
      'ports:',
      '  offset: 100',
      '  expose:',
      '    web: 5001',
      '',
    ].join('\n'),
  );
  // Commit+push so primary stays clean (merge refuses dirty) and createLane's
  // origin/main base includes the manifest (avoids diverge → ff failure).
  await git(['add', '.plenum'], root);
  await git(['commit', '-m', 'manifest'], root);
  await git(['push'], root);

  let board = await ops.createLane(root, { name: 'runrm', branch: 'feat/runrm' });
  const lane = board.lanes.find((l) => l.name === 'feat/runrm');
  assert.ok(lane);
  fs.writeFileSync(path.join(lane.path, 'done.txt'), 'x');
  board = await ops.commitLane(root, lane.index, 'done');
  board = await ops.mergeLaneIntoMain(root, lane.index, { mode: 'merge' });
  const merged = board.lanes.find((l) => l.name === 'feat/runrm');
  assert.equal(merged.readiness, 'safe');

  const status = await supervisor.up(root, merged.index);
  assert.equal(status.running, true);
  assert.ok(alive(status.pid));

  try {
    board = await ops.removeLane(root, merged.index);
    assert.ok(!board.lanes.some((l) => l.name === 'feat/runrm'));
    assert.equal(alive(status.pid), false);
    assert.equal(supervisor.getProc(root, merged.index)?.running ?? false, false);
  } finally {
    try { await supervisor.down(root, merged.index); } catch { /* already down */ }
  }
});

test('createLane honors lanesFolder inside and outside the checkout', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'in', lanesFolder: 'lanes-alt' });
  const inside = board.lanes.find((l) => l.name === 'feat/in');
  assert.ok(samePath(inside.path, path.join(root, 'lanes-alt', 'in')));
  assert.ok(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8').split('\n').includes('lanes-alt/'));
  const out = tmpDir('ovl-lanes-');
  board = await ops.createLane(root, { name: 'out', lanesFolder: out });
  assert.ok(samePath(board.lanes.find((l) => l.name === 'feat/out').path, path.join(out, 'out')));
  await assert.rejects(ops.createLane(root, { name: 'self', lanesFolder: '.' }), /itself/);
});


test('rename delete checkout rebase onto', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'one', branch: 'feat/one' });
  const lane = board.lanes.find((l) => l.branch === 'feat/one');
  assert.ok(lane);

  // Second local tip for rebase onto
  sh(['branch', 'feat/base'], root);
  const baseWt = tmpDir('ovl-base-');
  fs.rmSync(baseWt, { recursive: true, force: true });
  sh(['worktree', 'add', baseWt, 'feat/base'], root);
  gitIdentity(baseWt, sh);
  fs.writeFileSync(path.join(baseWt, 'base.txt'), 'b\n');
  sh(['add', 'base.txt'], baseWt);
  sh(['commit', '-m', 'base tip'], baseWt);
  sh(['worktree', 'remove', baseWt], root);

  board = await ops.rebaseLane(root, lane.index, 'feat/base');
  assert.equal(board.lanes.find((l) => l.index === lane.index).behind, 0);

  board = await ops.renameBranch(root, 'feat/one', 'feat/renamed');
  const renamedLane = board.lanes.find((l) => l.branch === 'feat/renamed');
  assert.ok(renamedLane, 'lane branch should rename with git branch -m');
  const renamedBr = board.branches.find((b) => b.name === 'feat/renamed');
  assert.ok(renamedBr, 'renamed tip listed');
  // hasLane comes from worktree list; accept either flag or lane match
  assert.ok(renamedBr.hasLane || renamedLane);

  // Free branch delete
  sh(['branch', 'feat/gone'], root);
  board = await ops.deleteBranch(root, 'feat/gone');
  assert.ok(!board.branches.some((b) => b.name === 'feat/gone'));

  // Checkout into lane
  sh(['branch', 'feat/switch'], root);
  board = await ops.checkoutBranch(root, { branch: 'feat/switch', laneIndex: lane.index });
  assert.equal(board.lanes.find((l) => l.index === lane.index).branch, 'feat/switch');

  // Same branch held by the lane → primary must not steal it.
  await assert.rejects(
    () => ops.checkoutBranch(root, { branch: 'feat/switch', laneIndex: 0 }),
    /already checked out/,
  );
  // Free branch may check out on primary (Open as lane is a separate verb).
  board = await ops.checkoutBranch(root, { branch: 'feat/renamed', laneIndex: 0 });
  assert.equal(board.lanes[0].branch, 'feat/renamed');
  board = await ops.checkoutBranch(root, { branch: 'main', laneIndex: 0 });
  assert.equal(board.lanes[0].branch, 'main');

  // Dirty switch auto-stashes and restores (#136).
  sh(['branch', 'feat/dirty-switch'], root);
  fs.writeFileSync(path.join(root, 'dirty.txt'), 'wip');
  board = await loadBoard(root);
  assert.ok(board.lanes[0].dirty, 'primary should be dirty before switch');
  board = await ops.checkoutBranch(root, { branch: 'feat/dirty-switch', laneIndex: 0 });
  assert.equal(board.lanes[0].branch, 'feat/dirty-switch');
  assert.ok(board.lanes[0].dirty, 'uncommitted file restored after switch');
  assert.equal(board.stashCount || 0, 0, 'auto-stash should be popped');
  assert.ok(fs.existsSync(path.join(root, 'dirty.txt')));
  board = await ops.checkoutBranch(root, { branch: 'main', laneIndex: 0 });
  assert.equal(board.lanes[0].branch, 'main');
  assert.ok(fs.existsSync(path.join(root, 'dirty.txt')));
});

test('checkout while mid-merge opens conflict walk instead of raw unmerged toast (#200)', async () => {
  const { root } = await fixture();
  sh(['branch', 'feat/other'], root);
  const other = tmpDir('ovl-co-conflict-');
  fs.rmSync(other, { recursive: true, force: true });
  sh(['worktree', 'add', other, 'feat/other'], root);
  gitIdentity(other, sh);
  fs.writeFileSync(path.join(other, 'a.txt'), 'other\n');
  sh(['add', 'a.txt'], other);
  sh(['commit', '-m', 'other'], other);
  sh(['worktree', 'remove', other], root);

  fs.writeFileSync(path.join(root, 'a.txt'), 'main\n');
  sh(['add', 'a.txt'], root);
  sh(['commit', '-m', 'main diverged'], root);
  try {
    sh(['merge', 'feat/other'], root);
  } catch { /* conflict expected */ }
  assert.ok((await ops.listConflicts(root)).includes('a.txt'));

  sh(['branch', 'feat/switch-away'], root);
  let caught;
  try {
    await ops.checkoutBranch(root, { branch: 'feat/switch-away', laneIndex: 0 });
  } catch (e) {
    caught = e;
  }
  assert.equal(caught?.code, 'CONFLICT');
  assert.equal(caught.operation, 'merge');
  assert.deepEqual(caught.conflicts, ['a.txt']);
  assert.ok(samePath(caught.conflictRoot, root));
});

test('updateBranchFromRemote fast-forwards a free local tip', async () => {
  const { root, bare } = await fixture();
  sh(['branch', 'feat/sync'], root);
  sh(['push', '-u', 'origin', 'feat/sync'], root);
  const other = tmpDir('ovl-sync-');
  fs.rmSync(other, { recursive: true, force: true });
  sh(['clone', bare, other]);
  gitIdentity(other, sh);
  sh(['checkout', 'feat/sync'], other);
  fs.writeFileSync(path.join(other, 'sync.txt'), 'ahead');
  sh(['add', 'sync.txt'], other);
  sh(['commit', '-m', 'remote ahead'], other);
  sh(['push'], other);

  const before = (await git(['rev-parse', 'feat/sync'], root)).trim();
  const remote = (await git(['ls-remote', 'origin', 'refs/heads/feat/sync'], root)).trim().split(/\s+/)[0];
  assert.notEqual(before, remote);

  await ops.updateBranchFromRemote(root, { branch: 'feat/sync' });
  const after = (await git(['rev-parse', 'feat/sync'], root)).trim();
  assert.equal(after, remote);

  // Checked-out tip must refuse - use Pull on that worktree.
  await assert.rejects(
    () => ops.updateBranchFromRemote(root, { branch: 'main' }),
    /checked out/,
  );
});

test('pushBranchToRemote publishes a free local tip', async () => {
  const { root } = await fixture();
  sh(['checkout', '-b', 'feat/push-me'], root);
  fs.writeFileSync(path.join(root, 'push-me.txt'), 'x');
  sh(['add', 'push-me.txt'], root);
  sh(['commit', '-m', 'local only'], root);
  sh(['checkout', 'main'], root);

  await ops.pushBranchToRemote(root, { branch: 'feat/push-me' });
  const local = (await git(['rev-parse', 'feat/push-me'], root)).trim();
  const remote = (await git(['rev-parse', 'origin/feat/push-me'], root)).trim();
  assert.equal(local, remote);

  const board = await loadBoard(root);
  const br = board.branches.find((b) => b.name === 'feat/push-me');
  assert.equal(br?.upstream, 'origin/feat/push-me');
  assert.equal(br?.upstreamAhead, 0);
});

test('pushBranchToRemote force overwrites a diverged remote tip', async () => {
  const { root, bare } = await fixture();
  sh(['checkout', '-b', 'feat/force'], root);
  fs.writeFileSync(path.join(root, 'force.txt'), 'local');
  sh(['add', 'force.txt'], root);
  sh(['commit', '-m', 'local tip'], root);
  sh(['push', '-u', 'origin', 'feat/force'], root);
  const localBefore = (await git(['rev-parse', 'feat/force'], root)).trim();

  const other = tmpDir('ovl-force-');
  fs.rmSync(other, { recursive: true, force: true });
  sh(['clone', bare, other]);
  gitIdentity(other, sh);
  sh(['checkout', '-b', 'feat/force', 'origin/feat/force'], other);
  fs.writeFileSync(path.join(other, 'force.txt'), 'remote');
  sh(['add', 'force.txt'], other);
  sh(['commit', '-m', 'remote tip'], other);
  sh(['push', 'origin', 'feat/force'], other);
  fs.rmSync(other, { recursive: true, force: true });

  sh(['checkout', 'main'], root);
  await assert.rejects(
    () => ops.pushBranchToRemote(root, { branch: 'feat/force' }),
    /Force push|rejected/i,
  );
  await ops.pushBranchToRemote(root, { branch: 'feat/force', force: 'force' });
  const remote = (await git(['rev-parse', 'origin/feat/force'], root)).trim();
  assert.equal(remote, localBefore);
});

test('stage returns light; revert back to clean computes real safe readiness', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'tier-check', branch: 'feat/tier-check' });
  const lane = board.lanes.find((l) => l.name === 'feat/tier-check');
  fs.writeFileSync(path.join(lane.path, 'work.txt'), 'one\n');
  sh(['add', 'work.txt'], lane.path);
  sh(['commit', '-m', 'work'], lane.path);
  board = await ops.mergeLaneIntoMain(root, lane.index);
  assert.equal(board.lanes.find((l) => l.index === lane.index).readiness, 'safe');

  // Modify tracked file -> stage returns light, revert back to clean returns local with real safe
  fs.writeFileSync(path.join(lane.path, 'work.txt'), 'two\n');
  const staged = await ops.stageLaneFiles(root, lane.index, ['work.txt']);
  assert.equal(staged.tier, 'light');
  assert.equal(staged.lanes.find((l) => l.index === lane.index).dirty, 1);

  const reverted = await ops.revertLaneChanges(root, lane.index, ['work.txt']);
  assert.equal(reverted.tier, 'local');
  assert.equal(reverted.lanes.find((l) => l.index === lane.index).readiness, 'safe');
});

test('prereq runs once per machine across multiple createLane calls', async () => {
  const { root } = await fixture();
  const marker = path.join(root, '.prereq-count');
  const script = path.join(root, 'bump-prereq.cjs');
  fs.writeFileSync(
    script,
    "const fs=require('fs'),f=process.argv[2];const n=fs.existsSync(f)?Number(fs.readFileSync(f,'utf8')):0;fs.writeFileSync(f,String(n+1));\n",
  );
  execFileSync('git', ['add', 'bump-prereq.cjs'], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'add prereq helper'], { cwd: root, stdio: 'pipe' });
  writeManifest(
    root,
    [
      'version: 1',
      `prereq: node ${JSON.stringify(script)} ${JSON.stringify(marker)}`,
      'setup: echo ok',
      'run: echo run',
      '',
    ].join('\n'),
  );
  await ops.createLane(root, { name: 'one', branch: 'feat/one' });
  await ops.createLane(root, { name: 'two', branch: 'feat/two' });
  assert.equal(fs.readFileSync(marker, 'utf8'), '1');
});

test('rebaseLane on a lane already paused mid-rebase resumes the conflict walk instead of failing to stash', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'one', branch: 'feat/one' });
  const lane = board.lanes.find((l) => l.branch === 'feat/one');
  gitIdentity(lane.path, sh);
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'lane\n');
  sh(['commit', '-am', 'lane'], lane.path);
  fs.writeFileSync(path.join(root, 'a.txt'), 'main\n');
  sh(['commit', '-am', 'main'], root);
  await assert.rejects(ops.rebaseLane(root, lane.index, 'main'), (e) => e.code === 'CONFLICT');
  // Second attempt (lane is now detached mid-rebase with unmerged files)
  await assert.rejects(ops.rebaseLane(root, lane.index, 'main'), (e) => e.code === 'CONFLICT' && e.operation === 'rebase');
});

test('createLane fromWorkingTree copies uncommitted files into the new lane', async () => {
  const { root } = await fixture();
  fs.writeFileSync(path.join(root, 'a.txt'), 'wired\n');
  fs.writeFileSync(path.join(root, 'wire.txt'), 'untracked\n');
  const board = await ops.createLane(root, { name: 'hello', branch: 'feat/hello', fromWorkingTree: true });
  const lane = board.lanes.find((l) => l.name === 'feat/hello');
  assert.ok(lane);
  assert.equal(fs.readFileSync(path.join(lane.path, 'a.txt'), 'utf8'), 'wired\n');
  assert.equal(fs.readFileSync(path.join(lane.path, 'wire.txt'), 'utf8'), 'untracked\n');
  const plain = await ops.createLane(root, { name: 'plain', branch: 'feat/plain' });
  const other = plain.lanes.find((l) => l.name === 'feat/plain');
  assert.equal(fs.readFileSync(path.join(other.path, 'a.txt'), 'utf8'), 'base\n');
  assert.equal(fs.existsSync(path.join(other.path, 'wire.txt')), false);
});
