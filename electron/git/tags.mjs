import { git, gitOk } from './run.mjs';
import { loadBoard } from './board.mjs';

const SHA = /^[0-9a-f]{7,40}$/i;

function assertName(name) {
  const n = String(name || '').trim();
  if (!n || n.startsWith('-') || /\s/.test(n) || n.includes('..')) throw new Error('Invalid tag name.');
  return n;
}

/** True when the repo already has signing configured — never invent keys. */
export async function signingAvailable(root) {
  const board = await loadBoard(root);
  const cwd = board.lanes[0]?.path || root;
  const get = async (key) => {
    try {
      return (await git(['config', '--get', key], cwd)).trim();
    } catch {
      return '';
    }
  };
  const signingkey = await get('user.signingkey');
  const tagSign = await get('tag.gpgSign');
  const commitSign = await get('commit.gpgSign');
  return Boolean(signingkey || tagSign === 'true' || commitSign === 'true');
}

export async function createTag(root, laneIndex, { sha, name, message = '', signed = false } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  const tip = String(sha || lane.head || '').trim();
  if (!SHA.test(tip)) throw new Error('Invalid commit id.');
  const tag = assertName(name);
  const msg = String(message || '').trim();
  if (signed) {
    if (!(await signingAvailable(root))) throw new Error('Signing isn’t configured in this repo.');
    await git(['tag', '-s', tag, '-m', msg || tag, tip], lane.path);
  } else if (msg) {
    await git(['tag', '-a', tag, '-m', msg, tip], lane.path);
  } else {
    await git(['tag', tag, tip], lane.path);
  }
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
