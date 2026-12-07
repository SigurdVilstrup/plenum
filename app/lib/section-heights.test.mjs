import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTION_HEIGHT_DEFAULTS,
  SECTION_HEIGHTS_KEY,
  SECTION_HEIGHT_MIN,
  SECTION_HEIGHT_MAX,
  clampSectionHeight,
  normalizeSectionHeights,
  readSectionHeights,
  writeSectionHeights,
  applySectionHeights,
  fitHeightsToBudget,
  allocateOpenHeights,
  maxHeightForKey,
  measureOpenBodyBudget,
  resizeSectionHeights,
  openSectionKeys,
  sectionHeightDefaults,
  LANES_TREE_HEIGHT,
} from './section-heights.js';

test('clampSectionHeight respects min/max', () => {
  assert.equal(clampSectionHeight(10), SECTION_HEIGHT_MIN);
  assert.equal(clampSectionHeight(SECTION_HEIGHT_MAX + 1), SECTION_HEIGHT_MAX);
  assert.equal(clampSectionHeight(120), 120);
  assert.equal(clampSectionHeight(2400), 2400); // #161 tall windows: past the old 600 cap
  assert.equal(clampSectionHeight('nope'), SECTION_HEIGHT_DEFAULTS.lanes);
});

test('normalizeSectionHeights fills defaults and clamps', () => {
  assert.deepEqual(normalizeSectionHeights(null), { ...SECTION_HEIGHT_DEFAULTS });
  assert.deepEqual(normalizeSectionHeights({ lanes: 40, local: 240, remote: SECTION_HEIGHT_MAX + 50 }), {
    ...SECTION_HEIGHT_DEFAULTS,
    lanes: SECTION_HEIGHT_MIN,
    local: 240,
    remote: SECTION_HEIGHT_MAX,
  });
});

test('read/write round-trip through storage', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, v); },
  };
  const saved = writeSectionHeights({ lanes: 80, local: 300 }, storage);
  assert.equal(saved.lanes, 80);
  assert.equal(saved.local, 300);
  assert.equal(JSON.parse(store.get(SECTION_HEIGHTS_KEY)).lanes, 80);
  assert.deepEqual(readSectionHeights(storage).local, 300);
});

test('corrupt storage falls back to defaults', () => {
  const storage = {
    getItem: () => '{not json',
    setItem: () => {},
  };
  assert.deepEqual(readSectionHeights(storage), { ...SECTION_HEIGHT_DEFAULTS });
});

function mockSectionNode(key, { hidden = false, style = {} } = {}) {
  const classes = new Set();
  const section = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
  };
  return {
    dataset: { section: key },
    style: { ...style },
    hasAttribute: (name) => name === 'hidden' && hidden,
    closest: (sel) => (sel === '.section-accordion' ? section : null),
    _section: section,
  };
}

test('applySectionHeights sets height and max-height on non-fill siblings and marks fill section', () => {
  const lanes = mockSectionNode('lanes');
  const local = mockSectionNode('local');
  const root = { querySelectorAll: () => [lanes, local] };
  applySectionHeights(root, { lanes: 96, local: 220 }, { openKeys: ['lanes', 'local'] });
  assert.equal(lanes.style.height, '96px');
  assert.equal(lanes.style.maxHeight, '96px');
  assert.equal(lanes._section.classList.contains('is-fill'), false);
  assert.equal(local.style.height, '');
  assert.equal(local.style.maxHeight, '');
  assert.equal(local._section.classList.contains('is-fill'), true);
});

test('applySectionHeights clears hidden bodies, marks Local fill, and caps Remote when a sibling is open', () => {
  const hiddenRemote = mockSectionNode('remote', {
    hidden: true,
    style: { height: '160px', maxHeight: '160px' },
  });
  hiddenRemote._section.classList.add('is-fill');
  const local = mockSectionNode('local');
  const openRemote = mockSectionNode('remote');
  // First node simulates a collapsed Remote still in the DOM; third is open Remote with Local.
  const root = { querySelectorAll: () => [hiddenRemote, local, openRemote] };
  applySectionHeights(root, { local: 200, remote: 160 }, { openKeys: ['local', 'remote'] });
  assert.equal(hiddenRemote.style.height, '');
  assert.equal(hiddenRemote.style.maxHeight, '');
  assert.equal(hiddenRemote._section.classList.contains('is-fill'), false);
  assert.equal(local.style.height, '');
  assert.equal(local.style.maxHeight, '');
  assert.equal(local._section.classList.contains('is-fill'), true);
  assert.equal(openRemote.style.maxHeight, '160px');
  assert.equal(openRemote.style.height, ''); // #186 content-sized when sibling open
  assert.equal(openRemote._section.classList.contains('is-fill'), false);
});

test('applySectionHeights lets solo Remote fill the rail', () => {
  const remote = mockSectionNode('remote');
  const root = { querySelectorAll: () => [remote] };
  applySectionHeights(root, { remote: 300 }, { openKeys: ['remote'] });
  assert.equal(remote.style.height, '');
  assert.equal(remote.style.maxHeight, '');
  assert.equal(remote._section.classList.contains('is-fill'), true);
});

test('fitHeightsToBudget shrinks proportionally and floors at min', () => {
  const fitted = fitHeightsToBudget(
    { lanes: 200, worktrees: 200, local: 200, remote: 200 },
    ['lanes', 'local'],
    200,
  );
  assert.equal(fitted.lanes + fitted.local, 200);
  assert.ok(fitted.lanes >= SECTION_HEIGHT_MIN);
  assert.ok(fitted.local >= SECTION_HEIGHT_MIN);
});

test('allocateOpenHeights gives leftover to the last open section', () => {
  const allocated = allocateOpenHeights(
    { lanes: 100, local: 100, remote: 100 },
    ['lanes', 'local'],
    400,
  );
  assert.equal(allocated.lanes, 100);
  assert.equal(allocated.local, 300); // last open absorbs leftover
  assert.equal(allocated.lanes + allocated.local, 400);
});

test('allocateOpenHeights prefers Local over Remote for leftover (#186)', () => {
  const allocated = allocateOpenHeights(
    { lanes: 100, local: 100, remote: 100 },
    ['local', 'remote'],
    400,
  );
  assert.equal(allocated.remote, 100);
  assert.equal(allocated.local, 300);
  assert.equal(allocated.local + allocated.remote, 400);
});

test('allocateOpenHeights shrinks when prefs exceed budget', () => {
  const allocated = allocateOpenHeights(
    { lanes: 200, local: 200 },
    ['lanes', 'local'],
    200,
  );
  assert.equal(allocated.lanes + allocated.local, 200);
});

test('maxHeightForKey allows stealing down to sibling mins', () => {
  assert.equal(
    maxHeightForKey({ lanes: 120, local: 200 }, 'local', ['lanes', 'local'], 400),
    400 - SECTION_HEIGHT_MIN,
  );
});

test('resizeSectionHeights grows one and shrinks siblings to fit', () => {
  const next = resizeSectionHeights(
    { lanes: 120, worktrees: 120, local: 200, remote: 160 },
    'local',
    300,
    ['lanes', 'worktrees', 'local'],
    500,
  );
  assert.equal(next.local, 300);
  assert.equal(next.lanes + next.worktrees + next.local, 500);
  assert.ok(next.lanes >= SECTION_HEIGHT_MIN);
  assert.ok(next.worktrees >= SECTION_HEIGHT_MIN);
});

test('resizeSectionHeights can shrink the dragged section', () => {
  const next = resizeSectionHeights(
    { lanes: 120, local: 280 },
    'local',
    100,
    ['lanes', 'local'],
    400,
  );
  assert.equal(next.local, 100);
  assert.equal(next.lanes + next.local, 400); // sibling absorbs freed space
});

test('measureOpenBodyBudget subtracts section chrome (padding, hairlines, zero-net resize handles)', () => {
  const header = { offsetHeight: 28, hasAttribute: () => false };
  const resizeHandle = { offsetHeight: 6, hasAttribute: () => false }; // -3px/+3px margins = 0 net height in section.offsetHeight
  const body = {
    offsetHeight: 200,
    hasAttribute: (n) => n === 'data-section',
  };
  const searchChild = { offsetHeight: 22, hasAttribute: () => false };
  const scroll = {
    clientHeight: 500,
    children: [
      { offsetHeight: 28, children: [searchChild] }, // includes 6px vertical padding
      { offsetHeight: 229, children: [header, body, resizeHandle] }, // 1px border + 28px header + 200px body + 0px resize
      { offsetHeight: 29, children: [header] }, // 1px border + 28px header
    ],
  };
  assert.equal(measureOpenBodyBudget(scroll), 500 - (28 + 29 + 29));
});

test('measureOpenBodyBudget uses getBoundingClientRect subpixel heights when available', () => {
  const body = {
    offsetHeight: 100,
    getBoundingClientRect: () => ({ height: 100.4 }),
    hasAttribute: (n) => n === 'data-section',
  };
  const scroll = {
    clientHeight: 400,
    getBoundingClientRect: () => ({ height: 400.2 }),
    children: [
      { offsetHeight: 28, getBoundingClientRect: () => ({ height: 28.5 }), children: [] },
      { offsetHeight: 129, getBoundingClientRect: () => ({ height: 129.4 }), children: [body] },
      { offsetHeight: 29, getBoundingClientRect: () => ({ height: 29 }), children: [] },
    ],
  };
  // 400.2 - (28.5 + (129.4 - 100.4) + 29) = 400.2 - 86.5 = 313.7 -> floor = 313
  assert.equal(measureOpenBodyBudget(scroll), 313);
});

test('openSectionKeys lists visible data-section keys', () => {
  const root = {
    querySelectorAll: (sel) => {
      assert.equal(sel, '[data-section]:not([hidden])');
      return [{ dataset: { section: 'local' } }];
    },
  };
  assert.deepEqual(openSectionKeys(root), ['local']);
});

test('board tree default: Lanes starts taller, a saved Lanes height still wins', () => {
  const mk = (raw) => ({ getItem: () => (raw == null ? null : JSON.stringify(raw)), setItem: () => {} });
  const tree = sectionHeightDefaults({ tree: true });
  assert.equal(tree.lanes, LANES_TREE_HEIGHT);
  assert.ok(LANES_TREE_HEIGHT >= 6 * 45, 'room for about six two-line rows');
  assert.deepEqual(sectionHeightDefaults({ tree: false }), { ...SECTION_HEIGHT_DEFAULTS });
  assert.equal(readSectionHeights(mk(null), tree).lanes, LANES_TREE_HEIGHT);
  assert.equal(readSectionHeights(mk({ local: 240 }), tree).lanes, LANES_TREE_HEIGHT);
  assert.equal(readSectionHeights(mk({ lanes: 140 }), tree).lanes, 140);
  assert.equal(readSectionHeights(mk(null)).lanes, SECTION_HEIGHT_DEFAULTS.lanes, 'legacy default unchanged');
});
