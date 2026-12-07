import fs from 'node:fs';
import path from 'node:path';

/** Common repo-root (and one-level) favicon locations - first hit wins. */
const CANDIDATES = [
  'favicon.ico',
  'favicon.svg',
  'favicon.png',
  'favicon.webp',
  'apple-touch-icon.png',
  'apple-touch-icon.ico',
  'public/favicon.ico',
  'public/favicon.svg',
  'public/favicon.png',
  'public/favicon.webp',
  'app/favicon.ico',
  'app/favicon.svg',
  'app/favicon.png',
  'static/favicon.ico',
  'static/favicon.svg',
  'static/favicon.png',
  'assets/favicon.ico',
  'assets/favicon.svg',
  'assets/favicon.png',
  'src/favicon.ico',
  'src/favicon.svg',
  'src/favicon.png',
  'web/favicon.ico',
  'client/public/favicon.ico',
  'client/public/favicon.svg',
  'client/public/favicon.png',
];

const MIME = {
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

/** Auto-detect favicons stay small in tabs.json. */
const MAX_BYTES = 64 * 1024;
/** Larger square repo icons can still be referenced via faviconRel (plenum-img://). */
const AUTO_REL_MAX_BYTES = 2 * 1024 * 1024;

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.output',
  'coverage', 'vendor', 'target', 'Pods', 'DerivedData', '.turbo', '.cache',
  'tmp', 'temp', '.venv', 'venv', '__pycache__',
]);

const PICK_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg']);
const AUTO_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg', '.ico', '.webp']);
const PICK_MAX = 300;
const PICK_DEPTH = 5;
const WALK_MAX_ENTRIES = 2000;
const SQUARE_RATIO_TOLERANCE = 1.05;

/** Name tokens that bump a file into “Suggested”. */
const SUGGEST_RE = /icon|logo|glyph|favicon|mark|brand|symbol|app[-_]?icon/i;

const THIRD_PARTY_BRAND_RE = /(?:^|[^a-z0-9])(github|gitlab|twitter|x-logo|discord|slack|google|apple|microsoft|facebook|meta|youtube|linkedin|npm|yarn|pnpm|docker|kubernetes|react|vue|svelte|angular|tailwind|cursor|vscode|zed|windsurf|claude|codex|copilot|gemini|aider|devin|anthropic|openai)(?:$|[^a-z0-9])/i;
const NON_PRODUCT_PATH_RE = /(^|\/)(docs?|tests?|__tests__|fixtures?|examples?|screenshots?|storybook|ai-badges?|mocks?|e2e)\//i;

const SVG_LENGTH_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(px|pt|pc|mm|cm|in|em|rem)?\s*$/i;
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function realRootDir(root) {
  const resolved = path.resolve(root);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function underRoot(abs, root) {
  const rel = path.relative(root, abs);
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function readSafeFile(abs, realRoot, maxBytes = MAX_BYTES) {
  const real = fs.realpathSync(abs);
  if (!underRoot(real, realRoot)) return null;
  const st = fs.statSync(real);
  if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return null;
  return fs.readFileSync(real);
}

function toDataUrl(abs, buf) {
  return `data:${mimeFor(abs)};base64,${buf.toString('base64')}`;
}

function readExactAt(fd, pos, len) {
  const buf = Buffer.allocUnsafe(len);
  let total = 0;
  while (total < len) {
    const n = fs.readSync(fd, buf, total, len - total, pos + total);
    if (n <= 0) return null;
    total += n;
  }
  return buf;
}

function parsePngDimensions(fd, size) {
  if (size < 24) return null;
  const buf = readExactAt(fd, 0, 24);
  if (!buf) return null;
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47
    || buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseJpegDimensions(fd, size) {
  if (size < 4) return null;
  const soi = readExactAt(fd, 0, 2);
  if (!soi || soi[0] !== 0xff || soi[1] !== 0xd8) return null;
  let pos = 2;
  const maxScan = Math.min(size, 512 * 1024);
  let hops = 0;
  while (pos + 2 <= maxScan && hops < 256) {
    hops += 1;
    const head = readExactAt(fd, pos, 2);
    if (!head || head[0] !== 0xff) return null;
    let marker = head[1];
    pos += 2;
    while (marker === 0xff && pos < maxScan) {
      const next = readExactAt(fd, pos, 1);
      if (!next) return null;
      marker = next[0];
      pos += 1;
    }
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (pos + 2 > maxScan) return null;
    const lenBuf = readExactAt(fd, pos, 2);
    if (!lenBuf) return null;
    const segLen = lenBuf.readUInt16BE(0);
    if (segLen < 2) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 7 || pos + 7 > size) return null;
      const sof = readExactAt(fd, pos + 2, 5);
      if (!sof) return null;
      const height = sof.readUInt16BE(1);
      const width = sof.readUInt16BE(3);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    pos += segLen;
  }
  return null;
}

function parseWebpDimensions(fd, size) {
  if (size < 30) return null;
  const buf = readExactAt(fd, 0, 30);
  if (!buf) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return null;
    const b = buf.readUInt32LE(21);
    const width = (b & 0x3fff) + 1;
    const height = ((b >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8X') {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function parseIcoDimensions(fd, size) {
  if (size < 22) return null;
  const head = readExactAt(fd, 0, 6);
  if (!head) return null;
  if (head.readUInt16LE(0) !== 0 || head.readUInt16LE(2) !== 1) return null;
  const count = head.readUInt16LE(4);
  if (count <= 0 || count > 64 || size < 6 + count * 16) return null;
  const dir = readExactAt(fd, 6, count * 16);
  if (!dir) return null;
  let bestSquare = null;
  let first = null;
  for (let i = 0; i < count; i += 1) {
    const off = i * 16;
    const width = dir[off] || 256;
    const height = dir[off + 1] || 256;
    if (!first) first = { width, height };
    if (width === height && (!bestSquare || width > bestSquare.width)) {
      bestSquare = { width, height };
    }
  }
  return bestSquare || first;
}

function parseSvgLength(raw) {
  if (!raw) return null;
  const m = SVG_LENGTH_RE.exec(raw);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit: (m[2] || '').toLowerCase() };
}

function parseSvgAttr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

function parseSvgDimensions(fd, size) {
  const readLen = Math.min(size, 16 * 1024);
  if (readLen <= 0) return null;
  const buf = readExactAt(fd, 0, readLen);
  if (!buf) return null;
  const cleaned = buf.toString('utf8')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\?[\s\S]*?\?>/g, ' ')
    .replace(/<!DOCTYPE[\s\S]*?>/i, ' ');
  const m = /<svg\b([^>]*)>/i.exec(cleaned);
  if (!m) return null;
  const attrs = m[1] || '';
  if (/(?:^|\s)hidden(?:\s|=|$)/i.test(attrs)) return null;
  const style = parseSvgAttr(attrs, 'style');
  if (style && /\bdisplay\s*:\s*none\b/i.test(style)) return null;

  const w = parseSvgLength(parseSvgAttr(attrs, 'width'));
  const h = parseSvgLength(parseSvgAttr(attrs, 'height'));
  if (w && h && (w.unit === h.unit || !w.unit || !h.unit)) {
    return { width: w.value, height: h.value };
  }

  const vb = parseSvgAttr(attrs, 'viewBox');
  if (vb) {
    const nums = vb.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      return { width: nums[2], height: nums[3] };
    }
  }
  return null;
}

/** Read natural pixel/viewBox dimensions for PNG, JPEG, WebP, ICO, or SVG. */
export function readImageDimensions(absPath) {
  const ext = path.extname(absPath).toLowerCase();
  if (!AUTO_EXTS.has(ext)) return null;
  let fd;
  try {
    fd = fs.openSync(absPath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size <= 0) return null;
    if (ext === '.png') return parsePngDimensions(fd, st.size);
    if (ext === '.jpg' || ext === '.jpeg') return parseJpegDimensions(fd, st.size);
    if (ext === '.webp') return parseWebpDimensions(fd, st.size);
    if (ext === '.ico') return parseIcoDimensions(fd, st.size);
    if (ext === '.svg') return parseSvgDimensions(fd, st.size);
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function isSquareDimensions(dims) {
  if (!dims || !(dims.width > 0) || !(dims.height > 0)) return false;
  const ratio = Math.max(dims.width, dims.height) / Math.min(dims.width, dims.height);
  return ratio <= SQUARE_RATIO_TOLERANCE;
}

/** Fuzzy score - higher = more likely a tab glyph. */
export function imageNameScore(relPath, repoName = '') {
  const base = path.basename(relPath, path.extname(relPath));
  const ext = path.extname(relPath).toLowerCase();
  const full = relPath.replace(/\\/g, '/').toLowerCase();
  let score = 0;
  if (/favicon/i.test(base) || /favicon/i.test(full)) score += 80;
  if (/logo/i.test(base)) score += 50;
  if (/glyph/i.test(base)) score += 45;
  if (/icon/i.test(base)) score += 40;
  if (/mark|brand|symbol/i.test(base)) score += 25;
  if (/app[-_]?icon/i.test(base)) score += 35;
  // Path hints (assets/icons/…)
  if (/\/(icons?|logo|brand|branding|favicons?)\//i.test(full)) score += 20;
  if (/^favicon\./i.test(path.basename(relPath))) score += 30;
  // Repo-name affinity
  const cleanRepo = String(repoName || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (cleanRepo.length >= 2) {
    const cleanFull = full.replace(/[^a-z0-9]+/g, '');
    if (cleanFull.includes(cleanRepo)) score += 30;
  }
  // Penalize third-party brand marks unless the repo itself shares that name
  const thirdParty = THIRD_PARTY_BRAND_RE.exec(base);
  if (thirdParty && (!cleanRepo || !cleanRepo.includes(thirdParty[1].toLowerCase()))) {
    score -= 45;
  }
  // Penalize docs/tests/fixtures/badges directories relative to app/branding/public assets
  if (NON_PRODUCT_PATH_RE.test(full)) score -= 30;
  if (ext === '.svg' || ext === '.ico') score += 5;
  // Prefer shallower files slightly
  const depth = full.split('/').length - 1;
  score -= Math.min(depth, 6);
  return score;
}

export function isSuggestedImage(relPath) {
  return SUGGEST_RE.test(path.basename(relPath)) || SUGGEST_RE.test(relPath);
}

function findCandidateFavicon(realRoot) {
  for (const rel of CANDIDATES) {
    const abs = path.join(realRoot, rel);
    try {
      const buf = readSafeFile(abs, realRoot);
      if (!buf) continue;
      return { favicon: toDataUrl(abs, buf), faviconRel: null };
    } catch {
      /* missing or unreadable - try next */
    }
  }
  return null;
}

function findSquareSuggestedImages(realRoot, { maxBytes = AUTO_REL_MAX_BYTES } = {}) {
  const repoName = path.basename(realRoot);
  const out = [];
  let visited = 0;
  const queue = [{ dir: realRoot, depth: 0 }];
  for (let head = 0; head < queue.length && visited < WALK_MAX_ENTRIES; head += 1) {
    const { dir, depth } = queue[head];
    if (depth > PICK_DEPTH) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const ent of entries) {
      if (visited >= WALK_MAX_ENTRIES) break;
      visited += 1;
      const name = ent.name;
      if (name.startsWith('.') && name !== '.') continue;
      const abs = path.join(dir, name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(name) && depth + 1 <= PICK_DEPTH) {
          queue.push({ dir: abs, depth: depth + 1 });
        }
        continue;
      }
      if (!ent.isFile() && !ent.isSymbolicLink()) continue;
      const ext = path.extname(name).toLowerCase();
      if (!AUTO_EXTS.has(ext)) continue;
      const rel = path.relative(realRoot, abs).split(path.sep).join('/');
      if (!isSuggestedImage(rel)) continue;
      try {
        let target = abs;
        if (ent.isSymbolicLink()) {
          target = fs.realpathSync(abs);
          if (!underRoot(target, realRoot)) continue;
        }
        const st = fs.statSync(target);
        if (!st.isFile() || st.size <= 0 || st.size > maxBytes) continue;
        if (!isSquareDimensions(readImageDimensions(target))) continue;
        out.push({
          rel,
          abs: target,
          ext,
          size: st.size,
          score: imageNameScore(rel, repoName),
        });
      } catch { /* skip */ }
    }
  }
  out.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  return out;
}

/**
 * Find the best automatic tab icon for a repo:
 * 1) Explicit CANDIDATES (<= 64 KB data URL)
 * 2) Repo walk picking the highest-scoring 1:1 square icon/logo/glyph/brand image.
 * Returns { favicon, faviconRel } or null.
 */
export function findRepoAutoFavicon(repoRoot) {
  const realRoot = realRootDir(repoRoot);
  const direct = findCandidateFavicon(realRoot);
  if (direct) return direct;

  const hits = findSquareSuggestedImages(realRoot, { maxBytes: AUTO_REL_MAX_BYTES });
  for (const hit of hits) {
    if (hit.size <= MAX_BYTES) {
      try {
        const buf = fs.readFileSync(hit.abs);
        if (buf.length > 0 && buf.length <= MAX_BYTES) {
          return { favicon: toDataUrl(hit.abs, buf), faviconRel: null };
        }
      } catch { /* try next */ }
    }
    if (PICK_EXTS.has(hit.ext)) {
      return { favicon: null, faviconRel: hit.rel };
    }
  }
  return null;
}

/** Return a data-URL for the first favicon found under repoRoot, or null. */
export function readRepoFaviconDataUrl(repoRoot) {
  const realRoot = realRootDir(repoRoot);
  const direct = findCandidateFavicon(realRoot);
  if (direct?.favicon) return direct.favicon;

  const hits = findSquareSuggestedImages(realRoot, { maxBytes: MAX_BYTES });
  for (const hit of hits) {
    try {
      const buf = fs.readFileSync(hit.abs);
      if (buf.length > 0 && buf.length <= MAX_BYTES) return toDataUrl(hit.abs, buf);
    } catch { /* try next */ }
  }
  return null;
}

/** Custom protocol URL so the sandboxed renderer can show local repo images. */
export function toPlenumImgUrl(absPath) {
  return `plenum-img://local/?p=${encodeURIComponent(absPath)}`;
}

/** Resolve a repo-relative image to a plenum-img: URL for the renderer. */
export function repoImageFileUrl(repoRoot, relPath) {
  const realRoot = realRootDir(repoRoot);
  const rel = String(relPath || '').replace(/^[/\\]+/, '');
  if (!rel || rel.split(/[\\/]/).includes('..')) return null;
  const abs = path.resolve(realRoot, rel);
  if (!underRoot(abs, realRoot)) return null;
  const ext = path.extname(abs).toLowerCase();
  if (!PICK_EXTS.has(ext)) return null;
  try {
    const real = fs.realpathSync(abs);
    if (!underRoot(real, realRoot)) return null;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size <= 0) return null;
    return toPlenumImgUrl(abs);
  } catch {
    return null;
  }
}

/** True if absPath is under one of the given repo roots (symlink-safe). */
export function isPathUnderRepos(absPath, repoRoots) {
  let realAbs;
  try {
    realAbs = fs.realpathSync(path.resolve(absPath));
  } catch {
    return false;
  }
  for (const root of repoRoots) {
    const realRoot = realRootDir(root);
    if (realAbs === realRoot || underRoot(realAbs, realRoot)) return true;
  }
  return false;
}

/**
 * Scan the checkout for PNG / JPEG / SVG the user can pick.
 * Returns [{ rel, fileUrl, score, suggested }] sorted suggested-first.
 */
export function listRepoImages(repoRoot) {
  const realRoot = realRootDir(repoRoot);
  const repoName = path.basename(realRoot);
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= PICK_MAX || depth > PICK_DEPTH) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { return; }
    for (const ent of entries) {
      if (out.length >= PICK_MAX) return;
      const name = ent.name;
      if (name.startsWith('.') && name !== '.') continue;
      const abs = path.join(dir, name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        walk(abs, depth + 1);
        continue;
      }
      if (!ent.isFile() && !ent.isSymbolicLink()) continue;
      const ext = path.extname(name).toLowerCase();
      if (!PICK_EXTS.has(ext)) continue;
      try {
        let target = abs;
        if (ent.isSymbolicLink()) {
          target = fs.realpathSync(abs);
          if (!underRoot(target, realRoot)) continue;
        }
        const st = fs.statSync(target);
        if (!st.isFile() || st.size <= 0) continue;
        const rel = path.relative(realRoot, abs).split(path.sep).join('/');
        const score = imageNameScore(rel, repoName);
        out.push({
          rel,
          fileUrl: toPlenumImgUrl(abs),
          score,
          suggested: isSuggestedImage(rel) || score >= 35,
        });
      } catch { /* skip */ }
    }
  };
  walk(realRoot, 0);
  out.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  return out;
}

export {
  CANDIDATES as FAVICON_CANDIDATES,
  MAX_BYTES as FAVICON_MAX_BYTES,
  PICK_MAX as FAVICON_PICK_MAX,
};
