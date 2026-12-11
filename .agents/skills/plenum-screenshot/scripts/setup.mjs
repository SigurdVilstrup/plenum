#!/usr/bin/env node
// One-shot: harbor repo + lanes + second tab + isolated profile, all under <repo>/tmp/shot (or $PLENUM_SHOT_DIR).
// Nothing here touches ~/.plenum or the real app's userData: HOME and --user-data-dir are redirected.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const SHOT = path.resolve(process.env.PLENUM_SHOT_DIR || path.join(REPO, 'tmp/shot'));
const env = { ...process.env, HOME: path.join(SHOT, 'home'), PLENUM_SHOT_DIR: SHOT };
const run = (cmd, args, cwd = SHOT) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' });
const here = (f) => path.join(import.meta.dirname, f);

fs.mkdirSync(env.HOME, { recursive: true });
fs.rmSync(path.join(SHOT, 'userdata'), { recursive: true, force: true });
fs.rmSync(path.join(env.HOME, '.plenum'), { recursive: true, force: true });

// Secrets need a Keychain; give the demo HOME its own unlocked one so the real login keychain is never touched.
if (process.platform === 'darwin') {
  const kc = path.join(env.HOME, 'Library/Keychains/demo.keychain-db');
  fs.mkdirSync(path.dirname(kc), { recursive: true });
  fs.mkdirSync(path.join(env.HOME, 'Library/Preferences'), { recursive: true });
  if (!fs.existsSync(kc)) run('security', ['create-keychain', '-p', 'demo', 'demo.keychain']);
  run('security', ['list-keychains', '-d', 'user', '-s', 'demo.keychain']);
  run('security', ['default-keychain', '-d', 'user', '-s', 'demo.keychain']);
  run('security', ['unlock-keychain', '-p', 'demo', 'demo.keychain']);
  run('security', ['set-keychain-settings', 'demo.keychain']);
}

run('node', [here('build.mjs')]);
run('node', [here('lanes.mjs')]);

// Second repo, so the tab strip has more than one tab.
const t = path.join(SHOT, 'trestle');
fs.rmSync(t, { recursive: true, force: true });
fs.mkdirSync(t, { recursive: true });
const git = (...a) => execFileSync('git', a, { cwd: t, stdio: 'ignore' });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'jonas@trestle.dev');
git('config', 'user.name', 'Jonas Berg');
git('config', 'commit.gpgsign', 'false');
fs.copyFileSync(here('../assets/trestle-favicon.png'), path.join(t, 'favicon.png'));
['feat: scaffold job scheduler with cron parsing', 'feat: persist schedules in sqlite', 'fix: handle DST gaps in next-run calculation', 'feat: add retry policy per job', 'docs: scheduling guide'].forEach((msg, i) => {
  fs.writeFileSync(path.join(t, `f${i}.txt`), `${msg}\n`);
  git('add', '-A');
  const d = `2026-11-2${i + 1} 10:00:00 +0100`;
  execFileSync('git', ['commit', '-q', '-m', msg], { cwd: t, env: { ...env, GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d } });
});

// Profile: both tabs open, dark theme, no first-run tour.
const ud = path.join(SHOT, 'userdata');
fs.mkdirSync(ud, { recursive: true });
const dataUrl = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
const tab = (id, name) => ({ id, path: path.join(SHOT, name), title: name, icon: 'folder-simple', iconManual: false, favicon: dataUrl(path.join(SHOT, name, 'favicon.png')), faviconRel: null });
const tabs = [tab('11111111-1111-4111-8111-111111111111', 'harbor'), tab('22222222-2222-4222-8222-222222222222', 'trestle')];
fs.writeFileSync(path.join(ud, 'tabs.json'), JSON.stringify({ tabs, activeId: tabs[0].id, recents: [] }, null, 2));
fs.writeFileSync(path.join(ud, 'prefs.json'), JSON.stringify({ version: 3, theme: 'dark', tourDone: true, cloneDefaultPath: '/Users/maya/Dev' }, null, 2));

// Playwright (CDP client only; no browsers are downloaded for connectOverCDP).
if (!fs.existsSync(path.join(SHOT, 'node_modules/playwright-core'))) {
  fs.writeFileSync(path.join(SHOT, 'package.json'), '{"private":true}\n');
  run('npm', ['install', '--no-audit', '--no-fund', '--silent', 'playwright-core']);
}
console.log(`\nready: ${SHOT}`);
