import { git, gitOk } from './run.mjs';
import { loadBoard } from './board.mjs';

const SHA = /^[0-9a-f]{7,40}$/i;

function assertName(name) {
  const n = String(name || '').trim();
  if (!n || n.startsWith('-') || /\s/.test(n) || n.includes('..')) throw new Error('Invalid tag name.');
  return n;
}

export async function createTag(root, laneIndex, { sha, name, message = '' } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const tip = String(sha || lane.head || '').trim();
  if (!SHA.test(tip)) throw new Error('Invalid commit id.');
  const tag = assertName(name);
  const msg = String(message || '').trim();
  if (msg) await git(['tag', '-a', tag, '-m', msg, tip], lane.path);
  else await git(['tag', tag, tip], lane.path);
  return loadBoard(root);
}

export async function deleteTag(root, laneIndex, { name, remote = false } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const tag = assertName(name);
  if (remote) await git(['push', 'origin', `--delete`, `refs/tags/${tag}`], lane.path);
  else await git(['tag', '-d', tag], lane.path);
  return loadBoard(root);
}

export async function pushTags(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  await git(['push', '--tags'], lane.path);
  return loadBoard(root);
}

export async function tagExists(cwd, name) {
  return gitOk(['show-ref', '--verify', '--quiet', `refs/tags/${assertName(name)}`], cwd);
}
