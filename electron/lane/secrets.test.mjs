import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getMap,
  has,
  isInternalRoot,
  safeStorageKeyProvider,
  defaultKeyProvider,
  useSafeStorage,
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

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (t) => Buffer.from(`wrapped:${t}`, 'utf8'),
    decryptString: (b) => {
      const t = Buffer.from(b).toString('utf8');
      if (!t.startsWith('wrapped:')) throw new Error('bad');
      return t.slice(8);
    },
  };
}

function fakeLegacy(key) {
  let stored = key ? Buffer.from(key) : null;
  const legacy = {
    deleted: 0,
    async readMasterKey() { return stored ? Buffer.from(stored) : null; },
    async createMasterKey(k) { stored = Buffer.from(k); return { created: true }; },
    async deleteMasterKey() { legacy.deleted += 1; stored = null; },
  };
  return legacy;
}

const wrapFor = (key) => Buffer.from(`wrapped:${key.toString('base64')}`).toString('base64');

test('safeStorage provider migrates from the legacy item, rotates the key and re-seals every repo', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    const k1 = Buffer.alloc(32, 1);
    const legacy = fakeLegacy(k1);
    const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
    await set(a, 'A_KEY', 'value-a-12345', { home, keyProvider: legacy });
    await set(b, 'B_KEY', 'value-b-12345', { home, keyProvider: legacy });

    const safe = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy });
    const k2 = await safe.readMasterKey();
    assert.ok(k2 && !k2.equals(k1), 'key rotated');
    assert.equal(legacy.deleted, 1);
    assert.ok(fs.existsSync(path.join(home, 'secrets', 'master.key.safe')));
    assert.ok(!fs.existsSync(path.join(home, 'secrets', 'master.key.safe.pending')));
    assert.deepEqual(await getMap(a, ['A_KEY'], { home, keyProvider: safe }), { A_KEY: 'value-a-12345' });
    assert.deepEqual(await getMap(b, ['B_KEY'], { home, keyProvider: safe }), { B_KEY: 'value-b-12345' });
    await assert.rejects(getMap(a, ['A_KEY'], { home, keyProvider: fakeLegacy(k1) }), /decrypt/, 'old key no longer opens anything');

    const again = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy: fakeLegacy(null) });
    assert.ok((await again.readMasterKey()).equals(k2), 'later runs reuse the wrapped key');
  } finally {
    cleanup();
  }
});

test('an interrupted migration resumes: half the stores on the new key, half on the old', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    const k1 = Buffer.alloc(32, 1);
    const k2 = Buffer.alloc(32, 2);
    const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
    await set(a, 'A_KEY', 'value-a-12345', { home, keyProvider: fakeLegacy(k1) });
    await set(b, 'B_KEY', 'value-b-12345', { home, keyProvider: fakeLegacy(k1) });
    // Crash state: pending key written, repo a already re-sealed with it, b not yet.
    fs.writeFileSync(path.join(home, 'secrets', 'master.key.safe.pending'), wrapFor(k2));
    fs.rmSync(secretsFilePath(a, home));
    await set(a, 'A_KEY', 'value-a-12345', { home, keyProvider: fakeLegacy(k2) });

    const legacy = fakeLegacy(k1);
    const safe = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy });
    assert.ok((await safe.readMasterKey()).equals(k2));
    assert.deepEqual(await getMap(a, ['A_KEY'], { home, keyProvider: safe }), { A_KEY: 'value-a-12345' });
    assert.deepEqual(await getMap(b, ['B_KEY'], { home, keyProvider: safe }), { B_KEY: 'value-b-12345' });
    assert.equal(legacy.deleted, 1);
  } finally {
    cleanup();
  }
});

test('no key anywhere but sealed stores exist: refuse instead of minting a new key', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    const a = path.join(dir, 'a');
    await set(a, 'A_KEY', 'value-a-12345', { home, keyProvider: fakeLegacy(Buffer.alloc(32, 1)) });
    const safe = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy: fakeLegacy(null) });
    await assert.rejects(safe.readMasterKey(), (e) => e.code === 'SECRETS_KEY_LOST');
    await assert.rejects(set(a, 'OTHER', 'value-x-12345', { home, keyProvider: fakeLegacy(null) }), (e) => e.code === 'SECRETS_KEY_LOST');
  } finally {
    cleanup();
  }
});

test('fresh install creates a wrapped key; dev builds never delete the legacy item', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    const legacy = fakeLegacy(null);
    const safe = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy, deleteLegacy: false });
    await set(path.join(dir, 'a'), 'A_KEY', 'value-a-12345', { home, keyProvider: safe });
    assert.ok(fs.existsSync(path.join(home, 'secrets', 'master.key.safe')));
    assert.deepEqual(await getMap(path.join(dir, 'a'), ['A_KEY'], { home, keyProvider: safe }), { A_KEY: 'value-a-12345' });

    const env2 = makeTempEnv();
    try {
      const legacy2 = fakeLegacy(Buffer.alloc(32, 3));
      await set(path.join(env2.dir, 'a'), 'A_KEY', 'value-a-12345', { home: env2.home, keyProvider: legacy2 });
      await safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home: env2.home, legacy: legacy2, deleteLegacy: false }).readMasterKey();
      assert.equal(legacy2.deleted, 0);
    } finally {
      env2.cleanup();
    }
  } finally {
    cleanup();
  }
});

test('a home with no sealed stores never reads or deletes the legacy item', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    const legacy = fakeLegacy(Buffer.alloc(32, 7));
    let reads = 0;
    const read = legacy.readMasterKey; legacy.readMasterKey = async () => { reads += 1; return read(); };
    const safe = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy });
    await set(path.join(dir, 'a'), 'A_KEY', 'value-a-12345', { home, keyProvider: safe });
    const again = safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy });
    await again.readMasterKey();
    assert.equal(legacy.deleted, 0);
    assert.ok((await read()).equals(Buffer.alloc(32, 7)), 'real install key untouched');
    assert.equal(reads, 1, 'only the steady-state copy check reads it');
  } finally {
    cleanup();
  }
});

test('a legacy item holding the same key (after a downgrade) is cleaned up', async () => {
  const { home, cleanup } = makeTempEnv();
  try {
    const k = Buffer.alloc(32, 9);
    fs.mkdirSync(path.join(home, 'secrets'), { recursive: true });
    fs.writeFileSync(path.join(home, 'secrets', 'master.key.safe'), wrapFor(k));
    const legacy = fakeLegacy(k);
    await safeStorageKeyProvider({ safeStorage: fakeSafeStorage(), home, legacy }).readMasterKey();
    assert.equal(legacy.deleted, 1);
  } finally {
    cleanup();
  }
});

test('the app-wide provider is shared per home: one unwrap and legacy check per process', async () => {
  const { dir, home, cleanup } = makeTempEnv();
  try {
    let decrypts = 0;
    const ss = fakeSafeStorage();
    const dec = ss.decryptString; ss.decryptString = (b) => { decrypts += 1; return dec(b); };
    useSafeStorage({ safeStorage: ss, legacy: fakeLegacy(null) });
    const opts = { home, keyProvider: defaultKeyProvider({ platform: 'darwin', home }) };
    await set(path.join(dir, 'a'), 'A_KEY', 'value-a-12345', opts);
    for (let i = 0; i < 3; i++) await getMap(path.join(dir, 'a'), ['A_KEY'], { home, keyProvider: defaultKeyProvider({ platform: 'darwin', home }) });
    assert.equal(defaultKeyProvider({ platform: 'darwin', home }), opts.keyProvider);
    assert.ok(decrypts <= 1, `decrypts=${decrypts}`);
  } finally {
    useSafeStorage(null);
    cleanup();
  }
});
