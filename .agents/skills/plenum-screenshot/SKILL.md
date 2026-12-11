---
name: plenum-screenshot
description: >-
  Retake the plenum.sh landing-page screenshot (site/board.jpg) from a real Plenum
  window: builds a demo repo with shared infrastructure, protected and a lane running,
  launches the app in an isolated profile, stages the scene, captures the window, and
  updates the page. Use when the user says "new screenshot", "update the landing page
  shot", "retake board.jpg", or after UI changes that the landing page should show.
license: MIT
compatibility: macOS only (screencapture, swift, sips). Node 20+, Plenum deps installed (npm install). The terminal needs Screen Recording permission.
metadata:
  author: plenum
  version: "1.1.0"
  tags: plenum screenshot landing-page site fixtures
---

# Plenum landing screenshot

`site/board.jpg` is a real capture of the Plenum window (traffic lights included) on a fictional repo called **harbor**. Everything runs in an isolated profile, so your real tabs, lanes, and `~/.plenum` never show up in the shot.

## What the shot has to show

Shared infrastructure running, Protected (`main`) running its own stack, a **shared baseline backend** started by Plenum (not borrowed from Protected), and a second lane (`feat/oauth`) running web only with its terminal open. Plus: uncommitted work and a stash on that lane, ahead/behind counts, idle lanes, a commit graph with merges, tags, and remote branches, AI co-author badges, two repo tabs, and the Local branch tree. Worktrees and Remote stay collapsed. Dark theme (the site is dark-only). Window 1700×1068, the largest that fits a 1800×1169 display; the capture is 3400×2136 and ships at 2800 wide.

**Do not flip defaults for the shot.** Leave Protected Isolated (no `protected: shared` in the harbor recipe, no Settings → Lane → Shares). Do not call `setSelection` / pre-seed resource selections in setup scripts. Drive the Start guide in `scene.mjs` so oauth owns web and Plenum starts the shared baseline backend the way a real first Start would.

## Steps

Run from the repo root. Everything lands in `tmp/shot/` (gitignored; override with `PLENUM_SHOT_DIR`).

```bash
S=.agents/skills/plenum-screenshot/scripts

node $S/setup.mjs                       # harbor repo, lanes, second tab, isolated profile (~20s first time)
($S/launch.sh > tmp/shot/app.log 2>&1 &)   # builds dist, opens the app with CDP on :9333
sleep 8
node $S/scene.mjs                       # starts infra + main + oauth (via Start guide → shared backend), opens terminal, sizes the window
node $S/drive.mjs shot tmp/shot/peek.png   # look at it first (web contents only)
$S/capture.sh                           # real window -> site/board.jpg, updates width/height + ?v= in site/index.html
pkill -f "user-data-dir=$PWD/tmp/shot/userdata"   # stops the app and every service it started
```

Always **look at the result** (`Read` site/board.jpg) before committing. Commit as `docs: …` (not `feat`/`fix`, so it stays out of What's new).

## Gotchas

- **Rebuild first.** The app runs from `dist/`; `launch.sh` runs `npm run build`, so frontend changes are picked up. A stale `dist/` is the usual reason a shot misses a UI change.
- **Quitting the app stops the lanes.** After any restart, run `scene.mjs` again.
- **Ports 4300, 4301, 4400, 4701, 4379, 4432 must be free.** Protected web+api, oauth web (slot 1), shared baseline api (slot 4 after the three prepared lanes), postgres/redis. `scene.mjs` exits non-zero and names the missing ones.
- **Don't kill by name.** The user's real Plenum may be running; the `pkill` above matches only the demo profile's `--user-data-dir`.
- **Terminal toggle.** The lane's terminal button toggles; `scene.mjs` only clicks it when it isn't pressed.
- **Sidebar crowding.** If a lane row is clipped, drag the Lanes/Worktrees splitter: `drive.mjs drag 150 <y> <y+50>` (find `.section-resize` y with `drive.mjs eval`).
- **Capture needs the window on screen.** `capture.sh` raises it; a locked screen or missing Screen Recording permission gives a blank or wallpaper image.
- **Go easy on the crop.** `capture.sh` only trims 1px to drop the window-border highlight. A deeper crop clips the traffic lights and makes the CSS-rounded corners look cut off.
- **Light theme:** set `"theme": "light"` in `tmp/shot/userdata/prefs.json` before launching. The landing page is dark-only, so only do this for the README or docs.

## Changing the demo

- Repo content and history: `scripts/files.mjs` (final file contents, `//#if tag` blocks grow files through history) and `scripts/build.mjs` (the commit schedule, authors, AI trailers, branches, tags, origin). Keep Protected Isolated in `.plenum/lane.yaml` (no `protected: shared`).
- Lanes, WIP, stash, plain worktrees: `scripts/lanes.mjs`. It uses Plenum's own `createLane`, so it breaks loudly if that API changes. Do not persist resource selections here.
- Profile (tabs, theme, no tour): `scripts/setup.mjs`.
- Tab icons: `assets/harbor-favicon.png` (blue anchor) and `assets/trestle-favicon.png` (violet trestle), 256×256, copied into each repo as `favicon.png` (Plenum auto-detects it; it must stay under 64 KB).
- Scene (what's running, what's collapsed, window size): `scripts/scene.mjs`. First Start on oauth goes through the Start guide (web only → shared baseline backend).

Keep the repo fictional and generic. No customer names, real emails, or local paths in commits (the harbor addresses are `@harbor.dev`).

## Guide loops

Short MP4 loops for plenum.sh/guides come from the same demo app (`record.mjs`, `clips.mjs`, `record-all.sh`, `sheet.sh`). How to script, direct, record and review them: `.agents/skills/plenum-guide-video/SKILL.md`.
