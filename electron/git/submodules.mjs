import { git } from './run.mjs';
import { loadBoard, resolveLaneContext } from './board.mjs';

export async function submoduleStatus(root, laneIndex) {
  const { lane } = await resolveLaneContext(root, laneIndex, { fallbackPrimary: true });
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
  const { lane } = await resolveLaneContext(root, laneIndex, { fallbackPrimary: true });
  await git(['submodule', 'init'], lane.path);
  return loadBoard(root, { tier: 'local' });
}

export async function submoduleUpdate(root, laneIndex) {
  const { lane } = await resolveLaneContext(root, laneIndex, { fallbackPrimary: true });
  await git(['submodule', 'update', '--init', '--recursive'], lane.path);
  return loadBoard(root, { tier: 'local' });
}

export async function submoduleSync(root, laneIndex) {
  const { lane } = await resolveLaneContext(root, laneIndex, { fallbackPrimary: true });
  await git(['submodule', 'sync', '--recursive'], lane.path);
  return loadBoard(root, { tier: 'local' });
}

export async function submoduleDeinit(root, laneIndex, { force = false } = {}) {
  const { lane } = await resolveLaneContext(root, laneIndex, { fallbackPrimary: true });
  if (!force) throw new Error('Deinit needs confirmation.');
  await git(['submodule', 'deinit', '-f', '--all'], lane.path);
  return loadBoard(root, { tier: 'local' });
}
