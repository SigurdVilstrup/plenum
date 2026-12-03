# Feature plan: lane terminal

## Goal

Replace the read-only Run log drawer with a real terminal for each lane. **Start** opens a shell in the lane's worktree and runs the lane's `run` command in it, exactly as if the user had typed it. Users see full colour output, can type into it (answer prompts, Ctrl-C, re-run, run other commands), and **Stop** ends the whole session. Quitting Plenum stops every lane (intended; matches today's `stopAll`).

## User-visible behavior

- **Happy path**: Start on a lane → drawer opens on that lane's terminal → the shell's prompt appears with `npm run dev` typed and running. Output is live, coloured, interactive. Ctrl-C drops back to the shell prompt in the same worktree; the lane stays "running" (the session is alive) until Stop. Stop kills the shell and everything under it; the terminal shows a dim `[stopped]` line and keeps its scrollback until the next Start or Clear.
- **Switching lanes** in the drawer's lane picker swaps to that lane's session with its scrollback (kept in main, last ~256 KB per lane), so nothing is lost by closing/reopening the drawer.
- **Started outside the app** (`plenum up` CLI or MCP `lane.up` from an agent): unchanged detached runner + log file. The drawer shows that log in the same terminal view, input disabled, with the meta line saying "started outside Plenum · output only". Stop still works (pid registry).
- **Empty**: lane not running and no scrollback → terminal area shows the existing empty copy ("No output yet. Start the lane…").
- **Errors**: PTY fails to spawn (missing shell, native module failed to load) → toast with the message, and Start falls back to today's detached runner so lanes never become unstartable.
- **Keyboard**: when the terminal has focus, keys go to the shell. ⌘C copies a selection (else passes through), ⌘V pastes, ⌘K clears. Board shortcuts are not triggered while the terminal is focused. Esc is passed to the shell (doesn't close the drawer).

## Scope

| In | Out |
| --- | --- |
| PTY-backed run session for app-started lanes | Extra free-standing terminal tabs per lane |
| xterm.js view in the existing drawer (header/resize/picker/actions kept) | Terminal for the `test` command (stays one-shot, result in panel) |
| Plain-text tee of PTY output into the existing log file so `lane.status`/MCP/CLI keep reading logs | Sharing one live PTY with CLI/MCP processes |
| Fallback to detached runner when node-pty is unavailable | Linux packaging work beyond "build from source" |

## Touch list

- `package.json` — add `node-pty@1.1.0` (N-API prebuilds for darwin x64/arm64 + win; no electron-rebuild), `@xterm/xterm@6`, `@xterm/addon-fit`. `build.asarUnpack: ["node_modules/node-pty/**"]` so `pty.node` and macOS `spawn-helper` load and get signed.
- `electron/lane/supervisor.mjs` — split `up()` into `prepareUp()` (lane resolve, drift check, snapshots, render command, env) and the spawn. Export a `register(top, laneIndex, { pid, command, urls, owner })` used by both paths so the pid registry, `getProc`, `down`, `stopAll` keep working unchanged. `owner: 'pty'` recorded in local state only.
- `electron/lane/terminal.mjs` (new) — PTY sessions keyed by `procKey`:
  - `start(root, idx, opts)`: `prepareUp` → spawn user's `$SHELL -l -i` (Git Bash `bash -l -i` on Windows) via node-pty with lane `cwd`/`env` (+ `TERM=xterm-256color`), write `command + '\r'` as input, `register(...)`.
  - Keep raw output ring (≈256 KB) for replay; append ANSI-stripped, timestamped lines to `logPathFor()` (same format as log-tee).
  - `write(key, data)`, `resize(key, cols, rows)`, `attach(key)` → `{ buffer, live }`, `clear(key)`.
  - Emit `term.data {root, laneIndex, data}` / `term.exit` to all windows.
  - On exit: clear registry, write `[stopped]` / `[exited N]`.
- `electron/main.mjs` — `lane.up` → `terminal.start` (fallback `supervisor.up` on spawn failure); `lane.down` unchanged (`killGroup` on shell pid kills the PTY's group); new IPC `term.attach`, `term.write`, `term.resize`; `lane.clearLogs` also clears the ring. `stopAll` kills PTYs.
- `electron/preload.cjs` — allow `term.*` channels; `onTermData(cb)`, `onTermExit(cb)`.
- `app/main.js` — drawer body becomes an xterm host. One `Terminal` instance; on lane switch `reset()` + write attach buffer. Fit on drawer resize/window resize (ResizeObserver). Input → `term.write` only when the session is PTY-owned. Header polling stays for meta/actions only (body no longer re-rendered every 750 ms). Theme from design tokens; mono font from the app.
- `app/styles/*` — import xterm.css; size the host; remove old line styling that is no longer used.
- `scripts`/CSP — none (xterm needs only inline styles, already allowed).
- Tests — `electron/lane/terminal.test.mjs`: start runs command in lane cwd, output reaches log file without ANSI, `write` input reaches the shell, `down` kills session and child, `attach` replays buffer. Existing supervisor tests keep passing for the CLI path.

## Risks

- **Native module packaging**: node-pty in asar / signing / hardened runtime. Mitigate with `asarUnpack` and verify via `npm run release:check` (pack + launch) and an actual Start in the packaged app. Fallback runner keeps lanes usable if the module fails to load.
- **Shell startup noise / slow rc files**: input is buffered by the tty, so the command still runs after rc finishes. Acceptable.
- **Running semantics**: lane stays "running" after Ctrl-C while the shell lives. Board dot still means "session alive". Documented in the meta line (`shell` vs command).
- **Port clash** (vite 5173 strictPort) is a separate known issue; not solved here.
- **CLI/MCP path unchanged** — the agent contract (`lane.up/down/status` + logs) stays the same.

## Verify

- [ ] `npm test` incl. new terminal tests.
- [ ] In `npm run dev`: Start a lane → prompt + command visible, colours, typing works, Ctrl-C → prompt, Stop → `[stopped]`, board dot off; reopen drawer → scrollback replayed; switch lane picker.
- [ ] `plenum up` from CLI while app open → drawer shows read-only output.
- [ ] MCP `lane.status` still returns log lines for a PTY-started lane.
- [ ] `npm run release:check` passes; Start works in the packaged app.
- [ ] Quit app → no orphan dev processes.

## Review changes (UI / UX / tech)

- Keys: no ⌘K-clear (⌘K stays the palette). Global keydown returns early when focus is in the terminal unless ⌘ is held (so Ctrl-K/P/T/W and Esc reach the shell). Menu edit accelerators (⌘C/⌘V/⌘A) route to xterm when it has focus. Start does not focus the terminal.
- Drawer: xterm host is a persistent node; only the header re-renders. Title becomes **Terminal** (drawer, lane menu, palette, docs/icons.md). Empty/loading copy is an overlay, not text in scrollback. Skip fit when the host has no size.
- Theme: read tokens via getComputedStyle on theme change; define ANSI 16 from tokens; cursorBlink off under reduced motion.
- Running vs idle: meta line shows "shell idle" when the PTY's foreground process is the shell itself (Ctrl-C'd or crashed server). `exit` in the shell ends the session → "[exited N]", lane stopped, board refresh on `term.exit`.
- CLI/MCP-started lanes: keep polling `lane.logs` and append new lines into xterm (stdin disabled).
- node-pty: `dependencies`, lazy-loaded in try/catch (fallback to detached runner, toast once). `postinstall` chmod +x `spawn-helper` (1.1.0 ships it non-executable — confirmed `posix_spawnp failed`). `build.npmRebuild: false` (N-API prebuilds). asarUnpack only `node-pty/{lib,package.json,prebuilds/darwin-*}` on mac.
- Stop: SIGHUP the shell (interactive shells ignore SIGTERM — confirmed hang), then existing child walk.
- Windows: `bash -i` (no `-l`, per shell.mjs).
- Command written as `cd <quoted cwd> && <command>` so rc files that cd don't move it.
- IPC: batch `term.data` ~16 ms; `attach` returns a byte offset so replay and live chunks don't overlap.
- Tests use `/bin/sh -i` override; skip if node-pty doesn't load.

## Open questions

- None blocking.
