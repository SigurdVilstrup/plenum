import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from './ops.mjs';
import * as tags from './tags.mjs';
import * as undo from './undo.mjs';
import { git } from './run.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

async function fixture() {
  const root = tmpDir('hist-');
  const bare = `${tmpDir('hist-bare-')}.git`;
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

test('amend unpushed tip', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'am', branch: 'feat/am' });
  const lane = board.lanes.find((l) => l.name === 'feat/am');
  fs.writeFileSync(path.join(lane.path, 'x.txt'), 'x');
  board = await ops.commitLane(root, lane.index, 'first');
  board = await ops.amendLane(root, lane.index, { message: 'first fixed' });
  const msg = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: lane.path, encoding: 'utf8' }).trim();
  assert.equal(msg, 'first fixed');
});

test('amend refuses protected published tip', async () => {
  const { root } = await fixture();
  await assert.rejects(
    () => ops.amendLane(root, 0, { message: 'nope', noEdit: false }),
    /Protected tip is already on a remote/i,
  );
});

test('reset soft on diverged protected onto origin tip', async () => {
  const { root, bare } = await fixture();
  const other = `${tmpDir('hist-other-')}`;
  sh(['clone', bare, other]);
  gitIdentity(other, sh);
  fs.writeFileSync(path.join(other, 'remote.txt'), 'r\n');
  sh(['add', 'remote.txt'], other);
  sh(['commit', '-m', 'remote ahead'], other);
  sh(['push'], other);

  fs.writeFileSync(path.join(root, 'local.txt'), 'l\n');
  sh(['add', 'local.txt'], root);
  sh(['commit', '-m', 'local ahead'], root);
  sh(['fetch'], root);

  const origin = (await git(['rev-parse', 'origin/main'], root)).trim();
  const board = await ops.resetLane(root, 0, { sha: origin, mode: 'soft' });
  assert.equal((await git(['rev-parse', 'HEAD'], root)).trim(), origin);
  assert.ok(board.lanes[0].dirty > 0, 'local commits become staged WIP');
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  assert.match(status, /local\.txt/);
});

test('reset soft and hard + undo', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'rs', branch: 'feat/rs' });
  const lane = board.lanes.find((l) => l.name === 'feat/rs');
  fs.writeFileSync(path.join(lane.path, 'x.txt'), 'x');
  board = await ops.commitLane(root, lane.index, 'one');
  const mid = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  fs.writeFileSync(path.join(lane.path, 'y.txt'), 'y');
  board = await ops.commitLane(root, lane.index, 'two');
  board = await ops.resetLane(root, lane.index, { sha: mid, mode: 'soft' });
  let head = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  assert.equal(head, mid);
  const parent = (await git(['rev-parse', `${mid}^`], lane.path)).trim();
  board = await ops.resetLane(root, lane.index, { sha: parent, mode: 'hard', ackHard: true });
  await undo.restoreReset(root, lane.index);
  head = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  assert.equal(head, mid);
});

test('cherry-pick and revert happy path', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'cp', branch: 'feat/cp' });
  const lane = board.lanes.find((l) => l.name === 'feat/cp');
  fs.writeFileSync(path.join(lane.path, 'c.txt'), 'c');
  board = await ops.commitLane(root, lane.index, 'c');
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  sh(['checkout', 'main'], root);
  board = await loadBoardAfter(root);
  // cherry-pick onto primary
  board = await ops.cherryPickLane(root, 0, tip);
  assert.ok(fs.existsSync(path.join(root, 'c.txt')));
  const pick = (await git(['rev-parse', 'HEAD'], root)).trim();
  board = await ops.revertCommitLane(root, 0, pick);
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(status, '');
});

test('tag create lightweight', async () => {
  const { root } = await fixture();
  const tip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  await tags.createTag(root, 0, { sha: tip, name: 'v0.0.1' });
  assert.ok(await tags.tagExists(root, 'v0.0.1'));
  assert.equal(await tags.signingAvailable(root), false);
  await assert.rejects(
    () => tags.createTag(root, 0, { sha: tip, name: 'v0.0.1-signed', signed: true }),
    /Signing isn’t configured/i,
  );
});

async function loadBoardAfter(root) {
  const { loadBoard } = await import('./board.mjs');
  return loadBoard(root);
}
