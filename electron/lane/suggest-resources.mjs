/**
 * Suggest which resources a feature lane should run from the files it changed.
 * Matching uses each resource's `paths`, then folder names, then a filename stem.
 */
import path from 'node:path';
import { git } from '../git/run.mjs';
import { parseDirty, resolveTeamRef, teamBranch } from '../git/board.mjs';
import { loadManifest, validateResources } from './manifest.mjs';
import { manifestPath } from '../paths.mjs';

const LOCKFILES = /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$/i;

/** Repo-relative path with `/` separators and no leading `./`. */
export function normalizeChangedPath(file) {
  return String(file || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Prefix from a `paths` entry: strip a trailing `/**` and slashes. */
export function cleanPathPrefix(raw) {
  let p = normalizeChangedPath(raw);
  if (p.endsWith('/**')) p = p.slice(0, -3);
  return p.replace(/\/+$/, '');
}

/** Why a `paths` entry cannot be used, or '' when it is a usable prefix. */
export function pathPrefixProblem(raw) {
  const p = cleanPathPrefix(raw);
  if (!p) return 'empty path';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return 'absolute path';
  if (p.split('/').includes('..')) return 'path with ..';
  if (/[*?[]/.test(p)) return 'glob';
  return '';
}

/** Settings / Save messages for bad resource paths. Does not make the resource graph invalid. */
export function resourcePathProblems(manifest) {
  const out = [];
  for (const [name, r] of Object.entries(manifest?.resources || {})) {
    for (const raw of r.paths || []) {
      const problem = pathPrefixProblem(raw);
      if (problem) out.push(`resource "${name}": paths entry "${raw}" is a ${problem}`);
    }
  }
  return out;
}

function ignoredPath(file) {
  const p = normalizeChangedPath(file);
  if (!p) return true;
  const base = p.split('/').pop();
  if (LOCKFILES.test(base)) return true;
  if (/^readme/i.test(base) || /^license/i.test(base) || base === '.gitignore') return true;
  if (p === '.plenum' || p.startsWith('.plenum/')) return true;
  return false;
}

function prefixMatch(file, prefix) {
  return file === prefix || file.startsWith(`${prefix}/`);
}

function usablePrefixes(resource) {
  return (resource.paths || []).map(cleanPathPrefix).filter((p) => p && !pathPrefixProblem(p));
}

function filenameStem(file) {
  const base = file.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function defaultOwned(resources) {
  return Object.entries(resources || {}).filter(([, r]) => !r.shared).map(([n]) => n);
}

function capPaths(files, n = 2) {
  const list = [...files];
  if (list.length <= n) return list;
  return [...list.slice(0, n), `${list.length - n} more`];
}

/**
 * Map changed files to the non-shared resources a lane should own.
 * Empty or unmatched changes fall back to every non-shared resource.
 */
export function mapChangedResources(resources, files) {
  const res = resources || {};
  const fallback = defaultOwned(res);
  const changed = [...new Set((files || []).map(normalizeChangedPath).filter(Boolean))];
  const considered = changed.filter((f) => !ignoredPath(f));
  if (!considered.length) {
    return {
      suggested: fallback,
      defaulted: true,
      files: [],
      unmatched: changed.filter((f) => ignoredPath(f)),
      matched: {},
    };
  }

  const names = Object.keys(res);
  const matched = Object.fromEntries(names.map((n) => [n, []]));
  const unmatched = [];

  for (const file of considered) {
    let best = null;
    let bestLen = -1;
    for (const name of names) {
      for (const prefix of usablePrefixes(res[name])) {
        if (prefixMatch(file, prefix) && prefix.length > bestLen) {
          best = name;
          bestLen = prefix.length;
        }
      }
    }
    if (!best) {
      const segs = file.split('/');
      const hits = names.filter((name) => !usablePrefixes(res[name]).length && segs.includes(name));
      if (hits.length === 1) best = hits[0];
      else if (hits.length > 1) best = hits.sort((a, b) => b.length - a.length)[0];
    }
    if (!best) {
      const stem = filenameStem(file);
      const hits = names.filter((name) => !usablePrefixes(res[name]).length && stem === name);
      if (hits.length === 1) best = hits[0];
    }
    if (best) matched[best].push(file);
    else unmatched.push(file);
  }

  const owned = names.filter((n) => !res[n].shared && matched[n].length);
  if (!owned.length) {
    return { suggested: fallback, defaulted: true, files: considered, unmatched, matched };
  }
  return {
    suggested: owned,
    defaulted: false,
    files: owned.flatMap((n) => matched[n]),
    unmatched,
    matched,
  };
}

/** Short reason for the Start guide and MCP. Empty when a lane has nothing to read. */
export function suggestionReason(map, resources) {
  if (!map) return '';
  if (map.defaulted) {
    const sharedHits = Object.entries(resources || {})
      .filter(([name, r]) => r.shared && (map.matched?.[name] || []).length)
      .map(([name]) => name);
    const unmatched = (map.unmatched || []).filter((f) => !ignoredPath(f));
    const considered = (map.files || []).length + unmatched.length;
    if (sharedHits.length && !unmatched.length) {
      return `Only ${sharedHits.join(' and ')} changed. Infra stays shared, so every non-shared resource is checked.`;
    }
    if (considered || (map.unmatched || []).length) {
      return 'Changed files did not map to a resource, so every non-shared resource is checked.';
    }
    return '';
  }
  const names = map.suggested || [];
  const shown = capPaths(map.files || []);
  const fileBit = shown.length ? ` (${shown.join(', ')})` : '';
  const borrowed = defaultOwned(resources).filter((n) => !names.includes(n));
  const borrowBit = borrowed.length ? `; ${borrowed.join(' and ')} stay${borrowed.length === 1 ? 's' : ''} borrowed` : '';
  const unmatched = (map.unmatched || []).filter((f) => !ignoredPath(f));
  const extra = unmatched.length ? `. ${capPaths(unmatched).join(', ')} did not match a resource` : '';
  return `This lane changed ${names.join(' and ')}${fileBit}${borrowBit}${extra}.`;
}

async function changedPaths(lanePath, teamRef) {
  const dirty = parseDirty(await git(['status', '--porcelain', '-uall'], lanePath)).map((f) => f.path);
  let committed = [];
  if (teamRef) {
    const raw = await git(['diff', '--name-only', `${teamRef}...HEAD`], lanePath);
    committed = raw.split('\n').map((s) => s.trim()).filter(Boolean);
  }
  return [...new Set([...dirty, ...committed].map(normalizeChangedPath).filter(Boolean))];
}

/**
 * Suggestion for one feature worktree. Protected and recipes without valid resources return null.
 * Git failures return the default set with `gitError`.
 */
export async function suggestForWorktree({ top, cwd, isPrimary, selection }) {
  if (isPrimary) return null;
  const manifest = await loadManifest(manifestPath(top));
  if (!manifest?.resources || validateResources(manifest).length) return null;
  let files = [];
  let gitError = null;
  try {
    const team = (await teamBranch(top)).name;
    const teamRef = await resolveTeamRef(team, cwd);
    files = await changedPaths(cwd, teamRef);
  } catch (err) {
    gitError = err?.message || 'Could not read changed files';
  }
  const mapped = gitError
    ? { suggested: defaultOwned(manifest.resources), defaulted: true, files: [], unmatched: [], matched: {} }
    : mapChangedResources(manifest.resources, files);
  return {
    selection: selection ?? null,
    suggested: mapped.suggested,
    defaulted: mapped.defaulted,
    files: capPaths(mapped.files, 8),
    unmatched: capPaths(mapped.unmatched.filter((f) => !ignoredPath(f)), 8),
    reason: gitError ? '' : suggestionReason(mapped, manifest.resources),
    gitError,
  };
}

/** True when `resources` asks to apply the current suggestion. */
export function isSuggestedRequest(resources) {
  if (resources === 'suggested') return true;
  return Array.isArray(resources) && resources.length === 1 && String(resources[0]) === 'suggested';
}

/**
 * Turn `"suggested"` / `['suggested']` into the current owned names.
 * Mixed lists and a recipe resource named `suggested` are rejected.
 * `suggest` loads the current suggestion for this lane.
 */
export async function expandSuggestedResources(manifest, resources, suggest) {
  if (resources == null) return null;
  const mixed = Array.isArray(resources) && resources.map(String).includes('suggested') && !isSuggestedRequest(resources);
  if (mixed) throw new Error('resources cannot mix "suggested" with other names');
  if (!isSuggestedRequest(resources)) return resources;
  if (manifest?.resources && Object.hasOwn(manifest.resources, 'suggested')) {
    throw new Error('This recipe has a resource named "suggested", so lane.up cannot use resources: "suggested". Pass the resource names instead.');
  }
  const suggestion = await suggest();
  if (!suggestion) throw new Error("Can't pick resources: Protected always runs the full stack, and a recipe without valid resources has nothing to suggest. Pass the resource names instead.");
  return suggestion.suggested;
}

/** Add `selection` / `suggestedResources` to feature lanes after a board or status load. */
export async function attachLaneSuggestions(board, suggestLane) {
  if (!board?.manifestSummary?.resources?.length || board.manifestSummary.resourcesValid === false) return board;
  const lanes = [];
  for (const lane of board.lanes || []) {
    if (lane.isPrimary) {
      lanes.push(lane);
      continue;
    }
    try {
      const s = await suggestLane(lane);
      lanes.push(s ? {
        ...lane,
        selection: s.selection,
        suggestedResources: s.suggested,
        suggestedReason: s.reason,
      } : lane);
    } catch {
      lanes.push(lane);
    }
  }
  return { ...board, lanes };
}
