// Turns the harbor branches into lanes with Plenum's own createLane, adds two plain worktrees,
// a parked stash, and live work in progress on the oauth lane.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const SHOT = path.resolve(process.env.PLENUM_SHOT_DIR || path.join(REPO, 'tmp/shot'));
const { createLane } = await import(pathToFileURL(path.join(REPO, 'electron/git/ops.mjs')).href);
const { setSelection } = await import(pathToFileURL(path.join(REPO, 'electron/lane/supervisor.mjs')).href);

const root = path.join(SHOT, 'harbor');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

for (const [name, branch] of [['harbor-oauth', 'feat/oauth'], ['harbor-webhooks', 'fix/webhooks'], ['harbor-audit', 'feat/audit-log']]) {
  await createLane(root, { name, branch, existing: true, lanesFolder: '..', onProgress: () => {} });
}
// oauth is a frontend-only lane: own web, borrow backend (+ shared infra) from Protected.
await setSelection(root, path.join(SHOT, 'harbor-oauth'), ['web']);
git(root, 'worktree', 'add', '-q', '../harbor-bump-node', 'chore/bump-node');
git(root, 'worktree', 'add', '-q', '../harbor-openapi', 'docs/openapi');

const o = path.join(SHOT, 'harbor-oauth');
const jwks = path.join(o, 'src/auth/jwks.mjs');
fs.appendFileSync(jwks, '\n// experiment: short-lived negative cache for unknown kids\nexport const NEGATIVE_TTL_MS = 5_000;\n');
git(o, 'stash', 'push', '-q', '-m', 'wip: negative cache for unknown kids');
fs.writeFileSync(jwks, fs.readFileSync(jwks, 'utf8').replace('throw new Error(`unknown key ${kid}`);', 'throw new Error(`unknown signing key ${kid}`);'));
fs.appendFileSync(path.join(o, 'docs/api.md'), '\n## OAuth\n\n`GET /oauth/callback` exchanges the code (PKCE, S256) and rotates the session id.\n');
fs.writeFileSync(path.join(o, 'src/auth/callback.mjs'), `import { codeChallengeS256 } from './pkce.mjs';

export const buildAuthorizeUrl = ({ issuer, clientId, redirectUri, verifier, state }) => {
  const url = new URL('/authorize', issuer);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: codeChallengeS256(verifier),
    code_challenge_method: 'S256',
    state,
  });
  return url.href;
};
`);
console.log(git(o, 'status', '--short'));
