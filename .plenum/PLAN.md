# Feature plan: startup-glyph

## Goal

Replace the rounded dock-tile icon and cramped toolbar-sized controls on Plenum’s startup screen (`#empty`) and fullscreen loading state (`#loading`) with the standalone Plenum glyph formed by a coalescing dot-field animation adapted from `site/index.html`, paired with properly proportioned hero typography, themed action buttons, and secondary links.

## User-visible behavior

- **Startup / empty screen (`#empty`)**:
  - Uses the standalone Plenum glyph (`MARK_PATH` from `branding/plenum-mark.svg`) with no rounded-square dock tile or drop shadow.
  - On first reveal, dots scatter across the empty stage and coalesce smoothly into the standalone glyph (`easeOutCubic`). Once settled, nearby dots gently lean toward the pointer on hover and stop their animation loop when idle (0% idle CPU).
  - Properly scaled hierarchy below the glyph: `17px` (`font-weight: 600`, `-0.02em` tracking) heading (`Open a repository to see its lanes`), `13px` subtitle (`Parallel git worktrees with per-lane runners, diffs, and merges.`), side-by-side `40px`-tall `Open folder…` (`.btn.primary.empty-cta` using `var(--primary)` / `var(--on-primary)`) and `Clone…` (`.btn.empty-cta`) buttons with `16px` Phosphor icons (`folder-simple` and `cloud-arrow-down` per `docs/icons.md`), and a `13px` secondary row (`Init repository…` with `plus` icon, `Quick start`, and clickable `Command palette` with `<kbd class="mod-p">⌘P</kbd>`).
  - No `·` middot template separators (`SD4d`-clean spacing via flex `gap`).
- **Fullscreen load & load-error state (`#loading`)**:
  - Replaces the static small SVG + skeleton bars (`is-skeleton` / `.loading-skeleton`) with the same fullscreen dot-glyph stage (`#loading-mark-canvas` + `#loading-glyph-slot`), animating dots in a subtle coherent orbital/breathing drift around the glyph while `#loading-title` (`Opening repository…`) and `#loading-path` (preserving `html.feedback-redact` redaction) sit below.
  - Used for every fullscreen load surface: cold app launch with a saved active tab, `openRepoPath`, cold tab switch (`selectTab`), and `tab && !state.board` in `paint()`.
  - When `board.get` fails during `boot()` or `selectTab()`, `#loading` settles the glyph (stops orbital drift), updates `#loading-title` to `Couldn’t open repository`, shows the error detail, and offers `Try again` and `Close tab` actions instead of leaving an endless spinner/drift.
- **Reduced motion & themes**:
  - Listens to `prefers-reduced-motion: reduce` at init and on `'change'` events; when active, renders the crisp settled dot-glyph immediately with no `requestAnimationFrame` loop or pointer-hover lean.
  - Uses CSS theme tokens (`var(--primary)`, `var(--primary-hover)`, `var(--on-primary)`, `var(--surface-2)`, `var(--hairline-strong)`, `var(--radius-md)`) so all 7 chromas (`muted`, `vibrant`, `arcade`, `fairytale`, `studio`, `retro`, `bricks`) in both Dark and Light modes apply faithfully, and derives dot-glyph color stops from `--primary` (using exact lavender forge stops for `#5e6ad2`).
- **Keyboard / shortcuts**:
  - Preserves `<kbd class="mod-p">⌘P</kbd>` inside `[data-palette-open]` so Windows/Linux rewrites it to `Ctrl+P`, and updates `app/lib/tour.js:73` to use `${MOD}P`.

## Scope

| In | Out |
| --- | --- |
| Shared `app/lib/mark-field.js` dot-glyph controller + pure helpers | Changing `site/index.html` or `site/mark-lab.html` |
| Redesigned `#empty` and `#loading` (incl. load-error actions) in `app/index.html` | Inline pane loaders (`run-log`, `changes`, `branch-overview`, `settings`) |
| Proportional startup/loading styles in `app/styles/app.css` | Changing global toolbar `.btn` sizing in `app/styles/mock.css` |
| Lifecycle wiring + `!api` boot guards in `app/main.js` | Altering `repo.clone` / `repo.init` modal flows |
| `docs/icons.md` entry for `Open folder…` (`folder-simple`) and `Init repository…` (`plus`) | |
| Unit tests in `app/lib/mark-field.test.mjs` + `app/lib/tour.js` `${MOD}P` fix | |

## Touch list

- `app/lib/mark-field.js` (new) — `MARK_PATH`, `parseHexColor`, `deriveMarkStops`, `lerpMarkColor`, `easeOutCubic`, `sampleHomesFromData`, `createMarkField` controller (idempotent `setActive`, `playAssemble`, `setMode`, `refreshTheme`, zero-size `ResizeObserver` guard, visibility/reduced-motion listeners, injectable hooks for headless testing).
- `app/lib/mark-field.test.mjs` (new) — unit tests for color derivation/stops (dark/light/chromas), `easeOutCubic`, `sampleHomesFromData` grid sampling, idempotent `setActive`, hidden-state listener/ResizeObserver gating, and reduced-motion guards.
- `app/index.html` — update `#loading` (add `#loading-mark-canvas`, `#loading-glyph-slot`, `#loading-error`, `#loading-retry`, `#loading-close-tab`; remove `is-skeleton` and `.loading-skeleton`) and `#empty` (add `#empty-mark-canvas`, `#empty-glyph-slot`, scaled `.empty-actions` with `folder-simple` / `cloud-arrow-down` icons, `.empty-links` with `plus` icon + `data-tour` + `data-palette-open` `<kbd class="mod-p">⌘P</kbd>`; start `#empty` `hidden`).
- `app/styles/app.css` — update `.loading-screen, .empty-screen` to `inset: 0` with `overflow-y: auto`; remove `.empty-logo` tile, `.loading-logo`, `.loading-card`, `.loading-screen.is-skeleton`, `.loading-skeleton` rules; add `.mark-canvas`, `.glyph-slot`, `.empty-content`, `.empty-title`, `.empty-sub`, `.empty-actions`, `.btn.empty-cta`, `.empty-links`, `.ghost-link`, `.loading-error`; preserve `html.feedback-redact #loading-path` and `:focus-visible`.
- `app/main.js` — guard `boot()` and `applyPrefs()` when `!api` (`window.plenum` absent in Vite preview); declare `emptyMark` / `loadingMark` before top-level `applyTheme()`; add centralized `syncMarkScreens()` synced strictly to `!el.empty.hidden` / `!el.loading.hidden` across `setLoading()` and `paint()`; handle `state.loadError` in `boot()`/`selectTab()`/`paint()` with `Try again` and `Close tab`.
- `app/lib/tour.js` — replace hardcoded `⌘P` on line 73 with `${MOD}P`.
- `docs/icons.md` — document `Open folder…` (`folder-simple`) and `Init repository…` (`plus`).

## Risks

- Regressions:
  - Vite preview without `api` (`window.plenum`) blank-screening when `#empty` starts `hidden` → mitigated by `if (api)` guards in `boot()` (`os.editors`, `os.diffMergeTools`, `tabs.list` fallback `{ tabs: [], activeId: null }`) and `api?.setZoom?.(...)` in `applyPrefs()`.
  - Leaked `requestAnimationFrame` loops or spurious `ResizeObserver` work when hidden → mitigated by `syncMarkScreens()` and gating all listeners + `ResizeObserver` zero-dimension checks on `active`.
  - Unrelated `paint()` calls resetting the scatter animation → mitigated by idempotent `setActive(true)` in `createMarkField`.
  - Failed `board.get` trapping user in loading animation → mitigated by `state.loadError` + settled glyph + `Try again` / `Close tab` buttons.
- Lane / protected assumptions: implemented strictly on `feat/startup-glyph` lane.
- MCP / CLI surface: none.

## Verify

- [x] `npm test` (including `app/lib/mark-field.test.mjs`)
- [x] `node .agents/skills/plenum-dev/scripts/feature-check.mjs 7`
- [x] `node .agents/skills/avoid-ai-design/scripts/detect.mjs` check on touched files
- [x] Subagent UI, UX, and technical reviews of implementation
- [x] Visual pass in live Vite/Electron app (`#empty` dark/light & chromas, coalesce animation, pointer hover, `#loading` cold switch & error state)
