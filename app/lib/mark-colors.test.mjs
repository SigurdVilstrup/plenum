import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCssColor, deriveMarkStops } from './mark-colors.js';

test('parseCssColor reads hex and rgb()', () => {
  assert.deepEqual(parseCssColor('#5e6ad2'), [94, 106, 210]);
  assert.deepEqual(parseCssColor('#abc'), [0xaa, 0xbb, 0xcc]);
  assert.deepEqual(parseCssColor('rgb(226, 184, 90)'), [226, 184, 90]);
  assert.equal(parseCssColor('invalid'), null);
});

test('deriveMarkStops keeps the default stops and follows custom chromas', () => {
  const darkDefault = deriveMarkStops('#5e6ad2', 'dark');
  const lightDefault = deriveMarkStops('#5e6ad2', 'light');
  assert.deepEqual(darkDefault[0], [0, 219, 228, 255]);
  assert.deepEqual(darkDefault[1], [0.5, 99, 102, 241]);
  assert.deepEqual(darkDefault[2], [1, 124, 58, 237]);
  assert.notDeepEqual(lightDefault[0], darkDefault[0]);

  const fairytale = deriveMarkStops('#e2b85a', 'dark');
  assert.deepEqual(fairytale[1], [0.48, 226, 184, 90]);
  assert.ok(fairytale[0][1] >= 226);
  assert.ok(fairytale[2][1] < 226);
});
