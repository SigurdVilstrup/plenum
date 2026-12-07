# Feature plan: finish-lane-cleanup

## Goal

When finishing a lane in Plenum, clean up the lane end-to-end (worktree + local branch, plus optional remote branch deletion) directly from the Finish lane flow, with clear user choices and safe defaults.

## User-visible behavior

- **Finish lane sheet (`openFinishSheet` in `app/main.js`):**
  - Intro copy: `"Merge into an open checkout and clean up this lane. Target does not have to be Protected."`
  - `Merge into` target selector (`<label class="field">`), plus an inline `.warn` note when the currently selected target is dirty or when Protected is off `teamBranch` (updates live on target change).
  - `Merge mode` section label (sibling `.modal-label`, **not** `.field`) above `<div class="list">` with `.list-row.compact.choice` radios (`Merge commit`, `Fast-forward`, `Squash`, `Merge, no commit`).
  - `Cleanup` section label (sibling `.modal-label`, **not** `.field`) above `<div class="list">` with `.list-row.compact.choice` checkboxes:
    1. **Remove worktree** (`name="remove"`, **checked by default**): `"Stop services and delete the lane folder from disk."`
    2. **Delete local branch** (`name="deleteBranch"`, **checked by default** when `remove` is checked and `lane.branch && lane.branch !== teamBranch`):
       - For `merge` / `ff`: `"Delete <span class="mono">branch</span> after removing the worktree."`
       - For `squash` / `no-commit`: `"Force-delete <span class="mono">branch</span> (merge stays staged until committed)."`
       - When `Remove worktree` is unchecked: automatically unchecks & disables `Delete local branch` (`"Requires removing the worktree first."`), restoring its prior checked state when `Remove worktree` is re-checked.
       - When detached (`!lane.branch`) or on `teamBranch`: disabled & unchecked (`"No branch on detached HEAD."` / `"Team branch stays protected."`).
    3. **Delete remote branch** (`name="deleteRemote"`, **shown when `origin/<branch>` exists and `lane.branch && lane.branch !== teamBranch`**, **unchecked by default**):
       - Subtext: `"Deletes <span class="mono">origin/branch</span> from the remote. Cannot be undone."` (with `.warn` accent on `"Cannot be undone."` when checked).
       - Note if `Remove worktree` is unchecked while `Delete remote branch` is checked: still allowed (user explicitly picked it).
  - Compact choice row height (`44px` via `.window.app .modal .list-row.compact.choice`) keeps the full modal comfortably under the `800px` window height without scrolling.
- **Execution & progress:**
  - Order: pre-validate → merge into target → stop running lane services (`down`) → remove worktree → delete local branch → delete remote branch (`git push origin --delete <branch>`).
  - Progress phases update `#op-busy`: `Merging…`, `Stopping lane…`, `Removing lane…`, `Deleting local branch…`, `Deleting remote branch…`.
  - After Finish succeeds, selects the `into` target lane (`selectLane`) so the user lands on the checkout where the merge (or staged `squash`/`no-commit` changes) lives.
  - Toast summarizes the result:
    - Clean finish: `Finished <lane> → <into> (<how>)` (appending `Commit staged changes on <into>.` for `squash` / `no-commit`).
    - Partial remote failure: single consolidated `warn` toast, e.g. `Finished <lane> → <into> (<how>), but could not delete origin/<branch>. You can delete it from Branches.`
- **Conflict resolution path (`finalizePendingFinish`):**
  - Stores `{ lanePath, branch, into, mode, remove, deleteBranch, deleteRemote, how }` on `state.pendingFinish`.
  - On conflict Continue, runs under `beginOp('finish', pending.branch)` / `paintOpBusy()` / `endOp(tabId, 'finish')` and calls `api.invoke('lane.finishCleanup', { __root: root }, pending)` (so `root` is pinned even on tab switch, `down()` runs directly in main without `needsConfirm`, `op.progress` updates `#op-busy`, and `invoke()` does not hijack partial-failure error toasts).
  - Shares `settleFinishedBoard(tabId, root, res, pending)` with `runConflictable` for consistent `selectLane`, `finishWarnings` stripping, and single consolidated toast.
- **Errors & partial failures:**
  - `finishLane` validates `deleteBranch && !remove`, detached `lane.branch` when branch delete is requested, and `branch === teamBranch` **before** calling `mergeLaneIntoMain`.
  - If merge fails or hits conflicts, no cleanup runs.
  - If `deleteRemote` fails because `origin/<branch>` is already gone (`remote ref does not exist`), treat as already clean without warning/error.
  - If `deleteRemote` fails for another reason (network, auth, rejected) after merge/local cleanup succeeded, attach `finishWarnings` and return `postRemoteBoard(root)` so `settleBoard` always refreshes the board and updates the UI.

## Scope

| In | Out |
| --- | --- |
| `openFinishSheet` UI choices + dynamic state sync (`remove` / `mode` / `into` / `hasRemote`) | Changing standalone `Cleanup` view (`openCleanup`) or `openRemoveSheet` defaults |
| `resolveMergeTarget`, `cleanupFinishedLane`, `finishLane`, `deleteBranch(..., { into })` in `electron/git/ops.mjs` | Adding `lane.finish` to CLI or MCP |
| `lane.finishCleanup` IPC (`electron/main.mjs` + `electron/preload.cjs`) and `finalizePendingFinish` parity | Auto-deleting remote branches without user selection |
| `.modal-label`, `.list-row.compact.choice`, disabled `.list-row.choice:has(input:disabled)`, `.warn` subtext styles | |
| Unit tests in `electron/git/ops-finish.test.mjs` and `app/lib/` | |

## Touch list

- `electron/git/ops.mjs` — extract lane-agnostic `resolveMergeTarget(ctx, into)`; add pre-mutation validation in `finishLane`; extract `cleanupFinishedLane` for both `finishLane` and `finishLaneCleanup`; allow `deleteBranch` optional `into` for non-primary merge checks; return `postRemoteBoard(root)` when `deleteRemote` runs; attach non-fatal `finishWarnings` on partial remote failure.
- `electron/main.mjs` & `electron/preload.cjs` — expose `lane.finishCleanup` IPC channel.
- `app/main.js` — update `openFinishSheet`, `runConflictable` / `settleFinishedBoard`, `finalizePendingFinish`, and branch remote lookup helper.
- `app/styles/mock.css` & `app/styles/app.css` — `.modal-label`, `.list-row.choice:has(input:disabled)` cursor/dimming, compact choice row sizing in modals, `.warn` subtext highlight.
- `electron/git/ops-finish.test.mjs` — tests for local branch delete across `merge`/`ff`/`squash`/`no-commit`, non-primary merge target + local delete, remote branch delete against bare origin repo, already-deleted remote ref handling, remote-delete failure returning board + `finishWarnings`, pre-merge validation errors (`deleteBranch && !remove`, `teamBranch`), and `finishLaneCleanup`.

## Risks

- **Regressions:**
  - `git branch -d` fails when target is a non-Protected lane if run in primary `ctx.root` — mitigated by running `-d` in `target.path`.
  - `git branch -d` fails for `squash` / `no-commit` because the merge is staged, not committed — mitigated by using `-D` when `mode` is `squash` or `no-commit` and explaining it in the modal.
  - Transient `finishWarnings` on `board` must be read and stripped before `settleBoard` / `applyBoard` so `boardsEqual` and warm cache stay clean.
- **Lane / protected assumptions:** All work stays on `feat/finish-lane-cleanup`; `teamBranch` is guarded against both local and remote deletion.
- **MCP / CLI surface:** `lane.finish` IPC passes `opts` through unchanged (`electron/main.mjs:928`); `lane.finishCleanup` is allowlisted in `preload.cjs`.

## Verify

- [x] Plan reviewed by UI, UX, and Technical subagents (blockers addressed in this revision)
- [x] `npm test` passes (790/790 in lane) and `lane-surface` passes (`avoid-ai-design`: 0 findings in diff, 15 pre-existing)
- [x] Subagent UI, UX, and Technical reviews of implementation pass (blockers addressed)
- [x] Visual pass in running Plenum app (Finish lane modal + actual finish)
