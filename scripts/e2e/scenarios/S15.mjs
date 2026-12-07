// S15 — Metrics match ps: sampleUsage(root) RSS per instance PID matches independent `ps` within 10%,
// CPU% is finite, uptimeMs > 0 and grows, and totalRssBytes / budgetBytes ratio is accurate without double-counting.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, REPO_ROOT, record, sumRss, treeRows } from '../lib.mjs';
import { startLane, startStack } from './stack.mjs';

export const title = 'Metrics match ps';

const { sampleUsage } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/lane/usage.mjs')).href);

const settle = (ms = 1500) => new Promise((r) => setTimeout(r, ms));

export default async function S15() {
  const prevHog = process.env.HOG_MB;
  process.env.HOG_MB = '80';
  try {
    // Protected (infra + backend + web), alpha (web-only -> spawns Plenum baseline backend), beta (backend + web).
    const res = await startStack([], { protectedUp: true });
    const alpha = await startLane({ name: 'alpha', resources: ['web'] });
    const beta = await startLane({ name: 'beta', resources: ['backend', 'web'] });
    const ready = res.protected?.state === 'ready'
      && alpha.up?.state === 'ready'
      && beta.up?.state === 'ready';
    await settle(1500);

    const budgetBytes = 1024 * 1024 * 1024; // 1 GiB
    const first = await sampleUsage(REPO, { budgetBytes });
    await settle(120);
    const second = await sampleUsage(REPO, { budgetBytes });

    // Compare each instance's RSS against independent treeRows(inst.pid) from lib.mjs.
    const comparisons = first.instances.map((inst) => {
      const psTree = treeRows(inst.pid);
      const psRssBytes = sumRss(psTree) * 1024;
      const denom = Math.max(inst.rssBytes, psRssBytes, 1);
      const diffRatio = Math.abs(inst.rssBytes - psRssBytes) / denom;
      return {
        key: inst.key,
        resource: inst.resource,
        lane: inst.lane,
        shared: inst.shared,
        startedBy: inst.startedBy,
        pid: inst.pid,
        reportedRssBytes: inst.rssBytes,
        psRssBytes,
        diffPct: +(diffRatio * 100).toFixed(2),
        within10Pct: diffRatio <= 0.10,
        cpuPercent: inst.cpuPercent,
        uptimeMs: inst.uptimeMs,
      };
    });

    const allWithin10 = comparisons.length >= 6 && comparisons.every((c) => c.within10Pct);
    const cpuFinite = comparisons.every((c) => typeof c.cpuPercent === 'number' && Number.isFinite(c.cpuPercent) && c.cpuPercent >= 0);
    const uptimePositive = comparisons.every((c) => typeof c.uptimeMs === 'number' && c.uptimeMs > 0);
    const secondByKey = new Map(second.instances.map((i) => [i.key, i]));
    const uptimeGrew = first.instances.every((i) => {
      const next = secondByKey.get(i.key);
      return next && next.uptimeMs > i.uptimeMs;
    });

    // Verify totalRssBytes vs sum of unique PIDs and ratio against budgetBytes.
    const sumInstances = first.instances.reduce((n, i) => n + i.rssBytes, 0);
    const totalRatio = first.budgetBytes ? first.totalRssBytes / first.budgetBytes : 0;
    const totalReasonable = first.budgetBytes === budgetBytes
      && first.totalRssBytes > 0
      && Math.abs(first.totalRssBytes - sumInstances) / Math.max(sumInstances, 1) <= 0.05
      && Math.abs(totalRatio - first.totalRssBytes / budgetBytes) < 1e-9;

    const hasShared = first.instances.some((i) => i.shared && i.resource === 'infra' && i.lane === null);
    const hasBaseline = first.instances.some((i) => !i.shared && i.resource === 'backend' && i.lane === null && i.startedBy === 'plenum');
    const hasAlpha = first.lanes.some((l) => l.lane === 'feat/alpha' && l.rssBytes > 0);
    const hasBeta = first.lanes.some((l) => l.lane === 'feat/beta' && l.rssBytes > 0);
    const hasProtected = first.lanes.some((l) => l.isPrimary && l.rssBytes > 0);

    let ok = record('S15', 'Protected, shared infra, baseline, and lanes started', {
      ready, instanceCount: first.instances.length, laneCount: first.lanes.length,
      hasShared, hasBaseline, hasProtected, hasAlpha, hasBeta,
    }, ready && hasShared && hasBaseline && hasProtected && hasAlpha && hasBeta);

    ok = record('S15', 'sampleUsage RSS per PID matches independent ps within 10%', {
      comparisons,
    }, allWithin10) && ok;

    ok = record('S15', 'cpuPercent is finite, uptimeMs > 0 and grows, totalRssBytes / budgetBytes matches', {
      cpuFinite,
      uptimePositive,
      uptimeGrew,
      totalRssBytes: first.totalRssBytes,
      sumInstances,
      budgetBytes: first.budgetBytes,
      totalRatio: +totalRatio.toFixed(4),
      lanes: first.lanes,
    }, cpuFinite && uptimePositive && uptimeGrew && totalReasonable) && ok;

    return ok;
  } finally {
    if (prevHog == null) delete process.env.HOG_MB;
    else process.env.HOG_MB = prevHog;
  }
}
