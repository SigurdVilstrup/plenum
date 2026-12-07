# Feature plan: stats-combine-users

## Goal

Update Settings → Statistics so "Who writes the most code" lists all contributors (removing the 12-person cap) with each contributor's commit email visible, and lets users combine multiple git identities into one person (and split them back) stored locally in Plenum preferences without modifying `.mailmap` or any repository files.

## User-visible behavior

- **All contributors shown with emails:**
  - `computeStats()` returns every contributor in the selected scope (`Team tip` or `All branches`), sorted by lines changed (`added + deleted` descending, then `commits` descending, then name).
  - The "Contributors" summary fact reflects the total number of (post-combine) contributors instead of capping at 12.
  - Each row in "Who writes the most code" displays the contributor's display name, commit email(s) in monospace (or `No email` when a commit has no email), commit count + `% with an agent`, progress bar, and `+added −deleted` line counts.
  - Rows with multiple combined identities show the combined email list (truncated cleanly with a tooltip listing every email) and a `Split` action to undo the merge.
- **Combining contributors locally:**
  - The "Who writes the most code" section header updates its subtitle (no longer tells users to write a `.mailmap`; explains local combining) and offers a `Combine` toggle button when there are 2+ contributors.
  - Clicking `Combine` enters inline selection mode: checkboxes appear on contributor rows, clicking any row (or its checkbox) toggles selection, and an inline action bar above the list lets the user set the combined display name (defaulting to the highest-commit selected contributor's name, editable via a text input) and click `Combine` (enabled once 2+ rows are selected) or `Cancel`.
  - Submitting saves the group under `repoOverrides[root].statsGroups` in Plenum `prefs.json` and reloads Statistics. Both `Who writes the most code`, `Contributors` count, and `Hall of fame` awards (including `Your titles` email matching) immediately reflect the combined identities.
  - Selecting an already-combined row and another row flattens them cleanly into one group.
  - Clicking `Split` on a combined row removes that group from `repoOverrides[root].statsGroups` and reloads Statistics.
- **Empty / edge states:**
  - When a repo has 0 commits, existing empty state stays unchanged.
  - When a repo has only 1 contributor (and no active saved groups), `Combine` is hidden.
  - Long names or long lists of combined emails truncate with ellipsis and expose full values in `title` attributes.
  - Pressing `Escape` while in Combine mode (when focus is in the combine bar/list) cancels Combine mode cleanly.

## Scope

| In | Out |
| --- | --- |
| Remove 12-contributor cap in `computeStats` | Creating or editing `.mailmap` files in the repo |
| Show commit email(s) on every contributor row | Editing author names/emails in git history |
| Local per-repo contributor groups in `prefs.mjs` (`repoOverrides[root].statsGroups`) | Cross-repo global author merging |
| Combine / Split UI inside Settings → Statistics | Virtualized scrolling for 10,000+ authors |
| Accurate `Contributors` count & Hall of Fame award aggregation across combined identities | Changes to git graph author column |

## Touch list

- `electron/prefs.mjs` — sanitize and persist `repoOverrides[root].statsGroups` (`[{ name, keys }]`, deduplicated, >= 2 non-empty lowercase keys per group, trimmed name).
- `electron/git/stats.mjs` — accept `groups` in `computeStats` and `loadStats`, build raw-to-group lookup, aggregate stats + `emails` + `identities` + `groupKeys`, return all people (no 12-row slice), return `root: top` from `loadStats`, include `emails` on person awards.
- `electron/main.mjs` — pass `repoOverrides?.[top]?.statsGroups` into `loadStats` inside `stats.get` handler.
- `app/main.js` — update `awardIsMine` for `a.emails`, update `statsPageHTML` & `bindStats` for full contributor list with emails, Combine selection mode + inline combine bar, and Split action.
- `app/styles/mock.css` — styling for `.stat-person` row layout (email subline, wider name column, selection checkbox, `.stat-combine-bar`, `.stat-split-btn`) matching `docs/design.md`.
- `electron/prefs.test.mjs`, `electron/git/stats.test.mjs` — unit tests for `statsGroups` sanitization, `computeStats` returning >12 people, group merging, award aggregation across merged emails, and `loadStats` with `groups`.

## Risks

- **Regressions:**
  - `app/main.js:9872` mutates `repoOverrides[root]` when saving `lanesFolder`: verify it preserves `statsGroups` and only deletes `ov[root]` when no override keys remain (it uses `{ ...ov[root] }` and `!Object.keys(ov[root]).length`, so it stays safe).
  - Empty-email commits: raw key must distinguish `email` from `name` (`c.email ? c.email.trim().toLowerCase() : 'name:' + ...`) so an empty-email author name cannot collide with an email address.
  - Stale `statsView` state when switching tabs or scope (`protected` vs `all`): reset `statsView.combining` and `statsView.selected` on repo switch or after combine/split.
- **Lane / protected assumptions:** All work stays on `feat/stats-combine-users`.
- **MCP / CLI surface:** None touched.

## Verify

- [ ] `npm test` (including new tests in `electron/prefs.test.mjs` and `electron/git/stats.test.mjs`)
- [ ] `node .agents/skills/plenum-dev/scripts/feature-check.mjs 2`
- [ ] Subagent UI, UX, and technical plan reviews & implementation reviews
- [ ] Manual visual pass in running Electron UI: open Statistics on a repo with multiple identities, verify all contributors + emails render, combine two identities, verify counts & awards update, split them back, verify clean restore.

## Plan review decisions (UI / UX / technical)

- **Preserve `statsGroups` & `lanesFolder` on partial deletes (`app/main.js:9875`):** Update `data-lanes-root` change handler to delete only `lanesFolder` and delete `ov[root]` only when empty; do the same when removing the last `statsGroups` entry.
- **Standardize `overrideRoot` key (`electron/main.mjs`, `electron/git/stats.mjs`, `app/main.js`):** Return `root: top` from `loadStats`, look up `prefs.repoOverrides?.[top]?.statsGroups || prefs.repoOverrides?.[repo]?.statsGroups`, and store `overrideRoot: data.root` on `statsView.data` without clobbering it with `tab.path`.
- **Two-line compact row with aligned `Split` column (`app/main.js`, `app/styles/mock.css`):** Keep `.stat-person` compact at 2 lines (Line 1: name + inline monospace email + optional merged badge; Line 2: commits + `% with an agent`) with `minmax(240px, 1.4fr)` and `min-width: 0` ellipsis truncation, plus a consistent trailing column for `Split`.
- **Sticky combine bar, single `Combine` button, and `Escape` handling (`app/main.js`):** Hide header `Combine` toggle and per-row `Split` buttons while `statsView.combining` is true; make `.stat-combine-bar` sticky; update name input in-place without rebuilding DOM; handle `statsView.combining` in the global `Escape` handler before `closeSettings()`.
- **Scope-switching & 1-contributor edge cases:** Show `Split` whenever `p.groupKeys?.length >= 2` (even if only 1 identity has commits in `Team tip`), union `p.groupKeys` when combining an already-merged row so off-scope keys are never dropped, hide header `Combine` when `s.people.length < 2`, and disable submit/split while `statsView.saving || statsView.loading`.

## Open questions

- None.
