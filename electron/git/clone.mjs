import fs from 'node:fs';
import path from 'node:path';
import { git } from './run.mjs';

function scrubUrl(url) {
  const u = String(url || '').trim();
  if (!u) throw new Error('Clone URL required.');
  if (/\s/.test(u)) throw new Error('Invalid clone URL.');
  return u;
}

export async function cloneRepo({ url, dir, branch = '', depth = 0, origin = 'origin' } = {}) {
  const remote = scrubUrl(url);
  const target = path.resolve(String(dir || '').trim());
  if (!target) throw new Error('Destination folder required.');
  if (fs.existsSync(target)) {
    const entries = fs.readdirSync(target);
    if (entries.length) throw new Error('Destination folder is not empty.');
  } else {
    fs.mkdirSync(target, { recursive: true });
  }
  const args = ['clone'];
  if (origin && origin !== 'origin') args.push('--origin', String(origin).trim());
  if (branch) args.push('--branch', String(branch).trim());
  const d = Number(depth) || 0;
  if (d > 0) args.push('--depth', String(d));
  args.push(remote, target);
  try {
    await git(args, path.dirname(target));
  } catch (e) {
    // Avoid leaking credentialed URLs in UI toasts.
    const msg = String(e?.message || e).replace(remote, '[remote]');
    throw new Error(msg);
  }
  return { path: target };
}

export async function initRepo({ dir } = {}) {
  const target = path.resolve(String(dir || '').trim());
  if (!target) throw new Error('Folder required.');
  if (fs.existsSync(path.join(target, '.git'))) throw new Error('Already a git repository.');
  fs.mkdirSync(target, { recursive: true });
  await git(['init', '-b', 'main'], target);
  return { path: target };
}
