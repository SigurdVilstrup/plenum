import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadBoard } from './board.mjs';
import { createLane, deleteBranch, finishLane, finishLaneCleanup, mergeLaneIntoMain, repairLane } from './ops.mjs';
import { conflictAbortAt, conflictContinueAt, conflictStatusAt } from './conflict.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function fixture() {
  const root = tmpDir('plenum-finish-');
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(
    path.join(root, '.plenum', 'lane.yaml'),
    ['version: 1', 'run: echo hi', 'setup: "mkdir -p .plenum && : > .plenum/prepared"', 'ports:', '  offset: 10', '  expose:', '    web: 5000', ''].join('\n'),
  );
  fs.writeFileSync(path.join(root, '.gitignore'), '.plenum/prepared\n.worktrees/\n');
  sh(['add', '.plenum/lane.yaml', '.gitignore'], root);
  sh(['commit', '-m', 'lane setup'], root);
  return root;
}

test('finishLane merges into Protected and removes the worktree', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'one', branch: 'feat/one', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/one');
    assert.ok(lane);
    assert.equal(lane.prepared, true);
    fs.writeFileSync(path.join(lane.path, 'note'), 'y\n');
    sh(['add', 'note'], lane.path);
    sh(['commit', '-m', 'work'], lane.path);
    board = await finishLane(root, lane.index, { mode: 'merge', into: 'main', remove: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/one'));
    assert.ok(fs.existsSync(path.join(root, 'note')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mergeLaneIntoMain can target another open lane', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'a', branch: 'feat/a', lanesFolder: path.join(root, '.worktrees') });
    await createLane(root, { name: 'b', branch: 'feat/b', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const a = board.lanes.find((l) => l.branch === 'feat/a');
    const b = board.lanes.find((l) => l.branch === 'feat/b');
    // Ignore runner stamp noise so merge sees a clean target.
    for (const p of [a.path, b.path]) {
      fs.appendFileSync(path.join(p, '.gitignore'), '\n.plenum/\n');
      sh(['add', '.gitignore'], p);
      sh(['commit', '-m', 'ignore plenum'], p);
    }
    fs.writeFileSync(path.join(a.path, 'a.txt'), 'a\n');
    sh(['add', 'a.txt'], a.path);
    sh(['commit', '-m', 'a'], a.path);
    board = await mergeLaneIntoMain(root, a.index, { mode: 'merge', into: 'feat/b' });
    assert.ok(fs.existsSync(path.join(b.path, 'a.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('repairLane stamps an unprepared worktree', async () => {
  const root = fixture();
  const wt = path.join(tmpDir('plenum-repair-'), 'wt');
  try {
    sh(['worktree', 'add', '-b', 'feat/ext', wt], root);
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/ext');
    assert.ok(lane);
    assert.equal(lane.prepared, false);
    board = await repairLane(root, lane.index);
    const fixed = board.lanes.find((l) => l.branch === 'feat/ext');
    assert.equal(fixed.prepared, true);
  } finally {
    try { sh(['worktree', 'remove', '--force', wt], root); } catch { /* */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('createLane runs runSetup hook and cleans up worktree on hook failure', async () => {
  const root = fixture();
  try {
    const seen = [];
    await createLane(root, {
      name: 'hooked',
      branch: 'feat/hooked',
      lanesFolder: path.join(root, '.worktrees'),
      runSetup: async (cmd, cwd, env, meta) => {
        seen.push({ cmd, cwd, meta });
        fs.mkdirSync(path.join(cwd, '.plenum'), { recursive: true });
        fs.writeFileSync(path.join(cwd, '.plenum', 'prepared'), 'ok\n');
      },
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].meta.label, 'feat/hooked');
    assert.ok(seen[0].meta.laneIndex >= 1);

    await assert.rejects(
      () => createLane(root, {
        name: 'broken',
        branch: 'feat/broken',
        lanesFolder: path.join(root, '.worktrees'),
        runSetup: async () => { throw new Error('boom'); },
      }),
      /boom/,
    );
    const board = await loadBoard(root, { tier: 'local' });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/broken'));
    assert.ok(!fs.existsSync(path.join(root, '.worktrees', 'broken')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureWithOrigin() {
  const origin = tmpDir('plenum-origin-');
  sh(['init', '--bare', '-b', 'main', origin], origin);
  const root = fixture();
  sh(['remote', 'add', 'origin', origin], root);
  sh(['push', '-u', 'origin', 'main'], root);
  return { root, origin };
}

test('finishLane deletes local branch when deleteBranch is true (merge and ff)', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'merge-del', branch: 'feat/merge-del', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    let lane = board.lanes.find((l) => l.branch === 'feat/merge-del');
    fs.writeFileSync(path.join(lane.path, 'a.txt'), 'a\n');
    sh(['add', 'a.txt'], lane.path);
    sh(['commit', '-m', 'a'], lane.path);

    board = await finishLane(root, lane.index, { mode: 'merge', into: 'main', remove: true, deleteBranch: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/merge-del'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/merge-del'));
    assert.ok(fs.existsSync(path.join(root, 'a.txt')));

    await createLane(root, { name: 'ff-del', branch: 'feat/ff-del', lanesFolder: path.join(root, '.worktrees') });
    board = await loadBoard(root);
    lane = board.lanes.find((l) => l.branch === 'feat/ff-del');
    fs.writeFileSync(path.join(lane.path, 'b.txt'), 'b\n');
    sh(['add', 'b.txt'], lane.path);
    sh(['commit', '-m', 'b'], lane.path);

    board = await finishLane(root, lane.index, { mode: 'ff', into: 'main', remove: true, deleteBranch: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/ff-del'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/ff-del'));
    assert.ok(fs.existsSync(path.join(root, 'b.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finishLane deletes local branch for squash and no-commit modes', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'sq', branch: 'feat/sq', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const sq = board.lanes.find((l) => l.branch === 'feat/sq');
    fs.writeFileSync(path.join(sq.path, 'sq.txt'), 'sq\n');
    sh(['add', 'sq.txt'], sq.path);
    sh(['commit', '-m', 'sq'], sq.path);

    board = await finishLane(root, sq.index, { mode: 'squash', into: 'main', remove: true, deleteBranch: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/sq'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/sq'));
    assert.ok(fs.existsSync(path.join(root, 'sq.txt')));
    sh(['commit', '-m', 'feat: squash sq'], root);

    await createLane(root, { name: 'nc', branch: 'feat/nc', lanesFolder: path.join(root, '.worktrees') });
    board = await loadBoard(root);
    const nc = board.lanes.find((l) => l.branch === 'feat/nc');
    fs.writeFileSync(path.join(nc.path, 'nc.txt'), 'nc\n');
    sh(['add', 'nc.txt'], nc.path);
    sh(['commit', '-m', 'nc'], nc.path);

    board = await finishLane(root, nc.index, { mode: 'no-commit', into: 'main', remove: true, deleteBranch: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/nc'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/nc'));
    assert.ok(fs.existsSync(path.join(root, 'nc.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finishLane and deleteBranch delete local branch when merged into another open lane', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'a', branch: 'feat/a', lanesFolder: path.join(root, '.worktrees') });
    await createLane(root, { name: 'b', branch: 'feat/b', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const a = board.lanes.find((l) => l.branch === 'feat/a');
    const b = board.lanes.find((l) => l.branch === 'feat/b');
    for (const p of [a.path, b.path]) {
      fs.appendFileSync(path.join(p, '.gitignore'), '\n.plenum/\n');
      sh(['add', '.gitignore'], p);
      sh(['commit', '-m', 'ignore plenum'], p);
    }
    fs.writeFileSync(path.join(a.path, 'a.txt'), 'a\n');
    sh(['add', 'a.txt'], a.path);
    sh(['commit', '-m', 'a'], a.path);

    board = await finishLane(root, a.index, { mode: 'merge', into: 'feat/b', remove: true, deleteBranch: true });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/a'));
    assert.ok(!board.branches.some((b2) => !b2.remote && b2.name === 'feat/a'));
    assert.ok(fs.existsSync(path.join(b.path, 'a.txt')));

    // Also verify deleteBranch(..., { into }) directly against non-primary target.
    await createLane(root, { name: 'c', branch: 'feat/c', lanesFolder: path.join(root, '.worktrees') });
    board = await loadBoard(root);
    const c = board.lanes.find((l) => l.branch === 'feat/c');
    fs.writeFileSync(path.join(c.path, 'c.txt'), 'c\n');
    sh(['add', 'c.txt'], c.path);
    sh(['commit', '-m', 'c'], c.path);
    board = await finishLane(root, c.index, { mode: 'merge', into: 'feat/b', remove: true, deleteBranch: false });
    assert.ok(board.branches.some((br) => !br.remote && br.name === 'feat/c'));
    board = await deleteBranch(root, 'feat/c', { into: 'feat/b' });
    assert.ok(!board.branches.some((br) => !br.remote && br.name === 'feat/c'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finishLane deletes remote branch on origin and handles already-deleted remote refs', async () => {
  const { root, origin } = fixtureWithOrigin();
  try {
    await createLane(root, { name: 'rem', branch: 'feat/rem', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    let lane = board.lanes.find((l) => l.branch === 'feat/rem');
    fs.writeFileSync(path.join(lane.path, 'rem.txt'), 'rem\n');
    sh(['add', 'rem.txt'], lane.path);
    sh(['commit', '-m', 'rem'], lane.path);
    sh(['push', '-u', 'origin', 'feat/rem'], lane.path);

    board = await finishLane(root, lane.index, {
      mode: 'merge',
      into: 'main',
      remove: true,
      deleteBranch: true,
      deleteRemote: true,
    });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/rem'));
    assert.ok(!board.branches.some((b) => b.short === 'feat/rem'));
    assert.equal(board.finishWarnings, undefined);

    // Remote already gone before finish -> succeeds cleanly and prunes stale tracking ref.
    await createLane(root, { name: 'stale', branch: 'feat/stale', lanesFolder: path.join(root, '.worktrees') });
    board = await loadBoard(root);
    lane = board.lanes.find((l) => l.branch === 'feat/stale');
    fs.writeFileSync(path.join(lane.path, 'stale.txt'), 'stale\n');
    sh(['add', 'stale.txt'], lane.path);
    sh(['commit', '-m', 'stale'], lane.path);
    sh(['push', '-u', 'origin', 'feat/stale'], lane.path);
    sh(['branch', '-D', 'feat/stale'], origin);

    board = await finishLane(root, lane.index, {
      mode: 'merge',
      into: 'main',
      remove: true,
      deleteBranch: true,
      deleteRemote: true,
    });
    assert.ok(!board.branches.some((b) => b.short === 'feat/stale'));
    assert.equal(board.finishWarnings, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});

test('finishLane returns refreshed board with finishWarnings if remote delete fails', async () => {
  const { root, origin } = fixtureWithOrigin();
  try {
    await createLane(root, { name: 'warn', branch: 'feat/warn', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/warn');
    fs.writeFileSync(path.join(lane.path, 'warn.txt'), 'warn\n');
    sh(['add', 'warn.txt'], lane.path);
    sh(['commit', '-m', 'warn'], lane.path);
    sh(['push', '-u', 'origin', 'feat/warn'], lane.path);
    // Break origin after push so remote delete fails cleanly.
    fs.rmSync(origin, { recursive: true, force: true });

    board = await finishLane(root, lane.index, {
      mode: 'merge',
      into: 'main',
      remove: true,
      deleteBranch: true,
      deleteRemote: true,
    });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/warn'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/warn'));
    assert.ok(fs.existsSync(path.join(root, 'warn.txt')));
    assert.ok(Array.isArray(board.finishWarnings) && board.finishWarnings.length === 1);
    assert.match(board.finishWarnings[0], /origin\/feat\/warn/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});

test('finishLane validates deleteBranch && !remove before mutating target', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'val', branch: 'feat/val', lanesFolder: path.join(root, '.worktrees') });
    const board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/val');
    fs.writeFileSync(path.join(lane.path, 'val.txt'), 'val\n');
    sh(['add', 'val.txt'], lane.path);
    sh(['commit', '-m', 'val'], lane.path);

    await assert.rejects(
      () => finishLane(root, lane.index, { mode: 'merge', into: 'main', remove: false, deleteBranch: true }),
      /Cannot delete local branch while keeping the worktree/,
    );
    assert.ok(!fs.existsSync(path.join(root, 'val.txt')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('finishLaneCleanup completes post-conflict cleanup (worktree + local + remote)', async () => {
  const { root, origin } = fixtureWithOrigin();
  try {
    await createLane(root, { name: 'post', branch: 'feat/post', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/post');
    fs.writeFileSync(path.join(lane.path, 'post.txt'), 'post\n');
    sh(['add', 'post.txt'], lane.path);
    sh(['commit', '-m', 'post'], lane.path);
    sh(['push', '-u', 'origin', 'feat/post'], lane.path);

    sh(['merge', '--no-ff', '-m', 'Merge feat/post', 'feat/post'], root);

    board = await finishLaneCleanup(root, {
      lanePath: lane.path,
      branch: 'feat/post',
      into: 'main',
      mode: 'merge',
      remove: true,
      deleteBranch: true,
      deleteRemote: true,
    });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/post'));
    assert.ok(!board.branches.some((b) => b.short === 'feat/post'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});

test('finishLane keeps worktree and local branch when remove is false, even with deleteRemote true', async () => {
  const { root, origin } = fixtureWithOrigin();
  try {
    await createLane(root, { name: 'keep', branch: 'feat/keep', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/keep');
    fs.writeFileSync(path.join(lane.path, 'keep.txt'), 'keep\n');
    sh(['add', 'keep.txt'], lane.path);
    sh(['commit', '-m', 'keep'], lane.path);
    sh(['push', '-u', 'origin', 'feat/keep'], lane.path);

    board = await finishLane(root, lane.index, {
      mode: 'merge',
      into: 'main',
      remove: false,
      deleteBranch: false,
      deleteRemote: true,
    });
    assert.ok(board.lanes.some((l) => l.branch === 'feat/keep'));
    assert.ok(board.branches.some((b) => !b.remote && b.name === 'feat/keep'));
    assert.ok(!board.branches.some((b) => b.remote && b.short === 'feat/keep'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(origin, { recursive: true, force: true });
  }
});

test('finishLane rejects teamBranch and detached-HEAD branch deletion before merge', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'det', branch: 'feat/det', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const det = board.lanes.find((l) => l.branch === 'feat/det');
    fs.writeFileSync(path.join(det.path, 'det.txt'), 'det\n');
    sh(['add', 'det.txt'], det.path);
    sh(['commit', '-m', 'det'], det.path);
    sh(['checkout', '--detach'], det.path);
    board = await loadBoard(root);
    const detachedLane = board.lanes.find((l) => l.detached);
    assert.ok(detachedLane);
    await assert.rejects(
      () => finishLane(root, detachedLane.index, { mode: 'merge', into: 'main', remove: true, deleteBranch: true }),
      /detached lane/,
    );
    assert.ok(!fs.existsSync(path.join(root, 'det.txt')));

    // teamBranch deletion guard on finishLaneCleanup
    await assert.rejects(
      () => finishLaneCleanup(root, { branch: 'main', remove: false, deleteRemote: true }),
      /Cannot delete team branch main/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('squash conflict walk detects squash, continues to commit, and aborts cleanly', async () => {
  const root = fixture();
  try {
    await createLane(root, { name: 'sqc', branch: 'feat/sqc', lanesFolder: path.join(root, '.worktrees') });
    let board = await loadBoard(root);
    const lane = board.lanes.find((l) => l.branch === 'feat/sqc');
    fs.writeFileSync(path.join(lane.path, 'README'), 'lane version\n');
    sh(['add', 'README'], lane.path);
    sh(['commit', '-m', 'lane edit'], lane.path);

    fs.writeFileSync(path.join(root, 'README'), 'main version\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'main edit'], root);

    let caught;
    try {
      await finishLane(root, lane.index, { mode: 'squash', into: 'main', remove: true, deleteBranch: true });
    } catch (e) {
      caught = e;
    }
    assert.equal(caught?.code, 'CONFLICT');
    assert.equal(caught?.operation, 'squash');

    // Stage resolved conflict, confirm status stays 'squash' even with 0 unmerged files, then Abort first.
    fs.writeFileSync(path.join(root, 'README'), 'resolved version\n');
    sh(['add', 'README'], root);
    let st = await conflictStatusAt(root);
    assert.equal(st.operation, 'squash');
    assert.equal(st.conflicts.length, 0);

    await conflictAbortAt(root);
    st = await conflictStatusAt(root);
    assert.equal(st.operation, null);
    assert.equal(fs.readFileSync(path.join(root, 'README'), 'utf8'), 'main version\n');
    assert.ok(!fs.existsSync(path.join(root, '.git', 'SQUASH_MSG')));

    // Re-trigger squash conflict, resolve, Continue (commits squash), then finishLaneCleanup.
    caught = null;
    try {
      await finishLane(root, lane.index, { mode: 'squash', into: 'main', remove: true, deleteBranch: true });
    } catch (e) {
      caught = e;
    }
    assert.equal(caught?.operation, 'squash');
    fs.writeFileSync(path.join(root, 'README'), 'resolved version\n');
    sh(['add', 'README'], root);
    await conflictContinueAt(root);
    st = await conflictStatusAt(root);
    assert.equal(st.operation, null);
    assert.equal(fs.readFileSync(path.join(root, 'README'), 'utf8'), 'resolved version\n');
    assert.ok(!fs.existsSync(path.join(root, '.git', 'SQUASH_MSG')));

    board = await finishLaneCleanup(root, {
      lanePath: lane.path,
      branch: 'feat/sqc',
      into: 'main',
      mode: 'squash',
      remove: true,
      deleteBranch: true,
    });
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/sqc'));
    assert.ok(!board.branches.some((b) => !b.remote && b.name === 'feat/sqc'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
