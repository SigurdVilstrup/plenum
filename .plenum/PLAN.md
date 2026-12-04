# Feature plan: ctx-menu-parity

## Goal

Bring Plenum's commit and branch right-click context menus (`openCommitCtxMenu`, `openBranchCtxMenu`) to full workflow parity with modern Mac git clients while staying native to Plenum's Protected/Lanes/Worktrees model. Wires already-implemented backend capabilities (lane creation from commit/branch, rebase lane onto commit, start bisect from commit, editor/Finder actions for lane-backed branches), adds missing daily git & forge actions (merge branch into lane, remote commit/branch links + PR launch, commit patch export, tip shortcuts on graph pills), and fixes rough edges (`Restore this file…` visibility, `Force push` gating, target branch naming, and replacing broken `window.prompt` calls in branch creation from commits).

## User-visible behavior

- **Commit right-click (`openCommitCtxMenu`):**
  - Keep existing actions (`Copy SHA`, `Copy message`, `Check out commit…`, `Create branch here…`, `Create branch copy…`, `Cherry-pick onto <target>`, `Revert commit…`, `Amend…`, `Reset <target> to here…`, `Edit history from here…`, `Create tag…`, `Delete tag <name>…`).
  - **Target-named labels & `…` consistency:** `Cherry-pick onto <target>` (no `…`, runs directly) and `Reset <target> to here…` name the selected lane's branch (or lane name).
  - **Sheet instead of `window.prompt`:** `Create branch here…` and `Create branch copy…` open a standard Plenum sheet (`openBranchNameSheet`) with autofocused/selected name input, Enter/Esc support, and a "Check out" checkbox hidden/forced off on Protected (`lane.isPrimary`), dirty trees, or during bisect.
  - **New lane from commit…:** Opens `openCreateLane({ fromHead: sha })` (existing sheet + `lane.create` `startPoint`). Hidden during bisect.
  - **Rebase `<lane.name>` onto this commit:** Shown when a non-primary, attached lane is selected, not on tip, and not bisecting; runs `runConflictable('lane.rebase', lane, sha, 'rebase', ...)`.
  - **Bisect flow:** Hidden when Protected (`primary`) is selected. When not bisecting, `Bisect from here…` opens a compact sheet (`Mark Bad & start` / `Mark Good & start`) calling `bisect.start` and then opening `openBisectSheet(lane)` so the user immediately sees next-step guidance for the second bound. While `boardBisecting()` is true, `openCommitCtxMenu` offers `Mark Good`, `Mark Bad`, `Skip`, and `Bisect…` directly.
  - **Copy remote link:** Shown when a supported remote web URL resolves from `board.origin`, copying e.g. `https://github.com/owner/repo/commit/<sha>`.
  - **Create patch…:** Opens a compact patch sheet (`commit.formatPatch`) with **Save `.patch`…** (native save dialog via `os.savePatch` defaulting to `<sha7>-<slug>.patch`) and **Copy patch** (`clipboard.write`), handling empty patches cleanly.
  - **Restore `<basename>`:** Only shown when a file diff is currently open (`state.filePane?.path || state.changes?.path`) and `!bisecting`, displaying the filename without `…` (direct action).

- **Branch right-click (`openBranchCtxMenu`):**
  - Keep existing actions (`Checkout branch` / `Check out` / `Select worktree`, `Overview…`, `Copy name`, `Fetch`, `Push to <remote>`, `Pull from remote`, `Open as lane…`, `Pin to top`/`Unpin`, `Rename…`, `Rebase <lane> on <branch>`, `Rebase <holder> onto…`, `Delete…`), with Mutate actions gated on `!boardBisecting()`.
  - **Graph-pill tip actions:** When `openBranchCtxMenu` is triggered from a graph ref pill (`tipSha` from `[data-commit]` or `br.head`), insert a compact `.ctx-sep` group right after `Copy name` (always above `Delete…`) with `Copy tip SHA`, `Create tag…`, and (when `!onTip && lane?.branch !== br.name && !detached && !bisecting`) `Reset <target> to tip…`.
  - **Open in `<editor>` / Reveal in Finder:** Shown for lane-backed branches (`br.hasLane`, resolving `holder = laneByIndex(br.laneIndex)`), matching `openLaneCtxMenu`.
  - **New branch from here… / New lane from here…:**
    - `New branch from here…` opens `openBranchNameSheet` targeting `br.head || br.name` (supports creating a branch off any local/remote tip without checking it out first; checkout option disabled on Protected/dirty/bisecting).
    - `New lane from here…` opens `openCreateLane({ fromHead: br.name, baseLabel: br.name, lede: ... })` (fixes `openCreateLane` so non-SHA `fromHead` values are not truncated to 7 chars and receive branch-appropriate copy).
  - **Merge `<br.name>` into `<lane.name>`:** Shown when `lane && !lane.isPrimary && lane.branch !== br.name && !boardBisecting()`, running `runConflictable('lane.mergeBranch', lane, br.name, 'merge', ...)` directly onto the selected lane.
  - **Remote link & Start PR:** When remote web URL resolves (`board.origin?.url` or upstream remote):
    - `Copy remote link` (shown when `br.remote || br.hasRemote`).
    - `Start pull request…` (shown for non-team branches when `br.remote || br.hasRemote` — opens `os.openExternal(prUrl)` pointing at compare/PR URL; notes if local has unpushed commits).
  - **Force push gating:** Only show `Force push` on non-lane local branches when `(br.hasRemote || Boolean(br.upstream)) && (branchHasPush(br) || branchIsDiverged(br) || (br.upstreamBehind || 0) > 0)`.

- **Empty / first-run / offline:** Repos without an `origin` remote or with non-forge local paths simply omit remote link / PR items (no broken links or disabled clutter).
- **Errors / conflicts:** `lane.mergeBranch` uses `conflictPayload` and feeds the existing conflict walk (`runConflictable`) identically to `lane.rebase`. Dirty-tree checks block unsafe merges with a clear error message.
- **Keyboard / shortcuts:** Standard `ctx-menu` dismissal (Esc / click outside) unchanged; sheets support Enter to submit and Esc to close.

## Scope

| In | Out |
| --- | --- |
| Commit & branch right-click menu additions and rough-edge fixes | GitKraken-specific Cloud Patch |
| `lane.mergeBranch` IPC + `ops.mjs` implementation + conflict walk | Graph-column visibility filters (`Hide`, `Pin to Left`, `Solo`) |
| `commit.formatPatch` + `os.savePatch` (copy or save `.patch`) | Full in-app PR creation API/form (opens forge compare/PR page externally) |
| Pure remote web-URL builder (`app/lib/remote-urls.js`) + tests | Changing `openLaneCtxMenu` or tag context menu beyond consistency |
| Replace `window.prompt` in `createBranchAtCommit` / `copyBranchAtCommit` | Changing `window.prompt` in unrelated Settings/Reflog tabs |

## Touch list

- `app/lib/remote-urls.js` (new) — pure parser for GitHub, GitLab, Bitbucket, and Gitea/Forgejo SSH/HTTPS remote URLs → `commitUrl`, `branchUrl`, `comparePrUrl`, `hostLabel`.
- `app/lib/remote-urls.test.mjs` (new) — unit tests for SSH/HTTPS/custom-port/subgroup URLs & edge cases.
- `app/main.js` — update `openCommitCtxMenu`, `openBranchCtxMenu`, `el.graph` `contextmenu` handler; add `openBranchNameSheet`, `openCommitBisectSheet`, `openCreatePatchSheet`; gate `Restore this file…` and `Force push`; wire `New lane`, `Rebase onto commit`, `Merge into lane`, remote links, PR link, editor/Finder on lane-backed branch rows.
- `app/styles/app.css` — optional `.ctx-subhead` tiny label style if used for the graph-pill tip section (or plain `.ctx-sep` to keep menu height minimal).
- `electron/git/ops.mjs` — add `mergeBranchIntoLane(root, laneIndex, branch, opts)` and `formatCommitPatch(root, laneIndex, sha)` (plus `branchAtCommit` accepting any valid commit/branch ref or branch helper).
- `electron/main.mjs` & `electron/preload.cjs` — expose `lane.mergeBranch`, `commit.formatPatch`, `os.savePatch` (save dialog + write `.patch`).
- `electron/git/more-ops.test.mjs` — tests for `mergeBranchIntoLane` (clean merge, conflict payload, protected guard, dirty guard) and `formatCommitPatch`.

## Risks

- **Regressions:**
  - `openCommitCtxMenu` / `openBranchCtxMenu` getting too tall on small windows (`.ctx-menu` already has `max-height: calc(100vh - 16px); overflow-y: auto;`, and grouping `Create patch…` + `Bisect from here…` as single entries keeps item count reasonable).
  - Non-SHA refs passed to `branchAtCommit` if `assertSha` rejects branch names — resolve via `git rev-parse --verify` or pass `br.head` (or allow ref resolution safely in `ops.mjs` rejecting `-` / `..`).
- **Lane / protected assumptions:**
  - `mergeBranchIntoLane` refuses `lane.isPrimary` (Protected merges stay on `Finish…` / `mergeLaneIntoMain` so Protected guardrails remain intact).
  - `bisect.start` already refuses Protected; UI hides or clearly explains when Protected is selected.
- **MCP / CLI surface:** No MCP tool schema changes needed; `lane.mergeBranch` is UI-only and never bypasses agent `force` restrictions.

## Verify

- [ ] Manual UI walk in `npm run dev` on `tmp/smoke-repo` / test repo:
  - Right-click commit on Protected and on a feature lane (verify labels, `New lane`, `Rebase onto commit`, `Bisect from here…`, `Create patch…`, `Copy remote link`, `Restore <file>…` hidden when no diff open, `Create branch here…` sheet works).
  - Right-click branch in sidebar (local, remote, lane-backed) and on graph branch pills (verify `Open in editor` / `Reveal`, `New branch from here…`, `New lane from here…`, `Merge into <lane>`, `Copy remote link`, `Start pull request…`, `Force push` hidden when clean/synced, graph-pill tip shortcuts).
- [ ] `npm test` + `node .agents/skills/plenum-dev/scripts/feature-check.mjs 2`
- [ ] UX edge cases: dirty worktree merge error, merge conflict walk triggers cleanly, repo with no `origin` hides remote/PR items, detached HEAD hides invalid mutations.
- [ ] Technical review notes addressed.

## Open questions

- None blocking.
