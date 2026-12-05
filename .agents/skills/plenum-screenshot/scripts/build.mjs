// Builds the "harbor" demo repo (41 commits, tags, merges, five authors, AI co-author trailers),
// a bare origin, and a teammate's two unpulled commits. Lanes are added by lanes.mjs.
// Run via setup.mjs, which points HOME at <shot>/home so ~/.plenum stays out of the real profile.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FILES, EXTRA } from './files.mjs';

const BASE = path.resolve(process.env.PLENUM_SHOT_DIR || path.join(import.meta.dirname, '../../../../tmp/shot'));
const ROOT = path.join(BASE, 'harbor');
const ORIGIN = path.join(BASE, 'harbor-origin.git');
const MATE = path.join(BASE, 'mate-clone');
let cwd = ROOT;

const who = {
  M: ['Mira Okafor', 'mira@harbor.dev'],
  J: ['Jonas Berg', 'jonas@harbor.dev'],
  S: ['Sam Alvarez', 'sam@harbor.dev'],
  P: ['Priya Nair', 'priya@harbor.dev'],
  T: ['Tomas Weiss', 'tomas@harbor.dev'],
};
const AI = { Claude: 'Claude <noreply@anthropic.com>', Cursor: 'Cursor Agent <cursoragent@cursor.com>', Codex: 'Codex <noreply@openai.com>' };

const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function render(text, on) {
  const out = [];
  const stack = [];
  const live = () => stack.every((s) => s.keep);
  for (const line of text.split('\n')) {
    const m = /^\s*\/\/#(if|else|endif)\s*(\w+)?\s*$/.exec(line);
    if (!m) { if (live()) out.push(line); continue; }
    if (m[1] === 'if') stack.push({ keep: on.has(m[2]) });
    else if (m[1] === 'else') stack.at(-1).keep = !stack.at(-1).keep;
    else stack.pop();
  }
  return out.join('\n');
}

const S = { main: { on: new Set(), written: new Set() } };
let branch = 'main';
const clone = (s) => ({ on: new Set(s.on), written: new Set(s.written) });
const put = (rel, text) => {
  const f = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

function commit(msg, a, date, { files = [], extra = [], bin = {}, on = [], edit = {}, append = {}, co = null } = {}) {
  const st = S[branch];
  on.forEach((t) => st.on.add(t));
  files.forEach((p) => st.written.add(p));
  for (const p of st.written) put(p, render(FILES[p], st.on));
  extra.forEach((p) => put(p, EXTRA[p]));
  for (const [p, from] of Object.entries(bin)) fs.copyFileSync(from, path.join(cwd, p));
  for (const [p, [from, to]] of Object.entries(edit)) {
    const f = path.join(cwd, p);
    const cur = fs.readFileSync(f, 'utf8');
    if (!cur.includes(from)) throw new Error(`edit miss in ${p}: ${from}`);
    fs.writeFileSync(f, cur.replace(from, to));
  }
  for (const [p, text] of Object.entries(append)) fs.appendFileSync(path.join(cwd, p), text);
  git('add', '-A');
  const [name, email] = who[a];
  const when = `${date.replace(' ', 'T')}:00+01:00`;
  const body = co ? `${msg}\n\nCo-authored-by: ${AI[co]}` : msg;
  execFileSync('git', ['commit', '-q', '-m', body], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: when, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: when },
  });
}
const checkout = (b) => { git('checkout', '-q', b); branch = b; };
const fork = (b) => { git('checkout', '-q', '-b', b); S[b] = clone(S[branch]); branch = b; };
function merge(from, msg, a, date) {
  const [name, email] = who[a];
  const when = `${date.replace(' ', 'T')}:00+01:00`;
  execFileSync('git', ['merge', '-q', '--no-ff', '-m', msg, from], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: when, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: when },
  });
  S[branch].on = new Set([...S[branch].on, ...S[from].on]);
  S[branch].written = new Set([...S[branch].written, ...S[from].written]);
}

fs.rmSync(BASE + '/harbor', { recursive: true, force: true });
for (const d of fs.readdirSync(BASE)) if (/^(harbor-|mate-clone|trestle)/.test(d)) fs.rmSync(path.join(BASE, d), { recursive: true, force: true });
fs.mkdirSync(ROOT, { recursive: true });
git('init', '-q', '-b', 'main');
git('config', 'user.name', who.S[0]);
git('config', 'user.email', who.S[1]);
git('config', 'commit.gpgsign', 'false');

// ── main, up to the first release ────────────────────────────────────────────
commit('feat: scaffold http router and config', 'J', '2026-11-10 09:12', { files: ['package.json', 'README.md', '.gitignore', 'src/config.mjs', 'src/router.mjs', '.github/workflows/ci.yml'] });
commit('feat: add structured request logging', 'M', '2026-11-10 15:40', { files: ['src/log.mjs'] });
commit('feat: add dev infrastructure with postgres and redis stand-ins', 'S', '2026-11-12 11:05', { files: ['infra/dev-infra.mjs', 'scripts/bootstrap.mjs', '.plenum/lane.yaml'], bin: { 'favicon.png': path.join(import.meta.dirname, '../assets/harbor-favicon.png') } });
commit('feat: add HMAC signature verification helper', 'M', '2026-11-13 16:22', { files: ['src/sign.mjs', 'test/sign.test.mjs'], co: 'Claude' });
commit('feat: in-memory delivery queue with dead-letter bucket', 'J', '2026-11-14 10:48', { files: ['src/queue.mjs', 'test/queue.test.mjs'] });
commit('feat: serve API and dashboard from one process', 'S', '2026-11-15 14:30', { files: ['src/server.mjs', 'web/index.html', 'src/metrics.mjs'] });
commit('docs: architecture overview and API reference', 'P', '2026-11-17 09:55', { files: ['docs/architecture.md', 'docs/api.md'] });
commit('chore: release 0.9.0', 'S', '2026-11-17 18:10', { files: ['CHANGELOG.md'], append: { 'CHANGELOG.md': '\n## 0.9.0\n\n- First public cut: signed delivery, retries, dashboard.\n' } });
git('tag', 'v0.9.0');
commit('fix: drain idle pool connections on SIGTERM', 'T', '2026-11-19 13:20', { on: ['shutdown'], files: [] });
commit('feat: exponential backoff with jitter for retries', 'M', '2026-11-20 10:15', { files: ['src/backoff.mjs', 'test/backoff.test.mjs'], co: 'Cursor' });
commit('feat: expose /healthz and /readyz probes', 'J', '2026-11-21 12:05', { on: ['probes'] });

// ── feat/session-store ───────────────────────────────────────────────────────
fork('feat/session-store');
commit('feat(auth): add redis-backed session store', 'S', '2026-11-24 18:43', { files: ['src/auth/session.mjs'], co: 'Claude' });
commit('test(auth): cover session expiry and rotation', 'S', '2026-11-25 10:20', { files: ['test/session.test.mjs'] });

// ── main keeps moving ────────────────────────────────────────────────────────
checkout('main');
commit('feat: wire postgres connection pool', 'T', '2026-11-25 19:23', { on: ['db'], files: ['src/db.mjs'] });
commit('feat: structured error responses with request ids', 'M', '2026-11-26 14:02', { on: ['errors'] });
commit('refactor: unify outbound backoff policy across workers', 'J', '2026-11-27 15:23', { on: ['unify'] });
commit('feat: emit p95 latency histograms for workers', 'P', '2026-11-28 13:43', { on: ['hist'] });
commit('fix(proxy): strip hop-by-hop headers on forward', 'T', '2026-11-29 16:43', { on: ['proxy'], append: { 'CHANGELOG.md': '\n## 0.9.2\n\n- Hop-by-hop headers are no longer forwarded to subscribers.\n' } });
git('tag', 'v0.9.2');
fork('release/0.9');
commit('chore: backport hop-by-hop header fix to 0.9', 'S', '2026-12-01 09:10', { append: { 'CHANGELOG.md': '\n## 0.9.2-r1\n\n- Backport: strip hop-by-hop headers.\n' } });
checkout('main');
commit('perf: cache compiled route table on startup', 'T', '2026-12-01 10:43', { on: ['routecache'] });
merge('feat/session-store', "Merge branch 'feat/session-store'", 'S', '2026-12-01 14:03');
commit('feat(auth): read session cookies in the router', 'M', '2026-12-01 19:13', { on: ['sessions'] });

// ── rate limiter, webhooks fix ───────────────────────────────────────────────
fork('feat/rate-limiter');
commit('feat: sliding-window token bucket limiter', 'J', '2026-12-02 22:10', { files: ['src/limiter.mjs'], co: 'Codex' });
checkout('main');
commit('docs: document delivery retry semantics', 'P', '2026-12-02 11:30', { append: { 'docs/api.md': '\n## Retries\n\nFailed deliveries retry with jittered exponential backoff, up to `HARBOR_MAX_ATTEMPTS` (default 6).\n' } });
fork('fix/webhooks');
commit('fix(webhooks): cap retry attempts at the configured maximum', 'M', '2026-12-03 11:10', { extra: ['src/webhooks/retry.mjs'] });
commit('fix(webhooks): exponential backoff with jitter', 'M', '2026-12-03 13:43', { append: { 'docs/api.md': '\nRetry delays include +/-20% jitter so subscribers are not hit in lockstep.\n' } });
commit('test(webhooks): verify dead-letter queue handoff', 'J', '2026-12-03 16:43', { extra: ['test/deadletter.test.mjs'], co: 'Cursor' });
checkout('feat/rate-limiter');
commit('test: cover burst and refill edge cases', 'J', '2026-12-03 04:43', { files: ['test/limiter.test.mjs'] });
checkout('main');
merge('feat/rate-limiter', "Merge branch 'feat/rate-limiter'", 'S', '2026-12-03 08:43');
commit('feat: wire rate limiter into the router', 'J', '2026-12-03 10:20', { on: ['limit'] });

// ── feat/oauth ───────────────────────────────────────────────────────────────
fork('feat/oauth');
commit('feat(oauth): generate S256 PKCE code challenges', 'S', '2026-12-03 17:38', { extra: ['src/auth/pkce.mjs', 'test/pkce.test.mjs'], co: 'Claude' });
const oauth1 = git('rev-parse', 'HEAD');
commit('feat(oauth): validate state nonce on callback', 'S', '2026-12-03 19:15', { extra: ['src/auth/state.mjs'], co: 'Claude' });
commit('perf(oauth): memoize JWKS keyset verification', 'S', '2026-12-03 20:29', { extra: ['src/auth/jwks.mjs'] });
commit('feat(oauth): exact-match redirect URI allowlist', 'S', '2026-12-04 09:40', { extra: ['src/auth/redirects.mjs'], co: 'Claude' });

// ── audit log branches off before the release lands ──────────────────────────
checkout('main');
fork('feat/audit-log');
commit('feat(audit): append-only audit log writer', 'M', '2026-12-04 14:20', { extra: ['src/audit.mjs'] });
commit('test(audit): cover rotation and size cap', 'M', '2026-12-04 16:05', { extra: ['test/audit.test.mjs'] });
checkout('main');
commit('chore: release 0.9.4', 'S', '2026-12-04 11:35', { append: { 'CHANGELOG.md': '\n## 0.9.4\n\n- Rate limiting, session store, route-table cache, p95 latency metrics.\n' } });
git('tag', 'v0.9.4');

// ── plain worktrees: no lane yet ─────────────────────────────────────────────
fork('chore/bump-node');
commit('chore: require Node 20.11+ in engines and CI', 'P', '2026-12-04 17:10', { edit: { 'package.json': ['">=20"', '">=20.11"'], '.github/workflows/ci.yml': ['node-version: 20', 'node-version: 22'] } });
checkout('main');
fork('docs/openapi');
commit('docs: draft OpenAPI spec for the /v1 routes', 'P', '2026-12-04 18:30', { extra: ['docs/openapi.yaml'] });
checkout('main');

// ── origin, plus two commits from a teammate that local main has not pulled ──
fs.rmSync(ORIGIN, { recursive: true, force: true });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', ORIGIN]);
git('remote', 'add', 'origin', ORIGIN);
git('push', '-q', 'origin', 'main', 'release/0.9', '--tags');
git('push', '-q', 'origin', `${oauth1}:refs/heads/feat/oauth`);
git('push', '-q', 'origin', 'fix/webhooks~2:refs/heads/fix/webhooks');
git('fetch', '-q', 'origin');
git('branch', '-q', '--set-upstream-to=origin/main', 'main');
git('branch', '-q', '--set-upstream-to=origin/feat/oauth', 'feat/oauth');
git('branch', '-q', '--set-upstream-to=origin/fix/webhooks', 'fix/webhooks');
git('branch', '-q', '--set-upstream-to=origin/release/0.9', 'release/0.9');

execFileSync('git', ['clone', '-q', ORIGIN, MATE]);
cwd = MATE;
git('config', 'commit.gpgsign', 'false');
commit('fix: answer rate-limited requests with a 2s Retry-After', 'T', '2026-12-04 18:40', { edit: { 'src/router.mjs': ["'retry-after': '1'", "'retry-after': '2'"] } });
commit('docs: document the Retry-After header on 429 responses', 'P', '2026-12-04 20:05', { append: { 'docs/api.md': '\n`429` responses carry `Retry-After` (seconds). Back off for at least that long.\n' } });
git('push', '-q', 'origin', 'main');
// Two teammate-only branches, so the Remote section has something that is not a lane.
for (const [b, a, date, msg, file] of [
  ['feat/ip-allowlist', 'T', '2026-12-04T15:12:00+01:00', 'feat: per-subscriber IP allowlist for outbound deliveries', 'src/allowlist.mjs'],
  ['fix/readyz-timeout', 'P', '2026-12-03T09:30:00+01:00', 'fix: time out readiness probes after 400ms', 'src/readyz.mjs'],
]) {
  git('checkout', '-q', '-b', b, 'origin/main~2');
  put(file, `// ${msg}\n`);
  git('add', '-A');
  const [name, email] = who[a];
  execFileSync('git', ['commit', '-q', '-m', msg], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date } });
  git('push', '-q', 'origin', b);
}
cwd = ROOT;
git('fetch', '-q', 'origin');
fs.rmSync(MATE, { recursive: true, force: true });
console.log('built', git('rev-list', '--count', '--all'), 'commits');
