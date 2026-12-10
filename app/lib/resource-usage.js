/**
 * Pure presentation helpers for the Resources page and optional lane-list memory numbers.
 */

export const HEAVY_LANE_RATIO = 0.25;

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

const SEGMENT_COLORS = [
  'var(--lane-2)',
  'var(--lane-1)',
  'var(--lane-3)',
  'var(--lane-4)',
  'var(--lane-0)',
];

/** Format a byte count consistently across budget bar, instance rows, and lane list numbers. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / KB))} KB`;
  if (bytes < GB) {
    const mb = Math.round(bytes / MB);
    if (mb < 1024) return `${mb} MB`;
  }
  const gb = Math.round((bytes / GB) * 10) / 10;
  return `${Number.isInteger(gb) ? gb.toFixed(0) : gb.toFixed(1)} GB`;
}

/** Format an elapsed duration in milliseconds as compact s / m / h / d. */
export function formatUptime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d`;
}

/** Format CPU percentage (`0.5%`, `2%`, `0%`). */
export function formatCpu(cpuPercent) {
  if (!Number.isFinite(cpuPercent) || cpuPercent <= 0) return '0%';
  if (cpuPercent < 1) {
    const rounded = Math.round(cpuPercent * 10) / 10;
    return rounded > 0 ? `${rounded.toFixed(1)}%` : '0%';
  }
  return `${Math.round(cpuPercent)}%`;
}

/** Format who started an instance (`Plenum`, `you`, `external`). */
export function formatStartedBy(startedBy) {
  if (startedBy === 'user') return 'you';
  if (startedBy === 'external') return 'external';
  if (startedBy === 'outside') return 'outside';
  if (startedBy === 'docker') return 'Docker';
  if (startedBy === 'plenum' || !startedBy) return 'Plenum';
  return String(startedBy);
}

/** Strictly true when a lane or instance exceeds 25% of a positive memory budget. */
export function isHeavyLane(rssBytes, budgetBytes) {
  return Number.isFinite(budgetBytes) && budgetBytes > 0
    && Number.isFinite(rssBytes) && rssBytes > budgetBytes * HEAVY_LANE_RATIO;
}

/** Whether an instance has measured RSS/CPU metrics (external VM/detached services may be unmeasured). */
export function isMeasuredInstance(inst) {
  return inst?.measured !== false && inst?.rssBytes != null && Number.isFinite(Number(inst.rssBytes));
}

/** Deterministic descending RSS comparator (measured first) with resource, lane, and key tie-breakers. */
export function compareInstances(a, b) {
  const aMeasured = isMeasuredInstance(a);
  const bMeasured = isMeasuredInstance(b);
  if (aMeasured !== bMeasured) return aMeasured ? -1 : 1;
  if (aMeasured) {
    const rssDiff = (Number(b?.rssBytes) || 0) - (Number(a?.rssBytes) || 0);
    if (rssDiff !== 0) return rssDiff;
  }
  const resDiff = String(a?.resource || '').localeCompare(String(b?.resource || ''));
  if (resDiff !== 0) return resDiff;
  const laneDiff = String(a?.lane || '').localeCompare(String(b?.lane || ''));
  if (laneDiff !== 0) return laneDiff;
  return String(a?.key || '').localeCompare(String(b?.key || ''));
}

/** Return a new sorted copy of `instances` without mutating the input array. */
export function sortInstances(instances) {
  return [...(instances || [])].sort(compareInstances);
}

function normPath(p) {
  return String(p || '').replace(/[\\/]+$/, '');
}

/** Build a Map keyed by lane path with `{ lane, path, isPrimary, rssBytes, heavy, formatted }`. */
export function laneRssMap(usage) {
  const map = new Map();
  if (!usage || usage.unsupported) return map;
  const budgetBytes = Number(usage.budgetBytes) || 0;
  for (const row of usage.lanes || []) {
    if (!row?.path) continue;
    const rssBytes = Number(row.rssBytes) || 0;
    const entry = {
      lane: row.lane || '',
      path: row.path,
      isPrimary: Boolean(row.isPrimary),
      rssBytes,
      heavy: isHeavyLane(rssBytes, budgetBytes),
      formatted: formatBytes(rssBytes),
    };
    map.set(row.path, entry);
    const n = normPath(row.path);
    if (n && !map.has(n)) map.set(n, entry);
  }
  return map;
}

/** Look up formatted RSS and heavy flag for a board lane object. Returns null if not running. */
export function laneUsageFor(usage, laneObj) {
  if (!usage || usage.unsupported || !laneObj) return null;
  const map = laneRssMap(usage);
  if (laneObj.path) {
    const direct = map.get(laneObj.path) || map.get(normPath(laneObj.path));
    if (direct) return direct;
  }
  const budgetBytes = Number(usage.budgetBytes) || 0;
  for (const row of usage.lanes || []) {
    if (laneObj.isPrimary && row.isPrimary) {
      const rssBytes = Number(row.rssBytes) || 0;
      return {
        lane: row.lane || '',
        path: row.path,
        isPrimary: true,
        rssBytes,
        heavy: isHeavyLane(rssBytes, budgetBytes),
        formatted: formatBytes(rssBytes),
      };
    }
    const name = laneObj.branch || laneObj.name;
    if (name && row.lane === name) {
      const rssBytes = Number(row.rssBytes) || 0;
      return {
        lane: row.lane,
        path: row.path,
        isPrimary: Boolean(row.isPrimary),
        rssBytes,
        heavy: isHeavyLane(rssBytes, budgetBytes),
        formatted: formatBytes(rssBytes),
      };
    }
  }
  return null;
}

/** Summarize total RSS vs budget for the Lanes panel footer when `showLaneResources` is on. */
export function usageTotalSummary(usage) {
  if (!usage || usage.unsupported) return null;
  const totalRssBytes = Math.max(0, Number(usage.totalRssBytes) || 0);
  const budgetBytes = Math.max(0, Number(usage.budgetBytes) || 0);
  const overBudget = budgetBytes > 0 && totalRssBytes > budgetBytes;
  const usedPercent = budgetBytes > 0 ? Math.round((totalRssBytes / budgetBytes) * 1000) / 10 : 0;
  return {
    totalRssBytes,
    budgetBytes,
    totalFormatted: formatBytes(totalRssBytes),
    budgetFormatted: formatBytes(budgetBytes),
    usedPercent,
    overBudget,
  };
}

function instanceOwnerLabel(inst) {
  if (inst?.lane) return inst.lane;
  if (inst?.shared) return 'Shared';
  return 'Plenum';
}

function instanceSubtitle(inst, startedByLabel) {
  // Rows Plenum didn't start say what they are: `feat/x · node ×3, esbuild`.
  const names = (inst?.processes || []).map((p) => (p.count > 1 ? `${p.name} ×${p.count}` : p.name)).join(', ');
  if (inst?.lane) return names ? `${inst.lane} · ${names}` : inst.lane;
  if (inst?.shared) {
    return inst.startedBy === 'external' ? 'shared · external' : `shared · started by ${startedByLabel}`;
  }
  if (inst?.startedBy === 'external') return 'external';
  return `started by ${startedByLabel}`;
}

/** Build the complete view model for the Resources page from a `sampleUsage()` payload. */
export function buildUsageViewModel(usage) {
  const unsupported = Boolean(usage?.unsupported);
  const budgetBytes = Math.max(0, Number(usage?.budgetBytes) || 0);
  const totalRssBytes = Math.max(0, Number(usage?.totalRssBytes) || 0);
  const usedPercent = budgetBytes > 0 ? Math.round((totalRssBytes / budgetBytes) * 1000) / 10 : 0;
  const overBudget = budgetBytes > 0 && totalRssBytes > budgetBytes;

  if (!usage || unsupported) {
    return {
      unsupported,
      empty: true,
      at: usage?.at || null,
      totalRssBytes,
      budgetBytes,
      totalFormatted: formatBytes(totalRssBytes),
      budgetFormatted: formatBytes(budgetBytes),
      usedPercent,
      overBudget,
      totalCpuPercent: 0,
      totalCpuFormatted: '0%',
      segments: [],
      instances: [],
      lanes: [],
      heavyLanes: [],
    };
  }

  const lanes = (usage.lanes || []).map((l) => {
    const rssBytes = Math.max(0, Number(l.rssBytes) || 0);
    return {
      ...l,
      rssBytes,
      heavy: isHeavyLane(rssBytes, budgetBytes),
      formatted: formatBytes(rssBytes),
    };
  });
  const heavyLanes = lanes.filter((l) => l.heavy);
  const heavyLanePaths = new Set(heavyLanes.map((l) => normPath(l.path)).filter(Boolean));
  const heavyLaneNames = new Set(heavyLanes.map((l) => l.lane).filter(Boolean));

  const sorted = sortInstances(usage.instances);
  const maxRss = sorted.reduce((m, r) => Math.max(m, Number(r?.rssBytes) || 0), 0);
  const colorByGroup = new Map();
  let colorCursor = 0;
  // Heavy keeps its group's hue (the view marks it with a warning outline instead).
  const pickColor = (groupKey) => {
    if (!colorByGroup.has(groupKey)) {
      colorByGroup.set(groupKey, SEGMENT_COLORS[colorCursor % SEGMENT_COLORS.length]);
      colorCursor += 1;
    }
    return colorByGroup.get(groupKey);
  };

  let totalCpuSum = 0;
  const instances = sorted.map((inst) => {
    const measured = isMeasuredInstance(inst);
    const rssBytes = measured ? Math.max(0, Number(inst.rssBytes) || 0) : null;
    const cpuPercent = measured ? Math.max(0, Number(inst.cpuPercent) || 0) : null;
    const hasUptime = inst.uptimeMs != null && Number.isFinite(Number(inst.uptimeMs));
    const uptimeMs = hasUptime ? Math.max(0, Number(inst.uptimeMs)) : null;
    if (measured) totalCpuSum += cpuPercent;

    const ownerHeavy = Boolean(
      measured
      && !inst.shared
      && inst.lane != null
      && (
        (inst.owner && heavyLanePaths.has(normPath(inst.owner)))
        || heavyLaneNames.has(inst.lane)
      ),
    );
    const heavy = measured && (isHeavyLane(rssBytes, budgetBytes) || ownerHeavy);
    const ownerLabel = instanceOwnerLabel(inst);
    const startedByLabel = formatStartedBy(inst.startedBy);
    const groupKey = inst.shared ? '__shared__' : (inst.lane || '__plenum__');
    const color = pickColor(groupKey);

    return {
      ...inst,
      measured,
      rssBytes,
      cpuPercent,
      uptimeMs,
      heavy,
      ownerLabel,
      startedByLabel,
      subtitle: instanceSubtitle(inst, startedByLabel),
      memoryFormatted: measured ? formatBytes(rssBytes) : '—',
      cpuFormatted: measured ? formatCpu(cpuPercent) : '—',
      uptimeFormatted: hasUptime ? formatUptime(uptimeMs) : '—',
      budgetPercent: measured && budgetBytes > 0 ? Math.round((rssBytes / budgetBytes) * 1000) / 10 : 0,
      barPercent: measured && maxRss > 0 && rssBytes > 0 ? Math.max(2, Math.round((rssBytes / maxRss) * 100)) : 0,
      color,
    };
  });

  const barDenom = Math.max(budgetBytes, totalRssBytes);
  const segments = instances
    .filter((i) => i.measured && i.rssBytes > 0 && barDenom > 0)
    .map((i) => ({
      key: i.key,
      resource: i.resource,
      ownerLabel: i.ownerLabel,
      rssBytes: i.rssBytes,
      memoryFormatted: i.memoryFormatted,
      widthPercent: (i.rssBytes / barDenom) * 100,
      color: i.color,
      heavy: i.heavy,
    }));

  const totalCpuPercent = Math.round(totalCpuSum * 10) / 10;

  return {
    unsupported: false,
    empty: instances.length === 0,
    at: usage.at || null,
    totalRssBytes,
    budgetBytes,
    totalFormatted: formatBytes(totalRssBytes),
    budgetFormatted: formatBytes(budgetBytes),
    usedPercent,
    overBudget,
    totalCpuPercent,
    totalCpuFormatted: formatCpu(totalCpuPercent),
    segments,
    instances,
    lanes,
    heavyLanes,
  };
}
