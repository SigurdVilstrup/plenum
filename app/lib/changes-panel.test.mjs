import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitPath, uncommittableReason, excludePatternFor, deriveCommitFacts, wipChecks,
} from './changes-panel.js';

test('splitPath', () => {
  assert.deepEqual(splitPath('a/b/c.js'), { dir: 'a/b/', name: 'c.js' });
  assert.deepEqual(splitPath('README.md'), { dir: '', name: 'README.md' });
});

test('uncommittableReason only flags untracked files', () => {
  assert.equal(uncommittableReason('scripts/__pycache__/x.cpython-313.pyc', '??'), 'generated');
  assert.equal(uncommittableReason('a/.DS_Store', '??'), 'generated');
  assert.equal(uncommittableReason('debug.log', '??'), 'generated');
  assert.equal(uncommittableReason('.cursor/rules/linear-api-local.mdc', '??'), 'local');
  assert.equal(uncommittableReason('.env.local', '??'), 'local');
  assert.equal(uncommittableReason('settings.local.json', '??'), 'local');
  assert.equal(uncommittableReason('src/locale.js', '??'), null);
  assert.equal(uncommittableReason('src/local.ts', '??'), null);
  assert.equal(uncommittableReason('src/localStorage.js', '??'), null);
  assert.equal(uncommittableReason('scripts/__pycache__/x.pyc', ' M'), null);
  assert.equal(uncommittableReason('scripts/x.pyc', 'A '), null);
});

test('excludePatternFor', () => {
  assert.equal(excludePatternFor('s/__pycache__/x.pyc'), '__pycache__/');
  assert.equal(excludePatternFor('s/x.pyc'), '*.pyc');
  assert.equal(excludePatternFor('.cursor/rules/a-local.mdc'), '/.cursor/rules/a-local.mdc');
  assert.equal(excludePatternFor('logs/debug.log'), '/logs/debug.log', 'logs are hidden one by one, not by glob');
  assert.equal(excludePatternFor('src/app.js'), null);
  assert.equal(excludePatternFor('a/[x]-local.md'), '/a/\\[x]-local.md');
});

test('deriveCommitFacts', () => {
  const lanes = [
    { name: 'main', branch: 'main', protected: true },
    { name: 'editor', branch: 'feat/editor' },
    { name: 'billing', branch: 'feat/billing' },
    { name: 'detached' },
  ];
  assert.deepEqual(
    deriveCommitFacts({ refs: ['refs/heads/main', 'refs/heads/feat/billing', 'refs/remotes/origin/main', 'refs/remotes/origin/HEAD'], lanes, protectedBranch: 'main' }),
    { branch: 'main', onProtected: true, pushed: true, lanesBehind: ['editor'] },
  );
  // lane-only commit: no "behind" claim, not pushed
  assert.deepEqual(
    deriveCommitFacts({ refs: ['refs/heads/feat/editor'], lanes, protectedBranch: 'main' }),
    { branch: 'feat/editor', onProtected: false, pushed: false, lanesBehind: [] },
  );
  // only origin/HEAD does not count as pushed
  assert.equal(deriveCommitFacts({ refs: ['refs/remotes/origin/HEAD'] }).pushed, false);
  assert.deepEqual(deriveCommitFacts({}), { branch: '', onProtected: false, pushed: false, lanesBehind: [] });
});

test('wipChecks shows only failing checks', () => {
  assert.deepEqual(wipChecks({ testState: 'passed', behind: 0 }), []);
  assert.deepEqual(wipChecks({}), []);
  assert.deepEqual(wipChecks({ testState: 'stale', behind: 12 }).map((c) => c.label), ['Tests stale', '12 behind']);
  assert.deepEqual(wipChecks({ testState: 'stale' }).map((c) => c.tone), ['warn']);
  assert.deepEqual(wipChecks({ testState: 'failed' }).map((c) => c.tone), ['danger']);
});
