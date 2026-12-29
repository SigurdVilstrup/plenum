# Agents

Plenum is a git client for parallel work on macOS (Windows/Linux: build from source). A **lane** is a worktree with Plenum’s runner set up (`.plenum/lane.yaml` + Open as lane / create); plain worktrees sit under Worktrees until then. One board for Protected / Lanes / Worktrees, commit / push / pull / rebase / merge with a conflict walk, plus CLI and a local MCP server.

## This repo is public

The source is readable by anyone (source-available, see `LICENSE`). That covers code, comments, commit messages, branch names, docs, issues and PRs. Weigh it in every decision, not only before pushing.

- Do not discuss or document here. Plans, specs, design debates, mocks, test notes and roadmap live in private repos next to this one (`../plenum-site`, `../plenum-team`; workspace rules in `../AGENTS.md`).
- Comments and commits say what the code does and why it matters to a user. No internal reasoning, no private names, no local paths.
- Never copy anything from the private repos in here unless it is meant to be public.
- Unsure whether something can be public? Treat it as private and ask.

## Layout

- `app/` — renderer
- `electron/` — main process, git ops, lane supervisor, tabs, MCP, agent wiring
- `bin/plenum.mjs` — CLI and `plenum mcp` (stdio)
- `branding/` — icon masters (`npm run icons`)
- `.agents/skills/` — shared skills (any agent that reads agentskills.io `SKILL.md`)
- Landing / guides / blog — private sibling repo `../plenum-site` (not in this tree)

## Commands

```bash
npm install
npm test
npm run smoke:init
PLENUM_OPEN="$PWD/tmp/smoke-repo" npm run dev
npm run plenum -- doctor .
```

Do not commit secrets (`.env`, certs, tokens). Prefer `fixtures/` and `tmp/smoke-repo` over real customer repos in examples.

## Development

Applies to every agent working in this repo (not Cursor-only). Full feature checklist: `.agents/skills/plenum-dev/SKILL.md`.

### Lanes

- **New feature** → always create a **new lane** and work there (`lane.create` / board / `plenum create`). Do not build features on protected.
- **Small fix** → protected is fine; **commit right away** when done.
- Unsure feature vs fix? Ask once. New UX surface or multi-file design → feature lane.

### Commits are public updates

The source is public (source-available, see `LICENSE` — not open source). In-app **What’s new** comes from conventional commit subjects on the update feed (`latest-mac.yml`), not from GitHub’s auto release body.

- Only `feat:`, `fix:`, and `perf:` (optional scope / `!`) ship in What’s new. The type/scope is stripped — users see the description only (`fix(ui): quieter remove` → `quieter remove`).
- `chore:`, `docs:`, `ci:`, and unprefixed subjects stay in git history but never appear in the feed.
- Write the description for outsiders: what changed and why it matters. If a change is disruptive, say so in the description — `!` is stripped and not shown.
- No WIP noise, secrets, local paths, or private shorthand.
- When squash-merging a lane, use `feat: …` and mark a **feature that has been added**, not a dump of intermediate commits.

### Feature work

Plan → review the plan (UI, UX, technical) → implement → test UI/UX/technical with subagents → actually look at the UI → land review fixes → **ask** whether to squash-merge into main now or wait. Never merge a feature lane without that ask.

Helpers (Node 18+): `.agents/skills/plenum-dev/scripts/` — `feature-start.mjs`, `feature-check.mjs`, `commit-msg-check.mjs`, `squash-draft.mjs`. Plan + review stubs under `.agents/skills/plenum-dev/references/`.

## MCP

The desktop app writes `~/.plenum/bin/plenum` on launch. Any MCP client can use:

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

Tools: `repo.doctor`, `lane.create`, `lane.up`, `lane.down`, `lane.test`, `lane.exec`, `lane.status`, `lane.remove`, `lane.finish`, `secrets.get`, `manifest.reference`. Defaults (Settings → Agents → What agents may do) allow start/stop/test/create; remove is Allow; merge (`lane.finish`) is Never, and it squashes only unless merge commits (`mergeCommits`) are allowed; writing `.plenum/lane.yaml` is Never; exposing secret values (`secrets.get`) is Never. Agents never get `force` on `lane.up`. `lane.remove { force: true, reason }` on an unsafe lane doesn't remove anything: it asks the user in Plenum (Remove or Decline on the notification, or the usual Remove sheet), and only the user's answer removes it. Agents only write a manifest in a repo that has none. After `repo.doctor`, always read and follow `agentPrompt` — writing the recipe does not wire the app. `repo.doctor { features }` picks what the brief covers (`ports` always, plus `shared`, `resources`, `secrets`, `data`, `origins`; default is what the scan detects); the MCP prompt `setup` wraps it.

Secrets: `env.copy` copies existing files from Protected into a lane on create/repair; `env.from` lists key names only — values live in Settings → Secrets and are injected into process env on Start/Test/exec (not written as `.env`). Use them by name through `lane.exec` / `lane.test` / `lane.up`; Plenum output shows `[secret:NAME]` instead of values. MCP `secrets.get` returns declared values only when Expose secret values to agents is Allow **and** that key has Agents can read on in Settings → Secrets (off by default); never echo them. See `agentPrompt` / `manifest.reference`.

## Skills

- `plenum-dev` — feature vs small-fix lanes, commits-as-updates, plan → review → implement → subagent tests → squash ask. See `.agents/skills/plenum-dev/SKILL.md`.
- `plenum-release` — ship desktop updates without breaking OTA self-heal: `npm run release:check` (pack + launch + updater/feed invariants) before any version tag; CI blocks publish if the loop is broken; verify https://plenum.sh/updates/. See `.agents/skills/plenum-release/SKILL.md`.
- `avoid-ai-design` — audit/rewrite frontend that reads as generic AI UI. See `.agents/skills/avoid-ai-design/SKILL.md`.
- Landing screenshot / guide videos — live in `../plenum-site` (`.agents/skills/plenum-screenshot`, `plenum-guide-video`); they launch this app via `PLENUM`.

## Design

Visual contract: [`docs/design.md`](docs/design.md). Action → icon lexicon: [`docs/icons.md`](docs/icons.md). Product docs for humans: [`README.md`](README.md), [`CONTRIBUTING.md`](CONTRIBUTING.md).
