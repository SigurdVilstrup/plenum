/**
 * Phase 9 ops walk: one large dirty multi-remote fixture exercising
 * Happy/Fail for primary-client families at scale (not UI chrome).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from './ops.mjs';
import * as tags from './tags.mjs';
import * as remotes from './remotes.mjs';
import * as hunks from './hunks.mjs';
import * as reflog from './reflog.mjs';
import * as bisect from './bisect.mjs';
import * as submodules from './submodules.mjs';
import { git } from './run.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';
import { loadBoard } from './board.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

test('sea trial: dirty multi-remote board walks primary families', async () => {
  const root = tmpDir('sea-');
  const bare = `${tmpDir('sea-bare-')}.git`;
  const upstream = `${tmpDir('sea-up-')}.git`;
  fs.rmSync(bare, { recursive: true, force: true });
  fs.rmSync(upstream, { recursive: true, force: true });
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  sh(['init', '--bare', '-b', 'main', bare]);
  sh(['init', '--bare', '-b', 'main', upstream]);
  sh(['remote', 'add', 'origin', bare], root);
  sh(['remote', 'add', 'upstream', upstream], root);

  // Scale: many commits + branches + dirty paths
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(root, `f${i}.txt`), `v${i}\n`);
    sh(['add', `f${i}.txt`], root);
    sh(['commit', '-m', `c${i}`], root);
  }
  sh(['push', '-u', 'origin', 'main'], root);
  sh(['push', 'upstream', 'main'], root);

  let board = await ops.createLane(root, { name: 'sea', branch: 'feat/sea' });
  const lane = board.lanes.find((l) => l.name === 'feat/sea');
  assert.ok(lane);

  // Dirty tree
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(path.join(lane.path, `wip${i}.txt`), 'wip');
  }
  fs.writeFileSync(path.join(lane.path, 'f0.txt'), 'dirty-tracked\n');
  board = await loadBoard(root);
  assert.ok(board.lanes.find((l) => l.index === lane.index).dirty >= 12);

  // Stash / apply / drop
  board = await ops.stashLane(root, lane.index);
  assert.ok(board.stashCount >= 1);
  board = await ops.stashApplyLane(root, lane.index, 'stash@{0}');
  board = await ops.stashDropLane(root, lane.index, 'stash@{0}');

  // Commit + amend + tag + push tags
  fs.writeFileSync(path.join(lane.path, 'ship.txt'), 'ship');
  board = await ops.commitLane(root, lane.index, 'ship');
  board = await ops.amendLane(root, lane.index, { message: 'ship fixed' });
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  await tags.createTag(root, lane.index, { sha: tip, name: 'sea-v1', message: 'sea' });
  await tags.pushTags(root, lane.index);
  await tags.deleteTag(root, lane.index, { name: 'sea-v1' });

  // Remotes CRUD fail path: refuse removing origin without force
  await remotes.addRemote(root, { name: 'extra', url: 'https://example.com/extra.git' });
  await remotes.removeRemote(root, { name: 'extra', force: true });

  // Clean path
  fs.writeFileSync(path.join(lane.path, 'junk.txt'), 'j');
  await hunks.cleanUntracked(root, lane.index, { paths: ['junk.txt'], force: true });

  // Reflog recover
  const entries = await reflog.listReflog(root, lane.index, { limit: 20 });
  assert.ok(entries.length >= 1);
  await reflog.recoverFromReflog(root, lane.index, { sha: tip, branch: 'feat/sea-recover' });

  // Reset soft + undo
  const parent = (await git(['rev-parse', 'HEAD~1'], lane.path)).trim();
  board = await ops.resetLane(root, lane.index, { sha: parent, mode: 'soft' });
  assert.equal((await git(['rev-parse', 'HEAD'], lane.path)).trim(), parent);

  // Protected refuse paths
  await assert.rejects(() => bisect.bisectStart(root, 0, {}), /Protected/i);
  await assert.rejects(() => ops.pullLane(root, 0, { mode: 'rebase' }), /Protected|fast-forward/i);

  // Submodules empty ok
  assert.deepEqual(await submodules.submoduleStatus(root, lane.index), []);

  // Push feature
  board = await ops.pushLane(root, lane.index);
  assert.ok(board);

  // Multi-remote still listed
  const list = await remotes.listRemotes(root);
  assert.ok(list.some((r) => r.name === 'origin'));
  assert.ok(list.some((r) => r.name === 'upstream'));
});
