import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRemoteWeb,
  remoteCommitUrl,
  remoteBranchUrl,
  remotePrUrl,
} from './remote-urls.js';

test('parseRemoteWeb parses github, gitlab, bitbucket, and strips credentials', () => {
  assert.deepEqual(parseRemoteWeb('git@github.com:Org/Repo.git'), {
    baseUrl: 'https://github.com/Org/Repo',
    host: 'github.com',
    kind: 'github',
  });
  assert.deepEqual(parseRemoteWeb('https://user:ghp_secret@github.com/Org/Repo.git'), {
    baseUrl: 'https://github.com/Org/Repo',
    host: 'github.com',
    kind: 'github',
  });
  assert.deepEqual(parseRemoteWeb('ssh://git@gitlab.com:2222/group/sub/repo.git'), {
    baseUrl: 'https://gitlab.com/group/sub/repo',
    host: 'gitlab.com',
    kind: 'gitlab',
  });
  assert.deepEqual(parseRemoteWeb('https://x-token-auth:tok@bitbucket.org/team/app.git'), {
    baseUrl: 'https://bitbucket.org/team/app',
    host: 'bitbucket.org',
    kind: 'bitbucket',
  });
  assert.equal(parseRemoteWeb('/Users/me/repo'), null);
  assert.equal(parseRemoteWeb('file:///tmp/repo'), null);
});

test('remoteCommitUrl formats host-specific commit URLs and validates SHA', () => {
  const sha = 'abc1234def5678';
  assert.equal(
    remoteCommitUrl('git@github.com:SigurdVilstrup/plenum.git', sha),
    `https://github.com/SigurdVilstrup/plenum/commit/${sha}`,
  );
  assert.equal(
    remoteCommitUrl('https://token@gitlab.com/org/sub/app.git', sha),
    `https://gitlab.com/org/sub/app/-/commit/${sha}`,
  );
  assert.equal(
    remoteCommitUrl('https://bitbucket.org/org/app.git', sha),
    `https://bitbucket.org/org/app/commits/${sha}`,
  );
  assert.equal(remoteCommitUrl('git@github.com:SigurdVilstrup/plenum.git', 'not-a-sha'), null);
});

test('remoteBranchUrl and remotePrUrl strip origin/ and percent-encode special characters', () => {
  const url = 'https://user:secret@github.com/SigurdVilstrup/plenum.git';
  assert.equal(
    remoteBranchUrl(url, 'origin/feat/a b#1?x'),
    'https://github.com/SigurdVilstrup/plenum/tree/feat/a%20b%231%3Fx',
  );
  assert.equal(
    remotePrUrl(url, 'origin/feat/a#1', { baseBranch: 'main' }),
    'https://github.com/SigurdVilstrup/plenum/compare/main...feat/a%231?expand=1',
  );
  assert.equal(
    remotePrUrl('https://gitlab.com/org/app.git', 'feat/x', { baseBranch: 'main' }),
    'https://gitlab.com/org/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx&merge_request%5Btarget_branch%5D=main',
  );
  assert.equal(
    remoteBranchUrl('https://codeberg.org/team/app.git', 'feat/x'),
    'https://codeberg.org/team/app/src/branch/feat/x',
  );
  assert.equal(
    remotePrUrl('https://codeberg.org/team/app.git', 'feat/x', { baseBranch: 'main' }),
    'https://codeberg.org/team/app/compare/main...feat/x',
  );
  assert.equal(parseRemoteWeb('https://github.com/org/../evil.git'), null);
});
