#!/usr/bin/env node
/*
 * macOS release gate: the secrets master key stays inside Plenum.
 * Fuses (no Node mode / NODE_OPTIONS / --inspect / asar swaps), no entitlement that lets other code
 * into the process, and the CLI still works in-app (`--plenum-cli`) with node-pty loading.
 *
 *   node secrets-lockdown-check.mjs --app <Plenum.app> [--path <repo>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { binaryForApp, die, findPackagedApp, repoRootFrom, run } from './_lib.mjs';

const FORBIDDEN_ENTITLEMENTS = [
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.get-task-allow',
];

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const repoRoot = repoRootFrom(arg('--path') || process.cwd());
const appPath = arg('--app') || findPackagedApp(repoRoot);
if (process.platform !== 'darwin') { console.log('✓ secrets-lockdown: skipped (macOS only)'); process.exit(0); }
if (!appPath || !fs.existsSync(appPath)) die('No Plenum.app (pass --app)');

const require = createRequire(path.join(repoRoot, 'package.json'));
const { getCurrentFuseWire } = require('@electron/fuses');
const ON = '1'.charCodeAt(0); // FuseState is not exported
const OFF = '0'.charCodeAt(0);
const { MAC_FUSES } = require(path.join(repoRoot, 'scripts', 'after-pack.cjs'));

const problems = [];
const wire = await getCurrentFuseWire(appPath);
for (const [opt, want] of Object.entries(MAC_FUSES)) {
  if (wire[opt] !== (want ? ON : OFF)) problems.push(`fuse ${opt} is not ${want ? 'on' : 'off'}`);
}

const plist = fs.readFileSync(path.join(repoRoot, 'build', 'entitlements.mac.plist'), 'utf8');
const signed = run('codesign', ['-d', '--entitlements', '-', '--xml', appPath]).stdout || '';
for (const key of FORBIDDEN_ENTITLEMENTS) {
  if (plist.includes(key) || signed.includes(key)) problems.push(`entitlement ${key} present`);
}

const bin = binaryForApp(appPath);
// Packaged builds migrate ~/.plenum/secrets: run against a throwaway home, never the real one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-lockdown-'));
const env = { ...process.env, HOME: home };
const help = run(bin, ['--plenum-cli', 'help'], { env });
if (help.status !== 0 || !help.stdout.includes('Usage:')) problems.push(`--plenum-cli help failed (exit ${help.status}): ${(help.stderr || '').trim().slice(-300)}`);
const self = run(bin, ['--plenum-cli', 'self-check'], { env });
fs.rmSync(home, { recursive: true, force: true });
if (self.status !== 0) problems.push(`--plenum-cli self-check failed: ${(self.stdout || self.stderr || '').trim().slice(-300)}`);

if (problems.length) {
  console.log(`✗ secrets-lockdown: ${problems.join('; ')}`);
  process.exit(2);
}
console.log('✓ secrets-lockdown: fuses set, no injection entitlements, CLI and node-pty run in-app');
