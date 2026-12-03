import { git } from './run.mjs';
import { loadBoard } from './board.mjs';

export async function listReflog(root, laneIndex, { limit = 50 } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const n = Math.min(200, Math.max(1, Number(limit) || 50));
  const raw = await git(['reflog', '-n', String(n), '--format=%H\t%gd\t%gs'], lane.path);
  return raw.split(/\n/).filter(Boolean).map((line) => {
    const [sha, selector, ...rest] = line.split('\t');
    return { sha, selector, subject: rest.join('\t') };
  });
}

export async function recoverFromReflog(root, laneIndex, { sha, branch } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const tip = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(tip)) throw new Error('Invalid commit id.');
  const name = String(branch || '').trim();
  if (!name || name.startsWith('-') || /\s/.test(name)) throw new Error('Invalid branch name.');
  await git(['branch', name, tip], lane.path);
  return loadBoard(root);
}
