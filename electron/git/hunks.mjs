import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './run.mjs';
import { loadBoard } from './board.mjs';

function assertRelPath(p) {
  const s = String(p || '');
  if (!s || path.isAbsolute(s) || s.split(/[\\/]/).includes('..')) throw new Error(`Invalid path: ${p}`);
  return s;
}

/**
 * Build a unified diff patch for one hunk and apply to the index.
 * `hunk` = { header, lines: [{ type: 'add'|'del'|'ctx', text }] }
 * reverse=true unstages (apply -R --cached).
 */
export function hunkToPatch(filePath, hunk) {
  const file = assertRelPath(filePath);
  const header = String(hunk?.header || '').trim();
  if (!/^@@ /.test(header)) throw new Error('Invalid hunk header.');
  const body = (hunk.lines || []).map((l) => {
    const mark = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
    return `${mark}${l.text ?? ''}`;
  }).join('\n');
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    header,
    body,
    '',
  ].join('\n');
}

export async function applyHunk(root, laneIndex, { path: filePath, hunk, reverse = false } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const patch = hunkToPatch(filePath, hunk);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-hunk-'));
  const patchFile = path.join(dir, 'hunk.patch');
  fs.writeFileSync(patchFile, patch);
  try {
    const args = ['apply', '--cached'];
    if (reverse) args.push('-R');
    args.push(patchFile);
    await git(args, lane.path);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/binary|cannot apply|corrupt patch/i.test(msg)) {
      throw new Error('Can’t apply that hunk (binary, rename, or conflict). Stage the whole file instead.');
    }
    throw e;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return loadBoard(root);
}

export async function cleanUntracked(root, laneIndex, { paths = null, force = false } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  if (!force) throw new Error('Clean needs confirmation.');
  const list = Array.isArray(paths) ? paths.map(assertRelPath) : [];
  if (list.length) await git(['clean', '-f', '--', ...list], lane.path);
  else await git(['clean', '-fd'], lane.path);
  return loadBoard(root);
}

export async function restoreFileFromCommit(root, laneIndex, { sha, path: filePath } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const tip = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(tip)) throw new Error('Invalid commit id.');
  const file = assertRelPath(filePath);
  await git(['restore', '--source', tip, '--worktree', '--staged', '--', file], lane.path).catch(async () => {
    await git(['checkout', tip, '--', file], lane.path);
  });
  return loadBoard(root);
}
