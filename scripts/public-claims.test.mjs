// Things plenum.sh says that the repo has to keep true.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const site = path.join(root, 'site');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const MAX_MEDIA_BYTES = 4 * 1024 * 1024;

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p, ext);
    return ext.some((x) => p.endsWith(x)) ? [p] : [];
  });
}
const rel = (f) => path.relative(root, f);
const semver = (v) => v.split('.').map(Number);
const lte = (a, b) => {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return true;
};

test('"No telemetry": no analytics or crash-reporting SDK in dependencies', () => {
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
  const banned = /sentry|posthog|mixpanel|segment|amplitude|bugsnag|datadog|newrelic|rollbar|honeybadger|analytics|telemetry|appcenter/i;
  assert.deepEqual(deps.filter((d) => banned.test(d)), []);

  const hits = walk(path.join(root, 'electron'), ['.mjs', '.cjs', '.js'])
    .filter((f) => !f.endsWith('.test.mjs') && /crashReporter\s*\.\s*start/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits.map(rel), []);
});

test('every guide figure names the Plenum version it shows', () => {
  for (const file of walk(path.join(site, 'guides'), ['.html'])) {
    const html = fs.readFileSync(file, 'utf8');
    for (const [fig] of html.matchAll(/<figure\b[\s\S]*?<\/figure>/g)) {
      if (!/<(video|img)\b|<svg\b[^>]*class="[^"]*diagram/.test(fig)) continue;
      const where = `${rel(file)}: ${fig.slice(0, 120)}`;
      const caption = fig.match(/<figcaption\b[\s\S]*?<\/figcaption>/)?.[0] || '';
      const ver = caption.match(/Plenum (\d+\.\d+\.\d+)/)?.[1];
      assert.ok(ver, `figure without a version:\n${where}`);
      assert.ok(lte(ver, pkg.version), `Plenum ${ver} is newer than package.json ${pkg.version}:\n${where}`);
      for (const [, v] of fig.matchAll(/(?:src|poster)="[^"]*@(\d+\.\d+\.\d+)\.\w+"/g)) {
        assert.equal(v, ver, `file says ${v}, caption says ${ver}:\n${where}`);
      }
    }
  }
});

test('guide media stays small', () => {
  for (const f of walk(path.join(site, 'guides'), ['.mp4', '.webm', '.gif', '.png', '.jpg', '.webp'])) {
    assert.ok(fs.statSync(f).size <= MAX_MEDIA_BYTES, `${rel(f)} is over 4 MB`);
  }
});

test('"source-available", never "open source": the LICENSE is not an open-source license', () => {
  const said = walk(site, ['.html'])
    .filter((f) => /open[\s-]source/i.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(site, f));
  assert.deepEqual(said, []);
});

test('site links to its own pages resolve', () => {
  const missing = [];
  for (const file of walk(site, ['.html'])) {
    for (const [, href] of fs.readFileSync(file, 'utf8').matchAll(/href="(\/[^"#?]*)/g)) {
      if (href.startsWith('/updates/')) continue; // served by the release feed, not site/
      const target = path.join(site, href.endsWith('/') ? `${href}index.html` : href);
      if (!fs.existsSync(target)) missing.push(`${rel(file)} → ${href}`);
    }
  }
  assert.deepEqual(missing, []);
});
