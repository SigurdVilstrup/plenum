import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { git, gitOk } from './run.mjs';
import { loadManifest } from '../lane/manifest.mjs';
import { laneStatus } from '../lane/status.mjs';
import { getProc, getLastTest } from '../lane/supervisor.mjs';
import { runningAgents, agentsInLane } from '../lane/agents.mjs';
import { assignColumns } from './graph-columns.mjs';
import { BASELINE_KEY, LEGACY_TEAM_BRANCH_KEY, TEAM_BRANCH_KEY, manifestPath } from '../paths.mjs';
import { probeOrigin } from './remote-health.mjs';

/** SHA-256 of trimmed lowercase email for Gravatar (empty if no email). */
export function emailAvatarHash(email) {
  const e = String(email || '').trim().toLowerCase();
  return e ? createHash('sha256').update(e).digest('hex') : '';
}

/** Marker written after createLane/repairLane applies setup + env.copy. */
export const PREPARED_STAMP = path.join('.plenum', 'prepared');

/** True when a worktree has been opened as a lane (stamp / env.copy), or is Protected. */
export function isLanePrepared(manifest, lanePath, isPrimary = false) {
  if (!manifest) return false;
  if (isPrimary) return true;
  const root = path.resolve(lanePath);
  const stamp = path.join(root, PREPARED_STAMP);
  if (fs.existsSync(stamp)) return true;
  const copies = (manifest.env?.copy || []).filter((rel) => typeof rel === 'string' && rel.trim());
  if (!copies.length) {
    // No env.copy and no stamp: treat as unprepared when setup exists (must Open as lane / Repair).
    return !manifest.setup;
  }
  for (const rel of copies) {
    const dest = path.resolve(lanePath, rel);
    if (!dest.startsWith(root + path.sep) && dest !== root) return false;
    if (!fs.existsSync(dest)) return false;
  }
  return true;
}

const AGENT_TOOLS = [
  ['claude', 'Claude'],
  ['cursor', 'Cursor'],
  ['copilot', 'Copilot'],
  // Specific product names before vendor domains (openai.com would steal Codex).
  ['codex', 'Codex'],
  ['chatgpt', 'GPT'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini'],
  ['muse', 'Muse'],
  ['windsurf', 'Windsurf'],
  ['cascade', 'Windsurf'],
  ['devin', 'Devin'],
  ['aider', 'Aider'],
  ['gpt', 'GPT'],
];

function toolName(text) {
  const hay = String(text || '').toLowerCase();
  return AGENT_TOOLS.find(([k]) => hay.includes(k))?.[1] ?? null;
}

export function classifyAuthorship(name, email, body) {
  const keys = ['co-authored-by:', 'made-with:', 'generated-with:', 'assisted-by:'];
  const trailers = String(body || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => keys.some((k) => l.toLowerCase().startsWith(k)))
    .map((l) => {
      const lower = l.toLowerCase();
      const key = keys.find((k) => lower.startsWith(k));
      return l.slice(key.length).trim();
    });
  const authorTool = toolName(name) || toolName(email);
  const agentTrailer = trailers.map(toolName).find(Boolean);
  const humanTrailer = trailers.some((t) => !toolName(t));
  if (authorTool && humanTrailer) return { kind: 'mixed', tool: authorTool };
  if (authorTool) return { kind: 'agent', tool: authorTool };
  if (agentTrailer) return { kind: 'assisted', tool: agentTrailer };
  return { kind: 'human', tool: null };
}

function parseWorktrees(text) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur?.path) out.push(cur);
    cur = null;
  };
  for (const line of text.split('\n')) {
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      cur = { path: line.slice(9), head: '', branch: null };
    } else if (line.startsWith('HEAD ') && cur) {
      cur.head = line.slice(5);
    } else if (line.startsWith('branch ') && cur) {
      const ref = line.slice(7);
      cur.branch = ref.startsWith('refs/heads/') ? ref.slice(11) : ref;
    } else if (line === 'detached' && cur) {
      cur.branch = null;
    }
  }
  flush();
  return out;
}

/** Resolve repo toplevel + porcelain worktrees (cheap allowlist for WIP file IPC). */
export async function listWorktrees(repoPath) {
  const opened = path.resolve(repoPath);
  const top = (await git(['rev-parse', '--show-toplevel'], opened)).trim();
  const trees = parseWorktrees(await git(['worktree', 'list', '--porcelain'], top));
  return { top, trees };
}

/** Ensure cwd is a worktree of root — never call full loadBoard for this. */
export async function assertOpenWorktree(root, cwdArg) {
  const cwd = fs.realpathSync.native(path.resolve(String(cwdArg || root)));
  const { top, trees } = await listWorktrees(root);
  const rootAbs = fs.realpathSync.native(path.resolve(top));
  if (cwd === rootAbs || trees.some((t) => fs.realpathSync.native(path.resolve(t.path)) === cwd)) {
    return cwd;
  }
  throw new Error('Not an open worktree.');
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

async function branchExists(name, cwd) {
  if (!name) return false;
  return (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`], cwd))
    || gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], cwd);
}

async function detectTeamBranch(cwd) {
  try {
    const raw = (await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd)).trim();
    if (raw) return raw.startsWith('origin/') ? raw.slice(7) : raw;
  } catch { /* fall through */ }
  for (const c of ['main', 'master', 'develop']) {
    if (await branchExists(c, cwd)) return c;
  }
  try {
    const h = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).trim();
    return h === 'HEAD' ? 'main' : h;
  } catch {
    return 'main';
  }
}

/** Local `git config plenum.teamBranch` wins when the ref exists (legacy `overlook.teamBranch` ok). */
export async function teamBranch(cwd) {
  for (const key of [TEAM_BRANCH_KEY, LEGACY_TEAM_BRANCH_KEY]) {
    try {
      const override = (await git(['config', '--local', '--get', key], cwd)).trim();
      if (override && await branchExists(override, cwd)) {
        return { name: override, source: 'override' };
      }
    } catch { /* try next */ }
  }
  return { name: await detectTeamBranch(cwd), source: 'detected' };
}

export async function setTeamBranch(repoPath, name) {
  const cwd = path.resolve(repoPath);
  const branch = String(name || '').trim();
  if (!branch) {
    for (const key of [TEAM_BRANCH_KEY, LEGACY_TEAM_BRANCH_KEY]) {
      try { await git(['config', '--local', '--unset', key], cwd); } catch { /* none */ }
    }
    return loadBoard(cwd);
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) throw new Error('Invalid branch name.');
  if (!(await branchExists(branch, cwd))) throw new Error(`Branch ${branch} not found locally or on origin.`);
  try { await git(['config', '--local', '--unset', LEGACY_TEAM_BRANCH_KEY], cwd); } catch { /* none */ }
  await git(['config', '--local', TEAM_BRANCH_KEY, branch], cwd);
  return loadBoard(cwd);
}

/** Extra comparison tips from local `git config plenum.baseline` (multi-valued). Team branch and missing refs drop out. */
async function baselines(cwd, team) {
  let raw = '';
  try { raw = await git(['config', '--local', '--get-all', BASELINE_KEY], cwd); } catch { return []; }
  const out = [];
  for (const name of new Set(raw.split(/\n/).map((s) => s.trim()).filter(Boolean))) {
    if (name === team || !(await branchExists(name, cwd))) continue;
    out.push({ name, ref: await resolveTeamRef(name, cwd) });
  }
  return out;
}

/** Replace the comparison baselines for this repo. Comparison only - no protected rules. */
export async function setBaselines(repoPath, names) {
  const cwd = path.resolve(repoPath);
  const list = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean))];
  for (const name of list) {
    if (!/^[A-Za-z0-9._/-]+$/.test(name)) throw new Error('Invalid branch name.');
    if (!(await branchExists(name, cwd))) throw new Error(`Branch ${name} not found locally or on origin.`);
  }
  try { await git(['config', '--local', '--unset-all', BASELINE_KEY], cwd); } catch { /* none */ }
  for (const name of list) await git(['config', '--local', '--add', BASELINE_KEY, name], cwd);
  return loadBoard(cwd);
}

export async function resolveTeamRef(branch, cwd) {
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd)) {
    return `origin/${branch}`;
  }
  return branch;
}

async function countRange(range, cwd) {
  try {
    return parseInt((await git(['rev-list', '--count', range], cwd)).trim(), 10) || 0;
  } catch {
    return 0;
  }
}

/** Commits on HEAD not yet on origin/<branch> (Push affordance). Falls back to teamRef..HEAD before first push. */
async function countUnpushed(branch, teamRef, cwd) {
  if (!branch) return 0;
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd)) {
    return countRange(`origin/${branch}..HEAD`, cwd);
  }
  return countRange(`${teamRef}..HEAD`, cwd);
}

/** Parse `git status --porcelain` into path + XY code. */
export function parseDirty(text) {
  if (!text) return [];
  return text.split(/\n/).flatMap((line) => {
    const m = /^(..)\s(.*)$/.exec(line);
    if (!m) return [];
    let file = m[2];
    if (file.includes(' -> ')) file = file.slice(file.lastIndexOf(' -> ') + 4);
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    return file ? [{ path: file, code: m[1] }] : [];
  });
}

export function parseNumstat(text) {
  const out = new Map();
  if (!text?.trim()) return out;
  for (const line of text.split(/\n/).filter(Boolean)) {
    const [a, d, ...rest] = line.split('\t');
    if (!rest.length) continue;
    let file = rest.join('\t');
    if (file.includes(' => ')) {
      const right = file.split(' => ').pop();
      file = right.replace(/^[^{]*\{/, '').replace(/\}[^}]*$/, '');
    }
    const added = a === '-' ? 0 : Number(a) || 0;
    const deleted = d === '-' ? 0 : Number(d) || 0;
    out.set(file, { added, deleted });
  }
  return out;
}

async function enrichDirtyFiles(cwd, files, { contentCounts = true } = {}) {
  if (!files.length) return files;
  let stats = new Map();
  try {
    stats = parseNumstat(await git(['diff', '--numstat', 'HEAD'], cwd));
  } catch { /* empty or no HEAD */ }
  return files.map((f) => {
    let s = stats.get(f.path);
    if (!s && f.code === '??' && contentCounts) {
      try {
        const raw = fs.readFileSync(path.join(cwd, f.path), 'utf8');
        s = { added: raw.length ? raw.split(/\n/).length : 0, deleted: 0 };
      } catch {
        s = { added: 0, deleted: 0 };
      }
    }
    return { ...f, added: s?.added ?? 0, deleted: s?.deleted ?? 0 };
  });
}

/** Files changed in a commit, with +/- counts. */
export async function loadCommitChanges(repoPath, sha) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const metaRaw = (await git(['log', '-1', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct', id], cwd)).trim();
  const [full, short, subject, author, ct] = metaRaw.split('\x1f');
  if (!full) throw new Error('Invalid commit.');
  const authoredAt = parseInt(ct, 10) || 0;
  // name-status + numstat in parallel (git show drops numstat when both flags are set).
  const [nsText, numText] = await Promise.all([
    git(['diff-tree', '--no-commit-id', '--name-status', '-r', '-m', '--root', full], cwd).catch(() => ''),
    git(['diff-tree', '--no-commit-id', '--numstat', '-r', '-m', '--root', full], cwd).catch(() => ''),
  ]);
  const statusMap = new Map();
  for (const line of String(nsText || '').split(/\n/).filter(Boolean)) {
    const [code, ...paths] = line.split('\t');
    let file = paths[paths.length - 1] || '';
    if (!file) continue;
    statusMap.set(file, code.startsWith('R') || code.startsWith('C') ? code[0] : code);
  }
  const stats = parseNumstat(numText);
  const paths = new Set([...statusMap.keys(), ...stats.keys()]);
  const files = [...paths].filter(Boolean).sort().map((file) => {
    const code = statusMap.get(file) || 'M';
    const s = stats.get(file) || { added: 0, deleted: 0 };
    return { path: file, code, added: s.added, deleted: s.deleted };
  });
  return { sha: full, short, subject, author, authoredAt, authoredAtUtc: formatWhenUtc(authoredAt), files };
}

/** ponytail: cherry misses rewritten squash; upgrade is host PR API.
 *  Empty cherry means "no unique commits" - that is both a fresh lane and a
 *  fully-merged one. Reflog must show real work before we call it merged. */
async function isPatchMerged(branch, teamRef, cwd) {
  try {
    const raw = await git(['cherry', teamRef, branch], cwd);
    const lines = raw.split(/\n/).filter(Boolean);
    if (!lines.every((l) => l.startsWith('-'))) return false;
    if (lines.length > 0) return true;
    const reflog = await git(['reflog', 'show', branch, '--format=%gs'], cwd);
    return reflog.split(/\n/).some((l) => /^(commit|rebase|merge|pull|cherry-pick|reset)/i.test(l));
  } catch {
    return false;
  }
}

async function tipInfo(cwd) {
  try {
    const raw = await git(['log', '-1', '--format=%an%x1f%ae%x1f%b'], cwd);
    const [name, email, body = ''] = raw.split('\x1f');
    const who = classifyAuthorship(name, email, body);
    return { name, ...who };
  } catch {
    return null;
  }
}

async function shaSet(args, cwd) {
  try {
    const raw = await git(args, cwd);
    return new Set(raw.split(/\n/).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Absolute local date + time to the minute, one line (e.g. `9 Nov 14:22`). */
export function formatWhen(unix, now = Date.now()) {
  const at = Number(unix);
  if (!Number.isFinite(at) || at <= 0) return '';
  const d = new Date(at * 1000);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const date = d.toLocaleDateString(undefined, sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${date} ${time}`;
}

export function formatWhenUtc(unix) {
  const at = Number(unix);
  if (!Number.isFinite(at) || at <= 0) return '';
  return `${new Date(at * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
}

export function displayPath(p) {
  const home = os.homedir();
  if (p === home) return '~';
  if (p.startsWith(home + path.sep)) return '~' + p.slice(home.length);
  return p;
}

function folderLabel(treePath, primary, branch) {
  if (!branch) return displayPath(treePath);
  const primaryDir = path.dirname(primary);
  const obvious = [
    path.join(primary, '.worktrees', branch),
    path.join(primary, branch),
    path.join(primaryDir, branch),
  ];
  if (obvious.includes(treePath)) return null;
  if (treePath.startsWith(primaryDir + path.sep)) return treePath.slice(primaryDir.length + 1);
  return displayPath(treePath);
}

/** Parse `git log` %D decoration into graph ref pills. */
export function pills(decoration, team, primaryBranch, laneBranches) {
  if (!decoration?.trim()) return [];
  const parsed = [];
  for (const raw of decoration.split(',')) {
    let name = raw.trim();
    let tag = false;
    if (!name || name === 'HEAD' || name.endsWith('/HEAD')) continue;
    if (name.startsWith('HEAD -> ')) name = name.slice(8);
    if (name === 'HEAD' || name.endsWith('/HEAD')) continue;
    if (name.startsWith('tag: ')) {
      tag = true;
      name = name.slice(5);
    }
    const remote = name.startsWith('origin/');
    const local = !remote && !tag;
    parsed.push({
      name,
      primary: local && (name === team || name === primaryBranch),
      remote,
      tag,
      worktree: local && laneBranches.has(name) && name !== primaryBranch,
    });
  }
  // If local `main` is here, skip `origin/main` - same tip, one label is enough.
  const locals = new Set(parsed.filter((r) => !r.remote && !r.tag).map((r) => r.name));
  return parsed.filter((r) => {
    if (!r.remote) return true;
    const short = r.name.replace(/^origin\//, '');
    return !locals.has(short);
  });
}

/** All local + remote branches with where / vs-team / vs-upstream. */
export async function listBranches(cwd, lanes, team, teamRef, extra = []) {
  const byLane = new Map(lanes.filter((l) => l.branch).map((l) => [l.branch, l]));
  const locals = new Map();
  try {
    const raw = await git([
      'for-each-ref', 'refs/heads',
      '--format=%(refname:short)%09%(objectname)%09%(upstream:short)%09%(upstream:track)',
    ], cwd);
    for (const line of raw.split(/\n/).filter(Boolean)) {
      const [name, head, upstream = '', track = ''] = line.split('\t');
      let upstreamAhead = 0;
      let upstreamBehind = 0;
      const am = /ahead (\d+)/.exec(track);
      const bm = /behind (\d+)/.exec(track);
      if (am) upstreamAhead = Number(am[1]);
      if (bm) upstreamBehind = Number(bm[1]);
      const lane = byLane.get(name);
      locals.set(name, {
        name,
        short: name,
        remote: false,
        head: head || '',
        upstream: upstream || '',
        upstreamAhead,
        upstreamBehind,
        hasLane: Boolean(lane),
        laneIndex: lane ? lane.index : null,
        isPrimary: Boolean(lane?.isPrimary),
        isTeam: name === team,
        hasRemote: false,
        ahead: 0,
        behind: 0,
      });
    }
  } catch { /* empty */ }

  // Parallel ahead/behind vs team - sequential rev-list made checkout/update crawl on big repos.
  await Promise.all([...locals.values()].map(async (b) => {
    if (!b.head) return;
    try {
      const [ahead, behind] = await Promise.all([
        countRange(`${teamRef}..${b.name}`, cwd),
        countRange(`${b.name}..${teamRef}`, cwd),
      ]);
      b.ahead = ahead;
      b.behind = behind;
    } catch { /* empty */ }
    // Extra baselines (#46): one rev-list per branch per baseline.
    b.vs = {};
    await Promise.all(extra.map(async ({ name, ref }) => {
      try {
        const [behind, ahead] = (await git(['rev-list', '--left-right', '--count', `${ref}...${b.name}`], cwd))
          .trim().split(/\s+/).map(Number);
        b.vs[name] = { ahead: ahead || 0, behind: behind || 0 };
      } catch { /* ref went away mid-read */ }
    }));
  }));

  const remotes = [];
  try {
    const raw = await git([
      'for-each-ref', 'refs/remotes/origin',
      '--format=%(refname:short)%09%(objectname)',
    ], cwd);
    for (const line of raw.split(/\n/).filter(Boolean)) {
      const [name, head] = line.split('\t');
      // origin/HEAD shortens to bare "origin" - not a branch.
      if (!name || name === 'origin' || name.endsWith('/HEAD') || !name.startsWith('origin/')) continue;
      const short = name.slice('origin/'.length);
      if (locals.has(short)) {
        locals.get(short).hasRemote = true;
        continue;
      }
      // Skip vs-team counts on remote-only tips - Remotes are a separate fold-out; chips live on locals.
      remotes.push({
        name,
        short,
        remote: true,
        head: head || '',
        upstream: '',
        upstreamAhead: 0,
        upstreamBehind: 0,
        hasLane: false,
        laneIndex: null,
        isPrimary: false,
        isTeam: short === team,
        hasRemote: true,
        ahead: 0,
        behind: 0,
      });
    }
  } catch { /* empty */ }

  return [...locals.values(), ...remotes].sort((a, b) => {
    if (a.isTeam !== b.isTeam) return a.isTeam ? -1 : 1;
    if (a.hasLane !== b.hasLane) return a.hasLane ? -1 : 1;
    if (a.remote !== b.remote) return a.remote ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

async function history(cwd, lanes, team, teamRef, { limit = 120 } = {}) {
  const format = '%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1f%b';
  let raw;
  try {
    const n = Math.max(50, Math.min(5000, Number(limit) || 120));
    // Paginate the same set belongs() keeps: local branches (+ teamRef when it is
    // origin/…). `--all` burned the -n window on remote-tracking commits that the
    // filter drops, so "load older" looked dead (same rows, or hasMore stuck wrong).
    const args = ['log', '--date-order', '-n', String(n), '--branches'];
    if (teamRef) args.push(teamRef);
    args.push(`--pretty=format:${format}`);
    raw = await git(args, cwd);
  } catch {
    return { rows: [], scanned: 0 };
  }
  const teamSet = await shaSet(['rev-list', teamRef], cwd);
  const laneSets = new Map();
  for (const lane of lanes) {
    if (lane.index > 0 && lane.branch) {
      laneSets.set(lane.index, await shaSet(['rev-list', lane.branch, '--not', teamRef], cwd));
    }
  }
  let primaryOnly = new Set();
  if (lanes[0]?.branch) {
    primaryOnly = await shaSet(['rev-list', lanes[0].branch, '--not', teamRef], cwd);
  }

  // Include every local tip so the graph is a multi-branch overview (#18), not lane-only.
  const localHeads = new Set();
  const orphanSets = [];
  const allLocals = new Set();
  try {
    const tipRaw = await git(['for-each-ref', 'refs/heads', '--format=%(refname:short)%09%(objectname)'], cwd);
    const laneNames = new Set(lanes.map((l) => l.branch).filter(Boolean));
    for (const line of tipRaw.split(/\n/).filter(Boolean)) {
      const [name, head] = line.split('\t');
      if (!name) continue;
      allLocals.add(name);
      if (head) localHeads.add(head);
      if (laneNames.has(name) || name === team) continue;
      orphanSets.push(await shaSet(['rev-list', name, '--not', teamRef], cwd));
    }
  } catch { /* empty */ }

  // Membership only: which commits appear. Visual columns come from assignColumns below.
  // Initial window is small; UI can raise `historyLimit` to load older commits.
  function belongs(sha) {
    if (teamSet.has(sha)) return true;
    for (const lane of lanes) {
      if (lane.index > 0 && laneSets.get(lane.index)?.has(sha)) return true;
    }
    if (primaryOnly.has(sha)) return true;
    if (localHeads.has(sha)) return true;
    for (const s of orphanSets) {
      if (s.has(sha)) return true;
    }
    return false;
  }

  const heads = new Set([...lanes.map((l) => l.head).filter(Boolean), ...localHeads]);
  const laneBranches = allLocals.size ? allLocals : new Set(lanes.map((l) => l.branch).filter(Boolean));
  const primaryBranch = lanes[0]?.branch;
  const rows = [];

  for (const record of raw.split('\x1e').filter(Boolean)) {
    const parts = record.split('\x1f');
    if (parts.length < 7) continue;
    const [sha, parentsRaw, name, email, when, decoration, subject, body = ''] = parts;
    if (!belongs(sha)) continue;
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];
    const who = classifyAuthorship(name, email, body);
    const refs = pills(decoration, team, primaryBranch, laneBranches);
    const tip = heads.has(sha) || refs.some((r) => !r.tag);
    const at = parseInt(when, 10) || 0;
    rows.push({
      id: sha,
      lane: 0,
      subject,
      author: name,
      email,
      avatarHash: emailAvatarHash(email),
      kind: who.kind,
      tool: who.tool,
      when: formatWhen(at),
      at,
      parents,
      isWIP: false,
      isMerge: parents.length > 1,
      isTip: tip,
      danger: false,
      refs,
    });
  }

  // ponytail: packing cols are topology slots, not worktree indices. Tips usually
  // left-pack onto 0..k matching panel colors; remap packing→worktree if they diverge.
  const cols = assignColumns(rows.map((r) => ({ id: r.id, parents: r.parents })));
  for (const row of rows) row.lane = cols.get(row.id) ?? row.lane;

  // Mark commits not yet on origin/<branch> for graph chrome (#19).
  for (const lane of lanes) {
    if (!lane.branch) continue;
    if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${lane.branch}`], cwd))) continue;
    const pending = await shaSet(['rev-list', `origin/${lane.branch}..${lane.branch}`], cwd);
    for (const row of rows) {
      if (pending.has(row.id)) row.unpushed = true;
    }
  }

  // Pin WIP at the top (GitKraken-style) so dirty work is never buried mid-graph.
  const wips = [];
  for (const lane of lanes) {
    if (lane.dirty > 0 && lane.head) {
      wips.push({
        id: `wip-${lane.index}`,
        lane: lane.index,
        laneName: lane.name,
        subject: 'Working tree',
        dirtyCount: lane.dirty,
        author: '',
        kind: 'human',
        tool: null,
        when: '',
        at: 0,
        parents: [lane.head],
        isWIP: true,
        isMerge: false,
        isTip: false,
        danger: lane.isPrimary,
        // Prepared → lane mark; unprepared worktree → tree mark; primary stays blank in UI.
        prepared: Boolean(lane.prepared),
        refs: [],
      });
    }
  }
  if (wips.length) rows.unshift(...wips);
  return { rows, scanned: raw.split("\x1e").filter(Boolean).length };
}

/**
 * @param {object} [opts]
 * @param {number} [opts.historyLimit]
 * @param {boolean} [opts.fetch]
 * @param {'light'|'medium'|'full'} [opts.tier] full = history+cherry+origin; medium skips cherry+origin;
 *   light also skips untracked content line-counts and history (caller keeps prior commits).
 *   Light/Medium never emit readiness `safe` — mutate paths must call tier full.
 */
export async function loadBoard(repoPath, { historyLimit = 120, fetch = false, tier = 'full' } = {}) {
  const tierName = tier === 'light' || tier === 'medium' ? tier : 'full';
  const opened = path.resolve(repoPath);
  const inside = (await git(['rev-parse', '--is-inside-work-tree'], opened)).trim();
  if (inside !== 'true') throw new Error(`${opened} is not a git repository.`);
  const top = (await git(['rev-parse', '--show-toplevel'], opened)).trim();
  const trees = parseWorktrees(await git(['worktree', 'list', '--porcelain'], top));
  if (!trees.length) throw new Error(`${opened} is not a git repository.`);

  // #81 the remote-tracking refs behind ↓ counts are only as fresh as the last fetch.
  // ponytail: offline/slow origin just skips the wait after 15s; the git process is left to finish on its own.
  if (fetch) {
    await Promise.race([
      git(['fetch', '--prune', '--quiet', 'origin'], top).catch(() => {}),
      new Promise((r) => setTimeout(r, 15000)),
    ]);
  }

  const teamInfo = await teamBranch(top);
  const team = teamInfo.name;
  const teamBranchSource = teamInfo.source;
  const teamRef = await resolveTeamRef(team, top);
  const extraBaselines = await baselines(top, team);
  const hasCommit = await gitOk(['rev-parse', '--verify', '--quiet', 'HEAD'], top);
  let manifest = null;
  try {
    manifest = await loadManifest(manifestPath(trees[0].path));
  } catch { /* bad lane.yaml → not runnable */ }

  const agents = await runningAgents();
  const treePaths = trees.map((t) => t.path);
  const contentCounts = tierName === 'full';
  const wantCherry = tierName === 'full';
  const wantHistory = tierName !== 'light';
  const wantOrigin = tierName === 'full' || fetch;

  const lanes = await mapPool(trees, 6, async (tree, index) => {
    const branch = tree.branch;
    const onTeam = branch === team;
    let dirtyFiles = [];
    try {
      // -uall: list every untracked file (not just the parent dir), so Diff/Read can open each path
      dirtyFiles = await enrichDirtyFiles(
        tree.path,
        parseDirty(await git(['status', '--porcelain', '-uall'], tree.path)),
        { contentCounts },
      );
    } catch { /* empty */ }
    const dirty = dirtyFiles.length;
    const behind = hasCommit && tree.head ? await countRange(`HEAD..${teamRef}`, tree.path) : 0;
    const ahead = hasCommit && tree.head ? await countRange(`${teamRef}..HEAD`, tree.path) : 0;
    const unpushed = hasCommit && tree.head ? await countUnpushed(branch, teamRef, tree.path) : 0;
    const tip = tree.head ? await tipInfo(tree.path) : null;
    const clean = dirty === 0;
    let readiness;
    if (index === 0) {
      readiness = 'protected';
    } else if (dirty > 0) {
      readiness = 'working';
    } else if (!wantCherry) {
      // Never emit safe without cherry — UI may retain prior Full readiness for same head.
      readiness = 'pending';
    } else {
      const merged = Boolean(branch && branch !== team
        && (await isPatchMerged(branch, team, tree.path) || await isPatchMerged(branch, teamRef, tree.path)));
      readiness = merged ? 'safe' : 'unmerged';
    }
    const alert = index === 0 && (dirty > 0 || !onTeam || ahead > 0);
    const detached = !branch;
    let submodules = { total: 0, uninitialized: 0, dirty: 0 };
    try {
      const raw = await git(['submodule', 'status'], tree.path);
      const lines = raw.split(/\n/).filter(Boolean);
      submodules.total = lines.length;
      for (const line of lines) {
        if (line.startsWith('-')) submodules.uninitialized += 1;
        else if (line.startsWith('+')) submodules.dirty += 1;
      }
    } catch { /* no submodules */ }
    return {
      index,
      name: branch ?? '(detached)',
      path: tree.path,
      folder: index === 0 ? null : folderLabel(tree.path, trees[0].path, branch),
      branch,
      detached,
      isPrimary: index === 0,
      behind,
      ahead,
      unpushed,
      dirty,
      dirtyFiles,
      submodules,
      onTeamBranch: onTeam,
      readiness,
      authorship: tip?.kind ?? 'human',
      tool: tip?.tool ?? null,
      authorName: tip?.name ?? '',
      head: tree.head,
      alert,
      agents: agentsInLane(tree.path, agents, treePaths),
      prepared: isLanePrepared(manifest, tree.path, index === 0),
      ...laneStatus(manifest, index, getProc(top, index), getLastTest(top, index)),
    };
  });

  // Bisect state lives in each worktree's git dir (not only Protected's).
  let bisecting = false;
  let bisectCwd = null;
  for (const tree of trees) {
    try {
      const gitDir = (await git(['rev-parse', '--git-dir'], tree.path)).trim();
      const abs = path.isAbsolute(gitDir) ? gitDir : path.join(tree.path, gitDir);
      if (fs.existsSync(path.join(abs, 'BISECT_LOG')) || fs.existsSync(path.join(abs, 'BISECT_START'))) {
        bisecting = true;
        bisectCwd = tree.path;
        break;
      }
    } catch { /* empty */ }
  }

  let branches = [];
  if (tierName !== 'light') {
    try {
      branches = await listBranches(top, lanes, team, teamRef, extraBaselines);
    } catch { /* empty */ }
  }

  let origin = { name: null, url: '', display: '', status: 'unknown', detail: '' };
  if (wantOrigin) {
    try {
      origin = await probeOrigin(top);
    } catch { /* empty */ }
  }

  const limit = Math.max(50, Math.min(5000, Number(historyLimit) || 120));
  let commits = [];
  let historyHasMore = false;
  let historyLimitUsed = limit;
  if (wantHistory && hasCommit) {
    const hist = await history(top, lanes, team, teamRef, { limit });
    commits = hist.rows;
    historyHasMore = hist.scanned >= limit && limit < 5000;
    if (bisecting && bisectCwd) {
      try {
        const { listBisectMarks } = await import('./bisect.mjs');
        const marks = await listBisectMarks(bisectCwd);
        if (marks.size) {
          for (const row of commits) {
            const kinds = marks.get(String(row.id || '').toLowerCase())
              || marks.get(String(row.id || '').slice(0, 40).toLowerCase());
            // Full SHA match: also try prefix match against short keys.
            let hit = kinds;
            if (!hit) {
              for (const [sha, ks] of marks) {
                if (row.id?.startsWith(sha) || sha.startsWith(row.id)) {
                  hit = ks;
                  break;
                }
              }
            }
            if (!hit?.length) continue;
            row.refs = [
              ...(row.refs || []),
              ...hit.map((kind) => ({
                name: kind,
                bisect: kind,
                tag: false,
                remote: false,
                primary: false,
                worktree: false,
              })),
            ];
          }
        }
      } catch { /* bisect marks optional */ }
    }
  }

  let stashes = [];
  try {
    const raw = await git(['stash', 'list', '--format=%gd%x1f%cr%x1f%s'], top);
    stashes = raw.split(/\n/).filter(Boolean).map((line) => {
      const parts = line.split(String.fromCharCode(0x1f));
      return { ref: parts[0] || '', age: parts[1] || '', subject: parts[2] || '' };
    });
  } catch { /* empty */ }
  const stashCount = stashes.length;

  const services = manifest?.services
    ? Object.entries(manifest.services).map(([name, s]) => ({
      name,
      mode: s?.mode || 'shared',
    }))
    : [];

  return {
    repoName: path.basename(trees[0].path),
    root: trees[0].path,
    teamBranch: team,
    teamBranchSource,
    teamRef,
    baselines: extraBaselines,
    hasManifest: Boolean(manifest),
    manifestSummary: manifest
      ? {
        run: manifest.run || '',
        test: manifest.test || '',
        offset: manifest.ports?.offset ?? 0,
        services,
      }
      : null,
    readAt: Date.now(),
    tier: tierName,
    stashCount,
    stashes,
    bisecting,
    historyLimit: historyLimitUsed,
    historyHasMore,
    origin,
    lanes,
    branches: tierName === 'light' ? undefined : branches,
    commits: wantHistory ? commits : undefined,
  };
}
