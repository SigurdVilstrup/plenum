# Feature plan: protected-two-line

## Goal

Replace the cramped single-line Protected row and error-styled `no lane.yaml` run strip in the Lanes sidebar with a **Two-Line Protected Identity** layout (Option 3). Protected shows its branch name and git state on line 1, a calm role/runner subtitle (`Protected · Git only` or `Protected · Shared data` / `Snapshot data` / `Isolated data`) on line 2, and—when no `.plenum/lane.yaml` exists—a framed **Set up lane runner** action button instead of a warning icon and `no lane.yaml` jargon.

## User-visible behavior

- **Happy path (without `.plenum/lane.yaml`):**
  - Under **Lanes**, the Protected row (`index === 0`) renders two lines aligned to the text column beside a top-aligned `shield-check` mark:
    - Line 1: `<span class="name">${esc(primary.name)}</span>` (preserving `.lane-row .name` for `html.feedback-redact` and showing `(detached)` when detached) on the left; `clean` (or `<N> uncommitted`) + any open agent badges (`flex-shrink: 0`) on the right.
    - Line 2: `Protected · Git only` in subtle 11px text (`--ink-subtle`, single-line truncated with ellipsis), replacing the all-caps `PROTECTED` suffix.
  - When Protected is selected and `!primary.runnable`, `.lane-run` renders a full-width framed secondary button (`Set up lane runner` with `gear-six` per `docs/icons.md`, opening the Lane setup / doctor flow via `data-act="doctor"`), with no `warning-circle` icon and no `no lane.yaml` text.
- **Happy path (with `.plenum/lane.yaml`):**
  - Line 1: `<span class="name">${esc(primary.name)}</span>` + `clean` / `<N> uncommitted` + agent badges.
  - Line 2: `Protected · Shared data` (or `Protected · Snapshot data`; when `dataMode === 'isolated'`, omit `Isolated data` since `isolated` is reserved and render `Protected`), plus `Running` state (`Protected · Running · Shared data` / `Protected · Running · Snapshot data` / `Protected · Running`, and `.mark.protected.running:not(.alert)` in `--success`). If `!primary.runnable`, `!runnable` always wins over `running` (`Protected · Git only`).
  - Line 2 carries an informative `title` tooltip preserving the `Shared data` / `Snapshot data` production-safety explanation (`Shared data: local throwaway DBs shared across lanes — not staging or production.`).
  - When Protected is selected and `primary.runnable`, `.lane-run` renders the runner icon buttons (`Start`/`Stop`, `Test`, `Services`, `Logs`). Because Protected already surfaces its data mode on line 2, the redundant `database` icon is omitted from Protected's `.lane-run` strip while remaining on non-primary worktree lanes (which stay single-line rows).
- **Empty / first-run / filtered:**
  - Unselected Protected keeps its two-line identity without expanding `.lane-run`.
  - When the Filter input hides Protected and no prepared lanes match, `lanesEmpty` remains calm (`No match` when filtering; `Set up lane runner` CTA when empty).
- **Errors / alerts / blocked states:**
  - When `primary.alert` is true (`dirty > 0`, `!onTeam`, or `ahead > 0`), the mark continues using `warning-circle` with `.mark.protected.alert` (`--danger`).
  - When `boardBisecting()` or `laneDetached(primary)`, the `Start` button inside `.lane-run` stays disabled with its existing tooltip.
  - Unprepared worktree lanes (`l.prepared === false && !l.isPrimary`) keep their existing `setup incomplete` + `Repair` strip unchanged.
- **Keyboard / shortcuts:**
  - Clicking anywhere on the Protected row selects `lane 0`; clicking `Set up lane runner` triggers `openLaneSetup()` cleanly with `stopPropagation()` and remains keyboard-focusable as a `<button>`.
  - Right-click context menu on the Protected row continues opening `openLaneCtxMenu`.

## Scope

| In | Out |
| --- | --- |
| Two-line Protected row markup & styling (`app/main.js`, `app/styles/app.css`, `app/styles/mock.css`) | Changing non-primary worktree lane rows or Worktrees section rows |
| Calm framed `Set up lane runner` button when `!l.runnable` | Changing `Settings → Lane` or Lane setup wizard flow |
| Pure helper + unit test for Protected subtitle / run-strip state | Changing Electron IPC, `board.mjs`, or `laneStatus()` contract |
| Light/dark + muted/vibrant theme alignment and `section-heights` compatibility | Adding new icons not in `app/icons.svg` |

## Touch list

- `app/main.js` — update `primaryBlock` in `paintPanel()` (`lanesEmpty` wording too) and `laneRunHTML(l)`; align `.lane-run` padding (`36px` left) and `lanesReserve` height so switching selection between Protected, lanes, and worktrees does not jump Local/Remote.
- `app/lib/protected-row.js` + `app/lib/protected-row.test.mjs` — pure helper for Protected subtitle text, tooltip, and `!runnable`/`running`/`dataMode` edge cases, covered by `npm test`.
- `app/lib/section-heights.js` — bump `SECTION_HEIGHT_DEFAULTS.lanes` from `120` to `136` so the two-line Protected row + `.lane-run` + a prepared lane fit comfortably without clipping.
- `app/styles/app.css` & `app/styles/mock.css` — replace `.protected-label` usage with `.lane-stack` / `.protected-sub` (top-aligned `.mark.protected`, single-line truncation on both lines), style `.lane-run-setup` / `.lane-setup-btn` (`28px` height fitting inside `.lane-run` `min-height: 42px`), and suppress `.mark.protected.running::before { content: none; }` unconditionally while coloring `.mark.protected.running:not(.alert)` with `--success`.
- `package.json` — `app/lib/*.test.mjs` already runs in `npm test`.

## Risks

- **Regressions:** Switching selection between Protected (tall two-line + `.lane-run`), a prepared lane (single-line + `.lane-run`), and a Worktree (`lanesReserve`) could shift `Local` / `Remote` headers if `lanesReserve` or `.lane-run` height doesn't match; verify visually and in CSS (`min-height`). Also check `SECTION_HEIGHT_DEFAULTS.lanes` (`120px`) so Protected + `.lane-run` doesn't clip or scroll unnecessarily at default height.
- **Lane / protected assumptions:** Only `primary` (`index === 0`, `l.isPrimary`) gets the two-line Protected identity; if `!l.runnable` occurs on a non-primary lane (corrupt/missing manifest edge case), the framed `Set up lane runner` button still works safely because `data-act="doctor"` calls `openLaneSetup()`.
- **MCP / CLI surface:** None touched; renderer-only UI change.

## Verify

- [x] Manual UI walk in Electron (visual pass on `tmp/smoke-repo` with and without `.plenum/lane.yaml`, Light and Dark themes, Clean and Dirty, Stopped and Running, switching selection across Lanes and Worktrees).
- [x] `npm test` and `node .agents/skills/plenum-dev/scripts/feature-check.mjs protected-two-line` (`lane-surface`, `npm-test`, `lane-test` green; 0 P0/P1 findings in changed files).
- [x] UX edge cases: narrow 260px sidebar truncation on long branch names and setup CTA, open agent pills (`laneAgentsHTML`), `primary.alert` state, keyboard focus ring on `Set up lane runner`, `aria-pressed` parity.
- [x] UI / UX / Technical subagent reviews on plan and final diff.
