import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraphRows, laneX, edgePath } from './graph-live.js';

const ROW = 30;

test('laneX keeps columns beyond 4 distinct (no clamp onto the last visible slot)', () => {
  assert.equal(laneX(0), 14);
  assert.equal(laneX(4), 110);
  assert.equal(laneX(5), 134);
  assert.equal(laneX(6), 158);
  assert.notEqual(laneX(4), laneX(5));
});

test('edgePath turns on the child side of the parent (never past the tip into the header)', () => {
  // Same column: straight vertical either way.
  assert.equal(edgePath(14, 15, 14, 75), 'M14 15 V75');
  assert.equal(edgePath(14, 75, 14, 15), 'M14 75 V15');

  // Usual: child above parent → turn one row above the parent.
  assert.equal(
    edgePath(38, 15, 14, 75),
    'M38 15 V45 C38 63, 14 57, 14 75',
  );

  // After rebase/date-order: parent above child → turn one row *below* the parent.
  // Old bug used yTurn = py - ROW (= -15) and drew dashed lines into the header.
  const up = edgePath(38, 75, 14, 15);
  assert.equal(up, 'M38 75 V45 C38 27, 14 33, 14 15');
  assert.doesNotMatch(up, /V-/); // never turn above y=0 into the header
});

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

test('renderGraph does not draw elbow edges above the first row when a parent sits above its child', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
  const root = { querySelector: () => rowsEl };
  // Newest-first date-order after rebase: main tip first, then an older unpushed
  // side tip whose parent is that main tip (parent index < child index).
  renderGraph(root, {
    commits: [
      {
        id: 'mainTip',
        lane: 0,
        parents: ['base'],
        subject: 'main tip',
        author: 'Ada',
        email: 'a@a',
        when: '1m',
        refs: [{ name: 'main', primary: true }],
        isTip: true,
      },
      {
        id: 'sideTip',
        lane: 1,
        parents: ['mainTip'],
        subject: 'rebased side tip',
        author: 'Ada',
        email: 'a@a',
        when: '2m',
        refs: [{ name: 'feat/side', worktree: true }],
        isTip: true,
        unpushed: true,
      },
      {
        id: 'base',
        lane: 0,
        parents: [],
        subject: 'base',
        author: 'Ada',
        email: 'a@a',
        when: '3m',
        refs: [],
      },
    ],
    selectedLane: 1,
    currentHead: 'sideTip',
    currentBranch: 'feat/side',
    labelsWidth: 220,
  });
  const html = rowsEl.innerHTML;
  // Elbow from side → main turns at y=45 (between them), never at y=-15.
  assert.match(html, /d="M38 45 V45 C38 27, 14 33, 14 15"/);
  assert.doesNotMatch(html, /V-15/);
  assert.doesNotMatch(html, /d="[^"]*V-\d/);
});

test('renderGraph paints high graph columns at their own x instead of stacking on column 4', async () => {
  const { renderGraph } = await import('./graph-live.js');
  const rowsEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
  const root = {
    querySelector: () => rowsEl,
    // Wide enough that columns 4 and 5 both fit in the canvas.
    style: { getPropertyValue: (k) => (k === '--graph-svg-w' ? '200px' : '') },
  };
  // Fake getComputedStyle for graphSvgWidth(root).
  const prev = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: (k) => (k === '--graph-svg-w' ? '200px' : '') });
  try {
    renderGraph(root, {
      commits: [
        {
          id: 'side5',
          lane: 5,
          parents: ['base'],
          subject: 'side tip',
          author: 'Ada',
          email: 'a@a',
          when: '1m',
          refs: [{ name: 'feat/wide', worktree: true }],
          isTip: true,
        },
        {
          id: 'side4',
          lane: 4,
          parents: ['base'],
          subject: 'other tip',
          author: 'Ada',
          email: 'a@a',
          when: '1m',
          refs: [{ name: 'feat/edge', worktree: true }],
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
          refs: [{ name: 'main', primary: true }],
          isTip: true,
        },
      ],
      selectedLane: 0,
      labelsWidth: 220,
    });
  } finally {
    globalThis.getComputedStyle = prev;
  }
  // Distinct node x for columns 4 and 5 — previously both clamped to 110.
  assert.match(rowsEl.innerHTML, /cx="110"/);
  assert.match(rowsEl.innerHTML, /cx="134"/);
  assert.match(rowsEl.innerHTML, /stroke="var\(--lane-0\)"/); // lane 5 wraps onto --lane-0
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

test('patchGraphLaneSelection updates classes, labels, SVG, and WIP in place while preserving commit rows', async () => {
  const { renderGraph, patchGraphLaneSelection } = await import('./graph-live.js');

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      toggle(cls, force) {
        const on = force === undefined ? !set.has(cls) : Boolean(force);
        if (on) set.add(cls);
        else set.delete(cls);
        return on;
      },
      contains(cls) { return set.has(cls); },
      toString() { return [...set].join(' '); },
    };
  }

  function makeStyle() {
    const map = new Map();
    return {
      setProperty(k, v) { map.set(k, String(v)); },
      removeProperty(k) { map.delete(k); },
      getPropertyValue(k) { return map.get(k) || ''; },
    };
  }

  function makeMockRows(commits) {
    const svg = {
      attrs: {},
      children: [{ innerHTML: '' }, { innerHTML: '' }],
      setAttribute(k, v) { this.attrs[k] = v; },
      insertAdjacentHTML(pos, html) {
        if (pos === 'afterend') rowsEl._insertedWipHTML = html;
      },
    };
    let wipNode = null;
    const commitNodes = commits.filter((c) => !c.isWIP).map((c) => {
      const labelsEl = { innerHTML: '', dataset: {} };
      const whenEl = {
        textContent: String(c.when ?? ''),
        attrs: {},
        getAttribute(k) { return this.attrs[k] ?? null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
      };
      return {
        dataset: { commit: c.id, hasRefs: c.refs?.length ? '1' : '' },
        classList: makeClassList(c.lane === 0 ? ['row', 'clickable', 'selected-lane'] : ['row', 'clickable', 'dim']),
        style: makeStyle(),
        querySelector(sel) {
          if (sel === '[data-col="labels"]') return labelsEl;
          if (sel === '[data-col="when"]') return whenEl;
          return null;
        },
      };
    });
    const makeWipNode = (lane, count = 1) => {
      const countEl = { textContent: String(count) };
      const filesEl = { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };
      const node = {
        dataset: { wipLane: String(lane) },
        classList: makeClassList(['row', 'wip']),
        style: makeStyle(),
        querySelector(sel) {
          if (sel === '.wip-count') return countEl;
          if (sel === '.wip-files') return filesEl;
          return null;
        },
        remove() { wipNode = null; },
      };
      return node;
    };
    const rowsEl = {
      scrollTop: 42,
      dataset: {
        colsSig: 'labels,graph,author,commit,when',
        labelsWidth: '220',
        gravatar: '1',
        historyHasMore: '0',
      },
      set _insertedWipHTML(html) {
        const m = /data-wip-lane="(\d+)"/.exec(html);
        const cnt = /class="wip-count mono">(\d+)</.exec(html);
        wipNode = makeWipNode(m ? m[1] : '0', cnt ? Number(cnt[1]) : 0);
      },
      querySelector(sel) {
        if (sel === ':scope > svg') return svg;
        if (sel === '.row.wip') return wipNode;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.row[data-commit]') return commitNodes;
        return [];
      },
      insertAdjacentHTML(pos, html) {
        if (pos === 'afterbegin') this._insertedWipHTML = html;
      },
    };
    return {
      rowsEl,
      svg,
      commitNodes,
      getWip: () => wipNode,
      root: {
        clientWidth: 960,
        querySelector(sel) { return sel === '.rows' ? rowsEl : null; },
      },
    };
  }

  const baseCommits = [
    {
      id: 'feat1',
      parents: ['main0'],
      lane: 1,
      subject: 'Feature tip',
      author: 'Ada',
      email: 'ada@example.com',
      when: '1m',
      refs: [{ name: 'feat/snappy', worktree: true }],
    },
    {
      id: 'main0',
      parents: [],
      lane: 0,
      subject: 'Base',
      author: 'Ada',
      email: 'ada@example.com',
      when: '2m',
      refs: [{ name: 'main', primary: true }],
    },
  ];

  // Confirm renderGraph records matching dataset keys cleanly on a simple root.
  const seeded = { rowsEl: { innerHTML: '', scrollTop: 0, dataset: {}, querySelectorAll: () => [] } };
  renderGraph(
    { querySelector: () => seeded.rowsEl },
    { commits: baseCommits, selectedLane: 0, currentBranch: 'main', currentHead: 'main0', labelsWidth: 220 },
  );
  assert.equal(seeded.rowsEl.dataset.colsSig, 'labels,graph,author,commit,when');
  assert.equal(seeded.rowsEl.dataset.labelsWidth, '220');
  assert.match(seeded.rowsEl.innerHTML, /data-commit="feat1" data-has-refs="1"/);

  // Now exercise patchGraphLaneSelection across lane switches + WIP changes.
  const dom = makeMockRows(baseCommits);
  const featNodeBefore = dom.commitNodes[0];
  const mainNodeBefore = dom.commitNodes[1];

  const r1 = patchGraphLaneSelection(dom.root, {
    commits: baseCommits,
    selectedLane: 1,
    selectedCommit: 'feat1',
    currentBranch: 'feat/snappy',
    currentHead: 'feat1',
    labelsWidth: 220,
  });
  assert.deepEqual(r1, { patched: true, wipChanged: false });
  assert.equal(dom.commitNodes[0], featNodeBefore);
  assert.equal(dom.commitNodes[1], mainNodeBefore);
  assert.ok(dom.commitNodes[0].classList.contains('selected-lane'));
  assert.ok(dom.commitNodes[0].classList.contains('active-commit'));
  assert.ok(dom.commitNodes[0].classList.contains('current-tip'));
  assert.ok(dom.commitNodes[1].classList.contains('dim'));
  assert.match(dom.commitNodes[0].querySelector('[data-col="labels"]').innerHTML, /class="ref worktree current"/);
  assert.match(dom.svg.children[1].innerHTML, /tip-ring/);

  // Insert a WIP row via fast-path patch while preserving existing commit nodes.
  const wipCommit = {
    id: 'wip-1',
    isWIP: true,
    lane: 1,
    laneName: 'snappy',
    dirtyCount: 3,
    parents: ['feat1'],
  };
  const r2 = patchGraphLaneSelection(dom.root, {
    commits: [wipCommit, ...baseCommits],
    selectedLane: 1,
    selectedCommit: 'wip-1',
    currentBranch: 'feat/snappy',
    currentHead: 'feat1',
    labelsWidth: 220,
  });
  assert.deepEqual(r2, { patched: true, wipChanged: true });
  assert.equal(dom.getWip()?.dataset.wipLane, '1');
  assert.equal(dom.getWip()?.querySelector('.wip-count').textContent, '3');

  // Updating WIP count in place does not recreate WIP node or report wipChanged, and refreshes title + when + cleared refs.
  const wipBefore = dom.getWip();
  const commitsClearedRefs = [
    { ...wipCommit, dirtyCount: 1 },
    { ...baseCommits[0], refs: [], when: '5m' },
    { ...baseCommits[1], when: '6m' },
  ];
  const r3 = patchGraphLaneSelection(dom.root, {
    commits: commitsClearedRefs,
    selectedLane: 1,
    selectedCommit: 'wip-1',
    currentBranch: 'feat/snappy',
    currentHead: 'feat1',
    labelsWidth: 220,
  });
  assert.deepEqual(r3, { patched: true, wipChanged: false });
  assert.equal(dom.getWip(), wipBefore);
  assert.equal(dom.getWip()?.querySelector('.wip-count').textContent, '1');
  assert.equal(dom.getWip()?.querySelector('.wip-files').attrs.title, '1 file');
  assert.equal(dom.commitNodes[0].dataset.hasRefs, '');
  assert.doesNotMatch(dom.commitNodes[0].querySelector('[data-col="labels"]').innerHTML, /class="ref/);
  assert.equal(dom.commitNodes[0].querySelector('[data-col="when"]').textContent, '5m');

  // Structural changes (columns, labelsWidth, or commit list mismatch) bail out cleanly.
  assert.deepEqual(
    patchGraphLaneSelection(dom.root, {
      commits: baseCommits,
      selectedLane: 0,
      labelsWidth: 260,
    }),
    { patched: false, wipChanged: false },
  );
  assert.deepEqual(
    patchGraphLaneSelection(dom.root, {
      commits: [baseCommits[1]],
      selectedLane: 0,
      labelsWidth: 220,
    }),
    { patched: false, wipChanged: false },
  );
});
