/**
 * Enrich PATH for Dock/Finder-launched Electron.
 * GUI apps get a slim PATH; husky hooks need node/pnpm/homebrew like Terminal.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cachedPath = undefined;
let pendingRead = null;
// Electron's own PATH, before startup enriches it. The async read rebuilds from here.
const BASE_PATH = process.env.PATH || process.env.Path || '';

function pathFor(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function delim(platform) {
  return platform === 'win32' ? ';' : ':';
}

/** Split PATH, drop empties, keep order, unique. */
export function splitPath(pathEnv, platform = process.platform) {
  const seen = new Set();
  const out = [];
  for (const part of String(pathEnv || '').split(delim(platform))) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out;
}

/** Prepend dirs onto a PATH string; existing entries keep order, duplicates dropped. */
export function mergePath(basePath, extraDirs, platform = process.platform) {
  const d = delim(platform);
  const seen = new Set();
  const out = [];
  for (const part of [...extraDirs, ...splitPath(basePath, platform)]) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out.join(d);
}

/** Compare nvm version folder names like v20.20.2. */
function cmpNodeVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Resolve nvm's default (or given) alias to an installed version folder name.
 * Handles alias chains and major/minor prefixes (`20` → latest `v20.*`).
 */
export function resolveNvmVersion(nvmRoot, {
  aliasName = 'default',
  existsSync = fs.existsSync,
  readdirSync = fs.readdirSync,
  readFileSync = fs.readFileSync,
  join = path.posix.join,
} = {}) {
  const versionsRoot = join(nvmRoot, 'versions', 'node');
  if (!existsSync(versionsRoot)) return null;

  let installed = [];
  try {
    installed = readdirSync(versionsRoot).filter((n) => /^v\d/.test(n));
  } catch {
    return null;
  }
  if (!installed.length) return null;

  const pickMatching = (spec) => {
    if (!spec) return null;
    const want = spec.startsWith('v') ? spec : `v${spec}`;
    const exact = installed.find((v) => v === want);
    if (exact) return exact;
    const matches = installed.filter((v) => v === want || v.startsWith(`${want}.`));
    if (!matches.length) return null;
    matches.sort(cmpNodeVersion);
    return matches[matches.length - 1];
  };

  let cur = aliasName;
  for (let i = 0; i < 10; i += 1) {
    // Alias file (default → 20, lts/* → …)
    try {
      const aliasPath = join(nvmRoot, 'alias', cur);
      if (existsSync(aliasPath)) {
        // nvm stores some aliases as directories (e.g. alias/lts/)
        let next = '';
        try {
          next = readFileSync(aliasPath, 'utf8').trim();
        } catch {
          next = '';
        }
        if (next && next !== cur) {
          cur = next;
          continue;
        }
      }
    } catch {
      /* fall through to prefix match */
    }

    const matched = pickMatching(cur);
    if (matched) return matched;
    break;
  }

  installed.sort(cmpNodeVersion);
  return installed[installed.length - 1];
}

/**
 * Well-known tool dirs Dock-launched apps often miss.
 * Pure aside from existsSync / readdirSync (injectable for tests).
 */
export function commonToolDirs({
  home = process.env.HOME || process.env.USERPROFILE || os.homedir(),
  platform = process.platform,
  nvmDir,
  existsSync = fs.existsSync,
  readdirSync = fs.readdirSync,
  readFileSync = fs.readFileSync,
} = {}) {
  const join = pathFor(platform).join;
  const dirs = [];

  const pushIf = (dir) => {
    if (dir && existsSync(dir)) dirs.push(dir);
  };

  if (platform === 'win32') {
    const local = process.env.LOCALAPPDATA || '';
    const appData = process.env.APPDATA || '';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    pushIf(join(pf, 'nodejs'));
    pushIf(local ? join(local, 'pnpm') : '');
    pushIf(appData ? join(appData, 'npm') : '');
    pushIf(local ? join(local, 'Programs', 'fnm') : '');
    pushIf(home ? join(home, 'scoop', 'shims') : '');
    pushIf(home ? join(home, '.local', 'bin') : '');
    pushIf(home ? join(home, '.volta', 'bin') : '');
    return dirs;
  }

  pushIf('/opt/homebrew/bin');
  pushIf('/opt/homebrew/sbin');
  pushIf('/usr/local/bin');
  pushIf(home ? join(home, '.local', 'bin') : '');
  pushIf(home ? join(home, '.volta', 'bin') : '');
  pushIf(home ? join(home, 'Library', 'pnpm') : '');
  pushIf(home ? join(home, '.pnpm') : '');

  // nvm: resolve alias/default (e.g. "20" → latest v20.x), else newest installed
  if (home) {
    const nvmRoot = nvmDir || process.env.NVM_DIR || join(home, '.nvm');
    const version = resolveNvmVersion(nvmRoot, {
      existsSync,
      readdirSync,
      readFileSync,
      join,
    });
    if (version) pushIf(join(nvmRoot, 'versions', 'node', version, 'bin'));
  }

  // fnm default install layout
  if (home) {
    const fnmRoot = join(home, '.local', 'share', 'fnm', 'node-versions');
    if (existsSync(fnmRoot)) {
      try {
        const versions = readdirSync(fnmRoot).sort().reverse();
        for (const v of versions) {
          const candidate = join(fnmRoot, v, 'installation', 'bin');
          if (existsSync(candidate)) {
            pushIf(candidate);
            break;
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  return dirs;
}

/**
 * Read PATH from a login+interactive user shell (macOS/Linux).
 * Needed for nvm/fnm lines that live in .zshrc / .bashrc.
 * Windows: skipped (login shells can reset PATH and drop Node).
 */
export function readLoginShellPath({
  platform = process.platform,
  shell = process.env.SHELL || '/bin/zsh',
  env = process.env,
  execFileSyncImpl = execFileSync,
  timeoutMs = 4000,
} = {}) {
  if (platform === 'win32') return null;
  try {
    const stdout = execFileSyncImpl(
      shell,
      ['-ilc', 'printf %s "$PATH"'],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        env: { ...env, TERM: 'dumb', SHELL: shell },
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const trimmed = String(stdout || '').trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

/**
 * Build a PATH that includes common tool dirs (and optionally a login-shell PATH).
 * Sync + cached. Login-shell read is opt-in — it can be slow/hangy in GUI contexts;
 * call it from app startup via applyShellPath, not on every git spawn.
 */
export function resolveEnrichedPath({
  pathEnv = process.env.PATH || process.env.Path || '',
  platform = process.platform,
  home,
  nvmDir,
  existsSync,
  readdirSync,
  readFileSync,
  shell,
  env,
  execFileSyncImpl,
  timeoutMs,
  includeLoginShell = false,
  useCache = true,
} = {}) {
  if (useCache && cachedPath !== undefined) return cachedPath;

  const shellPath = includeLoginShell
    ? readLoginShellPath({
      platform,
      shell,
      env,
      execFileSyncImpl,
      timeoutMs,
    })
    : null;
  const merged = buildEnrichedPath({ pathEnv, platform, home, nvmDir, existsSync, readdirSync, readFileSync, shellPath });
  if (useCache) cachedPath = merged;
  return merged;
}

function buildEnrichedPath({ pathEnv, platform, home, nvmDir, existsSync, readdirSync, readFileSync, shellPath }) {
  const common = commonToolDirs({
    home,
    platform,
    nvmDir,
    existsSync,
    readdirSync,
    readFileSync,
  });

  // Prefer shell PATH entries first (nvm current), then common fallbacks, then Electron's PATH.
  return mergePath(
    mergePath(pathEnv, common, platform),
    shellPath ? splitPath(shellPath, platform) : [],
    platform,
  );
}

/** Copy of env with enriched PATH (and Path on Windows). Fast: no login shell. */
export function enrichEnv(env = process.env, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const next = { ...env };
  const enriched = resolveEnrichedPath({
    ...opts,
    pathEnv: next.PATH || next.Path || '',
    platform,
    includeLoginShell: opts.includeLoginShell ?? false,
  });
  next.PATH = enriched;
  if (platform === 'win32') next.Path = enriched;
  return next;
}

/** Apply enriched PATH onto process.env once (app startup). Includes login-shell PATH. */
export function applyShellPath(opts = {}) {
  resetShellPathCache();
  const enriched = resolveEnrichedPath({
    ...opts,
    includeLoginShell: opts.includeLoginShell ?? true,
    useCache: true,
  });
  process.env.PATH = enriched;
  if ((opts.platform ?? process.platform) === 'win32') process.env.Path = enriched;
  return enriched;
}

/**
 * Login-shell PATH without blocking. Always settles: a shell that never exits, or keeps its
 * output open (a background job started from an rc file), resolves null after `timeoutMs`.
 */
export function readLoginShellPathAsync({
  platform = process.platform,
  shell = process.env.SHELL || '/bin/zsh',
  env = process.env,
  spawnImpl = spawn,
  timeoutMs = 4000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (platform === 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child = null;
    let timer = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimer(timer);
      // An interactive shell ignores SIGTERM.
      try { child?.kill?.('SIGKILL'); } catch { /* already gone */ }
      const trimmed = String(value || '').trim();
      resolve(trimmed || null);
    };
    timer = setTimer(() => finish(null), timeoutMs);
    try {
      child = spawnImpl(shell, ['-ilc', 'printf %s "$PATH"'], {
        env: { ...env, TERM: 'dumb', SHELL: shell },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      child.stdout?.setEncoding?.('utf8');
      child.stdout?.on('data', (d) => { out += d; });
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code === 0 ? out : null));
      // A background job from an rc file can hold stdout open after the shell exits.
      child.on('exit', (code) => { if (code === 0) setTimer(() => finish(out), 50); });
    } catch {
      finish(null);
    }
  });
}

/**
 * Start the login-shell PATH read at app startup without holding up the window. Until it lands,
 * shellPathPending() returns the promise so git can wait for it. The cache and process.env.PATH
 * switch together, so no spawn sees half of it.
 */
export function applyShellPathAsync(opts = {}) {
  if (pendingRead) return pendingRead;
  const platform = opts.platform ?? process.platform;
  const read = opts.read ?? readLoginShellPathAsync;
  const base = opts.basePath ?? BASE_PATH;
  const run = read({ platform }).catch(() => null).then((shellPath) => {
    let enriched = base;
    try { enriched = buildEnrichedPath({ pathEnv: base, platform, shellPath }); } catch { /* keep base */ }
    cachedPath = enriched;
    process.env.PATH = enriched;
    if (platform === 'win32') process.env.Path = enriched;
    return enriched;
  }).finally(() => { pendingRead = null; });
  pendingRead = run;
  return run;
}

/** The startup PATH read while it is still running, else null (CLI and tests never start one). */
export function shellPathPending() {
  return pendingRead;
}

/** Tests only. */
export function resetShellPathCache() {
  cachedPath = undefined;
  pendingRead = null;
}
