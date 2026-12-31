import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitBuffer } from './git/run.mjs';
import { listWorktrees } from './git/board.mjs';

const KIND_BY_EXT = {
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  svg: 'image', ico: 'image', bmp: 'image', avif: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
  csv: 'csv', tsv: 'csv',
  pdf: 'pdf',
  mmd: 'mermaid', mermaid: 'mermaid',
};

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  avif: 'image/avif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
  pdf: 'application/pdf',
  css: 'text/css',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};

function assertSafeRepoPath(filePath) {
  const p = String(filePath ?? '').replace(/\\/g, '/');
  if (!p || path.isAbsolute(p) || p.split('/').includes('..') || p.startsWith('-')) {
    throw new Error('Invalid path.');
  }
  return p;
}

function extOf(filePath) {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** Preview kind from the path. Unknown extensions are text until a NUL check says binary. */
export function previewKind(filePath) {
  return KIND_BY_EXT[extOf(filePath)] || 'text';
}

export function mimeForPath(filePath) {
  return MIME_BY_EXT[extOf(filePath)] || 'application/octet-stream';
}

export function isMediaKind(kind) {
  return kind === 'image' || kind === 'video';
}

export function isBlobKind(kind) {
  return isMediaKind(kind) || kind === 'pdf';
}

export function isStyleKind(kind) {
  return kind === 'markdown' || kind === 'html' || kind === 'csv' || kind === 'mermaid' || isBlobKind(kind);
}

function protocolAllowed(filePath) {
  const ext = extOf(filePath);
  return Boolean(MIME_BY_EXT[ext]);
}

function looksLikeLfs(buf) {
  return buf.slice(0, 42).toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1');
}

function mediaHeaders(mime) {
  return {
    'Content-Type': mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  };
}

async function cwdAllowed(cwd, openRoots) {
  let real;
  try { real = fs.realpathSync.native(path.resolve(cwd)); }
  catch { return false; }
  for (const root of openRoots) {
    try {
      const { top, trees } = await listWorktrees(root);
      const paths = [top, ...trees.map((t) => t.path)];
      if (paths.some((t) => {
        try { return fs.realpathSync.native(path.resolve(t)) === real; }
        catch { return false; }
      })) return real;
    } catch { /* skip a root that is gone */ }
  }
  return false;
}

function rootAllowed(root, openRoots) {
  if (!root) return false;
  let real;
  try { real = fs.realpathSync.native(path.resolve(root)); }
  catch { return false; }
  return openRoots.some((r) => {
    try { return fs.realpathSync.native(path.resolve(r)) === real; }
    catch { return false; }
  });
}

function underDir(abs, dir) {
  const realDir = fs.realpathSync.native(path.resolve(dir));
  let realAbs;
  try { realAbs = fs.realpathSync.native(abs); }
  catch { return false; }
  return realAbs === realDir || realAbs.startsWith(realDir + path.sep);
}

/**
 * Serve a preview asset.
 * WIP: cwd + path (disk). Commit: root + sha + path (git blob).
 */
export async function servePreviewMedia(request, { openRoots, netFetch }) {
  const url = new URL(request.url);
  const rel = url.searchParams.get('path');
  if (!rel) return new Response('Bad path', { status: 400 });
  let safe;
  try { safe = assertSafeRepoPath(rel); }
  catch { return new Response('Bad path', { status: 400 }); }
  if (!protocolAllowed(safe)) return new Response('Unsupported', { status: 415 });

  const mime = mimeForPath(safe);
  const sha = String(url.searchParams.get('sha') || '').trim();
  if (sha) {
    if (!/^[0-9a-f]{7,40}$/i.test(sha)) return new Response('Invalid commit', { status: 400 });
    const root = url.searchParams.get('root');
    if (!rootAllowed(root, openRoots)) return new Response('Forbidden', { status: 403 });
    try {
      const buf = await gitBuffer(['cat-file', '-p', `${sha}:${safe}`], root);
      if (looksLikeLfs(buf)) return new Response('Unsupported', { status: 415 });
      return new Response(buf, { headers: mediaHeaders(mime) });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  }

  const cwd = url.searchParams.get('cwd');
  if (!cwd) return new Response('Bad path', { status: 400 });
  const allowedCwd = await cwdAllowed(cwd, openRoots);
  if (!allowedCwd) return new Response('Forbidden', { status: 403 });
  const abs = path.resolve(allowedCwd, safe);
  if (!(abs === allowedCwd || abs.startsWith(allowedCwd + path.sep))) {
    return new Response('Forbidden', { status: 403 });
  }
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return new Response('Not found', { status: 404 });
  if (!underDir(abs, allowedCwd)) return new Response('Forbidden', { status: 403 });
  const head = Buffer.alloc(Math.min(64, fs.statSync(abs).size));
  const fd = fs.openSync(abs, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); }
  finally { fs.closeSync(fd); }
  if (looksLikeLfs(head)) return new Response('Unsupported', { status: 415 });
  const res = await netFetch(pathToFileURL(abs).href);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(mediaHeaders(mime))) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}
