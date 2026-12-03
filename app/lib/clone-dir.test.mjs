import test from 'node:test';
import assert from 'node:assert/strict';
import { repoNameFromUrl, cloneTarget, parentDir } from './clone-dir.js';

test('repo name from https, ssh, and trailing slashes', () => {
  assert.equal(repoNameFromUrl('https://github.com/org/app.git'), 'app');
  assert.equal(repoNameFromUrl('git@github.com:org/app.git'), 'app');
  assert.equal(repoNameFromUrl('https://gitlab.com/g/sub/tool/'), 'tool');
  assert.equal(repoNameFromUrl(''), '');
});

test('clone target joins parent and repo, empty until both exist', () => {
  assert.equal(cloneTarget('~/Dev/', 'git@github.com:org/app.git'), '~/Dev/app');
  assert.equal(cloneTarget('', 'https://github.com/org/app'), '');
  assert.equal(cloneTarget('~/Dev', ''), '');
  assert.equal(parentDir('/Users/me/Dev/app/'), '/Users/me/Dev');
});
