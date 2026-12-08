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

test('renderGraph draws a warning-coloured dashed WIP stem to its parent', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
  const root = { querySelector: () => rowsEl };
  renderGraph(root, {
    commits: [
      { id: 'wip-1', lane: 1, isWIP: true, parents: ['feat'], dirtyCount: 2 },
      {
        id: 'feat',
        lane: 1,
        parents: ['base'],
        subject: 'feat tip',
        author: 'Ada',
        email: 'a@a',
        when: '1m',
        refs: [{ name: 'feat/x', worktree: true }],
        isTip: true,
      },
      {
        id: 'base',
        lane: 0,
        parents: [],
        subject: 'base',
        author: 'Ada',
        email: 'a@a',
        when: '2m',
        refs: [],
      },
    ],
    selectedLane: 1,
    currentHead: 'feat',
    currentBranch: 'feat/x',
  });
  assert.match(
    rowsEl.innerHTML,
    /stroke="color-mix\(in srgb, var\(--warning\) 65%, var\(--ink-muted\)\)" stroke-dasharray="3 3"/,
  );
  assert.match(rowsEl.innerHTML, /d="M38 15 V45"/);
});

test('renderGraph keeps a dashed WIP stem when the parent HEAD is outside the window', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
  const root = { querySelector: () => rowsEl };
  renderGraph(root, {
    commits: [
      { id: 'wip-2', lane: 2, isWIP: true, parents: ['missing-head'], dirtyCount: 1 },
      {
        id: 'other',
        lane: 0,
        parents: [],
        subject: 'other tip',
        author: 'Ada',
        email: 'a@a',
        when: '1m',
        refs: [{ name: 'main', primary: true }],
        isTip: true,
      },
    ],
    selectedLane: 2,
    historyHasMore: false,
  });
  assert.match(
    rowsEl.innerHTML,
    /class="edge" d="M62 15 V45" stroke="color-mix\(in srgb, var\(--warning\) 65%, var\(--ink-muted\)\)" stroke-dasharray="3 3"/,
  );
  assert.match(rowsEl.innerHTML, /class="node wip"/);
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

test('renderGraph highlights current HEAD with lit ref-stub, double-ring target node, and no run-dot', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const makeRoot = () => {
    const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
    return { rowsEl, root: { querySelector: () => rowsEl } };
  };
  const commits = [
    {
      id: 'mainsha1',
      parents: ['featsha2'],
      lane: 0,
      subject: 'Main ahead',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [{ name: 'main', primary: true }],
    },
    {
      id: 'featsha2',
      parents: ['basesha3'],
      lane: 0,
      subject: 'Feature merge HEAD',
      author: 'Sigurd',
      email: 's@example.com',
      when: '2m',
      isMerge: true,
      refs: [{ name: 'plan/wrapped', worktree: true }],
    },
    {
      id: 'basesha3',
      parents: [],
      lane: 0,
      subject: 'Base',
      author: 'Ada',
      email: 'ada@example.com',
      when: '3m',
      refs: [],
    },
  ];
  const g = makeRoot();
  // selectedLane = 2 differs from c.lane = 0; HEAD must still stay un-dimmed with target ring.
  renderGraph(g.root, {
    commits,
    selectedLane: 2,
    currentBranch: 'plan/wrapped',
    currentHead: 'featsha2',
    labelsWidth: 220,
  });
  const html = g.rowsEl.innerHTML;
  assert.doesNotMatch(html, /run-dot/);
  assert.match(html, /<path class="edge ref-stub current-tip" d="M0 45 H14" stroke="var\(--primary\)" stroke-width="2"\/>/);
  assert.match(html, /<circle class="node tip-ring" cx="14" cy="45" r="8" fill="var\(--canvas\)" stroke="var\(--primary\)"/);
  assert.match(html, /<circle class="node tip current-tip" cx="14" cy="45" r="5\.5" fill="var\(--primary\)"/);
  assert.match(html, /class="row clickable dim current-tip"[^>]*data-commit="featsha2"/);
  assert.doesNotMatch(html, /class="row clickable[^"]*current-tip"[^>]*data-commit="mainsha1"/);
});

test('renderGraph handles detached HEAD without dangling ref-stub and skips ref-stub when Graph precedes Branch/Tag', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const makeRoot = () => {
    const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
    return { rowsEl, root: { querySelector: () => rowsEl } };
  };
  const commits = [
    {
      id: 'det1234',
      parents: [],
      lane: 0,
      subject: 'Detached work',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [],
    },
  ];
  const g = makeRoot();
  renderGraph(g.root, {
    commits,
    selectedLane: 1,
    currentBranch: null,
    currentHead: 'det1234',
    labelsWidth: 200,
  });
  assert.match(g.rowsEl.innerHTML, /class="row clickable dim current-tip"[^>]*data-commit="det1234"/);
  assert.match(g.rowsEl.innerHTML, /<circle class="node tip-ring"/);
  assert.doesNotMatch(g.rowsEl.innerHTML, /ref-stub/);

  const gReordered = makeRoot();
  renderGraph(gReordered.root, {
    commits: [{ ...commits[0], refs: [{ name: 'main', primary: true }] }],
    selectedLane: 0,
    currentBranch: 'main',
    currentHead: 'det1234',
    labelsWidth: 200,
    columns: [
      { id: 'graph', visible: true },
      { id: 'labels', visible: true },
      { id: 'author', visible: true },
      { id: 'commit', visible: true },
      { id: 'when', visible: true },
    ],
  });
  assert.doesNotMatch(gReordered.rowsEl.innerHTML, /ref-stub/);
});

test('renderLinearHistory marks only matching HEAD with target ring and keeps non-HEAD tip standard', async () => {
  const { renderLinearHistory } = await import('./graph-live.js');
  const makeRoot = () => {
    const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
    return { rowsEl, root: { querySelector: () => rowsEl } };
  };
  const commits = [
    {
      id: 'other1',
      parents: ['cur2'],
      lane: 0,
      subject: 'Other tip',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [{ name: 'feat/other', worktree: true }],
    },
    {
      id: 'cur2',
      parents: [],
      lane: 0,
      subject: 'Current HEAD',
      author: 'Sigurd',
      email: 's@example.com',
      when: '2m',
      refs: [{ name: 'plan/wrapped', worktree: true }],
    },
  ];
  const l = makeRoot();
  renderLinearHistory(l.root, {
    commits,
    currentBranch: 'plan/wrapped',
    currentHead: 'cur2',
    labelsWidth: 220,
  });
  assert.doesNotMatch(l.rowsEl.innerHTML, /run-dot/);
  assert.match(l.rowsEl.innerHTML, /<circle class="node tip" cx="14" cy="15"/);
  assert.match(l.rowsEl.innerHTML, /<circle class="node tip-ring" cx="14" cy="45"/);
  assert.match(l.rowsEl.innerHTML, /<path class="edge ref-stub current-tip" d="M0 45 H14"/);
  assert.match(l.rowsEl.innerHTML, /class="row clickable selected-lane current-tip"[^>]*data-overview-commit="cur2"/);

  const lOther = makeRoot();
  renderLinearHistory(lOther.root, {
    commits: [commits[0]],
    currentBranch: 'plan/wrapped',
    currentHead: 'cur2',
    labelsWidth: 220,
  });
  assert.doesNotMatch(lOther.rowsEl.innerHTML, /tip-ring/);
  assert.doesNotMatch(lOther.rowsEl.innerHTML, /current-tip/);
});
