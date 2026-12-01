# Feature plan: dogfood feedback #173–#178

## Goal

Land six in-app dogfood items from 0.4.10: fix the busy cursor over the changes list, add light syntax coloring in diffs, tighten the pinned-branch divider, style plain worktrees like branches (expand only lanes), split Staged/Unstaged into resizable scroll panes with stage-via-`+`, and draw a short connector from branch/tag pills to their commit node.

## User job

Review and commit work without visual noise: clear staging, readable diffs, honest lane vs worktree chrome, and graph refs that read as attached to a commit.

## Surfaces

- Right changes panel + file-stage diff (`app/main.js`, `app/lib/file-pane.js`, `app/styles/mock.css`, `app/styles/app.css`)
- Left board: Worktrees rows + branch pin divider (`app/main.js`, CSS)
- Graph Branch/Tag → node (`app/lib/graph-live.js`, graph CSS)
- Git stage/unstage IPC (`electron/git/ops.mjs` + preload/IPC wiring)

## Data / auth boundaries

- Stage/unstage only mutate the index in the selected lane cwd; no force, no protected special-cases beyond existing commit gates.
- Syntax highlight is renderer-only on already-escaped hunk text; no new network.
- Prefs: persist staged/unstaged section heights next to existing `plenum.sectionHeights` (or a sibling key).

## Done when

1. Hovering files in Uncommitted never shows a progress cursor unless that row itself is mid-action.
2. Diff lines show language-aware token colors for common extensions (JS/TS/CSS/HTML/JSON/Py/MD/Shell at minimum), still with add/del/ctx backgrounds.
3. Pinned divider uses less empty padding; separation reads as a soft shadow or tighter hairline per design (no card).
4. Worktrees rows match branch-row density; selecting one does **not** expand a run strip — only prepared lanes (and Protected) expand.
5. Staged and Unstaged each scroll inside their own height; a drag handle between them resizes; `+` on Unstaged stages those files into the index (section or per-file); Commit still commits.
6. Rows with branch/tag pills show a short hairline from the labels column into the graph node.

## UX flow

1. Open dirty lane → Uncommitted shows two panes (Staged / Unstaged) with independent scroll.
2. Click `+` on an unstaged file (or section) → file moves to Staged after refresh.
3. Open a file → diff paints with syntax colors under add/del tint.
4. Worktrees list: click selects like a branch; Open as lane stays a header/toolbar or context action, not an expanded lane-run.
5. Graph: tip with refs shows connector stub.

## Edge cases

- Partially staged files (both index + worktree dirty) stay listed in both sections as today (#155).
- Binary / empty / “diff too large” paths skip highlighting.
- No unstaged files: Unstaged pane still present with empty note when WIP open.
- Tags-only rows get the connector too.
- Busy cursor: keep progress on graph/op chrome; never inherit onto `.changes` / `.file-stage` / `.fx-file`.

## Test notes

- Unit: stage/unstage ops; section-height clamp for new keys; highlighter escapes + no raw HTML injection; worktree row HTML has no `lane-run`.
- Manual: hover files during board refresh and during commit; resize staged/unstaged; syntax on `.ts` / `.css`; pin divider light/dark; graph connector with multi-ref +N.

## Pattern scan

- Mature git UIs (GitHub Desktop, Strand, Strix, GitComet): Unstaged above/beside Staged, each scrollable; `+`/Space stages; diffs are syntax-highlighted with green/red wash; worktrees are first-class but not “running lane” chrome.
- Click norms: stage = one click on `+` or row action; commit stays a separate primary.
- Gotcha: do not invent hunk staging in this pass; file-level only.
- Gotcha: Plenum design forbids cards/inner shadows for structure — pin separation may use a *soft* shadow only if it stays a divider, not a card.
- Gotcha: busy `cursor: progress` on `.body` currently beats `.fx-file { cursor: pointer }` on specificity — root cause for #173.

## Risks / review folds

Accepted from pre-impl UI/UX/Tech:

- **Stage control is a sibling** of the file-open control (`.fx-file-row`), never nested inside the file button.
- **Unstage `−`** on Staged (file + section) — staging is two-way.
- **Commit = index only** when nothing is path-selected: stop `git add -A` before commit once stage UI exists; path selection keeps path-scoped add+commit.
- **Pin divider**: tighter hairline margins only — no soft card shadow.
- **Open as lane**: keep discoverable via existing context/double-click (or header action) after removing worktree `lane-run` expand.
- **Stage/unstage IPC**: `lane.stage` / `lane.unstage` with `selectedDirtyPaths`-style validation; inline busy, not body progress.
- **Changes pane heights**: sibling prefs key — do not reuse left `section-heights` accordion budget.
- **Highlighter**: escape then wrap tokens; skip binary/too-large; keep `.diff-mark` gutter.
- Keep production ref pill geometry, mono paths, status marks.

Dropped:

- Hunk/line staging (out of scope this pass).
- Reordering Unstaged above Staged (keep Staged-first like current #155 / VS Code).
