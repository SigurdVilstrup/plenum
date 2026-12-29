import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPrefs, setPrefs, defaultPrefs } from './prefs.mjs';

test('getPrefs returns defaults when missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.deepEqual(getPrefs(dir), defaultPrefs());
});

test('setPrefs merges and persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  setPrefs({ theme: 'dark', zoom: 1.1 }, dir);
  const p = getPrefs(dir);
  assert.equal(p.theme, 'dark');
  assert.equal(p.zoom, 1.1);
  assert.equal(p.fontPack, 'system');
  assert.equal(p.chroma, 'muted');
  assert.equal(p.gravatar, true);
  assert.equal(p.tabFavicons, true);
  assert.equal('accent' in p, false);
  assert.equal('lightPalette' in p, false);
});

test('setPrefs accepts chroma', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(setPrefs({ chroma: 'vibrant' }, dir).chroma, 'vibrant');
  assert.equal(getPrefs(dir).chroma, 'vibrant');
  assert.equal(setPrefs({ chroma: 'neon' }, dir).chroma, 'vibrant');
  // #108 looks
  for (const look of ['arcade', 'fairytale', 'studio', 'retro', 'bricks']) assert.equal(setPrefs({ chroma: look }, dir).chroma, look);
});

test('getPrefs strips retired accent, lightPalette, and openLaneInEditor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({
    version: 1,
    accent: 'teal',
    lightPalette: 'neutral',
    openLaneInEditor: true,
    theme: 'light',
  }));
  const p = getPrefs(dir);
  assert.equal(p.theme, 'light');
  assert.equal(p.chroma, 'muted');
  assert.equal('accent' in p, false);
  assert.equal('lightPalette' in p, false);
  assert.equal('openLaneInEditor' in p, false);
});

test('setPrefs toggles gravatar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(setPrefs({ gravatar: false }, dir).gravatar, false);
  assert.equal(setPrefs({ gravatar: true }, dir).gravatar, true);
});

test('setPrefs toggles tabFavicons', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(setPrefs({ tabFavicons: false }, dir).tabFavicons, false);
  assert.equal(setPrefs({ tabFavicons: true }, dir).tabFavicons, true);
});

test('setPrefs accepts statsFame mine|all', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).statsFame, 'mine');
  assert.equal(setPrefs({ statsFame: 'all' }, dir).statsFame, 'all');
  assert.equal(setPrefs({ statsFame: 'nope' }, dir).statsFame, 'all');
});

test('forcePushMode defaults to lease and sanitizes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).forcePushMode, 'lease');
  assert.equal(setPrefs({ forcePushMode: 'force' }, dir).forcePushMode, 'force');
  assert.equal(setPrefs({ forcePushMode: 'nope' }, dir).forcePushMode, 'force');
  assert.equal(setPrefs({ forcePushMode: 'lease' }, dir).forcePushMode, 'lease');
});

test('statsFameCategories defaults to five and sanitizes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.deepEqual(getPrefs(dir).statsFameCategories, ['ai', 'lines', 'biggest', 'fav', 'streak']);
  const p = setPrefs({ statsFameCategories: ['night', 'nope', 'night', 'file'] }, dir);
  assert.deepEqual(p.statsFameCategories, ['night', 'file']);
  assert.deepEqual(setPrefs({ statsFameCategories: [] }, dir).statsFameCategories, ['ai', 'lines', 'biggest', 'fav', 'streak']);
});

test('setPrefs clamps warmTabTtlMs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(setPrefs({ warmTabTtlMs: 1000 }, dir).warmTabTtlMs, 30_000);
  assert.equal(setPrefs({ warmTabTtlMs: 999_999 }, dir).warmTabTtlMs, 600_000);
  assert.equal(setPrefs({ warmTabTtlMs: 180_000 }, dir).warmTabTtlMs, 180_000);
});

test('setPrefs clamps zoom', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(setPrefs({ zoom: 3 }, dir).zoom, 1.25);
  assert.equal(setPrefs({ zoom: 0.1 }, dir).zoom, 0.8);
});

test('setPrefs drops unknown keys, bad enums and relative paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const p = setPrefs({ evil: 1, theme: 'neon', editor: 'zed', editorPath: 'rel/bin', cloneDefaultPath: '~/Dev', terminalPath: '' }, dir);
  assert.equal('evil' in p, false);
  assert.equal(p.theme, 'system');
  assert.equal(p.editor, 'zed');
  assert.equal(p.editorPath, '');
  assert.equal(p.cloneDefaultPath, '~/Dev');
});

test('setPrefs accepts diff and merge tool enums', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const p = setPrefs({ diffTool: 'vscode', mergeTool: 'opendiff' }, dir);
  assert.equal(p.diffTool, 'vscode');
  assert.equal(p.mergeTool, 'opendiff');
  assert.equal(setPrefs({ diffTool: 'beyondcompare' }, dir).diffTool, 'vscode');
  assert.equal(setPrefs({ mergeTool: 'kaleidoscope' }, dir).mergeTool, 'opendiff');
});

test('setPrefs stores tourDone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).tourDone, false);
  assert.equal(setPrefs({ tourDone: true }, dir).tourDone, true);
});

test('feedback prompts default on; nudge state keeps only known fields', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).feedbackPrompts, true);
  setPrefs({ feedbackPrompts: false, nudge: { firstSeenAt: 5, lastShownAt: 'x', seenVersion: '1.0.0', starAskedAt: 9, evil: 1 } }, dir);
  const p = getPrefs(dir);
  assert.equal(p.feedbackPrompts, false);
  assert.deepEqual(p.nudge, { firstSeenAt: 5, seenVersion: '1.0.0', starAskedAt: 9 });
});

test('pendingWhatsNew stores capped feat items and clears with null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).pendingWhatsNew, null);
  const long = 'x'.repeat(300);
  const many = Array.from({ length: 30 }, (_, i) => `feat ${i}`);
  const p = setPrefs({
    pendingWhatsNew: { version: '1.2.3', items: [long, '', 'ok', ...many], evil: 1 },
  }, dir);
  assert.equal(p.pendingWhatsNew.version, '1.2.3');
  assert.equal(p.pendingWhatsNew.items[0].length, 200);
  assert.equal(p.pendingWhatsNew.items[1], 'ok');
  assert.equal(p.pendingWhatsNew.items.length, 20);
  assert.equal(setPrefs({ pendingWhatsNew: null }, dir).pendingWhatsNew, null);
  assert.equal(setPrefs({ pendingWhatsNew: { version: '1.0.0', items: [] } }, dir).pendingWhatsNew, null);
});

test('graphColumns default hides sha only; sanitize order, junk, and last-on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const d = getPrefs(dir).graphColumns;
  assert.deepEqual(d.map((c) => c.id), ['labels', 'graph', 'author', 'commit', 'sha', 'when']);
  assert.equal(d.find((c) => c.id === 'author').on, true);
  assert.equal(d.find((c) => c.id === 'sha').on, false);
  assert.ok(['labels', 'graph', 'author', 'commit', 'when'].every((id) => d.find((c) => c.id === id).on));

  const p = setPrefs({
    graphColumns: [
      { id: 'sha', on: false },
      { id: 'commit', on: true },
      { id: 'nope', on: true },
      { id: 'sha', on: true },
      { id: 'when', on: false },
    ],
  }, dir);
  assert.deepEqual(p.graphColumns.map((c) => [c.id, c.on]), [
    ['sha', false],
    ['commit', true],
    ['when', false],
    ['labels', true],
    ['graph', true],
    ['author', true],
  ]);

  const allOff = setPrefs({
    graphColumns: p.graphColumns.map((c) => ({ ...c, on: false })),
  }, dir);
  assert.ok(allOff.graphColumns.some((c) => c.on));
  assert.equal(allOff.graphColumns.find((c) => c.id === 'commit').on, true);
});

test('graphRefPriority defaults current-first and sanitizes junk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const d = getPrefs(dir).graphRefPriority;
  assert.deepEqual(d, ['current', 'primary', 'worktree', 'driftedRemote', 'tag', 'local', 'remote']);
  const p = setPrefs({ graphRefPriority: ['remote', 'nope', 'tag', 'remote'] }, dir);
  assert.equal(p.graphRefPriority[0], 'remote');
  assert.equal(p.graphRefPriority[1], 'tag');
  assert.ok(p.graphRefPriority.includes('current'));
  assert.ok(!p.graphRefPriority.includes('nope'));
});

test('getPrefs migrates v3 default graphRefPriority to v4 while keeping custom orders', () => {
  const legacyOrder = ['tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({
    version: 3,
    graphRefPriority: legacyOrder,
  }));
  const migrated = getPrefs(dir);
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.graphRefPriority, [
    'current', 'primary', 'worktree', 'driftedRemote', 'tag', 'local', 'remote',
  ]);

  // Explicit tags-first choice on v4 stays intact.
  setPrefs({ graphRefPriority: legacyOrder }, dir);
  assert.deepEqual(getPrefs(dir).graphRefPriority, legacyOrder);

  // Custom pre-v4 order is preserved on migration.
  const customOrder = ['remote', 'tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local'];
  const dirCustom = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  fs.writeFileSync(path.join(dirCustom, 'prefs.json'), JSON.stringify({
    version: 3,
    graphRefPriority: customOrder,
  }));
  const kept = getPrefs(dirCustom);
  assert.equal(kept.version, 4);
  assert.deepEqual(kept.graphRefPriority, customOrder);
});

test('getPrefs migrates legacy all-on and v2 no-author default graph columns once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  fs.writeFileSync(path.join(dir, 'prefs.json'), JSON.stringify({
    version: 1,
    graphColumns: ['labels', 'graph', 'author', 'commit', 'sha', 'when'].map((id) => ({ id, on: true })),
  }));
  const p = getPrefs(dir);
  assert.equal(p.graphColumns.find((c) => c.id === 'author').on, true);
  assert.equal(p.graphColumns.find((c) => c.id === 'sha').on, false);
  assert.equal(p.version, 4);
  assert.deepEqual(p.statsFameCategories, ['ai', 'lines', 'biggest', 'fav', 'streak']);

  // v2 default (author+sha off) upgrades to author on; v3 explicit author-off stays off.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  fs.writeFileSync(path.join(dir2, 'prefs.json'), JSON.stringify({
    version: 2,
    graphColumns: ['labels', 'graph', 'author', 'commit', 'sha', 'when'].map((id) => ({
      id,
      on: id !== 'author' && id !== 'sha',
    })),
  }));
  const p2 = getPrefs(dir2);
  assert.equal(p2.graphColumns.find((c) => c.id === 'author').on, true);
  assert.equal(p2.graphColumns.find((c) => c.id === 'sha').on, false);
  assert.equal(p2.version, 4);

  setPrefs({
    graphColumns: p2.graphColumns.map((c) => (c.id === 'author' ? { ...c, on: false } : c)),
  }, dir2);
  const p3 = getPrefs(dir2);
  assert.equal(p3.graphColumns.find((c) => c.id === 'author').on, false);
});

test('resourcesBudgetBytes and showLaneResources default and sanitize', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const d = getPrefs(dir);
  assert.equal(d.resourcesBudgetBytes, null);
  assert.equal(d.showLaneResources, false);

  assert.equal(setPrefs({ resourcesBudgetBytes: 8 * 1024 ** 3, showLaneResources: true }, dir).resourcesBudgetBytes, 8 * 1024 ** 3);
  assert.equal(getPrefs(dir).showLaneResources, true);
  assert.equal(setPrefs({ resourcesBudgetBytes: -10 }, dir).resourcesBudgetBytes, 8 * 1024 ** 3);
  assert.equal(setPrefs({ resourcesBudgetBytes: 'bad' }, dir).resourcesBudgetBytes, 8 * 1024 ** 3);
  assert.equal(setPrefs({ resourcesBudgetBytes: null, showLaneResources: false }, dir).resourcesBudgetBytes, null);
  assert.equal(getPrefs(dir).showLaneResources, false);
});

test('laneRunStrip defaults to Option B and sanitizes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const d = getPrefs(dir);
  assert.equal(d.laneRunStrip.find((c) => c.id === 'test')?.on, true);
  assert.equal(d.laneRunStrip.find((c) => c.id === 'services')?.on, true);
  assert.equal(d.laneRunStrip.find((c) => c.id === 'terminal')?.on, false);
  assert.equal(d.laneRunStrip.find((c) => c.id === 'finish')?.on, false);

  const next = setPrefs({
    laneRunStrip: [
      { id: 'finish', on: true },
      { id: 'bogus', on: true },
      { id: 'test', on: false },
    ],
  }, dir);
  assert.equal(next.laneRunStrip.find((c) => c.id === 'finish')?.on, true);
  assert.equal(next.laneRunStrip.find((c) => c.id === 'test')?.on, false);
  assert.equal(next.laneRunStrip.find((c) => c.id === 'services')?.on, true);
  assert.ok(!next.laneRunStrip.some((c) => c.id === 'bogus'));
  assert.equal(setPrefs({ laneRunStrip: 'nope' }, dir).laneRunStrip.find((c) => c.id === 'finish')?.on, true);
});

test('repoOverrides sanitizes statsGroups and preserves lanesFolder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  const p1 = setPrefs({
    repoOverrides: {
      '/tmp/repo': {
        lanesFolder: '.lanes',
        statsGroups: [
          { name: '  Sigurd  ', keys: ['Sigurd@Work.com', 'sigurd@work.com', 'sigurd@home.com', ''] },
          { name: '   ', keys: ['a@x.com', 'b@x.com'] },
          { name: 'Solo', keys: ['solo@x.com'] },
          { name: 'Overlap', keys: ['sigurd@home.com', 'other@x.com'] },
          { name: 'Two', keys: ['x@x.com', 'y@x.com'] },
        ],
      },
      '/tmp/empty': { statsGroups: [{ name: 'Bad', keys: ['only-one'] }] },
    },
  }, dir);
  assert.deepEqual(p1.repoOverrides['/tmp/repo'], {
    lanesFolder: '.lanes',
    statsGroups: [
      { name: 'Sigurd', keys: ['sigurd@work.com', 'sigurd@home.com'] },
      { name: 'Two', keys: ['x@x.com', 'y@x.com'] },
    ],
  });
  assert.equal('/tmp/empty' in p1.repoOverrides, false);

  const p2 = setPrefs({
    repoOverrides: {
      '/tmp/repo': { lanesFolder: '.lanes' },
    },
  }, dir);
  assert.deepEqual(p2.repoOverrides['/tmp/repo'], { lanesFolder: '.lanes' });
});

test('laneReminders defaults to true and keeps false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).laneReminders, true);
  assert.equal(setPrefs({ laneReminders: false }, dir).laneReminders, false);
  assert.equal(getPrefs(dir).laneReminders, false);
});

test('laneReminderAfterH defaults to 12 and only takes the offered choices', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-prefs-'));
  assert.equal(getPrefs(dir).laneReminderAfterH, 12);
  setPrefs({ laneReminderAfterH: 72 }, dir);
  assert.equal(getPrefs(dir).laneReminderAfterH, 72);
  setPrefs({ laneReminderAfterH: 5 }, dir);
  setPrefs({ laneReminderAfterH: 'x' }, dir);
  assert.equal(getPrefs(dir).laneReminderAfterH, 72);
});
