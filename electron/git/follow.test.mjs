import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { autoPull, autoPullInfo, configuredBranches, followedBranches, followInfo, resetFollowStatus, setAutoPull, setFollow, setLongLived, syncFollowers } from './follow.mjs';
import { detectOperation } from './conflict.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';

const sh = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

/** Repo + origin + lane `feat/x` at .worktrees/x, plus a second clone to push to main from. */
function fixture() {
  const root = tmpDir('fol-');
  const bare = `${tmpDir('fol-bare-')}.git`;
  fs.rmSync(bare, { recursive: true, force: true });
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\nthree\n');
  sh(['add', '.'], root);
  sh(['commit', '-m', 'base'], root);
  sh(['init', '--bare', '-b', 'main', bare]);
  sh(['remote', 'add', 'origin', bare], root);
  sh(['push', '-u', 'origin', 'main'], root);
  const lane = path.join(root, '.worktrees', 'x');
  sh(['worktree', 'add', '-b', 'feat/x', lane, 'origin/main'], root);
  gitIdentity(lane, sh);
  const other = tmpDir('fol-other-');
  fs.rmSync(other, { recursive: true, force: true });
  sh(['clone', bare, other], root);
  gitIdentity(other, sh);
  const pushMain = (file, body) => {
    fs.writeFileSync(path.join(other, file), body);
    sh(['commit', '-am', `main: ${file}`], other);
    sh(['push', 'origin', 'main'], other);
    sh(['fetch', 'origin'], root);
  };
  fs.writeFileSync(path.join(other, 'b.txt'), '');
  sh(['add', 'b.txt'], other);
  return { root, lane, pushMain };
}

beforeEach(() => resetFollowStatus());

test('not following: lane is left alone', async () => {
  const { root, lane, pushMain } = fixture();
  pushMain('b.txt', 'main\n');
  assert.deepEqual(await syncFollowers(root), []);
  assert.equal(fs.existsSync(path.join(lane, 'b.txt')), false);
});

test('follow: fast-forwards a lane with no own commits, stored in git config', async () => {
  const { root, lane, pushMain } = fixture();
  pushMain('b.txt', 'main\n');
  const events = await setFollow(root, 1, true);
  assert.deepEqual(events.map((e) => [e.branch, e.state, e.count]), [['feat/x', 'pulled', 1]]);
  assert.equal(fs.readFileSync(path.join(lane, 'b.txt'), 'utf8'), 'main\n');
  assert.deepEqual([...await followedBranches(lane)], ['feat/x']);
  assert.equal(followInfo(fs.realpathSync(root), 'feat/x', await followedBranches(root)).state, 'pulled');
  await setFollow(root, 1, false);
  assert.equal((await followedBranches(root)).size, 0);
});

test('follow: never merges into a lane with its own commits, flags it once per main tip', async () => {
  const { root, lane, pushMain } = fixture();
  fs.writeFileSync(path.join(lane, 'c.txt'), 'lane\n');
  sh(['add', 'c.txt'], lane);
  sh(['commit', '-m', 'lane work'], lane);
  const before = sh(['rev-parse', 'HEAD'], lane);
  await setFollow(root, 1, true);
  pushMain('b.txt', 'main\n');
  const [ev] = await syncFollowers(root);
  assert.deepEqual([ev.state, ev.count], ['diverged', 1]);
  assert.equal(sh(['rev-parse', 'HEAD'], lane), before, 'no merge, no rebase');
  assert.deepEqual(await syncFollowers(root), [], 'same main: no repeat');
  pushMain('b.txt', 'main 2\n');
  assert.equal((await syncFollowers(root))[0].count, 2, 'main moved again: flagged again');
});

test('follow: tracked changes wait, untracked files do not block', async () => {
  const { root, lane, pushMain } = fixture();
  await setFollow(root, 1, true);
  pushMain('b.txt', 'main\n');
  fs.writeFileSync(path.join(lane, 'a.txt'), 'edited\n');
  assert.deepEqual(await syncFollowers(root), []);
  assert.equal(fs.existsSync(path.join(lane, 'b.txt')), false);
  sh(['checkout', 'a.txt'], lane);
  fs.writeFileSync(path.join(lane, 'scratch.txt'), 'untracked\n');
  assert.equal((await syncFollowers(root))[0].state, 'pulled');
});

test('follow: conflict is caught without touching the lane, pauses until main moves again', async () => {
  const { root, lane, pushMain } = fixture();
  fs.writeFileSync(path.join(lane, 'a.txt'), 'lane\n');
  sh(['commit', '-am', 'lane edit'], lane);
  const before = sh(['rev-parse', 'HEAD'], lane);
  await setFollow(root, 1, true);
  pushMain('a.txt', 'main\n');
  const [ev] = await syncFollowers(root);
  assert.equal(ev.state, 'paused');
  assert.equal(ev.files, 1);
  assert.equal(await detectOperation(lane), null);
  assert.equal(sh(['rev-parse', 'HEAD'], lane), before);
  assert.equal(sh(['status', '--porcelain'], lane), '');
  assert.deepEqual(await syncFollowers(root), [], 'same main: no retry, no repeat toast');
  fs.writeFileSync(path.join(lane, 'c.txt'), 'wip\n');
  sh(['add', 'c.txt'], lane);
  assert.deepEqual(await syncFollowers(root), [], 'dirty: waiting');
  sh(['commit', '-m', 'wip'], lane);
  assert.deepEqual(await syncFollowers(root), [], 'clean again on the same main: still no repeat toast');
  pushMain('b.txt', 'more\n');
  assert.equal((await syncFollowers(root))[0].state, 'paused', 'main moved: retried, still conflicts');
});

test('setFollow refuses Protected', async () => {
  const { root } = fixture();
  await assert.rejects(setFollow(root, 0, true), /Protected/);
});

test('auto-pull: off by default, nothing moves', async () => {
  const { root, pushMain } = fixture();
  pushMain('b.txt', 'main\n');
  assert.deepEqual(await autoPull(root), []);
  assert.equal(fs.existsSync(path.join(root, 'b.txt')), false);
});

test('auto-pull: turning it on pulls right away; off stops it', async () => {
  const { root, pushMain } = fixture();
  pushMain('b.txt', 'main\n');
  const events = await setAutoPull(root, 0, true);
  assert.deepEqual(events.map((e) => [e.branch, e.team, e.state, e.count]), [['main', 'origin/main', 'pulled', 1]]);
  assert.deepEqual(autoPullInfo(fs.realpathSync(root), 'main', (await configuredBranches(root)).autoPull), { waiting: false });
  await setAutoPull(root, 0, false);
  assert.equal((await configuredBranches(root)).autoPull.size, 0);
  pushMain('b.txt', 'again\n');
  assert.deepEqual(await autoPull(root), []);
  assert.equal(fs.readFileSync(path.join(root, 'b.txt'), 'utf8'), 'main\n');
});

test('auto-pull: a branch tracking origin/main is not its own remote; follow and auto-pull are kept apart', async () => {
  const { root, lane, pushMain } = fixture();
  await setAutoPull(root, 1, true);
  await setFollow(root, 1, true);
  pushMain('b.txt', 'main\n');
  assert.deepEqual(await autoPull(root), [], 'feat/x tracks origin/main: Follow main handles that');
  const opt = await configuredBranches(lane);
  assert.deepEqual([[...opt.follow], [...opt.autoPull]], [['feat/x'], ['feat/x']]);
  assert.deepEqual((await syncFollowers(root)).map((e) => e.state), ['pulled']);
  await setAutoPull(root, 1, false);
  assert.deepEqual([...await followedBranches(root)], ['feat/x'], 'turning auto-pull off leaves follow on');
});

test('auto-pull: fast-forwards a checkout behind its own upstream, keeping unrelated local edits', async () => {
  const { root, pushMain } = fixture();
  await setAutoPull(root, 0, true);
  fs.writeFileSync(path.join(root, 'a.txt'), 'edited\n');
  sh(['add', 'a.txt'], root);
  pushMain('b.txt', 'main\n');
  const events = await autoPull(root);
  assert.deepEqual(events.map((e) => [e.branch, e.team, e.state, e.count]), [['main', 'origin/main', 'pulled', 1]]);
  assert.equal(fs.readFileSync(path.join(root, 'b.txt'), 'utf8'), 'main\n');
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'edited\n');
  assert.deepEqual(await autoPull(root), [], 'up to date: nothing');
});

test('auto-pull: never merges into a checkout with unpushed commits or overlapping edits', async () => {
  const { root, pushMain } = fixture();
  await setAutoPull(root, 0, true);
  pushMain('a.txt', 'main\n');
  fs.writeFileSync(path.join(root, 'a.txt'), 'mine\n');
  assert.deepEqual(await autoPull(root), [], 'overlapping edit: skipped');
  assert.deepEqual(autoPullInfo(fs.realpathSync(root), 'main', new Set(['main'])), { waiting: true });
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'mine\n');
  sh(['commit', '-am', 'local'], root);
  const before = sh(['rev-parse', 'HEAD'], root);
  assert.deepEqual(await autoPull(root), [], 'diverged: skipped');
  assert.equal(sh(['rev-parse', 'HEAD'], root), before);
});

test('long-lived: marks the lane branch and unmarks it, separate from follow and auto-pull', async () => {
  const { root } = fixture();
  await setLongLived(root, 1, true);
  const opt = await configuredBranches(root);
  assert.deepEqual([[...opt.longLived], [...opt.follow], [...opt.autoPull]], [['feat/x'], [], []]);
  await setLongLived(root, 1, false);
  assert.equal((await configuredBranches(root)).longLived.size, 0);
});
