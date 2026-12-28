import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendTrailers, checkCommit, findSecretValues, matchesCommitStyle } from './commit-check.mjs';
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
  const off = await checkCommit({ lanePath: dir, message: 'tweak', paths: undefined, conventions: normalizeConventions({ secretCheck: 'off' }), secretMap: { K: SECRET } });
  assert.deepEqual(off.problems, []);
});

test('conventions are validated', () => {
  assert.equal(normalizeConventions({ branchPattern: 'sv/<topic>' }).branchPattern, 'sv/<topic>');
  assert.equal(normalizeConventions({ branchPattern: 'no topic' }).branchPattern, 'feat/<topic>');
  assert.equal(normalizeConventions({ branchPattern: 'a..b/<topic>' }).branchPattern, 'feat/<topic>');
  assert.equal(normalizeConventions({ mergeMode: 'nuke' }).mergeMode, 'merge');
  assert.equal(normalizeConventions({ trailers: 'bad trailer' }).trailers, '');
  assert.equal(normalizeConventions(null).secretCheck, 'block');
});
