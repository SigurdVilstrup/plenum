// Things plenum.sh says that the repo has to keep true. Site-side checks live in plenum-site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p, ext);
    return ext.some((x) => p.endsWith(x)) ? [p] : [];
  });
}
const rel = (f) => path.relative(root, f);

test('"No telemetry": no analytics or crash-reporting SDK in dependencies', () => {
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
  const banned = /sentry|posthog|mixpanel|segment|amplitude|bugsnag|datadog|newrelic|rollbar|honeybadger|analytics|telemetry|appcenter/i;
  assert.deepEqual(deps.filter((d) => banned.test(d)), []);

  const hits = walk(path.join(root, 'electron'), ['.mjs', '.cjs', '.js'])
    .filter((f) => !f.endsWith('.test.mjs') && /crashReporter\s*\.\s*start/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits.map(rel), []);
});
