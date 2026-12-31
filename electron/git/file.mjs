import path from 'node:path';
import fs from 'node:fs';
import { git, gitBuffer } from './run.mjs';
import { isBlobKind, isStyleKind, previewKind } from '../file-preview-media.mjs';

const TEXT_TOO_LARGE = 1_500_000;

function looksLikeLfs(buf) {
  return buf.slice(0, 42).toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1');
}

function realFileInside(cwd, abs) {
  try {
    const realCwd = fs.realpathSync.native(path.resolve(cwd));
    const realAbs = fs.realpathSync.native(abs);
    return realAbs === realCwd || realAbs.startsWith(realCwd + path.sep);
  } catch {
    return false;
  }
}

function textPayload(safe, buf) {
  if (looksLikeLfs(buf) || buf.includes(0)) {
    return { path: safe, text: '', binary: true, kind: 'binary', size: buf.length };
  }
  if (buf.length > TEXT_TOO_LARGE) {
    return { path: safe, text: '', tooLarge: true, kind: previewKind(safe), size: buf.length };
  }
  const kind = previewKind(safe);
  return {
    path: safe,
    text: buf.toString('utf8'),
    binary: false,
    kind: isStyleKind(kind) ? kind : 'text',
    size: buf.length,
  };
}

/**
 * Diff of one file at a commit.
 *
 * Shape:
 * {
 *   sha: string,   // full
 *   path: string,
 *   hunks: Array<{
 *     header: string,  // e.g. "@@ -1,1 +1,2 @@"
 *     lines: Array<{ type: 'add'|'del'|'ctx', text: string }>
 *   }>
 * }
 */

/** Reject absolute paths and `..` segments before calling git. */
export function assertSafeRepoPath(filePath) {
  const p = String(filePath ?? '').replace(/\\/g, '/');
  if (!p || path.isAbsolute(p) || p.split('/').includes('..') || p.startsWith('-')) {
    throw new Error('Invalid path.');
  }
  return p;
}

function parseUnifiedHunks(patch) {
  const hunks = [];
  let cur = null;
  for (const raw of String(patch || '').split(/\n/)) {
    if (raw.startsWith('@@')) {
      cur = { header: raw.replace(/\s*$/, ''), lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith('+')) cur.lines.push({ type: 'add', text: raw.slice(1) });
    else if (raw.startsWith('-')) cur.lines.push({ type: 'del', text: raw.slice(1) });
    else if (raw.startsWith(' ')) cur.lines.push({ type: 'ctx', text: raw.slice(1) });
    // skip "\ No newline at end of file" and diff headers
  }
  return hunks;
}

const DIFF_TOO_LARGE = 1_500_000;

/** Unified diff hunks for `filePath` as of commit `sha`. */
export async function loadFileDiff(repoPath, sha, filePath) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const safe = assertSafeRepoPath(filePath);
  // One process: resolve sha + patch. -m --first-parent diffs merge commits against parent 1
  // instead of git show's default --cc (which omits clean merge changes).
  const raw = await git(['show', '-m', '--first-parent', '--format=%H', '--unified=3', id, '--', safe], cwd);
  const nl = raw.indexOf('\n');
  const full = (nl === -1 ? raw : raw.slice(0, nl)).trim();
  const patch = nl === -1 ? '' : raw.slice(nl + 1);
  if (Buffer.byteLength(patch, 'utf8') > DIFF_TOO_LARGE) {
    return { sha: full || id, path: safe, hunks: [], tooLarge: true };
  }
  if (/^Binary files /m.test(patch) || patch.includes('\0')) {
    return { sha: full || id, path: safe, hunks: [], binary: true };
  }
  return { sha: full || id, path: safe, hunks: parseUnifiedHunks(patch) };
}

/**
 * Recent commits that touched `filePath` (follows renames).
 * Shape: [{ sha, short, author, at, subject }, ...]
 */
export async function loadFileHistory(repoPath, filePath) {
  const cwd = path.resolve(repoPath);
  const safe = assertSafeRepoPath(filePath);
  const raw = await git(
    ['log', '--follow', '-n', '50', '--format=%H%x1f%h%x1f%an%x1f%at%x1f%s', '--', safe],
    cwd,
  );
  return String(raw || '')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, short, author, at, subject] = line.split('\x1f');
      return { sha, short, author, at: Number(at), subject };
    });
}

/**
 * Parse `git blame -p` into contiguous same-commit blocks.
 * Headers (author/summary) appear once per commit; later lines only have the sha header.
 */
export function parseBlamePorcelain(porcelain) {
  const meta = new Map(); // sha -> { author, subject }
  const blocks = [];
  let cur = null;

  const flush = () => {
    if (cur) blocks.push(cur);
    cur = null;
  };

  for (const raw of String(porcelain || '').split('\n')) {
    if (raw.startsWith('\t')) continue;
    const m = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/i.exec(raw);
    if (m) {
      const sha = m[1];
      const startLine = Number(m[3]);
      const info = meta.get(sha) || { author: '', subject: '' };
      if (cur && cur.sha === sha && startLine === cur.endLine + 1) {
        cur.endLine = startLine;
      } else {
        flush();
        cur = {
          sha,
          short: sha.slice(0, 7),
          author: info.author,
          subject: info.subject,
          startLine,
          endLine: startLine,
        };
      }
      continue;
    }
    if (raw.startsWith('author ')) {
      const sha = cur?.sha;
      if (!sha) continue;
      const author = raw.slice(7);
      const prev = meta.get(sha) || { author: '', subject: '' };
      meta.set(sha, { ...prev, author });
      if (cur) cur.author = author;
      continue;
    }
    if (raw.startsWith('summary ')) {
      const sha = cur?.sha;
      if (!sha) continue;
      const subject = raw.slice(8);
      const prev = meta.get(sha) || { author: '', subject: '' };
      meta.set(sha, { ...prev, subject });
      if (cur) cur.subject = subject;
    }
  }
  flush();
  return blocks;
}

/** Blame blocks for `filePath` as of commit `sha`. */
export async function loadFileBlame(repoPath, sha, filePath) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const safe = assertSafeRepoPath(filePath);
  const full = (await git(['rev-parse', id], cwd)).trim();
  const porcelain = await git(['blame', '-p', full, '--', safe], cwd);
  return { sha: full, path: safe, blocks: parseBlamePorcelain(porcelain) };
}

/** Full file text at `sha:path` (`git show`). */
export async function loadFileShow(repoPath, sha, filePath) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const safe = assertSafeRepoPath(filePath);
  const full = (await git(['rev-parse', id], cwd)).trim();
  const text = await git(['show', `${full}:${safe}`], cwd);
  return { sha: full, path: safe, text: String(text ?? '') };
}


/** Working-tree diff vs HEAD for one path (WIP peek). */
export async function loadWorkingDiff(repoPath, filePath) {
  const cwd = path.resolve(repoPath);
  const safe = assertSafeRepoPath(filePath);
  let patch = '';
  try {
    patch = await git(['diff', '--unified=3', 'HEAD', '--', safe], cwd);
  } catch { /* empty */ }
  if (/^Binary files /m.test(patch) || patch.includes('\0')) {
    return { sha: 'WORKTREE', path: safe, hunks: [], binary: true };
  }
  if (!patch.trim()) {
    // Untracked or identical to HEAD - synthesize from file on disk vs empty/HEAD blob
    const abs = path.join(cwd, safe);
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory() || !realFileInside(cwd, abs)) {
      return { sha: 'WORKTREE', path: safe, hunks: [], binary: false, empty: true };
    }
    const buf = fs.readFileSync(abs);
    if (isBlobKind(previewKind(safe)) || buf.includes(0) || looksLikeLfs(buf)) {
      return { sha: 'WORKTREE', path: safe, hunks: [], binary: true };
    }
    const text = buf.toString('utf8');
    // Heuristic: treat as all-add if untracked
    const tracked = await git(['ls-files', '--', safe], cwd).then((s) => !!s.trim()).catch(() => false);
    if (!tracked) {
      const lines = text.split('\n');
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      return {
        sha: 'WORKTREE',
        path: safe,
        hunks: [{
          header: `@@ -0,0 +1,${lines.length} @@`,
          lines: lines.map((text) => ({ type: 'add', text })),
        }],
        binary: false,
        empty: false,
      };
    }
  }
  return { sha: 'WORKTREE', path: safe, hunks: parseUnifiedHunks(patch), binary: false, empty: !patch.trim() };
}

/** Working-tree file for Preview. Media skips the text body and the text size cap. */
export async function loadWorkingShow(repoPath, filePath) {
  const cwd = path.resolve(repoPath);
  const safe = assertSafeRepoPath(filePath);
  const abs = path.join(cwd, safe);
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    return { path: safe, text: '', missing: true };
  }
  if (!realFileInside(cwd, abs)) {
    return { path: safe, text: '', missing: true };
  }
  const kind = previewKind(safe);
  const size = fs.statSync(abs).size;
  if (isBlobKind(kind)) {
    const head = Buffer.alloc(Math.min(64, size));
    const fd = fs.openSync(abs, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); }
    finally { fs.closeSync(fd); }
    if (looksLikeLfs(head)) return { path: safe, text: '', binary: true, kind: 'binary', size };
    return { path: safe, text: '', binary: false, kind, size };
  }
  const buf = fs.readFileSync(abs);
  return textPayload(safe, buf);
}

/** File at a commit for Preview. Media reports size only; text is decoded as UTF-8. */
export async function loadFilePreview(repoPath, sha, filePath) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const safe = assertSafeRepoPath(filePath);
  const full = (await git(['rev-parse', id], cwd)).trim();
  try {
    await git(['cat-file', '-e', `${full}:${safe}`], cwd);
  } catch {
    return { sha: full, path: safe, text: '', missing: true };
  }
  const kind = previewKind(safe);
  const size = Number(String(await git(['cat-file', '-s', `${full}:${safe}`], cwd)).trim()) || 0;
  if (isBlobKind(kind)) {
    if (size > 0 && size < 200) {
      const head = await gitBuffer(['cat-file', '-p', `${full}:${safe}`], cwd);
      if (looksLikeLfs(head)) return { sha: full, path: safe, text: '', binary: true, kind: 'binary', size };
    }
    return { sha: full, path: safe, text: '', binary: false, kind, size };
  }
  if (size > TEXT_TOO_LARGE) {
    return { sha: full, path: safe, text: '', tooLarge: true, kind, size };
  }
  const buf = await gitBuffer(['cat-file', '-p', `${full}:${safe}`], cwd);
  return { sha: full, ...textPayload(safe, buf) };
}
