# Feature plan: fast-git-ops

## Goal

Make git actions and board refreshes in Plenum dramatically faster—both in **actual wall-clock execution** and **perceived UI responsiveness**—by eliminating redundant pre/post full-board reloads and network `ls-remote` probes on local operations, cutting `loadBoard` process-spawn waterfalls, suppressing self-triggered `.git` watcher/focus fetch storms, and adding optimistic staging + queued rapid actions + consistent phase feedback in the UI.

## Measured Baseline (Before)

- `ops.stageLaneFiles` (1 file, 2-worktree GH repo): **2,310–2,643 ms** (`94` git spawns; `git add` itself is **17.2 ms**; `2 × loadBoard(full)` + `2 × git ls-remote` = **1,153 ms**).
- `ops.commitLane`: **2,283–2,663 ms** (`2 × loadBoard(full)` + mid-op watcher refreshes).
- `ops.pushLane` / `ops.pullLane` (GH remote): **4,190–4,447 ms** / **2,888–2,980 ms**.
- `loadBoard(full)` on Plenum (`6` worktrees, `8` branches, `125` commits): **1,372–1,418 ms** (`102` git spawns, incl. `6× git submodule status` = **573 ms** with zero submodules, `1× ls-remote` = **400 ms**).
- `loadBoard(light)` on Plenum: **460–533 ms** (`63` git spawns, incl. `6× git submodule status` = **626 ms**).
- `window` `focus` refresh: **1,866–1,996 ms** (triggers `fetch: true` + `tier: 'full'` every 15s).
- Live UI contention: every `stage`, `commit`, `push`, and `pull` triggered **2–4 mid-op `repo.changed` refreshes** (including a **1,851 ms** concurrent `full + fetch` during `push`), and clicking `+` on a second file 30 ms after the first was **dropped** (`bDisabledAt30ms: true`, `bStillUnstaged: true`).

## Target Outcomes

- Local staging/unstaging (`lane.stage`, `lane.unstage`): **<16 ms** perceived UI response (optimistic update + queued IPC), **<80 ms** backend round-trip.
- Local commit (`lane.commit`, excluding user git hooks): **<200 ms** end-to-end.
- `loadBoard(light)` (no submodules): **<100 ms**; `loadBoard(local)` (full local graph/branches/readiness without network `ls-remote`): **<300 ms** on Plenum-sized repos.
- Zero mid-op watcher storms during Plenum-owned mutations; `focus` never blocks local status updates on a remote `git fetch`.

## User-visible behavior

- **Happy path**:
  - Clicking `+` / `−` on files (or section `Stage all` / `Unstage all`) in the Uncommitted pane moves items between Unstaged and Staged immediately (<1 frame) without disabling sibling file rows or firing per-file toast spam; rapid clicks on multiple files queue cleanly and execute in order.
  - Committing, stashing, reverting, checking out, creating/removing lanes, merging, and rebasing complete noticeably faster with no mid-op flicker.
  - Focusing the window picks up dirty working-tree edits immediately via fast local status, while a non-blocking background `fetch` (20s cooldown) refreshes remote `↓` counts silently if remote refs changed.
  - Multi-step / network operations (`rebase`, `merge`, `finish`, `checkout`, `create`) show honest phase labels (`Stashing…`, `Switching…`, `Creating worktree…`, `Running setup…`, `Merging…`, `Removing lane…`, `Restoring…`) in `#op-busy`’s `.detail` slot, while inline toolbar busy buttons (`pull`, `push`) stay spinner-only (no text reflow per `docs/design.md`) with updated `title` tooltips.
- **Empty / first-run**:
  - Initial `tabs.open` / `board.get` still loads full board + origin health (`probeOrigin`) so onboarding (`maybePromptProtected`), origin status pills, and branch readiness work identically on first open.
- **Errors / conflicts**:
  - If an optimistic stage/unstage IPC fails, remaining queued WIP actions for that lane abort cleanly, optimistic state rolls back to the last confirmed snapshot (or reconciles via a quiet `light` refresh) on the originating `tabId` / `warmTabs` entry without clobbering `state.commitDraft`, and shows an error toast.
  - Background `repo.fetch` failures (offline/VPN) fail silently with no toast spam and never set `state.busy` (keeping `⌘Z` responsive).
  - Conflict sheets (`CONFLICT`), `PUSH_REJECTED`, `FORCE_LEASE_REJECTED`, and `removeLane` safety gates (`safe` readiness via `isPatchMerged`) behave identically.
- **Keyboard / shortcuts**:
  - `⌘↩` / `Enter` commit chords in WIP row and Changes panel claim `beginOp('commit')` immediately (guarding against double-submit) and await/drain the lane’s pending WIP queue before invoking `lane.commit`, ensuring the committed index matches what the user just staged.
  - Focus and cursor/selection in `.commit-msg` (and `.fx-scroll` scroll offsets) stay intact while WIP trees update.

## Scope

| In | Out |
| --- | --- |
| Lightweight pre-op context helpers (`resolveLaneContext` / `resolveRepoContext`) in `electron/git/board.mjs` replacing pre-op `loadBoard(root)` across `ops.mjs`, `hunks.mjs`, `tags.mjs`, `remotes.mjs`, `undo.mjs`, `bisect.mjs`, `reflog.mjs`, `submodules.mjs`, and `electron/main.mjs` (`lane.remove`) | Rewriting git in libgit2 / native bindings |
| `tier: 'local'` + tiered post-op board reads (`light` when still dirty / on stage; `local` for commit/branch/merge/rebase or when unstage/revert/stash transitions a lane to clean `dirty === 0`; `full` for initial open/explicit refresh/remote ops) | Changing `lane.status` / `loadBoard()` default `tier: 'full'` contract for MCP/CLI callers |
| `loadBoard()` speedup: `.gitmodules` guard on `submodule status`, pure-fs bisect check, `rev-list --left-right --count` combining ahead+behind in `listBranches`, parallelizing preamble / per-lane / `history()` git spawns | Changing `board` JSON schema or graph layout semantics |
| Testable `board-coord` + ref-counted `watchRepo` mutation suppression (`DEBOUNCE_MS` cooldown + timer cancellation) + `boardSeq` stale-response guards across `settleBoard`, `warmRefresh`, `tabs.select`, `openRemoveSheet`, `renderCleanup` | Adding a full recursive worktree file watcher (FSEvents on entire repo) |
| Decoupled non-blocking `repo.fetch` IPC (preload-allowlisted, `tabRoot`-validated, 20s focus cooldown, silent failure, ref-change check so no-op fetches skip `repo.changed`) | Changing remote-health probe logic (`probeOrigin` redirect detection) |
| Extracted `app/lib/wip-queue.js` optimistic WIP staging + per-lane queue (separate from `opsByTab`, drained before *all* index/worktree-mutating ops and `undoLast`), deferred intermediate settles, `.changes-tree` in-place patching (preserving `.commit-msg` focus), and `op.progress` wiring incl. `lane.create` | New UI panels, modals, cards, or visual redesign |

## Touch list

- `electron/git/board.mjs` —
  - Add `resolveLaneContext(root, laneIndex, { needDirty, needTeam, needAllLanes })` / `resolveRepoContext(root)` for fast pre-op resolution (keeping `listWorktrees()` for ops that validate cross-lane checkouts/branches/stashes).
  - Formalize `tier: 'light' | 'medium' | 'local' | 'full'` in `loadBoard`: `'local'` sets `contentCounts = true`, `wantCherry = true`, `wantHistory = true`, `wantOrigin = Boolean(fetch)` (skips `probeOrigin` network `ls-remote` unless `fetch: true`). Keep `'full'` as default.
  - Guard `git submodule status` behind `fs.existsSync(path.join(tree.path, '.gitmodules'))`.
  - Replace per-worktree `rev-parse --git-dir` bisect spawn with pure-fs `.git` resolution.
  - Combine `listBranches` ahead/behind `rev-list --count` pair into one `rev-list --left-right --count ${teamRef}...${b.name}` per local branch (parsing `[behind, ahead]` in the same order as line 489).
  - Parallelize independent git calls in `loadBoard` preamble, per-worktree block, and `history()` (`laneSets`, `orphanSets`, `unpushed`).
- `electron/git/board-coord.mjs` (new) —
  - Extract `boardCacheKey` (`'light' | 'medium' | 'local' | 'full'`, never aliasing `'local'` with `'full'`), `boardInflight` deduplication (only `'full'` satisfies `'light' | 'medium' | 'local'`), and `mutationSeq` / active-mutation ref-counting (`beginMutation(root)`, `endMutation(root)`, `runBoardLoad(root, opts, loader)`), evicting pre-mutation `boardInflight` entries on mutation so post-mutation reads never join stale pre-mutation work.
- `electron/git/ops.mjs`, `electron/git/hunks.mjs`, `electron/git/tags.mjs`, `electron/git/remotes.mjs`, `electron/git/undo.mjs`, `electron/git/bisect.mjs`, `electron/git/reflog.mjs`, `electron/git/submodules.mjs` —
  - Replace pre-op `loadBoard(root)` with `resolveLaneContext` / `resolveRepoContext` (keeping `removeLane`’s `isPatchMerged` readiness gate via `tier: 'local'` when `!force`, and eliminating duplicate `loadBoard` hops inside `finishLane`).
  - Return the narrowest sufficient post-op `loadBoard` tier: `'light'` for `stageLaneFiles` (or `unstageLaneFiles`/`revertLaneChanges`/`stashLane`/`applyHunk`/`cleanUntracked` only when post-op lane `dirty > 0`); `'local'` whenever a dirty lane transitions to `dirty === 0` (so real `isPatchMerged` readiness is computed—never guessing `'safe'`) and for `commitLane`/`amendLane`/`resetLane`/`checkoutBranch`/`branchAtCommit`/`copyBranchLane`/`createLane`/`removeLane`/`rebaseLane`/`mergeLaneIntoMain`/`finishLane`/`tag.*`/`undo.*`/`conflictContinue`/`conflictAbort`; `'full'` for `pushLane`/`pullLane`/`pushBranchToRemote`/`updateBranchFromRemote`/`deleteBranch` remote/`pushTags`/`pushAllBranches`.
- `electron/git/watch.mjs`, `electron/preload.cjs`, `electron/main.mjs` —
  - Add per-normalized-root active mutation ref-counter + timer cancellation + post-`endMutation` cooldown (`>= DEBOUNCE_MS`) in `watch.mjs` so Plenum’s own `.git` writes do not fire self-triggered `repo.changed` storms.
  - Remove the duplicate `loadBoard` in `ipcMain.handle('lane.remove', ...)` (`electron/main.mjs:678`); capture `{ path, branch, head }` via `resolveLaneContext(root, idx)` or from `ops.removeLane`.
  - Wire `board-coord.mjs` across `board.get`, `repo.refresh`, and mutating IPCs.
  - Add `'repo.fetch'` to `ALLOWED` in `electron/preload.cjs` and implement `ipcMain.handle('repo.fetch', ...)` validated via `tabRoot(rootArg)`: snapshots `refs/remotes/origin` before/after `git fetch --prune --quiet origin` (inside mutation suppression) and returns `{ changed: true, board }` (`tier: 'full', fetch: false` or `'local'` + origin ok) only if remote refs moved, else `{ changed: false }`.
  - Emit `op.progress` phases on `lane.push`, `lane.rebase`, `lane.merge`, `lane.finish`, `lane.create`, and `branch.checkout` (using plain human labels).
- `app/lib/wip-queue.js` (new) & `app/main.js` —
  - Extract pure `applyOptimisticWipOps`, queue state machine, and `boardSeq` stale-guard helpers into `app/lib/wip-queue.js`.
  - In `app/main.js`:
    - Update `mergeLightBoard()` to explicitly recognize `tier: 'local'` (keeps real `commits`, `branches`, `readiness`, only preserving `prev.origin` if `board.origin?.status === 'unknown'`).
    - Route all board-applying paths (`settleBoard`, `warmRefresh`, `tabs.select`, `openRemoveSheet`, `renderCleanup`) through monotonic per-tab `boardSeq` checks so stale refreshes never overwrite newer state.
    - Guard `refresh()` against both `state.opsByTab.has(tabId)` and active `wipQueues` on `tabId`.
    - Decouple background `repo.fetch` from `refresh()` on `focus` (20s cooldown) / `repo.changed`: run fast local refresh immediately, then fire-and-forget `repo.fetch` silently.
    - Keep `wipQueues` separate from `state.opsByTab` so rapid `+`/`−` clicks apply optimistically in `#changes` without disabling sibling buttons or bouncing intermediate settles; patch `.changes-tree` in-place during WIP updates so `.commit-msg` focus/selection is never lost; remove per-file stage/unstage success toasts.
    - Drain the target lane/tab WIP queue **after** `beginOp(act)` claims the tab lock (preventing double-submit) and **before** running IPC for *all* index/worktree-mutating ops (`commitLaneMessage`, `stashLane`, `revertWorkingFiles`, `applyHunk`, `cleanUntracked`, `pullLane`, `rebaseLane`, `mergeLaneIntoMain`, `finishLane`, `checkoutBranch`, `amendLane`, `resetLane`, `revertCommitLane`, `cherryPickLane`, `removeLane`, `undoLast`).
    - Skip redundant `paintBoardGraph()` when settling a `'light'` stage/unstage whose visible commit/WIP count didn't change.
    - Generalize `api.onOpProgress` + `setActionBusy` (`idleHtml` preservation for inline buttons via tooltip `title`, `#op-busy` `.detail` live updates for `rebase`/`merge`/`finish`/`checkout`/`create`), and wire `beginOp('create', ...)` + `OP_LABELS.create = 'Creating lane'` on `openCreateLane` (with submit lock) and `openAsLaneSheet`.
- Tests —
  - `electron/git/board.test.mjs`: tests for `resolveLaneContext`, `tier: 'local'` (computes commits/branches/readiness, skips `ls-remote`), `.gitmodules` skip when absent, pure-fs bisect detection, and `listBranches` `--left-right` ahead/behind parity.
  - `electron/git/board-coord.test.mjs` (new): tests for `boardCacheKey`, `'local'` vs `'full'` inflight isolation, and `mutationSeq` pre-mutation eviction so stale reads never settle over newer mutations.
  - `electron/git/ops.test.mjs`: verify `stageLaneFiles`/`commitLane` skip `ls-remote`, `unstage` back to `dirty === 0` still reports real `'safe'` vs `'unmerged'` readiness, `finishLane` avoids duplicate board loads, and `removeLane` still enforces `safe` readiness.
  - `electron/git/watch.test.mjs` (new): verify ref-counted mutation suppression + debounce timer cancellation + cooldown.
  - `app/lib/wip-queue.test.mjs` (new): unit tests for optimistic stage/unstage state transforms, multi-item queue coalescing/deferred settle, failure abort + rollback, `boardSeq` stale-response drop, and `mergeLightBoard` with `'local'` tier.

## Risks

- **Regressions**:
  - `unstageLaneFiles` / `revertLaneChanges` / `stashLane` returning a lane from `dirty > 0` to `dirty === 0`: mitigated by returning `tier: 'local'` whenever post-op `dirty === 0` so `isPatchMerged` computes real readiness (never guessing `'safe'`).
  - Optimistic stage/unstage + immediate `⌘↩` / hunk stage / pull / checkout / `⌘Z` race: mitigated by keeping `wipQueues` separate from `opsByTab`, claiming `beginOp(act)` synchronously, and draining the WIP queue before executing IPC on any index/worktree mutation.
  - Stale `warmRefresh` or mid-op background `board.get` overwriting newer board state: mitigated by `board-coord.mjs` `mutationSeq` eviction on main + per-tab `boardSeq` checks in renderer.
  - `Promise.all` inside `loadBoard`: read-only commands (`rev-list`, `for-each-ref`, `log`, `status`, `diff`, `cherry`) run with `GIT_OPTIONAL_LOCKS=0` in `run.mjs`, avoiding `index.lock` contention.
- **Lane / protected assumptions**:
  - `resolveLaneContext` preserves `laneOrPrimary` vs `assertLane` checks (`Protected` cannot run `rebase`, `merge`, `remove`, etc.) and `removeLane` without `force` still checks `isPatchMerged` readiness.
- **MCP / CLI surface**:
  - `bin/plenum.mjs` and `electron/mcp/server.mjs` call `loadBoard(path)` (defaulting to `tier: 'full'`) and `createLane`/`removeLane` — all existing signatures and returned `board` shapes stay compatible while getting faster.

## Verify

- [ ] Re-run Phase 1 & Phase 1B+2 benchmarks against `tmp/smoke-repo` and live Electron (comparing before/after on `stage`, `commit`, `push`, `pull`, `focus`, rapid multi-file stage clicks, and `loadBoard` spawn counts).
- [ ] Manual UI walk in running Electron app: open repo, rapid-click `+` on 3 files while typing in `.commit-msg`, `⌘↩` commit right away, stash/pop, pull/push, branch checkout, lane create, verify phase labels in `#op-busy`, zero focus loss, and zero mid-op flicker.
- [ ] `npm test` + `node .agents/skills/plenum-dev/scripts/feature-check.mjs 2`.
- [ ] Subagent UI, UX, and technical reviews of the implementation.

## Phase 3: Additional Pure-Git / Node Speed Wins

Filed optional user-vote GitHub enhancement issues for invasive repo-side features so Plenum never silently mutates user repo config or spawns external OS daemons:
- #189 — Optional `core.fsmonitor` + `core.untrackedCache` support for large monorepos
- #190 — Optional `git commit-graph` maintenance for deep commit histories

Three high-ROI pure-Node/Git improvements added on top of Phase 1–2:
1. **Batched git calls in `electron/git/board.mjs`**:
   - Read `refs/heads`, `refs/remotes/origin`, and `refs/tags` once per `loadBoard()` (`readRefSnapshot`), feeding `resolveTeamRef`, `baselines`, `countUnpushed` (skipping `show-ref` and skipping `rev-list` when `remoteHead === head`), `listBranches`, and `history()`.
   - Batch all `refs/heads` + extra-baseline ahead/behind counts into a single `git for-each-ref --format=... %(ahead-behind:...)` invocation (with `rev-list --left-right --count` fallback on older Git < 2.36) and reuse attached worktree counts from that map instead of per-worktree `rev-list`.
   - Batch all worktree `tipInfo` authorship lookups into one `git log --no-walk --format=... <sha...>` call.
2. **In-memory ref-signature cache in `electron/git/board.mjs`**:
   - Key immutable ref outputs (`branches`, pre-WIP `commits`, and `isPatchMerged` readiness keyed with reflog mtimes) by `(root, tierGroup, historyLimit, baselineRefs, bisect, refSnapshotDigest, trees)` so working-tree / index edits or repeated refreshes reuse `commits` / `branches` / `readiness` with zero extra graph/branch spawns; expose `clearBoardRefCache(root)` on `board-coord` mutations.
3. **`'local'`-first cold boot & tab open (`app/main.js` & `electron/main.mjs`)**:
   - Cold `boot()`, cold `selectTab()`, `tabs.open`, and `tabs.close` load `tier: 'local'` first (skipping blocking `ls-remote --heads origin` before first paint), then fire background `repo.fetch` immediately after paint; `repo.fetch` updates `origin.status` cleanly when fetch succeeds/fails so stale-remote alerts still surface without blocking startup.

## Open questions

- None blocking; ready for implementation.
