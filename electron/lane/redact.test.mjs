import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRedactor, redactorFromEnv, redactDeep } from './redact.mjs';

test('hides values and their encoded forms', () => {
  const r = makeRedactor({ TEST_PASSWORD: 'hunter2!xyz', API_TOKEN: 'tok_abcdef123' });
  assert.equal(r('pw=hunter2!xyz'), 'pw=[secret:TEST_PASSWORD]');
  assert.equal(r(`b64 ${Buffer.from('hunter2!xyz').toString('base64')}`), 'b64 [secret:TEST_PASSWORD]');
  assert.equal(r('url pw=hunter2!xyz'.replace('hunter2!xyz', encodeURIComponent('hunter2!xyz'))), 'url pw=[secret:TEST_PASSWORD]');
  assert.equal(r('Authorization: Bearer whatever.jwt'), 'Authorization: Bearer [secret]');
  assert.equal(r('"Authorization": "Bearer abc.def"'), '"Authorization": "Bearer [secret]"');
  assert.equal(r('Authorization: Bearer tok_abcdef123'), 'Authorization: Bearer [secret:API_TOKEN]');
  assert.equal(r('a tok_abcdef123 b tok_abcdef123'), 'a [secret:API_TOKEN] b [secret:API_TOKEN]');
});

test('skips short and numeric values instead of mangling output', () => {
  const r = makeRedactor({ PORT_PIN: '5432', SHORT: 'abc', OK: 'longenough' });
  assert.deepEqual(r.skipped.sort(), ['PORT_PIN', 'SHORT']);
  assert.equal(r('port 5432 abc longenough'), 'port 5432 abc [secret:OK]');
});

test('longest match wins and multi-line values hide per line', () => {
  const r = makeRedactor({ A: 'abcdefgh', B: 'abcdefgh-longer', PEM: 'line-one-xyz\nline-two-xyz' });
  assert.equal(r('abcdefgh-longer'), '[secret:B]');
  assert.equal(r('line-two-xyz'), '[secret:PEM]');
});

test('empty map is identity; env and deep helpers', () => {
  assert.equal(makeRedactor({})('x'), 'x');
  const r = redactorFromEnv({ X: 'supersecret', Y: 'notlisted1' }, ['X', 'MISSING']);
  assert.equal(r('supersecret notlisted1'), '[secret:X] notlisted1');
  assert.deepEqual(redactDeep({ a: ['supersecret', 1], b: { c: 'supersecret' } }, r), { a: ['[secret:X]', 1], b: { c: '[secret:X]' } });
});
