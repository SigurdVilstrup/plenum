import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RESOURCE_ICONS } from './lane-resources.js';

// Final lane-resource palette (imported, so it cannot drift) plus the usage / cleanup UI icons.
const NEEDED = [
  ...RESOURCE_ICONS,
  'memory', 'cpu', 'gauge', 'timer', 'broom', 'share-network', 'sliders-horizontal',
];

const svg = fs.readFileSync(new URL('../icons.svg', import.meta.url), 'utf8');
// The renderer injects a second copy embedded in icons.js; keep both in step.
const js = fs.readFileSync(new URL('./icons.js', import.meta.url), 'utf8');

for (const [name, src] of [['app/icons.svg', svg], ['app/lib/icons.js', js]]) {
  test(`${name} has every resource and usage icon`, () => {
    for (const id of NEEDED) {
      assert.match(src, new RegExp(`<symbol id=\\\\?"i-${id}\\\\?" `), `missing symbol i-${id}`);
    }
  });
}
