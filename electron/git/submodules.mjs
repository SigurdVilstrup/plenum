import { git } from './run.mjs';
import { loadBoard } from './board.mjs';

export async function submoduleStatus(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!lane) throw new Error('Lane not found.');
  let raw = '';
  try {
    raw = await git(['submodule', 'status'], lane.path);
  } catch {
    return [];
  }
  return raw.split(/\n/).filter(Boolean).map((line) => {
    const m = line.match(/^([ U+-])([0-9a-f]+) (.+?)(?: \((.+)\))?$/);
    if (!m) return { raw: line };
    const [, flag, sha, pathName, describe] = m;
    return {
      path: pathName,
      sha,
      describe: describe || '',
      uninitialized: flag === '-',
      dirty: flag === '+',
      unmerged: flag === 'U',
    };
  });
}

export async function submoduleInit(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  await git(['submodule', 'init'], lane.path);
  return loadBoard(root);
}

export async function submoduleUpdate(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  await git(['submodule', 'update', '--init', '--recursive'], lane.path);
  return loadBoard(root);
}

export async function submoduleSync(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  await git(['submodule', 'sync', '--recursive'], lane.path);
  return loadBoard(root);
}

export async function submoduleDeinit(root, laneIndex, { force = false } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex) || board.lanes[0];
  if (!force) throw new Error('Deinit needs confirmation.');
  await git(['submodule', 'deinit', '-f', '--all'], lane.path);
  return loadBoard(root);
}
