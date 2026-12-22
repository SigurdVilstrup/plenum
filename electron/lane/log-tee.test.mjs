import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { teeSpawnArgs } from './supervisor.mjs';

const hasPerl = fs.existsSync('/usr/bin/perl');

const SECRETS = {
  API_TOKEN: 'tok_9f8e7d6c5b4a',
  DB_URL: 'postgres://u:p@sw0rd/db?x=ä',
  PIN: '1234', // too short: never hidden
  MULTI: 'line-one-secret\nline-two-secret',
};

// Raw, base64, URL-encoded, JSON-escaped, multi-line, auth header, partial last line, stderr.
const SCRIPT = [
  'printf "%s\\n" "plain $API_TOKEN end"',
  'printf "%s\\n" "b64 $(printf %s "$API_TOKEN" | base64)"',
  'printf "%s\\n" "url postgres%3A%2F%2Fu%3Ap%40sw0rd%2Fdb%3Fx%3D%C3%A4"',
  'printf "%s\\n" "json {\\"m\\":\\"line-one-secret\\\\nline-two-secret\\"}"',
  'printf "%s\\n" "db=$DB_URL pin=$PIN"',
  'printf "%s\\n" "$MULTI"',
  'printf "%s\\n" "Authorization: Bearer abc.def.ghi"',
  'printf "%s\\n" "to stderr $API_TOKEN" 1>&2',
  // A last line without "\n" is perl-only below: the JS tee can exit before reading it (exit vs stream end).
  'printf "%s\\n" "last $API_TOKEN"',
  'exit 3',
].join('; ');

function run(platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tee-'));
  const log = path.join(dir, 'lane.log');
  const env = { ...process.env, ...SECRETS };
  const tee = teeSpawnArgs(log, SCRIPT, env, Object.keys(SECRETS), platform);
  const res = spawnSync(tee.file, tee.args, { env: tee.env, cwd: dir, stdio: 'ignore' });
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: res.status, lines };
}

test('perl tee writes the same redacted, stamped log as the JS tee', { skip: !hasPerl }, () => {
  const perl = run('darwin');
  const js = run('linux');
  for (const l of perl.lines) assert.match(l, /^\d\d:\d\d:\d\d /);
  const body = (r) => r.lines.map((l) => l.slice(9)).sort();
  assert.deepEqual(body(perl), body(js));
  const text = perl.lines.join('\n');
  for (const v of ['tok_9f8e7d6c5b4a', 'sw0rd', 'line-one-secret', 'abc.def.ghi']) assert.ok(!text.includes(v), v);
  assert.ok(text.includes('pin=1234'));
  assert.ok(text.includes('last [secret:API_TOKEN]'));
  assert.equal(perl.code, 3);
  assert.equal(js.code, 3);
});

test('the command never sees the redaction pairs', { skip: !hasPerl }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tee-'));
  const log = path.join(dir, 'lane.log');
  const tee = teeSpawnArgs(log, 'echo "pairs=[${PLENUM_TEE_REDACT-unset}]"', { ...process.env, K: 'secret-value-1' }, ['K'], 'darwin');
  assert.ok(tee.env.PLENUM_TEE_REDACT);
  assert.ok(!tee.args.join(' ').includes('secret-value-1'), 'values stay out of argv');
  spawnSync(tee.file, tee.args, { env: tee.env, cwd: dir, stdio: 'ignore' });
  assert.match(fs.readFileSync(log, 'utf8'), /pairs=\[unset\]/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('perl tee finishes when the shell exits, even if a background child keeps the pipe open', { skip: !hasPerl }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tee-'));
  const log = path.join(dir, 'lane.log');
  const tee = teeSpawnArgs(log, 'sleep 30 & echo started; printf "partial $K"; exit 4', { ...process.env, K: 'secret-value-2' }, ['K'], 'darwin');
  const t0 = Date.now();
  const res = spawnSync(tee.file, tee.args, { env: tee.env, cwd: dir, stdio: 'ignore', timeout: 10_000 });
  assert.ok(Date.now() - t0 < 5000, 'did not wait for the background sleep');
  assert.equal(res.status, 4);
  const text = fs.readFileSync(log, 'utf8');
  assert.match(text, /^\d\d:\d\d:\d\d started$/m);
  assert.match(text, /^\d\d:\d\d:\d\d partial \[secret:K\]$/m, 'last line without a newline is kept and redacted');
  fs.rmSync(dir, { recursive: true, force: true });
});
