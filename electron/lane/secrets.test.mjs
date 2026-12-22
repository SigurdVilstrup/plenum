import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getMap,
  has,
  isInternalRoot,
  listAgentKeys,
  listKeys,
  readAvailableSecrets,
  remove,
  rename,
  repoSecretHash,
  resolveManifestSecrets,
  secretsFilePath,
  set,
  setAgentAccess,
  validateSecretKey,
} from './secrets.mjs';

function makeFakeKeyProvider(initial = null) {
  let stored = initial ? Buffer.from(initial) : null;
  let reads = 0;
  let creates = 0;
  return {
    get reads() { return reads; },
    get creates() { return creates; },
    async readMasterKey() {
      reads += 1;
      return stored ? Buffer.from(stored) : null;
    },
    async createMasterKey(keyBuf) {
      creates += 1;
      if (stored) return { duplicate: true };
      stored = Buffer.from(keyBuf);
      return { created: true };
    },
  };
}

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-secrets-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  return { dir, home, repo, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('secrets round-trip: set, listKeys, has, getMap, remove never expose values in metadata or return', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    assert.deepEqual(await listKeys(repo, { home }), []);

    const res1 = await set(repo, 'DATABASE_URL', 'postgres://user:supersecret@localhost/db', { home, keyProvider });
    assert.deepEqual(res1, { keys: ['DATABASE_URL'] });
    assert.equal(JSON.stringify(res1).includes('supersecret'), false);

    const res2 = await set(repo, 'STRIPE_SECRET_KEY', 'sk_test_123456', { home, keyProvider });
    assert.deepEqual(res2, { keys: ['DATABASE_URL', 'STRIPE_SECRET_KEY'] });

    assert.deepEqual(await listKeys(repo, { home }), ['DATABASE_URL', 'STRIPE_SECRET_KEY']);
    assert.equal(await has(repo, 'DATABASE_URL', { home }), true);
    assert.equal(await has(repo, 'OTHER_KEY', { home }), false);

    // Ciphertext file on disk must not contain plaintext secret values
    const file = secretsFilePath(repo, home);
    const rawDisk = fs.readFileSync(file, 'utf8');
    assert.equal(rawDisk.includes('supersecret'), false);
    assert.equal(rawDisk.includes('sk_test_123456'), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    }

    // getMap returns ONLY requested keys
    const map = await getMap(repo, ['DATABASE_URL'], { home, keyProvider });
    assert.deepEqual(map, { DATABASE_URL: 'postgres://user:supersecret@localhost/db' });
    assert.equal('STRIPE_SECRET_KEY' in map, false);

    // remove deletes one key, and removes file when last key is gone
    assert.deepEqual(await remove(repo, 'DATABASE_URL', { home, keyProvider }), { keys: ['STRIPE_SECRET_KEY'] });
    assert.equal(await has(repo, 'DATABASE_URL', { home }), false);
    assert.deepEqual(await remove(repo, 'STRIPE_SECRET_KEY', { home, keyProvider }), { keys: [] });
    assert.equal(fs.existsSync(file), false);
  } finally {
    cleanup();
  }
});

test('getMap and resolveManifestSecrets fail with SECRETS_MISSING naming missing keys without calling keychain unnecessarily', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    await set(repo, 'DATABASE_URL', 'postgres://ok', { home, keyProvider });
    const readsBefore = keyProvider.reads;

    await assert.rejects(
      () => resolveManifestSecrets(repo, { env: { from: ['DATABASE_URL', 'STRIPE_SECRET_KEY', 'DEMO_PASSWORD'] } }, { home, keyProvider }),
      (err) => err?.code === 'SECRETS_MISSING'
        && Array.isArray(err.missingKeys)
        && err.missingKeys.join(',') === 'STRIPE_SECRET_KEY,DEMO_PASSWORD'
        && err.message.includes('STRIPE_SECRET_KEY')
        && err.message.includes('DEMO_PASSWORD'),
    );
    // Missing metadata short-circuits before decrypting
    assert.equal(keyProvider.reads, readsBefore);

    // Empty env.from never calls keychain
    assert.deepEqual(await resolveManifestSecrets(repo, { env: { from: [] } }, { home, keyProvider }), {});
    assert.equal(keyProvider.reads, readsBefore);
  } finally {
    cleanup();
  }
});

test('tampered ciphertext or copied file from another repo fails decryption', async () => {
  const { dir, home, repo, cleanup } = makeTempEnv();
  const otherRepo = path.join(dir, 'other-repo');
  fs.mkdirSync(otherRepo, { recursive: true });
  const keyProvider = makeFakeKeyProvider();
  try {
    await set(repo, 'API_KEY', 'secret-val', { home, keyProvider });
    const srcFile = secretsFilePath(repo, home);
    const dstFile = secretsFilePath(otherRepo, home);
    fs.copyFileSync(srcFile, dstFile);

    // AAD binds ciphertext to canonical repo path
    await assert.rejects(
      () => getMap(otherRepo, ['API_KEY'], { home, keyProvider }),
      /Could not decrypt/,
    );

    // Corrupt JSON fails listKeys & getMap explicitly
    fs.writeFileSync(srcFile, '{not-json', 'utf8');
    await assert.rejects(() => listKeys(repo, { home }), /corrupted/i);
  } finally {
    cleanup();
  }
});

test('concurrent first-time sets share one master key when duplicate item occurs', async () => {
  const { dir, home, repo, cleanup } = makeTempEnv();
  const repo2 = path.join(dir, 'repo2');
  fs.mkdirSync(repo2, { recursive: true });
  let stored = null;
  let createCalls = 0;
  const racingProvider = {
    async readMasterKey() {
      return stored ? Buffer.from(stored) : null;
    },
    async createMasterKey(buf) {
      createCalls += 1;
      if (createCalls === 1) {
        // Simulate another process winning the keychain race just before this create ran
        stored = Buffer.alloc(32, 7);
        return { duplicate: true };
      }
      stored = Buffer.from(buf);
      return { created: true };
    },
  };
  try {
    await Promise.all([
      set(repo, 'A', '1', { home, keyProvider: racingProvider }),
      set(repo2, 'B', '2', { home, keyProvider: racingProvider }),
    ]);
    assert.deepEqual(await getMap(repo, ['A'], { home, keyProvider: racingProvider }), { A: '1' });
    assert.deepEqual(await getMap(repo2, ['B'], { home, keyProvider: racingProvider }), { B: '2' });
  } finally {
    cleanup();
  }
});

test('canonical symlink path and dynamic HOME isolate stores cleanly', async () => {
  const { dir, home, repo, cleanup } = makeTempEnv();
  const linkRepo = path.join(dir, 'repo-symlink');
  fs.symlinkSync(repo, linkRepo);
  const keyProvider = makeFakeKeyProvider();
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(repoSecretHash(repo), repoSecretHash(linkRepo));
    await set(linkRepo, 'TOKEN', 'abc', { keyProvider });
    assert.deepEqual(await listKeys(repo), ['TOKEN']);
    assert.deepEqual(await getMap(repo, ['TOKEN'], { keyProvider }), { TOKEN: 'abc' });
  } finally {
    process.env.HOME = prevHome;
    cleanup();
  }
});

test('readAvailableSecrets swallows keychain errors and returns available keys when unlocked', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    await set(repo, 'A', 'val-a', { home, keyProvider });
    const manifest = { env: { from: ['A', 'B'] } };
    assert.deepEqual(await readAvailableSecrets(repo, manifest, { home, keyProvider }), { A: 'val-a' });

    const lockedProvider = {
      async readMasterKey() { throw new Error('Keychain locked'); },
      async createMasterKey() { throw new Error('Keychain locked'); },
    };
    assert.deepEqual(await readAvailableSecrets(repo, manifest, { home, keyProvider: lockedProvider }), {});
  } finally {
    cleanup();
  }
});

test('validateSecretKey and set reject invalid key names and empty or null-byte values', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    assert.equal(validateSecretKey(' MY_KEY_1 '), 'MY_KEY_1');
    for (const bad of ['', '1ABC', 'BAD=KEY', 'BAD KEY', 'BAD-KEY']) {
      assert.throws(() => validateSecretKey(bad));
    }
    await assert.rejects(() => set(repo, 'VALID_KEY', '', { home, keyProvider }));
    await assert.rejects(() => set(repo, 'VALID_KEY', 'a\0b', { home, keyProvider }));
  } finally {
    cleanup();
  }
});

test('rename moves the value to the new key and refuses missing source or taken target', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    await set(repo, 'OLD', 'v1', { home, keyProvider });
    await set(repo, 'TAKEN', 'v2', { home, keyProvider });
    await assert.rejects(() => rename(repo, 'NOPE', 'X', { home, keyProvider }), /No stored secret/);
    await assert.rejects(() => rename(repo, 'OLD', 'TAKEN', { home, keyProvider }), /already exists/);
    assert.deepEqual(await rename(repo, 'OLD', 'NEW', { home, keyProvider }), { keys: ['NEW', 'TAKEN'] });
    assert.deepEqual(await getMap(repo, ['NEW', 'TAKEN'], { home, keyProvider }), { NEW: 'v1', TAKEN: 'v2' });
  } finally {
    cleanup();
  }
});

test('agent access is per key: off by default, survives updates, follows rename, drops on remove', async () => {
  const { home, repo, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  const o = { home, keyProvider };
  try {
    await set(repo, 'A', 'v1', o);
    await set(repo, 'B', 'v2', o);
    assert.deepEqual(await listAgentKeys(repo, o), []);
    await assert.rejects(() => setAgentAccess(repo, 'NOPE', true, o), /No stored secret/);
    await setAgentAccess(repo, 'A', true, o);
    await set(repo, 'A', 'v1b', o);
    await set(repo, 'C', 'v3', o);
    assert.deepEqual(await listAgentKeys(repo, o), ['A']);
    assert.deepEqual(await getMap(repo, ['A'], o), { A: 'v1b' });
    await rename(repo, 'A', 'A2', o);
    assert.deepEqual(await listAgentKeys(repo, o), ['A2']);
    await remove(repo, 'B', o);
    assert.deepEqual(await listAgentKeys(repo, o), ['A2']);
    await remove(repo, 'A2', o);
    assert.deepEqual(await listAgentKeys(repo, o), []);
    await setAgentAccess(repo, 'C', true, o);
    await setAgentAccess(repo, 'C', false, o);
    assert.deepEqual(await listAgentKeys(repo, o), []);
  } finally {
    cleanup();
  }
});

test('env.from never resolves inside Plenum\'s own state folder, symlinks included', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  const keyProvider = makeFakeKeyProvider();
  try {
    const team = path.join(home, 'run', 'team');
    fs.mkdirSync(team, { recursive: true });
    await set(team, 'TEAM_SESSION', 'session-value', { home, keyProvider });
    const link = path.join(dir, 'looks-like-a-repo');
    fs.symlinkSync(team, link);
    const manifest = { env: { from: ['TEAM_SESSION'] } };
    assert.equal(isInternalRoot(link, home), true);
    await assert.rejects(resolveManifestSecrets(team, manifest, { home, keyProvider }), /internal Plenum state/);
    await assert.rejects(resolveManifestSecrets(link, manifest, { home, keyProvider }), /internal Plenum state/);
    assert.deepEqual(await readAvailableSecrets(link, manifest, { home, keyProvider }), {});
    assert.equal(isInternalRoot(path.join(dir, 'repo'), home), false);
  } finally {
    cleanup();
  }
});
