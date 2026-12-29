import path from 'node:path';
import { git } from './run.mjs';
import { classifyAuthorship, listWorktrees, parseNumstat, teamBranch, resolveTeamRef } from './board.mjs';
import { sanitizeStatsGroups } from '../prefs.mjs';

const DAY = 86400000;
const MIN_WEEKS = 8;
const PICKABLE = 12; // people who get a weekly series for the contributor picker
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monday = (d) => { const m = new Date(d); m.setHours(12, 0, 0, 0); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m; };

// Lockfiles, minified bundles, source maps and vendored folders: lines nobody wrote by hand.
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|Podfile\.lock|Package\.resolved|flake\.lock)$|\.min\.(js|css)$|\.map$|(^|\/)(node_modules|vendor|dist)\//;
export const isGenerated = (file) => GENERATED.test(file);

/** Stable raw contributor key: lowercase email when present, otherwise `name:<lowercase>`. */
export function rawAuthorKey(name, email) {
  const e = String(email || '').trim().toLowerCase();
  if (e) return e;
  const n = String(name || '').trim().toLowerCase();
  return n ? `name:${n}` : 'unknown';
}

function buildGroupIndex(groups) {
  const map = new Map();
  for (const [i, g] of sanitizeStatsGroups(groups).entries()) {
    const entry = { key: `group:${i}`, name: g.name, groupKeys: g.keys };
    for (const rk of g.keys) map.set(rk, entry);
  }
  return map;
}

/** Matcher for "Just you": any of your emails, or a combined identity that holds one. Names only match
 * commits without an email, so another "Your Name" with a different address isn't counted as you. */
function meMatcher(me) {
  if (!me) return null;
  const emails = new Set((me.emails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const names = new Set((me.names || []).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const keys = new Set([...emails, ...[...names].map((n) => `name:${n}`)]);
  return (c, rawKey, grp) => keys.has(rawKey) || Boolean(grp?.groupKeys.some((k) => keys.has(k)));
}

/** Weekday (0 = Monday) and hour on the author's clock, read from %ai ("2026-11-12 09:00:00 +0100");
 * commits without one fall back to this machine's clock. */
function authorSlot(c) {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):/.exec(c.ad || '');
  if (m) return [(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getDay() + 6) % 7, Number(m[4])];
  const d = new Date(c.at * 1000);
  return [(d.getDay() + 6) % 7, d.getHours()];
}

/**
 * Pure: commits -> everything the Statistics page draws.
 * commit: { name, email, at (unix s), ad (%ai, the author's local time), subject, body, files: Map<path, {added, deleted}> }
 * size: lines in the tip today (generated files left out). With it, the weekly line count is exact going back;
 * without it, it counts up from zero (your own net lines in "Just you").
 */
export function computeStats(commits, { merges = 0, now = Date.now(), groups = [], me = null, size = null } = {}) {
  const groupByRaw = buildGroupIndex(groups);
  const isMe = meMatcher(me);
  const people = new Map();
  const tools = new Map();
  const files = new Map();
  const perDay = new Set();
  const byWeek = new Map(); // monday key -> { counts: Map<tool, n>, added, deleted, people: Map<key, net> }
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const kinds = { human: 0, assisted: 0, agent: 0, mixed: 0 };
  let count = 0;
  let agentCommits = 0;
  let added = 0;
  let deleted = 0;
  let first = Infinity;
  let last = 0;

  for (const c of commits) {
    const rawKey = rawAuthorKey(c.name, c.email);
    const grp = groupByRaw.get(rawKey);
    if (isMe && !isMe(c, rawKey, grp)) continue;
    count++;
    let a = 0;
    let d = 0;
    for (const [p, s] of c.files) {
      if (isGenerated(p)) continue;
      a += s.added;
      d += s.deleted;
      const f = files.get(p) || { path: p, commits: 0, added: 0, deleted: 0 };
      f.commits++; f.added += s.added; f.deleted += s.deleted;
      files.set(p, f);
    }
    added += a;
    deleted += d;
    const when = new Date(c.at * 1000);
    first = Math.min(first, c.at);
    last = Math.max(last, c.at);
    perDay.add(dayKey(when));
    const [dow, hour] = authorSlot(c);
    heat[dow][hour]++;

    const who = classifyAuthorship(c.name, c.email, c.body);
    kinds[who.kind]++;
    const tool = who.tool || 'Human';
    tools.set(tool, (tools.get(tool) || 0) + 1);
    const wkKey = dayKey(monday(when));
    const wk = byWeek.get(wkKey) || { counts: new Map(), added: 0, deleted: 0, people: new Map() };
    wk.counts.set(tool, (wk.counts.get(tool) || 0) + 1);
    wk.added += a;
    wk.deleted += d;
    byWeek.set(wkKey, wk);

    // Agent-authored commits and [bot] accounts count in the totals, not as people.
    if (who.kind === 'agent' || who.kind === 'mixed' || /\[bot\]/i.test(`${c.name} ${c.email}`)) {
      agentCommits++;
      continue;
    }
    const key = grp ? grp.key : rawKey;
    const cleanEmail = String(c.email || '').trim();
    const p = people.get(key) || {
      key,
      name: grp ? grp.name : (String(c.name || '').trim() || cleanEmail || 'Unknown'),
      email: cleanEmail,
      emails: [],
      keys: grp ? [...grp.groupKeys] : [rawKey],
      groupKeys: grp ? [...grp.groupKeys] : null,
      _idMap: new Map(),
      commits: 0,
      added: 0,
      deleted: 0,
      withAgent: 0,
    };
    if (!p.email && cleanEmail) p.email = cleanEmail;
    if (cleanEmail && !p.emails.some((e) => e.toLowerCase() === cleanEmail.toLowerCase())) p.emails.push(cleanEmail);
    const id = p._idMap.get(rawKey) || { key: rawKey, name: String(c.name || '').trim(), email: cleanEmail, commits: 0 };
    id.commits++;
    p._idMap.set(rawKey, id);
    p.commits++; p.added += a; p.deleted += d;
    if (who.kind !== 'human') p.withAgent++;
    people.set(key, p);
    wk.people.set(key, (wk.people.get(key) || 0) + a - d);
  }

  // One bucket per week from the first commit's Monday to this Monday, at least MIN_WEEKS.
  const weekKeys = [];
  const thisMonday = monday(new Date(now));
  const firstMonday = count ? monday(new Date(first * 1000)) : thisMonday;
  for (let m = thisMonday, i = 0; i < MIN_WEEKS || m >= firstMonday; i++) {
    weekKeys.unshift(dayKey(m));
    m = new Date(m.getTime() - 7 * DAY);
    m.setHours(12, 0, 0, 0);
  }

  // Commits by tool: Human first, then the five busiest tools, the rest folded into Other.
  const ranked = [...tools.entries()].filter(([t]) => t !== 'Human').sort((x, y) => y[1] - x[1]);
  const named = new Set(ranked.slice(0, 5).map(([t]) => t));
  const fold = (t) => (t === 'Human' || named.has(t) ? t : 'Other');
  const totals = {};
  for (const [t, n] of tools) totals[fold(t)] = (totals[fold(t)] || 0) + n;
  const toolOrder = [...(totals.Human ? ['Human'] : []), ...ranked.slice(0, 5).map(([t]) => t), ...(totals.Other ? ['Other'] : [])];

  const net = weekKeys.map((k) => { const w = byWeek.get(k); return w ? w.added - w.deleted : 0; });
  const sizes = [];
  if (size != null) {
    let s = size;
    for (let i = net.length - 1; i >= 0; i--) { sizes[i] = s; s -= net[i]; }
  } else {
    net.reduce((s, n, i) => (sizes[i] = s + n), 0);
  }
  const weeks = weekKeys.map((week, i) => {
    const w = byWeek.get(week);
    const counts = {};
    for (const [t, n] of w?.counts || []) counts[fold(t)] = (counts[fold(t)] || 0) + n;
    return { week, counts, added: w?.added || 0, deleted: w?.deleted || 0, size: sizes[i] };
  });

  const allPeople = [...people.values()]
    .map(({ _idMap, ...rest }) => ({ ...rest, identities: [..._idMap.values()].sort((x, y) => y.commits - x.commits) }))
    .sort((x, y) => y.commits - x.commits || (y.added - y.deleted) - (x.added - x.deleted) || x.name.localeCompare(y.name));
  for (const p of allPeople.slice(0, PICKABLE)) {
    let run = 0;
    p.weekNet = weekKeys.map((k) => (run += byWeek.get(k)?.people.get(p.key) || 0));
  }

  return {
    commits: count,
    merges,
    added,
    deleted,
    activeDays: perDay.size,
    first: count ? first : null,
    last: count ? last : null,
    kinds,
    aiCommits: kinds.assisted + kinds.agent + kinds.mixed,
    agentCommits,
    people: allPeople,
    tools: toolOrder,
    totals,
    weeks,
    firstWeek: count ? dayKey(firstMonday) : null,
    anchored: size != null,
    files: [...files.values()].sort((x, y) => y.commits - x.commits || (y.added + y.deleted) - (x.added + x.deleted)).slice(0, 10),
    heat,
    heatPeak: heatPeak(heat),
  };
}

/** Busiest weekday×hour cell, or null when the grid is empty. */
export function heatPeak(heat) {
  let day = 0;
  let hour = 0;
  let n = 0;
  for (let d = 0; d < heat.length; d++) {
    for (let h = 0; h < heat[d].length; h++) {
      if (heat[d][h] > n) {
        n = heat[d][h];
        day = d;
        hour = h;
      }
    }
  }
  return n > 0 ? { day, hour, n } : null;
}

const SEP = '\x1e';
const FIELD = '\x1f';
export const STATS_LIMIT = 20000;

/** Parse `git log --numstat` output produced by loadStats' format. */
export function parseLog(raw) {
  return raw.split(SEP).slice(1).map((chunk) => {
    const [name, email, at, ad, subject, body, numstat = ''] = chunk.split(FIELD);
    return { name, email, at: Number(at), ad, subject, body, files: parseNumstat(numstat) };
  });
}

const linesCache = new Map(); // tip sha -> line count; a tip's tree never changes

/** Lines in `ref` today, generated files left out. */
async function linesAt(ref, cwd) {
  const sha = (await git(['rev-parse', ref], cwd)).trim();
  if (linesCache.has(sha)) return linesCache.get(sha);
  const empty = (await git(['hash-object', '-t', 'tree', '/dev/null'], cwd)).trim();
  let n = 0;
  for (const [file, s] of parseNumstat(await git(['diff', '--numstat', empty, ref], cwd))) if (!isGenerated(file)) n += s.added;
  if (linesCache.size > 50) linesCache.clear();
  linesCache.set(sha, n);
  return n;
}

/**
 * scope 'protected' = history of the team branch; 'all' = every local and remote branch.
 * me: { emails, names } limits everything to your own commits.
 * ponytail: newest STATS_LIMIT commits only; page it or cache by head sha if repos get bigger.
 */
export async function loadStats(repoPath, scope = 'protected', { groups, getGroups, me = null } = {}) {
  const cwd = path.resolve(repoPath);
  const top = (await git(['rev-parse', '--show-toplevel'], cwd)).trim();
  // Prefs (lanesFolder, statsGroups) key off the primary checkout, not a lane worktree path.
  let primary = top;
  try {
    const { trees } = await listWorktrees(top);
    if (trees[0]?.path) primary = trees[0].path;
  } catch { /* keep top */ }
  const resolvedGroups = typeof getGroups === 'function'
    ? (getGroups(primary) || getGroups(top) || [])
    : (groups || []);
  const team = (await teamBranch(top)).name;
  const teamRef = await resolveTeamRef(team, top);
  const revs = scope === 'all' ? ['--branches', '--remotes'] : [teamRef];
  let commits = [];
  let merges = 0;
  let size = null;
  try {
    const fmt = `--format=${SEP}%aN${FIELD}%aE${FIELD}%at${FIELD}%ai${FIELD}%s${FIELD}%b${FIELD}`;
    commits = parseLog(await git(['log', '--no-merges', '-n', String(STATS_LIMIT), '--numstat', fmt, ...revs], top));
    merges = parseInt((await git(['rev-list', '--count', '--merges', ...revs], top)).trim(), 10) || 0;
    // Branches overlap, so a line count is only exact for one ref: the team tip.
    if (scope !== 'all' && !me) size = await linesAt(teamRef, top);
  } catch { /* no commits yet */ }
  return { scope, root: primary, teamRef, limit: STATS_LIMIT, truncated: commits.length >= STATS_LIMIT, ...computeStats(commits, { merges, groups: resolvedGroups, me, size }) };
}
