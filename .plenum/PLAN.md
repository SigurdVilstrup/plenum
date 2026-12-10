# Feature plan: side panels (commit details + uncommitted)

## Goal

Make the right-hand changes panel faster to read. Commit details gets the author's face, a file bar with a Tree / Path switch, and a status bar of plain facts (branch, pushed, tests, lanes behind). Uncommitted keeps the files front and centre, adds the same Tree / Path switch, greys out files that look local or generated (with one "Ignore" line), and shows one quiet line of failing checks under the message. Every fact is a lookup: git refs, the board, a stored `lane.test` result. Nothing is generated.

## User-visible behavior

### Commit details (`view.kind === 'commit'`)

- Header: 32px author avatar (gravatar when the Gravatar pref is on, else the coloured initial, same as the graph's Author column). Co-authoring agent shows as the small tool badge on the avatar. Title = subject. Subline = `author · time · short sha`, time in the graph's own format. The ISO time moves to the subline's `title` tooltip.
- File bar under the header: `7 files · +157 −9` on the left; Tree | Path segmented control on the right.
- Files: Tree = today's `renderDirtyTree`. Path = flat list sorted by path, folder part dim and truncated from the left so the filename stays readable, same row height, click opens the file pane as today.
- Status bar docked at the bottom, 11px ink-tertiary:
  - branch: protected branch name if it contains the commit (shield icon), else first local branch (branch icon), else nothing.
  - Only when the repo has a remote: `pushed` (tertiary) if any `refs/remotes/*` except `*/HEAD` contains it; `not pushed` (ink) otherwise.
  - `tests passed` / `tests failed` only when a recorded `lane.test` ran on exactly this commit's tree. Nothing otherwise.
  - `N lanes behind` (warning, right-aligned) only when the commit is on the protected branch and N > 0 lanes (non-protected, with a branch) don't contain it. Tooltip lists the lane names.
  - Facts load async after the files; the bar keeps its height while loading (no layout jump).
- No commit body.

### Uncommitted (`view.kind === 'wip'`)

- Header: `Uncommitted` / `lane · N files`, stat, then two icon buttons (`tree-view`, `list-bullets`) for Tree / Path, then close.
- Sections unchanged (Unstaged over Staged, counts, stage/unstage buttons, resize). In Path view each section is a flat list.
- Untracked files that look local or generated are rendered greyed (name + mark in ink-tertiary). Rules (pure, untracked `??` only): path segment `__pycache__`, `.pyc`/`.pyo`, `.DS_Store`, `Thumbs.db`, `*.log`, `*.swp` (exact path), a name containing `-local.` / `.local.` / ending `.local`. Under the Unstaged list one muted line: `2 greyed-out files look local or generated. Ignore`. Ignore appends patterns to the repo's private `info/exclude` (never `.gitignore`; shared by all lanes of the repo), then reloads; the toast has Undo. The line sits outside the scroll. Stage all skips greyed files. Patterns: `__pycache__/`, `*.pyc`, `.DS_Store`, … or the exact `/path` for local files. Dedupe against existing lines.
- Quiet check line between the message and the buttons, only when something fails:
  - `Tests failing` (danger) — current tree matches a failed run.
  - `Tests stale` (warning) — the lane has a last test run but the current tree no longer matches any recorded run.
  - `N behind <upstream>` (warning) — upstream behind count; hidden when diverged.
  - Links: tests → runs the lane test (same path as the run strip Test button); behind → Pull.
  - Hidden when nothing fails, or no lane test was ever run, or no upstream.

### Pref

- `changesView: 'tree' | 'path'` in prefs (default `tree`), shared by both panels, persists across restarts.

### Keyboard

- No new shortcuts. Icon buttons have `title` + `aria-pressed`; segmented buttons too.

## Scope

| In | Out |
| --- | --- |
| Both panel layouts above, Tree/Path, avatar, status bar, quiet line, ignore line | Secret scanning (no scanner exists) |
| Tree-hash test result store (persisted, capped) | Showing tests per commit in the graph |
| `commit.facts` IPC, `repo.excludePaths` IPC | AI anything |
| Pure helpers + unit tests | Commit body / trailers display |

## Touch list (as built)

- `electron/lane/test-results.mjs` (new) — tracked-only working-tree hash (copied index, `add -u`, `write-tree`), store `~/.plenum/test-trees.json` keyed by common dir + tree, plus per-lane fingerprint (HEAD + dirty tracked files mtime:size) so the board never hashes on reload. `withTestRecord` wraps `supervisor.test()`.
- `electron/git/exclude.mjs` (new) — `uncommittableReason`, `excludePatternFor`, `appendExcludeFor` (validates paths, refuses symlink, dedupes, returns added lines), `removeExcludeLines` for Undo.
- `electron/git/board.mjs` — `loadCommitChanges` adds avatar/author kind/tree; `loadCommitFacts` (`for-each-ref --contains`); lanes get `testState`.
- `electron/main.mjs` + `preload.cjs` — `commit.facts`, `repo.excludePaths`, `repo.unexcludeLines`.
- `electron/prefs.mjs` — `changesView`.
- `app/lib/changes-panel.js` (new) — `splitPath`, `deriveCommitFacts`, `wipChecks`.
- `app/lib/author-avatar.js` — `whoMarkHTML`, shared with the graph.
- `app/main.js`, `app/styles/app.css`, `app/icons.svg`, `docs/icons.md`.

## Risks

- Regressions: `changesKey` / tree-key caching (#154) — keep tree remount behaviour; selection + keyboard in Path rows must keep `data-select-file` / `data-file`; MM files still appear in both sections.
- Perf: hashing only happens around a test run; board reload compares a cheap fingerprint.
- Tree hash honesty: tracked files only, so new untracked junk does not make tests stale.
- Lane / protected: "lanes behind" only for commits on the protected branch.
- MCP / CLI: `lane.test` result gains `tree`; additive only.

## Verify

- [ ] Manual UI walk: click commits (protected, lane-only, unpushed, merge); toggle Tree/Path in both panels and restart; run lane Test, edit a file → Tests stale, run again → line disappears; create `foo.pyc` + `x-local.md` → greyed + Ignore → gone; light + dark.
- [ ] `npm test` / `feature-check`
- [ ] UX edge cases: no remote; detached HEAD; commit not in any branch; empty commit; huge commit (200 files) in Path view; long names; no lane test configured.
- [ ] Technical review notes folded below.

## Open questions

None blocking.
