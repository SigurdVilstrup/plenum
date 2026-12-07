import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mockCss = fs.readFileSync(path.join(APP_DIR, 'styles', 'mock.css'), 'utf8');
const appCss = fs.readFileSync(path.join(APP_DIR, 'styles', 'app.css'), 'utf8');

function ruleBody(css, selectorPattern) {
  const re = new RegExp(`${selectorPattern}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(re);
  assert.ok(match, `expected CSS rule matching ${selectorPattern}`);
  return match[1];
}

test('update-notes caps height and scrolls vertically (#196)', () => {
  const body = ruleBody(mockCss, '\\.update-notes');
  assert.match(body, /\bmax-height\s*:/);
  assert.match(body, /\boverflow-y\s*:\s*auto\b/);
});

test('window.app clips programmatic focus scroll and sheet-layer scrolls overflow (#196)', () => {
  const winBody = ruleBody(appCss, '\\.window\\.app');
  assert.match(winBody, /\boverflow\s*:\s*clip\b/);

  const sheetBody = ruleBody(appCss, '\\.window\\.app\\s+\\.sheet-layer');
  assert.match(sheetBody, /\boverflow-y\s*:\s*auto\b/);
});
