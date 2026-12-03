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
} from './shell-path.mjs';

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
