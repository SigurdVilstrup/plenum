import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendTrailers, checkCommit, stripAgentTrailers, findSecretValues, matchesCommitStyle } from './commit-check.mjs';
import { normalizeConventions } from '../team/free.mjs';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-cc-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'old\n');
  g('add', '-A'); g('commit', '-qm', 'i');
  return { dir, g };
}

const SECRET = 'sk_live_abcdef123';

test('conventional commit style', () => {
  assert.ok(matchesCommitStyle('feat: add x', 'conventional'));
  assert.ok(matchesCommitStyle('fix(ui)!: y\n\nbody', 'conventional'));
  assert.ok(matchesCommitStyle('Merge branch x', 'conventional'));
  assert.ok(!matchesCommitStyle('add x', 'conventional'));
  assert.ok(!matchesCommitStyle('feat:x', 'conventional'));
  assert.ok(matchesCommitStyle('anything', 'any'));
});

test('trailers are added once', () => {
  const t = 'Signed-off-by: A <a@x>';
  assert.equal(appendTrailers('feat: x', t), 'feat: x\n\nSigned-off-by: A <a@x>');
  assert.equal(appendTrailers(appendTrailers('feat: x', t), t), 'feat: x\n\nSigned-off-by: A <a@x>');
  assert.equal(appendTrailers('feat: x\n\nCo-Authored-By: B <b@x>', t), 'feat: x\n\nCo-Authored-By: B <b@x>\nSigned-off-by: A <a@x>');
  assert.equal(appendTrailers('feat: x', ''), 'feat: x');
});

test('agent credit lines are removed, people are kept', () => {
  const msg = [
    'feat: x', '', 'body', '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)', '',
    'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
    'Co-authored-by: Cursor Agent <cursoragent@cursor.com>',
    'Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>',
    'Co-authored-by: Devin Smith <devin@acme.com>',
    'Signed-off-by: A <a@x>',
  ].join('\n');
  assert.equal(stripAgentTrailers(msg), 'feat: x\n\nbody\n\nCo-authored-by: Devin Smith <devin@acme.com>\nSigned-off-by: A <a@x>');
  assert.equal(stripAgentTrailers('fix: y\n\nCo-Authored-By: Claude <noreply@anthropic.com>'), 'fix: y');
  assert.equal(stripAgentTrailers('docs: how Claude Code generated with care'), 'docs: how Claude Code generated with care');
  const mixed = 'fix: y\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nMade-with: Cursor\nAmp-Thread-ID: https://ampcode.com/threads/T-1';
  assert.equal(stripAgentTrailers(mixed, ['Claude']), 'fix: y\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'kept agents stay');
  assert.equal(stripAgentTrailers(mixed, ['Cursor', 'Amp']), 'fix: y\n\nMade-with: Cursor\nAmp-Thread-ID: https://ampcode.com/threads/T-1');
});

const agent = [
 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
 '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
 'Co-authored-by: Cursor Agent <cursoragent@cursor.com>',
 'Made-with: Cursor',
 'Co-authored-by: Copilot <copilot@github.com>',
 'Co-authored-by: Copilot <198982749+Copilot@users.noreply.github.com>',
 'Agent-Logs-Url: https://github.com/o/r/tasks/123',
 'Co-authored-by: Codex <noreply@openai.com>',
 'Co-authored-by: aider (gpt-4o) <noreply@aider.chat>',
 'Co-authored-by: gemini-code-assist[bot] <176961590+gemini-code-assist[bot]@users.noreply.github.com>',
 'Co-authored-by: Amp <amp@ampcode.com>',
 'Amp-Thread-ID: https://ampcode.com/threads/T-123',
 'Co-Authored-By: opencode <noreply@opencode.ai>',
 'Generated with opencode',
 'Co-Authored-By: Charm Crush <crush@charm.land>',
 'Assisted-by: GLM-5.1 via Crush <crush@charm.land>',
 '💘 Generated with Crush',
 'Co-authored-by: openhands <openhands@all-hands.dev>',
 'Co-authored-by: Qwen-Coder <qwen-coder@alibabacloud.com>',
 'Co-authored-by: GLM-5.3 <noreply@z.ai>',
 'Co-authored-by: google-labs-jules[bot] <161369871+google-labs-jules[bot]@users.noreply.github.com>',
 'Co-authored-by: devin-ai-integration[bot] <158243242+devin-ai-integration[bot]@users.noreply.github.com>',
 'Co-authored-by: coderabbitai[bot] <136622811+coderabbitai[bot]@users.noreply.github.com>',
 'Generated with ChatGPT',
 'Co-authored-by: ChatGPT <noreply@openai.com>',
 'Generated with CodeRabbit',
];
const human = [
 'Co-authored-by: Devin Smith <devin@acme.com>',
 'Co-authored-by: Jane <jane@anthropic.com>',
 'Co-authored-by: Sam <123+devin@users.noreply.github.com>',
 'Co-authored-by: Ampere Lee <ampere@sample.com>',
 'Co-authored-by: Jules Martin <jules@example.fr>',
 'Signed-off-by: A <a@x>',
 'Co-authored-by: Ada <456+ada@users.noreply.github.com>',
];
test('credit lines from known agents are removed, people with similar names or employers are kept', () => {
  for (const l of agent) assert.equal(stripAgentTrailers(`fix: y\n\n${l}`), 'fix: y', l);
  for (const l of human) assert.equal(stripAgentTrailers(`fix: y\n\n${l}`), `fix: y\n\n${l}`, l);
});

test('finds secret values in staged, unstaged and untracked changes without returning them', async () => {
  const { dir, g } = repo();
  const map = { API_KEY: SECRET, SHORT: 'abc', OTHER: 'never-used-value' };
  fs.writeFileSync(path.join(dir, 'a.txt'), `old\n++ looks like a header\nkey=${SECRET}\n`);
  fs.writeFileSync(path.join(dir, 'new file.txt'), `x ${SECRET}`);
  fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 1, ...Buffer.from(SECRET)]));
  fs.writeFileSync(path.join(dir, 'abc.txt'), 'abc');
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link'));

  const all = await findSecretValues({ lanePath: dir, message: 'feat: x', paths: undefined, secretMap: map });
  assert.deepEqual(all.map((h) => h.where).sort(), ['a.txt', 'bin.dat', 'new file.txt'], 'binary files are checked too');
  assert.ok(all.every((h) => h.key === 'API_KEY'));
  assert.ok(!JSON.stringify(all).includes(SECRET));

  assert.deepEqual(await findSecretValues({ lanePath: dir, message: 'x', paths: [], secretMap: map }), [], 'nothing staged yet');
  g('add', 'a.txt');
  assert.deepEqual((await findSecretValues({ lanePath: dir, message: 'x', paths: [], secretMap: map })).map((h) => h.where), ['a.txt']);
  assert.deepEqual((await findSecretValues({ lanePath: dir, message: 'x', paths: ['new file.txt'], secretMap: map })).map((h) => h.where), ['new file.txt']);
  assert.deepEqual((await findSecretValues({ lanePath: dir, message: `uses ${SECRET}`, paths: ['abc.txt'], secretMap: map })).map((h) => h.where), ['message']);
});

test('checkCommit applies conventions', async () => {
  const { dir } = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), SECRET);
  const conventions = normalizeConventions({ commitStyle: 'conventional', trailers: 'Signed-off-by: A <a@x>' });
  const r = await checkCommit({ lanePath: dir, message: 'tweak', paths: undefined, conventions, secretMap: { K: SECRET } });
  assert.equal(r.message, 'tweak\n\nSigned-off-by: A <a@x>');
  assert.deepEqual(r.problems, [{ kind: 'style', level: 'warn' }, { kind: 'secret', level: 'block', hits: [{ key: 'K', where: 'a.txt' }] }]);
  fs.writeFileSync(path.join(dir, 'huge.bin'), Buffer.alloc(9 * 1024 * 1024, 1));
  const big = await checkCommit({ lanePath: dir, message: 'feat: x', paths: ['huge.bin'], conventions, secretMap: { K: SECRET } });
  assert.deepEqual(big.problems, [{ kind: 'unchecked', level: 'block', files: ['huge.bin'] }], 'too large to read is reported, not passed');
  const strip = normalizeConventions({ agentTrailers: 'remove', trailers: 'Signed-off-by: A <a@x>', secretCheck: 'off' });
  assert.equal((await checkCommit({ lanePath: dir, message: 'feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>', paths: [], conventions: strip })).message, 'feat: x\n\nSigned-off-by: A <a@x>');
  const some = normalizeConventions({ agentTrailers: 'some', agentTrailersKeep: ['Claude'], secretCheck: 'off' });
  const credited = 'feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nMade-with: Cursor';
  assert.equal((await checkCommit({ lanePath: dir, message: credited, paths: [], conventions: some })).message, 'feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  const all = normalizeConventions({ agentTrailers: 'remove', agentTrailersKeep: ['Claude'], secretCheck: 'off' });
  assert.equal((await checkCommit({ lanePath: dir, message: credited, paths: [], conventions: all })).message, 'feat: x', 'Remove ignores the keep list');
  const off = await checkCommit({ lanePath: dir, message: 'tweak', paths: undefined, conventions: normalizeConventions({ secretCheck: 'off' }), secretMap: { K: SECRET } });
  assert.deepEqual(off.problems, []);
});

test('conventions are validated', () => {
  assert.equal(normalizeConventions({ branchPattern: 'sv/<topic>' }).branchPattern, 'sv/<topic>');
  assert.equal(normalizeConventions({ branchPattern: 'no topic' }).branchPattern, '<type>/<topic>');
  assert.equal(normalizeConventions({ branchPattern: 'a..b/<topic>' }).branchPattern, '<type>/<topic>');
  assert.equal(normalizeConventions({ mergeMode: 'nuke' }).mergeMode, 'merge');
  assert.equal(normalizeConventions({ trailers: 'bad trailer' }).trailers, '');
  assert.equal(normalizeConventions(null).secretCheck, 'block');
  assert.deepEqual(normalizeConventions({ agentTrailersKeep: ['Claude', 'Claude', 3] }).agentTrailersKeep, ['Claude']);
  assert.deepEqual(normalizeConventions({ agentTrailersKeep: 'Claude' }).agentTrailersKeep, []);
});
