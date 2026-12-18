# Agent lane setup by feature

## Why

Lane setup's "Or ask your agent" copies one ~150-line brief that covers every feature (ports, shared infra, resources, secrets, migrations, OAuth origins) whether the repo needs it or not. The user wants to pick the features, get a brief tailored to them, and have it delivered through the Plenum MCP so the paste is one short line ("Plenum setup with flags").

## Goals

- Independent feature switches (not a ladder): `ports` (always), `shared`, `resources`, `secrets`, `data`, `origins`.
- Default = detected from the scan; explicit list overrides.
- Same result from MCP `repo.doctor`, MCP prompt `setup`, CLI `plenum doctor --features`, and the wizard.

## Non-goals

- Persisting feature picks per repo (add if users re-tick the same boxes).
- A new scanner or a separate `repo.setup` tool.

## Approaches

1. **`features` arg on `repo.doctor` + one-line copy** (picked). Reuses the scan and the existing `agentPrompt` path.
2. Separate `repo.setup` tool: duplicates doctor; two things to keep in sync.
3. MCP prompt only: client support is patchy (works in Claude Code, not everywhere). Kept as a thin extra on top of 1.

## Design

- **Detection** (`doctor.mjs` → `detected` features in the result):
  - `ports`: always.
  - `shared`: compose file, Aspire, or recipe has `shared` / shared resources.
  - `resources`: Nx, Aspire/apphost, or recipe already has `resources`.
  - `secrets`: untracked `.env` files, or recipe has `env.from` / `env.copy`.
  - `data`: recipe has `data`, or a common migrations folder exists (`migrations`, `prisma/migrations`, `db/migrate`, `alembic`, `Migrations`, `supabase/migrations`).
  - `origins`: origin/OAuth hits.
- **Brief** (`agent-prompt.mjs`): `buildAgentPrompt(ctx)` takes `ctx.features` (default all, so the current tests and callers are unchanged). Sections and rule lines are gated per feature. Static-bundle advice stays automatic (detected frontends). The header lists the features included and the ones left out, so the agent knows it can ask for more.
- **MCP**: `repo.doctor` gets `features: string[]` (unknown names rejected with the valid list). Result carries `features` (used) and `detectedFeatures`. The server declares `prompts` capability with one prompt `setup` (arg `features`, comma-separated, optional) whose message tells the agent to call `repo.doctor` with those features and follow `agentPrompt`.
- **CLI**: `plenum doctor --features ports,secrets [path]`.
- **Wizard**: the "Or ask your agent" section gets feature checkboxes (ports locked on), pre-ticked from `detectedFeatures`. Copy copies one line: `Use the Plenum MCP: call repo.doctor with features ports, secrets and follow agentPrompt.` "Show prompt" shows the full tailored brief, rebuilt by re-invoking doctor with the ticked features only when the prompt is opened (a rescan can take seconds; Copy needs no rebuild since it is one line).

## Left to the builder

- Exact wording of gated lines; checkbox styling per `docs/design.md`.
