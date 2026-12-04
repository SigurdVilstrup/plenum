import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ops from './ops.mjs';
import * as rebaseI from './rebase-i.mjs';
import * as hunks from './hunks.mjs';
import * as remotes from './remotes.mjs';
import * as clone from './clone.mjs';
import * as bisect from './bisect.mjs';
import { git } from './run.mjs';
import { gitIdentity, tmpDir } from './test-tmp.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

async function fixture() {
  const root = tmpDir('more-');
  const bare = `${tmpDir('more-bare-')}.git`;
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

test('buildTodo whitelists opcodes and bans empty drop-all', () => {
  const body = rebaseI.buildTodo([
    { op: 'pick', sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', subject: 'a' },
    { op: 'squash', sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', subject: 'b' },
  ]);
  assert.match(body, /^pick a{40}/m);
  assert.match(body, /^squash b{40}/m);
  assert.throws(() => rebaseI.buildTodo([{ op: 'exec', sha: 'a'.repeat(40) }]), /opcode|exec/i);
  assert.throws(() => rebaseI.buildTodo([
    { op: 'drop', sha: 'a'.repeat(40), subject: 'x' },
  ]), /dropped/i);
});

test('rebase interactive squash', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'ri', branch: 'feat/ri' });
  const lane = board.lanes.find((l) => l.name === 'feat/ri');
  fs.writeFileSync(path.join(lane.path, 'b.txt'), 'b');
  board = await ops.commitLane(root, lane.index, 'b');
  fs.writeFileSync(path.join(lane.path, 'c.txt'), 'c');
  board = await ops.commitLane(root, lane.index, 'c');
  const entries = await rebaseI.listRebaseRange(root, lane.index, { onto: 'main' });
  assert.ok(entries.length >= 2);
  entries[1].op = 'fixup';
  board = await rebaseI.rebaseInteractive(root, lane.index, { onto: 'main', entries });
  const count = execFileSync('git', ['rev-list', '--count', 'main..HEAD'], { cwd: lane.path, encoding: 'utf8' }).trim();
  assert.equal(count, '1');
});

test('hunk stage and clean', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'hk', branch: 'feat/hk' });
  const lane = board.lanes.find((l) => l.name === 'feat/hk');
  fs.writeFileSync(path.join(lane.path, 'a.txt'), 'base\nline2\n');
  const hunk = {
    header: '@@ -1,1 +1,2 @@',
    lines: [
      { type: 'ctx', text: 'base' },
      { type: 'add', text: 'line2' },
    ],
  };
  board = await hunks.applyHunk(root, lane.index, { path: 'a.txt', hunk });
  const cached = await git(['diff', '--cached', '--', 'a.txt'], lane.path);
  assert.match(cached, /line2/);
  fs.writeFileSync(path.join(lane.path, 'junk.txt'), 'x');
  board = await hunks.cleanUntracked(root, lane.index, { force: true });
  assert.equal(fs.existsSync(path.join(lane.path, 'junk.txt')), false);
});

test('pull rebase on feature; protected refuses rebase', async () => {
  const { root, bare } = await fixture();
  let board = await ops.createLane(root, { name: 'pl', branch: 'feat/pl' });
  const lane = board.lanes.find((l) => l.name === 'feat/pl');
  fs.writeFileSync(path.join(lane.path, 'f.txt'), 'f');
  board = await ops.commitLane(root, lane.index, 'f');
  // move main on bare via another worktree
  const other = tmpDir('more-other-');
  sh(['clone', bare, other]);
  gitIdentity(other, sh);
  fs.writeFileSync(path.join(other, 'm.txt'), 'm');
  sh(['add', 'm.txt'], other);
  sh(['commit', '-m', 'main moves'], other);
  sh(['push'], other);
  await git(['fetch'], root);
  board = await ops.pullLane(root, lane.index, { mode: 'rebase' });
  assert.equal(board.lanes.find((l) => l.name === 'feat/pl').behind, 0);
  await assert.rejects(() => ops.pullLane(root, 0, { mode: 'rebase' }), /Protected only fast-forwards/i);
});

test('remotes add and clone init', async () => {
  const { root } = await fixture();
  await remotes.addRemote(root, { name: 'upstream', url: 'https://example.com/r.git' });
  let list = await remotes.listRemotes(root);
  assert.ok(list.some((r) => r.name === 'upstream'));
  await remotes.renameRemote(root, { from: 'upstream', to: 'up' });
  await remotes.setRemoteUrl(root, { name: 'up', url: 'https://example.com/up.git' });
  list = await remotes.listRemotes(root);
  const up = list.find((r) => r.name === 'up');
  assert.equal(up?.fetchUrl, 'https://example.com/up.git');
  await remotes.removeRemote(root, { name: 'up', force: true });
  list = await remotes.listRemotes(root);
  assert.equal(list.some((r) => r.name === 'up'), false);
  const dest = tmpDir('clone-dest-');
  fs.rmSync(dest, { recursive: true, force: true });
  // clone from local bare via file url of origin
  const bareUrl = (await git(['remote', 'get-url', 'origin'], root)).trim();
  const cloned = await clone.cloneRepo({ url: bareUrl, dir: dest });
  assert.ok(fs.existsSync(path.join(cloned.path, '.git')));
  const initDir = tmpDir('init-dest-');
  fs.rmSync(initDir, { recursive: true, force: true });
  const inited = await clone.initRepo({ dir: initDir });
  assert.ok(fs.existsSync(path.join(inited.path, '.git')));
  await assert.rejects(() => clone.initRepo({ dir: initDir }), /Already a git/i);
});

test('detached flag and merge squash', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'sq', branch: 'feat/sq' });
  const lane = board.lanes.find((l) => l.name === 'feat/sq');
  fs.writeFileSync(path.join(lane.path, 's.txt'), 's');
  board = await ops.commitLane(root, lane.index, 's');
  board = await ops.mergeLaneIntoMain(root, lane.index, { mode: 'squash', into: 'main' });
  const primary = board.lanes[0];
  assert.ok(primary.dirty > 0);
  board = await ops.checkoutCommitLane(root, lane.index, lane.head);
  const detached = board.lanes.find((l) => l.index === lane.index);
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, null);
  assert.equal(board.bisecting, false);
});

test('push all branches', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'pa', branch: 'feat/pa' });
  const lane = board.lanes.find((l) => l.name === 'feat/pa');
  fs.writeFileSync(path.join(lane.path, 'p.txt'), 'p');
  board = await ops.commitLane(root, lane.index, 'p');
  board = await ops.pushAllBranches(root, lane.index);
  const remoteHeads = await git(['ls-remote', '--heads', 'origin'], root);
  assert.match(remoteHeads, /feat\/pa/);
});

test('bisect refuses Protected; feature start sets board.bisecting', async () => {
  const { root } = await fixture();
  await assert.rejects(() => bisect.bisectStart(root, 0, {}), /Protected/i);
  let board = await ops.createLane(root, { name: 'bi', branch: 'feat/bi' });
  const lane = board.lanes.find((l) => l.name === 'feat/bi');
  board = await bisect.bisectStart(root, lane.index, {});
  assert.equal(board.bisecting, true);
  board = await bisect.bisectEnd(root, lane.index);
  assert.equal(board.bisecting, false);
});

test('clone custom origin name', async () => {
  const { root, bare } = await fixture();
  const dest = tmpDir('clone-origin-');
  fs.rmSync(dest, { recursive: true, force: true });
  const cloned = await clone.cloneRepo({ url: bare, dir: dest, origin: 'upstream' });
  const name = (await git(['remote'], cloned.path)).trim();
  assert.equal(name, 'upstream');
  void root;
});

test('mergeBranchIntoLane merges local/remote refs, conflicts cleanly, and enforces guards', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'alpha', branch: 'feat/alpha' });
  board = await ops.createLane(root, { name: 'beta', branch: 'feat/beta' });
  const alpha = board.lanes.find((l) => l.name === 'feat/alpha');
  const beta = board.lanes.find((l) => l.name === 'feat/beta');

  fs.writeFileSync(path.join(beta.path, 'beta.txt'), 'from beta\n');
  await ops.commitLane(root, beta.index, 'feat: beta change');
  await ops.pushLane(root, beta.index);

  // Guardrails: Protected, self-merge, invalid ref, dirty tree, detached HEAD.
  await assert.rejects(() => ops.mergeBranchIntoLane(root, 0, 'feat/beta'), /Protected/i);
  await assert.rejects(() => ops.mergeBranchIntoLane(root, alpha.index, 'feat/alpha'), /itself/i);
  await assert.rejects(() => ops.mergeBranchIntoLane(root, alpha.index, '-bad'), /Invalid/i);

  fs.writeFileSync(path.join(alpha.path, 'dirty.txt'), 'wip\n');
  await assert.rejects(() => ops.mergeBranchIntoLane(root, alpha.index, 'feat/beta'), /uncommitted/i);
  fs.rmSync(path.join(alpha.path, 'dirty.txt'));

  // Clean merge of remote-tracking ref into alpha.
  board = await ops.mergeBranchIntoLane(root, alpha.index, 'origin/feat/beta');
  assert.equal(fs.readFileSync(path.join(alpha.path, 'beta.txt'), 'utf8'), 'from beta\n');

  // Detached HEAD cannot merge.
  const headSha = (await git(['rev-parse', 'HEAD'], alpha.path)).trim();
  await ops.checkoutCommitLane(root, alpha.index, headSha);
  await assert.rejects(() => ops.mergeBranchIntoLane(root, alpha.index, 'feat/beta'), /Check out a branch/i);

  // Conflict returns CONFLICT payload.
  board = await ops.createLane(root, { name: 'gamma', branch: 'feat/gamma' });
  const gamma = board.lanes.find((l) => l.name === 'feat/gamma');
  fs.writeFileSync(path.join(gamma.path, 'beta.txt'), 'gamma version\n');
  await ops.commitLane(root, gamma.index, 'feat: gamma conflict');
  await assert.rejects(
    () => ops.mergeBranchIntoLane(root, gamma.index, 'feat/beta'),
    (err) => err.code === 'CONFLICT' && err.operation === 'merge' && err.conflicts.includes('beta.txt'),
  );
  await assert.rejects(() => ops.mergeBranchIntoLane(root, gamma.index, 'feat/beta'), /Resolve or abort the current conflict/i);
  await ops.conflictAbort(root, gamma.index);
});

test('branchAtCommit guards Protected checkout and formatCommitPatch builds patch', async () => {
  const { root } = await fixture();
  const board = await ops.createLane(root, { name: 'p', branch: 'feat/patch' });
  const lane = board.lanes.find((l) => l.name === 'feat/patch');
  fs.writeFileSync(path.join(lane.path, 'note.txt'), 'hello patch\n');
  await ops.commitLane(root, lane.index, 'feat: add note file');
  const sha = (await git(['rev-parse', 'HEAD'], lane.path)).trim();

  await assert.rejects(() => ops.branchAtCommit(root, 0, { sha, name: 'feat/p-co', checkout: true }), /Protected/i);
  await ops.branchAtCommit(root, 0, { sha: 'feat/patch', name: 'feat/from-ref', checkout: false });
  const branchHead = (await git(['rev-parse', 'feat/from-ref'], root)).trim();
  assert.equal(branchHead, sha);

  const patchRes = await ops.formatCommitPatch(root, sha);
  assert.equal(patchRes.empty, false);
  assert.match(patchRes.filename, new RegExp(`^${sha.slice(0, 7)}-.*\\.patch$`));
  assert.match(patchRes.patch, /Subject: \[PATCH\] feat: add note file/);
});

test('bisectStart validates refs before starting and bisectMark accepts a sha', async () => {
  const { root } = await fixture();
  let board = await ops.createLane(root, { name: 'bi2', branch: 'feat/bi2' });
  const lane = board.lanes.find((l) => l.name === 'feat/bi2');
  const c1 = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  fs.writeFileSync(path.join(lane.path, 'b1.txt'), '1\n');
  await ops.commitLane(root, lane.index, 'step 1');
  const c2 = (await git(['rev-parse', 'HEAD'], lane.path)).trim();

  await assert.rejects(() => bisect.bisectStart(root, lane.index, { bad: 'not-a-ref' }), /Invalid bisect/i);
  assert.equal((await bisect.bisectStatus(root)).active, false);

  board = await bisect.bisectStart(root, lane.index, { bad: c2 });
  assert.equal(board.bisecting, true);
  assert.equal(board.bisectLaneIndex, lane.index);
  // Passing a different laneIndex (e.g. Protected 0) still targets the active bisect lane.
  board = await bisect.bisectMark(root, 0, 'good', c1);
  assert.match(board.bisectOut, /first '?bad'? commit/i);
  board = await bisect.bisectEnd(root, 0);
  assert.equal(board.bisecting, false);
  assert.equal(board.bisectLaneIndex, null);
});

test('listBisectMarks detects culprit from quoted and unquoted BISECT_LOG entries', async () => {
  const { root } = await fixture();
  const board = await ops.createLane(root, { name: 'bi-log', branch: 'feat/bi-log' });
  const lane = board.lanes.find((l) => l.name === 'feat/bi-log');
  const sha = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  const gitDir = (await git(['rev-parse', '--git-dir'], lane.path)).trim();
  const absGitDir = path.isAbsolute(gitDir) ? gitDir : path.join(lane.path, gitDir);

  fs.writeFileSync(path.join(absGitDir, 'BISECT_LOG'), `# first 'bad' commit: [${sha}]\n`);
  let marks = await bisect.listBisectMarks(lane.path);
  assert.deepEqual(marks.get(sha), ['culprit']);

  fs.writeFileSync(path.join(absGitDir, 'BISECT_LOG'), `${sha} is the first 'bad' commit\n`);
  marks = await bisect.listBisectMarks(lane.path);
  assert.deepEqual(marks.get(sha), ['culprit']);
});
