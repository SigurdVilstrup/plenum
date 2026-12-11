import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveGhBin, PLENUM_GITHUB } from './github-star.mjs';

const execFileAsync = promisify(execFile);

/** Public GitHub issue body for a feedback report: comment, target label, app/OS facts. No screenshot. */
export function buildFeedbackIssueBody(meta, { viaGh = false } = {}) {
  const env = {
    appVersion: meta.appVersion,
    platform: meta.platform,
    arch: meta.arch,
    osVersion: meta.osVersion,
    electronVersion: meta.electronVersion,
    locale: meta.locale,
    windowSize: meta.windowSize,
  };
  const lines = [
    String(meta.comment || '').trim(),
    '',
    meta.target?.label ? `**Target:** ${String(meta.target.label).slice(0, 200)}` : null,
    '',
    '### Environment',
    `- App: ${env.appVersion ?? '-'}`,
    `- OS: ${env.platform ?? '-'} ${env.osVersion ?? ''} (${env.arch ?? ''})`.trim(),
    `- Electron: ${env.electronVersion ?? '-'}`,
    `- Locale: ${env.locale ?? '-'}`,
    env.windowSize ? `- Window: ${env.windowSize.width}×${env.windowSize.height}` : null,
    '',
    viaGh ? '_Sent from Plenum via `gh`._' : '_Sent from Plenum._',
  ].filter((l) => l != null);
  return lines.join('\n');
}

export function feedbackIssueTitle(comment) {
  const c = String(comment || '').trim();
  if (!c) return 'Feedback';
  return c.length > 72 ? `${c.slice(0, 69)}…` : c;
}

// GitHub rejects new-issue links much past 8 KB; percent-encoding can triple non-ASCII text.
const MAX_ISSUE_URL = 8000;

/** Prefilled github.com new-issue link: the browser path when `gh` isn't signed in. */
export function feedbackIssueUrl(meta) {
  const comment = String(meta.comment || '').trim();
  const build = (c) => `${PLENUM_GITHUB.url}/issues/new?${new URLSearchParams({
    title: feedbackIssueTitle(comment),
    body: buildFeedbackIssueBody({ ...meta, comment: c }),
    labels: 'feedback',
  })}`;
  let url = build(comment);
  for (let n = comment.length; url.length > MAX_ISSUE_URL && n > 0;) {
    n = Math.floor(n * 0.8);
    url = build(`${comment.slice(0, n)}… (truncated)`);
  }
  return url;
}

/**
 * Create a public issue on SigurdVilstrup/plenum as the signed-in `gh` user.
 * Returns `{ issueUrl, issueNumber }`.
 */
export async function createFeedbackIssueViaGh(meta, {
  home = process.env.HOME || process.env.USERPROFILE || '',
  existsSync = fs.existsSync,
  pathEnv = process.env.PATH || '',
  execFileImpl = execFileAsync,
  bins = null,
  platform = process.platform,
} = {}) {
  const bin = resolveGhBin({ home, existsSync, pathEnv, bins, platform });
  if (!bin) throw new Error('GitHub CLI (`gh`) is not available.');
  const title = feedbackIssueTitle(meta.comment);
  const body = buildFeedbackIssueBody(meta, { viaGh: true });
  const payload = JSON.stringify({
    title,
    body,
    labels: ['feedback'],
  });
  const tmp = path.join(os.tmpdir(), `plenum-feedback-${Date.now()}.json`);
  fs.writeFileSync(tmp, payload);
  let stdout;
  try {
    ({ stdout } = await execFileImpl(bin, [
      'api',
      '-X', 'POST',
      `/repos/${PLENUM_GITHUB.owner}/${PLENUM_GITHUB.repo}/issues`,
      '--input', tmp,
    ], {
      timeout: 20_000,
      maxBuffer: 512 * 1024,
      encoding: 'utf8',
    }));
  } catch (err) {
    const detail = String(err?.stderr || err?.message || err).slice(0, 240);
    throw new Error(`Couldn’t create the GitHub issue with gh. ${detail}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error('gh returned a non-JSON issue response.');
  }
  const issueUrl = data?.html_url;
  const issueNumber = data?.number;
  if (!issueUrl || issueNumber == null) throw new Error('gh returned no issue URL.');
  return { issueUrl: String(issueUrl), issueNumber: Number(issueNumber) };
}
