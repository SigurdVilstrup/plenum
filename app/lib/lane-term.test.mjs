import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUrlMatches, findWrappedBufferLinks, normalizeCssColor, safeOpenHttpUrl } from './lane-term-helpers.js';

test('normalizeCssColor converts color(srgb ...) to rgb/rgba for xterm', () => {
  assert.equal(normalizeCssColor('color(srgb 0.3686 0.4157 0.8235 / 0.38)'), 'rgba(94, 106, 210, 0.38)');
  assert.equal(normalizeCssColor('color(srgb 1 0 0 / 50%)'), 'rgba(255, 0, 0, 0.5)');
  assert.equal(normalizeCssColor('color(srgb 0.2 0.4 0.6)'), 'rgb(51, 102, 153)');
  assert.equal(normalizeCssColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
});

test('findUrlMatches extracts http(s) URLs and trims unbalanced punctuation', () => {
  const line = 'Dashboard: (https://localhost:17365/login?t=abc123). Docs: https://en.wikipedia.org/wiki/Foo_(bar)!';
  const matches = findUrlMatches(line);
  assert.deepEqual(
    matches.map((m) => m.url),
    [
      'https://localhost:17365/login?t=abc123',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
    ],
  );
  assert.equal(line.slice(matches[0].start, matches[0].end), 'https://localhost:17365/login?t=abc123');
});

test('findWrappedBufferLinks handles wrapped URLs and wide characters', () => {
  const toCells = (str) => {
    const out = [];
    for (const ch of str) {
      if (ch === '\u{1F680}') {
        out.push({ chars: ch, width: 2 }, { chars: '', width: 0 });
      } else {
        out.push({ chars: ch, width: 1 });
      }
    }
    return out;
  };
  const links = findWrappedBufferLinks([
    { y: 4, cells: toCells('\u{1F680} https://localhost:17365/') },
    { y: 5, cells: toCells('login?t=abc123') },
  ]);
  assert.equal(links.length, 1);
  assert.equal(links[0].text, 'https://localhost:17365/login?t=abc123');
  assert.deepEqual(links[0].range, {
    start: { x: 4, y: 4 },
    end: { x: 14, y: 5 },
  });
});

test('safeOpenHttpUrl allows only http and https protocols', () => {
  const opened = [];
  assert.equal(safeOpenHttpUrl('https://localhost:5173/test', (u) => opened.push(u)), true);
  assert.equal(safeOpenHttpUrl('http://127.0.0.1:3000', (u) => opened.push(u)), true);
  assert.equal(safeOpenHttpUrl('javascript:alert(1)', (u) => opened.push(u)), false);
  assert.equal(safeOpenHttpUrl('file:///etc/passwd', (u) => opened.push(u)), false);
  assert.deepEqual(opened, ['https://localhost:5173/test', 'http://127.0.0.1:3000/']);
});
