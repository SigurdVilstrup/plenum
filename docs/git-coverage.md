# Git coverage

Living matrix for Plenum as a primary Mac git client. Epic: `feat/git-primary-client` / [#49](https://github.com/SigurdVilstrup/plenum/issues/49). Full numbered inventory + phase exit rules live in the lane [`.plenum/PLAN.md`](../.plenum/PLAN.md) (Command inventory).

**Support** = primary GUI verb, safe defaults, conflict/error paths, Protected/remote gates. Not every CLI flag. MCP/CLI never commit/push/merge/force.

## Conflict contract

Single `detectOperation` / continue / abort (/ skip). Precedence:

1. rebase-merge / rebase-apply  
2. `MERGE_HEAD`  
3. `CHERRY_PICK_HEAD`  
4. `REVERT_HEAD`  
5. stash-unmerged (unmerged paths ∧ no sequencer heads)

| Op | Continue | Abort | Skip |
| --- | --- | --- | --- |
| rebase (incl. `-i`) | `rebase --continue` (+ `core.editor=true`) | `rebase --abort` | `rebase --skip` |
| merge | `commit --no-edit` | `merge --abort` | — |
| cherry-pick | `cherry-pick --continue` | `cherry-pick --abort` | `cherry-pick --skip` |
| revert | `revert --continue` | `revert --abort` | — |
| stash | stage resolutions (no sequencer) | restore **pre-apply snapshot** | — |

Stash: conflicted Pop must **not** drop the entry. Thread pre-apply snap into Abort IPC.

## Interactive rebase injection

Controlled one-shot `GIT_SEQUENCE_EDITOR` writes only the path git passes. Opcode whitelist: `pick|reword|edit|squash|fixup|drop|break`. **Ban** `exec` / `x`. Never leak user `EDITOR`. Fixture must prove Plenum todo ran.

## Reset undo

`undo.rememberReset` stores pre-reset HEAD + tree. Restore updates tip + checks out snap tree. **Not** `restorePaths` (assumes HEAD unchanged). If snapshot fails → sheet says Can’t undo; no ⌘Z.

## Families (summary)

| Family | Status |
| --- | --- |
| Stage / unstage / commit / status / diff / blame / log | Have |
| Branch checkout/create/rename/delete · push/pull-ff · rebase · Finish · stash push/pop | Have |
| Soft-uncommit toast · force-with-lease (non-Protected) · identity · credentials · lanes | Have |
| Discard rename (WIP) · amend · reset soft/mixed/hard/merge/keep · revert commit · cherry-pick | Have |
| Edit history (`rebase -i`) · hunks · clean · restore file | Have |
| Stash apply/drop/clear · tags · pull rebase/merge · remotes CRUD | Have |
| Clone/init · detached gates · branch copy · reflog · bisect · submodules (+ Start policy) | Have |
| Push tags / all · merge squash/no-commit | Have |

Phases 1–8 are implemented on `feat/git-primary-client` / [#188](https://github.com/SigurdVilstrup/plenum/pull/188), including Delete tag…, Reset ⌘Z, bisect graph pills, and signed tags when signing is already configured. Ops-level Phase 9 walk: `electron/git/sea-trial.test.mjs`. Remaining: one human UI pass of empty/inflight sheets on a dirty multi-remote dogfood repo.

## #49 checklist shape

For each inventory row: Happy / Fail / Empty / Inflight on a large dirty multi-remote repo. Phase 9 signs off Have rows; Build rows signed per phase exit.
