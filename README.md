<div align="center">

<a href="https://plenum.sh"><img src="branding/plenum-app-icon.svg" alt="Plenum" width="128" height="128"></a>

# Plenum

**A git client with lanes.**<br>
Parallel checkouts you start, stop, and test. You, your agents, every lane on one screen.

<sub><i>in plenum, adv.</i> — with everyone present.</sub>

<br>

<a href="https://plenum.sh"><img src="https://img.shields.io/badge/Download_for_macOS-Apple_Silicon-5e6ad2?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS"></a>

<br>

<a href="https://github.com/SigurdVilstrup/plenum/releases/latest"><img src="https://img.shields.io/github/v/release/SigurdVilstrup/plenum?style=flat-square&color=7a84e0&label=release" alt="Latest release"></a>
<img src="https://img.shields.io/badge/macOS-Apple_Silicon-23252a?style=flat-square&logo=apple&logoColor=white" alt="macOS on Apple Silicon">
<img src="https://img.shields.io/badge/Electron-23252a?style=flat-square&logo=electron&logoColor=9feaf9" alt="Electron">
<img src="https://img.shields.io/badge/MCP-built_in-23252a?style=flat-square&logo=modelcontextprotocol&logoColor=white" alt="MCP built in">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-Source--Available-3d9a8b?style=flat-square" alt="Source-available license"></a>

<br>

[**Website**](https://plenum.sh) &nbsp;·&nbsp;
[**Quick start**](#quick-start) &nbsp;·&nbsp;
[**Windows from source**](#windows-from-source) &nbsp;·&nbsp;
[**Linux from source**](#linux-from-source) &nbsp;·&nbsp;
[**Lanes**](#lanes) &nbsp;·&nbsp;
[**Agents & MCP**](#agents--mcp) &nbsp;·&nbsp;
[**Contributing**](CONTRIBUTING.md)

<br>

<a href="https://plenum.sh"><img src="https://plenum.sh/board.jpg" alt="The Plenum board: protected main, lanes, and worktrees side by side" width="900"></a>

</div>

<br>

## Why Plenum

You have three branches going, an agent working in a fourth, and main moving underneath all of them. Plenum puts that on one board: **Protected**, **Lanes**, and plain **Worktrees**, each with its own checkout, its own ports, and its own status.

<table>
<tr>
<td width="50%" valign="top">

<img src="docs/readme/play.svg" width="28" height="28" alt="">

### Lanes you can run

Each lane is its own checkout with its own ports. Start, stop, and test from the board, right next to protected main.

</td>
<td width="50%" valign="top">

<img src="docs/readme/tree-structure.svg" width="28" height="28" alt="">

### A real overview

How far behind main each lane is, what's uncommitted, and who wrote the last commit. You, an agent, or both.

</td>
</tr>
<tr>
<td valign="top">

<img src="docs/readme/shield-check.svg" width="28" height="28" alt="">

### Built for busy team repos

Main stays protected. Every lane is measured against the team's branch, so you see drift before it hurts.

</td>
<td valign="top">

<img src="docs/readme/robot.svg" width="28" height="28" alt="">

### Agents get lanes, not your git

Claude Code, Cursor, and Codex can create, start, and test lanes through the CLI and a local MCP server. Commits, pushes, and merges stay with you.

</td>
</tr>
<tr>
<td valign="top">

<img src="docs/readme/git-merge.svg" width="28" height="28" alt="">

### Git verbs with a conflict walk

Commit, Push, Pull, Rebase, Finish. When a rebase or merge stops, Plenum walks you through each conflict instead of dumping you in a terminal.

</td>
<td valign="top">

<img src="docs/readme/files.svg" width="28" height="28" alt="">

### More than one repo

Every repo gets its own tab with its own lanes. **Cleanup…** (⌘K) clears finished lanes, worktrees, and stale local tips in one pass.

</td>
</tr>
</table>

## Quick start

1. Grab the macOS build from **[plenum.sh](https://plenum.sh)** (signed + notarized).
2. Open any repo from the empty screen or the command palette (⌘P).
3. Hit **Open as lane** on a worktree, or create a new one from the board.

Updates arrive on their own from the public feed at [plenum.sh/updates](https://plenum.sh/updates/). No GitHub token needed.

Public downloads are **macOS only**. On Windows or Linux, you may build from source below for your own individual use (personal or at work, not for redistribution — see [LICENSE](LICENSE)). Older Windows installers on the update feed are frozen and will not receive further updates.

## Windows from source

Plenum does not ship a Windows installer. Clone and pack locally:

1. Install [Node.js](https://nodejs.org/) 20+ and [Git for Windows](https://git-scm.com/download/win) (needed for lane Start/Test).
2. Clone this repo and install:

```bash
git clone https://github.com/SigurdVilstrup/plenum.git
cd plenum
npm install
```

3. Pack an unpacked app, or build an NSIS installer:

```bash
npm run pack:win    # release/win-unpacked/Plenum.exe
npm run dist:win    # release/Plenum-Setup-<version>.exe
```

Local Windows builds are unsigned (SmartScreen may warn). There is no public Windows update feed going forward.

## Linux from source

Plenum does not ship a Linux package. Clone and pack locally:

1. Install Node.js 20+ and Git.
2. Clone this repo and install:

```bash
git clone https://github.com/SigurdVilstrup/plenum.git
cd plenum
npm install
```

3. Pack an unpacked tree, or build an AppImage:

```bash
npm run pack:linux    # release/linux-unpacked/…
npm run dist:linux    # release/*.AppImage
```

Build on the Linux machine (or CI runner) you care about; cross-builds are not supported. No public Linux update feed.

## Lanes

A **lane** is a worktree with Plenum's runner set up. Check in a `.plenum/lane.yaml` by hand, or fill it in as a form under **Settings → Lane**:

```yaml
# .plenum/lane.yaml
version: 1
run: python3 -m http.server {port.web}
test: node -e "process.exit(0)"
ports:
  offset: 100
  expose:
    web:
      port: 8000
      kind: frontend
```

Protected is lane 0 and keeps the base ports (`8000`). Lane 1 gets `web` on `8100`, lane 2 on `8200`, and so on, so every checkout can run at once.

The Services menu lists `ports.expose` in file order. Each port can also set where its link points and what it is:

```yaml
ports:
  expose:
    web:
      port: 5173
      host: web.localhost   # default localhost, hostname only
      kind: frontend        # frontend | backend | hidden
    api:
      port: 3001
      kind: backend
    db: 5432                # a bare number is hidden
```

`kind` adds a small icon in the menu. `hidden` keeps the port allocated for `{port.*}` / `PLENUM_PORT_*` but leaves it out of the menu, and a bare number is shorthand for it. A port with an object and no `kind` is listed without an icon. Settings → Lane edits the same fields (preserving comments on Save), and the up and down buttons set the order. Names made only of digits can't be ordered, so avoid them.

Every lane run receives `PLENUM_LANE`, `PLENUM_OFFSET`, `PLENUM_SLOTS` (when `ports.slots` is set), plus `PLENUM_PORT_<NAME>` and `PLENUM_URL_<NAME>` for each exposed port. Use `ports.host` for a recipe-wide default hostname, `ports.slots` to cap total slots (useful for OAuth redirect allowlists), and `prereq` for one-time per-machine non-interactive prerequisites.

For test/dev credentials, list key names under `env.from` in `.plenum/lane.yaml` and store their values encrypted on your machine in **Settings → Secrets**. Plenum injects declared keys into lane, test, resource, and shared processes at spawn time without writing `.env` files. Agents use them by name through `lane.exec` / `lane.test` / `lane.up`, and Plenum's logs, test output and MCP results show `[secret:NAME]` instead of the value. Settings → Secrets lists what an agent can still get at (copied `.env` files, the environment of a running lane). Agents can read raw values via MCP `secrets.get` only when **Settings → Agents → Expose secret values to agents** is Allow (default Never) and that key has **Agents can read** turned on in Settings → Secrets (off by default).

### Resources

For a stack with more than one app, describe the pieces as `resources` instead of one `run` line. A lane then runs only the resources it changes and borrows the rest from a copy that is already running, so a lane that only touches the web app doesn't start its own database and backend.

```yaml
version: 1
run: npm run dev        # still required; used if `resources` is invalid
ports:
  offset: 100
  expose:
    web: 5173
    api: 3001
resources:
  infra:
    run: docker compose up
    ready: [5432]
    stop: docker compose down
    shared: true            # one instance per repo, never lane-owned
    icon: database
  backend:
    run: npm run api -- --port {port.api}
    needs: [infra]
    expose: [api]
    ready: http://localhost:{port.api}/health
  web:
    run: npm run dev -- --port {port.web}
    needs: [backend]
    expose: [web]
protected: shared
```

- `needs` lists the resources that must be up first. Cycles and unknown names are rejected, and a shared resource can only need other shared ones.
- `expose` names the `ports.expose` entries the resource serves. Every name must exist there, and each one can be exposed by only one resource.
- `ready` and `stop` work as they do for `run` and `shared:`. Templates resolve at the resource's own ports, so point `ready` at a port the resource exposes. If a `ready` check already answers, Plenum uses whatever answers instead of starting the resource, so `plenum doctor` warns when one checks another resource's port or a fixed port.
- `shared: true` runs the resource once per repo from the primary checkout, in a clean environment, on the base ports. Use it for databases and other infra.
- `icon` picks the icon shown on the board and in the Start guide. Settings → Lane lists the choices.
- `paths` lists repo-relative folders that belong to the resource (`apps/web`). Start uses them to pre-check the resources this lane changed. If `paths` is omitted, a folder or file named after the resource counts.
- `protected: shared` lets lanes borrow from Protected. Leave it out to keep Protected isolated (the default). Settings → Lane has the same switch under **Protected**.

**Coming from `shared:` + `run`.** A recipe with an Infrastructure command and a `run` line but no `resources` can be split in one step: Settings → Lane → **Split into resources**, or `plenum doctor --migrate`. `shared:` becomes a shared `infra` resource, `run` becomes `apps` with `needs: [infra]`, and `run` stays as the fallback. Comments in the file are kept. Split `apps` further by hand if the stack has more than one app.

**How sharing works.** Each lane says which resources it runs itself, and borrows the others. Only Protected or the baseline lend; lanes never borrow from each other. With Protected isolated, Protected runs its own stack for itself, and Plenum starts one more copy of the borrowed resources on a port slot of its own (counted against `ports.slots`). That copy is the baseline, shown as "started by Plenum". It runs from Plenum's own checkout of the base branch's last commit, so lanes see committed code, never Protected's uncommitted edits. Plenum prepares that checkout like a lane (`env.copy`, `prereq`, `setup`) the first time the baseline starts, which takes as long as a lane's setup, and moves it to the latest commit whenever the baseline starts again; it never moves under running lanes. The baseline row shows the commit, e.g. `main @ 1a2b3c4 · 2 behind`; stop the baseline to move on. If the checkout can't be prepared, the baseline runs from the primary checkout as before and a notice says so. Shared infra (`shared: true`) always runs from the primary checkout. With `protected: shared`, lanes borrow from Protected while it runs and from the baseline when it doesn't. You never pick instances. When the picture changes (a lane changes its set, Protected starts or stops), Plenum starts what is missing, restarts a lane's own resources whose dependency moved, and stops the copy it replaced. The Lanes panel shows each step under **Applying changes**, and a step that fails marks its lane with the log tail. A resource whose `ready` check already answers before Plenum starts it is used as it is and never stopped by Plenum.

**On the board.** The first Start of a lane opens the Start guide, "What will you change in this lane?", with one checkbox per resource, its port, and where an unchecked one would come from. If the lane already changed files that map to some resources, those boxes start checked and a line says why. A lane with no changes still checks every non-shared resource. Plenum remembers the choice. **Resources…** in the run strip changes it later, also while the lane runs. When the saved set no longer matches the files, the run strip says so and **Resources…** can apply the new suggestion. Protected skips the guide and runs its full stack. The Lanes panel is a tree: Infrastructure at the root, then Protected, then the baseline with the lanes that use it, then lanes that run everything themselves. With sharing on, lanes that borrow from Protected sit under Protected. Each lane row has one line such as `web · backend from baseline`. Stopping the baseline while lanes use it asks first, then stops those lanes too. Stopping Protected while lanes borrow from it also asks, then moves those lanes to the baseline before Protected stops.

**Cleanup.** A copy Plenum started (the baseline, or shared infra) stops on its own once no running lane has used it for 10 minutes, and a notice says so. Plenum never stops what you started yourself, such as Protected, a lane, or a process it found already running. Those get a hint in the Lanes panel instead, when they sit unused for 10 minutes or have run for 8 hours with no other lane borrowing them. Cleanup runs in the app, not the CLI. Stopping the baseline keeps its checkout (in `~/.plenum/run/baselines/`, readable only by you) so the next start skips the install.

**Resources page.** Settings → Resources shows memory, CPU and uptime for every running instance, measured from its process tree, against a memory budget (Auto is 70% of RAM, or pick a size). Shared instances count once. Instances of a lane that uses more than a quarter of the budget are marked Heavy. **Show numbers in the lane list** adds memory to each lane row and a total at the bottom of the panel; it is off by default. Measuring uses `ps`, so the page shows a notice on Windows.

**CLI and MCP.** Pass the names a lane runs itself: `plenum up <lane> --with web` (a comma list, or repeat `--with`), or MCP `lane.up` with `resources: ["web"]`. Pass `--with suggested` or `resources: "suggested"` to apply the current suggestion from the lane’s changed files; do that again after more files change. The choice is saved for the lane, so a plain `plenum up <lane>` reuses it. A lane with no saved choice runs everything. `lane.status` lists `suggestedResources` next to the saved `selection`. An unknown name is an error that lists the valid ones, and so is `--with` on a recipe without valid `resources`. `plenum status` adds a line under each running lane, e.g. `infra shared · backend from baseline · web own`. `lane.status` gives each running lane `resources: [{ name, source, state }]`, with `source` one of `own`, `protected`, `baseline` or `shared`, plus a top-level `instances` list of `{ resource, owner, startedBy, state }`. Agents can't confirm stopping Protected: `lane.down` on Protected while lanes borrow from it returns an error naming them, and `plenum down 0` says which lanes use its backend, leaves Protected running and exits with code 2 (`--json` prints `needsConfirm` with the lanes). Stop it from the board, which moves those lanes to a shared backend first, or stop the lanes with `plenum down <lane>`.

When the resources are valid, Start runs them instead of `run`. If the block is invalid, Plenum warns and falls back to `run`, so a typo never leaves a lane un-runnable. A manifest without `resources` behaves exactly as before.

## Agents & MCP

<p>
<img src="https://img.shields.io/badge/Claude_Code-23252a?style=flat-square&logo=claude&logoColor=D97757" alt="Claude Code">
<img src="https://img.shields.io/badge/Cursor-23252a?style=flat-square&logo=cursor&logoColor=white" alt="Cursor">
<img src="https://img.shields.io/badge/Codex-23252a?style=flat-square" alt="Codex">
<img src="https://img.shields.io/badge/any_MCP_client-23252a?style=flat-square&logo=modelcontextprotocol&logoColor=white" alt="Any MCP client">
</p>

**Settings → Agents → Add** wires Cursor, Claude Code, or Codex in one click. On launch the app writes a bundled CLI to `~/.plenum/bin/plenum`, so there's no Node or `PATH` setup. For any other MCP client:

```json
{
  "mcpServers": {
    "plenum": {
      "command": "/Users/you/.plenum/bin/plenum",
      "args": ["mcp"]
    }
  }
}
```

| Tool | What it does |
| --- | --- |
| `repo.doctor` | Check the repo and return findings, origin audit, diff, and `agentPrompt`; `features: ["secrets", "shared"]` picks what the brief covers (default: what the scan finds) |
| `lane.create` | Create a new lane; returns just that lane (index, branch, path, prepared, readiness, and its ports and URLs when the repo has lane setup) |
| `lane.up` / `lane.down` | Start or stop a lane's runner (`lane.up` takes `resources: ["web"]` to run only those) |
| `lane.test` | Run the lane's `test` command |
| `lane.exec` | Run a one-off command in the lane with its env and secrets injected; output shows `[secret:NAME]` instead of values |
| `lane.status` | Compact board summary (`detail: true` for commits, branches, and dirty files); with `resources`, each running lane lists its `resources` and `instances` lists who runs what; `usage: true` adds memory and CPU per lane: what Plenum started, other processes working in the lane folder (consoles, servers an agent ran), and Docker containers tied to the lane |
| `lane.logs` | Tail a lane's run log |
| `lane.remove` | Remove a lane; returns the removed lane and the remaining lanes by index (indexes after it shift down) |
| `lane.finish` | Merge a lane into the team branch and remove it (off by default; squash only unless merge commits are allowed; never pushes) |
| `shared.status` / `up` / `down` / `logs` | Inspect, start, stop, and read logs for `shared:` infrastructure |
| `secrets.get` | Read `env.from` values (only when Expose secret values to agents is Allow and the key has Agents can read on) |
| `manifest.reference` | Return the authoritative `.plenum/lane.yaml` schema and env contract |

The server also offers one prompt, `setup` (`/mcp__plenum__setup secrets,shared` in Claude Code), which asks the agent to set up lanes for the features you list. Setup features: `ports` (always on), `shared`, `resources`, `secrets`, `data` (migrations), `origins` (CORS/OAuth). In Lane setup, tick them under **Or ask your agent** and Copy gives the one-line request.

You decide what agents may do under **Settings → Agents** (`~/.plenum/agents.json`). By default they can start, stop, test, and create lanes; remove is allowed; writing `.plenum/lane.yaml` and exposing secret values are off. Agents never get `force`.

The same verbs from a terminal (`plenum --help`, or `man plenum` after Add to PATH):

```bash
plenum doctor [--features ports,secrets] [path]
plenum create <name> [path]
plenum repair <lane> [path]
plenum up <lane> [path]        # lane 0 is protected
plenum up <lane> --with web    # run only these resources, borrow the rest
plenum status --json [path]
plenum usage [path]            # memory and CPU per lane, and where it comes from
plenum test <lane> [path]
plenum exec <lane> -- 'curl -u "$API_USER:$API_PASS" …'   # secrets injected, output redacted
plenum verify --lanes 0,1 [path]
plenum ports [lane] --write file.js --format js [path]
plenum origins --format entra [path]
plenum down <lane> [path]
plenum remove <lane> [path]
```

## Develop

```bash
npm install
npm run smoke:init                              # disposable repo at tmp/smoke-repo
PLENUM_OPEN="$PWD/tmp/smoke-repo" npm run dev
```

<details>
<summary><b>All scripts</b></summary>

<br>

| Script | What |
| --- | --- |
| `npm run dev` | Vite HMR + Electron |
| `npm test` | Board, lane supervisor, doctor, CLI, MCP |
| `npm run smoke:init` | Fresh multi-worktree fixture with a local bare remote |
| `npm start` | Production build + Electron |
| `npm run pack` | Unsigned dir build for this OS |
| `npm run pack:win` / `pack:linux` | Local Windows / Linux unpacked packs ([from source](#windows-from-source)) |
| `npm run release:check` | Local dry run: tests + pack + launch + OTA/updater invariants. Then `gh workflow run release.yml --ref main` (remote dry run, no publish; add `-f notarize=true` to notarize). Both required before bumping + tagging |
| `npm run dist` / `dist:mac` | macOS installer + updater feed (`latest-mac.yml`) |
| `npm run dist:win` / `dist:linux` | Local Windows NSIS / Linux AppImage (not published) |
| `npm run icons` | Render `branding/app-icon.svg` → transparent master PNG + `build/icon.{png,ico,icns}` |
| `npm run plenum -- …` | CLI (`doctor`, `status`, `up`, `down`, `test`, `create`, `remove`, `mcp`) |

Local pack and dist builds are unsigned. GitHub Releases sign and notarize **macOS only**. Update feed notes for maintainers: [`docs/updates-feed.md`](docs/updates-feed.md).

- Disable auto-update: `PLENUM_DISABLE_AUTO_UPDATE=1`
- Resource cleanup timing, in milliseconds: `PLENUM_IDLE_GRACE_MS` (default 10 minutes) and `PLENUM_LONG_RUNNING_MS` (default 8 hours)
- Override the feed: `PLENUM_UPDATE_FEED_URL=https://…/updates/`

</details>

<details>
<summary><b>Repo layout</b></summary>

<br>

| Path | What lives there |
| --- | --- |
| `app/` | Renderer |
| `electron/` | Main process, git ops, lane supervisor, tabs, MCP |
| `bin/plenum.mjs` | CLI + `plenum mcp` (stdio) |
| `branding/` | Icon masters |
| `.agents/` | Shared agent skills, see [`AGENTS.md`](AGENTS.md) |

</details>

## Contributing

Plenum is in early beta and moving fast, which makes it a good time to shape it. Bug reports, ideas, and pull requests are all welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers tests, packing, and a short manual QA walk. The visual rules live in [`docs/design.md`](docs/design.md). By submitting a pull request, you agree to the contribution terms in [`LICENSE`](LICENSE).

<br>

<div align="center">

<img src="branding/plenum-mark.svg" width="32" height="32" alt="">

<sub>Source-available under the <a href="LICENSE">Plenum Source-Available License</a> · <a href="https://plenum.sh">plenum.sh</a></sub>

</div>
