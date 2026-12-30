import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitPath,
  mergePath,
  commonToolDirs,
  resolveNvmVersion,
  readLoginShellPath,
  resolveEnrichedPath,
  enrichEnv,
  resetShellPathCache,
  readLoginShellPathAsync,
  applyShellPathAsync,
  shellPathPending,
} from './shell-path.mjs';
import { EventEmitter } from 'node:events';

test('mergePath prepends unique dirs and keeps base order', () => {
  assert.equal(
    mergePath('/usr/bin:/bin', ['/opt/homebrew/bin', '/usr/bin'], 'darwin'),
    '/opt/homebrew/bin:/usr/bin:/bin',
  );
});

test('splitPath drops empties and duplicates', () => {
  assert.deepEqual(splitPath(':/a::/a:/b:', 'darwin'), ['/a', '/b']);
});

test('resolveNvmVersion maps major alias 20 to latest v20.x', () => {
  const nvmRoot = '/Users/dev/.nvm';
  const exists = new Set([
    `${nvmRoot}/versions/node`,
    `${nvmRoot}/alias/default`,
  ]);
  const got = resolveNvmVersion(nvmRoot, {
    existsSync: (p) => exists.has(p),
    readdirSync: () => ['v18.0.0', 'v20.13.1', 'v20.20.2', 'v22.23.5'],
    readFileSync: (p) => {
      if (p.endsWith('alias/default')) return '20\n';
      throw new Error('missing');
    },
  });
  assert.equal(got, 'v20.20.2');
});

test('commonToolDirs finds homebrew + nvm default on mac', () => {
  const home = '/Users/dev';
  const exists = new Set([
    '/opt/homebrew/bin',
    '/Users/dev/.nvm/versions/node',
    '/Users/dev/.nvm/versions/node/v20.20.2/bin',
    '/Users/dev/.nvm/alias/default',
    '/Users/dev/.local/bin',
  ]);
  const dirs = commonToolDirs({
    home,
    nvmDir: '/Users/dev/.nvm',
    platform: 'darwin',
    existsSync: (p) => exists.has(p),
    readdirSync: (p) => {
      if (p.endsWith('versions/node')) return ['v18.0.0', 'v20.20.2'];
      return [];
    },
    readFileSync: (p) => {
      if (p.endsWith('alias/default')) return 'v20.20.2\n';
      throw new Error('missing');
    },
  });
  assert.ok(dirs.includes('/opt/homebrew/bin'));
  assert.ok(dirs.includes('/Users/dev/.nvm/versions/node/v20.20.2/bin'));
  assert.ok(dirs.includes('/Users/dev/.local/bin'));
});

test('commonToolDirs on Windows includes nodejs and pnpm when present', () => {
  const prev = {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    ProgramFiles: process.env.ProgramFiles,
  };
  process.env.LOCALAPPDATA = 'C:\\Users\\dev\\AppData\\Local';
  process.env.APPDATA = 'C:\\Users\\dev\\AppData\\Roaming';
  process.env.ProgramFiles = 'C:\\Program Files';
  try {
    const exists = new Set([
      'C:\\Program Files\\nodejs',
      'C:\\Users\\dev\\AppData\\Local\\pnpm',
      'C:\\Users\\dev\\AppData\\Roaming\\npm',
    ]);
    const dirs = commonToolDirs({
      home: 'C:\\Users\\dev',
      platform: 'win32',
      existsSync: (p) => exists.has(p),
    });
    assert.ok(dirs.includes('C:\\Program Files\\nodejs'));
    assert.ok(dirs.includes('C:\\Users\\dev\\AppData\\Local\\pnpm'));
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('readLoginShellPath is skipped on win32', () => {
  assert.equal(
    readLoginShellPath({
      platform: 'win32',
      execFileSyncImpl: () => {
        throw new Error('should not run');
      },
    }),
    null,
  );
});

test('readLoginShellPath returns shell PATH on unix', () => {
  const got = readLoginShellPath({
    platform: 'darwin',
    shell: '/bin/zsh',
    execFileSyncImpl: (bin, args) => {
      assert.equal(bin, '/bin/zsh');
      assert.deepEqual(args, ['-ilc', 'printf %s "$PATH"']);
      return '/Users/dev/.nvm/versions/node/v20.20.2/bin:/opt/homebrew/bin:/usr/bin\n';
    },
  });
  assert.equal(got, '/Users/dev/.nvm/versions/node/v20.20.2/bin:/opt/homebrew/bin:/usr/bin');
});

test('resolveEnrichedPath merges shell + common over slim Electron PATH', () => {
  resetShellPathCache();
  const enriched = resolveEnrichedPath({
    pathEnv: '/usr/bin:/bin',
    platform: 'darwin',
    home: '/Users/dev',
    nvmDir: '/Users/dev/.nvm',
    useCache: false,
    includeLoginShell: true,
    existsSync: (p) => p === '/opt/homebrew/bin' || p.endsWith('/.local/bin'),
    readdirSync: () => [],
    readFileSync: () => {
      throw new Error('no nvm');
    },
    execFileSyncImpl: () => '/Users/dev/.nvm/versions/node/v20.20.2/bin:/opt/homebrew/bin:/usr/bin',
  });
  assert.match(enriched, /^\/Users\/dev\/\.nvm\/versions\/node\/v20\.20\.2\/bin:/);
  assert.match(enriched, /\/opt\/homebrew\/bin/);
  assert.match(enriched, /\/usr\/bin:/);
  assert.match(enriched, /:\/bin$/);
});

test('enrichEnv prepends common tool dirs without spawning a shell', () => {
  resetShellPathCache();
  let shellCalls = 0;
  const env = enrichEnv(
    { PATH: '/usr/bin:/bin', HOME: '/Users/dev', FOO: '1' },
    {
      platform: 'darwin',
      home: '/Users/dev',
      nvmDir: '/Users/dev/.nvm',
      useCache: false,
      existsSync: (p) => p === '/opt/homebrew/bin',
      readdirSync: () => [],
      readFileSync: () => {
        throw new Error('no');
      },
      execFileSyncImpl: () => {
        shellCalls += 1;
        return '/custom/pnpm/bin:/usr/bin';
      },
    },
  );
  assert.equal(env.FOO, '1');
  assert.equal(shellCalls, 0);
  assert.match(env.PATH, /^\/opt\/homebrew\/bin:/);
});

// A fake child process: emits stdout data and close when told to, records kill().
function fakeShell({ stdout = '', code = 0, closeAfter = 0, never = false, exitOnly = false, error = null } = {}) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.killed = false;
    child.kill = () => { child.killed = true; };
    calls.push({ cmd, args, opts, child });
    setTimeout(() => {
      if (error) { child.emit('error', error); return; }
      child.stdout.emit('data', stdout);
      if (exitOnly) child.emit('exit', code);
      else if (!never) child.emit('close', code);
    }, closeAfter);
    return child;
  };
  return { spawnImpl, calls };
}

test('readLoginShellPathAsync reads the login shell PATH with stdin closed', async () => {
  const { spawnImpl, calls } = fakeShell({ stdout: '/opt/homebrew/bin:/usr/bin\n' });
  const out = await readLoginShellPathAsync({ platform: 'darwin', shell: '/bin/zsh', env: {}, spawnImpl });
  assert.equal(out, '/opt/homebrew/bin:/usr/bin');
  assert.deepEqual(calls[0].args, ['-ilc', 'printf %s "$PATH"']);
  assert.deepEqual(calls[0].opts.stdio, ['ignore', 'pipe', 'ignore']);
});

test('readLoginShellPathAsync resolves null on failure, error, and win32', async () => {
  assert.equal(await readLoginShellPathAsync({ platform: 'darwin', env: {}, spawnImpl: fakeShell({ code: 1, stdout: '/x' }).spawnImpl }), null);
  assert.equal(await readLoginShellPathAsync({ platform: 'darwin', env: {}, spawnImpl: fakeShell({ error: new Error('ENOENT') }).spawnImpl }), null);
  assert.equal(await readLoginShellPathAsync({ platform: 'win32', spawnImpl: () => { throw new Error('must not spawn'); } }), null);
});

test('readLoginShellPathAsync settles and kills a shell that never closes its output', async () => {
  const { spawnImpl, calls } = fakeShell({ stdout: '/partial', never: true });
  const out = await readLoginShellPathAsync({ platform: 'darwin', env: {}, spawnImpl, timeoutMs: 30 });
  assert.equal(out, null);
  assert.equal(calls[0].child.killed, true);
});

test('readLoginShellPathAsync uses the output when the shell exits but its stdout stays open', async () => {
  const { spawnImpl, calls } = fakeShell({ stdout: '/opt/bin', exitOnly: true });
  const out = await readLoginShellPathAsync({ platform: 'darwin', env: {}, spawnImpl, timeoutMs: 2000 });
  assert.equal(out, '/opt/bin');
  assert.equal(calls[0].child.killed, true);
});

test('applyShellPathAsync is pending until the read lands, then updates PATH once', async () => {
  resetShellPathCache();
  const before = process.env.PATH;
  let release;
  const read = () => new Promise((r) => { release = r; });
  try {
    const p = applyShellPathAsync({ platform: 'darwin', read, basePath: '/usr/bin:/bin' });
    assert.equal(shellPathPending(), p);
    assert.equal(applyShellPathAsync({ platform: 'darwin', read }), p, 'a second call reuses the read');
    release('/from/shell');
    const enriched = await p;
    assert.ok(enriched.split(':').includes('/from/shell'));
    assert.ok(enriched.split(':').includes('/usr/bin'));
    assert.equal(process.env.PATH, enriched);
    assert.equal(shellPathPending(), null);
    assert.equal(enrichEnv({ PATH: '/usr/bin' }).PATH, enriched, 'later spawns get the shell PATH from the cache');
  } finally {
    process.env.PATH = before;
    resetShellPathCache();
  }
});

test('applyShellPathAsync still settles when the read fails', async () => {
  resetShellPathCache();
  const before = process.env.PATH;
  try {
    const enriched = await applyShellPathAsync({ platform: 'darwin', read: () => Promise.reject(new Error('boom')), basePath: '/usr/bin:/bin' });
    assert.ok(enriched.split(':').includes('/usr/bin'));
    assert.equal(shellPathPending(), null);
  } finally {
    process.env.PATH = before;
    resetShellPathCache();
  }
});

test('shellPathPending is null when no startup read was started', () => {
  resetShellPathCache();
  assert.equal(shellPathPending(), null);
});
