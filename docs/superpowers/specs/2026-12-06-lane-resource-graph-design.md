# Lane resource graph and shared instances (GH #194)

Status: draft for approval. Supersedes the "named run preferences" shape in the issue; keeps its acceptance spirit (partial stacks, startable from board, CLI and MCP, visible in status).

## Intent

A lane today is one `run` command plus an optional repo-wide `shared`. On a multi-app monorepo a lane usually needs only a slice of the stack, and running three full stacks needs a very large machine. Goal: **a lane runs only what its own work changes, borrows everything else from a copy already running, and the developer never has to design that layout.** Plenum works out the cheapest set of running instances that satisfies every lane, and keeps it that way as lanes come and go.

## Goals

- Recipe describes **resources** (infra, backend, web, …) with what each needs. Plenum knows the graph.
- **Start guide** on first Start of a lane: "What will you change in this lane?" One checkbox per resource. Checked = this lane gets its own instance (own code, restartable on its own). Unchecked = borrowed. Editable any time; changing it on a running lane starts/stops/repoints with a visible load state.
- **Planner** chooses instances: share by default, start only what is missing, consolidate duplicates (two lanes that would run identical code for a resource share one instance). Dependencies start first (frontend needs backend needs infra).
- **Cleanup**: instances Plenum started that nothing depends on stop after a grace period; things the user started (Protected, a lane) only get "long-running, nothing uses it" hints.
- **Protected setting** (Settings → Lane): *Protected stays isolated* (default: it only runs its own full stack; the planner starts a separate baseline instance, outside every lane, for lanes to share) or *Protected may share* (its running resources can serve lanes).
- Same engine for board, CLI (`plenum up <lane> --with web,api`) and MCP (`lane.up` with `resources`), since all go through `prepareUp`. `lane.status` reports per-lane resources and which instance each uses.
- Resource graph visible and editable in Settings → Lane (graph view + row per resource); lane setup proposes a first draft.
- Back-compat: a manifest with only `run` / `shared` is a one-resource recipe and behaves exactly as today.

## Non-goals

- Replacing the repo's own orchestrator (Aspire etc.). Plenum runs one command per resource.
- A stable-address proxy. Deliberately out for now (see Approaches); recipes use `{resource.<name>.url}` so one can be added later without recipe changes.
- Feature lanes lending resources to other feature lanes. Only the baseline (Protected, or a separate baseline instance) lends.
- Auto-detecting changed code from the diff. The developer says what they will change.
- Changing worktree semantics.

## Anti-goals

- Making the user hand-build a hierarchy or pick instances.
- Silent surprises: no instance is stopped or moved without a notice; no lane's data is lost to a consolidation.
- Auto-stopping anything the user started themselves.

## Constraints

- All starts already pass through `prepareUp` (`electron/lane/supervisor.mjs`); UI, CLI and MCP must keep sharing that one path. `force` stays refused for agents.
- Ports are `base + offset × slot`, stored per lane, Protected = slot 0, optional `ports.slots` cap. Instances need ports of their own (their own slot), not the slot of whichever lane started them.
- State shared between app, CLI and MCP lives in the run registry (alongside `slots`, `prereqsDone`), not renderer prefs.
- `shared` keeps its meaning: supervised once, clean env, survives lane Stop. It is effectively the infra resource.
- YAML subset parser and the comment-preserving patcher (`manifest-patch.mjs`) must handle the new nested keys.
- Assumption to verify with the first real recipe: each resource can be started alone by a command or orchestrator profile. Resources that can only start together are grouped into one resource.

## Approaches considered

1. **Named run presets** (`preferences:` each with its own `run`; the issue's sketch). Smallest change. Rejected as the end state: it cannot share instances between lanes, which is the memory problem. Superseded.
2. **Resource graph + planner** (chosen). Recipe declares resources and `needs`; lanes declare which resources they own; planner decides instances. Handles sharing, consolidation, cleanup.
3. **Stable proxy per resource** so consolidation never restarts a frontend. Rejected for now: needs a supervised background process outliving the app, drops connections on switch anyway, and hard-coded ports (OAuth callbacks) bypass it. Revisit if frontend restarts during consolidation prove annoying.

## Design

### Recipe

```yaml
version: 1
resources:
  infra:   { run: "orch --profile=db",      ready: [5432] }
  backend: { run: "orch --profile=backend", ready: [5055], needs: [infra],   provides: API_URL }
  web:     { run: "orch --profile=web",     ready: [5001], needs: [backend] }
protected: shared        # or: isolated
```

- `{resource.<name>.url|port}` resolves to the address of the instance a lane actually uses.
- Top-level `run` / `shared` remain valid and map to a single resource / infra.
- Preference-style presets (named subsets like "web only") may still exist as saved checkbox selections; not required for v1.

### Planner

- Input: running instances, each lane's owned resources, the graph, the Protected setting.
- Rule: an instance is shared by lanes only if they would run the same code for that resource. Owned = own instance in the lane's worktree. Not owned = borrow the baseline instance (Protected's if it may share, else a Plenum-started baseline).
- Starts missing dependencies first; waits on `ready`.
- Consolidation: when a new lane makes an existing private instance redundant, start the shared one, repoint the affected lanes (their dependents restart), stop the private one, with a load state and notice. If it proves too disruptive, fall back to a one-click "Consolidate".
- Stopping a shared instance that other lanes use asks first.

### Ports

Each resource declares its port names in `ports.expose` as today. An instance's ports are `base + offset × slot`, where the slot is that of the worktree the instance runs from: a lane-owned instance uses the lane's slot, Protected's uses slot 0. Since only the baseline lends, nothing ever depends on a lane-owned instance, so removing a lane never forces a move. When Protected is isolated, the separate baseline instance takes one reserved slot that counts against `ports.slots`. A lane's env is mixed: its own slot for resources it owns, other instances' addresses via `{resource.x.url}`. Moving a lane to another instance restarts its dependents because their env changes.

### Start guide and board

- Guide opens on first Start; reopens from the run strip's menu. Shows per resource: checkbox, port, what it borrows from, and an estimated memory line once measured.
- Run strip shows the active resource set; lane list shows borrowed vs owned.
- Board tree: Infrastructure is the root, since everything depends on it. Under it: Protected, then any Plenum-started shared instance (e.g. `backend`, labelled "started by Plenum") with the lanes that use it nested one level deeper, then lanes that run their own full stack. With sharing on, lanes that borrow from Protected nest under Protected instead. Lane rows stay plain (name + one line like "web · api from backend"); no per-resource rows and no per-lane dependency panel.
- Resource numbers in the lane list (memory per row, total in the panel footer) are opt-in from the Resources page, off by default.

### Cleanup and visibility

- Uptime and dependents per instance; "long-running, nothing uses it" hint for user-started instances; auto-stop (with notice, after a grace period) for Plenum-started instances with no dependents.
- Resources page: memory (budget bar), CPU and uptime per instance from the process tree; flags a lane that grows heavy.

## Stages (build order on one feature lane; the whole feature ships in one squash-merge, #194)

1. Resource graph in the manifest: parse/patch/tests, Settings → Lane graph and row editor, `repo.doctor` hint, docs. One-resource recipes unchanged.
2. Start guide, planner and instance ports, CLI `--with`, MCP `resources`, `lane.status` fields.
3. Live consolidation and load state.
4. Cleanup hints, auto-stop, Protected setting.
5. Memory per instance.

## Calls made while writing (check these)

- **Instance identity is the worktree it runs from.** No SHA comparison. A borrowed resource runs Protected's code, not the lane's; "same code" just means "the baseline's worktree". Consolidation moves lanes onto the baseline instance.
- **Protected is an ordinary owner of every resource** (slot 0) and starts through the same per-resource commands. A one-resource recipe is today's behavior. Anything already answering `ready` (started from a terminal, or only part of the stack) is treated as external, like `shared` today.
- **Infra is never lane-owned in v1.** It is a resource marked `shared: true` (or the existing top-level `shared:`), supervised once from the primary checkout; lanes with schema changes use the existing drift check and `services` snapshot modes. Owning a resource does not force its dependents or needs to be owned; the guide warns on odd combinations.
- **Consolidation is automatic**, planned first and applied step by step with each step visible; a failed step leaves that lane `failed` with the log tail, as starts do today.
- **No saved selection (CLI/MCP/first start without the guide):** the lane owns everything, which is today's behavior. `--with` / `resources` overrides. Changing a running lane's set via MCP falls under the existing `run` permission.
- **Registry marks each instance `startedBy: plenum | user`.** Auto-stop only touches `plenum`; "nothing depends on it" counts running lanes only.

## Left to the builder

Exact key names beyond the sketch; storage layout of instances in the registry; how doctor proposes resources from an AppHost; copy and layout of the guide within `docs/design.md`; the grace period.

## Open

- Protected is isolated by default (decided). Sharing is opt-in.
- Whether consolidation is automatic or one-click (my call: automatic with a notice; confirm after trying it).

## Rulings added while planning

- With `resources` declared and valid, every lane (Protected included) starts through the resource path and `run` is ignored; invalid resources fall back to `run` with a warning. Instances run detached under the log tee (a log tab per instance), not in a PTY.
- Plan and real-services test plan: `docs/superpowers/plans/2026-12-06-lane-resource-graph.md`.
