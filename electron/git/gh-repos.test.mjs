import test from 'node:test';
import assert from 'node:assert/strict';
import { listGhRepos, parseGhRepos } from './gh-repos.mjs';

const SAMPLE = JSON.stringify([
  { full_name: 'me/app', clone_url: 'https://github.com/me/app.git', ssh_url: 'git@github.com:me/app.git', private: true, description: null },
  { full_name: '', clone_url: '' },
]);

test('parseGhRepos keeps name, both URLs, and drops junk rows', () => {
  assert.deepEqual(parseGhRepos(SAMPLE), [
    { name: 'me/app', https: 'https://github.com/me/app.git', ssh: 'git@github.com:me/app.git', private: true, description: '' },
  ]);
});

test('listGhRepos reports missing, auth, and generic failures without throwing', async () => {
  assert.deepEqual(await listGhRepos({ bin: null }), { ok: false, reason: 'missing' });
  const fail = (err) => async () => { throw err; };
  assert.equal((await listGhRepos({ bin: 'gh', execFileImpl: fail(Object.assign(new Error('x'), { code: 'ENOENT' })) })).reason, 'missing');
  assert.equal((await listGhRepos({ bin: 'gh', execFileImpl: fail(Object.assign(new Error('x'), { stderr: 'To get started with GitHub CLI, please run:  gh auth login' })) })).reason, 'auth');
  assert.equal((await listGhRepos({ bin: 'gh', execFileImpl: fail(new Error('getaddrinfo ENOTFOUND api.github.com')) })).reason, 'failed');
});

test('listGhRepos returns parsed repos on success', async () => {
  const res = await listGhRepos({ bin: 'gh', execFileImpl: async () => ({ stdout: SAMPLE }) });
  assert.equal(res.ok, true);
  assert.equal(res.repos[0].name, 'me/app');
});
