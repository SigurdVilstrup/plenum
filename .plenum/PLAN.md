# Feature plan: lane-wiring-ergonomics

## Goal

Address real-world multi-service lane-wiring findings end-to-end across manifest parsing/saving, env/template ergonomics, port & origin auditing, doctor framework detection and agent prompt guidance, Start pre-flight diagnostics, CLI utilities (`verify`, `ports`, `origins`, `repair`), MCP tools, and UI form/setup alignment. Keep everything backward-compatible with existing `.plenum/lane.yaml` files and non-Plenum workflows.

## User-visible behavior

### 1. Manifest, template, and env ergonomics
- **Recipe-level host & slot cap:** `ports.host` (or `urls.host` alias; default `localhost`) sets the default host for all exposed ports unless overridden per port (`ports.expose.<name>.host`). `ports.slots` (optional positive integer) caps the number of assignable slots (`0 .. slots - 1`) and throws a clear error when full instead of spilling past external OAuth allowlists.
- **Auto-exported env vars:** Every lane run, test, and setup command automatically receives `PLENUM_PORT_<NAME>` and `PLENUM_URL_<NAME>` (for non-`none` schemes) for every entry in `ports.expose`, plus `PLENUM_SLOTS` when `ports.slots` is configured (in addition to `PLENUM_LANE` and `PLENUM_OFFSET`). `env.set` overrides or renames as needed. `shared` strips all `PLENUM_*` lane variables so it runs clean.
- **Template helpers:** `renderTemplate` adds `{url.<name>}` (`scheme://host:port`) and `{ports.<name>.all}` / `{urls.<name>.all}` (comma-separated across `0 .. (slots ?? 10) - 1`).
- **Comment- & indent-preserving saves:** Saving from Settings → Lane (`writeManifest`) patches `.plenum/lane.yaml` in place when it already exists, preserving `#` comments, trailing inline comments, line endings (`\r\n` vs `\n`), and existing indentation (e.g. 2- or 4-space Prettier), rather than wiping comments via `dumpManifest`. Settings → Lane copy clarifies that Save preserves comments while Re-run setup replaces the file.
- **Optional `prereq:` key:** One-time per-machine prerequisite command stored by repo + command hash in `~/.plenum/run/<repoHash>.json` (`prereqsDone`); runs before `setup` on `createLane` / `repairLane` only if not yet completed on this machine. Shown in Settings → Lane next to `setup`.

### 2. Doctor, port scour, origin audit, and `agentPrompt`
- **Git-aware, complete port scour:** Uses `git ls-files -z --cached --others --exclude-standard` (with fs-walk fallback outside git repos), raises default scan caps (`maxFiles: 5000`, `maxHits: 250`), reports truncation explicitly in `findings` and `scanStats` when capped, and detects `port: <N>`, `.WithHttpEndpoint(...)` / `withHttpEndpoint(...)`, and URLs with ports (`http(s)://...:<port>`).
- **Origin / allowlist audit:** Scans for `WithOrigins`, `SetIsOriginAllowed`, `Access-Control-Allow-Origin`, `redirectUris` / `redirect_uri`, `allowedOrigins`, and auth client configs, surfacing `origins` hits in `doctor` and `agentPrompt`.
- **Framework & runner detection:**
  - Detects Nx (`nx.json` + project `start`/`serve`/`dev` targets) and Aspire (`apphost.mts`, `*.AppHost.csproj`, `aspire.config.json`) so `doctor` proposes a concrete `run` command and `shared` hint when possible.
  - Detects static-bundle frontends (`angular.json`, `ionic.config.json` / `gulpfile.js`, Vite without `server.proxy`, Webpack/CRA static builds) and includes their wiring recipe (`plenum ports --write`) in `agentPrompt`.
- **Alignment with `ce28c80` (`localhost` & object `ports.expose`):**
  - `doctor.mjs` (`namePorts`), `port-scour.mjs`, `agent-prompt.mjs`, and the Setup wizard (`app/main.js` `draftToYaml` & placeholder) use `localhost` instead of `127.0.0.1` and emit object-form `ports.expose` (`{ port, kind }`) so proposed ports are actually visible in the Services menu.
  - `agent-prompt.mjs` handles object `ports.expose` entries without `NaN`, documents `shared: { run, ready, stop }`, `ready` / `data.pending` / `data.apply`, `PLENUM_PORT_*` / `PLENUM_URL_*`, `ports.slots`, static frontends, origin allowlists, and `plenum verify`.
- **`doctor` diff mode:** When `.plenum/lane.yaml` exists on disk, `doctor` returns `diff` (`missingExpose`, `unusedExpose`, `missingEnv`, `summary`) comparing existing vs proposed.

### 3. Start pre-flight, unprepared worktrees, and fast-fail diagnostics
- **Unprepared worktrees:** `laneStatus` reports `runnable: false` when `prepared === false` (non-primary worktree without stamp/`env.copy`). `prepareUp` refuses to start an unprepared non-primary worktree unless prepared (or `force: true`), pointing the user to Open as lane / Repair.
- **Pre-flight recipe/branch mismatch check:** When a non-primary worktree has its own `.plenum/lane.yaml` that differs from Protected's `run` or `ports.expose` keys (or lacks `.plenum/lane.yaml` present on Protected), `prepareUp` attaches a `warnings` array (e.g. `recipe-mismatch`) surfaced in CLI/MCP `up` output and UI toast/banner without breaking valid overrides.
- **Fast-fail log tail:** When a lane fails during startup (`waitUntilLaneReady` or `startReadinessMonitor`), attach the last 12 lines of the lane log to the thrown error and persist `error` in the registry `lanes[wtPath]` while marked `failed`.

### 4. CLI additions (`bin/plenum.mjs` & `man/plenum.1`)
- **`plenum verify [--lanes 0,1] [--timeout <sec>] [--json] [path]`**: Verifies slot port uniqueness and availability, starts `shared` and waits for `shared.ready`, starts each requested lane with `--wait`, inspects listening ports per lane process tree (via `lsof` where available), reports `exposedNotListening` and `listeningNotExposed`, stops only the lanes it started in `finally`, and exits non-zero on failure.
- **`plenum ports [lane] [--write <file>] [--format js|json|env] [--var <name>] [--json] [path]`**: Resolves ports/URLs for a lane (default `0`), or writes an idempotent file (only rewriting when content changes so lane 0 stays clean in git).
- **`plenum origins [--slots N] [--format text|json|csv|entra] [--json] [path]`**: Prints all slot URLs across `0 .. (N-1)` for OAuth/Entra/CORS registration.

### 5. MCP server upgrades (`electron/mcp/server.mjs` & `electron/agents/gate.mjs`)
- **`lane.status`**: Defaults to compact summary (`lanes` with `{ index, name, branch, path, isPrimary, prepared, runnable, readiness, dirty, ahead, behind, portSlot, ports, urls, running, ready, state, pid, error }`, plus `shared` and `manifestSummary`); passes `detail: true` for full `loadBoard()`.
- **`lane.logs` & `shared.logs`**: Tail N lines (default 200, max 1000) safely via `readLogs` / `readSharedLogs`.
- **`shared.status`, `shared.up`, `shared.down`**: Expose `sharedStatus`, `sharedUp`, `sharedDown` via MCP (respecting `settings.run` for `shared.up`/`shared.down`).
- **`manifest.reference`**: Return structured schema/documentation for the installed `.plenum/lane.yaml` contract (`version: 1`, all keys, template vars, auto-exported env vars, YAML subset rules).

### 6. Default lanes folder note (UI / Prefs)
- Keep existing `.worktrees` default behavior safe for existing repos/tests, OR check if changing `defaultLanesFolder` breaks tests — wait: `AGENTS.md` / existing tests assume `.worktrees` in many places; instead, ensure `port-scour.mjs` explicitly skips any `lanesFolder` / `.worktrees` / linked worktree directories so local worktree checkouts are never scanned as repo source! And in `app/main.js` Settings description, note that an external folder (e.g. `../<repo>-lanes`) avoids build-tool/Nx workspace globs scanning nested worktrees.

## Scope

| In | Out |
| --- | --- |
| All items in sections 1–6 above | External cloud/Entra mutations (`az ad app update` — read-only requirements list only) |
| Unit & integration tests for every new module/command/MCP tool | Full third-party YAML 1.2 spec (anchors/flow maps — document subset instead) |
| UI updates for `prereq`, `ports.slots`, `ports.host`, comment-preserving save copy, setup wizard `localhost` + object expose, `laneStatus` `runnable: false` | Major redesign of board/graph chrome |

## Touch list

- `app/main.js` — `prereq`, `ports.slots`, `ports.host` in Settings → Lane; updated comment-preserving save hint; Setup wizard `draftToYaml` object expose & `localhost` placeholder; `defaultLanesFolder` hint; `up` warning toast if `recipeMismatch`.
- `electron/lane/manifest.mjs` — `ports.host` / `urls.host`, `ports.slots`, `prereq`, `buildLaneEnv`, `{url.*}` & `{ports.*.all}` / `{urls.*.all}` in `renderTemplate`, `patchManifestYaml`, `manifestReference`.
- `electron/lane/port-scour.mjs` — `git ls-files` scan + fallback, `scourPortScan` truncation metadata, `port:` / `withHttpEndpoint` / URL patterns, `scourOrigins`, `localhost` in `wiringChecks`.
- `electron/lane/doctor.mjs` — `diff` mode, Nx/Aspire/compose/static-frontend detection, `origins`, `localhost` + object `namePorts` (`{ port, kind }`), `writeManifest` using `patchManifestYaml`.
- `electron/lane/agent-prompt.mjs` — fix object `ports.expose` `NaN`, `localhost`, document `shared`, `ready`, `data.pending`, `PLENUM_PORT_*`, `ports.slots`, static frontends, origins, `plenum verify`.
- `electron/lane/supervisor.mjs` — `buildLaneEnv` + `buildCleanSharedEnv`, `ports.slots` enforcement in `pickFreeSlot`/`reassignSlot`, `prereq` tracking, unprepared gate + recipe-mismatch warning in `prepareUp`, fast-fail log tail + `error` persisted on `failed` lanes.
- `electron/lane/status.mjs` & `electron/git/board.mjs` — `runnable: false` when `prepared === false` (non-primary), pass `prepared` and `error` through.
- `electron/git/ops.mjs` — `prereq` once-per-machine execution in `createLane`/`repairLane` and shared `buildLaneEnv`.
- `electron/lane/verify.mjs`, `electron/lane/ports-cmd.mjs` (new focused helpers) — `verifyLanes`, `writePortsFile` / `formatPorts`, `buildOrigins`.
- `bin/plenum.mjs` & `man/plenum.1` — `verify`, `ports`, `origins` commands + options.
- `electron/mcp/server.mjs` & `electron/agents/gate.mjs` — compact `lane.status`, `lane.logs`, `shared.logs`, `shared.status`/`up`/`down`, `manifest.reference`, `gate.mjs` rules.
- `README.md` — document new MCP tools, CLI commands, and `ports.slots` / `ports.host` / `prereq`.
- Tests — `manifest.test.mjs`, `port-scour.test.mjs`, `doctor.test.mjs`, `agent-prompt.test.mjs`, `status.test.mjs`, `supervisor.test.mjs`, `server.test.mjs`, `gate.test.mjs`, `plenum.test.mjs`, plus tests for `verify`, `ports`, `origins`, `patchManifestYaml`.

## Risks

- **Regressions:**
  - `ce28c80` made bare numbers hidden (`link: false`); switching `doctor` / Setup wizard `draftToYaml` to emit `{ port, kind }` must keep existing `manifest.test.mjs` and `doctor.test.mjs` expectations aligned.
  - Requiring `prepared !== false` in `prepareUp` could break tests that call `supervisor.up` directly on a git worktree whose `.plenum/lane.yaml` has `setup:` or `env.copy` without calling `createLane` — need to verify existing `supervisor.test.mjs` fixtures!
  - Changing `lane.status` MCP default to compact summary: ensure `detail: true` restores full `loadBoard` and update `server.test.mjs`.
- **Lane / protected assumptions:** All work stays on `feat/lane-wiring-ergonomics`; tests only touch `tmp/` or `os.tmpdir()`.
- **MCP / CLI surface:** New `shared.up`/`shared.down` MCP tools must respect `settings.run` in `gate.mjs`; `lane.logs`/`shared.logs` are read-only.

## Verify

- [ ] Manual UI walk in Electron dev mode (`PLENUM_OPEN="$PWD/tmp/smoke-repo" npm run dev`) checking Settings → Lane (`prereq`, `ports.slots`, `ports.host`, Save preserving comments), Setup wizard (object expose + `localhost`), and Infrastructure/Lane states.
- [ ] `npm test` and `node .agents/skills/plenum-dev/scripts/feature-check.mjs 3`
- [ ] UX edge cases: slot exhaustion (`ports.slots`), unprepared worktree start refusal, fast-fail log tail, `plenum verify` with two running lanes, `plenum ports --write` idempotency.
- [ ] Subagent UI, UX, and technical reviews on both plan and implementation.

## Plan review decisions (UI / UX / technical)

- **`runnable` vs `prepared`:** `laneStatus` sets `runnable: Boolean(manifest) && prepared !== false` while keeping `hasPorts`, `portSlot`, `ports`, `urls`, `dataMode` populated when `manifest` exists. All 4 UI Repair/Setup guards (`laneRunHTML`, `runLogActsHTML`, `openLaneCtxMenu`, command palette) and `bin/plenum.mjs` `status` check `prepared === false` + `hasManifest` before `!l.runnable`.
- **Unprepared worktree start:** `force` stays strictly for migration drift; `prepareUp` rejects unprepared non-primary worktrees with `code: 'UNPREPARED'` directing users to Open as lane / `plenum repair <lane>`. Add `plenum repair <lane> [path]` to CLI.
- **`ports.slots` safety:** `syncBoardSlots` never throws on slot exhaustion (excess worktrees get `portSlot: null`, `slotOverflow: true`). Hard `SLOTS_EXHAUSTED` throws happen only in `ensurePortSlot` (strict), `reassignSlot`, `prepareUp`, `createLane`, `repairLane`. Validate `ports.slots >= 1` in Settings → Lane with copy explaining slot `0` is Protected.
- **`prereq:` persistence:** `readReg`/`writeReg` preserve `prereqsDone` under `withRepoLock`; recorded only on exit `0`; Settings → Lane clarifies `prereq` runs once per machine (non-interactive).
- **IPC warning & fast-fail log tails:** `prepareUp` only flags `missing-on-worktree` mismatch if Protected's `.plenum/lane.yaml` is tracked in git. `terminal.mjs` and `electron/main.mjs` forward `warnings` onto the `lane.up` board payload; `app/main.js` merges into one `warn` toast. Readiness failures (`readyEntries.length > 0`) append 12 log lines and keep `state: 'failed'` + `error` in registry; normal exits without `ready:` clear to `null` as before.
- **YAML patcher & `ce28c80` alignment:** `patchManifestYaml` carries per-entry comments across `ports.expose` reordering, handles `string ↔ object` transitions and deletions, preserves CRLF/indent, and reads via `manifestPath()`. Setup wizard preserves `{ port, kind, scheme, host }` through `loadSetup` → `draftToYaml`, and all `127.0.0.1` placeholders move to `localhost`.
- **`plenum verify` / `plenum ports`:** `lsof` uses `-a` and falls back gracefully when absent or container-backed; `finally`/`SIGINT` stop only what `verify` started. `plenum ports` accepts `[path]` when first arg isn't an integer (`--lane <n>` also supported). Public copy contains no customer/internal names.
