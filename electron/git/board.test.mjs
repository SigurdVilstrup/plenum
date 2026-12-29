import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadBoard, postRemoteBoard, setBaselines, classifyAuthorship, parseDirty, parseNumstat, loadCommitChanges, emailAvatarHash, assertOpenWorktree, resolveLaneContext } from './board.mjs';

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

test('classify assisted trailer', () => {
  const a = classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Claude <noreply@anthropic.com>');
  assert.equal(a.kind, 'assisted');
  assert.equal(a.tool, 'Claude');
});

test('classify: agent authors need more than a name', () => {
  const kind = (n, e, b = '') => { const a = classifyAuthorship(n, e, b); return a.tool ? `${a.kind}:${a.tool}` : a.kind; };
  assert.equal(kind('Sigurd (aider)', 's@x.com'), 'agent:Aider');
  assert.equal(kind('Copilot', '198982749+Copilot@users.noreply.github.com'), 'agent:Copilot');
  assert.equal(kind('Copilot', '198982749+Copilot@users.noreply.github.com', 'Co-authored-by: Sigurd <s@x.com>'), 'mixed:Copilot');
  assert.equal(kind('Cursor Agent', 'cursoragent@cursor.com'), 'agent:Cursor');
  assert.equal(kind('devin-ai-integration[bot]', '158243242+devin-ai-integration[bot]@users.noreply.github.com'), 'agent:Devin');
  assert.equal(kind('claude[bot]', '209825114+claude[bot]@users.noreply.github.com'), 'agent:Claude');
  assert.equal(kind('Devin Smith', 'devin@smith.dev'), 'human'); // a person named after a tool
  assert.equal(kind('Sigurd', 's@x.com', 'Co-authored-by: Amp Jensen <amp@jensen.dk>'), 'human');
});

test('classify: credit lines Plenum can strip also count', () => {
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', '🤖 Generated with [Claude Code](https://claude.com/claude-code)').tool, 'Claude');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Amp-Thread-ID: https://ampcode.com/threads/T-1').tool, 'Amp');
});

test('parseNumstat keeps the full path of a moved file', () => {
  const m = parseNumstat('1\t2\tsrc/{old => new}/x.js\n3\t0\ta.js => b.js\n4\t0\t{lib => }/y.js\n');
  assert.deepEqual([...m.keys()], ['src/new/x.js', 'b.js', 'y.js']);
});

test('classify Muse trailer', () => {
  const a = classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Muse Code <noreply@meta.com>');
  assert.equal(a.kind, 'assisted');
  assert.equal(a.tool, 'Muse');
});

test('classify Codex before openai.com email domain', () => {
  const a = classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Codex <noreply@openai.com>');
  assert.equal(a.kind, 'assisted');
  assert.equal(a.tool, 'Codex');
});

test('classify Windsurf and Cascade trailers', () => {
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Windsurf <noreply@codeium.com>').tool, 'Windsurf');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Assisted-by: Cascade').tool, 'Windsurf');
});

test('classify Devin and Aider trailers', () => {
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Devin <devin@cognition.ai>').tool, 'Devin');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Generated-with: Aider').tool, 'Aider');
});

test('classify newer agent trailers to badge labels', () => {
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Amp <amp@ampcode.com>').tool, 'Amp');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-Authored-By: opencode <noreply@opencode.ai>').tool, 'OpenCode');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: Qwen-Coder <qwen-coder@alibabacloud.com>').tool, 'Qwen Code');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: ChatGPT <noreply@openai.com>').tool, 'ChatGPT');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: coderabbitai[bot] <1+coderabbitai[bot]@users.noreply.github.com>').tool, 'CodeRabbit');
  assert.equal(classifyAuthorship('Sigurd', 's@x.com', 'Co-authored-by: google-labs-jules[bot] <1+google-labs-jules[bot]@users.noreply.github.com>').tool, 'Jules');
});

test('emailAvatarHash normalizes and hashes', () => {
  assert.equal(emailAvatarHash(''), '');
  assert.equal(emailAvatarHash('  Ada@Example.COM '), emailAvatarHash('ada@example.com'));
  assert.match(emailAvatarHash('ada@example.com'), /^[a-f0-9]{64}$/);
  assert.notEqual(emailAvatarHash('ada@example.com'), emailAvatarHash('bob@example.com'));
});

test('parseDirty: paths and renames', () => {
  const files = parseDirty([' M notes.txt', '?? new.md', 'R  old.txt -> renamed.txt'].join('\n'));
  assert.deepEqual(files, [
    { path: 'notes.txt', code: ' M' },
    { path: 'new.md', code: '??' },
    { path: 'renamed.txt', code: 'R ' },
  ]);
});

test('parseNumstat', () => {
  const m = parseNumstat('12\t3\tsrc/a.js\n-\t-\tbin/x\n1\t0\told => new\n');
  assert.deepEqual(m.get('src/a.js'), { added: 12, deleted: 3 });
  assert.deepEqual(m.get('bin/x'), { added: 0, deleted: 0 });
  assert.deepEqual(m.get('new'), { added: 1, deleted: 0 });
});

test('loadBoard missing folder is not spawn git ENOENT', async () => {
  const missing = path.join(os.tmpdir(), `plenum-missing-board-${Date.now()}`);
  await assert.rejects(
    () => loadBoard(missing, { tier: 'local' }),
    (err) => {
      assert.match(String(err.message), /folder not found/i);
      assert.doesNotMatch(String(err.message), /spawn git/i);
      return true;
    },
  );
});

test('loadBoard: worktree ahead dirty assisted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/one', wt], root);
    git(['commit', '--allow-empty', '-m', 'lane tip', '-m', 'Co-authored-by: Claude Opus <noreply@anthropic.com>'], wt);
    fs.writeFileSync(path.join(wt, 'notes.txt'), 'dirty');

    const board = await loadBoard(root);
    assert.equal(board.lanes.length, 2);
    const lane = board.lanes[1];
    assert.equal(lane.name, 'feat/one');
    assert.equal(lane.behind, 0);
    assert.equal(lane.ahead, 1);
    assert.equal(lane.dirty, 1);
    assert.equal(lane.dirtyFiles.length, 1);
    assert.equal(lane.dirtyFiles[0].path, 'notes.txt');
    assert.ok(lane.dirtyFiles[0].added >= 1);
    assert.equal(lane.readiness, 'working');
    const tip = await loadCommitChanges(root, board.lanes[0].head);
    assert.ok(tip.files.some((f) => f.path === 'README'));
    assert.equal(lane.authorship, 'assisted');
    assert.equal(lane.tool, 'Claude');
    assert.equal(board.lanes[0].readiness, 'protected');
    assert.ok(board.commits.some((c) => c.isWIP && c.lane === 1));
    assert.equal(board.commits[0].isWIP, true);
    assert.equal(board.commits[0].lane, 1);
    const authored = board.commits.find((c) => !c.isWIP && c.email);
    assert.ok(authored);
    assert.equal(authored.avatarHash, emailAvatarHash(authored.email));
    assert.equal(lane.runnable, false);
    assert.equal(board.lanes[0].runnable, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('loadBoard: untracked directory expands to files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    fs.mkdirSync(path.join(root, 'skill', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skill', 'SKILL.md'), '# skill\n');
    fs.writeFileSync(path.join(root, 'skill', 'nested', 'note.txt'), 'hi\n');

    const board = await loadBoard(root);
    const files = board.lanes[0].dirtyFiles.map((f) => f.path).sort();
    assert.deepEqual(files, ['skill/SKILL.md', 'skill/nested/note.txt']);
    assert.ok(board.lanes[0].dirtyFiles.every((f) => f.code === '??'));
    assert.ok(!files.some((p) => p.endsWith('/') || p === 'skill'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: unpushed tracks origin/branch, not team ahead', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bare-')) + '.git';
  const wt = path.join(os.tmpdir(), `plenum-wt-${Date.now()}`);
  fs.rmSync(bare, { recursive: true, force: true });
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['init', '--bare', '-b', 'main', bare]);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);

    git(['worktree', 'add', '-b', 'feat/push', wt], root);
    git(['commit', '--allow-empty', '-m', 'lane tip'], wt);

    let board = await loadBoard(root);
    let lane = board.lanes[1];
    assert.equal(lane.ahead, 1);
    assert.equal(lane.unpushed, 1, 'never-pushed lane tip counts as unpushed');

    git(['push', '-u', 'origin', 'HEAD'], wt);
    // main moves ahead on remote/local while feature stays put
    fs.writeFileSync(path.join(root, 'main.txt'), 'm');
    git(['add', 'main.txt'], root);
    git(['commit', '-m', 'main moves'], root);

    board = await loadBoard(root);
    lane = board.lanes[1];
    assert.ok(lane.ahead >= 1, 'feature tip still ahead of teamRef');
    assert.equal(lane.unpushed, 0, 'Push must clear after origin/feat matches HEAD');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});


test('loadBoard: plenum.teamBranch git config overrides detection', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bare-')) + '.git';
  fs.rmSync(bare, { recursive: true, force: true });
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['branch', 'develop'], root);
    git(['init', '--bare', '-b', 'main', bare]);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);
    git(['push', 'origin', 'develop'], root);
    git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], root);

    let board = await loadBoard(root);
    assert.equal(board.teamBranch, 'main');
    assert.equal(board.teamBranchSource, 'detected');

    git(['config', 'plenum.teamBranch', 'develop'], root);
    board = await loadBoard(root);
    assert.equal(board.teamBranch, 'develop');
    assert.equal(board.teamRef, 'origin/develop');
    assert.equal(board.teamBranchSource, 'override');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('loadBoard: diverged team branch keeps origin tip on remoteHead', async () => {
  // Restack onto latest needs origin/<team> even when listBranches folds that row away.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-div-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-div-bare-')) + '.git';
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-div-other-'));
  fs.rmSync(bare, { recursive: true, force: true });
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
    git(['add', 'a.txt'], root);
    git(['commit', '-m', 'base'], root);
    git(['init', '--bare', '-b', 'main', bare]);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);

    git(['clone', bare, other]);
    git(['config', 'user.email', 't@example.com'], other);
    git(['config', 'user.name', 'Tester'], other);
    git(['config', 'commit.gpgsign', 'false'], other);
    fs.writeFileSync(path.join(other, 'remote.txt'), 'r\n');
    git(['add', 'remote.txt'], other);
    git(['commit', '-m', 'remote ahead'], other);
    git(['push'], other);

    fs.writeFileSync(path.join(root, 'local.txt'), 'l\n');
    git(['add', 'local.txt'], root);
    git(['commit', '-m', 'local ahead'], root);
    git(['fetch'], root);

    const board = await loadBoard(root);
    const primary = board.lanes[0];
    assert.ok(primary.ahead > 0 && primary.behind > 0, 'Protected has diverged');
    assert.equal(board.branches.some((b) => b.name === 'origin/main'), false, 'origin/main folded when local main exists');
    const main = board.branches.find((b) => b.name === 'main');
    const originSha = execFileSync('git', ['rev-parse', 'origin/main'], { cwd: root, encoding: 'utf8' }).trim();
    assert.equal(main?.hasRemote, true);
    assert.equal(main?.remoteHead, originSha);
    assert.notEqual(main?.head, originSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test('loadBoard: feature lane runnable from .plenum/lane.yaml', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/one', wt], root);

    const plenum = path.join(root, '.plenum');
    fs.mkdirSync(plenum);
    fs.copyFileSync(
      path.join(process.cwd(), 'fixtures/lane/minimal.lane.yaml'),
      path.join(plenum, 'lane.yaml'),
    );

    const board = await loadBoard(root);
    assert.equal(board.lanes.length, 2);

    const primary = board.lanes[0];
    assert.equal(primary.runnable, true);
    assert.equal(primary.running, false);
    assert.deepEqual(primary.urls, { web: 'http://localhost:5001' });

    const lane = board.lanes[1];
    assert.equal(lane.runnable, true);
    assert.equal(lane.offset, 100);
    assert.deepEqual(lane.urls, { web: 'http://localhost:5101' });
    assert.equal(lane.dataMode, 'shared');
    assert.equal(lane.running, false);
    // Legacy recipe: no resource tree, no selection field → the panel renders exactly as before.
    assert.equal(board.resourceTree, null);
    assert.equal('selection' in lane, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('loadBoard: resources recipe carries the resource tree and a stopped lane\'s saved selection', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-')));
  const wt = path.join(root, '.worktrees', 'one');
  const { setSelection } = await import('../lane/supervisor.mjs');
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, '.gitignore'), '.worktrees/\n');
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.copyFileSync(path.join(process.cwd(), 'fixtures/stack-demo/resources.lane.yaml'), path.join(root, '.plenum/lane.yaml'));
    git(['add', '.'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/one', wt], root);
    await setSelection(root, wt, ['web']);

    const board = await loadBoard(root, { tier: 'light' });
    assert.deepEqual(board.resourceTree, {
      infra: { resources: ['infra'], state: 'stopped', external: false },
      protected: { index: 0, sharing: false, lanes: [] },
      baseline: null,
      lanes: [1],
    });
    assert.deepEqual(board.lanes[1].selection, ['web']);
    assert.equal(board.lanes[0].selection, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: merge packs feature tip onto a side column', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.writeFileSync(path.join(wt, 'feat.txt'), 'side');
    git(['add', 'feat.txt'], wt);
    git(['commit', '-m', 'feature tip'], wt);
    fs.writeFileSync(path.join(root, 'main.txt'), 'main-side');
    git(['add', 'main.txt'], root);
    git(['commit', '-m', 'main tip'], root);
    git(['merge', 'feat/one', '--no-ff', '-m', 'merge feature'], root);

    const board = await loadBoard(root);
    const merge = board.commits.find((c) => c.isMerge);
    assert.ok(merge, 'expected a merge commit');
    assert.equal(merge.lane, 0);
    const featHead = board.lanes[1].head;
    const feat = board.commits.find((c) => c.id === featHead);
    assert.ok(feat, 'expected feature tip in history');
    assert.equal(feat.lane, 1);
    assert.notEqual(feat.lane, merge.lane);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('loadBoard: bad lane.yaml still loads board as not runnable', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/one', wt], root);

    const plenum = path.join(root, '.plenum');
    fs.mkdirSync(plenum);
    fs.writeFileSync(path.join(plenum, 'lane.yaml'), 'version: 2\nrun: echo hi\n');

    const board = await loadBoard(root);
    assert.equal(board.lanes.length, 2);
    assert.equal(board.lanes[0].runnable, false);
    assert.equal(board.lanes[1].runnable, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});


test('listBranches overview: locals remotes lane flags', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-br-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bare-')) + '.git';
  fs.rmSync(bare, { recursive: true, force: true });
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'T'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    git(['add', 'a.txt'], root);
    git(['commit', '-m', 'base'], root);
    git(['init', '--bare', '-b', 'main', bare]);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);
    git(['branch', 'feat/solo'], root);
    git(['push', 'origin', 'feat/solo'], root);
    git(['branch', '-d', 'feat/solo'], root); // leave remote-only
    git(['branch', 'feat/local'], root);
    git(['push', '-u', 'origin', 'feat/local'], root);
    git(['checkout', 'feat/local'], root);
    fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
    git(['add', 'b.txt'], root);
    git(['commit', '-m', 'local ahead'], root);
    git(['checkout', 'main'], root); // leave feat/local as a non-lane tip with upstream drift

    const board = await loadBoard(root);
    const local = board.branches.find((b) => b.name === 'feat/local');
    const remote = board.branches.find((b) => b.name === 'origin/feat/solo');
    const team = board.branches.find((b) => b.name === 'main');
    assert.ok(local && !local.hasLane && !local.remote);
    assert.equal(local.upstream, 'origin/feat/local');
    assert.equal(local.upstreamAhead, 1);
    assert.equal(local.upstreamBehind, 0);
    assert.ok(local.ahead >= 1, 'local tip is ahead of team');
    assert.ok(remote && remote.remote && !remote.hasLane);
    assert.ok(team && team.isTeam && team.hasLane);
    assert.ok(!board.branches.some((b) => b.name === 'origin' || b.short === 'origin'),
      'origin/HEAD must not appear as a branch');

    // Orphan local tip should appear in graph refs
    assert.ok(board.commits.some((c) => (c.refs || []).some((r) => r.name === 'feat/local')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('a branch that inherited origin/main as upstream is not treated as having its own remote', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-inh-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bare-')) + '.git';
  fs.rmSync(bare, { recursive: true, force: true });
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'T'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    git(['add', 'a.txt'], root);
    git(['commit', '-m', 'base'], root);
    git(['init', '--bare', '-b', 'main', bare]);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);
    git(['branch', '--track', 'feat/inherit', 'origin/main'], root);
    git(['checkout', 'feat/inherit'], root);
    fs.writeFileSync(path.join(root, 'b.txt'), 'b\n');
    git(['add', 'b.txt'], root);
    git(['commit', '-m', 'one'], root);
    git(['checkout', 'main'], root);

    const br = (await loadBoard(root)).branches.find((b) => b.name === 'feat/inherit');
    assert.equal(br.upstream, '');
    assert.equal(br.upstreamAhead, 0);
    assert.equal(br.hasRemote, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('baselines: configured tips give per-branch ahead/behind', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-base-'));
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(root, file), file);
    git(['add', file], root);
    git(['commit', '-m', msg], root);
  };
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'T'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    commit('a.txt', 'base');
    git(['checkout', '-b', 'demo'], root);
    commit('d1.txt', 'demo 1');
    commit('d2.txt', 'demo 2');
    git(['checkout', '-b', 'feat/x', 'main'], root);
    commit('x.txt', 'feat');
    git(['checkout', 'main'], root);

    assert.deepEqual((await loadBoard(root)).baselines, []);
    await assert.rejects(() => setBaselines(root, ['nope']), /not found/);

    // Team branch and duplicates drop out; demo stays.
    let board = await setBaselines(root, ['demo', 'demo', 'main']);
    assert.deepEqual(board.baselines, [{ name: 'demo', ref: 'demo' }]);
    const feat = board.branches.find((b) => b.name === 'feat/x');
    assert.deepEqual(feat.vs.demo, { ahead: 1, behind: 2 });
    assert.deepEqual(board.branches.find((b) => b.name === 'demo').vs.demo, { ahead: 0, behind: 0 });

    board = await setBaselines(root, []);
    assert.deepEqual(board.baselines, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: injects a lane HEAD that fell outside the history window so WIP can parent it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-wip-head-'));
  const wt = path.join(os.tmpdir(), `plenum-wip-head-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/stale', wt], root);
    git(['commit', '--allow-empty', '-m', 'stale tip'], wt);
    const staleHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(wt, 'dirty.txt'), 'wip');
    // Flood main with newer commits so a small -n window drops the stale tip.
    for (let i = 0; i < 60; i++) {
      git(['commit', '--allow-empty', '-m', `main ${i}`], root);
    }
    const board = await loadBoard(root, { historyLimit: 50 });
    assert.ok(board.commits.some((c) => c.id === staleHead), 'stale lane HEAD is injected');
    const wip = board.commits.find((c) => c.isWIP && c.parents?.[0] === staleHead);
    assert.ok(wip, 'WIP parents the injected HEAD');
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: historyHasMore tracks local branches, not remote-tracking noise', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bare-'));
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    for (let i = 0; i < 4; i++) {
      git(['commit', '--allow-empty', '-m', `local ${i}`], root);
    }

    // Many commits only on a fetched remote branch — must not steal the -n window.
    git(['init', '--bare', '-b', 'main'], bare);
    git(['remote', 'add', 'origin', bare], root);
    git(['push', '-u', 'origin', 'main'], root);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-other-'));
    try {
      git(['clone', bare, other]);
      git(['config', 'user.email', 't@example.com'], other);
      git(['config', 'user.name', 'Tester'], other);
      git(['config', 'commit.gpgsign', 'false'], other);
      git(['checkout', '-b', 'noise'], other);
      for (let i = 0; i < 80; i++) {
        git(['commit', '--allow-empty', '-m', `noise ${i}`], other);
      }
      git(['push', '-u', 'origin', 'noise'], other);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
    git(['fetch', 'origin'], root);

    const board = await loadBoard(root, { historyLimit: 50 });
    const real = board.commits.filter((c) => !c.isWIP);
    assert.equal(real.length, 5, 'only local ancestry is painted');
    assert.equal(board.historyHasMore, false, 'short local history is fully loaded');

    // Long local history still paginates.
    for (let i = 0; i < 60; i++) {
      git(['commit', '--allow-empty', '-m', `more ${i}`], root);
    }
    const page = await loadBoard(root, { historyLimit: 50 });
    assert.equal(page.historyHasMore, true);
    assert.ok(page.commits.filter((c) => !c.isWIP).length <= 50);
    const more = await loadBoard(root, { historyLimit: 120 });
    assert.equal(more.historyHasMore, false);
    assert.ok(more.commits.filter((c) => !c.isWIP).length > page.commits.filter((c) => !c.isWIP).length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('loadBoard light: never emits safe; omits commits', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-light-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/light', wt], root);
    git(['commit', '--allow-empty', '-m', 'lane tip'], wt);

    const light = await loadBoard(root, { tier: 'light' });
    assert.equal(light.tier, 'light');
    assert.equal(light.commits, undefined);
    for (const lane of light.lanes) {
      assert.notEqual(lane.readiness, 'safe');
    }
    const feature = light.lanes.find((l) => !l.isPrimary);
    assert.equal(feature.readiness, 'pending');

    const full = await loadBoard(root, { tier: 'full' });
    assert.equal(full.tier, 'full');
    assert.ok(Array.isArray(full.commits));
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard local + resolveLaneContext: keeps commits/branches/readiness, skips origin probe', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-local-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/local', wt], root);
    fs.writeFileSync(path.join(wt, 'a.txt'), 'a');
    git(['add', 'a.txt'], wt);
    git(['commit', '-m', 'lane commit'], wt);
    // Merge into main so lane is safe
    git(['merge', '--no-ff', 'feat/local', '-m', 'merge'], root);

    const localBoard = await loadBoard(root, { tier: 'local' });
    assert.equal(localBoard.tier, 'local');
    assert.equal(localBoard.origin.status, 'unknown');
    assert.ok(Array.isArray(localBoard.commits) && localBoard.commits.length >= 2);
    assert.ok(Array.isArray(localBoard.branches) && localBoard.branches.length >= 2);
    const feat = localBoard.lanes.find((l) => !l.isPrimary);
    assert.equal(feat.readiness, 'safe');

    fs.writeFileSync(path.join(wt, 'dirty.txt'), 'd');
    const ctx = await resolveLaneContext(root, feat.index, { needDirty: true, needTeam: true });
    assert.equal(ctx.teamBranch, 'main');
    assert.equal(ctx.lane.branch, 'feat/local');
    assert.equal(ctx.lane.dirty, 1);
    assert.equal(ctx.lane.dirtyFiles[0].path, 'dirty.txt');
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('assertOpenWorktree: allows listed worktrees only', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-assert-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/assert', wt], root);

    assert.equal(await assertOpenWorktree(root, wt), fs.realpathSync.native(wt));
    assert.equal(await assertOpenWorktree(root, root), fs.realpathSync.native(root));
    await assert.rejects(() => assertOpenWorktree(root, os.tmpdir()), /Not an open worktree/);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ref cache invalidates on external commit/tag and updates dirty WIP rows cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-'));
  const wt = path.join(os.tmpdir(), `plenum-wt-cache-${Date.now()}`);
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/cache', wt], root);
    fs.writeFileSync(path.join(wt, 'a.txt'), 'one');
    git(['add', 'a.txt'], wt);
    git(['commit', '-m', 'feat: lane', '-m', 'Co-authored-by: Claude <noreply@anthropic.com>'], wt);

    // Populate ref cache
    const b1 = await loadBoard(root, { tier: 'local' });
    const l1 = b1.lanes.find((l) => !l.isPrimary);
    assert.equal(l1.ahead, 1);
    assert.equal(l1.behind, 0);
    assert.equal(l1.tool, 'Claude');
    assert.equal(l1.dirty, 0);

    // Working tree edit (no ref change): ref cache hit must still report dirty file + WIP commit row
    fs.writeFileSync(path.join(wt, 'dirty.txt'), 'd\n');
    const b2 = await loadBoard(root, { tier: 'local' });
    const l2 = b2.lanes.find((l) => !l.isPrimary);
    assert.equal(l2.dirty, 1);
    assert.equal(l2.readiness, 'working');
    assert.ok(b2.commits.some((c) => c.id === `wip-${l2.index}`));

    // Direct git commit + tag outside Plenum: ref cache must miss and show new commit + tag
    git(['add', 'dirty.txt'], wt);
    git(['commit', '-m', 'second on lane'], wt);
    git(['tag', 'v0.0.1', 'HEAD'], wt);
    const b3 = await loadBoard(root, { tier: 'local' });
    const l3 = b3.lanes.find((l) => !l.isPrimary);
    assert.equal(l3.dirty, 0);
    assert.equal(l3.ahead, 2);
    assert.equal(l3.tool, null);
    assert.ok(!b3.commits.some((c) => c.id === `wip-${l3.index}`));
    assert.ok(b3.commits.some((c) => c.subject === 'second on lane' && c.refs.some((r) => r.tag && r.name === 'v0.0.1')));

    // Tier isolation in ref cache: light -> medium -> local must not leak pending/omitted readiness
    const bLight = await loadBoard(root, { tier: 'light' });
    assert.equal(bLight.commits, undefined);
    const bMed = await loadBoard(root, { tier: 'medium' });
    assert.equal(bMed.lanes.find((l) => !l.isPrimary).readiness, 'pending');
    git(['merge', '--no-ff', 'feat/cache', '-m', 'merge feat/cache'], root);
    const bLocal = await loadBoard(root, { tier: 'local' });
    assert.equal(bLocal.lanes.find((l) => !l.isPrimary).readiness, 'safe');
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('postRemoteBoard uses local tier and parses origin URL without network ls-remote', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-post-remote-'));
  const wt = path.join(os.tmpdir(), `plenum-post-remote-wt-${Date.now()}`);
  try {
    git(['init', '-b', 'main', root]);
    git(['config', 'user.name', 'Test'], root);
    git(['config', 'user.email', 'test@example.com'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hi\n');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['remote', 'add', 'origin', 'git@github.com:example/sample-repo.git'], root);
    git(['worktree', 'add', '-b', 'feat/local-ahead', wt], root);
    fs.writeFileSync(path.join(wt, 'a.txt'), 'a\n');
    git(['add', 'a.txt'], wt);
    git(['commit', '-m', 'local commit'], wt);

    const board = await postRemoteBoard(root);
    assert.equal(board.tier, 'local');
    assert.equal(board.origin.name, 'origin');
    assert.equal(board.origin.status, 'ok');
    assert.equal(board.origin.owner, 'example');
    assert.equal(board.origin.repo, 'sample-repo');
    assert.equal(board.origin.display, 'github.com/example/sample-repo');
    const lane = board.lanes.find((l) => l.branch === 'feat/local-ahead');
    assert.equal(lane.ahead, 1);
    assert.equal(lane.unpushed, 1);

    // Subdirectory without .git resolves repo root via rev-parse fallback, and fresh lane stays unmerged
    const sub = path.join(root, 'nested', 'dir');
    fs.mkdirSync(sub, { recursive: true });
    git(['worktree', 'add', '-b', 'feat/fresh-zero', path.join(os.tmpdir(), `plenum-fresh-${path.basename(root)}`)], root);
    try {
      git(['config', '--add', 'plenum.baseline', 'feat/local-ahead'], root);
      git(['config', '--add', 'plenum.baseline', 'feat/fresh-zero'], root);
      const subBoard = await loadBoard(sub, { tier: 'local' });
      assert.equal(subBoard.root, fs.realpathSync.native(root));
      assert.deepEqual(subBoard.baselines.map((b) => b.name), ['feat/local-ahead', 'feat/fresh-zero']);
      assert.equal(subBoard.lanes.find((l) => l.branch === 'feat/fresh-zero')?.readiness, 'unmerged');
    } finally {
      fs.rmSync(path.join(os.tmpdir(), `plenum-fresh-${path.basename(root)}`), { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: unprepared plain worktrees do not consume port slots for prepared lanes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-slots-'));
  const wtUnprepared = path.join(os.tmpdir(), `plenum-unprep-${Date.now()}`);
  const wtPrepared = path.join(os.tmpdir(), `plenum-prep-${Date.now()}`);
  try {
    git(['init', '-b', 'main', root]);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/plain', wtUnprepared], root);
    git(['worktree', 'add', '-b', 'feat/lane', wtPrepared], root);

    const plenum = path.join(root, '.plenum');
    fs.mkdirSync(plenum);
    fs.writeFileSync(
      path.join(plenum, 'lane.yaml'),
      'version: 1\nsetup: echo ok\nrun: echo run\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );
    fs.mkdirSync(path.join(wtPrepared, '.plenum'), { recursive: true });
    fs.writeFileSync(path.join(wtPrepared, '.plenum', 'prepared'), 'now\n');

    const board = await loadBoard(root, { tier: 'local' });
    const plain = board.lanes.find((l) => l.branch === 'feat/plain');
    const lane = board.lanes.find((l) => l.branch === 'feat/lane');
    assert.equal(plain.prepared, false);
    assert.equal(plain.portSlot, null);
    assert.deepEqual(plain.ports, {});
    assert.deepEqual(plain.urls, {});
    assert.equal(lane.prepared, true);
    assert.equal(lane.portSlot, 1);
    // Unprepared worktree is skipped, so the first prepared lane gets slot 1 (+100), not slot 2 (+200).
    assert.deepEqual(lane.urls, { web: 'http://localhost:5101' });

    // Removing the unprepared worktree does not shift the prepared lane's stored slot.
    git(['worktree', 'remove', '--force', wtUnprepared], root);
    const board2 = await loadBoard(root, { tier: 'local' });
    const laneAfter = board2.lanes.find((l) => l.branch === 'feat/lane');
    assert.equal(laneAfter.portSlot, 1);
    assert.deepEqual(laneAfter.urls, { web: 'http://localhost:5101' });
  } finally {
    fs.rmSync(wtUnprepared, { recursive: true, force: true });
    fs.rmSync(wtPrepared, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: prunable worktree dirs are filtered out of lanes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-prunable-'));
  const wtDead = path.join(os.tmpdir(), `plenum-dead-${Date.now()}`);
  const wtLive = path.join(os.tmpdir(), `plenum-live-${Date.now()}`);
  try {
    git(['init', '-b', 'main', root]);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['worktree', 'add', '-b', 'feat/dead', wtDead], root);
    git(['worktree', 'add', '-b', 'feat/live', wtLive], root);
    fs.rmSync(wtDead, { recursive: true, force: true });

    const board = await loadBoard(root, { tier: 'local' });
    assert.equal(board.lanes.length, 2);
    assert.ok(!board.lanes.some((l) => l.branch === 'feat/dead'));
    assert.equal(board.lanes[1].branch, 'feat/live');
  } finally {
    fs.rmSync(wtDead, { recursive: true, force: true });
    fs.rmSync(wtLive, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: marks worktree: true only for branches checked out in lanes, not plain local branches', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-pill-wt-'));
  const wt = path.join(os.tmpdir(), `plenum-pill-wt-lane-${Date.now()}`);
  try {
    git(['init', '-b', 'main', root]);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'hello');
    git(['add', 'README'], root);
    git(['commit', '-m', 'init'], root);
    git(['branch', 'plain/local-only'], root);
    git(['checkout', 'plain/local-only'], root);
    git(['commit', '--allow-empty', '-m', 'plain local tip'], root);
    git(['checkout', 'main'], root);
    git(['worktree', 'add', '-b', 'feat/in-lane', wt], root);
    git(['commit', '--allow-empty', '-m', 'lane tip'], wt);

    const board = await loadBoard(root);
    const byBranch = new Map();
    for (const c of board.commits) {
      for (const r of c.refs || []) byBranch.set(r.name, r);
    }
    assert.deepEqual(
      { primary: byBranch.get('main')?.primary, worktree: byBranch.get('main')?.worktree },
      { primary: true, worktree: false },
    );
    assert.deepEqual(
      { primary: byBranch.get('plain/local-only')?.primary, worktree: byBranch.get('plain/local-only')?.worktree },
      { primary: false, worktree: false },
    );
    assert.deepEqual(
      { primary: byBranch.get('feat/in-lane')?.primary, worktree: byBranch.get('feat/in-lane')?.worktree },
      { primary: false, worktree: true },
    );
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a lane stopped mid-rebase keeps its branch instead of reading as detached', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-rebase-'));
  const g = (a, cwd = dir) => git(['-c', 'user.name=t', '-c', 'user.email=t@x.io', ...a], cwd);
  g(['init', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'f.txt'), 'base\n');
  g(['add', '.']); g(['commit', '-m', 'base']);
  const lane = path.join(dir, '.worktrees', 'feat');
  g(['worktree', 'add', '-b', 'feat/x', lane]);
  fs.writeFileSync(path.join(lane, 'f.txt'), 'lane\n');
  g(['commit', '-am', 'lane'], lane);
  fs.writeFileSync(path.join(dir, 'f.txt'), 'main\n');
  g(['commit', '-am', 'main']);
  assert.throws(() => g(['rebase', 'main'], lane)); // conflicts → detached HEAD mid-rebase
  const board = await loadBoard(dir, { tier: 'fast' });
  const l = board.lanes.find((x) => x.path.endsWith('feat'));
  assert.equal(l.branch, 'feat/x');
  assert.equal(l.detached, false);
  assert.equal(l.operation, 'rebase');
  assert.equal(board.branches.find((b) => b.name === 'feat/x').operation, 'rebase');
});

test('loadCommitChanges: merge commit diffs only against first parent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-merge-diff-'));
  try {
    const g = (a) => git(a, root);
    g(['init', '-b', 'main']);
    g(['config', 'user.email', 't@example.com']);
    g(['config', 'user.name', 'Tester']);
    g(['config', 'commit.gpgsign', 'false']);
    fs.writeFileSync(path.join(root, 'shared.txt'), 'base\n');
    g(['add', 'shared.txt']);
    g(['commit', '-m', 'base']);

    // Feature branch diverges and makes a small change.
    g(['checkout', '-b', 'feat/small']);
    fs.writeFileSync(path.join(root, 'feat.txt'), 'one\ntwo\n');
    g(['add', 'feat.txt']);
    g(['commit', '-m', 'add feat']);

    // Meanwhile main moves ahead with a large unrelated file.
    g(['checkout', 'main']);
    fs.writeFileSync(path.join(root, 'big.txt'), 'line\n'.repeat(200));
    g(['add', 'big.txt']);
    g(['commit', '-m', 'big main change']);

    g(['merge', '--no-ff', 'feat/small', '-m', 'Merge feat/small']);
    const mergeSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const changes = await loadCommitChanges(root, mergeSha);
    assert.deepEqual(changes.files, [
      { path: 'feat.txt', code: 'A', added: 2, deleted: 0 },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadBoard: untracked binary and oversized (>512KB) files do not crash or inflate line counts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-untracked-cap-'));
  try {
    git(['init', '-b', 'main'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'Tester'], root);
    git(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'init.txt'), 'ok\n');
    git(['add', 'init.txt'], root);
    git(['commit', '-m', 'init'], root);

    fs.writeFileSync(path.join(root, 'small.txt'), 'one\ntwo');
    fs.writeFileSync(path.join(root, 'binary.bin'), Buffer.from([0x61, 0x00, 0x0a, 0x62]));
    fs.writeFileSync(path.join(root, 'huge.log'), 'x\n'.repeat(300 * 1024)); // > 512 KB

    const board = await loadBoard(root, { tier: 'fast' });
    const dirty = board.lanes[0].dirtyFiles;
    assert.deepEqual(dirty.find((f) => f.path === 'small.txt'), {
      path: 'small.txt', code: '??', added: 2, deleted: 0,
    });
    assert.equal(dirty.find((f) => f.path === 'binary.bin')?.added, 0);
    assert.equal(dirty.find((f) => f.path === 'huge.log')?.added, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
