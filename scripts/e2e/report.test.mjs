import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import(process.env.REPORT_MODULE || './report.mjs');

test('the committed report has no home path, even one cut off by the evidence excerpt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-report-'));
  // A long home path that lands right on the 2500-character excerpt cut.
  const pad = 'x'.repeat(2465);
  const evidence = { pad, cwd: '/Users/someone/repositories/demo/.worktrees/alpha', owner: '/home/someone/demo' };
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ sha: 'abc', startedAt: 't0', scenarios: { S1: 'one' } }));
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify([{ id: 'S1', name: 'check', pass: false, evidence }]));
  const out = mod.writeReport(dir);
  for (const file of [out.md, out.html]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\/Users\/|\/home\/[a-z]|someone/i, file);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('redact maps the checkout to <repo>, the home dir to ~ and temp dirs to <tmp>', { skip: !mod.redact }, () => {
  const r = mod.redact('/rr/repo/x /hh/me/y /Users/a/b /private/var/folders/q/T/z /home/b/c', { root: '/rr/repo', home: '/hh/me' });
  assert.equal(r, '<repo>/x ~/y ~/b <tmp> ~/c');
});

test('assertClean refuses a report that still names the local user', { skip: !mod.assertClean }, () => {
  assert.throws(() => mod.assertClean('owner: Jane', ['jane']), /local path or name/);
  assert.throws(() => mod.assertClean('cwd: /Users/'), /local path or name/);
  assert.equal(mod.assertClean('cwd: <repo>/x', ['jane']), 'cwd: <repo>/x');
});
