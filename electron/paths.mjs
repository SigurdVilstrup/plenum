import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** On-disk + config names. Legacy `overlook` kept for dual-read only. */
export const MANIFEST_DIR = '.plenum';
export const LEGACY_MANIFEST_DIR = '.overlook';
export const TEAM_BRANCH_KEY = 'plenum.teamBranch';
export const LEGACY_TEAM_BRANCH_KEY = 'overlook.teamBranch';
/** Multi-valued: extra comparison tips for branch ahead/behind (#46). */
export const BASELINE_KEY = 'plenum.baseline';
/** Live homedir (respects process.env.HOME) — do not cache at import time for tests. */
export function runHome() {
  return path.join(os.homedir(), '.plenum');
}
export function legacyRunHome() {
  return path.join(os.homedir(), '.overlook');
}
/** @deprecated Prefer runHome(); kept for callers that imported the constant. */
export const RUN_HOME = runHome();
export const LEGACY_RUN_HOME = legacyRunHome();

/** Dir that holds lane.yaml - prefer `.plenum`, fall back to `.overlook`. */
export function manifestDir(repoRoot) {
  const root = path.resolve(repoRoot);
  const neu = path.join(root, MANIFEST_DIR);
  const old = path.join(root, LEGACY_MANIFEST_DIR);
  if (fs.existsSync(path.join(neu, 'lane.yaml'))) return neu;
  if (fs.existsSync(path.join(old, 'lane.yaml'))) return old;
  return neu;
}

export function manifestPath(repoRoot) {
  return path.join(manifestDir(repoRoot), 'lane.yaml');
}

/** Always write new manifests under `.plenum`. */
export function writeManifestDir(repoRoot) {
  return path.join(path.resolve(repoRoot), MANIFEST_DIR);
}

/** `~/.plenum/run`, migrating from `~/.overlook/run` once if needed. Uses live HOME. */
export function runDir() {
  const home = runHome();
  const legacy = legacyRunHome();
  const neu = path.join(home, 'run');
  const old = path.join(legacy, 'run');
  if (!fs.existsSync(neu) && fs.existsSync(old)) {
    try {
      fs.mkdirSync(home, { recursive: true });
      fs.renameSync(old, neu);
    } catch {
      return old;
    }
  }
  return neu;
}

/** Prefer PLENUM_*; accept OVERLOOK_* for one release. */
export function env(name, fallback) {
  const neu = process.env[`PLENUM_${name}`];
  if (neu != null && neu !== '') return neu;
  const old = process.env[`OVERLOOK_${name}`];
  if (old != null && old !== '') return old;
  return fallback;
}
