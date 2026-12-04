# Feature plan: head-graph-highlight

## Goal

Make the commit where the selected lane's `HEAD` is located stand out immediately in the commit graph (Issue #192) using Option 3 (**lit ref-stub + double-ring target node**, with quiet `main` and crisper current-row weight), while removing the broken `.run-dot` indicator from graph ref pills and fixing `worktree` pill detection so plain local branches are no longer mislabeled as worktrees.

## User-visible behavior

- **Happy path:**
  - When a lane or worktree is selected, its `HEAD` commit row in the graph stands out cleanly even when `main` is ahead above it:
    - The checked-out branch pill (`.ref.current`) keeps the `--primary` accent (`border-color: var(--primary)`, `background: var(--primary-bg)`, `font-weight: 600`, `--primary` `check-circle` icon), while `.ref.primary` (`main` / team branch) drops its `--primary` fill/border when it is not the checked-out branch so two lavender pills never compete.
    - The horizontal connector from the pill into the graph node lights up in `--primary` (`2px` across `.labels-pills::after`, the column gap `.labels::after`, and the SVG `ref-stub` path — and never gets `.dim`).
    - The `HEAD` commit's SVG node renders as a crisp double-ring target (`r="8"` outer ring in `--primary` + `r="5.5"` core in `--primary`), never dimmed.
    - The `HEAD` commit row's subject text gets medium/semibold emphasis (`font-weight: 600`) while row background tint remains reserved strictly for click-selected commits (`.row.active-commit`).
  - Plain local branches in the graph show the branch icon (`git-branch`) instead of the worktree icon (`tree-structure`); only branches actually checked out in a lane/worktree get `worktree: true`.
  - Branch pills in the graph no longer show `.run-dot` (running state stays in the Lanes panel).
- **Empty / first-run / detached HEAD:**
  - Detached `HEAD` (where `currentBranch` is `null` but `currentHead` matches `c.id`): the row gets `.current-tip`, bold subject, and the SVG double-ring target node (with no dangling `ref-stub` if there are no ref pills).
  - If `HEAD` is outside the loaded commit window or repo has 0 commits, nothing crashes or renders stray rings.
  - Branch Overview (`renderLinearHistory`): also respects quiet `.ref.primary`, dropped `.run-dot`, and highlights the current branch tip's `ref-stub` + node if present in the overview slice.
- **Errors / conflicts:**
  - Same behavior during rebase/merge conflict states; `currentHead` still matches the lane's `HEAD` SHA when valid.
- **Keyboard / shortcuts:**
  - Unchanged (clicking/keyboard selecting a commit row still toggles `.active-commit`).

## Scope

| In | Out |
| --- | --- |
| Highlight `HEAD` tip via lit `ref-stub` + double-ring target SVG node + bold subject (Option 3) | Adding full-row background wash to non-clicked `HEAD` row |
| Quiet `.ref.primary` when not `.current` (and in `.ref-more-pop`) | Changing Lanes sidebar or toolbar layout |
| Remove `.run-dot` and `runningLanes` plumbing from graph ref pills | Changing `.run-badge` in Lanes sidebar |
| Fix `laneBranches` in `electron/git/board.mjs` so only actual worktree/lane branches get `worktree: true` | Changing `listBranches` or remote pill grouping |
| Update unit tests (`graph-layout.test.mjs`, `board.test.mjs`) and `docs/design.md` if needed | — |

## Touch list

- `electron/git/board.mjs` — `historyBase`: build `laneBranches` from `lanes.map((l) => l.branch).filter(Boolean)` instead of `allLocals`.
- `app/lib/graph-live.js` —
  - Remove `running` / `.run-dot` from `refPill` and `runningLanes` usage in `renderGraph` / `renderLinearHistory`.
  - Add `currentHead` option to `renderGraph` / `renderLinearHistory`; compute `isCurrentHead(c)` (matching `currentHead` SHA or `currentBranch` non-tag/non-remote ref).
  - Add `.current-tip` class on the `HEAD` commit `.row`, light up its SVG `ref-stub` (`stroke="var(--primary)" stroke-width="2"`, no `.dim`), and render the double-ring target node (`tip-ring` + `var(--primary)` tip circle, no `.dim`).
- `app/main.js` — pass `currentHead: lane?.head || null` to `renderGraph` (and stop building/passing `runningLanes` to `renderGraph` / `renderLinearHistory`).
- `app/styles/mock.css` —
  - Quiet `.ref.primary` and `.ref-more-pop .ref.primary` (keep `.ref.primary:not(.current)` neutral; `.ref.current` keeps `--primary` + `--primary-bg` + `font-weight: 600`).
  - Style `.row.current-tip` (`msg .text` weight, lit `2px` `--primary` pill-side connector and gap bridge, full opacity even if `.dim`).
  - Remove `.ref .run-dot` rule.
- `docs/design.md` — update line 13 / line 31 note if needed so `main` pill isn't documented as using `--primary` when unselected.
- Tests — `app/lib/graph-layout.test.mjs`, `electron/git/board.test.mjs` (verify `worktree` flag on local vs worktree branches, `.current-tip` + `ref-stub` + target ring + no `run-dot`).

## Risks

- **Regressions:**
  - Column reordering or hidden Graph column (`graph-no-svg` / `Settings → Graph`): pill-side connector CSS must remain gated on `:has(~ [data-col="graph"])` and `:has(+ [data-col="graph"])` so lines never dangle into Author/Commit.
  - `overflow: hidden` / clipping on `.labels-pills`: `2px` connector line must stay vertically centered (`align-self: center`, gap bridge `margin-top: -1px`).
  - Light/dark & vibrant themes: use only `var(--primary)`, `var(--hairline-strong)`, `var(--canvas)`, `var(--surface-2)`, `var(--ink)`.
- **Lane / protected assumptions:**
  - Protected lane (`lane 0`, `main`) checked out: `main` is BOTH `.primary` and `.current`, so `.ref.current` takes precedence and lights up cleanly as the current branch! When on a feature lane, `main` becomes quiet neutral while the feature branch is accented.
- **MCP / CLI surface:**
  - None (no schema changes to `board` other than accurate `r.worktree` boolean on commit refs).

## Verify

- [x] Manual UI walk (dark & light themes, `main` ahead of feature worktree, Protected selected, active commit click, Settings → Graph preview)
- [x] `npm test` (529/529 passing with `GIT_EDITOR` unset)
- [x] UX edge cases: `main` selected vs feature lane selected, detached HEAD, `+N` overflow on current tip, Graph column hidden or reordered
- [x] Technical review notes (adjacent `+ [data-col="graph"]` CSS selector landed)

## Plan review decisions (UI / UX / tech)

- **Quiet `.ref.primary` everywhere:** Remove `--primary` styling from `.ref.primary`, `button.ref.primary:hover`, `.ref.ref-peek.primary`, `.ref-more-pop .ref.primary`, and `.ref-more-pop .ref.primary .icon` so unselected `main` never flashes lavender on hover, peek, or `+N` popover. `.ref.current` keeps the accent (including when `main` is checked out: `.ref.primary.current`).
- **Node & ring rendering (`graph-live.js`):** Check `!c.isWIP && isCurrentHead(c)` *before* `c.isMerge` / `c.unpushed` / `tips` (and before `i === 0` in `renderLinearHistory`) so merge/unpushed `HEAD` commits still render the double-ring target and non-HEAD Branch Overview tips do not. Render the `r="8"` outer `.tip-ring` with `fill="var(--canvas)"` so vertical lane lines and the `2px` `ref-stub` do not bleed through the gap between the outer ring and `r="5.5"` core.
- **Connector gating & `.dim` override:** Emit SVG `ref-stub` only when `labels` is visible before `graph` in `cols`. In `mock.css`, ensure `.row.current-tip` explicitly keeps `opacity: 1` on `.labels-pills::after` and `.labels::after` even when the row has `.dim` (`c.lane !== selectedLane`), and ensure `.row.current-tip .msg .text` keeps `font-weight: 600` even when `.active-commit` is also set.
- **Branch Overview & Settings preview:** Pass `currentHead: laneByIndex(state.selectedLane)?.head || null` to `renderLinearHistory` in `app/main.js` as well; keep `isCurrentHead` matching `currentBranch` when `currentHead` is omitted (preserves `paintSettingsGraphPreview`).
- **Clean up `allLocals`:** Drop unused `allLocals` in `electron/git/board.mjs` `historyBase` once `laneBranches` uses `lanes`.

