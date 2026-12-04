# Feature plan: lane-setup-and-terminals

## Goal

Fix the lane setup wizard, Lane settings UI, setup streaming, terminal lifecycle (stop/destroy, selection contrast, clickable links), port-slot stability across failed/unprepared worktrees, and shared DB startup in one cohesive pass.

## User-visible behavior

### 1. Setup & Lane settings UI fixes
- **Stop auto-proposing `VITE_API_URL` for non-Vite repos (`doctor.mjs`, `port-scour.mjs`, `agent-prompt.mjs`, `app/main.js`):**
  - Detect Vite via `isViteRepo(root, hits)` (checks `vite` in `package.json` dependencies/devDependencies, `vite.config.*`, or `VITE_` in hits / `.env*`). Pass `{ isVite }` synchronously to `wiringChecks(manifest, hits, { isVite })`.
  - Only propose `VITE_API_URL` when `isVite` is true; otherwise omit Vite-specific wires in `doctor()` / `wiringChecks()`, keep `agent-prompt.mjs` example matched to the stack (`API_URL` when non-Vite), and use neutral `API_URL` placeholder in `app/main.js` Settings → Lane and Setup wizard step 3.
- **Fix `"No open port hits"` word-by-word line wrapping (`app/main.js`, `app/styles/mock.css`):**
  - Add `${iconHTML('check-circle')}` in column 1 of `<div class="list-row compact">` (`No open port hits`) and set `min-width: 0` on `.list-row.compact .name`.
- **Larger Agent prompt view (`app/styles/mock.css`):**
  - Set `max-height: none; min-height: 0;` on `.setup .setup-agent-prompt` so `.settings-body` scrolls as one page and users see the whole prompt.
- **Give Lane settings inputs full available space (`app/styles/mock.css`):**
  - Replace `.settings-body.lane .list-row > .input { width: 420px; }` with `.settings-body.lane .list-row:has(> .input)` spanning the unused middle column (`grid-template-columns: 20px 160px minmax(0, 1fr) auto;`, `.detail:empty { display: none; }`, `> .input { width: 100%; min-width: 0; }`), keeping numeric `[data-lane-field="offset"]` compact (`width: 120px; min-width: 0;`).

### 2. Stream lane `setup` live in the inline terminal
- `lane.create` and `lane.repair` (`electron/git/ops.mjs`, `electron/main.mjs`) accept an optional `runSetup` hook and pass `{ phase: 'Running setup…', laneIndex, label }` in `onProgress`.
- `terminal.runSetup(top, laneIndex, { cwd, env, command, shellPath, onReady })`:
  - Spawns an interactive login PTY session (`mode: 'setup'`), registers it synchronously in `sessions` before calling `onReady()` (so `Running setup…` never races ahead of `term.attach`), and executes `cd ${shQuote(cwd)} && ( ${command}\n ); exit $?\r` so the PTY returns the command's exact exit code while supporting interactive prompts (e.g. `az login`) and ANSI colors.
  - Falls back to child-process `runSetup` when `node-pty` is unavailable (`NO_PTY`) or invoked via CLI/MCP.
- In `app/main.js`:
  - On `op.progress` with `Running setup…` and `laneIndex != null`, open the terminal drawer in setup mode (`openRunLog(laneIndex, { setupLabel, setupActive: true })`).
  - `runLogLaneOptions` / `paintRunLog` renders the setup label in the header even before `state.board.lanes` includes the new lane, treats `tstat?.live` as active (green dot + `running setup`), and on setup failure keeps the replay output visible in the drawer (`Setup failed` state, hiding Start/Test/Clear actions for rolled-back lanes). On setup success, transitions smoothly to the newly created lane's header (with Start button ready).

### 3. Reliable process shutdown & terminal destruction on Stop / Remove / Finish
- **Full descendant & process-group termination (`electron/lane/supervisor.mjs`):**
  - Before signalling `pid`, snapshot all descendant PIDs and their PGIDs via `ps -eo pid=,ppid=,pgid=` (excluding `<= 1`, `process.pid`, and Plenum's own PGID; `taskkill /T /F` on Windows).
  - Send `SIGTERM` to collected PGIDs/PIDs (and `SIGHUP` to the shell when `hup: true`), and wait until **all** collected PIDs exit (not short-circuiting on `child.once('exit')`), escalating to `SIGKILL` after 5s.
- **Destroy terminal on Stop / Remove / Finish (`electron/lane/terminal.mjs`, `electron/main.mjs`, `app/main.js`):**
  - Attach `quietTimer` and `giveUpTimer` onto `Session`, guard `session.log.end()`, and add `terminal.destroy(root, laneIndex)` (kills live PTY, clears timers, removes from `sessions`, emits `term.exit` with `destroyed: true`) plus `terminal.destroyAll()` for `app.on('will-quit')`.
  - Call `terminal.markStopping` → `supervisor.down` → `terminal.destroy` on `lane.down`, `terminal.destroy` after successful `ops.removeLane` in `lane.remove`, and `terminal.markStopping` / `terminal.destroy` around `lane.finish`.
  - In `app/main.js`: on `term.exit` with `destroyed: true` or when `lane.down` finishes for the lane shown in the drawer, reset `laneTerm`, clear `termView`, and close the terminal drawer (natural crash exits keep output open for inspection).

### 4. Prevent port / slot over-incrementing
- Unify worktree parsing (`listWorktrees` in `board.mjs`, used by `board.mjs`, `supervisor.mjs`, `ops.mjs`) so `prunable` / missing-dir worktrees are filtered consistently.
- In `createLane` failure rollback, kill any setup descendants first, remove the worktree, and run `git worktree prune` if removal falls back.
- Compute `portSlot` via shared `resolvePortSlot(trees, manifest, laneIndex, { includeIndex })`: Protected (`0`) stays `0`, prepared non-primary lanes count sequentially (`1, 2, 3, …`) ignoring unprepared plain worktrees (never returning `0` for non-primary).
- In `laneStatus`, when `proc?.running` is true, prefer `proc.urls` (the actual ports the process started with) so preparing an older worktree doesn't shift a running lane's displayed URLs.

### 5. Shared DB / services startup command on first running lane
- Add top-level optional `shared` command to `.plenum/lane.yaml` v1 (`manifest.mjs` parse/dump/normalize, plus `manifestToDraft`, `draftToWritePayload`, `loadSetup`, `draftToYaml` in `app/main.js`).
- Surface `shared` in Settings → Lane under **Commands** (`database` icon, `Optional — Before first Start`, placeholder `docker compose up -d`) and Setup wizard step 1 (`Start command`).
- In `prepareUp` (`supervisor.mjs`): check `hasOtherRunningLane(top, laneIndex)` verifying `alive(entry.pid)` on `readReg(top)`. When `manifest.shared` is set and no other lane is running, template `shared` with lane `0` context and run `cd <top> && ( <sharedCmd>\n ) && cd <cwd> && ( <runCmd>\n )`.

### 6. Terminal selection clarity & clickable links in system browser
- In `app/lib/lane-term.js`: convert CSS Color 4 `color(srgb r g b / a)` and `<canvas>` 2D colors in `resolveColor()` to `rgb(...)` / `rgba(...)` strings xterm v6 parses, and set `selectionBackground` (42% primary mix) and `selectionInactiveBackground` (24% primary mix) for crisp selection in light and dark themes.
- Wire `term.options.linkHandler = { activate: (_e, uri) => safeOpen(uri) }` for OSC 8 links AND `term.registerLinkProvider(...)` for plain-text `http(s)://` URLs (trimming unbalanced trailing punctuation `.`, `,`, `:`, `;`, `)`, `]`, `'`, `"`), opening via `invoke('os.openExternal', url)`.

## Scope

| In | Out |
| --- | --- |
| Setup wizard `VITE_API_URL`, line-break, prompt height, and Lane settings input width fixes | Rewriting `.plenum/lane.yaml` YAML parser beyond adding `shared` |
| Streaming `setup` in inline terminal (`lane.create` & `lane.repair`) | Changing CLI `plenum create` non-TTY output format |
| Full process-tree stop + `terminal.destroy` on `lane.down`, `lane.remove`, `lane.finish` | Changing detached CLI `log-tee` behavior when stopped on crash |
| Prepared-lane `portSlot` allocation + `prunable` worktree filtering | Dynamic port probing/rewriting of `.plenum/lane.yaml` |
| `shared` first-lane DB startup command in `lane.yaml`, UI, and `prepareUp` | Auto-teardown of shared DBs on last-lane stop |
| `lane-term.js` `rgba()` color resolution, selection contrast, and system browser link opening | Adding external npm deps (`registerLinkProvider` works natively in `@xterm/xterm` v6) |

## Touch list

- `electron/lane/manifest.mjs` & `electron/lane/manifest.test.mjs`
- `electron/lane/doctor.mjs`, `electron/lane/port-scour.mjs`, `electron/lane/agent-prompt.mjs` (+ tests)
- `electron/lane/status.mjs` & `electron/lane/status.test.mjs`
- `electron/lane/supervisor.mjs` & `electron/lane/supervisor.test.mjs`
- `electron/lane/terminal.mjs` & `electron/lane/terminal.test.mjs`
- `electron/git/board.mjs` & `electron/git/board.test.mjs`
- `electron/git/ops.mjs` & `electron/git/ops.test.mjs`
- `electron/main.mjs`
- `app/lib/lane-term.js` (+ `app/lib/lane-term.test.mjs`)
- `app/main.js`
- `app/styles/mock.css`

## Verify

- [ ] `npm test` passes with unit tests for `shared` manifest, Vite-gated `VITE_API_URL`, descendant `killGroup`, `terminal.destroy`, `terminal.runSetup`, `portSlot` with unprepared/prunable worktrees, and `lane-term.js` color/link helpers.
- [ ] `node .agents/skills/plenum-dev/scripts/feature-check.mjs 2` passes.
- [ ] Visual pass in `npm run dev` on `tmp/smoke-repo` (light and dark themes).
