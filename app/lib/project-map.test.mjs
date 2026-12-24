import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectMapModel } from './project-map.js';

const lane = (path, extra = {}) => ({ path, name: extra.branch || path, branch: extra.branch, readiness: 'unmerged', ...extra });
const board = (root, lanes) => ({
  lanes: [lane(root, { readiness: 'protected', head: 'abc' }), ...lanes],
  commits: [{ id: 'wip', isWIP: true }, { id: 'lane1', parents: ['abc'] }, { id: 'abc', parents: ['old'] }, { id: 'old', parents: [] }, { id: 'side', parents: ['old'] }],
});

test('a lane spans the repos that hold its worktree folder, sorted by what needs you', () => {
  const repos = ['/p/app', '/p/site', '/p/team'];
  const boards = {
    '/p/app': board('/p/app', [lane('/p/app/.worktrees/invites', { branch: 'feat/invites' }), lane('/p/app/.worktrees/tidy', { branch: 'fix/tidy' })]),
    '/p/team': board('/p/team', [
      lane('/p/team/.worktrees/invites', { branch: 'feat/invites', readiness: 'safe' }),
      lane('/p/team/.worktrees/boom', { branch: 'fix/boom', runnable: true, state: 'failed' }),
    ]),
  };
  const { cols, lanes } = projectMapModel(repos, boards);
  assert.deepEqual(cols.map((c) => c.name), ['app', 'site', 'team']);
  assert.equal(cols[0].last.id, 'abc');
  assert.deepEqual(cols[0].history.map((c) => c.id), ['abc', 'old']);
  assert.equal(cols[1].board, null);
  // tidy has no commits of its own (head unknown here); give one a real fork point.
  const forks = projectMapModel(['/p/x'], { '/p/x': board('/p/x', [lane('/p/x/.worktrees/a', { head: 'lane1' }), lane('/p/x/.worktrees/b', { head: 'side' })]) }).cols[0].forks;
  assert.deepEqual(forks.map((f) => [f.at, f.own]), [[0, 1], [1, 1]]);
  assert.deepEqual(lanes.map((l) => [l.folder, l.status, l.from, l.to]), [
    ['boom', 'failed', 2, 2],
    ['invites', 'half', 0, 2],
    ['tidy', 'idle', 0, 0],
  ]);
  assert.deepEqual(lanes[1].halves.map((h) => h.repo), ['/p/app', '/p/team']);
});

test('a spanning lane graph interleaves repos newest first and keeps each repo in its own columns', async () => {
  const { mergeRepoHistories } = await import('./project-map.js');
  const own = [{ id: 'w', isWIP: true, lane: 0 }, { id: 'a2', at: 5, lane: 0 }, { id: 'a1', at: 1, lane: 1 }];
  const other = [{ id: 'w2', isWIP: true, lane: 0 }, { id: 'b2', at: 9, lane: 0 }, { id: 'b1', at: 3, lane: 0 }];
  const out = mergeRepoHistories([{ commits: own }, { commits: other, tag: { name: 'api' } }]);
  assert.deepEqual(out.map((c) => c.id), ['w', 'b2', 'a2', 'b1', 'a1']);
  assert.deepEqual(out.map((c) => c.lane), [0, 2, 0, 2, 1]);
  assert.equal(out[1].repoTag.name, 'api');
  assert.equal(out[2].repoTag, undefined);
  assert.equal(mergeRepoHistories([{ commits: own }]), own);
});
