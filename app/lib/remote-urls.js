/**
 * Build safe web URLs for commits, branches, and PRs from a git remote URL.
 * Strips embedded credentials, enforces http(s): output, and percent-encodes refs.
 */

const SHA_RE = /^[0-9a-f]{7,40}$/i;

function encodeRefPath(ref) {
  return String(ref || '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function stripRemotePrefix(branch, remoteName = 'origin') {
  const b = String(branch || '').trim();
  const prefix = `${remoteName}/`;
  return b.startsWith(prefix) ? b.slice(prefix.length) : b;
}

function detectKind(host) {
  const h = host.toLowerCase();
  if (h === 'github.com' || h.includes('github')) return 'github';
  if (h === 'gitlab.com' || h.includes('gitlab')) return 'gitlab';
  if (h === 'bitbucket.org' || h.includes('bitbucket')) return 'bitbucket';
  if (h === 'codeberg.org' || h.includes('gitea') || h.includes('forgejo')) return 'forgejo';
  return null;
}

/**
 * Parse a git remote URL into `{ baseUrl, host, kind }` or `null` if unsupported / local.
 */
export function parseRemoteWeb(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw || raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../') || raw.includes('..')) return null;

  let protocol = 'https:';
  let host = '';
  let port = '';
  let repoPath = '';

  const scp = raw.match(/^(?:[^/@\s]+@)?([a-z0-9.-]+):([^/\s].+?)(?:\.git)?\/?$/i);
  if (scp && !/^[a-z]+:\/\//i.test(raw) && !/^[a-z]:\\/i.test(raw)) {
    host = scp[1];
    repoPath = scp[2];
  } else {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      protocol = parsed.protocol;
      port = parsed.port ? `:${parsed.port}` : '';
    } else if (parsed.protocol === 'ssh:') {
      protocol = 'https:';
    } else {
      return null;
    }
    host = parsed.hostname;
    repoPath = parsed.pathname.replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  }

  if (!host || !repoPath || repoPath.includes('..')) return null;
  const kind = detectKind(host);
  if (!kind) return null;

  const cleanPath = encodeRefPath(repoPath.replace(/\.git$/i, ''));
  if (!cleanPath) return null;
  const baseUrl = `${protocol}//${host}${port}/${cleanPath}`;
  return { baseUrl, host, kind };
}

export function remoteCommitUrl(remoteUrl, sha) {
  const info = parseRemoteWeb(remoteUrl);
  const s = String(sha || '').trim();
  if (!info || !SHA_RE.test(s)) return null;
  if (info.kind === 'gitlab') return `${info.baseUrl}/-/commit/${s}`;
  if (info.kind === 'bitbucket') return `${info.baseUrl}/commits/${s}`;
  return `${info.baseUrl}/commit/${s}`;
}

export function remoteBranchUrl(remoteUrl, branch, { remoteName = 'origin' } = {}) {
  const info = parseRemoteWeb(remoteUrl);
  const short = stripRemotePrefix(branch, remoteName);
  const encoded = encodeRefPath(short);
  if (!info || !encoded) return null;
  if (info.kind === 'gitlab') return `${info.baseUrl}/-/tree/${encoded}`;
  if (info.kind === 'bitbucket') return `${info.baseUrl}/src/${encoded}`;
  if (info.kind === 'forgejo') return `${info.baseUrl}/src/branch/${encoded}`;
  return `${info.baseUrl}/tree/${encoded}`;
}

export function remotePrUrl(remoteUrl, branch, { baseBranch = '', remoteName = 'origin' } = {}) {
  const info = parseRemoteWeb(remoteUrl);
  const short = stripRemotePrefix(branch, remoteName);
  const base = stripRemotePrefix(baseBranch, remoteName);
  if (!info || !short) return null;
  if (info.kind === 'gitlab') {
    const q = new URLSearchParams({ 'merge_request[source_branch]': short });
    if (base) q.set('merge_request[target_branch]', base);
    return `${info.baseUrl}/-/merge_requests/new?${q.toString()}`;
  }
  if (info.kind === 'bitbucket') {
    const q = new URLSearchParams({ source: short });
    if (base) q.set('dest', base);
    return `${info.baseUrl}/pull-requests/new?${q.toString()}`;
  }
  if (info.kind === 'forgejo') {
    const target = encodeRefPath(base || 'main');
    return `${info.baseUrl}/compare/${target}...${encodeRefPath(short)}`;
  }
  if (base) {
    return `${info.baseUrl}/compare/${encodeRefPath(base)}...${encodeRefPath(short)}?expand=1`;
  }
  return `${info.baseUrl}/compare/${encodeRefPath(short)}?expand=1`;
}
