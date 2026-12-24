import { laneRunState } from './protected-row.js';

const base = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();

// Lower sorts first: what needs you, then what runs, then what is quiet.
const RANK = { failed: 0, paused: 1, half: 2, running: 3, agent: 4, working: 5, idle: 6, merged: 7 };

/** One lane across repos: the worst state of its halves, with "half" when only some are merged. */
function laneStatus(halves) {
  const runs = halves.map((h) => laneRunState(h.lane));
  if (runs.includes('failed')) return 'failed';
  if (halves.some((h) => h.lane.operation)) return 'paused';
  const merged = halves.filter((h) => h.lane.readiness === 'safe').length;
  if (merged && merged < halves.length) return 'half';
  if (runs.includes('running') || runs.includes('starting')) return 'running';
  if (merged === halves.length) return 'merged';
  if (halves.some((h) => h.lane.authorship === 'agent')) return 'agent';
  if (halves.some((h) => h.lane.dirty || h.lane.ahead)) return 'working';
  return 'idle';
}

/** Main's own commits, newest first: its first-parent chain within the loaded history. */
function mainLine(commits, head, max = 12) {
  const byId = new Map(commits.map((c) => [c.id, c]));
  const out = [];
  for (let c = byId.get(head); c && out.length < max; c = byId.get(c.parents?.[0])) out.push(c);
  return out;
}

/**
 * Where each lane leaves main, for the card's small graph: `at` is the index in `history`
 * (newest first) of the commit it forked from, -1 when that is older than the loaded history;
 * `own` is how many of the lane's commits sit on top of it.
 */
function laneForks(b, history) {
  const onMain = new Map(history.map((c, i) => [c.id, i]));
  const byId = new Map((b?.commits || []).map((c) => [c.id, c]));
  return (b?.lanes?.slice(1) || []).map((lane) => {
    let own = 0;
    let c = byId.get(lane.head);
    while (c && !onMain.has(c.id)) { own++; c = byId.get(c.parents?.[0]); }
    return { lane, at: c ? onMain.get(c.id) : -1, own: c ? own : Math.max(own, lane.ahead || 0) };
  });
}

/**
 * Map of a project: one column per repo, and each lane once, spanning the columns of the
 * repos that hold its worktree folder. `boards` maps repo path → board (missing = not loaded).
 */
export function projectMapModel(repos, boards) {
  const cols = repos.map((path) => {
    const b = boards[path] || null;
    const main = b?.lanes?.[0] || null;
    const history = mainLine(b?.commits || [], main?.head);
    return { path, name: base(path), board: b, main, history, last: history[0] || null, forks: laneForks(b, history) };
  });
  const byFolder = new Map();
  cols.forEach((c, col) => {
    for (const lane of c.board?.lanes?.slice(1) || []) {
      const key = base(lane.path);
      if (!byFolder.has(key)) byFolder.set(key, []);
      byFolder.get(key).push({ col, repo: c.path, lane });
    }
  });
  const lanes = [...byFolder].map(([folder, halves]) => ({
    folder,
    name: halves[0].lane.branch || halves[0].lane.name,
    halves,
    from: halves[0].col,
    to: halves[halves.length - 1].col,
    status: laneStatus(halves),
  }));
  lanes.sort((a, b) => RANK[a.status] - RANK[b.status] || b.halves.length - a.halves.length || a.name.localeCompare(b.name));
  return { cols, lanes };
}

/**
 * One commit list from several repos, for the graph of a lane that spans them. The first
 * part is the repo the tab shows and keeps its uncommitted rows on top; the others add
 * their commits only. Each repo keeps its own order and moves to graph columns right of
 * the previous repo's, and the lists interleave newest first. A part's `tag` is copied onto
 * its commits as `repoTag`, so rows can say where they come from.
 */
export function mergeRepoHistories(parts) {
  const [own, ...rest] = parts;
  const wip = own.commits.filter((c) => c.isWIP);
  let offset = 0;
  const lists = parts.map((p, i) => {
    const list = p.commits.filter((c) => !c.isWIP);
    const shift = offset;
    offset += 1 + Math.max(0, ...p.commits.map((c) => c.lane || 0));
    return i === 0 && !p.tag ? list : list.map((c) => ({ ...c, lane: c.lane + shift, repoTag: p.tag }));
  });
  if (!rest.length) return own.commits;
  const out = [...wip];
  const at = lists.map(() => 0);
  for (;;) {
    let pick = -1;
    lists.forEach((l, i) => {
      if (at[i] < l.length && (pick < 0 || (l[at[i]].at || 0) > (lists[pick][at[pick]].at || 0))) pick = i;
    });
    if (pick < 0) return out;
    out.push(lists[pick][at[pick]++]);
  }
}
