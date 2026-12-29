import fs from 'node:fs';
import path from 'node:path';
import {
  defaultGraphColumns,
  isLegacyAllOnGraphColumns,
  isLegacyNoAuthorGraphColumns,
  normalizeGraphColumns,
} from './graph-columns-pref.mjs';
import {
  defaultGraphRefPriority,
  isLegacyDefaultGraphRefPriority,
  normalizeGraphRefPriority,
} from './graph-ref-priority.mjs';
import { DEFAULT_FAME_CATEGORIES, normalizeFameCategories } from './fame-categories.mjs';
import { defaultLaneRunStrip, normalizeLaneRunStrip } from './lane-run-strip-pref.mjs';

const TTL_MIN = 30_000;
const TTL_MAX = 600_000;
const PREFS_VERSION = 4;

export function defaultPrefs() {
  return {
    version: PREFS_VERSION,
    theme: 'system',
    chroma: 'muted',
    zoom: 1,
    fontPack: 'system',
    editor: 'cursor',
    editorPath: '',
    terminal: 'terminal',
    terminalPath: '',
    shellPath: '', // lane terminal shell; '' = the user's login shell
    diffTool: 'internal',
    diffToolPath: '',
    mergeTool: 'internal',
    mergeToolPath: '',
    cloneDefaultPath: '',
    lastCloneDir: '',
    cloneProtocol: 'https',
    defaultLanesFolder: '.worktrees',
    reopenTabs: true,
    tabFavicons: true,
    gravatar: true,
    tourDone: false,
    feedbackPrompts: true,
    statsFame: 'mine',
    statsFameCategories: [...DEFAULT_FAME_CATEGORIES],
    nudge: {},
    /** Stashed before quitAndInstall; consumed once on the next matching boot. */
    pendingWhatsNew: null,
    warmTabTtlMs: 120_000,
    credentialHosts: [],
    repoOverrides: {},
    graphColumns: defaultGraphColumns(),
    graphRefPriority: defaultGraphRefPriority(),
    forcePushMode: 'lease',
    changesView: 'tree',
    resourcesBudgetBytes: null,
    showLaneResources: false,
    laneRunStrip: defaultLaneRunStrip(),
    laneReminders: true,
    laneReminderAfterH: 12,
  };
}

function storePath(userDataDir) {
  if (!userDataDir) throw new Error('userDataDir required');
  return path.join(userDataDir, 'prefs.json');
}

function read(userDataDir) {
  try {
    return JSON.parse(fs.readFileSync(storePath(userDataDir), 'utf8'));
  } catch {
    return null;
  }
}

function write(data, userDataDir) {
  const file = storePath(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function clampTtl(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return 120_000;
  return Math.min(TTL_MAX, Math.max(TTL_MIN, Math.round(n)));
}

const ENUMS = {
  theme: ['system', 'light', 'dark'],
  chroma: ['muted', 'vibrant', 'arcade', 'fairytale', 'studio', 'retro', 'bricks'],
  fontPack: ['system', 'inter-jetbrains', 'ibm-plex'],
  editor: ['cursor', 'vscode', 'zed', 'windsurf', 'custom'],
  terminal: ['terminal', 'iterm', 'windows-terminal', 'cmd', 'custom'],
  diffTool: ['internal', 'opendiff', 'vscode', 'cursor', 'windsurf'],
  mergeTool: ['internal', 'opendiff', 'vscode', 'cursor', 'windsurf'],
  statsFame: ['mine', 'all'],
  forcePushMode: ['lease', 'force'],
  changesView: ['tree', 'path'],
  cloneProtocol: ['https', 'ssh'],
};
const ABS_PATHS = ['editorPath', 'terminalPath', 'shellPath', 'cloneDefaultPath', 'lastCloneDir', 'diffToolPath', 'mergeToolPath'];
/** Hours a lane can be open before Plenum reminds about it (Settings → Remind after). */
export const REMINDER_AFTER_CHOICES = [4, 12, 24, 72, 168];
const BOOLS = ['reopenTabs', 'tabFavicons', 'gravatar', 'tourDone', 'feedbackPrompts', 'showLaneResources', 'laneReminders'];

export function getPrefs(userDataDir) {
  const raw = read(userDataDir);
  if (!raw || typeof raw !== 'object') return defaultPrefs();
  const merged = { ...defaultPrefs(), ...raw, warmTabTtlMs: clampTtl(raw.warmTabTtlMs ?? 120_000) };
  // Drop retired keys.
  delete merged.accent;
  delete merged.lightPalette;
  delete merged.openLaneInEditor;
  if (!ENUMS.chroma.includes(merged.chroma)) merged.chroma = 'muted';
  if (!ENUMS.forcePushMode.includes(merged.forcePushMode)) merged.forcePushMode = 'lease';
  if (!ENUMS.changesView.includes(merged.changesView)) merged.changesView = 'tree';
  merged.statsFameCategories = normalizeFameCategories(merged.statsFameCategories);
  const ver = Number(raw.version) || 1;
  // Collapse SHA on pre-#133 all-on prefs, and restore Author for v2 default prefs.
  const legacyGraph = isLegacyAllOnGraphColumns(raw.graphColumns)
    || (ver < 3 && isLegacyNoAuthorGraphColumns(raw.graphColumns));
  merged.graphColumns = normalizeGraphColumns(
    legacyGraph ? defaultGraphColumns() : merged.graphColumns,
  );
  // Migrate pre-v4 tags-first default pill order to the new shipping default.
  const legacyRefPri = ver < 4 && isLegacyDefaultGraphRefPriority(raw.graphRefPriority);
  merged.graphRefPriority = normalizeGraphRefPriority(
    legacyRefPri ? defaultGraphRefPriority() : merged.graphRefPriority,
  );
  merged.laneRunStrip = normalizeLaneRunStrip(merged.laneRunStrip);
  if (legacyGraph || legacyRefPri || ver < PREFS_VERSION || !Array.isArray(raw.statsFameCategories)) {
    merged.version = PREFS_VERSION;
    write(merged, userDataDir);
  }
  return merged;
}

/** Normalize local Statistics identity-merge groups: non-empty name, disjoint >= 2 lowercase keys. */
export function sanitizeStatsGroups(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (out.length >= 50) break;
    if (!entry || typeof entry !== 'object') continue;
    const name = String(entry.name || '').trim().slice(0, 120);
    if (!name || !Array.isArray(entry.keys)) continue;
    const keys = [];
    const local = new Set();
    for (const k of entry.keys) {
      if (keys.length >= 40) break;
      const norm = String(k || '').trim().toLowerCase().slice(0, 200);
      if (!norm || seen.has(norm) || local.has(norm)) continue;
      local.add(norm);
      keys.push(norm);
    }
    if (keys.length < 2) continue;
    for (const k of keys) seen.add(k);
    out.push({ name, keys });
  }
  return out;
}

/** Keep only known keys with valid values; drop the rest silently. */
function sanitize(partial) {
  const out = {};
  for (const [k, v] of Object.entries(partial && typeof partial === 'object' ? partial : {})) {
    if (k in ENUMS) { if (ENUMS[k].includes(v)) out[k] = v; }
    else if (k === 'shellPath' && v === 'system') out[k] = '';
    else if (ABS_PATHS.includes(k)) {
      if (typeof v === 'string' && (v === '' || v === '~' || v.startsWith('~/') || path.isAbsolute(v))) out[k] = v.trim();
    } else if (BOOLS.includes(k)) out[k] = Boolean(v);
    else if (k === 'defaultLanesFolder') { if (typeof v === 'string') out[k] = v.trim(); }
    else if (k === 'nudge') {
      if (!v || typeof v !== 'object') continue;
      const o = {};
      for (const f of ['firstSeenAt', 'lastShownAt', 'checkinAt', 'updatedAt', 'pathAskedAt', 'starAskedAt']) {
        if (v[f] === null || Number.isFinite(v[f])) o[f] = v[f];
      }
      if (typeof v.seenVersion === 'string') o.seenVersion = v.seenVersion.slice(0, 40);
      out[k] = o;
    } else if (k === 'pendingWhatsNew') {
      if (v === null) { out[k] = null; continue; }
      if (!v || typeof v !== 'object') continue;
      const version = typeof v.version === 'string' ? v.version.trim().slice(0, 40) : '';
      const items = [];
      if (Array.isArray(v.items)) {
        for (const it of v.items) {
          if (items.length >= 20) break;
          const s = String(it || '').trim().slice(0, 200);
          if (s) items.push(s);
        }
      }
      out[k] = version && items.length ? { version, items } : null;
    } else if (k === 'credentialHosts') { if (Array.isArray(v)) out[k] = v; }
    else if (k === 'repoOverrides') {
      if (!v || typeof v !== 'object') continue;
      out[k] = {};
      for (const [root, o] of Object.entries(v)) {
        if (!o || typeof o !== 'object') continue;
        const row = {};
        if (typeof o.lanesFolder === 'string' && o.lanesFolder.trim()) row.lanesFolder = o.lanesFolder.trim();
        // A repo with repos inside: open it as a project or as the repo alone.
        if (o.openAs === 'project' || o.openAs === 'repo') row.openAs = o.openAs;
        const groups = sanitizeStatsGroups(o.statsGroups);
        if (groups.length) row.statsGroups = groups;
        if (Object.keys(row).length) out[k][root] = row;
      }
    } else if (k === 'graphColumns') {
      if (Array.isArray(v)) out[k] = normalizeGraphColumns(v);
    } else if (k === 'graphRefPriority') {
      if (Array.isArray(v)) out[k] = normalizeGraphRefPriority(v);
    } else if (k === 'laneRunStrip') {
      if (Array.isArray(v)) out[k] = normalizeLaneRunStrip(v);
    } else if (k === 'statsFameCategories') {
      if (Array.isArray(v)) out[k] = normalizeFameCategories(v);
    } else if (k === 'resourcesBudgetBytes') {
      if (v === null) out[k] = null;
      else if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.round(v);
    } else if (k === 'laneReminderAfterH') {
      if (REMINDER_AFTER_CHOICES.includes(Number(v))) out[k] = Number(v);
    } else if (k === 'warmTabTtlMs' || k === 'zoom') out[k] = v;
  }
  return out;
}

export function setPrefs(raw, userDataDir) {
  const partial = sanitize(raw);
  const cur = getPrefs(userDataDir);
  const next = { ...cur, ...partial };
  if ('warmTabTtlMs' in partial) next.warmTabTtlMs = clampTtl(partial.warmTabTtlMs);
  if ('zoom' in partial) next.zoom = Math.min(1.25, Math.max(0.8, Number(partial.zoom) || 1));
  next.version = PREFS_VERSION;
  write(next, userDataDir);
  return next;
}
