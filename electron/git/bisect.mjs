import fs from 'node:fs';
import path from 'node:path';
import { git } from './run.mjs';
import { loadBoard } from './board.mjs';

async function gitDir(cwd) {
  const d = (await git(['rev-parse', '--git-dir'], cwd)).trim();
  return path.isAbsolute(d) ? d : path.join(cwd, d);
}

export async function bisectStatus(root) {
  const board = await loadBoard(root);
  for (const lane of board.lanes || []) {
    try {
      const abs = await gitDir(lane.path);
      if (fs.existsSync(path.join(abs, 'BISECT_LOG')) || fs.existsSync(path.join(abs, 'BISECT_START'))) {
        return { active: true, root: lane.path, laneIndex: lane.index };
      }
    } catch { /* empty */ }
  }
  return { active: false, root: board.lanes[0]?.path || root };
}

/**
 * Map commit SHA → bisect pill kinds (good / bad / skip / culprit).
 * Reads refs/bisect/*; culprit from BISECT_LOG “first bad commit” when present.
 */
export async function listBisectMarks(cwd) {
  const marks = new Map();
  const add = (sha, kind) => {
    const id = String(sha || '').trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(id)) return;
    const cur = marks.get(id) || [];
    if (!cur.includes(kind)) cur.push(kind);
    marks.set(id, cur);
  };
  try {
    const raw = await git(['for-each-ref', 'refs/bisect/', '--format=%(refname)%09%(objectname)'], cwd);
    for (const line of raw.split(/\n/).filter(Boolean)) {
      const [ref, sha] = line.split('\t');
      if (!sha) continue;
      const leaf = String(ref || '').split('/').pop() || '';
      if (leaf === 'bad' || leaf.startsWith('bad-')) add(sha, 'bad');
      else if (leaf.startsWith('good')) add(sha, 'good');
      else if (leaf.startsWith('skip')) add(sha, 'skip');
    }
  } catch { /* no bisect refs */ }
  try {
    const abs = await gitDir(cwd);
    const logPath = path.join(abs, 'BISECT_LOG');
    if (fs.existsSync(logPath)) {
      const log = fs.readFileSync(logPath, 'utf8');
      const m = /^(?:#\s*)?([0-9a-f]{7,40})\s+is the first bad commit/mi.exec(log)
        || /^# first bad commit:\s*\[([0-9a-f]{7,40})\]/mi.exec(log);
      if (m?.[1]) add(m[1], 'culprit');
    }
  } catch { /* empty */ }
  return marks;
}

export async function bisectStart(root, laneIndex, { bad, good } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Protected checkout never starts bisect.');
  const status = await bisectStatus(root);
  if (status.active) throw new Error('Bisect already in progress in this repo.');
  await git(['bisect', 'start'], lane.path);
  if (bad) await git(['bisect', 'bad', String(bad)], lane.path);
  if (good) await git(['bisect', 'good', String(good)], lane.path);
  return loadBoard(root);
}

export async function bisectMark(root, laneIndex, which) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const w = String(which || '').toLowerCase();
  if (!['good', 'bad', 'skip'].includes(w)) throw new Error('Use good, bad, or skip.');
  const out = await git(['bisect', w], lane.path);
  const board2 = await loadBoard(root);
  return { ...board2, bisectOut: out.trim() };
}

export async function bisectEnd(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  await git(['bisect', 'reset'], lane.path);
  return loadBoard(root);
}
