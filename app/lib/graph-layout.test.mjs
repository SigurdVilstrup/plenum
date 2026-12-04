import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraphRows } from './graph-live.js';

const ROW = 30;

test('layoutGraphRows spaces commits evenly with no divider gaps', () => {
  const commits = [
    { id: 'a', at: Math.floor(Date.now() / 1000) - 60, isWIP: false, parents: [] },
    { id: 'b', at: Math.floor(Date.now() / 1000) - 86400 * 2, isWIP: false, parents: ['a'] },
  ];
  const { rows, height } = layoutGraphRows(commits);
  assert.equal(rows[0].cy, ROW / 2);
  assert.equal(rows[1].cy - rows[0].cy, ROW);
  assert.equal(height, ROW * 2);
});

test('empty commits still report a row height', () => {
  const { height } = layoutGraphRows([]);
  assert.equal(height, ROW);
});

test('graphColumns: WIP on an up-to-date tip stays straight; diverged base moves it aside', async () => {
  const { graphColumns } = await import('./graph-live.js');
  const wip = { id: 'wip-1', lane: 1, isWIP: true, parents: ['a'] };
  const a = { id: 'a', lane: 0, parents: ['b'] };
  const b = { id: 'b', lane: 0, parents: [] };
  assert.deepEqual(graphColumns([wip, a, b]), [0, 0, 0]);
  // main advanced: m sits on column 0 above the WIP's parent.
  const m = { id: 'm', lane: 0, parents: ['a'] };
  assert.deepEqual(graphColumns([wip, m, a, b]), [1, 0, 0, 0]);
});

test('renderGraph and renderLinearHistory order pills by refPriority', async () => {
  const { renderGraph, renderLinearHistory } = await import('./graph-live.js');
  const makeRoot = () => {
    const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
    return { rowsEl, root: { querySelector: () => rowsEl } };
  };
  const commits = [
    {
      id: 'abc1234',
      parents: [],
      lane: 0,
      subject: 'Release',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [
        { name: 'main', primary: true },
        { name: 'v0.4.15', tag: true },
      ],
    },
  ];
  const pillNames = (html) => [...html.matchAll(/<span class="ref-name">([^<]+)<\/span>/g)].map((m) => m[1]);

  const g1 = makeRoot();
  renderGraph(g1.root, {
    commits,
    currentBranch: 'main',
    refPriority: ['tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
    labelsWidth: 240,
  });
  assert.deepEqual(pillNames(g1.rowsEl.innerHTML), ['v0.4.15', 'main']);

  const g2 = makeRoot();
  renderGraph(g2.root, {
    commits,
    currentBranch: 'main',
    refPriority: ['current', 'tag', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
    labelsWidth: 240,
  });
  assert.deepEqual(pillNames(g2.rowsEl.innerHTML), ['main', 'v0.4.15']);

  const l1 = makeRoot();
  renderLinearHistory(l1.root, {
    commits,
    currentBranch: 'main',
    refPriority: ['tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
  });
  assert.deepEqual(pillNames(l1.rowsEl.innerHTML), ['v0.4.15', 'main']);

  const l2 = makeRoot();
  renderLinearHistory(l2.root, {
    commits,
    currentBranch: 'main',
    refPriority: ['current', 'tag', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
  });
  assert.deepEqual(pillNames(l2.rowsEl.innerHTML), ['main', 'v0.4.15']);
});

test('renderGraph marks short ref pills with ref-short and renderLinearHistory respects labelsWidth', async () => {
  const { renderGraph, renderLinearHistory } = await import('./graph-live.js');
  const makeRoot = () => {
    const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
    return { rowsEl, root: { querySelector: () => rowsEl } };
  };
  const commits = [
    {
      id: 'abc1234',
      parents: [],
      lane: 0,
      subject: 'Tip',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [
        { name: 'master', primary: true },
        { name: 'feat/long-feature-branch-name', worktree: true },
        { name: 'origin/master', remote: true },
      ],
    },
  ];
  const g = makeRoot();
  renderGraph(g.root, {
    commits,
    currentBranch: 'master',
    labelsWidth: 220,
  });
  assert.match(g.rowsEl.innerHTML, /class="ref primary current ref-short"/);
  assert.doesNotMatch(g.rowsEl.innerHTML, /worktree ref-short/);

  const l = makeRoot();
  renderLinearHistory(l.root, {
    commits,
    currentBranch: 'master',
    labelsWidth: 148,
  });
  const shownHtml = l.rowsEl.innerHTML.match(/<span class="labels-pills">([\s\S]*?)<\/span><span class="ref-more">/)?.[1] || '';
  const names = [...shownHtml.matchAll(/<span class="ref-name">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(names, ['master']);
  assert.match(l.rowsEl.innerHTML, /\+2/);
});
