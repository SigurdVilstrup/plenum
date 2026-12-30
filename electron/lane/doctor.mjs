import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from '../git/run.mjs';
import { parseDirty } from '../git/board.mjs';
import { writeManifestDir, manifestPath } from '../paths.mjs';
import { loadManifest, dumpManifest, normalizeManifestInput, validateResources, readyProbeWarnings, sharedConfig } from './manifest.mjs';
import { resourcePathProblems } from './suggest-resources.mjs';
import { patchManifestYaml } from './manifest-patch.mjs';
import {
  scourPortScan,
  scourOrigins,
  loadAllowlist,
  filterHits,
  wiringChecks,
} from './port-scour.mjs';
import { buildAgentPrompt, normalizeFeatures } from './agent-prompt.mjs';
import { listKeys as listSecretKeys, validateSecretKey } from './secrets.mjs';

/** Per-worktree / local marker files under `.plenum/` that belong in `.gitignore` (never ignore all of `.plenum/`). */
export const LOCAL_GITIGNORE_ENTRIES = [
  '.plenum/prepared',
  '.plenum/applied-migrations',
];

/** Common migration folders; any of them turns on the `data` setup feature. */
const MIGRATION_DIRS = ['migrations', 'prisma/migrations', 'db/migrate', 'alembic', 'Migrations', 'supabase/migrations'];

/**
 * Read-only lane doctor. Proposes a v1 manifest; writes nothing.
 * `features` limits `agentPrompt` to those setup features; omitted, it uses `detectedFeatures`.
 * @param {string} repoPath
 * @param {{ features?: string[]|string }} [opts]
 */
export async function doctor(repoPath, opts = {}) {
  const root = path.resolve(repoPath);
  // Validate before the scan so a typo fails fast.
  const empty = opts.features == null || (typeof opts.features === 'string' && !opts.features.trim());
  const asked = empty ? null : normalizeFeatures(opts.features);
  const findings = [];
  const proposed = {
    version: 1,
    ports: { offset: 100, expose: {} },
    env: { from: [], copy: [], set: {} },
  };

  const pkg = await readJson(path.join(root, 'package.json'));
  const pm = await detectPm(root);
  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    const runKey = scripts.dev ? 'dev' : scripts.start ? 'start' : null;
    if (runKey) {
      proposed.run = pmCmd(pm, runKey);
      findings.push(`package.json scripts.${runKey} → run: ${proposed.run}`);
    } else {
      findings.push('package.json has no scripts.dev or scripts.start');
    }
    if (scripts.test) {
      proposed.test = pmCmd(pm, 'test');
      findings.push(`package.json scripts.test → test: ${proposed.test}`);
    }
    proposed.setup = `${pm} install`;
    findings.push(`package manager ${pm} → setup: ${proposed.setup}`);

    // Prefer ports in the chosen run (+ test) bodies; if empty, fall back to other scripts.*
    let ports = obviousPortsFromBodies(
      runKey ? scripts[runKey] : null,
      scripts.test || null,
    );
    let portSource = 'run/test';
    if (!Object.keys(ports).length) {
      const otherBodies = Object.entries(scripts)
        .filter(([k]) => k !== runKey && k !== 'test')
        .map(([, body]) => body);
      ports = obviousPortsFromBodies(...otherBodies);
      if (Object.keys(ports).length) portSource = 'other scripts.*';
    }
    if (Object.keys(ports).length) {
      proposed.ports.expose = ports;
      findings.push(
        `obvious ports in ${portSource} → expose: ${Object.entries(ports).map(([k, v]) => `${k}: ${exposePortNum(v)}`).join(', ')}`,
      );
    }
  } else {
    findings.push('no package.json at repo root');
  }

  // Nx workspace & project.json target detection when run or test is still missing.
  const hasNx = await exists(path.join(root, 'nx.json'));
  if (hasNx) {
    const nxHit = await detectNxRun(root, pm);
    if (nxHit) {
      if (!proposed.run && nxHit.run) {
        proposed.run = nxHit.run;
        findings.push(`Nx ${nxHit.project}:${nxHit.target} → run: ${proposed.run}`);
      }
      if (!proposed.test && nxHit.hasTest) {
        proposed.test = `${pm === 'npm' ? 'npx' : `${pm} exec`} nx affected -t test`.replace(/^pnpm exec/, 'pnpm');
        findings.push(`Nx workspace → test: ${proposed.test}`);
      }
    } else {
      findings.push('found nx.json');
    }
  }

  let hasCompose = false;
  for (const name of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
    const full = path.join(root, name);
    if (await exists(full)) {
      hasCompose = true;
      findings.push(`found ${name}`);
      const dbHint = await detectComposeDbHint(full);
      if (dbHint) findings.push(`compose defines shared-style services (${dbHint}) — consider shared: { run, ready }`);
      break;
    }
  }

  const hasMakefile = await exists(path.join(root, 'Makefile'));
  if (hasMakefile) {
    findings.push('found Makefile');
    if (!proposed.run) {
      const makeRun = await makefileRunTarget(root);
      if (makeRun) {
        proposed.run = `make ${makeRun}`;
        findings.push(`Makefile ${makeRun}: → run: ${proposed.run}`);
      }
    }
  }

  const apphosts = await findNamed(root, 'apphost.mts', 4);
  const aspireConfigs = await findNamed(root, 'aspire.config.json', 3);
  const appHostCsprojs = await findMatching(root, /\.AppHost\.csproj$/i, 3);
  if (aspireConfigs.length || appHostCsprojs.length) {
    if (!proposed.run) {
      if (aspireConfigs.length) {
        proposed.run = 'aspire run';
        findings.push(`found ${aspireConfigs[0]} → run: ${proposed.run}`);
      } else {
        proposed.run = `dotnet run --project ${appHostCsprojs[0]}`;
        findings.push(`found ${appHostCsprojs[0]} → run: ${proposed.run}`);
      }
    } else {
      findings.push(`found ${aspireConfigs[0] || appHostCsprojs[0]}`);
    }
  }
  for (const rel of apphosts) {
    findings.push(
      proposed.run
        ? `found ${rel}`
        : `found ${rel} — no auto start command; add a run: line in the proposal (or a package.json scripts.dev/start)`,
    );
  }

  const hasAspire = Boolean(apphosts.length || aspireConfigs.length || appHostCsprojs.length);
  if (hasNx || hasAspire) {
    findings.push(
      'multi-app stack? describe the slices as `resources:` with `needs:` (see manifest.reference) so lanes can run only what they change',
    );
  }

  const envFiles = await untrackedEnvFiles(root);
  if (envFiles.length) {
    proposed.env.copy = envFiles;
    findings.push(`untracked .env file(s): ${envFiles.join(', ')}`);
  }

  const gitignore = await inspectGitignore(root);
  if (gitignore.ignoresManifest) {
    findings.push(
      '.gitignore ignores .plenum/lane.yaml — unignore it and ignore only .plenum/prepared and .plenum/applied-migrations',
    );
  }
  if (gitignore.missing.length) {
    findings.push(`missing from .gitignore: ${gitignore.missing.join(', ')}`);
  }

  const scan = await scourPortScan(root);
  const allowlist = await loadAllowlist(root);
  const hits = filterHits(scan.hits, allowlist);
  if (scan.truncated) {
    findings.push(
      `port scan truncated (${scan.scannedFiles}/${scan.totalFiles} files, ${scan.hits.length} raw hits via ${scan.method}) — allowlist intentional hits or scan in chunks`,
    );
  }
  if (hits.length) {
    findings.push(
      `${hits.length} port hit${hits.length === 1 ? '' : 's'} (localhost/LAN + port) — wire via env.set {port.*} or allowlist`,
    );
    for (const h of hits.slice(0, 8)) {
      findings.push(`  ${h.path}:${h.line}  ${h.snippet}`);
    }
    if (hits.length > 8) findings.push(`  …and ${hits.length - 8} more`);
  } else if (scan.hits.length) {
    findings.push(`all ${scan.hits.length} port hit${scan.hits.length === 1 ? '' : 's'} allowlisted`);
  }

  const origins = await scourOrigins(root);
  if (origins.length) {
    findings.push(
      `${origins.length} origin/OAuth allowlist hit${origins.length === 1 ? '' : 's'} — bound ports.slots and export slot URLs via plenum origins`,
    );
  }

  if (!Object.keys(proposed.ports.expose).length) {
    const fromHits = obviousPortsFromHitSnippets(hits);
    if (Object.keys(fromHits).length) {
      proposed.ports.expose = fromHits;
      findings.push(
        `ports from open hits → expose: ${Object.entries(fromHits).map(([k, v]) => `${k}: ${exposePortNum(v)}`).join(', ')}`,
      );
    } else {
      findings.push('wire ports manually');
    }
  }

  let existing = null;
  try {
    existing = await loadManifest(manifestPath(root));
  } catch { /* ignore */ }
  for (const w of readyProbeWarnings(existing)) findings.push(`warning: ${w}`);
  const migration = legacyResourcesMigration(existing);
  if (migration) {
    findings.push(
      'legacy shared + run recipe → can become resources infra → apps (Settings → Lane → Split into resources, or plenum doctor --migrate)',
    );
  }
  let missingSecrets = [];
  const declaredSecrets = existing?.env?.from || [];
  if (declaredSecrets.length) {
    const secretsRoot = await resolvePrimaryRoot(root);
    try {
      const stored = new Set(await listSecretKeys(secretsRoot));
      missingSecrets = declaredSecrets.filter((k) => !stored.has(k));
      if (missingSecrets.length) {
        findings.push(`missing secrets for env.from on this machine: ${missingSecrets.join(', ')} (set in Settings → Secrets)`);
      }
    } catch {
      findings.push('secrets store is unreadable — check Settings → Secrets');
    }
  }
  const forWiring = existing || proposed;
  const frontends = await detectFrontends(root, pkg, hits);
  const isVite = frontends.includes('vite');
  if (frontends.length) {
    findings.push(`detected frontend build kind(s): ${frontends.join(', ')}`);
  }
  const proposeExpose = proposed.ports?.expose || {};
  if (isVite && Object.keys(proposeExpose).includes('api') && !proposed.env?.set?.VITE_API_URL) {
    proposed.env = proposed.env || { copy: [], set: {} };
    proposed.env.set = { ...(proposed.env.set || {}), VITE_API_URL: 'http://localhost:{port.api}' };
    findings.push('proposed wire: VITE_API_URL → http://localhost:{port.api}');
  }
  const wiring = wiringChecks(forWiring, hits, { isVite, frontends });
  if (wiring.unused.length) {
    findings.push(`exposed ports unused in run/env.set: ${wiring.unused.join(', ')}`);
  }

  const diff = existing ? diffManifests(existing, proposed, wiring) : null;

  const canAccept = typeof proposed.run === 'string' && !!proposed.run.trim();
  if (!canAccept) {
    findings.push(
      'no run command yet — add a run: command before writing .plenum/lane.yaml',
    );
  }

  const migrationDirs = [];
  for (const rel of MIGRATION_DIRS) {
    if (await exists(path.join(root, rel))) migrationDirs.push(rel);
  }
  const resourceDefs = Object.values(existing?.resources || {});
  const detectedFeatures = normalizeFeatures([
    (hasCompose || hasAspire || existing?.shared || resourceDefs.some((r) => r?.shared)) && 'shared',
    (hasNx || hasAspire || resourceDefs.length) && 'resources',
    (envFiles.length || existing?.env?.from?.length || existing?.env?.copy?.length) && 'secrets',
    (migrationDirs.length || Object.values(existing?.data || {}).some((v) => v != null)) && 'data',
    origins.length && 'origins',
  ].filter(Boolean));
  const features = asked || detectedFeatures;

  const proposedYaml = dumpManifest(proposed);
  const hitsWithLines = await attachHitLines(root, hits);
  const agentPrompt = buildAgentPrompt({
    features,
    proposed,
    existing,
    diff,
    findings,
    hits: hitsWithLines,
    origins,
    frontends,
    wiring,
    canAccept,
    hasManifest: !!existing,
    isVite,
    missingSecrets,
    missingIgnores: gitignore.missing,
    ignoresManifest: gitignore.ignoresManifest,
    scanStats: {
      scannedFiles: scan.scannedFiles,
      totalFiles: scan.totalFiles,
      truncated: scan.truncated,
      method: scan.method,
    },
  });

  return {
    findings,
    proposed,
    proposedYaml,
    canAccept,
    hits: hitsWithLines,
    allowlist,
    origins,
    frontends,
    wiring,
    diff,
    missingSecrets,
    migration,
    scanStats: {
      scannedFiles: scan.scannedFiles,
      totalFiles: scan.totalFiles,
      truncated: scan.truncated,
      method: scan.method,
    },
    agentPrompt,
    features,
    detectedFeatures,
  };
}

async function resolvePrimaryRoot(root) {
  try {
    const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], root)).trim();
    if (common && path.basename(common) === '.git') return path.dirname(common);
  } catch { /* non-git fixture */ }
  return root;
}

async function attachHitLines(root, hits) {
  const cache = new Map();
  const out = [];
  for (const hit of hits || []) {
    let lines = cache.get(hit.path);
    if (!lines) {
      try {
        lines = (await fs.readFile(path.join(root, hit.path), 'utf8')).split(/\r?\n/);
      } catch {
        lines = [];
      }
      cache.set(hit.path, lines);
    }
    out.push({
      ...hit,
      lineText: String(lines[hit.line - 1] || hit.snippet || '').trim().slice(0, 240),
    });
  }
  return out;
}

function exposePortNum(entry) {
  return entry != null && typeof entry === 'object' ? Number(entry.port) : Number(entry);
}

function diffManifests(existing, proposed, wiring) {
  const existingPorts = new Set(Object.values(existing.ports?.expose || {}).map(exposePortNum));
  const missingExpose = {};
  for (const [k, v] of Object.entries(proposed.ports?.expose || {})) {
    const p = exposePortNum(v);
    if (!existingPorts.has(p) && !(k in (existing.ports?.expose || {}))) {
      missingExpose[k] = v;
    }
  }
  const missingEnv = {};
  for (const [k, v] of Object.entries(proposed.env?.set || {})) {
    if (!(k in (existing.env?.set || {}))) missingEnv[k] = v;
  }
  const legacyLoopback = Object.entries(existing.env?.set || {})
    .filter(([, v]) => /127\.0\.0\.1/.test(String(v)))
    .map(([k]) => k);
  const summary = [];
  if (Object.keys(missingExpose).length) {
    summary.push(`ports detected by scan not in lane.yaml: ${Object.entries(missingExpose).map(([k, v]) => `${k}:${exposePortNum(v)}`).join(', ')}`);
  }
  if (wiring?.unused?.length) {
    summary.push(`exposed ports unreferenced in run/ready/env.set (auto-exported as PLENUM_PORT_*): ${wiring.unused.join(', ')}`);
  }
  if (Object.keys(missingEnv).length) {
    summary.push(`suggested env.set keys missing: ${Object.keys(missingEnv).join(', ')}`);
  }
  if (legacyLoopback.length) {
    summary.push(`env.set keys still using 127.0.0.1 instead of localhost: ${legacyLoopback.join(', ')}`);
  }
  return {
    missingExpose,
    unusedExpose: wiring?.unused || [],
    missingEnv,
    legacyLoopback,
    summary,
  };
}

/**
 * Legacy `shared:` + `run` recipe → `resources: { infra (shared), apps needs infra }`, or null when
 * the recipe already has resources or lacks either command. `shared:` is dropped (keeping it next to
 * a shared resource would start infra twice); top-level `run` / `ready` stay as the fallback.
 * Ports referenced by the shared commands go to infra's `expose`, the rest to apps'.
 * @param {object|null} m loaded manifest
 */
export function legacyResourcesMigration(m) {
  if (!m || (m.resources && Object.keys(m.resources).length)) return null;
  const sh = sharedConfig(m);
  const run = typeof m.run === 'string' ? m.run.trim() : '';
  if (!sh?.run || !run) return null;
  const portRefs = (...xs) => new Set(xs.flat().flatMap((x) => [...String(x ?? '').matchAll(/\{(?:port|url)\.([A-Za-z0-9_-]+)\}/g)].map((r) => r[1])));
  const infraPorts = portRefs(sh.run, sh.ready, sh.stop, Object.values(sh.env));
  const names = Object.keys(m.ports?.expose || {});
  const infraExpose = names.filter((n) => infraPorts.has(n));
  const appsExpose = names.filter((n) => !infraPorts.has(n));
  const set = { ...(m.env?.set || {}) };
  for (const [k, v] of Object.entries(sh.env)) if (!(k in set)) set[k] = v;
  const { shared: _drop, ...rest } = m;
  return {
    ...rest,
    env: { from: m.env?.from || [], copy: m.env?.copy || [], set },
    resources: {
      infra: {
        run: sh.run,
        ...(sh.ready.length ? { ready: sh.ready } : {}),
        ...(sh.stop ? { stop: sh.stop } : {}),
        ...(infraExpose.length ? { expose: infraExpose } : {}),
        shared: true,
        icon: 'plugs-connected',
      },
      apps: {
        run,
        ...(m.ready?.length ? { ready: m.ready } : {}),
        needs: ['infra'],
        ...(appsExpose.length ? { expose: appsExpose } : {}),
        icon: 'browser',
      },
    },
  };
}

/**
 * Apply `legacyResourcesMigration` to `<repo>/.plenum/lane.yaml` in place (comments kept).
 * @param {string} repoPath
 */
export async function migrateResources(repoPath) {
  const root = path.resolve(repoPath);
  const next = legacyResourcesMigration(await loadManifest(manifestPath(root)));
  if (!next) throw new Error('Nothing to migrate: lane.yaml needs shared.run and run, and no resources yet.');
  return writeManifest(root, next);
}

/**
 * Write accepted doctor YAML to `<repo>/.plenum/lane.yaml` and ensure local `.plenum`
 * markers (`.plenum/prepared`, `.plenum/applied-migrations`) are listed in `<repo>/.gitignore`.
 * Validates via loadManifest before touching disk.
 * @param {string} repoPath
 * @param {string} yaml
 */
export async function acceptManifest(repoPath, yaml, opts = {}) {
  if (typeof yaml !== 'string' || !yaml.trim()) {
    throw new Error('yaml must be a non-empty string');
  }
  const root = path.resolve(repoPath);
  const dir = writeManifestDir(root);
  const dest = path.join(dir, 'lane.yaml');
  const gitignorePath = path.join(root, '.gitignore');
  if (!dest.startsWith(root + path.sep) || !dir.startsWith(root + path.sep)) {
    throw new Error('path escape rejected');
  }

  const text = yaml.endsWith('\n') || yaml.endsWith('\r\n') ? yaml : yaml + '\n';
  const tmp = path.join(os.tmpdir(), `plenum-lane-${process.pid}-${Date.now()}.yaml`);
  await fs.writeFile(tmp, text, 'utf8');
  try {
    const m = await loadManifest(tmp);
    if (!m || m.version !== 1 || typeof m.run !== 'string' || !m.run.trim()) {
      throw new Error('manifest must be version 1 with a run command');
    }
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    if (err && /manifest must be version 1/.test(err.message)) throw err;
    throw new Error(`invalid lane.yaml: ${err.message || err}`);
  }
  await fs.unlink(tmp).catch(() => {});

  const giStat = await fs.lstat(gitignorePath).catch(() => null);
  if (giStat && giStat.isSymbolicLink()) {
    throw new Error('Refused: .gitignore must not be a symlink.');
  }

  if (opts.createOnly) {
    for (const p of [dir, dest]) {
      const st = await fs.lstat(p).catch(() => null);
      if (st && st.isSymbolicLink()) throw new Error('Refused: .plenum/lane.yaml must not be a symlink.');
    }
    await fs.mkdir(dir, { recursive: true });
    if ((await fs.realpath(dir)) !== path.join(await fs.realpath(root), '.plenum')) {
      throw new Error('path escape rejected');
    }
    try {
      await fs.writeFile(dest, text, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        throw new Error('Refused: this repo already has lane setup. Agents can create it but not replace it; the user edits .plenum/lane.yaml themselves.');
      }
      throw err;
    }
    await ensureGitignoreEntries(root);
    return dest;
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(dest, text, 'utf8');
  await ensureGitignoreEntries(root);
  return dest;
}

/**
 * Write a normalized manifest object (Settings → Lane form).
 * Preserves existing `#` comments, indentation, and line endings when `.plenum/lane.yaml` already exists.
 * @param {string} repoPath
 * @param {object} obj
 */
export async function writeManifest(repoPath, obj) {
  const root = path.resolve(repoPath);
  const m = normalizeManifestInput(obj);
  if (typeof m.run !== 'string' || !m.run.trim()) {
    throw new Error('manifest must be version 1 with a run command');
  }
  for (const [name, svc] of Object.entries(m.services || {})) {
    if (svc?.mode === 'snapshot' && !(svc.snapshot || m.data?.snapshot)) {
      throw new Error(`service ${name}: mode snapshot needs a snapshot command (or data.snapshot)`);
    }
  }
  const problems = validateResources(m);
  if (problems.length) throw new Error(problems.join('\n'));
  const pathProblems = resourcePathProblems(m);
  if (pathProblems.length) throw new Error(pathProblems.join('\n'));
  let existingText = null;
  try {
    existingText = await fs.readFile(manifestPath(root), 'utf8');
  } catch { /* no existing file */ }
  const yaml = existingText ? patchManifestYaml(existingText, m) : dumpManifest(m);
  return acceptManifest(root, yaml);
}

/**
 * Append a secret key name to `env.from` in an existing `.plenum/lane.yaml`.
 * Values are never written — only the name. Idempotent when already listed.
 * @param {string} repoPath
 * @param {string} key
 * @returns {Promise<{ appended: boolean, key: string, from: string[] }>}
 */
export async function appendEnvFromKey(repoPath, key) {
  const k = validateSecretKey(key);
  const root = path.resolve(repoPath);
  const file = manifestPath(root);
  try {
    await fs.access(file);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error('No .plenum/lane.yaml — open Lane settings to create a recipe first.');
    }
    throw err;
  }
  let manifest;
  try {
    manifest = await loadManifest(file);
  } catch (err) {
    throw new Error(`Can’t parse lane.yaml: ${String(err?.message || err)}`);
  }
  const from = [...(manifest.env?.from || [])];
  if (from.includes(k)) return { appended: false, key: k, from };
  from.push(k);
  await writeManifest(root, {
    ...manifest,
    env: {
      from,
      copy: manifest.env?.copy || [],
      set: manifest.env?.set || {},
    },
  });
  return { appended: true, key: k, from };
}

/** Swap `fromKey` for `toKey` in env.from, in place. No-op when there is no recipe or the key isn't listed. */
export async function renameEnvFromKey(repoPath, fromKey, toKey) {
  const a = validateSecretKey(fromKey);
  const b = validateSecretKey(toKey);
  const root = path.resolve(repoPath);
  let manifest;
  try {
    manifest = await loadManifest(manifestPath(root));
  } catch (err) {
    throw new Error(`Can’t parse lane.yaml: ${String(err?.message || err)}`);
  }
  const old = manifest?.env?.from || [];
  if (!old.includes(a)) return { renamed: false };
  const from = [...new Set(old.map((k) => (k === a ? b : k)))];
  await writeManifest(root, { ...manifest, env: { from, copy: manifest.env?.copy || [], set: manifest.env?.set || {} } });
  return { renamed: true, from };
}

function pmCmd(pm, script) {
  if (script === 'test' && pm === 'npm') return 'npm test';
  if (pm === 'npm') return `npm run ${script}`;
  return `${pm} ${script}`;
}

async function detectPm(root) {
  if (await exists(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (await exists(path.join(root, 'yarn.lock'))) return 'yarn';
  if (await exists(path.join(root, 'bun.lockb')) || await exists(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

/** Scan script bodies for `--port N` / `PORT=N` / `-p N`. First wins as web, then api, then app. */
function obviousPortsFromBodies(...bodies) {
  const nums = [];
  const seen = new Set();
  for (const body of bodies) {
    if (typeof body !== 'string') continue;
    for (const m of body.matchAll(/(?:--port|PORT=|-p)\s*(\d{2,5})\b/gi)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 65535 && !seen.has(n)) {
        seen.add(n);
        nums.push(n);
      }
    }
  }
  return namePorts(nums);
}

/** Unique port numbers from scour hit snippets → web/api/app (then port4…). */
function obviousPortsFromHitSnippets(hits) {
  const nums = [];
  const seen = new Set();
  for (const h of hits || []) {
    const snip = String(h?.snippet || '');
    for (const m of snip.matchAll(/\b(\d{2,5})\b/g)) {
      const n = Number(m[1]);
      if (n >= 1024 && n <= 65535 && !seen.has(n)) {
        seen.add(n);
        nums.push(n);
      }
    }
  }
  return namePorts(nums);
}

function namePorts(nums) {
  const names = ['web', 'api', 'app'];
  const out = {};
  nums.slice(0, 6).forEach((n, i) => {
    const name = names[i] || `port${i + 1}`;
    const entry = { port: n, scheme: 'http', link: true };
    if (name === 'web' || name === 'app') entry.kind = 'frontend';
    else if (name === 'api') entry.kind = 'backend';
    out[name] = entry;
  });
  return out;
}

async function untrackedEnvFiles(root) {
  let text = '';
  try {
    text = await git(['status', '--porcelain', '-u'], root);
  } catch {
    return [];
  }
  return parseDirty(text)
    .filter((f) => f.code === '??' && /(^|\/)\.env(\.|$)/.test(f.path) && !/[\n\r]/.test(f.path))
    .map((f) => f.path);
}

/** First Makefile target among run / start / serve / dev (simple `name:` lines only). */
async function makefileRunTarget(root) {
  let text = '';
  try {
    text = await fs.readFile(path.join(root, 'Makefile'), 'utf8');
  } catch {
    return null;
  }
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][\w.-]*)\s*:/.exec(line);
    if (m) names.add(m[1]);
  }
  for (const want of ['run', 'start', 'serve', 'dev']) {
    if (names.has(want)) return want;
  }
  return null;
}

async function detectNxRun(root, pm) {
  const projFiles = await findNamed(root, 'project.json', 4);
  let hasTest = false;
  let candidate = null;
  // Prefer Aspire/app-host or root-named start targets first.
  const sorted = [...projFiles].sort((a, b) => {
    const score = (p) => (/apphost|aspire/i.test(p) ? 0 : 1);
    return score(a) - score(b);
  });
  for (const rel of sorted) {
    const data = await readJson(path.join(root, rel));
    if (!data || typeof data !== 'object') continue;
    const targets = data.targets && typeof data.targets === 'object' ? data.targets : {};
    if (targets.test) hasTest = true;
    const target = ['start', 'serve', 'dev'].find((t) => targets[t]);
    if (target && !candidate) {
      const project = data.name || path.basename(path.dirname(rel));
      const runner = pm === 'npm' ? 'npx nx' : `${pm} nx`;
      candidate = { project, target, run: `${runner} run ${project}:${target}`, hasTest };
    }
  }
  if (candidate) return { ...candidate, hasTest };
  if (hasTest) return { project: '', target: '', run: '', hasTest };
  return null;
}

async function detectComposeDbHint(file) {
  try {
    const text = await fs.readFile(file, 'utf8');
    const found = [];
    for (const svc of ['postgres', 'redis', 'mssql', 'sql', 'azurite', 'ravendb', 'mongo']) {
      if (new RegExp(`\\b${svc}\\b`, 'i').test(text)) found.push(svc);
    }
    return found.length ? found.join(', ') : null;
  } catch {
    return null;
  }
}

async function findNamed(root, basename, maxDepth) {
  return findMatching(root, (name) => name === basename, maxDepth);
}

async function findMatching(root, matcher, maxDepth) {
  const out = [];
  const match = typeof matcher === 'function' ? matcher : (name) => matcher.test(name);
  async function walk(dir, depth, rel) {
    if (depth > maxDepth || out.length >= 8) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.worktrees') continue;
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) await walk(path.join(dir, ent.name), depth + 1, childRel);
      else if (match(ent.name)) out.push(childRel);
    }
  }
  await walk(root, 0, '');
  return out;
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function detectVite(root, pkg, hits) {
  if (pkg?.dependencies?.vite || pkg?.devDependencies?.vite) return true;
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.values(pkg.scripts) : [];
  if (scripts.some((s) => typeof s === 'string' && /\bvite\b|VITE_/.test(s))) return true;
  const cfgs = await findMatching(root, /^vite\.config\.(js|ts|mjs|mts|cjs|cts)$/, 3);
  if (cfgs.length) return true;
  if ((hits || []).some((h) => /VITE_/.test(String(h?.snippet || '')))) return true;
  return false;
}

/** Evaluate whether `relPath` (e.g. `.plenum/prepared`) is ignored by `<repo>/.gitignore` text. */
export function isIgnoredInGitignore(text, relPath) {
  const [topDir] = relPath.split('/');
  const basename = path.posix.basename(relPath);
  let dirIgnored = false;
  let fileIgnored = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    let p = raw.replace(/(?<!\\)\s+$/, '');
    if (!p || p.startsWith('#')) continue;
    let negated = false;
    if (p.startsWith('!')) {
      negated = true;
      p = p.slice(1);
      if (!p) continue;
    }
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.replace(/\/+$/, '');
    const anchored = p.startsWith('/');
    if (anchored) p = p.replace(/^\/+/, '');
    if (!p) continue;

    const hasSlash = p.includes('/');
    if (p === topDir) {
      dirIgnored = !negated;
      fileIgnored = !negated;
      continue;
    }
    // Git cannot re-include a file inside an ignored parent directory.
    if (dirIgnored && negated) continue;

    let matched = false;
    if (!hasSlash && !anchored && !dirOnly) {
      matched = p === basename;
    } else if (!dirOnly) {
      matched = p === relPath || p === `${topDir}/*` || p === `${topDir}/**`;
    }
    if (matched) fileIgnored = !negated;
  }
  return dirIgnored || fileIgnored;
}

async function inspectGitignore(root) {
  let text = '';
  try {
    text = await fs.readFile(path.join(root, '.gitignore'), 'utf8');
  } catch { /* missing .gitignore */ }
  return {
    missing: LOCAL_GITIGNORE_ENTRIES.filter((entry) => !isIgnoredInGitignore(text, entry)),
    ignoresManifest: isIgnoredInGitignore(text, '.plenum/lane.yaml'),
  };
}

async function ensureGitignoreEntries(root) {
  const file = path.join(root, '.gitignore');
  const st = await fs.lstat(file).catch(() => null);
  if (st && st.isSymbolicLink()) {
    throw new Error('Refused: .gitignore must not be a symlink.');
  }
  let existing = '';
  if (st) {
    existing = await fs.readFile(file, 'utf8');
  }
  const missing = LOCAL_GITIGNORE_ENTRIES.filter((entry) => !isIgnoredInGitignore(existing, entry));
  if (!missing.length) return;
  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const prefix = existing && !existing.endsWith('\n') ? eol : '';
  await fs.writeFile(file, `${existing}${prefix}${missing.join(eol)}${eol}`, 'utf8');
}

async function detectFrontends(root, pkg, hits) {
  const kinds = [];
  if (await detectVite(root, pkg, hits)) kinds.push('vite');
  const angularConfigs = await findNamed(root, 'angular.json', 3);
  if (angularConfigs.length || pkg?.dependencies?.['@angular/core'] || pkg?.devDependencies?.['@angular/cli']) {
    kinds.push('angular');
  }
  const ionicConfigs = await findNamed(root, 'ionic.config.json', 3);
  const gulpfiles = await findMatching(root, /^gulpfile\.(js|mjs|ts)$/i, 3);
  if (ionicConfigs.length || gulpfiles.length || pkg?.dependencies?.['@ionic/angular'] || pkg?.dependencies?.['@ionic/core']) {
    kinds.push('ionic-gulp');
  }
  const webpackConfigs = await findMatching(root, /^webpack\.config\.(js|ts|mjs|cjs)$/i, 3);
  if (webpackConfigs.length) kinds.push('webpack');
  return kinds;
}
