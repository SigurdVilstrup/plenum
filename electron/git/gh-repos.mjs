import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveGhBin } from '../github-star.mjs';

const execFileAsync = promisify(execFile);

/** Repos the signed-in user owns, collaborates on, or sees through an org - newest push first. */
const ENDPOINT = 'user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member';

export function parseGhRepos(json) {
  const rows = JSON.parse(json);
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => ({
    name: String(r.full_name || ''),
    https: String(r.clone_url || ''),
    ssh: String(r.ssh_url || ''),
    private: Boolean(r.private),
    description: String(r.description || ''),
  })).filter((r) => r.name && r.https);
}

/**
 * List the user's GitHub repos through the `gh` CLI. Never throws: the clone sheet
 * falls back to the plain URL form on `{ ok: false, reason }`.
 * reason: 'missing' (no gh) | 'auth' (not logged in) | 'failed' (offline, rate limit, …)
 */
export async function listGhRepos({ bin = resolveGhBin(), execFileImpl = execFileAsync } = {}) {
  if (!bin) return { ok: false, reason: 'missing' };
  try {
    // ponytail: first 100 repos only; add --paginate if people with more ask for it.
    const { stdout } = await execFileImpl(bin, ['api', ENDPOINT], { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
    return { ok: true, repos: parseGhRepos(stdout) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, reason: 'missing' };
    const text = `${err?.stderr || ''} ${err?.message || ''}`;
    return { ok: false, reason: /auth login|not logged|HTTP 401|GH_TOKEN/i.test(text) ? 'auth' : 'failed' };
  }
}
