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
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3d9a8b?style=flat-square" alt="MIT license"></a>

<br>

[**Website**](https://plenum.sh) &nbsp;·&nbsp;
[**Quick start**](#quick-start) &nbsp;·&nbsp;
[**Windows from source**](#windows-from-source) &nbsp;·&nbsp;
[**Linux from source**](#linux-from-source) &nbsp;·&nbsp;
[**Lanes**](#lanes) &nbsp;·&nbsp;
[**Agents & MCP**](#agents--mcp) &nbsp;·&nbsp;
[**Contributing**](CONTRIBUTING.md)

<br>

<a href="https://plenum.sh"><img src="site/board.jpg" alt="The Plenum board: protected main, lanes, and worktrees side by side" width="900"></a>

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

Public downloads are **macOS only**. On Windows or Linux, build from source below. Older Windows installers on the update feed are frozen and will not receive further updates.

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
| `repo.doctor` | Check the repo and return findings, origin audit, diff, and `agentPrompt` |
| `lane.create` | Create a new lane |
| `lane.up` / `lane.down` | Start or stop a lane's runner |
| `lane.test` | Run the lane's `test` command |
| `lane.status` | Compact board summary (`detail: true` for commits, branches, and dirty files) |
| `lane.logs` | Tail a lane's run log |
| `lane.remove` | Remove a lane |
| `shared.status` / `up` / `down` / `logs` | Inspect, start, stop, and read logs for `shared:` infrastructure |
| `manifest.reference` | Return the authoritative `.plenum/lane.yaml` schema and env contract |

You decide what agents may do under **Settings → Agents** (`~/.plenum/agents.json`). By default they can start, stop, test, and create lanes; remove is allowed; writing `.plenum/lane.yaml` is off. Agents never get `force`.

The same verbs from a terminal (`plenum --help`, or `man plenum` after Add to PATH):

```bash
plenum doctor [path]
plenum create <name> [path]
plenum repair <lane> [path]
plenum up <lane> [path]        # lane 0 is protected
plenum status --json [path]
plenum test <lane> [path]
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
| `site/` | Landing page for plenum.sh |
| `.agents/` | Shared agent skills, see [`AGENTS.md`](AGENTS.md) |

</details>

## Contributing

Plenum is in early beta and moving fast, which makes it a good time to shape it. Bug reports, ideas, and pull requests are all welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers tests, packing, and a short manual QA walk. The visual rules live in [`docs/design.md`](docs/design.md).

<br>

<div align="center">

<img src="branding/plenum-mark.svg" width="32" height="32" alt="">

<sub>Free and open source under the <a href="LICENSE">MIT license</a> · <a href="https://plenum.sh">plenum.sh</a></sub>

</div>
