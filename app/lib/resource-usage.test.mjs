import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAVY_LANE_RATIO,
  formatBytes,
  formatUptime,
  formatCpu,
  formatStartedBy,
  isHeavyLane,
  sortInstances,
  laneRssMap,
  laneUsageFor,
  usageTotalSummary,
  buildUsageViewModel,
} from './resource-usage.js';

const MB = 1024 * 1024;
const GB = 1024 * MB;

test('formatBytes formats 0, KB, MB, and GB consistently', () => {
  assert.equal(formatBytes(0), '0 MB');
  assert.equal(formatBytes(-42), '0 MB');
  assert.equal(formatBytes(Number.NaN), '0 MB');
  assert.equal(formatBytes(512 * 1024), '512 KB');
  assert.equal(formatBytes(128 * MB), '128 MB');
  assert.equal(formatBytes(1023.9 * MB), '1 GB');
  assert.equal(formatBytes(1.8 * GB), '1.8 GB');
  assert.equal(formatBytes(8 * GB), '8 GB');
  assert.equal(formatBytes(24 * GB), '24 GB');
});

test('formatUptime formats seconds, minutes, hours, and days', () => {
  assert.equal(formatUptime(0), '0 s');
  assert.equal(formatUptime(-100), '0 s');
  assert.equal(formatUptime(12_400), '12 s');
  assert.equal(formatUptime(59_999), '59 s');
  assert.equal(formatUptime(60_000), '1 m');
  assert.equal(formatUptime(4 * 60_000), '4 m');
  assert.equal(formatUptime(3 * 3600_000), '3 h');
  assert.equal(formatUptime(2 * 86_400_000), '2 d');
});

test('formatCpu formats sub-percent and integer percentages', () => {
  assert.equal(formatCpu(0), '0%');
  assert.equal(formatCpu(-1), '0%');
  assert.equal(formatCpu(0.04), '0%');
  assert.equal(formatCpu(0.5), '0.5%');
  assert.equal(formatCpu(2), '2%');
  assert.equal(formatCpu(23.6), '24%');
});

test('formatStartedBy normalizes starter labels', () => {
  assert.equal(formatStartedBy('plenum'), 'Plenum');
  assert.equal(formatStartedBy('user'), 'you');
  assert.equal(formatStartedBy('external'), 'external');
  assert.equal(formatStartedBy(undefined), 'Plenum');
});

test('isHeavyLane is strictly greater than 25% of positive budget', () => {
  assert.equal(HEAVY_LANE_RATIO, 0.25);
  assert.equal(isHeavyLane(250, 1000), false);
  assert.equal(isHeavyLane(251, 1000), true);
  assert.equal(isHeavyLane(0, 1000), false);
  assert.equal(isHeavyLane(500, 0), false);
  assert.equal(isHeavyLane(500, -100), false);
});

test('sortInstances sorts descending by rssBytes with deterministic tie-breakers', () => {
  const input = [
    { key: 'k3', resource: 'web', lane: 'feat/b', rssBytes: 100 * MB },
    { key: 'k1', resource: 'api', lane: 'feat/a', rssBytes: 100 * MB },
    { key: 'k2', resource: 'web', lane: 'feat/a', rssBytes: 100 * MB },
    { key: 'k0', resource: 'db', lane: null, rssBytes: 400 * MB },
  ];
  const sorted = sortInstances(input);
  assert.deepEqual(sorted.map((r) => r.key), ['k0', 'k1', 'k2', 'k3']);
  assert.deepEqual(input.map((r) => r.key), ['k3', 'k1', 'k2', 'k0']);
});

test('buildUsageViewModel builds budget segments, heavy flags, and instance rows', () => {
  const budgetBytes = 10 * GB;
  const usage = {
    at: 1_700_000_000_000,
    totalRssBytes: 4.5 * GB,
    budgetBytes,
    instances: [
      { key: 'infra::db', resource: 'infra', owner: '/repo', lane: null, startedBy: 'plenum', shared: true, pid: 10, rssBytes: 512 * MB, cpuPercent: 1.4, uptimeMs: 3 * 3600_000 },
      { key: 'base::api', resource: 'backend', owner: '/repo/.plenum/baseline', lane: null, startedBy: 'plenum', shared: false, pid: 20, rssBytes: 1 * GB, cpuPercent: 0.5, uptimeMs: 12 * 60_000 },
      { key: 'alpha::web', resource: 'web', owner: '/repo/.worktrees/alpha', lane: 'feat/alpha', startedBy: 'user', shared: false, pid: 30, rssBytes: 3 * GB, cpuPercent: 18.2, uptimeMs: 42_000 },
    ],
    lanes: [
      { lane: 'feat/alpha', path: '/repo/.worktrees/alpha', isPrimary: false, rssBytes: 3 * GB },
    ],
  };

  const vm = buildUsageViewModel(usage);
  assert.equal(vm.unsupported, false);
  assert.equal(vm.empty, false);
  assert.equal(vm.totalFormatted, '4.5 GB');
  assert.equal(vm.budgetFormatted, '10 GB');
  assert.equal(vm.usedPercent, 45);
  assert.equal(vm.overBudget, false);
  assert.equal(vm.totalCpuPercent, 20.1);
  assert.equal(vm.totalCpuFormatted, '20%');

  assert.deepEqual(vm.instances.map((i) => i.key), ['alpha::web', 'base::api', 'infra::db']);
  assert.equal(vm.instances[0].heavy, true);
  assert.equal(vm.instances[0].ownerLabel, 'feat/alpha');
  assert.equal(vm.instances[0].startedByLabel, 'you');
  assert.equal(vm.instances[0].memoryFormatted, '3 GB');
  assert.equal(vm.instances[0].cpuFormatted, '18%');
  assert.equal(vm.instances[0].uptimeFormatted, '42 s');

  assert.equal(vm.instances[1].heavy, false);
  assert.equal(vm.instances[1].ownerLabel, 'Plenum');
  assert.equal(vm.instances[1].subtitle, 'started by Plenum');
  assert.equal(vm.instances[1].cpuFormatted, '0.5%');

  assert.equal(vm.instances[2].heavy, false);
  assert.equal(vm.instances[2].ownerLabel, 'Shared');
  assert.equal(vm.instances[2].subtitle, 'shared · started by Plenum');
  assert.equal(vm.instances[2].memoryFormatted, '512 MB');

  assert.equal(vm.segments.length, 3);
  assert.equal(vm.segments[0].heavy, true);
  assert.ok(Math.abs(vm.segments[0].widthPercent - 30) < 0.01);
  assert.ok(Math.abs(vm.segments[1].widthPercent - 10) < 0.01);
  assert.ok(Math.abs(vm.segments[2].widthPercent - 5) < 0.01);
});

test('buildUsageViewModel caps over-budget segment widths to 100% total and flags overBudget', () => {
  const budgetBytes = 1 * GB;
  const vm = buildUsageViewModel({
    totalRssBytes: 2 * GB,
    budgetBytes,
    instances: [
      { key: 'a', resource: 'api', lane: 'main', owner: '/r', startedBy: 'user', shared: false, pid: 1, rssBytes: 1.5 * GB, cpuPercent: 5, uptimeMs: 5000 },
      { key: 'b', resource: 'web', lane: 'main', owner: '/r', startedBy: 'user', shared: false, pid: 2, rssBytes: 0.5 * GB, cpuPercent: 2, uptimeMs: 5000 },
    ],
    lanes: [{ lane: 'main', path: '/r', isPrimary: true, rssBytes: 2 * GB }],
  });
  assert.equal(vm.overBudget, true);
  assert.equal(vm.usedPercent, 200);
  const sumWidths = vm.segments.reduce((n, s) => n + s.widthPercent, 0);
  assert.ok(sumWidths <= 100.01, `expected segment widths <= 100%, got ${sumWidths}`);
  assert.equal(vm.instances[0].heavy, true);
  assert.equal(vm.instances[1].heavy, true); // owner lane main is 2 GB > 25% of 1 GB
});

test('buildUsageViewModel does not mark shared instances heavy just because Protected is heavy', () => {
  const budgetBytes = 1 * GB;
  const vm = buildUsageViewModel({
    totalRssBytes: 1.1 * GB,
    budgetBytes,
    instances: [
      { key: '/repo::infra', resource: 'infra', lane: null, owner: '/repo', startedBy: 'plenum', shared: true, pid: 1, rssBytes: 100 * MB, cpuPercent: 0.2, uptimeMs: 5000 },
      { key: '/repo::web', resource: 'web', lane: 'main', owner: '/repo', startedBy: 'user', shared: false, pid: 2, rssBytes: 1 * GB, cpuPercent: 2, uptimeMs: 5000 },
    ],
    lanes: [{ lane: 'main', path: '/repo', isPrimary: true, rssBytes: 1 * GB }],
  });
  const infra = vm.instances.find((i) => i.resource === 'infra');
  const web = vm.instances.find((i) => i.resource === 'web');
  assert.equal(web.heavy, true);
  assert.equal(infra.heavy, false);
});

test('buildUsageViewModel handles unsupported and empty states cleanly', () => {
  const win = buildUsageViewModel({ unsupported: true, totalRssBytes: 0, budgetBytes: 8 * GB, instances: [], lanes: [] });
  assert.equal(win.unsupported, true);
  assert.equal(win.empty, true);
  assert.deepEqual(win.instances, []);

  const empty = buildUsageViewModel({ totalRssBytes: 0, budgetBytes: 8 * GB, instances: [], lanes: [] });
  assert.equal(empty.unsupported, false);
  assert.equal(empty.empty, true);
  assert.equal(empty.totalFormatted, '0 MB');
  assert.equal(empty.budgetFormatted, '8 GB');
});

test('laneRssMap, laneUsageFor, and usageTotalSummary support lane list numbers', () => {
  const usage = {
    totalRssBytes: 512 * MB,
    budgetBytes: 1 * GB,
    instances: [],
    lanes: [
      { lane: 'main', path: '/repo', isPrimary: true, rssBytes: 384 * MB },
      { lane: 'feat/alpha', path: '/repo/.worktrees/alpha', isPrimary: false, rssBytes: 128 * MB },
    ],
  };
  const map = laneRssMap(usage);
  assert.equal(map.get('/repo').formatted, '384 MB');
  assert.equal(map.get('/repo').heavy, true);
  assert.equal(map.get('/repo/.worktrees/alpha').formatted, '128 MB');
  assert.equal(map.get('/repo/.worktrees/alpha').heavy, false);

  assert.equal(laneUsageFor(usage, { path: '/repo', isPrimary: true, name: 'main' }).formatted, '384 MB');
  assert.equal(laneUsageFor(usage, { path: '/other-alias', isPrimary: true, name: 'main' }).formatted, '384 MB');
  assert.equal(laneUsageFor(usage, { path: '/repo/.worktrees/alpha', isPrimary: false, branch: 'feat/alpha' }).formatted, '128 MB');
  assert.equal(laneUsageFor(usage, { path: '/repo/.worktrees/stopped', isPrimary: false, branch: 'feat/stopped' }), null);

  const summary = usageTotalSummary(usage);
  assert.equal(summary.totalFormatted, '512 MB');
  assert.equal(summary.budgetFormatted, '1 GB');
  assert.equal(summary.overBudget, false);
});

test('buildUsageViewModel renders unmeasured external Infrastructure after measured services with dashes', () => {
  const vm = buildUsageViewModel({
    totalRssBytes: 225 * MB,
    budgetBytes: 8 * GB,
    instances: [
      { key: '__shared__', resource: 'Infrastructure', owner: '/repo', lane: null, startedBy: 'external', shared: true, external: true, measured: false, pid: null, rssBytes: null, cpuPercent: null, uptimeMs: null },
      { key: '__run__:/wt', resource: 'run', owner: '/wt', lane: 'feat/alpha', startedBy: 'plenum', shared: false, pid: 100, rssBytes: 225 * MB, cpuPercent: 0.1, uptimeMs: 17 * 3600_000 },
    ],
    lanes: [{ lane: 'feat/alpha', path: '/wt', isPrimary: false, rssBytes: 225 * MB }],
  });
  assert.equal(vm.empty, false);
  assert.equal(vm.instances.length, 2);
  assert.equal(vm.instances[0].resource, 'run');
  assert.equal(vm.instances[1].resource, 'Infrastructure');
  assert.equal(vm.instances[1].measured, false);
  assert.equal(vm.instances[1].memoryFormatted, '—');
  assert.equal(vm.instances[1].cpuFormatted, '—');
  assert.equal(vm.instances[1].uptimeFormatted, '—');
  assert.equal(vm.instances[1].barPercent, 0);
  assert.equal(vm.instances[1].heavy, false);
  assert.equal(vm.instances[1].subtitle, 'shared · external');
  assert.equal(vm.instances[1].startedByLabel, 'external');
  assert.equal(vm.segments.length, 1);
  assert.equal(vm.totalCpuFormatted, '0.1%');
});
