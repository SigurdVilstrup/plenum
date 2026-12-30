import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { git } from './run.mjs';
import { classifyAuthorship, listWorktrees, parseNumstat, teamBranch, resolveTeamRef } from './board.mjs';
import { sanitizeStatsGroups } from '../prefs.mjs';

const DAY = 86400000;
const MIN_WEEKS = 8;
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayNum = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); // local calendar day
const addTo = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
/** Map<dayNum, net> -> [[days since day0, net], ...]; a commit dated after now lands on today. */
const sparse = (map, day0, days) => [...map].map(([d, v]) => [Math.min(d - day0, days - 1), v]).sort((x, y) => x[0] - y[0]);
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
 * size: lines in the tip today (generated files left out). With it, the daily line count is exact going back;
 * without it, it counts up from zero (your own net lines in "Just you").
 * Line growth comes back as sparse per-day net changes (dayNet: [[day index from day0, net]]) for the repo,
 * each person and agents/bots, so the chart can draw any range at day resolution.
 */
export function computeStats(commits, { merges = 0, now = Date.now(), groups = [], me = null, size = null } = {}) {
  const groupByRaw = buildGroupIndex(groups);
  const isMe = meMatcher(me);
  const people = new Map();
  const tools = new Map();
  const files = new Map();
  const perDay = new Set();
  const byWeek = new Map(); // monday key -> { counts: Map<tool, n>, added, deleted }
  const byDay = new Map(); // dayNum -> net lines
  const agentByDay = new Map();
  const personDays = new Map(); // person key -> Map<dayNum, net>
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
    const wk = byWeek.get(wkKey) || { counts: new Map(), added: 0, deleted: 0 };
    wk.counts.set(tool, (wk.counts.get(tool) || 0) + 1);
    wk.added += a;
    wk.deleted += d;
    byWeek.set(wkKey, wk);
    const day = dayNum(when);
    addTo(byDay, day, a - d);

    // Agent-authored commits and [bot] accounts count in the totals, not as people.
    if (who.kind === 'agent' || who.kind === 'mixed' || /\[bot\]/i.test(`${c.name} ${c.email}`)) {
      agentCommits++;
      addTo(agentByDay, day, a - d);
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
      last: 0,
    };
    if (!p.email && cleanEmail) p.email = cleanEmail;
    if (cleanEmail && !p.emails.some((e) => e.toLowerCase() === cleanEmail.toLowerCase())) p.emails.push(cleanEmail);
    const id = p._idMap.get(rawKey) || { key: rawKey, name: String(c.name || '').trim(), email: cleanEmail, commits: 0 };
    id.commits++;
    p._idMap.set(rawKey, id);
    p.commits++; p.added += a; p.deleted += d;
    p.last = Math.max(p.last, c.at);
    if (who.kind !== 'human') p.withAgent++;
    people.set(key, p);
    if (!personDays.has(key)) personDays.set(key, new Map());
    addTo(personDays.get(key), day, a - d);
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

  const today = dayNum(new Date(now));
  const day0 = count ? Math.min(dayNum(new Date(first * 1000)), today) : today;
  const days = today - day0 + 1;
  const weeks = weekKeys.map((week) => {
    const w = byWeek.get(week);
    const counts = {};
    for (const [t, n] of w?.counts || []) counts[fold(t)] = (counts[fold(t)] || 0) + n;
    return { week, counts, added: w?.added || 0, deleted: w?.deleted || 0 };
  });

  const allPeople = [...people.values()]
    .map(({ _idMap, ...rest }) => ({
      ...rest,
      identities: [..._idMap.values()].sort((x, y) => y.commits - x.commits),
      dayNet: sparse(personDays.get(rest.key), day0, days),
    }))
    .sort((x, y) => y.commits - x.commits || (y.added - y.deleted) - (x.added - x.deleted) || x.name.localeCompare(y.name));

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
    day0: dayKey(new Date(day0 * DAY + DAY / 2)),
    days,
    dayNet: sparse(byDay, day0, days),
    agentDayNet: sparse(agentByDay, day0, days),
    size,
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

/** Lines in `ref` today, generated files left out. */
async function linesAt(ref, cwd) {
  const empty = (await git(['hash-object', '-t', 'tree', '/dev/null'], cwd)).trim();
  let n = 0;
  for (const [file, s] of parseNumstat(await git(['diff', '--numstat', empty, ref], cwd))) if (!isGenerated(file)) n += s.added;
  return n;
}

const LOG_FORMAT = `--format=${SEP}%aN${FIELD}%aE${FIELD}%at${FIELD}%ai${FIELD}%s${FIELD}%b${FIELD}`;
const logCommits = async (args, cwd) => parseLog(await git(['log', '--no-merges', '-n', String(STATS_LIMIT), '--numstat', LOG_FORMAT, ...args], cwd));

// Diffing every commit is the slow part, so parsed history is kept per repo and scope (in memory and on disk)
// and later loads only read commits that are new since then.
const history = new Map(); // cache key -> { tips, commits, merges, size }

function cacheFile(cacheDir, key) {
  return cacheDir ? path.join(cacheDir, `${crypto.createHash('sha1').update(key).digest('hex')}.json.gz`) : null;
}

async function readHistory(file) {
  if (!file) return null;
  try {
    const raw = JSON.parse(zlib.gunzipSync(await fs.promises.readFile(file)).toString('utf8'));
    if (raw.v !== 1) return null;
    return { ...raw, commits: raw.commits.map((c) => ({ ...c, files: new Map(c.files) })) };
  } catch { return null; }
}

function writeHistory(file, h) {
  if (!file) return;
  const json = JSON.stringify({ ...h, v: 1, commits: h.commits.map((c) => ({ ...c, files: [...c.files] })) });
  zlib.gzip(json, async (err, buf) => {
    if (err) return;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, buf);
    } catch { /* cache only */ }
  });
}

/** Commits reachable from revs, reusing what was read last time when every old tip is still in the new history. */
async function loadHistory(top, revs, { cacheDir, withSize }) {
  const single = revs.length === 1;
  const out = await git(single ? ['rev-parse', '--verify', `${revs[0]}^{commit}`] : ['for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/remotes'], top);
  const tips = [...new Set(out.split('\n').map((x) => x.trim()).filter(Boolean))].sort();
  if (!tips.length) return { tips, commits: [], merges: 0, size: null };
  const key = `${top}\0${revs.join(' ')}`;
  const file = cacheFile(cacheDir, key);
  const old = history.get(key) || await readHistory(file);
  let h = old;
  if (!old || old.tips.join() !== tips.join()) {
    let commits = null;
    if (old?.tips.length) {
      try {
        // Nothing dropped out of the history (no force-push, no deleted unmerged branch): read only the new commits.
        if ((await git(['rev-list', '--count', ...old.tips, '--not', ...tips], top)).trim() === '0') {
          commits = [...await logCommits([...tips, '--not', ...old.tips], top), ...old.commits].slice(0, STATS_LIMIT);
        }
      } catch { /* old tips gone: read it all */ }
    }
    commits ||= await logCommits(tips, top);
    const merges = parseInt((await git(['rev-list', '--count', '--merges', ...tips], top)).trim(), 10) || 0;
    h = { tips, commits, merges, size: null };
  }
  const needSize = withSize && h.size == null;
  if (needSize) h = { ...h, size: await linesAt(tips[0], top) };
  if (h !== old || needSize) {
    history.set(key, h);
    if (history.size > 8) history.delete(history.keys().next().value);
    writeHistory(file, h);
  }
  return h;
}

/**
 * scope 'protected' = history of the team branch; 'all' = every local and remote branch.
 * me: { emails, names } limits everything to your own commits.
 * cacheDir: where parsed history is kept between launches (optional).
 * ponytail: newest STATS_LIMIT commits only; page it if repos get bigger.
 */
export async function loadStats(repoPath, scope = 'protected', { groups, getGroups, me = null, cacheDir = null } = {}) {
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
  let h = { commits: [], merges: 0, size: null };
  try {
    // Branches overlap, so a line count is only exact for one ref: the team tip.
    h = await loadHistory(top, revs, { cacheDir, withSize: scope !== 'all' });
  } catch { /* no commits yet */ }
  const { commits, merges } = h;
  const size = scope !== 'all' && !me ? h.size : null;
  return { scope, root: primary, teamRef, limit: STATS_LIMIT, truncated: commits.length >= STATS_LIMIT, ...computeStats(commits, { merges, groups: resolvedGroups, me, size }) };
}
