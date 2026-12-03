import { spawn } from 'node:child_process';
import { enrichEnv } from '../shell-path.mjs';

/** Run git; reject on non-zero. Read stdout/stderr in parallel to avoid pipe stalls. */
export function git(args, cwd, extraEnv) {
  return new Promise((resolve, reject) => {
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
    const child = spawn('git', ['--no-pager', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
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
