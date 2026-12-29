# Icons

Action → Phosphor name. Use the same glyph for the same job everywhere (toolbar, context menus, sheets, settings). Mechanical rules live in [`design.md`](design.md); this file is the lexicon.

## Rules

- **Set:** Phosphor Regular only. Vendored in `app/icons.svg`; runtime via `icon()` / `iconHTML()` in `app/lib/icons.js`.
- **Size:** 16px default (`currentColor`). `sm` where density needs it. No tiles, glows, or emoji as UI icons.
- **Name:** Pass the Phosphor id without the `i-` prefix (`arrow-up`, not `i-arrow-up`).
- **New action:** Pick from this table first. If nothing fits, add a Phosphor Regular symbol to `app/icons.svg` and a row here in the same change.
- **Danger:** Destructive actions still use their action glyph (`x`, `arrow-counter-clockwise`, `warning-circle`) and get danger styling on the control — do not invent a separate “danger icon set.”

## Git sync

| Action | Icon | Notes |
| --- | --- | --- |
| Commit | `git-commit` | Toolbar + changes pane |
| Push / Push to \<remote\> | `arrow-up` | Not a cloud; direction is “up to remote” |
| Pull | `cloud-arrow-down` | Behind counts use the same glyph |
| Fetch | `arrows-clockwise` | Remote tips |
| Force push | `warning-circle` | Overlay after reject + toolbar / menu (mode in Settings) |
| Stash / Pop stash | `stack` | Same mark for both |
| Lane (row mark, Lanes section) | `stack` | The cube; state is colour only (green = merged) |
| Rebase onto… | `arrow-counter-clockwise` | Mutate, not danger-colored by default |
| Merge branch into lane | `git-merge` | |
| Finish lane (merge) | `git-merge` | |
| Resolve conflicts | `warning-circle` | |

## Branches & worktrees

| Action | Icon | Notes |
| --- | --- | --- |
| Checkout branch / Check out | `git-branch` | Free local or remote tip |
| Select worktree | `tree-structure` | Tip already checked out in a worktree |
| Open as lane | `play` | Same metaphor as Start |
| New lane | `plus` | Section add control |
| Stage file / all | `plus` | Unstaged section and file rows |
| Unstage file / all | `minus` | Staged section and file rows |
| Changes view: tree / path | `tree-view` / `list-bullets` | Commit + uncommitted panels; not `tree-structure` (worktree) or `list` (edit history) |
| Branch / tip mark | `git-branch` | Local list rows |
| Remote tip mark | `cloud-arrow-down` | |
| Commits on a branch with no remote copy yet | `cloud-arrow-up` + count | Local list and graph pill only; plain ink. Disappears after the first push |
| Pin / Unpin | `push-pin` | |
| Rename (tab or branch) / Edit tab | `pencil-simple` | |
| Set tab icon | `globe-simple` | Tab context menu + Tab icon sheet |
| Delete branch / Close tab | `x` | Danger styling |
| Branch Overview… | `magnifying-glass` | Inspect / compare |
| Compare / vs baseline | `arrows-left-right` | |

## Lanes & runner

| Action | Icon | Notes |
| --- | --- | --- |
| Start | `play` | |
| Stop | `stop` | |
| Force kill (port conflict) | `stop` | Danger styling on the sheet button; frees listeners then retries Start |
| Restart infrastructure | `arrows-clockwise` | Details menu, context menu + Infrastructure terminal header |
| Infrastructure (`shared:` in lane.yaml) | `plugs-connected` | Root row of the Lanes tree |
| Infrastructure details | `list` + caret | Ready checks, commands, Restart, Settings |
| Test | `flask` | |
| Terminal (lane run) | `terminal-window` | |
| Processes working in a lane folder (Resources) | `folder-simple` | Started outside Plenum |
| Containers tied to a lane (Resources) | `package` | |
| Services menu | `globe-simple` (+ `caret-down`) | |
| Run strip overflow (⋯) | `dots-three` | Settings → General → Lane run strip moves off-strip actions here |
| Open service URL | `arrow-square-out` | |
| Frontend link on strip | `browser` | Optional per-frontend open buttons (Settings → Lane run strip) |
| Service kind: frontend / backend | `browser` / `hard-drives` | Leading mark in the Services menu |
| Reorder expose row | `arrow-up` / `arrow-down` | Settings → Lane |
| Lane setup / Repair / doctor | `gear-six` | |
| Remove lane | `x` | Safe remove; use `warning-circle` when the control is the unsafe “Remove !” affordance |
| Data mode (shared/snapshot) | `database` | Fact mark, not an action |
| Memory in use (Resources page) | `memory` | Usage fact, not an action |
| CPU in use (Resources page) | `cpu` | Usage fact, not an action |
| Overall load / usage meter | `gauge` | Resources page summary and its Settings nav entry |
| Uptime | `timer` | How long a lane or resource has been up |
| Cleanup hint (stale or idle resources) | `broom` | Suggests cleanup; the action itself still uses its own glyph |
| Shared instance (resource used by several lanes) | `share-network` | Reserved fact mark; vendored but no surface uses it yet (the board says "shared" in text) |
| Start guide / choose resources | `sliders-horizontal` | Guide eyebrow + "Resources…" in the run strip |
| Apply a running lane's new resource set | `check-circle` | Start guide primary button on a running lane |
| Load state step: pending / done / failed / skipped | `circle-dashed` / `check-circle` / `warning-circle` / `minus` | "Applying changes" strip; running uses the spinner, not an icon |
| Baseline or Protected stop confirm | `warning-circle` | Warn eyebrow on the sheet |

## Resource palette

Icons a lane resource can pick in `lane.yaml` (`RESOURCE_ICONS`). Fact marks, not actions. Several ids also have a job elsewhere in this file (`stack`, `globe-simple`, `database`, `terminal-window`, `plugs-connected`, `cloud`, `clock`); using them as a resource icon does not change that meaning.

| Icon | Suggested for |
| --- | --- |
| `plugs-connected` | Shared infrastructure |
| `database` | Data stores |
| `hard-drives` | Servers, backends |
| `browser` | Web frontends |
| `desktop` | Desktop apps |
| `clock` | Scheduled work |
| `cloud` | Hosted services |
| `terminal-window` | Command-line processes |
| `globe-simple` | Network endpoints |
| `stack` | Grouped services |
| `package` | Packaged workloads |
| `queue` | Queues, brokers |
| `lightning` | Caches, event streams |
| `lock-key` | Secrets, vaults (also used for Settings → Secrets and Settings → Vault) |
| `users-three` | Shared / team features, invite someone |

All icons added for resources and usage were vendored from `@phosphor-icons/core` 2.1.1 Regular (`assets/regular/<name>.svg`), paths unchanged; no substitutions. Each is added to both `app/icons.svg` and the inline copy in `app/lib/icons.js` that the renderer actually injects (`app/lib/icons.test.mjs` checks both).

## Files & clipboard

| Action | Icon | Notes |
| --- | --- | --- |
| Reveal in Finder | `folder-simple` | |
| Copy path / name / message | `files` | Multi-copy too |
| Copy SHA | `git-commit` | |
| Copy branch name | `git-branch` | Prefer over `files` when the payload is a ref |
| File in WIP tree | `files` | |
| Folder in WIP tree | `folder-simple` | |
| Discard changes | `arrow-counter-clockwise` | Danger styling · WIP only (was “Revert changes”) |
| Revert commit… | `git-commit` | New undo commit · not danger-styled |
| Amend… | `pencil-simple` | Tip only |
| Reset to… | `arrow-counter-clockwise` | Soft/mixed/hard/merge/keep sheet · warn eyebrow |
| Edit history… | `list` | Interactive rebase todo UI |
| Cherry-pick… | `git-commit` | Onto current branch |
| Create tag… | `star` | Lightweight / annotated (glyph may swap to `tag` when vendored) |
| Delete tag… | `x` | Local (+ optional origin) danger sheet |
| Stage / unstage hunks | `plus` / `minus` | On file diff pane |
| Clean untracked… | `x` | Distinct from Discard · danger |
| Open folder… | `folder-simple` | Empty state |
| Clone… | `cloud-arrow-down` | Empty state |
| Init repository… | `plus` | Empty state secondary action |
| Bisect… / End bisect | `magnifying-glass` | Session · not named Reset |
| Reflog… | `clock` | Recover tips |
| Remotes… | `cloud` | Settings + sheets |
| Submodule update… | `tree-structure` | Lane-row fact + sheet |
| Create branch copy… | `git-fork` | From commit menu |
| Copy remote link | `link-simple` | Commit or branch web URL |
| Start pull request… | `arrow-square-out` | Opens forge compare / PR page |
| Create patch… | `files` | Commit `.patch` copy / save |

## Chrome & navigation

| Action | Icon | Notes |
| --- | --- | --- |
| Settings | `gear-six` | |
| Account, signed out | `user` + small `x` badge | Footer; click opens sign-in |
| Account, signed in | Gravatar face over the email's initial (no glyph) | Footer; click opens the account menu. Red dot, like the update dot, when Vault & skills need a retry |
| Feedback | `pencil-simple` | |
| Star on GitHub (prompt) | `star` | Outline Star control after a Good rating on the sticky toast; accounts still use `github-logo` |
| Filter / search | `magnifying-glass` | |
| Select / confirm / current | `check-circle` | |
| Menu checkbox on (Auto-pull, Follow main) | `check` | Pull ▾ menu; off leaves the slot empty |
| Close / dismiss | `x` | |
| Expand accordion | `caret-right` / `caret-down` | |
| Refresh / update ready | `arrows-clockwise` | |
| Protected / team tip | `shield-check` | |
| Warning / blocked / alert | `warning-circle` | |
| Dirty / uncommitted fact | `circle-dashed` | |
| Open in editor | editor-specific (`cursor`, etc.) via `editorIcon()` | Fall back only if needed |

## Sidebar sections

| Section | Icon |
| --- | --- |
| Lanes | `stack` |
| Worktrees | `tree-structure` |
| Local | `desktop` |
| Remote | `cloud` |

## Authorship & agents

| Meaning | Icon |
| --- | --- |
| Agent / tool fallback | `robot` |
| Hall of fame / sparkle awards, Skills (Settings → Personal) | `sparkle` (and award-specific marks in stats) |

## Do not

- Swap `arrow-up` (Push) for a cloud unless the action is specifically remote-fetch flavored.
- Use `play` for anything except Start / Open as lane / continue-into-run flows.
- Use emoji as interface icons.
- Add filled / duotone Phosphor variants — Regular only.
