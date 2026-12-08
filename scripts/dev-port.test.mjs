import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEV_PORT, resolveDevPort } from './dev-port.mjs';

test('resolveDevPort defaults to Vite 5173', () => {
  assert.equal(resolveDevPort({ argv: [], env: {} }), DEFAULT_DEV_PORT);
});

test('resolveDevPort prefers --port over PLENUM_PORT_WEB', () => {
  assert.equal(resolveDevPort({ argv: ['--port', '5273'], env: { PLENUM_PORT_WEB: '5373' } }), 5273);
  assert.equal(resolveDevPort({ argv: ['--port=5273'], env: { PLENUM_PORT_WEB: '5373' } }), 5273);
});

test('resolveDevPort uses PLENUM_PORT_WEB when argv has no port', () => {
  assert.equal(resolveDevPort({ argv: [], env: { PLENUM_PORT_WEB: '5373' } }), 5373);
});

test('resolveDevPort ignores invalid values', () => {
  assert.equal(resolveDevPort({ argv: ['--port', 'nope'], env: { PLENUM_PORT_WEB: '0' } }), DEFAULT_DEV_PORT);
  assert.equal(resolveDevPort({ argv: ['--port', '-1'], env: {} }), DEFAULT_DEV_PORT);
});
