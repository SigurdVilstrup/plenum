import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseGithubRemote, probeOrigin, originSummaryFromUrl } from './remote-health.mjs';

function sh(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || args.join(' '));
  return r.stdout;
}

test('parseGithubRemote covers https and ssh', () => {
  assert.deepEqual(parseGithubRemote('https://github.com/SigurdVilstrup/overlook.git'), {
    owner: 'SigurdVilstrup',
    repo: 'overlook',
  });
  assert.deepEqual(parseGithubRemote('git@github.com:SigurdVilstrup/plenum.git'), {
    owner: 'SigurdVilstrup',
    repo: 'plenum',
  });
  assert.equal(parseGithubRemote('https://gitlab.com/x/y.git'), null);
});

test('probeOrigin ok when git can ls-remote (private HTTP 404 is fine)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-remote-'));
  sh(['init'], dir);
  sh(['remote', 'add', 'origin', 'https://github.com/SigurdVilstrup/plenum.git'], dir);
  const fetchImpl = async () => ({ status: 404, headers: { get: () => null } });
  const info = await probeOrigin(dir, {
    fetchImpl,
    lsRemote: async () => 'deadbeef\trefs/heads/main\n',
  });
  assert.equal(info.status, 'ok');
  assert.equal(info.display, 'github.com/SigurdVilstrup/plenum');
});

test('probeOrigin reports stale when git cannot find the repo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-remote-'));
  sh(['init'], dir);
  sh(['remote', 'add', 'origin', 'https://github.com/SigurdVilstrup/overlook.git'], dir);
  const fetchImpl = async () => ({ status: 404, headers: { get: () => null } });
  const info = await probeOrigin(dir, {
    fetchImpl,
    lsRemote: async () => { throw new Error('ERROR: Repository not found.'); },
  });
  assert.equal(info.status, 'missing');
  assert.match(info.detail, /stale|overlook/i);
  assert.equal(info.display, 'github.com/SigurdVilstrup/overlook');
});

test('probeOrigin reports renamed GitHub repo after git miss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-remote-'));
  sh(['init'], dir);
  sh(['remote', 'add', 'origin', 'https://github.com/Acme/old.git'], dir);
  const fetchImpl = async () => ({
    status: 301,
    headers: { get: () => 'https://github.com/Acme/new' },
  });
  const info = await probeOrigin(dir, {
    fetchImpl,
    lsRemote: async () => { throw new Error('Repository not found.'); },
  });
  assert.equal(info.status, 'renamed');
  assert.match(info.detail, /Acme\/new/);
});

test('probeOrigin unknown on auth/network noise', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-remote-'));
  sh(['init'], dir);
  sh(['remote', 'add', 'origin', 'https://github.com/SigurdVilstrup/plenum.git'], dir);
  const info = await probeOrigin(dir, {
    fetchImpl: async () => ({ status: 404, headers: { get: () => null } }),
    lsRemote: async () => { throw new Error('ssh: connect to host github.com port 22: Operation timed out'); },
  });
  assert.equal(info.status, 'unknown');
});

test('probeOrigin none when no origin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-remote-'));
  sh(['init'], dir);
  const info = await probeOrigin(dir, {
    fetchImpl: async () => ({ status: 200, headers: { get: () => null } }),
    lsRemote: async () => { throw new Error('should not run'); },
  });
  assert.equal(info.status, 'none');
});

test('originSummaryFromUrl parses remote URLs without network I/O', () => {
  const gh = originSummaryFromUrl('git@github.com:SigurdVilstrup/plenum.git', 'ok');
  assert.equal(gh.status, 'ok');
  assert.equal(gh.display, 'github.com/SigurdVilstrup/plenum');
  assert.equal(gh.owner, 'SigurdVilstrup');
  assert.equal(gh.repo, 'plenum');

  const none = originSummaryFromUrl('', 'none');
  assert.equal(none.status, 'none');
  assert.equal(none.name, null);

  const secret = originSummaryFromUrl('https://ada:ghp_secret123@github.com/SigurdVilstrup/plenum.git', 'ok');
  assert.equal(secret.url, 'https://***@github.com/SigurdVilstrup/plenum.git');
  assert.equal(secret.display, 'github.com/SigurdVilstrup/plenum');
  assert.equal(secret.owner, 'SigurdVilstrup');
  assert.equal(secret.repo, 'plenum');
});
