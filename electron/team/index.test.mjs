import test from 'node:test';
import assert from 'node:assert/strict';
import { status } from './index.mjs';

test('status has no avatar hash while signed out', () => {
  const st = status();
  assert.equal(st.signedIn, false);
  assert.equal(st.avatarHash, '');
});
