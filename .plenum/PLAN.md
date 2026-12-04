# Feature plan: Supervised shared services, path-keyed registry, stored port slots, schemes, readiness, and migration hooks

## Goal

Fix every blocker and gap preventing multi-lane parallel stacks (such as .NET Aspire + EF Core + DB containers alongside T3 Code worktrees) from running reliably under Plenum. Specifically:
1. Supervise `shared:` as an independent, repo-level long-running process with its own clean environment, readiness gate (`ready: [...]`), log/terminal, and UI controls—never chaining `shared && run` inside the first lane.
2. Key the run registry, logs, terminal sessions, and persistent `portSlot` allocation by canonical worktree path rather than mutable `git worktree list` index, preventing slot collisions (e.g., unprepared worktrees vs prepared lanes) and index-shift corruption when worktrees are added or removed.
3. Check that a lane's ports are free before spawning (`PORT_IN_USE`), support per-port URL schemes (`http`, `https`, `none`/non-browsable) in `ports.expose`, expose lane readiness (`starting` vs `ready` + optional `ready:` gate and `--wait`), and support command-based migration drift/apply hooks (`data.pending` / `data.apply`).

## User-visible behavior

- **Happy path (Shared DB + multi-lane Aspire/web stack):**
  - `.plenum/lane.yaml` supports:
    ```yaml
    shared:
      run: "pnpm nx run aspire-apphost:start --profile=db"
      ready: [1338, 1433, 5432, 10000]
      # optional env: { ... } (never receives lane env.set or slot vars)
      # optional timeout: 120000
    ```
    as well as the legacy string form `shared: "docker compose up -d"`.
  - When the user (or `lane.up`) starts any lane:
    1. Ports for that lane's stored slot are verified free (`127.0.0.1` and `::1`, ignoring `EADDRNOTAVAIL`/`EAFNOSUPPORT`).
    2. If `shared` is configured (`sharedUp` under a per-repo serialized lock + single-flight promise):
       - If `shared.ready` is configured and all probes already pass (e.g., DBs started outside Plenum), Plenum skips spawning `shared` and surfaces `shared` status as `external` / `ready`.
       - Otherwise, if Plenum's `shared` process is already alive, Plenum waits on the shared readiness promise instead of spawning a second instance.
       - Otherwise, Plenum spawns `shared.run` in the primary checkout (`top`) via `log-tee` with a clean environment (`{ ...process.env, ...(shared.env || {}) }`, never lane `env.set` / `PLENUM_LANE` / `PLENUM_OFFSET`), supervised under `reg.shared` and `<rootHash>-shared.log`.
       - If `shared` has `ready:` probes, Plenum waits until all probes pass (failing immediately if `shared` exits non-zero, or continuing to poll `ready` if `shared` exits `0` like `docker compose up -d`). If `shared` is a legacy string without `ready:`, Plenum waits for it to exit `0` (and fails if it exits non-zero).
    3. Drift check runs (using lane `cwd` and lane `env`, *after* `shared` is ready): if `data.pending` is configured, Plenum executes it (`exit 0` + empty stdout = clean; `exit 0` + non-empty stdout lines = pending migration list; non-zero = error with full stderr); otherwise falls back to comparing `data.migrations` filenames against `.plenum/applied-migrations`.
    4. Snapshot seeds (if any) run, then the lane's `run` starts in its own worktree with its own slot env.
  - Stopping a lane (`Stop` / `lane.down`) stops only that lane; `shared` keeps running for other lanes.
  - Adding or removing worktrees (including unprepared T3 Code worktrees) never shifts existing lanes' port slots or corrupts running PIDs, logs, or terminals. Unprepared plain worktrees have `portSlot: null` on the board (no ports/URLs) so they never collide with prepared lanes; calling `up`/`test` directly on an unprepared worktree allocates a fresh non-colliding slot first.
  - **Shared row in Lanes sidebar (constrained 260px layout per `docs/design.md`):**
    - When `manifest.shared` is configured, a compact, **non-selectable** `.lane-row.shared-row` appears inside the Lanes section (excluded from `laneCount`, no `.lane-run` expansion, never alters `selectedLane` or the main graph).
    - Filter (`branchFilter`): stays visible when filter is empty or matches `"shared"` or the `shared.run` command.
    - Controls fit on one line without crowding: `database` mark (`.mark.running` green ring when `ready`, amber `.mark.starting` when `starting`, info/external state when `external`) + `Shared` label + compact status text (`Ready` / `Starting…` / `External` / `Stopped`) + two compact icon buttons: **Start/Stop** toggle (`play` / `stop`; Stop disabled with tooltip `"Started outside Plenum — manage externally"` when `External`) and **Terminal** (`terminal-window`). Right-click context menu on the Shared row offers **Restart** (`arrows-clockwise`, added to `docs/icons.md`), Start/Stop, and Open Terminal.
  - **Terminal drawer for `'shared'`:**
    - `Shared` appears in the Terminal drawer's `<select>` dropdown alongside runnable lanes (matched by canonical `lanePath === 'shared'`, never `Number('shared')`).
    - When `'shared'` is selected, `runLogActsHTML` renders Shared-specific controls only (Start/Stop toggle, Restart, Clear, Close — never Test, Services, or Repair).
    - `.run-log-meta` shows status (`Stopped` / `Starting…` / `Ready` / `External`) with `.dot.warn` (amber) for `starting`, `.dot.on` for `ready`/`external`, and intentional `.run-term-empty` guidance when `stopped` or `external`.
    - Live log tailing streams `<rootHash>-shared.log`; stopping `shared` or startup timeout never auto-closes the drawer so users can immediately inspect failures.
  - **Live UI updates (`Starting…` → `Ready` and `Shared` transitions):**
    - Supervisor emits status-change events when `shared` starts/becomes ready/exits or a lane transitions `starting` → `ready` / `failed`. `electron/main.mjs` pushes `'lane.changed'` / `'repo.changed'` to the renderer (and throttled refresh updates the board + Terminal drawer without blocking `loadBoard`).
    - In `loadBoard`, fast cached TCP-only check (no blocking shell commands or slow HTTP) detects externally-started `shared` ports when `shared.ready` contains numeric ports, keeping board loads non-blocking.
  - **Lane readiness (`starting` vs `ready`) without wrapping `.lane-run`:**
    - Optional `ready:` on a lane in `.plenum/lane.yaml` (`[5155, 5101]`, URLs, or probe command, templated with `{port.*}`, `{offset}`, `{lane}`).
    - `.lane-run` stays single-line at `min-height: 42px` per `docs/design.md` (no inline text badge added to `.lane-run`). Instead, `.mark.running` uses an amber ring (`.mark.starting`, distinct color + tooltip, respecting `prefers-reduced-motion`) while `state === 'starting'`, switching to the green `--success` ring when `state === 'ready'`. Explicit `Starting…` / `Ready` text appears in the Terminal drawer `.run-log-meta` and in `runUp` toast (`"Starting <lane>…"` vs `"Started <lane>"`).
    - In interactive PTY `startSession`, wrap the typed command to emit an invisible OSC exit marker (`\033]777;plenum-exit;<code>\007`, stripped from logs/screen) when the foreground command finishes so background readiness monitors and `--wait` fail fast if the command crashes before `ready` passes.
    - `lane.up` (MCP + CLI `--wait`) accepts optional `wait: true` to block until lane readiness passes (or command exits).
  - **Per-port scheme & non-browsable ports:**
    - `ports.expose` entries accept `number` (default `http`, `link: true`) or `{ port, scheme, link }` (`scheme: 'http' | 'https' | 'none'`, `link: boolean`).
    - `resolveUrls` generates URLs using `${scheme}://127.0.0.1:${port}` only when `link !== false && scheme !== 'none'`.
    - `openServicesMenu`: when `lane.urls` is empty but `lane.hasPorts` is true, displays `"No browsable URLs"` and routes `"Edit ports in Settings…"` to `openSettings('lane')` (not `openLaneSetup()`).
  - **Command palette (`⌘K`):**
    - Add `Shared: Start`, `Shared: Stop`, `Shared: Restart`, and `Shared: Show terminal` when `state.board?.shared?.configured`.
- **Empty / first-run:**
  - Repos without `shared:` show no Shared row in Lanes and no Shared palette items.
  - Legacy `shared: "docker compose up -d"` string manifests run once in `top` with clean env and wait for exit `0` (not chained with `&&` inside lane `run`).
  - Existing v1 registries on disk migrate gracefully without crashing.
- **Errors / conflicts:**
  - `PORT_IN_USE`: `electron/main.mjs` catches `e.code === 'PORT_IN_USE'` and returns `{ portInUse: true, conflicts, isPrimary, message }` (preventing a generic error toast behind the sheet). For non-primary lanes, `openPortInUseSheet` offers **Reassign free slot & Start** (calls `lane.reassignSlot` then `runUp`), **Retry**, and **Cancel**. For Protected (`lane.isPrimary`, slot `0`), slot reassignment is omitted; the sheet offers **Edit ports in Lane settings…**, **Retry**, and **Cancel**.
  - `DRIFT` & `data.pending` / `data.apply`: `lane.up` returns `{ drift: true, pending, canApply }` or `{ driftError: true, message }` on `data.pending` non-zero exit (rendering full multi-line stderr in a sheet rather than truncating to a 1-line toast). In `openDriftSheet`, when `canApply` is true, **Apply migrations & Start** is checked by default; submitting keeps the sheet open with a busy state while running `lane.applyMigrations` and shows full stderr inline on failure. `"Switch service to snapshot"` opens `openSettings('lane')`.
  - `shared` failure/timeout during `lane.up`: surfaces full error + an action button to **Open Shared terminal**.

## Scope

| In | Out |
| --- | --- |
| Supervised `shared` (`run`, `ready`, `env`, `timeout`) + clean string `shared` | Multi-shared-process DAG / arbitrary compose service discovery |
| Path-keyed run registry, logs, PTY `Session` (`lanePath` / `'shared'`), stored `portSlot` + repo mutex | Changing `.plenum/lane.yaml` `version: 1` |
| Pre-start port-free check (`PORT_IN_USE`) + `lane.reassignSlot` (non-primary only) | Killing external OS processes on occupied ports |
| Per-port `scheme` (`http`, `https`, `none`) and `link: false` on `ports.expose` | Custom hostnames beyond `127.0.0.1` |
| Readiness probes (`ports`, `http(s)://`, shell command) for `shared` and lane `ready` + `--wait` | Log-regex readiness parsers |
| `data.pending` & `data.apply` command hooks + inline Drift sheet Apply | Bundled EF Core CLI or DB credential UI |
| Non-selectable Shared row, Terminal drawer `'shared'`, palette commands, Settings → Lane fields, CLI `shared` | Adding new MCP tool names (keep exact 7 MCP tools; enrich `lane.up` & `lane.status`) |

## Touch list

- `electron/lane/manifest.mjs` — Extend `parseYaml` for inline arrays (`[1338, 1433]`), normalize/dump `shared` (string or `{ run, ready, env, timeout }`), `ready`, `ports.expose` (`number | { port, scheme, link }`), `data.pending`, `data.apply`; add `resolveUrls` and `resolvePortSpecs` while keeping `resolvePorts` returning `{ [name]: number }`.
- `electron/lane/probes.mjs` (new) — `isPortFree` / `assertPortsFree` (`127.0.0.1` + `::1`), `checkTcp`, `checkHttp` (`rejectUnauthorized: false` fallback for local dev certs), `checkCommand`, `checkAllReady`, `waitForReady`.
- `electron/lane/drift.mjs` — Run `data.pending` command in `laneRoot` with lane `env` (`exit 0` stdout lines = pending, non-zero throws full stderr) and `applyMigrations` for `data.apply`, keeping `data.migrations` + `.plenum/applied-migrations` intact.
- `electron/lane/status.mjs` — Use `resolveUrls`, return `ports: {}` / `urls: {}` when `portSlot == null`, expose `hasPorts`, `portSlot`, `ready`, and `state` (`'stopped' | 'starting' | 'ready'`).
- `electron/lane/supervisor.mjs` —
  - Canonicalize paths via `realpathSync.native`; per-repo async mutex + file lock around registry read-modify-write and slot allocation.
  - Path-keyed registry (`lanes`, `slots`, `shared`), `lastTests`, `inflightTests`, and log files (keeping synchronous `logPathFor(root, laneIndex)` compatibility).
  - Persistent `ensurePortSlot`, `releasePortSlot`, `allocateFreeSlot`, `reassignSlot` (guarding against `offset <= 0` or empty `expose` and skipping occupied ports on fresh allocation).
  - Independent `sharedUp`, `sharedDown`, `sharedRestart`, `sharedStatus`, `readSharedLogs`, `clearSharedLogs`, `applyLaneMigrations`, and single-flight `inflightShared`.
  - Background readiness monitor (`monitorLaneReadiness`, `monitorSharedReadiness`) with status-change emitter (`setStatusListener`).
  - `prepareUp` / `up`: port-free check → `sharedUp` (when configured) → drift check → snapshot → spawn `run` (awaiting lane `ready` when `wait: true`).
- `electron/lane/terminal.mjs` — Canonicalize `root` (`realpathSync.native`), track `lanePath` (canonical path or `'shared'`) on `Session`, emit `{ root, lanePath, laneIndex }`, destroy by session key in `destroyAll()`, and emit/parse invisible OSC exit marker (`\033]777;plenum-exit;<code>\007`) so command exit is observed without closing the interactive shell.
- `electron/git/board.mjs` & `electron/git/ops.mjs` —
  - Persistent path-keyed `portSlot` (`0` for primary, stored slot for prepared lanes, `null` for unprepared worktrees); prune dead paths.
  - `createLane` & `repairLane` allocate and persist `portSlot` before `setup` (and `createLane` releases the slot on rollback).
  - `loadBoard` includes `board.shared` and each lane's `portSlot`, `ready`, `state`, `hasPorts`.
- `electron/main.mjs` & `electron/preload.cjs` — Add IPC handlers for `shared.up`, `shared.down`, `shared.restart`, `shared.status`, `shared.logs`, `shared.clearLogs`, `lane.applyMigrations`, `lane.reassignSlot`; update `lane.up` for `PORT_IN_USE` (`canReassign: !isPrimary && offset > 0`) / `DRIFT` (`canApply`) / `driftError` / `sharedError`; capture `lane.path` before `ops.removeLane` in `lane.remove` & `finishLane` so `terminal.destroy` and `releasePortSlot` target the removed canonical path rather than shifted index; wire `supervisor.setStatusListener` to emit `repo.changed` to the renderer; support `'shared'` and canonical path targets in `term.*` and `lane.logs`/`lane.clearLogs`.
- `electron/mcp/server.mjs` & `bin/plenum.mjs` — Support `wait` on `lane.up`; add `plenum shared up|down|status|logs` and `plenum up --wait`; print `shared`, `portSlot`, and `state` in `plenum status`.
- `app/main.js`, `app/styles/mock.css`, `app/styles/app.css`, `docs/icons.md` —
  - Non-selectable Shared row under Lanes (260px fit, Start/Stop toggle + Terminal button + Restart context menu), `docs/icons.md` updated for `arrows-clockwise` Restart shared.
  - Terminal drawer `'shared'` support (Actions: Start/Stop, Restart, Clear, Close; `.dot.warn` amber dot; intentional empty copy).
  - `.mark.starting` amber ring on lanes starting up; `.lane-run` kept single-line; `runUp` toast `"Starting <lane>…"`; `PORT_IN_USE` & Drift sheets with full multi-line stderr handling; `openServicesMenu` `"No browsable URLs"`; Settings → Lane form fields for `shared.{run,ready,env}`, lane `ready`, per-port `scheme`, `data.{pending,apply}`; `⌘K` Shared palette commands.
- `electron/lane/*.test.mjs`, `electron/git/board.test.mjs`, `bin/plenum.test.mjs` — Tests for all new behaviors and edge cases.

## Risks

- **Regressions:**
  - Existing tests (`board.test.mjs`, `supervisor.test.mjs`, `manifest.test.mjs`, `status.test.mjs`, `mcp/server.test.mjs`) must stay green (`supervisor.test.mjs:556` `shared: exit 1` updated to assert `supervisor.up` rejects cleanly when `shared` exits 1).
- **Lane / protected assumptions:**
  - Protected (index 0) always keeps slot `0`; `shared` always runs in Protected (`top`) with clean env, never inheriting lane slot env.
  - Removing a worktree only prunes its own `slots[path]` entry and never shifts other lanes.
- **MCP / CLI surface:**
  - Exact 7 MCP tool names in `TOOLS` preserved (`server.test.mjs`); `force: true` and `settings.run === false` gates unchanged.

## Verify

- [ ] Manual UI walk in running Electron app (Lanes panel with Shared row, Terminal drawer on Shared + Lane, Services menu with https + omitted reserved port, Drift sheet Apply, Settings → Lane round-trip)
- [ ] `npm test` and `node .agents/skills/plenum-dev/scripts/feature-check.mjs 2`
- [ ] UX edge cases: external DB already listening skips `shared`, concurrent two-lane start spawns `shared` once, stopping lane 1 leaves `shared` and lane 2 running, adding/removing worktrees preserves running lane PID/log/ports, occupied port refuses start clearly
- [ ] Technical review notes resolved

## Open questions

- None; defaults preserve full backward compatibility with `version: 1` manifests.
