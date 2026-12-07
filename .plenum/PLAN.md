# Feature plan: tab-polish

## Goal

Polish repo tabs in the titlebar: add close (`x`) buttons to normal repo tabs, separate double-click inline rename from right-click `Edit…` (name + icon) and `Set Icon…` (icon picker), and upgrade the auto icon-finder to fall back to the repo image scanner and auto-pick the best 1:1 (`square`) image with `glyph`, `icon`, `logo`, `brand`, `favicon`, `mark`, or `symbol` in the name.

## User-visible behavior

- **Close (`x`) on repo tabs:**
  - Every repo tab renders a `.close` control (`x` icon, matching `New Tab`), visible on hover, on the active tab, and on keyboard focus (`:focus-visible`).
  - Clicking `x` (or middle-clicking the tab) closes that tab (with existing `Closed <title> · ⌘Z to undo` toast). Rapid clicks or double-clicks on `x` do not trigger tab rename.
- **Double-click to rename:**
  - Double-clicking a repo tab opens inline rename only (`<input>` inside `.tab.renaming`, pre-selected, `Enter` saves, `Escape` cancels, clicking outside saves) without opening the icon picker popover.
- **Right-click context menu (`Edit…`, `Set Icon…`, `Close Tab`):**
  - `Rename…` becomes `Edit…` (`pencil-simple`), opening the combined inline name input + icon picker popover.
  - `Set Icon…` (`globe-simple`, matching the Tab icon sheet eyebrow) opens the icon picker popover anchored below the tab without replacing the tab title with a text input. Clicking `Auto` or a preset icon applies immediately via `tabs.setIcon` with undo toast and closes the popover; clicking `Choose image from repo…` opens the repo image picker sheet (`openTabImageSheet`).
  - `Close Tab` (`x`, danger) remains after a separator.
  - Settings → Repo favicons copy updates to match (`Double-click a tab to rename, or right-click to edit name or icon`).
- **Auto icon-finder (`electron/repo-favicon.mjs` & `electron/tabs.mjs`):**
  - Fast path: keep checking explicit `CANDIDATES` (`favicon.*`, `apple-touch-icon.*` at repo root and common web folders) first.
  - Fallback scan: when `CANDIDATES` finds nothing, walk the repo (respecting `SKIP_DIRS`, dot-dirs, symlink containment, `PICK_DEPTH = 5`, `PICK_MAX = 300`) and look at suggested images matching `favicon|glyph|icon|logo|brand|mark|symbol|app[-_]?icon` whose natural dimensions are **1:1 square** (`width > 0 && height > 0 && max/min <= 1.05`).
  - Dimension parsing (pure Node, zero external deps): PNG (`IHDR`), JPEG (`SOF`), WebP (`VP8`/`VP8L`/`VP8X`), ICO (directory entries), SVG (`viewBox` or numeric `width`/`height` on root `<svg>`, rejecting `display:none` / sprite sheets without dimensions like `app/icons.svg`).
  - Ranking refinements: bonus for repo-name match (`repoDirName` in path/name), penalty for docs/test/fixture/screenshot folders and unrelated third-party brand marks (e.g., `github-mark.svg`, `twitter-icon.svg`) unless matching the repo name, slight preference for SVG/small crisp assets.
  - Storage: `readRepoFaviconDataUrl(repoRoot)` returns a `data:` URL for `<= 64 KB` matches; `findRepoAutoFavicon(repoRoot)` (used by `tabs.mjs`) stores `data:` when `<= 64 KB` or `faviconRel` (hydrated via `plenum-img://`) when `> 64 KB` and `<= 2 MB` in `PICK_EXTS`, keeping `tabs.json` slim while still finding high-res 1:1 PNG logos.

## Scope

| In | Out |
| --- | --- |
| Close button (`x`) and middle-click close on repo tabs | Drag-to-detach tabs into new windows |
| Double-click inline rename; right-click `Edit…` & `Set Icon…` | Custom icon upload from outside the repo |
| Pure-Node 1:1 dimension parser + smart fallback auto-finder | Adding native image-processing npm dependencies |
| Unit tests (`electron/repo-favicon.test.mjs`, `electron/tabs.test.mjs` if pure/mockable) and adding `repo-favicon.test.mjs` to `npm test` | Changing `listRepoImages` manual picker to hide non-1:1 images |

## Touch list

- `app/main.js` — add `.close` + `dblclick` + `auxclick` to repo tabs in `paintTabs()`; update `openCtxMenu()` (`Edit…`, `Set Icon…`, `Close Tab`); refactor `openRename()` into `openTabEdit(tab, anchor, { mode: 'both' | 'rename' | 'icon' })`; update Settings → Repo favicons copy.
- `app/styles/app.css` — remove `.tab .close { display: none !important; }` and `.tab.new-tab .close` override; refine `.window.app .titlebar .tab` right padding and `.tab .close` visibility (`opacity: 0`, `1` on `:hover`, `.active`, `:focus-visible`).
- `electron/repo-favicon.mjs` — add `readImageDimensions` / `isSquareImage`, improved `imageNameScore` (repo-name bonus, third-party/docs penalties), `findRepoAutoFavicon(repoRoot)`, and fallback in `readRepoFaviconDataUrl(repoRoot)`.
- `electron/tabs.mjs` — use `findRepoAutoFavicon(tab.path)` in `applyFavicon()` and `setTabIcon(tab, 'auto')`.
- `electron/repo-favicon.test.mjs` & `package.json` — add tests for 1:1 PNG/JPEG/SVG/ICO dimension detection, rejecting wide wordmarks & SVG sprite sheets, picking repo square logo/glyph/brand fallback, repo-name vs third-party ranking, and include `electron/repo-favicon.test.mjs` in `npm test`.

## Risks

- **Regressions:**
  - `paintTabs()` rebuilding DOM nodes on first click would swallow `dblclick`: currently when `sig` is unchanged, `paintTabs()` toggles `.active` in place. Ensure `close` click/dblclick/mousedown stop propagation, and `newTabActive` transition doesn't interfere with active tab double-click.
  - Existing `repo-favicon.test.mjs` tests use minimal synthetic buffers (`Buffer.from([0, 0, 1, 0])` for `favicon.ico`, `<svg xmlns="..."/>` for `public/favicon.svg`) and expect `listRepoImages` to have no size/square filter. Keep `CANDIDATES` check first and keep `listRepoImages` unfiltered.
  - `tabs.refreshFavicons` runs synchronously on startup: only parse dimensions for files matching `SUGGEST_RE` (and read only headers / first 8 KB), keeping startup fast.
- **Lane / protected assumptions:** All work stays on `feat/tab-polish`.
- **MCP / CLI surface:** None touched.

## Verify

- [x] Manual UI walk (live CDP Electron window on Plenum + brand repo): verified `x` on hover/active/focus-visible, close + undo toast, double-click inline rename (including on inactive tab & post-rename stale-closure check), right-click `Edit…` (both), right-click `Set Icon…` (icon-only popover + Escape), and auto-detected 1:1 icons on repos without root `favicon.ico`.
- [x] `npm test` (795/795 passing) and `avoid-ai-design/detect.mjs` (0 findings in changed lines)
- [x] UX edge cases: closing tab with in-flight guard, double-clicking inactive tab, `Set Icon…` escape/outside-click dismissal & viewport clamping, symlinked parent dir containment.
- [x] Subagent UI, UX, and technical reviews on plan and implementation.

## Plan review decisions (UI / UX / technical)

- **`paintTabs()` DOM reuse & `dblclick` safety:** Remove `newTabActive` (`N1`/`N0`) from `tabsRenderSignature()` and count `state.newTab ? 1 : 0` in the `existing.length` check so switching from New Tab or an inactive tab toggles `.active` in place without destroying the `<button class="tab">` before `dblclick` fires. Preserve any `.tab.renaming` node during in-place updates so async `board.get` completions do not clobber an active inline rename.
- **`.close` keyboard access, drag/dblclick isolation, & double-close guard:** Give `.close` on both repo tabs and `newTabPill()` `tabindex="0"` + `Enter`/`Space` handling and add `.tab:focus-visible .close, .tab .close:focus-visible { opacity: 1; }`. Stop `mousedown`, `click`, and `dblclick` propagation on `.close`, ignore `.close` targets in `dragstart` and `dblclick` on `.tab`, and guard `closeTab(tab)` with an in-flight `closingTabIds` `Set`.
- **`Set Icon…` (`mode: 'icon'`) keyboard focus, `Escape`, cleanup & clamping:** Add `document` `Escape` dismissal, central listener cleanup whenever `.rename-pop` closes or is replaced, initial focus on the active/first `.icon-grid` button in `mode: 'icon'`, no-op close when clicking the already-active tile, and horizontal viewport clamping in `placePop()`.
- **Settings copy & `docs/icons.md`:** Update both the subtitle and description of Settings → Repo favicons (`app/main.js:8101`), and add `Set tab icon | globe-simple` to `docs/icons.md`.
- **Dimension parsers, symlink safety, & startup speed:** Parse PNG `IHDR`, JPEG marker segments (skipping >8 KB APP/EXIF segments cleanly to reach `SOF0`–`SOF3`), WebP (`VP8`/`VP8L`/`VP8X`), ICO (`type === 1`, `0 -> 256`), and comment-stripped root `<svg>` (`viewBox` / numeric `width`+`height`, rejecting `display:none` / `hidden` / unmeasured sprite sheets). Canonicalize `realRoot = fs.realpathSync(root)` and fix `underRoot` + `isPathUnderRepos`. Bound the auto-scan (`MAX_WALK_ENTRIES = 2000`, `SUGGEST_RE` filtering before candidate cap) and in `applyFavicon` skip re-walking when a tab already has a valid `favicon` or `faviconRel` unless forced. Keep `readRepoFaviconDataUrl` at `<= 64 KB` and `findRepoAutoFavicon` storing `faviconRel` (for `PICK_EXTS` `<= 2 MB`). Include `electron/repo-favicon.test.mjs` in `npm test`.
