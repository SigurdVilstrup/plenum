# Lane resource graph and shared instances (GH #194)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A lane runs only the resources its own work changes, borrows the rest from instances already running, and Plenum picks the cheapest set of instances: shared backends started outside any lane when needed, consolidation with a visible load state, cleanup of idle instances, a Protected setting, and a usage page. The whole feature ships in one squash-merge, only after the Test plan below passes against a real repository with real services and the results have been shown to the user.

**Architecture:** The manifest declares `resources` (with `needs`). A pure planner turns "which lanes are active and what each owns" into a desired set of instances plus bindings; a diff against the registry yields start/stop/restart steps; a reconciler applies them with a load state. Every start path (UI, CLI, MCP) already goes through `prepareUp` and the run registry; instances are a new registry section next to `lanes`. Pure logic lives in small modules with unit tests; process work stays in `supervisor.mjs`.

**Tech Stack:** Node ESM, `node:test`, the repo's tiny YAML subset (`electron/lane/manifest.mjs`), the comment-preserving patcher (`electron/lane/manifest-patch.mjs`), vanilla renderer in `app/main.js`, vendored Phosphor icons, Electron driven over CDP for UI checks (`.agents/skills/plenum-screenshot/scripts/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-lane-resource-graph-design.md` (binding). Mocks the user approved: `docs/superpowers/mocks/plenum-r3.html`, `plenum-r4.html` (visual target for graph, Start guide, board tree, Resources page).

## Global Constraints

- Manifest `version` stays `1`. A manifest with no `resources` and no `protected` loads, dumps, patches and **starts exactly as today** (byte-identical patch output; legacy `run` path untouched).
- `run` stays required. When `resources` are declared and valid, Start uses the resource path and ignores `run`; when `resources` are invalid at Start, Plenum falls back to `run` with warning `resources-invalid` (a bad block never makes a lane un-runnable).
- Resource names match `/^[A-Za-z][A-Za-z0-9_-]*$/`. Entry: `{ run, ready?, stop?, needs?, expose?, shared?, icon? }`. `expose` names refer to `ports.expose`. `shared: true` = one instance per repo, runs once from the primary checkout in a clean env at slot 0, never lane-owned (this is how infra is expressed; the existing top-level `shared:` keeps working untouched).
- `protected` is `isolated` by default and stored only as `protected: shared`.
- All starts keep going through `prepareUp`; only `force` crosses IPC; agents never get `force`. State shared between app, CLI and MCP lives in the run registry (`electron/lane/supervisor.mjs`), never in renderer prefs.
- Instance identity = (owner worktree, resource). Only the baseline lends: Protected's instance when `protected: shared` and Protected runs it, otherwise a Plenum-started baseline instance owned by a reserved pseudo-owner at a reserved port slot (counts against `ports.slots`). Nothing ever depends on a lane-owned instance.
- Instance ports = `base + ports.offset × slot` of the owner. A resource's `expose` names are served by the instance bound for that resource; every other port name keeps the owner's slot.
- Never stop anything the user started themselves (`startedBy: 'user'` or `external`). Auto-stop touches only `startedBy: 'plenum'`. Never stop or move a running instance silently: every reconcile step is visible (load state + notice). Start the replacement before stopping the old one.
- Two concurrent starts (app + CLI + MCP) never start the same instance twice and never corrupt the registry.
- YAML stays inside the existing subset: nested maps, inline arrays, no flow maps.
- Icons come from the vendored set; new ones are vendored properly (`app/icons.svg` + `docs/icons.md` rows). No customer or machine names in public copy.
- Commit subjects `feat:` / `fix:` / `docs:` per AGENTS.md. Interim commits on the lane are `docs:`/`feat:` as the task says; the squash message is written at the end.

## Rulings (made while planning; the spec is the authority, these fill its gaps)

- **Resources declared → resource path for everyone, Protected included.** Protected owns every non-shared resource at slot 0 and starts them as instances, otherwise sharing could not work. Cost if wrong: a recipe whose `run` does more than its resources start must list that extra work as a resource.
- **Instances run detached under the log tee** (like `plenum up`), not in a PTY. The board shows one log tab per resource instance. Cost: no interactive stdin on a resource instance; the lane's own shell terminal is unchanged.
- **Already-answering `ready` probes → treated as external**: adopted, shown, never stopped by Plenum.
- **Reconciler order:** start new instances (wait ready) → restart dependents whose bindings changed → stop redundant instances. A failed step marks that lane `failed` with the log tail, skips the rest, and leaves the old binding in place.
- **Active lanes** = lanes the user started and has not stopped (a registry flag). Idle cleanup counts active lanes only.
- Defaults (all overridable by env var for tests): idle grace 10 min (`PLENUM_IDLE_GRACE_MS`), long-running hint after 8 h (`PLENUM_LONG_RUNNING_MS`), memory budget 70 % of RAM (pref), "heavy lane" = more than 25 % of the budget.

## Test plan (real repository, real services)

**Rule:** nothing in this feature is called done on unit tests alone. The feature is done when the scenarios below pass against a real git repo with real worktrees, real Node services on real ports, real `ps` measurements, the real CLI, the real MCP server, and the real Electron window. The **results are shown to the user** (Task 24) and any failure stays in the report.

### Fixture: `fixtures/stack-demo/` (built into a throwaway repo by `scripts/e2e/build-repo.mjs`)

Three real, tiny Node services with no dependencies, each allocating a known amount of memory (`HOG_MB`, touched so it counts toward RSS) so memory numbers are real and comparable:

- `services/db.mjs` — TCP server on `PLENUM_PORT_DB`; line protocol `PING`→`PONG`, `SET k v`, `GET k`. Hog 30 MB. (`shared: true` resource `infra`.)
- `services/backend.mjs` — HTTP on `PLENUM_PORT_API`; `/health` (pings the db on `PLENUM_PORT_DB`), `/whoami` → `{ service, cwd, slot, branch, hogMb, dbPort }`. Hog 60 MB. Needs `infra`.
- `services/web.mjs` — HTTP on `PLENUM_PORT_WEB`; `/` HTML page showing `web/banner.txt`; `/status` → `{ service:'web', cwd, slot, banner, api: <backend /whoami fetched from PLENUM_URL_API> }`. Hog 50 MB. Needs `backend`.
- `services/all.mjs` — control: starts backend + web in one process tree (the "legacy full stack" `run`).
- Recipe `.plenum/lane.yaml` with `resources` (`infra` shared, `backend`, `web`), `ports.offset: 10`, `ports.slots: 8`, bases 4600 (db), 4601 (api), 4602 (web). A second recipe `legacy.lane.yaml` with only `run: node services/all.mjs` and the same ports, used for the control and for the "unchanged behaviour" scenario.
- A lane can change `web/banner.txt` (committed in that worktree) so a test can prove which code a service is running.

Harness: `scripts/e2e/` (`lib.mjs`: build repo, call supervisor/CLI/MCP, fetch, `ps` sampling, assertions that record evidence; `scenarios/*.mjs`; `run.mjs [--only S3] [--ui]`; `report.mjs`). `npm run e2e:resources`. It is **not** part of `npm test` (slow, binds ports); the unit suites run in `npm test` as usual. Each scenario writes evidence (HTTP bodies, `ps` rows, registry JSON, log tails, screenshots) under `tmp/e2e-stack/results/<timestamp>/`.

### Scenarios

| Id | Scenario | Pass means (evidence) |
|---|---|---|
| S0 | Legacy recipe (`run` only), lane up/down, `shared` up/down | Behaves as today: one process tree per lane, ports `base+offset×slot`, no `instances` in the registry. |
| S1 | Protected starts the full stack (isolated) | `infra`, `backend`, `web` instances at slot 0; `GET web:4602/status` returns `api.slot == 0`. |
| S2 | Lane A owns `web` only (Protected isolated) | A baseline backend exists at the reserved slot, **not** Protected's; A's web `/status` shows A's banner and `api.cwd` = primary checkout at the baseline slot; Protected's backend untouched; two backend processes total. |
| S3 | Lane B owns `web` only | Reuses the same baseline backend (same pid); no new backend process; backend process count unchanged. |
| S4 | Memory | Protected + 3 web-only lanes + infra, measured by `ps` RSS, is at least 25 % less than the control (Protected + 3 full legacy stacks). Both numbers and per-process rows are recorded. |
| S5 | Lane C owns `backend` + `web` | C has its own backend at C's slot; C's web `/status` shows C's backend; A and B unchanged. |
| S6 | Edit A's selection while running (own `web` → own `backend` + `web`, then back) | Reconcile load state is observable via status; A's web restarts and repoints; old binding stays until the new backend is ready; end state matches S2. |
| S7 | Protected may share ON | Baseline backend is replaced by Protected's backend for A and B (repointed, web restarted), baseline stopped; turning it OFF starts the baseline again and repoints. `/status` confirms each step. |
| S8 | Stop Protected while lanes borrow its backend | Refused with a confirm requirement (without confirmation nothing stops); with confirmation lanes move to a baseline instance first, then Protected stops. |
| S9 | Cleanup | After A and B are stopped, the Plenum-started baseline backend stops after the (test-shortened) grace and a notice is recorded; Protected (user-started) is never auto-stopped; a long-running + idle hint appears for it (test-shortened thresholds). |
| S10 | Failure | A resource whose command exits non-zero leaves the lane `failed` with the log tail, no orphan processes, ports free, other lanes unaffected. |
| S11 | CLI and MCP | `plenum up <lane> --with web`, `plenum status`, and over stdio MCP `lane.up {resources}` / `lane.status` show per-resource instance, source and state; MCP rejects `force`. |
| S12 | Hand-edited bad manifest (cycle) | Start falls back to `run` with warning `resources-invalid`; lane runs; Settings shows the problem. |
| S13 | Races | Two `up` of lanes needing the same baseline backend, started concurrently from CLI and library: exactly one backend instance starts. |
| S14 | Teardown | After `down` of everything and quitting the app, `ps` shows no fixture process and the fixture ports are free. |
| S15 | Metrics | The Resources page numbers (memory, CPU, uptime per instance) match `ps` for the same pids within 10 % memory; budget bar reflects the total. |

### UI scenarios (real Electron window, isolated profile, CDP; helper `scripts/e2e/ui.mjs` built on the plenum-screenshot driver)

| Id | Scenario | Pass means |
|---|---|---|
| U1 | Settings → Lane: add `infra`, `backend`, `web`, set needs with the picker, icons, Protected select, Save | Graph draws three nodes and two edges with icons; file on disk has the `resources:` block with comments kept; reopening shows the same graph; a hand-edited cycle shows the warning row. |
| U2 | First Start of a lane opens the Start guide | Checkboxes per resource, borrowed/owned lines, port and "borrows from" per resource; Start with `web` only starts what the plan says. |
| U3 | Board tree | Infrastructure is the root; under it Protected, the "started by Plenum" backend with the web-only lanes nested one level deeper, and the full-stack lane; with Protected sharing on, borrowing lanes nest under Protected. Rows stay plain. |
| U4 | Load state during S6/S7 | A visible progress state with each step, replaced by the settled tree. |
| U5 | Resources page | Memory budget bar, per-instance memory/CPU/uptime, opt-in per-lane numbers toggle (off by default) works. |
| U6 | Cleanup hint and notice | The idle/long-running hint shows for Protected; the auto-stop notice shows for the baseline. |

Screenshots of every UI scenario are saved with the results and **looked at** (not just taken) before they are reported.

### Results (what the user is shown)

`scripts/e2e/report.mjs` produces `docs/superpowers/test-results/2026-12-06-lane-resource-graph.md` and a rendered HTML page: a pass/fail table per scenario with the evidence excerpts (HTTP bodies, `ps` rows, S4 memory numbers with the control comparison), the screenshots, the commit SHA tested and the commands run. Failures are listed first and never dropped. The page is rendered for the user with `html_preview` + `html_render` and the report file is committed on the lane.

---

## Stage 1 — manifest, graph, editor

### Task 1: Parse, normalize and dump `resources` and `protected`

**Files:**
- Modify: `electron/lane/manifest.mjs` (`buildManifestFromRaw`, `normalizeManifestInput`, `dumpManifest`, `manifestReference`)
- Create: `fixtures/lane/resources.lane.yaml`
- Test: `electron/lane/manifest.test.mjs`

**Interfaces:**
- Produces: `normalizeResources(raw: unknown): Record<string, ResourceDef> | undefined`, exported, with `ResourceDef = { run: string, ready?: (number|string)[], stop?: string, needs?: string[], expose?: string[], shared?: true, icon?: string }`. Fixed field order `run, ready, stop, needs, expose, shared, icon` so `JSON.stringify` of two normalizations compares equal. Drops entries that are not maps and the name `__proto__`; trims names; keeps invalid-but-safe names so `validateResources` (Task 3) can report them; `needs`/`expose` accept an inline array or a comma string and are deduped; empty arrays are omitted; `shared` kept only when truthy; `icon` kept only if it matches `/^[a-z0-9-]{1,40}$/`. Returns `undefined` when no entries remain.
- Produces: `normalizeProtectedMode(raw: unknown): 'shared' | undefined`, exported. Only the string `shared` (case-insensitive, trimmed) yields `'shared'`.
- Normalized manifest gains optional `resources` and `protected` keys, placed after `test` in key order.

- [ ] **Step 1: Write failing tests** in `manifest.test.mjs`: (a) `loadManifest('fixtures/lane/resources.lane.yaml')` returns `resources.backend.needs` equal `['infra']`, `resources.web.ready` equal `[5001]`, `resources.web.icon` equal `'browser'`, `resources.infra.shared` equal `true`, and `protected` equal `'shared'`; (b) `loadManifest('fixtures/lane/minimal.lane.yaml')` has no `resources` and no `protected` key (`'resources' in m === false`); (c) `dumpManifest` of the fixture's manifest re-loads to a `deepEqual` manifest, with a `run` of `orch --profile=web --label "a:b" # x` surviving; (d) `normalizeManifestInput({ version: 1, run: 'x', resources: { web: { run: 'w', needs: 'api, db', icon: 'Bad Icon!' } } })` gives `needs: ['api','db']` and no `icon`; (e) `normalizeProtectedMode('Shared ')` is `'shared'`, `'isolated'`/`undefined`/`true` are `undefined`; (f) `normalizeResources(JSON.parse('{"__proto__":{"run":"x"},"ok":{"run":"y"}}'))` drops `__proto__` and keeps `ok`; (g) `stop` round-trips and `shared: false` is dropped.
- [ ] **Step 2: Run** `node --test electron/lane/manifest.test.mjs` — expect the new tests to FAIL.
- [ ] **Step 3: Create `fixtures/lane/resources.lane.yaml`**: `version: 1`, `run`, `ports.expose` with `api: 5055` and `web: 5001`, `protected: shared`, and `resources` `infra` (`run`, `ready: [5432]`, `shared: true`, `icon: plugs-connected`), `backend` (`needs: [infra]`, `expose: [api]`, `icon: hard-drives`), `web` (`needs: [backend]`, `ready: [5001]`, `expose: [web]`, `icon: browser`; its `run` is the quoted string from (c)).
- [ ] **Step 4: Implement** `normalizeResources` and `normalizeProtectedMode` in `manifest.mjs`; call them from `buildManifestFromRaw` and `normalizeManifestInput` (conditional spreads so absent keys stay absent); extend `dumpManifest` to emit `resources:` (two levels of nesting, arrays via `dumpInlineArray`, `run`/`stop` via `yamlScalar`) and `protected: shared` after `test`; add `resources` and `protected` entries to `manifestReference().keys` (one sentence each).
- [ ] **Step 5: Run** `node --test electron/lane/manifest.test.mjs` — expect all PASS (including the existing `manifestReference` test).
- [ ] **Step 6: Commit** `feat: lane.yaml can declare resources and whether Protected shares them`

---

### Task 2: Patcher keeps comments inside `resources`

**Files:**
- Modify: `electron/lane/manifest-patch.mjs` (`buildTargetObject`)
- Test: `electron/lane/manifest.test.mjs`

**Interfaces:**
- Consumes: normalized `resources` / `protected` from Task 1.
- Produces: `patchManifestYaml(existingText, nextManifest)` writes `resources` (nested map, arrays inline) and `protected` after `test`, keeping existing comments and key order inside `resources`.

- [ ] **Step 1: Write failing tests**: (a) text with `# infra comment` above a resource and `# default` after a `run:` inside `resources`; patch with one `needs` changed and one resource added → output still contains both comments, includes the new resource, and `buildManifestFromRaw(parseYaml(out))` equals the next manifest; (b) removing the last resource drops the `resources:` key; (c) a manifest without `resources`: `patchManifestYaml(text, loadedManifest) === text` for `fixtures/lane/minimal.lane.yaml`'s text (byte-identical); (d) CRLF + 4-space indent text with `resources` round-trips with CRLF preserved.
- [ ] **Step 2: Run** `node --test electron/lane/manifest.test.mjs` — expect (a), (b), (d) FAIL, (c) may already pass.
- [ ] **Step 3: Implement** in `buildTargetObject`: after the `test` line add `target.resources` (map of `ResourceDef`, omitting empty arrays) and `target.protected = 'shared'` when set. If `patchMapBlock` cannot place nested `resources.<name>` arrays (it formats arrays inline unless `asList`), leave that behavior; do not add list handling. The verification fallback to `dumpManifest` must still apply.
- [ ] **Step 4: Run** `node --test electron/lane/manifest.test.mjs` — expect all PASS; the existing `patchManifestYaml preserves comments…` test must still pass.
- [ ] **Step 5: Commit** `feat: saving lane settings keeps comments inside resources`

---

### Task 3: Validation, save guard, status summary

**Files:**
- Modify: `electron/lane/manifest.mjs`, `electron/lane/doctor.mjs` (`writeManifest`), `electron/git/board.mjs` (`manifestSummary`, ~line 1303), `electron/mcp/server.mjs` only if an existing test pins the summary shape
- Test: `electron/lane/manifest.test.mjs`, `electron/lane/doctor.test.mjs`

**Interfaces:**
- Produces: `validateResources(manifest: { resources?, ports? }): string[]`, exported. Messages, in this order per resource then graph: `resource "<n>": invalid name (letters, digits, - and _; must start with a letter)`, `resource "<n>": needs a run command`, `resource "<n>": cannot need itself`, `resource "<n>": needs unknown resource "<x>"`, `resource "<n>": shared resource cannot need non-shared resource "<x>"`, `resource "<n>": expose "<x>" is not in ports.expose`, then `resources: dependency cycle a → b → a` (one message per distinct cycle, names in cycle order). Empty array when valid or when there are no resources.
- Produces: `resourceSummary(manifest): { resources: string[], protected: 'isolated' | 'shared' }`, exported (`resources` = names in file order).
- Produces: `getManifest(repoPath)` result gains `problems: string[]` (`[]` when no manifest or parse error).
- `writeManifest` throws `Error(problems.join('\n'))` when `validateResources` is non-empty; `loadManifest` never calls it. (Start-time fallback is Task 14.)

- [ ] **Step 1: Write failing tests**: `validateResources` for each message above (cycle `a → b → a` from `a: needs [b]`, `b: needs [a]`; self-need; unknown need; missing `run`; name `1web`; `expose: [nope]` with `ports.expose` lacking it; shared needing non-shared) and `[]` for the fixture; `loadManifest` of a temp manifest containing a cycle and a missing-`run` resource still resolves with `run` intact; `writeManifest(tmpRepo, { version:1, run:'x', resources:{ a:{run:'a',needs:['zzz']} } })` rejects with `/unknown resource "zzz"/` and writes nothing; a valid payload writes `resources:` to disk; `getManifest` on a repo with the cycle returns `problems.length === 1`; `resourceSummary` of the fixture is `{ resources: ['infra','backend','web'], protected: 'shared' }` and of `minimal` is `{ resources: [], protected: 'isolated' }`.
- [ ] **Step 2: Run** `node --test electron/lane/manifest.test.mjs electron/lane/doctor.test.mjs` — expect FAIL.
- [ ] **Step 3: Implement** `validateResources` (iterative DFS with a visiting set; each cycle reported once), `resourceSummary`, the `getManifest` `problems` field, and the `writeManifest` guard. In `board.mjs` spread `...resourceSummary(manifest)` into `manifestSummary`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. If an existing test deep-equals `manifestSummary`, update it to the new additive shape.
- [ ] **Step 5: Commit** `feat: lane setup reports resource problems and refuses to save an invalid graph`

---

### Task 4: Vendor the icons the feature needs

**Files:**
- Modify: `app/icons.svg` (and whatever `scripts/build-icons.mjs` / the vendoring doc says generates it), `docs/icons.md`
- Test: whichever existing check validates `app/icons.svg` ids (look in `app/lib/*.test.mjs` / `scripts/`); add one if none exists.

New UI icons: `memory`, `cpu`, `gauge`, `timer`, `broom`, `share-network`, `sliders-horizontal`, `lightning`. New resource palette icons: `package`, `queue`, `lightning`, `lock-key`. Final resource palette (`RESOURCE_ICONS`, Task 5) = the ten (`plugs-connected`, `database`, `hard-drives`, `browser`, `desktop`, `clock`, `cloud`, `terminal-window`, `globe-simple`, `stack`) + `package`, `queue`, `lightning`, `lock-key`.

- [ ] **Step 1: Find how icons are vendored** (read `docs/icons.md`, `scripts/build-icons.mjs`, `docs/design.md` icon rules). Add each icon above the same way existing ones were added (same weight/style as the rest). If an upstream name does not exist, pick the closest upstream icon and record the substitution in `docs/icons.md`.
- [ ] **Step 2: Add `docs/icons.md` rows** (action → icon): memory/cpu/gauge usage (Resources page), timer (uptime), broom (cleanup hint), share-network (shared instance), sliders-horizontal (Start guide / resource selection), lightning (resource icon), and the four resource palette rows.
- [ ] **Step 3: Test** that every id in the palette list exists as a symbol `i-<id>` in `app/icons.svg`.
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `docs: icons for resources, usage and cleanup`

---

### Task 5: Renderer helpers for the graph and the form draft

**Files:**
- Create: `app/lib/lane-resources.js`, `app/lib/lane-resources.test.mjs`

**Interfaces:**
- Produces (all exported, pure, no DOM):
  - `RESOURCE_ICONS: string[]` (the fourteen ids from Task 4) and `DEFAULT_RESOURCE_ICON = 'stack'`.
  - `resourceIcon(id: string | undefined): string` returns `id` if in `RESOURCE_ICONS` else `'stack'`.
  - `resourcesToDraft(resources: Record<string, ResourceDef> | undefined): DraftResource[]` where `DraftResource = { name, run, stop, readyText, needs: string[], exposes: string[], shared: boolean, icon }` (`readyText` comma-joined; `needs` and `exposes` are arrays for chip pickers; `icon` is `''` when unset).
  - `draftToResources(list: DraftResource[]): Record<string, ResourceDef> | undefined` (trims, parses numeric `readyText` entries to numbers, skips rows with a blank name, omits empty fields; `undefined` when empty).
  - `draftResourceProblems(list: DraftResource[]): string[]`: `Resource name is required`, `Resource name "<n>" is used twice`, `Resource "<n>" needs a run command`.
  - `layoutResourceGraph(list: DraftResource[]): { nodes: { name, icon, layer, x, y, w, h, shared }[], edges: { from: string, to: string }[], width: number, height: number }`. Layer = longest chain of `needs` (unknown needs ignored, back edges in a cycle ignored so it terminates); `w=132`, `h=48`, column gap 76, row gap 20, 12px outer padding; rows in file order within a layer; an edge runs from the needed resource to its dependent.
  - `resourceGraphSvg(list: DraftResource[]): string` returns `''` for an empty list, else an `<svg viewBox="0 0 W H" class="rg">` with, per node, `<rect class="rg-node">`, a `<use href="#i-<icon>">`, name text and an `expose`-names caption; per edge a cubic `<path class="rg-edge">`. All text is HTML-escaped; icon ids pass through `resourceIcon`.

- [ ] **Step 1: Write failing tests** in `lane-resources.test.mjs`: chain `infra → backend → web` gives layers 0,1,2 and two edges `{from:'infra',to:'backend'}`; diamond (`web` and `admin` both need `backend`) puts both in layer 2 with different `y`; unknown `needs` ignored (node still laid out, no edge); a two-node cycle returns without throwing and every node has a finite `x`; duplicate names don't throw; `resourceGraphSvg([])` is `''`; a resource named `<b>x</b>` with run `"a" & b` and icon `x"onload` yields markup containing `&lt;b&gt;` and no raw `<b>x`, and the icon falls back to `#i-stack`; `draftToResources(resourcesToDraft(r))` deep-equals `r` for the Task 1 fixture's resources; `draftResourceProblems` returns each of its three messages for blank, duplicate and missing-run rows.
- [ ] **Step 2: Run** `node --test app/lib/lane-resources.test.mjs` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the module per the signatures above. Layout by iterating layers via memoized DFS with a visiting set.
- [ ] **Step 4: Run** `node --test app/lib/lane-resources.test.mjs` — expect PASS.
- [ ] **Step 5: Commit** `feat: dependency graph and form helpers for lane resources`

---

### Task 6: Settings → Lane Resources group

**Files:**
- Modify: `app/main.js` (`manifestToDraft`, `draftToWritePayload`, `lanePageHTML` and its Lane page renderer, `syncLaneDraftFromDom`, `bindLane`, `loadLane`, the save handler), `app/styles/app.css`
- Test: the pure logic is covered by Tasks 1–5; the page is verified in the real window (scenario U1, Task 24).

**Interfaces:**
- Consumes: `resourcesToDraft`, `draftToResources`, `draftResourceProblems`, `resourceGraphSvg`, `RESOURCE_ICONS`, `resourceIcon` from `app/lib/lane-resources.js`; `getManifest().problems` from Task 3.
- Draft gains `resources: DraftResource[]` and `protectedMode: 'isolated' | 'shared'`. Payload gains `resources` (via `draftToResources`) and `protected: draft.protectedMode === 'shared' ? 'shared' : undefined`.

- [ ] **Step 1: Wire the draft**: `manifestToDraft` sets `resources: resourcesToDraft(m?.resources)` and `protectedMode`; `draftToWritePayload` adds both payload keys; `loadLane` stores `problems: res.problems || []` in both `state.lane` branches.
- [ ] **Step 2: Render the group** between Commands and Infrastructure: `group-head` "Resources" with the note "When resources are declared, Start runs them instead of `run`. Lanes pick which ones they run themselves; the rest are borrowed."; a `[data-lane-graph]` box containing `resourceGraphSvg(d.resources)`; one `settingsRow` per resource (leading icon = `resourceIcon(row.icon)`) with inputs `data-lane-res-name|run|stop|ready="<i>"`, a **chip picker** for `needs` (chips for chosen resources, `+` menu listing the other resources, `x` on a chip removes it) and one for `exposes` (menu from `ports.expose` names in the draft), a Shared toggle, an icon `<select data-lane-res-icon="<i>">` over `RESOURCE_ICONS`, and a remove button; an "Add resource" button; a Protected row (select `Isolated` / `Shares`, tip: "Isolated: Protected runs its own stack and never lends. Shares: its running resources can serve lanes."); when `lane.problems.length`, a warning `settingsRow` per problem (`warning-circle`). All interpolated values go through `esc()`. Renaming a resource updates every `needs` that referenced it in the draft.
- [ ] **Step 2b: Style** `.rg`, `.rg-node` (surface-2 fill, hairline stroke, per-node `--rg` accent cycling by layer), `.rg-name`, `.rg-sub`, `.rg-edge`, and the chip picker (`.chips`, `.chip`) in `app/styles/app.css` using existing tokens only; follow `docs/design.md` and the approved mock `plenum-r3.html`.
- [ ] **Step 3: Bind** in `syncLaneDraftFromDom` and `bindLane` (add/remove/chip changes call `syncLaneDraftFromDom` then `rerender`; text input in resource fields calls `bump` and replaces the `[data-lane-graph]` innerHTML in place so focus is kept). In the save handler, before the write, run `draftResourceProblems(d.resources)` and `toast(problems[0], 'warn')` + return on any.
- [ ] **Step 4: Verify**: `npm test` PASS; then `npm run smoke:init` and `PLENUM_OPEN="$PWD/tmp/smoke-repo" npm run dev`; in Settings → Lane add `infra` (shared), `backend` (needs `infra`), `web` (needs `backend`): graph shows three nodes in three columns with icons and two edges, Save writes a `resources:` block and keeps existing comments, reopening shows the same graph; toggling Protected to Shares writes `protected: shared`; a hand-edited cycle shows the warning row. Look at it (screenshot) and fix what looks wrong.
- [ ] **Step 5: Commit** `feat: Settings → Lane draws the resource dependency graph and edits it`

---

### Task 7: Doctor hint, agent prompt, docs (stage 1)

**Files:**
- Modify: `electron/lane/doctor.mjs` (Aspire/Nx finding), `electron/lane/agent-prompt.mjs`, `README.md` (Lanes section)
- Test: `electron/lane/doctor.test.mjs`, `electron/lane/agent-prompt.test.mjs`

- [ ] **Step 1: Write failing tests**: the doctor test that already finds `apphost.mts` also asserts a finding matching `/resources:/` and `/multi-app/i`; `buildAgentPrompt` given a finding about Aspire includes a sentence matching `/resources:/`.
- [ ] **Step 2: Run** `node --test electron/lane/doctor.test.mjs electron/lane/agent-prompt.test.mjs` — expect FAIL.
- [ ] **Step 3: Implement** the finding (Aspire AppHost or `nx.json` detected): "multi-app stack? describe the slices as `resources:` with `needs:` (see manifest.reference) so lanes can run only what they change". Add one sentence to the Aspire/compose item in `agent-prompt.mjs`. In `README.md` add a "Resources" subsection under Lanes with the `infra`/`backend`/`web` YAML and the `protected: shared` note (written for the finished behaviour; the user-facing behaviour sections are completed in Task 25).
- [ ] **Step 4: Run** `npm test` — expect PASS; then `node .agents/skills/plenum-dev/scripts/feature-check.mjs 1`.
- [ ] **Step 5: Commit** `feat: lane setup suggests describing multi-app stacks as resources`

---

### Task 8: Real-services fixture and E2E harness

**Files:**
- Create: `fixtures/stack-demo/` (services, both recipes, `web/banner.txt`), `scripts/e2e/lib.mjs`, `scripts/e2e/build-repo.mjs`, `scripts/e2e/run.mjs`, `scripts/e2e/report.mjs`, `scripts/e2e/scenarios/` (empty for now except S0), `scripts/e2e/ui.mjs`; `package.json` script `e2e:resources`; `.gitignore` already ignores `tmp/` (verify)
- Test: `fixtures/stack-demo/services.test.mjs` (added to the `npm test` file list)

**Interfaces:**
- `build-repo.mjs` creates `tmp/e2e-stack/repo` (git repo with an origin bare remote, `.plenum/lane.yaml` from the fixture, `services/`, `web/banner.txt`), and a function `addLane(name, { banner })` that creates a lane via Plenum's own `createLane` (see how `.agents/skills/plenum-screenshot/scripts/lanes.mjs` does it) and commits a changed banner in that worktree.
- `lib.mjs` exports: `buildRepo()`, `fetchJson(url)`, `psRows(pidsOrPattern)` (pid, ppid, rss KB, %cpu via `ps`), `sumRss(rows)`, `waitFor(fn, {timeoutMs})`, `record(id, name, evidence, pass)` appending to the run's results file, `cleanup()` (stop everything the harness started, kill by recorded pgid, assert no fixture process remains), `runCli(args)` (spawns `node bin/plenum.mjs`), `mcpCall(tool, args)` (spawns `plenum mcp` over stdio, JSON-RPC `initialize` + `tools/call`).
- Fixture services read only env vars Plenum sets (`PLENUM_PORT_*`, `PLENUM_URL_*`, `PLENUM_LANE`) plus `HOG_MB`; `services.test.mjs` starts them standalone on free ports and checks `/health`, `/whoami`, `/status`, the db protocol, and that RSS grows with `HOG_MB`.

- [ ] **Step 1: Write the services and their test** (`fixtures/stack-demo/services.test.mjs`): db answers `PING`; backend `/health` fails (503) with the db down and succeeds (200) with it up; web `/status` embeds the backend `/whoami`; RSS of a `HOG_MB=80` process exceeds a `HOG_MB=10` one by at least 40 MB. Run — expect FAIL, implement, expect PASS.
- [ ] **Step 2: Write the recipes**: `resources.lane.yaml` (infra shared + backend + web, ports as in the Test plan, `ready` as TCP/HTTP probes, `protected` default) and `legacy.lane.yaml` (`run: node services/all.mjs`).
- [ ] **Step 3: Write the harness** per the interfaces; scenario S0 (legacy lane up/down, `shared` up/down against the legacy recipe, registry has no `instances`) as the first real scenario.
- [ ] **Step 4: Run** `npm run e2e:resources -- --only S0` — expect PASS with evidence written to `tmp/e2e-stack/results/<ts>/`; run `npm test` — expect PASS.
- [ ] **Step 5: Commit** `docs: real-services fixture and end-to-end harness for lane resources`

---

## Stage 2 — instances, planner, Start

### Task 9: Registry model for instances and selections

**Files:**
- Modify: `electron/lane/supervisor.mjs` (`emptyReg`, `readReg`, `writeReg`, `pruneDeadRegistryEntries`, slot handling)
- Test: `electron/lane/supervisor.test.mjs`

**Interfaces (all exported from `supervisor.mjs`):**
- Registry gains `instances: { [key]: Instance }` where `key = instanceKey(owner, resource)` = `${canonicalPath(owner)}::${resource}`, `selections: { [worktreePath]: string[] }` (a lane's owned resources, absent = default), `active: { [worktreePath]: true }` (lanes the user started and has not stopped), and a baseline slot stored in `slots` under the pseudo-owner path `baselineOwner(top)` = `<top>/.plenum/baseline`. Existing keys and the v1→v2 upgrade are unchanged; old registries without the new keys read as empty.
- `Instance = { resource, owner, slot, pid, startedAt, ready, state: 'starting'|'ready'|'failed'|'stopped', startedBy: 'plenum'|'user', external?: true, command, ports: Record<string,number>, urls: Record<string,string>, envSig: string, readyEntries?, error? }`.
- `instanceKey(owner, resource)`, `baselineOwner(top)`, `getInstances(root): Record<key, Instance & {running: boolean}>` (liveness from pid; external instances are alive iff their `ready` probes answer — probed by the caller, not here), `getSelection(root, lane): string[] | null`, `setSelection(root, lane, names: string[] | null)`, `setActive(root, lane, boolean)`, `ensureBaselineSlot(root, {manifest, trees})` (reserves one slot via the existing slot allocator, counting against `ports.slots`).
- Dead-PID pruning treats instances like lanes (entry removed when the pid is gone, `failed` entries kept until cleared). Slots for the baseline pseudo-owner are never pruned by worktree-existence checks (read `pruneDeadRegistryEntries`, `syncBoardSlots`, `releasePortSlot` first).

- [ ] **Step 1: Write failing tests**: a registry written with instances/selections/active/baseline slot reads back identically; an old v2 registry without them reads as empty sections; `setSelection(null)` removes the entry; dead-pid instance pruned but `failed` kept; the baseline slot survives `syncBoardSlots` and is never handed to a worktree; `ports.slots: 2` with one lane plus the baseline slot reports exhaustion for a second lane.
- [ ] **Step 2: Run** `node --test electron/lane/supervisor.test.mjs` — FAIL.
- [ ] **Step 3: Implement.** All writes go through `withRepoLock` + `writeReg` like existing code.
- [ ] **Step 4: Run** `npm test` — PASS (every existing supervisor test unchanged).
- [ ] **Step 5: Commit** `feat: run registry tracks resource instances and lane selections`

---

### Task 10: Per-instance environment and `{resource.<name>.*}` templates

**Files:**
- Modify: `electron/lane/manifest.mjs` (`buildLaneEnv` helper, `renderTemplate`), `electron/lane/manifest.mjs` `manifestReference`
- Test: `electron/lane/manifest.test.mjs`

**Interfaces:**
- Produces `buildInstanceEnv(manifest, { ownerSlot, bindings }, baseEnv)`: `bindings` maps resource → `{ slot }` of the instance serving it for this owner. Result is `buildLaneEnv(manifest, ownerSlot, baseEnv)` where, for every resource with `expose: [...]`, the `PLENUM_PORT_<NAME>` / `PLENUM_URL_<NAME>` for those names are computed from the **bound instance's slot**, and `ctx.resource = { <name>: { port, url, ports, urls } }` (first exposed port/url, plus maps) is set. Names not exposed by any resource keep the owner's slot. Returns `{ env, ctx, ports, offset, envSig }` where `envSig = envSignature(bindings)`. Also exports `envSignature(bindings: Record<resource, { key: string, slot: number }>): string`, a stable hash of the sorted `(resource, key, slot)` entries; the planner (Task 11) imports it so a running instance's stored `envSig` and its desired one compare equal exactly when its bindings are unchanged. (`bindings` for `buildInstanceEnv` may carry `key` too; `slot` alone is enough for the env.)
- `renderTemplate` gains `{resource.<name>.port}`, `{resource.<name>.url}`; unknown resources render empty like unknown ports do today. Documented in `manifestReference` (templates section).
- No change to `buildLaneEnv` behaviour for callers that don't pass bindings.

- [ ] **Step 1: Write failing tests**: with `resources.backend.expose=['api']` and `ownerSlot: 2, bindings: { backend: { slot: 7 } }`, `PLENUM_PORT_API` is `base + offset×7` and `PLENUM_PORT_WEB` is `base + offset×2`; `{resource.backend.url}` renders the slot-7 URL; with no bindings the env equals `buildLaneEnv`'s byte-for-byte; `envSig` differs when a binding slot changes and is equal for equal bindings.
- [ ] **Step 2: Run** `node --test electron/lane/manifest.test.mjs` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat: lanes can address resources by name in commands and env`

---

### Task 11: The planner (pure)

**Files:**
- Create: `electron/lane/resource-plan.mjs`, `electron/lane/resource-plan.test.mjs`; add the test file to the `npm test` list in `package.json` if the glob does not already cover it (`electron/lane/*.test.mjs` does)

**Interfaces:**
- `desiredState({ manifest, top, protectedMode, lanes })` where `lanes: { path, slot, isPrimary, owned: string[] | null }[]` (active lanes only; `owned: null` = all non-shared resources; Protected = `isPrimary`) and `baselineSlot: number`. Returns `{ instances: Record<key, { key, resource, owner, cwd, slot, shared: boolean, envSig: string, needs: Record<string, { key, slot }> }>, bindings: Record<lanePath, Record<resource, { key, source: 'own'|'protected'|'baseline'|'shared' }>> }`. Rules: shared resources → one instance keyed `(top, r)` slot 0, source `shared`; a lane's owned non-shared resource → `(lane, r)` at the lane's slot; any resource needed (transitively through `needs`) but not owned → provider = Protected's instance when `protectedMode === 'shared'` and Protected is active and owns `r`, else the baseline instance `(baselineOwner(top), r)` at `baselineSlot` with `cwd = top`; the needs of every instance resolve with the same rule against that instance's owner (baseline instances resolve against baseline providers). Baseline instances appear only when something needs them. Unknown/cyclic resources are never planned (the caller falls back).
- `diffState(desired, actual)` where `actual = getInstances(...)`: returns ordered steps `{ op: 'start'|'restart'|'stop'|'keep'|'adopt', key, reason, dependsOn: key[] }`. Start steps are dependency-ordered (a resource after everything it needs); `restart` when a running instance's stored `envSig` differs from the one its desired bindings produce; `stop` (reason `redundant`) for registry instances with `startedBy: 'plenum'` that are no longer desired; instances with `startedBy: 'user'` or `external` are never stopped; an `adopt` step for a desired instance whose ready probes already answer but is unregistered is decided by the caller (the planner only emits `start`).

- [ ] **Step 1: Write failing tests** (pure, no I/O) for: Protected-only → three instances at slot 0 sources `own`/`shared`; isolated + lane A `owned: ['web']` → baseline `backend` at `baselineSlot` from `cwd: top`, A's `web` needs `(base, backend)`, and Protected's backend untouched; lane B same → still one baseline backend; lane C `owned: ['backend','web']` → own backend at C's slot; `protectedMode: 'shared'` with Protected active → A and B bind to `(top, backend)` and no baseline exists; shared + Protected not active → baseline; `owned: []` is an empty set (lane runs nothing, only dependencies of nothing); a shared resource never appears under a lane owner; transitive needs (owning `web` pulls `backend` and `infra`); `diffState` orders `infra → backend → web`, emits `restart` for a dependent whose binding slot changed, emits `stop` only for `plenum`-started undesired instances, never for `user`/`external`; planner is deterministic (same input → same steps, key order stable).
- [ ] **Step 2: Run** `node --test electron/lane/resource-plan.test.mjs` — FAIL (module missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `npm test` — PASS.
- [ ] **Step 5: Commit** `feat: planner chooses which resource instances the running lanes need`

---

### Task 12: Instance supervision (start, stop, status)

**Files:**
- Modify: `electron/lane/supervisor.mjs` (new `startInstance`, `stopInstance`, `instanceStatus`, readiness monitoring, per-instance log files, `down`/stop helpers), `electron/lane/probes.mjs` only if a shared helper is needed
- Test: `electron/lane/supervisor.test.mjs` (fast fake services using `node -e` servers, not the demo fixture)

**Interfaces:**
- `startInstance(top, spec: { key, resource, owner, cwd, slot, command, readyEntries, stop?, env, startedBy, shared })`: spawns detached through `log-tee.mjs` in `cwd` with `env` (shared resources use the clean env like `sharedUp`), writes the instance to the registry (`starting`, `envSig`), monitors readiness like `startReadinessMonitor` (promotes to `ready` or `failed` with the log tail), runs the readiness probes first and **adopts** (no spawn, `external: true`) when they already answer, asserts only the ports of that instance's own exposed names are free, and logs to a per-instance file (`logPathFor(top, key)`; extend `logPathFor`/`readLogs` for instance keys).
- `stopInstance(top, key)`: stops the process tree (existing `stopPidTree`), runs the resource's `stop` command if any, removes the registry entry. Refuses (`{ refused: 'user-started' }`) for `startedBy: 'user'` / `external`.
- `instanceStatus(top, key)` returns the same shape as `snapshot()` plus `resource`, `owner`, `startedBy`, `external`.
- Single-flight per key in-process, and cross-process via the registry lock: two callers starting the same key yield one process.

- [ ] **Step 1: Write failing tests**: start → `starting` → `ready` for a tiny TCP server command; a command that exits 1 → `failed` with the log tail and the pid cleared; adopt: an already-listening port with matching ready probe registers `external: true` and spawns nothing; `stopInstance` kills the whole tree (a child process the command spawns is gone) and frees the port; `stopInstance` on `startedBy: 'user'` refuses; two concurrent `startInstance` calls for the same key spawn exactly one process; `down` of unrelated lanes does not touch instances.
- [ ] **Step 2: Run** `node --test electron/lane/supervisor.test.mjs` — FAIL.
- [ ] **Step 3: Implement**, reusing `LOG_TEE`, `stopPidTree`, `waitForReady`, `withRepoLock`, `notifyStatus(root, 'instance')`.
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat: supervisor can run, adopt and stop resource instances`

---

### Task 13: Start through the planner (`prepareUp`, `up`, `down`, `getProc`)

**Files:**
- Modify: `electron/lane/supervisor.mjs` (`prepareUp`, `up`, `down`, `getProc`, `stopAll`), `electron/lane/terminal.mjs` (`start`), `electron/lane/status.mjs`, `electron/git/board.mjs` (lane status), `electron/main.mjs` (`lane.up` passes `resources`; new IPC `lane.setResources`, `lane.plan`)
- Test: `electron/lane/supervisor.test.mjs`, `electron/lane/status.test.mjs`, `electron/git/*.test.mjs` as needed

**Interfaces:**
- `up(root, lane, { resources?: string[], wait, force })`: when the manifest declares valid `resources`: set selection when `resources` is given (else use the saved selection, else default), mark the lane `active`, compute `desiredState` for all active lanes (Protected included, `protectedMode` from the manifest, baseline slot via `ensureBaselineSlot`), `diffState` against `getInstances`, then **apply `start` steps only** in order, waiting on each step's `ready` (Stage 3 adds restart/stop). `startedBy` is `plenum` for baseline instances and for instances Plenum starts on the lane's behalf. Shared drift check, snapshots and `data.*` hooks run against the lane's cwd/env as today. When resources are invalid → legacy path with warning `{ code: 'resources-invalid', message }`.
- `down(root, lane)`: stops the lane's owned instances (not borrowed/baseline/shared), clears `active`; baseline instances stay (Task 21 cleans them).
- `getProc(root, lane)` for a resource lane returns the usual snapshot aggregated from its owned instances (`running` if any; `ready` if all owned ready; `state` `failed` if any failed) plus `resources: [{ name, source, instance: key, state, url? }]` (one entry per needed resource). `terminal.start` on a resource lane calls `up` (no PTY) and returns the same snapshot.
- `prepareUp` still returns `{ existing }` idempotently when everything the lane owns is running.
- `lane.plan` IPC returns the plan preview used by the guide (instances that would start, bindings, and `reuse` list) without starting anything.

- [ ] **Step 1: Write failing tests** (fast fake services via `node -e`): isolated Protected + lane A `resources: ['web']` → baseline backend started at the baseline slot, A's web env has `PLENUM_PORT_API` of the baseline, Protected's backend not touched; lane B same → backend pid unchanged; `down(A)` leaves the baseline and B running; invalid resources (cycle) → legacy `run` used with the warning; legacy manifest unchanged (a registry with no `instances` key afterwards); `getProc` aggregates state and lists `resources` with `source`.
- [ ] **Step 2: Run** `node --test electron/lane/supervisor.test.mjs electron/lane/status.test.mjs` — FAIL.
- [ ] **Step 3: Implement.** Keep the legacy code path byte-for-byte in behaviour.
- [ ] **Step 4: Run** `npm test` — PASS. Then scenarios S1, S2, S3, S4, S5, S10, S12, S13 are added under `scripts/e2e/scenarios/` and run against the real fixture: `npm run e2e:resources -- --only S1,S2,S3,S4,S5,S10,S12,S13` — all PASS with evidence (fix the product, not the scenario, when one fails).
- [ ] **Step 5: Commit** `feat: Start runs only the resources a lane owns and borrows the rest`

---

### Task 14: CLI `--with`, MCP `resources`, status fields

**Files:**
- Modify: `bin/plenum.mjs`, `electron/mcp/server.mjs` (`lane.up` schema/handler, `compactBoardStatus`), `man/` page and README CLI section
- Test: `bin/*.test.mjs`, `electron/mcp/*.test.mjs`

**Interfaces:** `plenum up <lane> [--with a,b]` (comma list; unknown names are an error listing valid ones); `plenum status` prints, per lane, `web own · backend from baseline` style lines when resources are declared. MCP `lane.up` input gains `resources?: string[]` (validated against the manifest; changing a running lane's set falls under the existing `run` permission, never needs `force`); `lane.status` compact output gains `resources: [{ name, source, state }]` per lane and a top-level `instances: [{ resource, owner, startedBy, state }]` summary. `manifest.reference` and the agent prompt describe `resources`, `needs`, `shared`, `protected` and `--with`.

- [ ] **Step 1: Write failing tests**: CLI arg parsing for `--with`; MCP schema accepts `resources`, rejects non-array/unknown names with the valid list, still rejects `force`; compact status includes `resources`.
- [ ] **Step 2: Run** the two test dirs — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` — PASS, then `npm run e2e:resources -- --only S11` PASS (real CLI and real stdio MCP against the fixture repo).
- [ ] **Step 5: Commit** `feat: plenum up --with and MCP resources start partial stacks`

---

### Task 15: Start guide and run strip

**Files:**
- Modify: `app/main.js` (`laneRunHTML`, run-strip menu, new Start guide modal + binder), `app/styles/app.css`
- Test: pure helper `app/lib/start-guide.js` + `start-guide.test.mjs` (default selection, plan-preview text such as "api from baseline", owned/borrowed counts)

**Behaviour** (match approved mock `plenum-r4.html`): first Start of a lane with declared valid resources opens the guide: "What will you change in this lane?", one checkbox per resource (shared resources are listed but fixed as shared), per row the port and "borrows from baseline/Protected/shared" line from `lane.plan`, the dependency graph (Task 5 helper, read-only) beside it, **Start** and **Cancel**; Start saves the selection (`lane.up` with `resources`) and starts. Default = nothing pre-checked except what the lane's name/branch cannot tell us: all non-shared resources checked (safe, today-like). Reopens from the run strip's menu ("Resources…") any time; changing the set on a running lane is applied in Stage 3 (until then the menu item is disabled with the tooltip "Applied live in a later task" — **removed in Task 18**). The run strip shows the active resource set (`web · api from baseline`) using the icons from the palette.

- [ ] **Step 1: Write failing tests** for `start-guide.js`. **Step 2: Run** — FAIL. **Step 3: Implement** helper then UI. **Step 4: Run** `npm test`; real-window check via the plenum-screenshot driver on the fixture repo (scenario U2): guide opens, boxes, Start with `web` only starts a baseline backend; look at the screenshots and fix.
- [ ] **Step 5: Commit** `feat: Start guide asks which resources a lane will change`

---

### Task 16: Board tree for shared instances

**Files:**
- Modify: `electron/git/board.mjs` (board payload gains `resourceTree`), `app/main.js` (`paintPanel`, lane list rendering, `infraRowHTML`), `app/styles/app.css`
- Test: `electron/git/*.test.mjs` (tree builder is a pure function `buildResourceTree(boardState)` in a new file `electron/git/resource-tree.mjs` + test)

**Behaviour** (spec "Start guide and board"): Infrastructure is the root; under it Protected; then any Plenum-started shared instance (e.g. `backend`, labelled "started by Plenum") with the lanes that use it nested one level deeper; then lanes that run their own full stack. With sharing on, lanes that borrow from Protected nest under Protected. Lane rows stay plain (name + one line like `web · api from backend`); no per-resource rows, no per-lane dependency panel. Closing a Plenum-started instance that lanes use asks first (confirm names the lanes). Legacy recipes (no resources) render exactly as today.

- [ ] **Step 1: Write failing tests** for `buildResourceTree`: the four layouts above (isolated with baseline, sharing on, full-stack lane only, legacy → null). **Step 2: Run** — FAIL. **Step 3: Implement** builder, then the panel. **Step 4: Run** `npm test`; real window scenario U3 with screenshots compared to `plenum-r4.html`; fix differences.
- [ ] **Step 5: Commit** `feat: the board shows which lanes share a backend`

---

## Stage 3 — live consolidation and load state

### Task 17: Reconciler

**Files:**
- Modify: `electron/lane/supervisor.mjs` (new `reconcile(root, { reason })`, `getReconcileState(root)`), registry gains `reconcile: { id, startedAt, reason, steps: [{ key, op, state: 'pending'|'running'|'done'|'failed', message? }] } | null`
- Test: `electron/lane/supervisor.test.mjs`

**Interfaces:** `reconcile` computes `desiredState` for all active lanes, `diffState` against reality, and applies **start, restart and stop** steps in the ruled order (start new → wait ready → restart dependents → stop redundant). The step list is written to the registry before work begins and updated per step, and `notifyStatus(root, 'reconcile')` fires on every change so the app shows the load state. One reconcile per repo at a time (cross-process via the registry lock plus a `reconcile.lockedBy` pid; a second caller waits and then re-plans). A failed step marks that lane `failed` with the log tail, skips the remaining steps for that lane, and leaves the old binding running. Triggers (all call `reconcile`): `up`/`down` of any lane, `setSelection` on a running lane, `writeManifest` that changes `protected` or `resources`, Protected up/down, lane removal, app start (adopt what is already running). `up` from Task 13 now delegates its start steps to the same code path.

- [ ] **Step 1: Write failing tests**: changing A's selection from `['web']` to `['backend','web']` starts A's backend first, then restarts A's web with the new env, then (if nothing else uses it) leaves the baseline for cleanup; toggling `protected` to shared with Protected running starts nothing new, restarts A/B webs onto Protected's backend, then stops the baseline; toggling back starts the baseline then repoints; a failing new backend leaves A's old binding up and A `failed` with the log tail; two concurrent `reconcile` calls produce one set of steps; reconcile is a no-op (no steps, no restarts) when state already matches; `user`/`external` instances are never stopped.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` — PASS; add and run scenarios S6 and S7 with the real fixture: `npm run e2e:resources -- --only S6,S7` (S8 belongs to Task 20).
- [ ] **Step 5: Commit** `feat: Plenum repoints lanes to a shared backend and stops the one it replaced`

---

### Task 18: Load state and live selection editing in the app

**Files:**
- Modify: `electron/main.mjs` (IPC `lane.setResources`, `reconcile.state`, status events), `app/main.js` (run strip menu, board, notices), `app/styles/app.css`

**Behaviour:** the run strip menu's "Resources…" now applies live (Task 15's disabled state removed); while a reconcile runs, the board shows the step list as a quiet inline progress (steps with state, e.g. "Starting backend (shared) · Restarting web in feat/oauth · Stopping backend in feat/a") that clears into a notice when done, and failed steps show the lane's error with the log tail. Settings → Lane Protected select applies live through the same path. The guide's "borrows from" lines update from `lane.plan`.

- [ ] **Step 1: Implement** (renderer state follows the existing status-listener pattern). **Step 2: Run** `npm test`; real window scenario U4 while S6/S7 run: the load state is visible with each step, then replaced by the settled tree; screenshots looked at and fixed.
- [ ] **Step 3: Commit** `feat: lane changes show a load state while Plenum repoints shared services`

---

## Stage 4 — cleanup and Protected setting

### Task 19: Hints and auto-stop

**Files:**
- Modify: `electron/lane/supervisor.mjs` (`cleanupTick(root)`, `getResourceHints(root)`), `electron/main.mjs` (interval while the app runs; the CLI never auto-stops), `electron/git/board.mjs` (payload `resourceHints`)
- Test: `electron/lane/supervisor.test.mjs`

**Interfaces:** `getResourceHints(root)` → `[{ key, kind: 'idle' | 'long-running', message, since }]` for `startedBy: 'user'`/Protected instances that run longer than `PLENUM_LONG_RUNNING_MS` and/or have no active dependents; `cleanupTick` stops `startedBy: 'plenum'` instances that have had no active dependents for `PLENUM_IDLE_GRACE_MS`, records a notice (`registry.notices`, last 20) and notifies. "Dependents" = bindings of active lanes only. Anything `user`/`external` is hint-only.

- [ ] **Step 1: Write failing tests** with short env thresholds: baseline backend with no active lanes stops after the grace and a notice is recorded; with an active lane borrowing it, it stays; Protected is never stopped and yields hints; hints disappear when a dependent appears. **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test`; scenario S9 on the real fixture (`PLENUM_IDLE_GRACE_MS=3000 PLENUM_LONG_RUNNING_MS=5000`).
- [ ] **Step 5: Commit** `feat: Plenum stops shared services nothing uses and flags long-running ones`

---

### Task 20: Protected-stop confirmation and cleanup UI

**Files:**
- Modify: `electron/lane/supervisor.mjs` (`down` for Protected returns `{ needsConfirm, dependents }` unless `confirm: true`; with confirm, lanes are moved to a baseline instance first via reconcile), `electron/main.mjs`, `app/main.js` (confirm dialog naming the lanes, hint rows with the `broom` icon and a one-click Stop for Plenum-started instances, notice toasts), MCP `lane.down` (never bypasses the confirmation; returns the dependents)
- Test: `electron/lane/supervisor.test.mjs`, `electron/mcp/*.test.mjs`

- [ ] **Step 1: Write failing tests**: stopping Protected while lanes borrow its backend (sharing on) without confirm → nothing stopped and `needsConfirm` lists the lanes; with confirm → baseline starts, lanes repoint, then Protected stops; MCP gets the refusal as an error with the lane names. **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test`; scenario S8 on the real fixture; real window scenario U6 (hint + notice) with looked-at screenshots.
- [ ] **Step 5: Commit** `feat: stopping Protected asks first when lanes borrow from it`

---

## Stage 5 — usage

### Task 21: Process metrics

**Files:**
- Create: `electron/lane/usage.mjs`, `electron/lane/usage.test.mjs`
- Modify: `electron/main.mjs` (IPC `resources.usage`)

**Interfaces:** `sampleUsage(root)` → `{ at, totalRssBytes, budgetBytes, instances: [{ key, resource, owner, lane, startedBy, pid, rssBytes, cpuPercent, uptimeMs }], lanes: [{ lane, rssBytes }] }` using one `ps -A -o pid=,ppid=,rss=,pcpu=` per call over the process trees of registered instances/lanes (reuse `collectProcessTree`; Windows: return `unsupported: true` without throwing). Budget = `budgetBytes` pref or 70 % of `os.totalmem()`.

- [ ] **Step 1: Write failing tests** with a real child tree (a node process that spawns a child and holds 50 MB): RSS includes the child, CPU is a number, uptime increases; unknown pid yields no row; `ps` output parser handles a sample fixture. **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat: Plenum measures memory, CPU and uptime of running services`

---

### Task 22: Resources page

**Files:**
- Modify: `app/main.js` (new Resources page/panel and nav entry, polling only while open), `app/styles/app.css`; prefs: `resourcesBudgetBytes`, `showLaneResources` (default `false`)
- Test: pure helper `app/lib/resource-usage.js` + test (formatting, heavy-lane detection > 25 % of the budget, sort order)

**Behaviour** (match approved mock `plenum-r4.html`): memory budget bar (used vs budget), per-instance table (icon, resource, owner lane or "Plenum", memory, CPU, uptime, startedBy), a "heavy lane" flag, a toggle "Show numbers in the lane list" (off by default) that adds memory per lane row and a total in the panel footer. Polls `resources.usage` every 5 s only while the page is visible.

- [ ] **Step 1: Write failing tests** for the helper. **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test`; scenario S15 compares the page numbers to `ps` for the same pids within 10 %; real window U5 screenshots looked at.
- [ ] **Step 5: Commit** `feat: a Resources page shows memory, CPU and uptime against a budget`

---

## Finish

### Task 23: Feature docs and design contract

**Files:** `README.md` (Lanes → Resources: how sharing, Protected setting, CLI/MCP and cleanup behave), `docs/design.md` (Start guide, board tree, Resources page, load state), `docs/icons.md` (already from Task 4; verify), `.agents/skills/plenum-dev/SKILL.md` only if the workflow changed, `man/` page, in-app What's new is automatic from the squash message.

- [ ] **Step 1: Write** the docs for the finished behaviour (outsiders' voice, no private names). **Step 2: Run** `npm test` and `node .agents/skills/plenum-dev/scripts/feature-check.mjs` — PASS.
- [ ] **Step 3: Commit** `docs: how lanes share services, the Protected setting and the Resources page`

---

### Task 24: Full real-world run and results for the user

**Files:** `docs/superpowers/test-results/2026-12-06-lane-resource-graph.md` (+ `.html` and `screenshots/`), nothing in product code unless a failure needs a fix

- [ ] **Step 1: Clean slate.** `npm test` PASS. `npm run build`. Kill stray fixture processes; confirm ports 4600–4700 are free.
- [ ] **Step 2: Run everything**: `npm run e2e:resources -- --ui` (all S0–S15 and U1–U6) on the real fixture repo, real CLI, real stdio MCP, real Electron window over CDP. Do not edit scenarios to make them pass. On a failure: fix the product, rerun that scenario and then the whole suite once more.
- [ ] **Step 3: Look at every screenshot** (Read each PNG), note anything visually wrong against `plenum-r3.html`/`plenum-r4.html` and `docs/design.md`, fix, rerun the affected UI scenario.
- [ ] **Step 4: Generate the report** with `scripts/e2e/report.mjs`: failures first, then a pass/fail table with evidence excerpts, the S4 memory comparison (numbers and per-process `ps` rows), screenshots, the tested SHA and commands. Render it with `html_preview` + `html_render` and show it to the user; commit the report and screenshots (`docs: results of the real-services run for the lane resource graph`).
- [ ] **Step 5: Teardown check** (S14): no fixture process, fixture ports free, `tmp/e2e-stack` left for inspection.

### Task 25: Review and merge ask

- [ ] **Step 1:** Run the UI, UX and technical reviews from `.agents/skills/plenum-dev/references/review-{ui,ux,tech}.md` with subagents against the branch; land fixes; rerun `npm test` and the affected E2E scenarios.
- [ ] **Step 2:** Draft the squash message with `node .agents/skills/plenum-dev/scripts/squash-draft.mjs` and check it with `commit-msg-check.mjs` (`feat: …`, written for outsiders).
- [ ] **Step 3: Ask the user** whether to squash-merge into main now or wait. Never merge without that answer. #194 is closed by the merge.

---

## Self-review notes

- Spec coverage: manifest/graph/editor (1–7); planner, instance ports, CLI/MCP, guide, board tree (9–16); consolidation and load state (17–18); cleanup, Protected setting and confirmations (19–20, Protected select from Task 6 applied live in 18); memory/CPU/uptime and budget (21–22); proxy stays out; Protected isolated by default (Tasks 1, 6, 11).
- Interfaces chain: `normalizeResources`/`validateResources` (1,3) → `desiredState`/`diffState` (11) → `up`/`getProc` (13) → `reconcile` (17); `getInstances`/`instanceKey` (9) used by 11–13, 17, 19, 21; `buildInstanceEnv` + `envSig` (10) used by 11's `restart` detection and 12's registry entries.
- Real-services coverage: every behaviour that starts, moves or stops a process has a scenario against the demo stack (S0–S15) and every new screen has a real-window scenario (U1–U6); Task 24 is the gate before the merge ask.
- `ponytail:` choices worth a code comment: graph layout is longest-path columns without crossing minimisation; usage sampling is one `ps` call per poll, no history.
