import fs from 'node:fs/promises';
import path from 'node:path';
import { manifestDir } from '../paths.mjs';
import { renderTemplate } from './manifest.mjs';
import { spawnShellAsync } from './shell.mjs';

/**
 * Shared-data drift:
 * - Command hook (`data.pending`): exit 0 stdout lines = pending migrations; non-zero throws `DRIFT_ERROR`.
 * - Folder fallback (`data.migrations` + `.plenum/applied-migrations`).
 */

/** Resolve `rel` under `base`; reject absolute paths and `..` escapes. */
function resolveContained(base, rel, label) {
  if (path.isAbsolute(rel)) throw new Error(`${label} path escapes lane: ${rel}`);
  const root = path.resolve(base);
  const resolved = path.resolve(base, rel);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`${label} path escapes lane: ${rel}`);
  }
  return resolved;
}

/** True when any service is shared (or services omitted → default shared). */
export function usesSharedData(manifest) {
  const modes = Object.values(manifest?.services ?? {}).map((s) => s?.mode);
  return modes.length === 0 || modes.some((m) => m === 'shared' || m == null);
}

/** Stub adapter: newline filenames in `.plenum/applied-migrations` under markerRoot (legacy `.overlook` ok). */
export async function fileAdapter(markerRoot) {
  try {
    const text = await fs.readFile(path.join(manifestDir(markerRoot), 'applied-migrations'), 'utf8');
    return new Set(
      text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    );
  } catch (err) {
    if (err && err.code === 'ENOENT') return new Set();
    throw err;
  }
}

/** `dotnet ef` builds the project first, so allow minutes, but never hang a lane start forever. */
const HOOK_TIMEOUT_MS = 10 * 60 * 1000;

function runShellCapture(command, cwd, env, timeoutMs = HOOK_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnShellAsync(command, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      const err = new Error(`Migration command timed out after ${Math.round(timeoutMs / 1000)}s: ${command}`);
      err.code = 'DRIFT_ERROR';
      reject(err);
    }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Pending migration names:
 * - When `manifest.data.pending` is set, runs that command in `laneRoot` (stdout lines = pending).
 * - Otherwise scans `laneRoot/data.migrations` against `.plenum/applied-migrations` under `markerRoot`.
 * @param {{
 *   laneRoot: string,
 *   markerRoot?: string,
 *   manifest: object|null|undefined,
 *   adapter?: (markerRoot: string, manifest: object) => Promise<Set<string>>,
 *   env?: NodeJS.ProcessEnv,
 *   ctx?: object,
 * }} opts
 * @returns {Promise<string[]>}
 */
export async function listPendingMigrations({
  laneRoot,
  markerRoot = laneRoot,
  manifest,
  adapter = fileAdapter,
  env = process.env,
  ctx = {},
}) {
  const pendingCmd = manifest?.data?.pending;
  if (typeof pendingCmd === 'string' && pendingCmd.trim()) {
    const cmd = renderTemplate(pendingCmd.trim(), ctx);
    const { code, stdout, stderr } = await runShellCapture(cmd, laneRoot, env);
    if (code !== 0) {
      const detail = stderr.trim() || stdout.trim() || '(no output)';
      const err = new Error(`Migration check failed (exit ${code}):\n${detail}`);
      err.code = 'DRIFT_ERROR';
      throw err;
    }
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }

  const rel = manifest?.data?.migrations;
  if (!rel) return [];

  const dir = resolveContained(laneRoot, String(rel), 'data.migrations');
  let names;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    names = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }

  const applied = await adapter(markerRoot, manifest);
  return names.filter((n) => !applied.has(n));
}

/** Run `manifest.data.apply` in `laneRoot` to apply pending shared migrations. */
export async function applyMigrations({
  laneRoot,
  manifest,
  env = process.env,
  ctx = {},
}) {
  const applyCmd = manifest?.data?.apply;
  if (typeof applyCmd !== 'string' || !applyCmd.trim()) {
    throw new Error('lane.yaml has no data.apply command');
  }
  const cmd = renderTemplate(applyCmd.trim(), ctx);
  const { code, stdout, stderr } = await runShellCapture(cmd, laneRoot, env);
  if (code !== 0) {
    const detail = stderr.trim() || stdout.trim() || '(no output)';
    throw new Error(`Migration apply failed (exit ${code}):\n${detail}`);
  }
  return { ok: true, output: stdout.trim() };
}

/** @param {string[]} pending @param {{ canApply?: boolean }} [opts] */
export function driftError(pending, { canApply = false } = {}) {
  const err = new Error(`${pending.length} pending migration(s)`);
  err.code = 'DRIFT';
  err.pending = pending;
  err.canApply = Boolean(canApply);
  return err;
}
