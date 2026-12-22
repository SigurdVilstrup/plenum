import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { runHome } from '../paths.mjs';

const KEYCHAIN_SERVICE = 'sh.plenum.secrets';
const KEYCHAIN_ACCOUNT = 'master-key';
const SECRET_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;

/** Canonical path resolving symlinks (e.g. /var -> /private/var on macOS). */
function canonicalPath(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}

/**
 * True when `root` is Plenum's own state folder (Team session, vault keys) or inside it.
 * Compared on real paths, so a symlink can't dress it up as a repo.
 */
export function isInternalRoot(root, home = runHome()) {
  const a = canonicalPath(root);
  const h = canonicalPath(home);
  return a === h || a.startsWith(h + path.sep);
}

function refuseInternalRoot(root, opts) {
  if (isInternalRoot(root, opts.home)) throw new Error('Refused: internal Plenum state directory is not a repository.');
}

/** Validate a secret env var name (letters, digits, underscores; cannot start with digit). */
export function validateSecretKey(key) {
  const k = String(key ?? '').trim();
  if (!SECRET_KEY_RE.test(k)) {
    throw new Error(`Invalid secret key "${k}". Use letters, digits, and underscores (cannot start with a digit).`);
  }
  return k;
}

function validateSecretValue(value) {
  if (typeof value !== 'string' || !value.length || value.includes('\0')) {
    throw new Error('Secret value must be a non-empty string without null bytes.');
  }
}

/** Stable 32-hex hash of canonical primary repo root. */
export function repoSecretHash(root) {
  return crypto.createHash('sha256').update(canonicalPath(root)).digest('hex').slice(0, 32);
}

/** Secrets directory under live `runHome()` (never cached at import time). */
export function secretsDir(home = runHome()) {
  return path.join(home, 'secrets');
}

export function secretsFilePath(root, home = runHome()) {
  return path.join(secretsDir(home), `${repoSecretHash(root)}.json`);
}

function makeMissingSecretsError(missingKeys) {
  const list = [...missingKeys];
  const err = new Error(`Missing secrets for env.from: ${list.join(', ')}. Set them in Settings → Secrets.`);
  err.code = 'SECRETS_MISSING';
  err.missingKeys = list;
  return err;
}

async function ensureSecretsDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try { await fsp.chmod(dir, 0o700); } catch { /* ignore on non-POSIX */ }
}

async function withFileLock(lockFile, fn) {
  await ensureSecretsDir(path.dirname(lockFile));
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd = null;
  while (true) {
    try {
      fd = fs.openSync(lockFile, 'wx', 0o600);
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockFile);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockFile);
          continue;
        }
      } catch { /* race on unlink/stat */ }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for secrets store lock.');
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lockFile); } catch { /* ignore */ }
  }
}

function execStdin(cmd, args, input, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout, stderr });
    });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}

function parseMasterKeyText(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const buf = Buffer.from(s, 'base64');
  if (buf.length !== 32) {
    throw new Error('Stored secrets master key has an invalid length.');
  }
  return buf;
}

function darwinKeyProvider() {
  const sec = '/usr/bin/security';
  const quoteI = (v) => `"${String(v).replace(/["\\]/g, '\\$&')}"`;
  return {
    async readMasterKey() {
      try {
        const { stdout } = await execStdin(sec, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w']);
        return parseMasterKeyText(stdout);
      } catch (err) {
        const msg = `${err?.stderr || ''}\n${err?.message || ''}`;
        if (err?.code === 44 || /-25300\b|could not be found/i.test(msg)) return null;
        throw new Error(`macOS Keychain unavailable or locked (${msg.trim() || 'find-generic-password failed'}). Unlock Keychain and try again.`);
      }
    },
    async createMasterKey(keyBuf) {
      const cmd = `add-generic-password -a ${quoteI(KEYCHAIN_ACCOUNT)} -s ${quoteI(KEYCHAIN_SERVICE)} -l ${quoteI('Plenum Lane Secrets')} -w ${quoteI(keyBuf.toString('base64'))}\n`;
      try {
        await execStdin(sec, ['-i'], cmd);
        return { created: true };
      } catch (err) {
        const msg = `${err?.stderr || ''}\n${err?.message || ''}`;
        if (err?.code === 45 || /-25299\b|already exists/i.test(msg)) return { duplicate: true };
        throw new Error(`Unable to store master key in macOS Keychain (${msg.trim() || 'add-generic-password failed'}).`);
      }
    },
  };
}

function linuxKeyProvider() {
  return {
    async readMasterKey() {
      try {
        const { stdout } = await execStdin('secret-tool', ['lookup', 'service', KEYCHAIN_SERVICE, 'account', KEYCHAIN_ACCOUNT]);
        return parseMasterKeyText(stdout);
      } catch (err) {
        if (err?.code === 1) return null;
        if (err?.code === 'ENOENT') {
          throw new Error('Secret storage unavailable: install libsecret-tools (`secret-tool`) to store secrets.');
        }
        throw new Error(`OS secret keyring unavailable (${(err?.stderr || err?.message || '').trim()}).`);
      }
    },
    async createMasterKey(keyBuf) {
      try {
        await execStdin(
          'secret-tool',
          ['store', '--label=Plenum Lane Secrets', 'service', KEYCHAIN_SERVICE, 'account', KEYCHAIN_ACCOUNT],
          keyBuf.toString('base64'),
        );
        return { created: true };
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw new Error('Secret storage unavailable: install libsecret-tools (`secret-tool`) to store secrets.');
        }
        throw new Error(`Unable to store master key in keyring (${(err?.stderr || err?.message || '').trim()}).`);
      }
    },
  };
}

function win32KeyProvider(home) {
  const keyFile = path.join(secretsDir(home), 'master.dpapi');
  const psScript = (action) => [
    'Add-Type -AssemblyName System.Security;',
    action === 'protect'
      ? '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Convert]::ToBase64String($p)'
      : '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());$u=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Convert]::ToBase64String($u)',
  ].join(' ');
  return {
    async readMasterKey() {
      let protectedB64;
      try {
        protectedB64 = await fsp.readFile(keyFile, 'utf8');
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
      try {
        const { stdout } = await execStdin('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript('unprotect')], protectedB64);
        return parseMasterKeyText(stdout);
      } catch (err) {
        throw new Error(`Windows DPAPI unavailable (${(err?.stderr || err?.message || '').trim()}).`);
      }
    },
    async createMasterKey(keyBuf) {
      await ensureSecretsDir(path.dirname(keyFile));
      let protectedB64;
      try {
        const { stdout } = await execStdin('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript('protect')], keyBuf.toString('base64'));
        protectedB64 = stdout.trim();
      } catch (err) {
        throw new Error(`Windows DPAPI unavailable (${(err?.stderr || err?.message || '').trim()}).`);
      }
      try {
        const fd = fs.openSync(keyFile, 'wx', 0o600);
        try { fs.writeSync(fd, protectedB64, 0, 'utf8'); } finally { fs.closeSync(fd); }
        return { created: true };
      } catch (err) {
        if (err?.code === 'EEXIST') return { duplicate: true };
        throw err;
      }
    },
  };
}

export function defaultKeyProvider({ platform = process.platform, home = runHome() } = {}) {
  if (platform === 'darwin') return darwinKeyProvider();
  if (platform === 'linux') return linuxKeyProvider();
  if (platform === 'win32') return win32KeyProvider(home);
  return {
    async readMasterKey() {
      throw new Error(`Secret storage is unavailable on platform "${platform}".`);
    },
    async createMasterKey() {
      throw new Error(`Secret storage is unavailable on platform "${platform}".`);
    },
  };
}

async function getOrCreateMasterKey(home, keyProvider) {
  const existing = await keyProvider.readMasterKey();
  if (existing) return existing;
  const lockFile = path.join(secretsDir(home), 'master.lock');
  return withFileLock(lockFile, async () => {
    const again = await keyProvider.readMasterKey();
    if (again) return again;
    const candidate = crypto.randomBytes(32);
    const res = await keyProvider.createMasterKey(candidate);
    if (res?.duplicate) {
      const reread = await keyProvider.readMasterKey();
      if (reread) return reread;
      throw new Error('Master key exists in OS secret store but could not be read back.');
    }
    return candidate;
  });
}

// ponytail: agentKeys is plaintext metadata like agents.json; anyone who can edit ~/.plenum can flip either.
function sealMap(map, keyBuf, aad, agentKeys = []) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const plaintext = Buffer.from(JSON.stringify(map), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: 1,
    keys: Object.keys(map).sort(),
    agentKeys: [...new Set(agentKeys)].filter((k) => Object.hasOwn(map, k)).sort(),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function unsealMap(record, keyBuf, aad) {
  try {
    const iv = Buffer.from(String(record.iv || ''), 'base64');
    const tag = Buffer.from(String(record.tag || ''), 'base64');
    const ciphertext = Buffer.from(String(record.ciphertext || ''), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid payload');
    }
    return parsed;
  } catch {
    throw new Error('Could not decrypt stored secrets for this repository (wrong key or corrupt secrets file).');
  }
}

async function readStoreRecord(filePath) {
  let raw;
  try {
    raw = await fsp.readFile(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Error(`Could not read secrets store: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Secrets store file is corrupted (invalid JSON).');
  }
  if (
    !parsed
    || typeof parsed !== 'object'
    || parsed.version !== 1
    || !Array.isArray(parsed.keys)
    || typeof parsed.iv !== 'string'
    || typeof parsed.tag !== 'string'
    || typeof parsed.ciphertext !== 'string'
    || (parsed.agentKeys !== undefined && !Array.isArray(parsed.agentKeys))
  ) {
    throw new Error('Secrets store file is corrupted (unexpected format).');
  }
  return parsed;
}

async function writeStoreRecordAtomic(filePath, record) {
  const dir = path.dirname(filePath);
  await ensureSecretsDir(dir);
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try { await fsp.chmod(tmp, 0o600); } catch { /* ignore on non-POSIX */ }
  await fsp.rename(tmp, filePath);
}

let _testKeyProvider = null;

/** Test-only hook to avoid touching the real OS Keychain in supervisor/integration tests. */
export function setDefaultKeyProviderForTests(provider) {
  _testKeyProvider = provider || null;
}

function resolveOpts(opts = {}) {
  const home = opts.home || runHome();
  const keyProvider = opts.keyProvider || _testKeyProvider || defaultKeyProvider({ home });
  return { home, keyProvider };
}

/** List stored secret key names (sorted, never values) for `root`. */
export async function listKeys(root, opts = {}) {
  const { home } = resolveOpts(opts);
  const record = await readStoreRecord(secretsFilePath(root, home));
  if (!record) return [];
  return [...new Set(record.keys.map((k) => String(k || '').trim()).filter(Boolean))].sort();
}

/** Stored keys an agent may read through MCP `secrets.get` (names only). */
export async function listAgentKeys(root, opts = {}) {
  const { home } = resolveOpts(opts);
  const record = await readStoreRecord(secretsFilePath(root, home));
  if (!record) return [];
  const stored = new Set(record.keys);
  return (record.agentKeys || []).filter((k) => stored.has(k)).sort();
}

/** Let (or stop) agents read one stored key. Rewrites metadata only; values stay sealed as-is. */
export async function setAgentAccess(root, key, allow, opts = {}) {
  const cleanKey = validateSecretKey(key);
  const { home } = resolveOpts(opts);
  const filePath = secretsFilePath(root, home);
  return withFileLock(`${filePath}.lock`, async () => {
    const existing = await readStoreRecord(filePath);
    if (!existing?.keys.includes(cleanKey)) throw new Error(`No stored secret named ${cleanKey}.`);
    const next = new Set(existing.agentKeys || []);
    if (allow) next.add(cleanKey); else next.delete(cleanKey);
    const agentKeys = [...next].filter((k) => existing.keys.includes(k)).sort();
    await writeStoreRecordAtomic(filePath, { ...existing, agentKeys });
    return { agentKeys };
  });
}

/** True when `key` is stored for `root`. */
export async function has(root, key, opts = {}) {
  const cleanKey = validateSecretKey(key);
  const keys = await listKeys(root, opts);
  return keys.includes(cleanKey);
}

/**
 * Decrypt and return `{ KEY: value }` for ONLY the requested `keys`.
 * Throws `SECRETS_MISSING` (`err.missingKeys`) if any requested key is unset.
 */
export async function getMap(root, keys, opts = {}) {
  const req = [...new Set((keys || []).map((k) => String(k || '').trim()).filter(Boolean))];
  if (!req.length) return {};

  const { home, keyProvider } = resolveOpts(opts);
  const filePath = secretsFilePath(root, home);
  const record = await readStoreRecord(filePath);
  if (!record) throw makeMissingSecretsError(req);

  const available = new Set(record.keys);
  const missingMeta = req.filter((k) => !available.has(k));
  if (missingMeta.length) throw makeMissingSecretsError(missingMeta);

  const masterKey = await keyProvider.readMasterKey();
  if (!masterKey) {
    throw new Error('Secrets master key not found in OS secret store. Re-save your secrets in Settings → Secrets.');
  }
  const map = unsealMap(record, masterKey, repoSecretHash(root));
  const out = {};
  const missingPayload = [];
  for (const k of req) {
    if (Object.hasOwn(map, k) && typeof map[k] === 'string' && map[k].length > 0) {
      out[k] = map[k];
    } else {
      missingPayload.push(k);
    }
  }
  if (missingPayload.length) throw makeMissingSecretsError(missingPayload);
  return out;
}

/** Store/overwrite one secret key for `root`. Never returns the value. */
export async function set(root, key, value, opts = {}) {
  const cleanKey = validateSecretKey(key);
  validateSecretValue(value);
  const { home, keyProvider } = resolveOpts(opts);
  const filePath = secretsFilePath(root, home);
  const aad = repoSecretHash(root);

  return withFileLock(`${filePath}.lock`, async () => {
    const masterKey = await getOrCreateMasterKey(home, keyProvider);
    const existing = await readStoreRecord(filePath);
    const map = existing ? unsealMap(existing, masterKey, aad) : {};
    map[cleanKey] = value;
    const nextRecord = sealMap(map, masterKey, aad, existing?.agentKeys);
    await writeStoreRecordAtomic(filePath, nextRecord);
    return { keys: nextRecord.keys };
  });
}

/** Remove one stored secret key for `root`. */
export async function remove(root, key, opts = {}) {
  const cleanKey = validateSecretKey(key);
  const { home, keyProvider } = resolveOpts(opts);
  const filePath = secretsFilePath(root, home);
  const aad = repoSecretHash(root);

  return withFileLock(`${filePath}.lock`, async () => {
    const existing = await readStoreRecord(filePath);
    if (!existing) return { keys: [] };
    if (!existing.keys.includes(cleanKey)) return { keys: [...existing.keys].sort() };
    const masterKey = await keyProvider.readMasterKey();
    if (!masterKey) {
      throw new Error('Secrets master key not found in OS secret store.');
    }
    const map = unsealMap(existing, masterKey, aad);
    delete map[cleanKey];
    const remaining = Object.keys(map).sort();
    if (!remaining.length) {
      await fsp.rm(filePath, { force: true });
      return { keys: [] };
    }
    const nextRecord = sealMap(map, masterKey, aad, existing.agentKeys);
    await writeStoreRecordAtomic(filePath, nextRecord);
    return { keys: nextRecord.keys };
  });
}

/** Rename stored key `from` → `to` for `root`, keeping its value. Refuses if `to` already exists. */
export async function rename(root, from, to, opts = {}) {
  const fromKey = validateSecretKey(from);
  const toKey = validateSecretKey(to);
  const { home, keyProvider } = resolveOpts(opts);
  const filePath = secretsFilePath(root, home);
  const aad = repoSecretHash(root);

  return withFileLock(`${filePath}.lock`, async () => {
    const existing = await readStoreRecord(filePath);
    if (!existing?.keys.includes(fromKey)) throw new Error(`No stored secret named ${fromKey}.`);
    if (fromKey === toKey) return { keys: [...existing.keys].sort() };
    if (existing.keys.includes(toKey)) throw new Error(`A secret named ${toKey} already exists.`);
    const masterKey = await keyProvider.readMasterKey();
    if (!masterKey) throw new Error('Secrets master key not found in OS secret store.');
    const map = unsealMap(existing, masterKey, aad);
    map[toKey] = map[fromKey];
    delete map[fromKey];
    const agentKeys = (existing.agentKeys || []).map((k) => (k === fromKey ? toKey : k));
    const nextRecord = sealMap(map, masterKey, aad, agentKeys);
    await writeStoreRecordAtomic(filePath, nextRecord);
    return { keys: nextRecord.keys };
  });
}

/** Resolve all `manifest.env.from` secrets for `root`, throwing `SECRETS_MISSING` if any are unset. */
export async function resolveManifestSecrets(root, manifest, opts = {}) {
  refuseInternalRoot(root, opts);
  const req = manifest?.env?.from || [];
  if (!req.length) return {};
  return getMap(root, req, opts);
}

/** Best-effort secret lookup for stop/setup/readiness paths; never throws on missing or locked keychain. */
export async function readAvailableSecrets(root, manifest, opts = {}) {
  const req = manifest?.env?.from || [];
  if (!req.length || isInternalRoot(root, opts.home)) return {};
  try {
    const stored = new Set(await listKeys(root, opts));
    const present = req.filter((k) => stored.has(k));
    if (!present.length) return {};
    return await getMap(root, present, opts);
  } catch {
    return {};
  }
}
