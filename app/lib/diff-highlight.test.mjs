import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightLine, langFromPath, tokenizeLine } from './diff-highlight.js';

test('langFromPath maps common extensions', () => {
  assert.equal(langFromPath('app/main.js'), 'js');
  assert.equal(langFromPath('x.TSX'), 'js');
  assert.equal(langFromPath('a.md'), 'md');
  assert.equal(langFromPath('noext'), '');
});

test('highlight escapes before wrapping', () => {
  const html = highlightLine('const x = "<script>"', 'js');
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /tok-kw/);
});

test('tokenize keeps plain when lang empty', () => {
  assert.deepEqual(tokenizeLine('hello', ''), [{ type: 'plain', text: 'hello' }]);
});
