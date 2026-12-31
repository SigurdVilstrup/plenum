import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { enrichEnv, shellPathPending } from '../shell-path.mjs';

let cachedGitBin;

function pathFor(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

/** Well-known git locations. Dock-launched apps often have a slim PATH. */
export function gitCandidates({
  home = process.env.HOME || process.env.USERPROFILE || '',
  platform = process.platform,
} = {}) {
  const join = pathFor(platform).join;
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return [
      'git.exe',
      'git',
      join(pf, 'Git', 'cmd', 'git.exe'),
      join(pf86, 'Git', 'cmd', 'git.exe'),
      local ? join(local, 'Programs', 'Git', 'cmd', 'git.exe') : null,
    ].filter(Boolean);
  }
  return [
    'git',
    '/usr/bin/git',
    '/opt/homebrew/bin/git',
    '/usr/local/bin/git',
    '/Library/Developer/CommandLineTools/usr/bin/git',
    home ? join(home, '.local/bin/git') : null,
  ].filter(Boolean);
}

/**
 * Absolute git binary when we can find one. Bare `git` is only returned when
 * nothing on PATH or the usual install paths exists, so spawn can still try.
 */
export function resolveGitBin({
  existsSync = fs.existsSync,
  pathEnv = process.env.PATH || process.env.Path || '',
  platform = process.platform,
  home,
  bins = null,
  useCache = true,
} = {}) {
  const custom = Boolean(bins) || existsSync !== fs.existsSync || pathEnv !== (process.env.PATH || process.env.Path || '');
  if (useCache && !custom && cachedGitBin) return cachedGitBin;

  const list = bins || gitCandidates({ home, platform });
  const join = pathFor(platform).join;
  const gitName = platform === 'win32' ? 'git.exe' : 'git';
  const delim = platform === 'win32' ? ';' : ':';
  let found = null;
  for (const b of list) {
    if (b === 'git' || b === 'git.exe') {
      for (const dir of String(pathEnv).split(delim)) {
        if (!dir) continue;
        const abs = join(dir, gitName);
        if (existsSync(abs)) {
          found = abs;
          break;
        }
      }
      if (found) break;
      continue;
    }
    if (existsSync(b)) {
      found = b;
      break;
    }
  }
  const bin = found || gitName;
  if (useCache && !custom && found) cachedGitBin = found;
  return bin;
}

/** Tests only. */
export function resetGitBinCache() {
  cachedGitBin = undefined;
}

function missingFolderError(cwd) {
  return new Error(`Folder not found: ${cwd}`);
}

function cwdMissing(cwd) {
  if (!cwd) return false;
  try {
    return !fs.existsSync(cwd);
  } catch {
    return false;
  }
}

/**
 * Run git; reject on non-zero. While the app's startup PATH read is still running, wait for it
 * so hooks and filters (git-lfs, husky) find the same tools as in Terminal.
 */
export function git(args, cwd, extraEnv) {
  const pending = shellPathPending();
  const run = () => runGit(args, cwd, extraEnv);
  if (pending) return pending.then(run, run);
  return runGit(args, cwd, extraEnv);
}

/** Read stdout/stderr in parallel to avoid pipe stalls. */
function runGit(args, cwd, extraEnv) {
  return new Promise((resolve, reject) => {
    // Node reports spawn git ENOENT when cwd is gone, even though git itself is installed.
    if (cwdMissing(cwd)) {
      reject(missingFolderError(cwd));
      return;
    }
    // Dock-launched Electron has a slim PATH; husky hooks need node/pnpm like Terminal.
    const env = enrichEnv({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    });
    // Drop ambient git overrides so fixtures aren't poisoned by the parent
    // environment (CI runners / nested git invocations can set these).
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_COMMON_DIR',
      'GIT_INDEX_FILE',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    ]) {
      delete env[key];
    }
    Object.assign(env, extraEnv);
    const child = spawn(resolveGitBin({ pathEnv: env.PATH || env.Path || '' }), ['--no-pager', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      if (e?.code === 'ENOENT') {
        reject(cwdMissing(cwd) ? missingFolderError(cwd) : new Error('Git is not installed, or Plenum cannot find it.'));
        return;
      }
      reject(e);
    });
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error((err || out || `git ${args.join(' ')} failed`).trim()));
    });
  });
}

export async function gitOk(args, cwd) {
  try {
    await git(args, cwd);
    return true;
  } catch {
    return false;
  }
}

/** Run git and return stdout as bytes. Use for blobs that must not be decoded as UTF-8. */
export function gitBuffer(args, cwd, extraEnv) {
  const pending = shellPathPending();
  const run = () => runGitBuffer(args, cwd, extraEnv);
  if (pending) return pending.then(run, run);
  return runGitBuffer(args, cwd, extraEnv);
}

function runGitBuffer(args, cwd, extraEnv) {
  return new Promise((resolve, reject) => {
    if (cwdMissing(cwd)) {
      reject(missingFolderError(cwd));
      return;
    }
    const env = enrichEnv({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
    });
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_COMMON_DIR',
      'GIT_INDEX_FILE',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    ]) {
      delete env[key];
    }
    Object.assign(env, extraEnv);
    const child = spawn(resolveGitBin({ pathEnv: env.PATH || env.Path || '' }), ['--no-pager', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env,
    });
    const chunks = [];
    let err = '';
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { chunks.push(d); });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      if (e?.code === 'ENOENT') {
        reject(cwdMissing(cwd) ? missingFolderError(cwd) : new Error('Git is not installed, or Plenum cannot find it.'));
        return;
      }
      reject(e);
    });
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error((err || `git ${args.join(' ')} failed`).trim()));
    });
  });
}
