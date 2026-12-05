import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeManifestDir } from '../paths.mjs';
import { exposeEnvSuffix } from './manifest.mjs';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage',
  '.turbo', '.cache', 'vendor', 'target', '__pycache__', '.venv', 'venv',
  '.worktrees', '.plenum', '.overlook', 'bin', 'obj',
]);
const SKIP_FILES = /\.(lock|min\.js|min\.css|map|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp4|mp3|zip|gz|br|wasm|bin|dylib|so|o|a|dll|exe|pdb)$/i;
const SKIP_NAMES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'Cargo.lock', 'poetry.lock', 'Gemfile.lock', 'composer.lock',
]);

/** Loopback / LAN host + port, or common bind / endpoint forms. */
const HOST_PORT = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1|host\.docker\.internal|10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}):(\d{2,5})\b/gi;
const BIND_PORT = /(?:--port|(?<![A-Za-z0-9_])PORT=)\s*(\d{2,5})\b|(?:listen|createServer)\s*\(\s*(\d{2,5})\b|\bport\s*:\s*(\d{2,5})\b|\.(?:withHttpEndpoint|withHttpsEndpoint|withEndpoint)\s*\([^)]*?(?:port|targetPort)\s*:\s*(\d{2,5})\b|ASPNETCORE_URLS\s*[=:]\s*[^\s'"]+:(\d{2,5})\b/gi;

const ORIGIN_RE = /\b(WithOrigins|SetIsOriginAllowed|Access-Control-Allow-Origin|allowedOrigins|redirectUris|redirect_uri|postLogoutRedirectUri|MapKit__Origin|corsOrigin)\b/i;

/**
 * Stable hash for allowlist matching: path + normalized snippet.
 * @param {string} filePath
 * @param {string} snippet
 */
export function snippetHash(filePath, snippet) {
  const norm = String(snippet).replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(`${filePath}\0${norm}`).digest('hex').slice(0, 16);
}

function shouldSkipRelPath(rel, extraSkipPrefixes = []) {
  const norm = rel.replace(/\\/g, '/');
  for (const pref of extraSkipPrefixes) {
    if (norm === pref || norm.startsWith(`${pref}/`)) return true;
  }
  const parts = norm.split('/');
  const base = parts.at(-1) || '';
  if (SKIP_NAMES.has(base) || SKIP_FILES.test(base)) return true;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (SKIP_DIRS.has(seg)) return true;
    if (seg.startsWith('.') && seg !== '.vscode') return true;
  }
  if (base.startsWith('.') && base !== '.env' && !base.startsWith('.env.')) return true;
  return false;
}

async function listLinkedWorktreePrefixes(root) {
  try {
    const { stdout } = await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: root, maxBuffer: 4 * 1024 * 1024 });
    const canonRoot = await fs.realpath(root).catch(() => path.resolve(root));
    const prefixes = [];
    for (const line of String(stdout || '').split('\n')) {
      if (!line.startsWith('worktree ')) continue;
      const wtPath = line.slice(9).trim();
      const canonWt = await fs.realpath(wtPath).catch(() => path.resolve(wtPath));
      if (canonWt === canonRoot) continue;
      const rel = path.relative(canonRoot, canonWt).replace(/\\/g, '/');
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) prefixes.push(rel);
    }
    return prefixes;
  } catch {
    return [];
  }
}

async function collectRepoFiles(root, maxFiles) {
  const skipPrefixes = await listLinkedWorktreePrefixes(root);
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, maxBuffer: 16 * 1024 * 1024 },
    );
    const all = String(stdout || '').split('\0').filter(Boolean);
    const filtered = all.filter((rel) => !shouldSkipRelPath(rel, skipPrefixes));
    return {
      files: filtered.slice(0, maxFiles),
      totalFiles: filtered.length,
      truncatedByFiles: filtered.length > maxFiles,
      method: 'git-ls-files',
    };
  } catch {
    const files = [];
    let totalFiles = 0;
    let truncatedByFiles = false;

    async function walk(dir, rel) {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.') && ent.name !== '.env' && !ent.name.startsWith('.env.') && ent.name !== '.vscode') {
          continue;
        }
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name) || skipPrefixes.includes(childRel)) continue;
          await walk(full, childRel);
          continue;
        }
        if (!ent.isFile()) continue;
        if (SKIP_NAMES.has(ent.name) || SKIP_FILES.test(ent.name)) continue;
        totalFiles += 1;
        if (files.length < maxFiles) files.push(childRel);
        else truncatedByFiles = true;
      }
    }

    await walk(root, '');
    return { files, totalFiles, truncatedByFiles, method: 'fs-walk' };
  }
}

/**
 * Full port scan with truncation & file-count metadata.
 * @param {string} repoPath
 * @param {{ maxFiles?: number, maxHits?: number }} [opts]
 */
export async function scourPortScan(repoPath, opts = {}) {
  const root = path.resolve(repoPath);
  const maxFiles = opts.maxFiles ?? 5000;
  const maxHits = opts.maxHits ?? 250;
  const { files, totalFiles, truncatedByFiles, method } = await collectRepoFiles(root, maxFiles);
  const hits = [];
  let scannedFiles = 0;
  let truncatedByHits = false;

  for (const rel of files) {
    if (hits.length >= maxHits) {
      truncatedByHits = true;
      break;
    }
    scannedFiles += 1;
    const hitLimitReached = await scanFile(path.join(root, rel), rel, hits, maxHits);
    if (hitLimitReached) {
      truncatedByHits = true;
      break;
    }
  }

  return {
    hits,
    scannedFiles,
    totalFiles,
    truncated: truncatedByFiles || truncatedByHits,
    method,
  };
}

/**
 * @param {string} repoPath
 * @param {{ maxFiles?: number, maxHits?: number }} [opts]
 * @returns {Promise<Array<{ path: string, line: number, snippet: string, kind: string, hash: string }>>}
 */
export async function scourPortHits(repoPath, opts = {}) {
  const res = await scourPortScan(repoPath, opts);
  return res.hits;
}

async function scanFile(full, rel, hits, maxHits) {
  let text;
  try {
    const st = await fs.stat(full);
    if (st.size > 512 * 1024) return false;
    text = await fs.readFile(full, 'utf8');
  } catch {
    return false;
  }
  if (text.includes('\0')) return false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (hits.length >= maxHits) return true;
    const line = lines[i];
    if (!/\d{2,5}/.test(line)) continue;
    HOST_PORT.lastIndex = 0;
    BIND_PORT.lastIndex = 0;
    let m;
    let kind = null;
    let snippet = null;
    let port = 0;
    if ((m = HOST_PORT.exec(line))) {
      kind = 'host-port';
      snippet = m[0];
      port = Number(m[1]);
    } else if ((m = BIND_PORT.exec(line))) {
      kind = 'bind';
      snippet = m[0];
      port = Number(m[1] || m[2] || m[3] || m[4] || m[5]);
      // Bare `port: N` matches require >= 80 so boolean/flag numbers (port: 0/1) aren't flagged.
      if (m[3] && port < 80) continue;
    }
    if (!kind) continue;
    if (!(port >= 1 && port <= 65535)) continue;
    hits.push({
      path: rel,
      line: i + 1,
      snippet: snippet.slice(0, 120),
      kind,
      hash: snippetHash(rel, snippet),
    });
  }
  return false;
}

/**
 * Scan repo files for CORS / OAuth redirect / origin allowlist surfaces.
 * @param {string} repoPath
 * @param {{ maxFiles?: number, maxHits?: number }} [opts]
 */
export async function scourOrigins(repoPath, opts = {}) {
  const root = path.resolve(repoPath);
  const maxFiles = opts.maxFiles ?? 5000;
  const maxHits = opts.maxHits ?? 60;
  const { files } = await collectRepoFiles(root, maxFiles);
  const origins = [];

  for (const rel of files) {
    if (origins.length >= maxHits) break;
    let text;
    try {
      const full = path.join(root, rel);
      const st = await fs.stat(full);
      if (st.size > 512 * 1024) continue;
      text = await fs.readFile(full, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\0')) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (origins.length >= maxHits) break;
      const line = lines[i];
      const m = ORIGIN_RE.exec(line);
      if (!m) continue;
      origins.push({
        path: rel,
        line: i + 1,
        kind: m[1],
        snippet: line.trim().slice(0, 120),
      });
    }
  }
  return origins;
}

/**
 * @param {string} repoPath
 * @returns {Promise<Array<{ path: string, line?: number, snippetHash: string, note?: string }>>}
 */
export async function loadAllowlist(repoPath) {
  const file = path.join(writeManifestDir(repoPath), 'port-allowlist');
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row.path === 'string' && typeof row.snippetHash === 'string') {
        out.push({
          path: row.path,
          line: Number.isInteger(row.line) ? row.line : undefined,
          snippetHash: row.snippetHash,
          note: typeof row.note === 'string' ? row.note : undefined,
        });
      }
    } catch { /* skip bad lines */ }
  }
  return out;
}

/**
 * @param {string} repoPath
 * @param {{ path: string, line?: number, snippetHash: string, note?: string }} entry
 */
export async function addAllowlistEntry(repoPath, entry) {
  if (!entry?.path || !entry?.snippetHash) throw new Error('allowlist entry needs path and snippetHash');
  const dir = writeManifestDir(repoPath);
  const file = path.join(dir, 'port-allowlist');
  await fs.mkdir(dir, { recursive: true });
  const list = await loadAllowlist(repoPath);
  if (list.some((x) => x.path === entry.path && x.snippetHash === entry.snippetHash)) {
    return file;
  }
  const row = {
    path: entry.path,
    ...(entry.line != null ? { line: entry.line } : {}),
    snippetHash: entry.snippetHash,
    ...(entry.note ? { note: entry.note } : {}),
  };
  await fs.appendFile(file, `${JSON.stringify(row)}\n`, 'utf8');
  return file;
}

/**
 * Filter hits against allowlist (path + snippetHash).
 * @param {Array<{ path: string, hash: string }>} hits
 * @param {Array<{ path: string, snippetHash: string }>} allowlist
 */
export function filterHits(hits, allowlist) {
  const keys = new Set(allowlist.map((a) => `${a.path}\0${a.snippetHash}`));
  return hits.filter((h) => !keys.has(`${h.path}\0${h.hash}`));
}

/**
 * Check that each exposed port name is referenced from run, ready, or env.set; propose wires.
 * @param {object|null} manifest
 * @param {Array} [openHits]
 * @param {{ isVite?: boolean, frontends?: string[] }} [opts]
 * @returns {{ unused: string[], unreferencedHits: number, proposedWires: Record<string, string> }}
 */
export function wiringChecks(manifest, openHits = [], { isVite = false } = {}) {
  const expose = manifest?.ports?.expose && typeof manifest.ports.expose === 'object'
    ? Object.keys(manifest.ports.expose)
    : [];
  const run = String(manifest?.run || '');
  const ready = Array.isArray(manifest?.ready) ? manifest.ready.map(String).join('\n') : '';
  const envSet = manifest?.env?.set && typeof manifest.env.set === 'object' ? manifest.env.set : {};
  const setBlob = Object.values(envSet).map(String).join('\n');
  const blob = `${run}\n${ready}\n${setBlob}`;
  const unused = expose.filter((name) => {
    const suffix = exposeEnvSuffix(name);
    return !blob.includes(`{port.${name}}`)
      && !blob.includes(`{ports.${name}}`)
      && !blob.includes(`{url.${name}}`)
      && !blob.includes(`{urls.${name}}`)
      && !blob.includes(`{ports.${name}.all}`)
      && !blob.includes(`{urls.${name}.all}`)
      && !(suffix && (blob.includes(`PLENUM_PORT_${suffix}`) || blob.includes(`PLENUM_URL_${suffix}`)));
  });
  const proposedWires = {};
  const hasApiWire = Object.values(envSet).some((v) => String(v).includes('{port.api}') || String(v).includes('{url.api}'));
  if (isVite && expose.includes('api') && !hasApiWire) {
    proposedWires.VITE_API_URL = 'http://localhost:{port.api}';
  }
  for (const name of unused) {
    if (name === 'web' && !blob.includes('{port.web}') && !blob.includes('{url.web}')) {
      proposedWires.PORT = '{port.web}';
    }
  }
  return {
    unused,
    unreferencedHits: openHits.length,
    proposedWires,
  };
}
