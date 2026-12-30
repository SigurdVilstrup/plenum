import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { computeStats, heatPeak, loadStats } from './stats.mjs';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime() / 1000;
const c = (name, email, when, subject, files, body = '') => ({
  name, email, at: when, subject, body, files: new Map(Object.entries(files)),
});

test('computeStats: people, agents, weeks, heatmap', () => {
  const now = new Date(2026, 10, 12, 15).getTime();
  const s = computeStats([
    c('Ada', 'a@x.com', at(2026, 11, 12, 9), 'feat: a', { 'a.js': { added: 100, deleted: 10 } }),
    c('Ada', 'A@x.com', at(2026, 11, 11, 9), 'fix(ui): b', { 'a.js': { added: 5, deleted: 5 } }, 'Co-Authored-By: Claude <noreply@anthropic.com>'),
    c('Lin', 'l@x.com', at(2026, 11, 10, 22), 'chore: c', { 'b.js': { added: 1, deleted: 0 } }),
    c('Lin', 'l@x.com', at(2026, 11, 1, 22), 'no prefix', {}),
  ], { now, merges: 2 });
  assert.equal(s.commits, 4);
  assert.equal(s.merges, 2);
  assert.equal(s.added, 106);
  assert.equal(s.activeDays, 4);
  assert.equal(s.people[0].name, 'Ada');
  assert.equal(s.people[0].commits, 2); // emails differ only by case
  assert.equal(s.people[0].withAgent, 1);
  assert.deepEqual(s.tools, ['Human', 'Claude']);
  assert.equal(s.totals.Claude, 1);
  assert.equal(s.aiCommits, 1);
  assert.equal(s.weeks.length, 8); // young repo: still eight weeks of axis
  assert.equal(s.weeks.at(-1).week, '2026-11-09');
  assert.equal(s.weeks.at(-1).counts.Human, 2);
  assert.equal(s.day0, '2026-11-01');
  assert.equal(s.days, 12);
  assert.deepEqual(s.dayNet, [[0, 0], [9, 1], [10, 0], [11, 90]]);
  assert.equal(s.size, null);
  assert.equal(s.heat[3][9], 1); // Thu 12 Nov 09:00
  assert.deepEqual(s.files.map((f) => f.path), ['a.js', 'b.js']);
  assert.deepEqual(s.people[0].dayNet, [[10, 0], [11, 90]]);
  assert.equal(s.people[0].last, at(2026, 11, 12, 9));
});

test('computeStats: generated files, bots, author time zone, tip size', () => {
  const now = new Date(2026, 10, 12, 15).getTime();
  const s = computeStats([
    { ...c('Ada', 'a@x.com', at(2026, 11, 12), 'feat: deps', { 'package-lock.json': { added: 5000, deleted: 0 }, 'web/dist/app.js': { added: 900, deleted: 0 }, 'a.js': { added: 10, deleted: 0 } }), ad: '2026-11-08 23:10:00 -0800' },
    c('dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com', at(2026, 11, 11), 'chore: bump', { 'b.js': { added: 1, deleted: 1 } }),
    c('Copilot', '198982749+Copilot@users.noreply.github.com', at(2026, 11, 10), 'fix: x', { 'c.js': { added: 3, deleted: 0 } }),
  ], { now, size: 500 });
  assert.equal(s.added, 14);
  assert.deepEqual(s.files.map((f) => f.path).sort(), ['a.js', 'b.js', 'c.js']);
  assert.equal(s.people.length, 1);
  assert.equal(s.agentCommits, 2);
  assert.equal(s.totals.Copilot, 1);
  assert.equal(s.heat[6][23], 1); // the author's Sunday 23:00, whatever this machine's zone
  assert.equal(s.size, 500);
  assert.deepEqual(s.agentDayNet, [[0, 3], [1, 0]]); // Copilot and dependabot count for the repo, not a person
  assert.equal(s.anchored, true);
});

test('computeStats: me keeps only your commits, through any email, name or combined identity', () => {
  const commits = [
    c('Ada', 'ada@work.com', at(2026, 11, 1), 'a', { 'a.js': { added: 3, deleted: 0 } }),
    c('Ada L', 'ada@home.com', at(2026, 11, 2), 'b', { 'a.js': { added: 4, deleted: 0 } }),
    c('Lin', 'l@x.com', at(2026, 11, 3), 'c', { 'a.js': { added: 50, deleted: 0 } }),
  ];
  assert.equal(computeStats(commits, { me: { emails: ['ADA@work.com'] } }).added, 3);
  assert.equal(computeStats(commits, { me: { emails: [], names: ['ada l'] } }).added, 0); // has an email: names don't claim it
  assert.equal(computeStats([...commits, c('Ada L', '', at(2026, 11, 4), 'd', { 'a.js': { added: 9, deleted: 0 } })], { me: { emails: [], names: ['Ada L'] } }).added, 9);
  const grouped = computeStats(commits, { me: { emails: ['ada@work.com'] }, groups: [{ name: 'Ada', keys: ['ada@work.com', 'ada@home.com'] }] });
  assert.equal(grouped.commits, 2);
  assert.equal(grouped.people.length, 1);
});

test('heatPeak: empty and ties pick the first cell', () => {
  assert.equal(heatPeak(Array.from({ length: 7 }, () => Array(24).fill(0))), null);
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  heat[1][3] = 2;
  heat[5][10] = 2;
  assert.deepEqual(heatPeak(heat), { day: 1, hour: 3, n: 2 });
});

test('computeStats: old history gets a week for every week since the first commit', () => {
  const now = new Date(2026, 10, 12, 15).getTime();
  const s = computeStats([c('Ada', 'a@x.com', at(2025, 1, 6), 'feat: old', {}), c('Ada', 'a@x.com', at(2026, 11, 12), 'feat: new', {})], { now });
  assert.equal(s.weeks[0].week, '2025-01-06');
  assert.equal(s.firstWeek, '2025-01-06');
  assert.equal(s.weeks.length, 97); // 6 Jan 2025 to 9 Nov 2026
});

test('computeStats: empty', () => {
  const s = computeStats([]);
  assert.equal(s.commits, 0);
  assert.equal(s.first, null);
  assert.equal(s.weeks.length, 8);
  assert.equal(s.heatPeak, null);
});

test('loadStats: protected scope ignores other branches, all scope sees them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-stats-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-b', 'main');
  g('config', 'user.name', 'Ada'); g('config', 'user.email', 'a@x.com');
  fs.writeFileSync(path.join(dir, 'f.txt'), 'one\ntwo\n');
  g('add', '.'); g('commit', '-m', 'feat: first');
  g('checkout', '-b', 'side');
  fs.writeFileSync(path.join(dir, 'g.txt'), 'x\n');
  g('add', '.'); g('commit', '-m', 'fix: side\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  g('checkout', 'main');
  const prot = await loadStats(dir, 'protected');
  assert.equal(prot.commits, 1);
  assert.equal(prot.added, 2);
  assert.equal(prot.teamRef, 'main');
  const all = await loadStats(dir, 'all');
  assert.equal(all.commits, 2);
  assert.equal(all.totals.Claude, 1);
  assert.equal(prot.size, 2); // f.txt, measured at the tip
  assert.equal(all.anchored, false);
  assert.equal(all.root, fs.realpathSync(dir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('computeStats: lists all contributors without 12-person cap and sorts deterministically', () => {
  const commits = Array.from({ length: 15 }, (_, i) =>
    c(`Dev ${String(i + 1).padStart(2, '0')}`, `dev${i + 1}@x.com`, at(2026, 11, 1 + (i % 10)), 'feat: work', {
      'f.js': { added: (i + 1) * 10, deleted: 0 },
    }));
  const s = computeStats(commits);
  assert.equal(s.people.length, 15);
  assert.equal(s.people[0].name, 'Dev 15');
  assert.equal(s.people[14].name, 'Dev 01');
});

test('computeStats: groups identities locally and preserves off-scope groupKeys', () => {
  const now = new Date(2026, 10, 12, 15).getTime();
  const commits = [
    c('Sigurd', 'sigurd@work.com', at(2026, 11, 10, 23), 'feat: one', { 'a.js': { added: 60, deleted: 5 } }),
    c('Sigurd', 'sigurd@work.com', at(2026, 11, 11, 23), 'feat: two', { 'a.js': { added: 60, deleted: 5 } }),
    c('Sigurd V', 'sigurd@home.com', at(2026, 11, 12, 23), 'fix: three', { 'a.js': { added: 50, deleted: 10 } }),
    c('Ada', 'ada@x.com', at(2026, 11, 12, 10), 'feat: ada', { 'b.js': { added: 110, deleted: 0 } }),
  ];
  assert.equal(computeStats(commits, { now }).people.length, 3);
  const combined = computeStats(commits, {
    now,
    groups: [{ name: 'Sigurd Vilstrup', keys: ['sigurd@work.com', 'sigurd@home.com', 'sigurd@other.com'] }],
  });
  assert.equal(combined.people.length, 2);
  const sig = combined.people[0];
  assert.equal(sig.name, 'Sigurd Vilstrup');
  assert.equal(sig.commits, 3);
  assert.equal(sig.added, 170);
  assert.equal(sig.deleted, 20);
  assert.deepEqual(sig.emails, ['sigurd@work.com', 'sigurd@home.com']);
  assert.deepEqual(sig.groupKeys, ['sigurd@work.com', 'sigurd@home.com', 'sigurd@other.com']);
  assert.equal(sig.identities.length, 2);
});

test('computeStats: empty-email authors do not collide with email keys', () => {
  const now = new Date(2026, 10, 12, 15).getTime();
  const commits = [
    c('a@x.com', '', at(2026, 11, 10, 23), 'feat: no email', { 'a.js': { added: 100, deleted: 0 } }),
    c('Ada', 'a@x.com', at(2026, 11, 11, 23), 'feat: with email', { 'a.js': { added: 100, deleted: 0 } }),
    c('Ada', 'a@x.com', at(2026, 11, 12, 23), 'feat: with email 2', { 'a.js': { added: 100, deleted: 0 } }),
  ];
  const split = computeStats(commits, { now });
  assert.equal(split.people.length, 2);
  assert.equal(split.people.find((p) => !p.email).key, 'name:a@x.com');

  const merged = computeStats(commits, {
    now,
    groups: [{ name: 'Ada', keys: ['a@x.com', 'name:a@x.com'] }],
  });
  assert.equal(merged.people.length, 1);
});

test('loadStats: passes groups from getGroups(top)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-stats-groups-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-b', 'main');
  g('config', 'user.name', 'Sigurd'); g('config', 'user.email', 's1@x.com');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n2\n');
  g('add', '.'); g('commit', '-m', 'feat: one');
  g('config', 'user.email', 's2@x.com');
  fs.writeFileSync(path.join(dir, 'b.txt'), '3\n');
  g('add', '.'); g('commit', '-m', 'feat: two');
  const s = await loadStats(dir, 'protected', {
    getGroups: (top) => (top ? [{ name: 'Sigurd', keys: ['s1@x.com', 's2@x.com'] }] : []),
  });
  assert.equal(s.people.length, 1);
  assert.equal(s.people[0].commits, 2);
  assert.deepEqual(s.people[0].emails, ['s2@x.com', 's1@x.com']);
  assert.equal(s.root, fs.realpathSync.native(dir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('loadStats: prefs root is the primary checkout even from a lane worktree', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-stats-primary-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-b', 'main');
  g('config', 'user.name', 'Sigurd'); g('config', 'user.email', 's1@x.com');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n');
  g('add', '.'); g('commit', '-m', 'feat: one');
  const lane = path.join(dir, '.worktrees', 'feat');
  fs.mkdirSync(path.dirname(lane), { recursive: true });
  g('worktree', 'add', '-b', 'feat/x', lane);
  g('config', 'user.email', 's2@x.com');
  fs.writeFileSync(path.join(lane, 'b.txt'), '2\n');
  execFileSync('git', ['add', '.'], { cwd: lane, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'feat: two'], { cwd: lane, stdio: 'pipe' });

  const seen = [];
  const s = await loadStats(lane, 'all', {
    getGroups: (key) => {
      seen.push(key);
      return key === fs.realpathSync.native(dir)
        ? [{ name: 'Sigurd', keys: ['s1@x.com', 's2@x.com'] }]
        : [];
    },
  });
  assert.equal(s.root, fs.realpathSync.native(dir));
  assert.ok(seen.includes(s.root));
  assert.equal(s.people.length, 1);
  assert.equal(s.people[0].commits, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('loadStats: cached history picks up new commits and drops rewritten ones', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-stats-cache-'));
  const cacheDir = path.join(dir, '.cache');
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-b', 'main');
  g('config', 'user.name', 'Ada'); g('config', 'user.email', 'a@x.com');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.cache\n');
  g('add', '.'); g('commit', '-m', 'feat: one');
  assert.equal((await loadStats(dir, 'protected', { cacheDir })).commits, 1);
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n2\n3\n');
  g('add', '.'); g('commit', '-m', 'feat: two');
  const two = await loadStats(dir, 'protected', { cacheDir });
  assert.equal(two.commits, 2);
  assert.equal(two.size, 4);
  g('reset', '--hard', 'HEAD~1');
  const back = await loadStats(dir, 'protected', { cacheDir });
  assert.equal(back.commits, 1);
  assert.equal(back.size, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
