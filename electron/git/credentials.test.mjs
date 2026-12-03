import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeHost, credentialInput, upsertHost, removeHost, approve, reject } from './credentials.mjs';

test('sanitizeHost normalizes and rejects', () => {
  assert.equal(sanitizeHost('GitHub.com'), 'github.com');
  assert.equal(sanitizeHost('https://dev.azure.com/org/x?y#z'), 'dev.azure.com');
  assert.equal(sanitizeHost('git.corp.example:8443'), 'git.corp.example:8443');
  for (const bad of ['', ' ', 'http://github.com', 'a b', 'github.com\nhost=evil.com', 'host=evil', '-x.com', 'a..b/', '[::1]', 'x.com:99999x']) {
    assert.throws(() => sanitizeHost(bad), /host|https/i, JSON.stringify(bad));
  }
});

test('credentialInput refuses protocol-line injection', () => {
  assert.equal(
    credentialInput({ host: 'github.com', username: 'ada', password: 'ghp_x' }),
    'protocol=https\nhost=github.com\nusername=ada\npassword=ghp_x\n\n',
  );
  assert.throws(() => credentialInput({ host: 'github.com', username: 'ada\nhost=evil', password: 'p' }), /username/);
  assert.throws(() => credentialInput({ host: 'github.com', username: 'ada', password: 'p\nq' }), /token/);
  assert.throws(() => credentialInput({ host: 'github.com', username: '', password: 'p' }), /username/);
});

test('upsertHost / removeHost keep no secrets', () => {
  let l = upsertHost([], { host: 'github.com', username: 'ada', kind: 'github' });
  l = upsertHost(l, { host: 'github.com', username: 'ada', kind: 'github', password: 'nope' });
  assert.deepEqual(l, [{ host: 'github.com', username: 'ada', kind: 'github' }]);
  assert.deepEqual(removeHost(l, 'github.com', 'ada'), []);
});

test('approve then reject through a store helper', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cred-'));
  const store = path.join(tmp, 'store');
  const cfg = path.join(tmp, 'gitconfig');
  fs.writeFileSync(cfg, `[credential]\n\thelper = store --file ${store}\n`);
  process.env.GIT_CONFIG_GLOBAL = cfg;
  process.env.GIT_CONFIG_NOSYSTEM = '1'; // Apple's system config adds osxkeychain; keep the test out of the real Keychain
  await approve({ host: 'github.com', username: 'ada', password: 'ghp_secret' });
  assert.match(fs.readFileSync(store, 'utf8'), /https:\/\/ada:ghp_secret@github\.com/);
  await reject({ host: 'github.com', username: 'ada' });
  assert.doesNotMatch(fs.readFileSync(store, 'utf8'), /ghp_secret/);
});

test('ghStatus: missing / signed-out / signed-in / wired, local only', async () => {
  const { ghStatus, ghIsGitHelper } = await import('./credentials.mjs');
  assert.deepEqual(await ghStatus({ bin: null }), { state: 'missing' });
  const enoent = Object.assign(new Error('x'), { code: 'ENOENT' });
  assert.deepEqual(await ghStatus({ bin: 'gh', run: async () => { throw enoent; } }), { state: 'missing' });
  assert.deepEqual(await ghStatus({ bin: 'gh', run: async () => ({ stdout: '\n' }) }), { state: 'signed-out' });
  const run = async (_b, args) => { assert.deepEqual(args, ['config', 'get', '-h', 'github.com', 'user']); return { stdout: 'ada\n' }; };
  assert.deepEqual(await ghStatus({ bin: 'gh', run, gitConfig: async () => '' }), { state: 'signed-in', login: 'ada' });
  const cfg = 'credential.https://github.com.helper \ncredential.https://github.com.helper !/opt/homebrew/bin/gh auth git-credential\n';
  assert.deepEqual(await ghStatus({ bin: 'gh', run, gitConfig: async () => cfg }), { state: 'wired', login: 'ada' });
  assert.equal(ghIsGitHelper('credential.helper osxkeychain'), false);
  assert.equal(ghIsGitHelper('x !"C:\\\\Program Files\\\\GitHub CLI\\\\gh.exe" auth git-credential'), true);
});
