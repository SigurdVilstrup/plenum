# Feature plan: git-primary-client

## Goal

Drink the sea: ship Plenum as a **complete primary Mac git client**. Every command family a daily developer reaches for on the common cheatsheets ([GitKraken](https://www.gitkraken.com/learn/git/commands), [git-scm](https://git-scm.com/cheat-sheet), [GitHub Education](https://education.github.com/git-cheat-sheet-education.pdf), [GitHub top-12](https://github.blog/developer-skills/github/top-12-git-commands-every-developer-must-know/), [giteveryday](https://git-scm.com/docs/giteveryday)) gets a first-class GUI verb — including the uncomfortable ones (amend, full reset family, revert, cherry-pick, interactive rebase, hunk stage, bisect, submodules, remotes, reflog recover). [#49](https://github.com/SigurdVilstrup/plenum/issues/49) is the living coverage + at-scale UX checklist.

**Support** = primary GUI verb per family with safe defaults, conflict/error paths, Protected/remote safety. Not every obscure flag; not server-admin (`git-daemon`, etc.); not MCP/CLI mutate (agents still don’t commit/push/merge).

## Scope

| In (drink the sea) | Out (by design) |
| --- | --- |
| Full cheatsheet families below | MCP/CLI commit · push · merge · force |
| Interactive rebase (Plenum UI, not raw `GIT_SEQUENCE_EDITOR`) | Force push / hard rewrite on Protected |
| Bisect UI | Server admin / hosting |
| Submodule status · init · update · sync · deinit | `format-patch` / `send-email` / kernel mail workflow (phase last if ever) |
| Hunk stage / unstage (`add -p` / `restore -p` shaped) | Replacing the lane/worktree product model |
| Annotated tags (+ signed when GPG/SSH signing already configured) | Inventing a second visual system |
| `reset --soft\|mixed\|hard\|merge\|keep` | |
| Stash apply conflicts via conflict walk | |
| Remote add / rename / set-url / remove | |
| Pull ff-only · rebase · merge (Protected = ff-only) | |
| Merge squash / no-ff / no-commit options on Finish/merge sheet | |
| Reflog browser + recover tip | |
| Clean untracked (path + tree) with confirm | |
| Restore file from commit; `rm`/`mv` awareness via stage | |
| Push tags / push all branches (explicit sheets) | |
| Branch copy; notes optional if cheap | |

## User-visible behavior

### Tip undo decision tree (keep sharp)

| Verb | Job |
| --- | --- |
| **Amend…** | Rewrite *this* tip (message and/or index); tip stays |
| **Undo commit** (toast ⌘Z) | Soft-uncommit `HEAD~1` only; unpushed only |
| **Reset to…** | Move tip to a *selected* commit; Soft / Mixed / Hard / Merge / Keep |
| **Revert commit…** | New commit that undoes; does not rewrite |
| **Edit history…** | Interactive rebase onto base / `HEAD~N` with Plenum todo UI |

### Happy path (by surface)

**Graph commit menu** (sectioned; visibility rules in Commit menu IA):

1. Copy SHA · Copy message  
2. Check out commit… · Create branch here… · Create branch copy…  
3. Cherry-pick onto current… · Revert commit…  
4. Amend… (tip) · Reset to this commit… · Edit history from here…  
5. Create tag… (lightweight / annotated) · Restore file at this commit… (when file context)

**Changes pane**

- Stage / Unstage file; **hunk selection lives on the existing file diff pane only** (select hunks → Stage / Unstage) — no second hunk sheet
- Unstage copy: changes **stay in WIP**. Optional later: Discard selected hunks (tracked only)
- **Discard changes…** / **Discard all…** (rename from Revert; danger) — tracked restore/clean path only
- **Clean untracked…** — separate verb/chrome from Discard (path or tree; checkbox unlock)

**Stash… sheet** (toolbar opens sheet)

- Primary: **Pop** or **Apply** (chosen row)
- Drop = row confirm; Clear = checkbox unlock
- Apply/Pop conflicts → Conflict sheet with **stash-specific** Continue/Abort (see Conflict ocean) — Pop must **not** drop the entry on conflict

**Sync**

- Pull choice overlay/sheet **only when diverged** (not when ff succeeds): **Fast-forward** (disabled+reason if impossible) · **Rebase** · **Merge** on feature lanes
- **Protected diverge:** never rebase/merge pull. In-app next steps: why blocked + **Create lane from here** / **Reset to origin…** (gated) — no “fix outside Plenum” dead end
- Push: existing + **Push tags…** · **Push all branches…** (explicit, confirm)
- Force push: unchanged (never Protected)

**Tags**

- Create lightweight or annotated; push; delete local/remote (danger sheet)
- Signed: offer only when signing already configured — else hide

**Remotes**

- **Home:** Settings list (or ⌘K → Remotes sheet). **No** new board accordion
- All mutate via sheets: Add · Rename · Set URL · Remove
- After Add/Set URL → Fetch/probe result as next step; Sync “no remote” / probe fail deep-links here
- Never log/persist credentialed URLs; warn/block removing in-use `origin`

**Submodules**

- Status as **lane-row fact** (dirty/uninitialized); verbs via **sheet** — no new board section
- Init · Update · Sync · Deinit (danger). `cwd = lane.path`
- **Start policy:** dirty submodule → **warn sheet** with primary next verb **Update…** (allow Start after dismiss); uninitialized required modules → **block Start** with Init/Update CTA. Common path only; nested edge cases documented Partial in matrix

**Bisect**

- Sheet: Start · Good · Bad · Skip · **End bisect** (not named Reset)
- Graph: **pills/facts only** (good/bad/skip/culprit) — no new node glows/skins
- Board `bisecting` ≠ plain detached: keep Good/Bad/Skip/End; **do not** nag Create branch; hide/retarget Amend · Reset to… · Edit history · Start while bisecting
- Protected: refuse bisect start. One worktree at a time (shared bisect state) — others show “bisect in progress elsewhere”
- End → culprit commit + Check out / Create branch / Revert commit

**Reflog**

- Reflog… browser (lane/branch scoped): checkout / create-branch / recover-tip via existing safe paths; **reset-to** goes through Reset sheet + Protected gates (no side door)

**Clone / Init / empty**

- Empty: **Open** = `.btn.primary`; **Clone…** peer/secondary button; **Init…** = `linkbtn` (not three equal CTAs)
- Clone sheet: URL, directory, optional branch/depth/origin name
- Never log credentialed URLs; refuse non-empty clone target; Init won’t clobber `.git`

**Detached HEAD** (non-bisect)

- Warn fact strip (stack with other facts — one strip, not stacked banners)
- Gate Start / Push / Pull / Finish / Remove / Amend / Reset / Edit history until **Create branch here…**
- No Check out commit on Protected

**Interactive rebase (Edit history…)**

- **Compact list-row sheet** (not Cleanup-scale page): one action control per row (select: pick/reword/edit/squash/fixup/drop); reorder via drag or up/down; scroll; cap range (e.g. `HEAD~N` / merge-base…tip)
- Oldest at top (todo order); lede says so
- Sheet = **preview**; explicit **Run** (not apply-on-drag). Abort always visible. Busy/empty/short/long states like Stash
- Published range → force-push next step on success
- Dirty WIP before Run: **block** with Commit / Stash CTA (no silent auto-stash in v1)
- **`edit` stop:** Conflict/continue chrome becomes “Paused for edit → Amend… → Continue”
- Injection seam (required): controlled one-shot `GIT_SEQUENCE_EDITOR` that only writes the path git passes; opcode **whitelist** `pick|reword|edit|squash|fixup|drop|break` only — **ban `exec`/`x`**; no leaked user EDITOR; fixture proves Plenum todo ran
- Not on Protected

### Empty / errors / keyboard

- Empty stash / no tags / no remotes / no submodules: intentional empty copy, actions still reachable
- Hard reset / Discard all / Clean tree / Clear stash / remote delete / submodule deinit: checkbox unlock + risk list (Remove/Cleanup tone)
- Soft/mixed published **Protected**: blocked in ops. Feature published: confirm + Force push next
- Dirty WIP on Reset: risk lines per mode; hard destroys WIP
- Stash/cherry-pick/revert/rebase/interactive-rebase conflicts: one Conflict sheet
- ⌘K: all major verbs when relevant; no silent hard-reset shortcuts
- ⌘Z: only when undo seam exists; hard/mixed need `undo.rememberReset` or sheet says Can’t undo

## Commit menu IA

| Item | When |
| --- | --- |
| Copy SHA / message | Always |
| Check out commit… | Not Protected |
| Create branch here… / Copy branch… | Always / when branch context |
| Cherry-pick onto current… | Not current tip; on a branch |
| Revert commit… | Always |
| Amend… | Current tip |
| Reset to this commit… | Gated for Protected / published as in Risks |
| Edit history from here… | Feature lane; commit on current branch ancestry |
| Create tag… | Always |
| Restore this file… | File pane / blame context |

## Coverage matrix (target = Yes)

### Already Yes (keep; #49)

Stage/unstage file, commit, status/WIP, checkout(+auto-stash), branch list/create/rename/delete local+remote, push(+-u), force-with-lease/force (non-Protected), pull ff-only, fetch/prune, rebase + conflict walk, Finish merge, stash push/pop, blame, file history, diffs, graph/log, soft-uncommit, identity, credentials, worktrees/lanes.

### Gaps → Yes (this epic)

| Family | Commands / UX |
| --- | --- |
| Amend | `commit --amend` |
| Reset | `--soft` `--mixed` `--hard` `--merge` `--keep`; Discard all = hard HEAD |
| Revert commit | `git revert` (+ continue/abort) |
| Cherry-pick | `cherry-pick` (+ continue/abort) |
| Interactive rebase | Plenum Edit history… todo UI |
| Stash | apply · drop · clear · show; apply conflicts → conflict walk |
| Tags | lightweight · annotated · push · delete; signed if configured |
| Pull | ff-only · `--rebase` · merge (Protected ff-only) |
| Merge options | squash · no-ff · no-commit on Finish/merge sheet |
| Clone / Init | full empty-state |
| Detached | checkout commit + gates |
| Discard naming | Revert WIP → Discard |
| Hunks | stage/unstage selected hunks |
| Remotes | add · rename · set-url · remove |
| Submodules | status · init · update · sync · deinit |
| Bisect | start · good · bad · skip · reset |
| Reflog | browse · recover |
| Clean | untracked path/tree |
| Restore file | from commit into WIP |
| Push extras | tags · all branches |
| Branch copy | `branch -c` shaped |

## Patterns to extend

1. **Sheets** for every multi-step / irreversible verb. Danger checkbox **once** per irreversible commit of the act — avoid nested confirm chains.
2. **Checkbox unlock** for irreversible.
3. **One conflict walk** — single `detectOperation` / continue / abort (/ skip) module; family modules call `runConflictable` (no forked detect).
   - **Precedence:** rebase-merge/apply → `MERGE_HEAD` → `CHERRY_PICK_HEAD` → `REVERT_HEAD` → stash-unmerged (unmerged ∧ no sequencer heads)
   - **Stash:** Continue = all conflicts staged + clean resolution (no `stash --continue`); Abort = restore **pre-apply `snapshotLane`** (required), not bare `reset --hard`; never drop stash entry on conflicted Pop
   - **Skip** where git supports (`rebase` / `cherry-pick`); interactive `edit` with no conflicts uses Continue + `core.editor=true`
4. **Hunks** — selection → unified patch → `git apply --cached` (/ reverse unstage). **Ban** interactive `add -p` prompts. Reject binary/rename/conflict; honor stage-in-progress gates.
5. **Undo** — `pushUndo` where safe; hard/mixed/merge/keep via `undo.rememberReset` (update tip + checkout snap tree — not `restorePaths`); Can’t undo if snapshot failed.
6. **Menus** — `ctxMenuAt` + separators; icons lexicon stubs in **phase 1** for all new verbs (bisect/reflog/hunk/clean/clone/submodule/edit-history/…).
7. **IPC** — as listed in Touch list. Gates in **ops + UI**. No MCP.
8. **Modules** — split files; one shared conflict helper.
9. **Naming** — **Reset to…**, **Discard…**, **Revert commit…**, **Edit history…**, **End bisect**; never bare “Reset” in ⌘K for git.

## Touch list

- `app/main.js` — all surfaces, menus, sheets, empty state, ⌘K, detached/bisect/reflog chrome, OP_LABELS
- `app/` styles only as needed for hunk UI / bisect marks (stay on design.md)
- `app/icons.svg` + `docs/icons.md`
- `electron/git/ops.mjs` + new modules above + `undo.mjs` reset seam
- Conflict detect/continue/abort expansion + tests
- `electron/main.mjs` IPC
- `electron/git/*.test.mjs` + fixtures/`tmp`
- `docs/git-coverage.md` (full matrix)
- `#49` checklist = every Yes row × happy/fail/empty/in-flight
- `.plenum/PLAN.md`

## Risks

- Conflict walk incomplete → stuck mid-op (Phase 2 fixtures mandatory)
- Interactive rebase without opcode whitelist / one-shot editor → exec footgun or wrong todo
- Hard reset / clean / submodule deinit data loss — checkbox + Can’t undo when no seam
- Bisect vs detached chrome collision if gates not excepted
- Protected pull diverge dead end if no in-app next step
- Submodule Start policy ignored → inconsistent lane runner
- Scope size — **phases sequence work; they do not cut families**

## Delivery phases (sequencing, full scope)

1. **Foundation** — `docs/git-coverage.md` (include conflict + rebase-i injection contracts); Discard rename; commit menu shell; **all** icons lexicon stubs  
2. **Conflict ocean** — unified detect/continue/abort/skip + **fixtures per op** (cherry-pick · revert · rebase · rebase-i · stash · wrong Continue mid-op) + ops Protected refusals  
3. **History rewrite** — amend; full reset family + undo seam; revert; cherry-pick; Edit history…  
4. **Staging depth** — hunk apply --cached on file pane; clean; restore file from commit  
5. **Stash + tags** — apply/drop/clear + stash conflict abort-via-snapshot; tags  
6. **Sync + remotes** — pull choice + Protected diverge path; push tags/all; remotes CRUD  
7. **Lifecycle** — clone/init empty chrome; detached gates; branch copy  
8. **Power tools** — reflog; bisect (board state); submodules + Start policy  
9. **#49 sea trial** — full matrix on large dirty multi-remote repo  

Phase commits: one public-facing family per commit where possible. Final squash: *Plenum can be your primary git client.*

## Verify

- [ ] Tip tree + Edit history chooser copy
- [ ] Soft/mixed/hard/merge/keep × clean/dirty; Protected gates
- [ ] Conflict fixtures for every conflictable op including stash Abort→snapshot
- [ ] Edit history: whitelist opcodes, Run/Abort, edit-pause → Amend → Continue, dirty block
- [ ] Hunk stage on file pane only; Discard ≠ Clean
- [ ] Pull choice only when diverged; Protected diverge has in-app next step
- [ ] Remotes in Settings+sheets; submodules fact+sheet; Start policy
- [ ] Bisect ≠ detached nag; End bisect; pills not glows
- [ ] Reflog reset-to uses Reset gates
- [ ] `npm test` / `feature-check` + #49 at scale

## Plan reviews (resolved into this doc)

**Core:** menu IA, tip tree, dirty reset, Protected soft/mixed, Pull vs Force, detached gates, conflict extension, reset undo ≠ restorePaths.

**Drink-the-sea:** Edit history chrome + injection whitelist; hunks on file pane; bisect pills + gate exception; remotes/submodules homes; stash Continue/Abort semantics; Protected diverge next step; submodule Start policy; Phase 2 fixture mandate.

## Open questions

- None blocking — oldest-at-top and signed-tags-if-configured locked.

---

## Command inventory (implement + check every row)

Legend: **Have** = already in product (regression/#49 only). **Build** = this epic. Each row must get unit and/or manual coverage in its phase before that phase exits.

Happy = success path. Fail = refused/error/Protected. Empty = nothing to do / disabled. Inflight = conflict or mid-op Continue/Abort/Skip.

### Setup & identity

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `config user.name/email` get/set | Settings → Identity | Have | 9 | identity.test | H F |
| 2 | `init` | Init… (empty) | Build | 7 | clone.test init fresh; refuse existing `.git` | H F E |
| 3 | `clone <url> [dir]` | Clone… | Build | 7 | clone empty ok; refuse non-empty; no cred log | H F E |
| 4 | `clone --branch` | Clone sheet branch | Build | 7 | clone branch | H |
| 5 | `clone --depth` | Clone sheet depth | Build | 7 | shallow clone | H |
| 6 | `clone` rename origin | Clone sheet remote name | Build | 7 | custom origin name | H |

### Stage & commit

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | `status` / porcelain WIP | Changes pane | Have | 9 | stage/board | H E |
| 11 | `add <path>` | Stage | Have | 9 | stage.test | H E |
| 12 | `add -A` / stage all | Stage all / Commit toolbar | Have | 9 | ops commit | H |
| 13 | `restore --staged` | Unstage | Have | 9 | stage.test | H |
| 14 | hunk stage (`apply --cached`) | Stage hunks on file diff | Build | 4 | hunks.test stage | H F (binary) |
| 15 | hunk unstage (reverse apply) | Unstage hunks | Build | 4 | hunks.test unstage | H |
| 16 | `commit -m` | Commit | Have | 9 | ops | H F (empty msg) E |
| 17 | `commit --amend` | Amend… | Build | 3 | amend unpushed; Protected published refuse; feature published ok | H F |
| 18 | soft uncommit `reset --soft HEAD~1` | Undo commit ⌘Z | Have | 3/9 | undo.test | H F (pushed) |
| 19 | Discard WIP `restore` + `clean -f` path | Discard changes… | Have (rename) | 1 | undo revert | H F E |
| 20 | Discard all / `reset --hard HEAD` WIP | Discard all… | Build | 3 | reset hard HEAD | H F (checkbox) |
| 21 | `clean` untracked path | Clean untracked… | Build | 4 | clean path | H F |
| 22 | `clean -fd` tree | Clean all untracked… | Build | 4 | clean tree | H F |
| 23 | `restore --source=<commit> -- <file>` | Restore file at commit… | Build | 4 | restoreFromCommit | H F |

### Inspect

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 30 | `log` / graph | Graph | Have | 9 | board | H E |
| 31 | `show` / commit diff | Commit changes + Diff | Have | 9 | file.test | H |
| 32 | `diff` WIP | Working diff | Have | 9 | file | H E |
| 33 | `diff --staged` | Staged diff | Have | 9 | file | H E |
| 34 | `blame` | Blame | Have | 9 | file | H |
| 35 | `log --follow` | File history | Have | 9 | file | H |
| 36 | branch overview / numstat | Overview… | Have | 9 | branch-overview | H |
| 37 | `reflog` browse | Reflog… | Build | 8 | reflog.list | H E |
| 38 | recover tip from reflog | Recover / Create branch | Build | 8 | reflog recover | H F |
| 39 | reset-to from reflog | → Reset to… sheet | Build | 8 | uses reset gates | H F |

### Branch & checkout

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 40 | `branch` list local/remote | Board lists | Have | 9 | board | H |
| 41 | `worktree add -b` / new lane | New lane… | Have | 9 | ops createLane | H F |
| 42 | `checkout` / switch branch | Checkout / Check out | Have | 9 | checkout + auto-stash | H F (dirty) |
| 43 | `checkout` remote track | Check out remote tip | Have | 9 | ops | H |
| 44 | `checkout <commit>` detached | Check out commit… | Build | 7 | detached + gates | H F (Protected) |
| 45 | create branch from commit | Create branch here… | Build | 7 | from detached/commit | H |
| 46 | `branch -c` | Copy branch… | Build | 7 | branch copy | H F |
| 47 | `branch -m` | Rename… | Have | 9 | ops | H F (team) |
| 48 | `branch -d` / `-D` | Delete… | Have | 9 | ops | H F |
| 49 | `push --delete` | Delete remote tip | Have | 9 | ops | H F |
| 50 | pin branch | Pin (prefs) | Have | 9 | — | H |

### Sync

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 60 | `fetch --prune` | Refresh / Fetch | Have | 9 | board | H |
| 61 | `pull --ff-only` | Pull (ff) | Have | 6/9 | ops pull | H F E |
| 62 | `pull --rebase` | Pull with rebase | Build | 6 | feature ok; Protected refuse | H F |
| 63 | `pull` merge | Pull with merge | Build | 6 | feature ok; Protected refuse | H F |
| 64 | diverge Pull choice sheet | only when diverged | Build | 6 | — | H E (ff ok → no sheet) |
| 65 | Protected diverge CTAs | Create lane / Reset to origin… | Build | 6 | ops refuse + UI path | H |
| 66 | dirty pull auto-stash | (internal) | Have | 9 | ops #153 | H |
| 67 | `push` / `-u` | Push | Have | 9 | ops | H F E |
| 68 | `push --force-with-lease` / `--force` | Force push | Have | 9 | ops; never Protected | H F |
| 69 | `push --tags` | Push tags… | Build | 6 | push tags | H E |
| 70 | `push --all` | Push all branches… | Build | 6 | push all | H F |
| 71 | update free tip from remote | Fetch / Update branch | Have | 9 | branch.update | H F |
| 72 | push free tip | Push to origin… | Have | 9 | branch.push | H |

### Merge / rebase / cherry-pick / revert

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 80 | `rebase <onto>` | Rebase onto… | Have | 2/9 | ops; conflict | H F I |
| 81 | `rebase --continue` | Conflict Continue | Have→ext | 2 | rebase continue | I |
| 82 | `rebase --abort` | Conflict Abort | Have→ext | 2 | rebase abort | I |
| 83 | `rebase --skip` | Conflict Skip | Build | 2 | skip when valid | I |
| 84 | `rebase -i` todo UI | Edit history… | Build | 3 | squash/drop/reword; ban exec; todo applied | H F I |
| 85 | rebase-i `edit` stop | Amend… then Continue | Build | 3 | edit pause | I |
| 86 | `merge` / Finish `--no-ff` | Finish… merge | Have | 6/9 | ops finish | H F I |
| 87 | `merge --ff-only` | Finish ff | Have | 6/9 | ops | H F |
| 88 | `merge --squash` | Finish/merge squash | Build | 6 | squash one commit | H |
| 89 | `merge --no-commit` | Finish/merge no-commit | Build | 6 | leaves uncommitted merge | H |
| 90 | `merge --abort` / continue | Conflict Abort/Continue | Have→ext | 2 | merge walk | I |
| 91 | `cherry-pick` | Cherry-pick onto current… | Build | 3 | happy + conflict | H F I |
| 92 | `cherry-pick --continue/--abort/--skip` | Conflict sheet | Build | 2–3 | continue/abort/skip | I |
| 93 | `revert` | Revert commit… | Build | 3 | happy + conflict | H F I |
| 94 | `revert --continue/--abort` | Conflict sheet | Build | 2–3 | continue/abort | I |

### Reset family

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | `reset --soft <commit>` | Reset to… Soft | Build | 3 | soft clean/dirty; Protected published refuse | H F |
| 101 | `reset --mixed <commit>` | Reset to… Mixed (default) | Build | 3 | mixed | H F |
| 102 | `reset --hard <commit>` | Reset to… Hard | Build | 3 | hard + checkbox; Protected block | H F |
| 103 | `reset --merge <commit>` | Reset to… Merge | Build | 3 | merge mode | H F |
| 104 | `reset --keep <commit>` | Reset to… Keep | Build | 3 | keep mode | H F |
| 105 | reset undo (`rememberReset`) | ⌘Z after reset | Build | 3 | restore tip+tree or Can’t undo | H |

### Stash

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 110 | `stash push -u` | Stash | Have | 5/9 | ops stash | H E |
| 111 | `stash list` / show | Stash… sheet list/preview | Have→ext | 5 | show | H E |
| 112 | `stash pop` | Pop | Have | 5/9 | pop | H F I |
| 113 | `stash apply` | Apply | Build | 5 | keeps entry | H F I |
| 114 | `stash drop` | Drop | Build | 5 | drop | H F |
| 115 | `stash clear` | Clear… | Build | 5 | clear + checkbox | H F E |
| 116 | stash conflict Continue/Abort | Conflict sheet | Build | 2+5 | Abort→snapshot; Pop no-drop on conflict | I |

### Tags

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 120 | tag decoration on graph | pills | Have | 9 | board | H E |
| 121 | `tag <name>` lightweight | Create tag… | Build | 5 | create | H F |
| 122 | `tag -a -m` annotated | Create tag… annotated | Build | 5 | annotated | H |
| 123 | signed tag if configured | Create tag… signed | Build | 5 | hide if no signing | H E |
| 124 | `push` tag / `--tags` | Push tag / Push tags… | Build | 5–6 | push | H |
| 125 | `tag -d` / `push --delete` tag | Delete tag… | Build | 5 | local+remote | H F |

### Remotes

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 130 | `remote -v` / probe origin | Origin health | Have | 6/9 | remote-health | H |
| 131 | `remote add` | Add remote… | Build | 6 | add | H F |
| 132 | `remote rename` | Rename remote… | Build | 6 | rename | H |
| 133 | `remote set-url` | Set URL… | Build | 6 | set-url; no cred log | H F |
| 134 | `remote remove` | Remove remote… | Build | 6 | refuse in-use origin | H F |
| 135 | HTTPS credentials | Accounts | Have | 9 | credentials | H |

### Submodules

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 140 | submodule status fact | lane-row fact | Build | 8 | board fact | H E |
| 141 | `submodule init` | Init… | Build | 8 | init | H F |
| 142 | `submodule update` | Update… | Build | 8 | update | H |
| 143 | `submodule sync` | Sync… | Build | 8 | sync | H |
| 144 | `submodule deinit` | Deinit… | Build | 8 | deinit danger | H F |
| 145 | Start vs dirty/uninit | warn / block + CTA | Build | 8 | Start policy | H F |

### Bisect

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 150 | `bisect start` | Bisect… Start | Build | 8 | start; Protected refuse | H F |
| 151 | `bisect good` / `bad` | Good / Bad | Build | 8 | marks | H |
| 152 | `bisect skip` | Skip | Build | 8 | skip | H |
| 153 | `bisect reset` | End bisect | Build | 8 | clears state | H |
| 154 | bisect vs detached chrome | no Create-branch nag | Build | 8 | board bisecting | H |
| 155 | one worktree at a time | refuse 2nd | Build | 8 | second wt refuse | F |

### Lanes / worktrees (product — keep)

| # | Git / behavior | UI verb | Status | Phase | Unit | Manual H/F/E/I |
| --- | --- | --- | --- | --- | --- | --- |
| 160 | worktree add/remove | New/Remove lane | Have | 9 | ops | H F |
| 161 | Finish + teardown | Finish… | Have | 6/9 | finish | H F I |
| 162 | Repair / Open as lane | Repair | Have | 9 | repair | H |
| 163 | Cleanup batch | Cleanup… | Have | 9 | cleanup | H |

### Explicitly out (do not implement; matrix No)

| Git | Why |
| --- | --- |
| `add -p` interactive prompts | Replaced by hunk apply --cached |
| `exec` in rebase-i | Banned |
| MCP/CLI commit/push/merge/force | Product |
| Force push / hard rewrite on Protected | Product |
| `format-patch` / `send-email` / `request-pull` | Out of epic |
| Server admin (`daemon`, etc.) | Out |
| Nested submodule absorb edge cases | Document Partial |

### Phase exit rule

A phase may exit only when **every Build row assigned to that phase** has its Unit column checked green and Manual H/F/E/I cells that apply exercised. Phase 9 exercises **every Have row** once at scale (#49).
