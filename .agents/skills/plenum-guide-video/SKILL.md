---
name: plenum-guide-video
description: >-
  Record short product loops for plenum.sh/guides that look like a person using Plenum:
  a drawn cursor that travels to each control, a click ring, a camera that eases to
  whatever just opened, and pacing a reader can follow. Covers writing a clip script,
  recording it from the demo app, reviewing it at guide-column size, and wiring it into
  a guide page. Use when the user says "record a video", "new guide clip", "re-record the
  git videos", "product video for this page", or after UI changes that a guide loop shows.
license: MIT
compatibility: macOS. Node 20+, ffmpeg/ffprobe, Plenum deps installed. Builds on plenum-screenshot (demo repo, launch, CDP).
metadata:
  author: plenum
  version: "1.0.0"
  tags: plenum video guides screencast cursor camera
---

# Plenum guide videos

Guide loops are real recordings of the demo app (the fictional **harbor** repo from `plenum-screenshot`), driven over CDP. Nothing is mocked: every click goes through the real UI. The recorder adds two things on top of the app: a **drawn cursor** (CDP clicks don't move the OS pointer) and a **camera** that crops and eases between regions, so a 1120×700 clip reads at app size in the 560 px guide column.

Scripts live in `.agents/skills/plenum-screenshot/scripts/`:

| File | Role |
| --- | --- |
| `clips.mjs` | One entry per clip: `out`, `before`, `frame`, `run`, `after`, optional `size`, `hold` |
| `record.mjs <clip>` | Records one clip from the running app → `<out>/<clip>@<version>.mp4` + `.jpg` poster |
| `record-all.sh [--fresh] clip…` | Launch once, stage, record several clips, stop the app |
| `sheet.sh <mp4> [s…]` | Contact sheet plus single frames at 560 px for review |

## Workflow

1. **Write the script first** (in words) for each clip: the page section it sits in, the one thing it proves, the starting state, 2–4 beats, the end frame, and the caption. One clip per idea; at least one per guide page.
2. **Probe before you code.** Launch the app, then measure the real DOM: bounding boxes of the regions you want on camera, the selectors of the controls you click, what appears after each click. Guessing selectors is the main way a take fails.
3. **Write the clip** in `clips.mjs` (anatomy below).
4. **Record** one clip at a time while iterating, all of them at once when done:
   ```bash
   S=.agents/skills/plenum-screenshot/scripts
   $S/record-all.sh --fresh stacks-pick git-graph git-diff-blame   # fresh demo, one app session
   ```
   To iterate on a single clip, keep one app running in a background shell (`$S/launch.sh`), run `node $S/scene.mjs` once, then `node $S/record.mjs <clip>` as often as needed.
5. **Review at reader size.** `$S/sheet.sh site/guides/<page>/<clip>@<v>.mp4 3 7` and look at the images. Read the frames at 560 px, not the full-size poster. Check the readability warnings in the record output.
6. **Wire it in** as a `<figure class="media"><video data-autoplay muted loop playsinline preload="metadata" width="1120" height="700" poster=… src=…>` with a `<figcaption><span>…</span><span class="ver">Plenum <version></span></figcaption>`. File names carry the version; `node --test scripts/public-claims.test.mjs` checks caption and file agree.
7. **Stop the demo app**: `pkill -f "user-data-dir=$PWD/tmp/shot/userdata"`.

## Direction: make it look like a person

**Cursor**
- Always move before acting: `r.click(q)` and `r.type(q, text)` glide the cursor there (0.6 s ease), pause, show the click ring, then click. Never click with `r.sel(q).click()` inside `run` — the cursor would teleport or not move at all.
- `r.to(q)` also moves the real pointer, so hover states (row highlight, button hover) show like they would for a person. Use it to *point at* something you want read before you click it.
- Point at what the viewer should look at, even if you don't click it (the lane you're about to open, the switch that just flipped).
- Typing runs at 85 ms per key. Keep typed strings short (a key name, a short URL); long values make dead air.

**Camera**
- The camera is where the cursor is working. Before every `r.click`/`r.type`, the target must already be in frame; if the next control is elsewhere, `r.focus` it first (or in the same beat) so cursor and camera arrive together. A viewer should never watch the cursor act off-screen or stare at a region the cursor has left.
- Frame the whole unit being acted on (the full form row, the full list row), not half of it — a cropped key name or label reads as a mistake.
- Feedback that lands far away (toasts bottom-right): wait for it, then `r.focus` it and `r.to` it together, so the cursor leads the eye there.
- Open on a **tight** frame of where the action starts (`frame`), not the whole window.
- After every click that opens something, `r.focus(...)` the new thing — or the new thing plus the control that opened it, so the eye can follow.
- Camera rects wider than ~1150 CSS px are unreadable in the column; `record.mjs` prints a warning. Fix it by framing less, not by ignoring it. Big containers (`.graph`, `.settings-body`, `.file-pane-body`) need `await r.part(q, w, h)` to frame just their top-left w×h.
- Pages that span the full width (Settings) won't crop well at 1700 px. Give the clip `size: [1180, 740]` so the window itself is smaller.
- Don't zoom past `MIN_CAM_W` (720); that's already ~1.5× app size.
- Toasts sit bottom-right. Focus `#toast` on its own, then come back; a union with the sidebar is the whole window.

**Timing**
- After `r.focus`, give the eye time before the next move: ~1.2–2.2 s for something to read (a dialog, a diff, a list), ~0.6–0.9 s for a glance.
- Wait on **state**, not time, for anything the app does (`waitForSelector`, `waitForFunction` on text), then add the reading pause. The recorder resamples frames, so idle waits cost nothing in file size but do cost viewer attention.
- 8–15 s per clip. Longer only when the step really takes that long (a stack starting). `hold` (default 1.6 s) is the end freeze before the loop restarts.
- One idea per clip: open → act → show the result. Don't chain features.

**Content**
- Pick data with substance: a commit whose diff has both additions and removals, a file with several authors for blame. Name them as constants (`MAIN_PICK`, `OAUTH_TIP`) so every clip uses the same story.
- Keep the lane terminal / run log out of frame and never show real paths. `record.mjs` hides `.recent-path` and the Secrets repo path; anything else that shows a path needs a real setting (e.g. `cloneDefaultPath: /Users/maya/Dev` in `setup.mjs`) or a selector added to that redaction style.
- No real secrets, emails, or customer names. Demo values only (`postgres://localhost/harbor`).

## Clip anatomy

```js
'git-diff-blame': {
  out: 'site/guides/git',                 // where the mp4 + poster go
  size: [1180, 740],                      // optional window size (default 1700×1068)
  async before(r) { /* off camera: reset state so every take starts the same */ },
  frame: async (r) => r.focus(await r.part('.changes', 380, 260)),   // opening shot
  async run(r) {                          // recorded
    await r.wait(700);
    await r.click('.changes [data-file="src/router.mjs"]');
    await r.page.waitForSelector('.file-pane-diff');
    await r.focus(await r.part('.file-pane-head', 1020, 56), await r.part('.file-pane-body', 1020, 300));
    await r.wait(2200);
  },
  async after(r) { /* off camera: close what you opened so the next clip starts clean */ },
  hold: 1600,                             // optional end freeze
},
```

Agent clips: `chat.mjs` draws a neutral chat window over the app (`open`, `type`, `send`, `say`, `tool`/`done`); `mcp.mjs` makes the real tool calls through `plenum mcp` with the demo HOME, so the board reacts on its own. Only the chat is drawn — never fake what Plenum does.

Helpers on `r`: `click(q)`, `type(q, text)`, `to(q | rect)`, `focus(...q | rect)`, `part(q, w, h)`, `box(q)`, `wait(ms)`, `sel(q)` (off-camera only), `page` (Playwright page).

`before` must make the take **repeatable**: close panes and sheets, reset files the clip writes (the secrets clip deletes the demo secrets store and `git checkout`s `lane.yaml`), and fail loudly if the state is wrong (`stacks-pick` throws if oauth is already running).

## Gotchas (all hit for real)

- **The app dies with its shell.** A `launch.sh &` inside a tool call ends when that call returns. Either run everything in one call (`record-all.sh`) or keep `launch.sh` in a dedicated background shell.
- **Never `browser.close()`** on the CDP connection — it quits Electron. Scripts end with `process.exit(0)` instead (without it Node hangs on the open socket after the mp4 is written).
- **Playwright selectors aren't CSS.** `:has-text()` works in `r.click`/`locator`, not in `document.querySelector` inside `page.evaluate`. Use `r.page.locator(q).first().evaluate(el => …)`.
- **Renderer prefs load at startup.** Changing prefs over IPC mid-session doesn't reach the open window; put demo prefs in `setup.mjs` and relaunch.
- **Secrets need a Keychain.** The demo runs with its own `HOME`; `setup.mjs` creates an unlocked `demo.keychain` there so the real login keychain is never touched.
- **The Start guide shows once per lane.** Clips that need it (`stacks-pick`) must run on a fresh demo (`--fresh`) before `scene.mjs` starts that lane.
- **Sticky prompts** (tour, "Use plenum from your terminal?") are dismissed by `tidy()` before recording; add new ones there.
- **Frame processing is slow** (one ffmpeg call per frame); a 15 s clip takes ~2 minutes after the take ends. Don't kill it — check `tmp/shot/rec/<clip>/cam` filling up.
- **Rebuild first.** `launch.sh` runs `npm run build`; UI changes not in `dist/` won't be in the clip.

## Current clips

| Page | Clip | Shows |
| --- | --- | --- |
| lanes | `new-lane`, `start-lane`, `finish-lane` | Create, start + services, finish |
| git | `git-clone` | New Tab → Clone → URL fills the destination |
| git | `git-graph` | Lane → its tip commit → changes; then a main commit |
| git | `git-diff-blame` | File → Diff, Blame, History |
| stacks | `stacks-pick` | First Start → guide → uncheck backend → shared backend starts |
| agents | `agents-chat` | A prompt in a drawn chat window → real `lane.create` / `lane.up` over MCP → the lane appears and starts |
| testing | `secrets-settings` | Secrets → add `DATABASE_URL` → Agents can read |
| testing | `lane-test` | Test on a running lane → "Tests passed" |
