# Feature plan: sticky-pins

## Goal

Pinned branches in Local / Remote stay visible at the top of their list while the rest scrolls (#166), and the hairline under the pin block has even padding so the pin zone reads clean against the rest of the rail.

## User-visible behavior

- Happy path: with one or more pinned tips, scroll Local or Remote — pins (and the divider under them) stay stuck to the top of that list body; unpinned tips/folders scroll underneath.
- Empty / first-run: no pins → no sticky block, no divider (unchanged).
- Errors / conflicts: n/a (pure chrome).
- Keyboard / shortcuts: pin/unpin stays right-click only; sticky does not change focus order beyond wrapping pins in a container (rows remain the same buttons).

## Scope

| In | Out |
| --- | --- |
| Sticky wrapper around pinned rows + divider in Local/Remote lists | Changing pin/unpin behavior or storage |
| Even divider padding (fix #156 `6px 10px 4px` asymmetry) | Sticky across the whole panel (Lanes/Worktrees headers) |
| Opaque sticky background matching the rail | New pin UI chrome, shadows, fades, badges |

## Touch list

- `app/main.js` — `renderBranchListHTML`: wrap pinned rows (+ divider when present) in `.branch-pins`
- `app/styles/app.css` — `.branch-pins`: `position: sticky; top: 0; z-index: 1; background: var(--surface-1); display: flex; flex-direction: column; gap: 1px` (match `.branch-list` so pin-row density does not collapse); even `.branch-pin-divider` margins (`6px 10px`, keep horizontal inset)
- tests — none new expected (render is string HTML in the renderer); cover via `npm test` / `feature-check` + manual scroll
- docs — none (issue closes the ask)

## Risks

- Regressions: opaque `surface-1` **and** `z-index: 1` required — later siblings in a flex column paint above earlier ones, so scrolled unpinned rows would cover the sticky block without a stacking context.
- Wrapper must keep `display: flex; flex-direction: column; gap: 1px` or the 1px between pinned rows collapses.
- Many pins: sticky block can fill most of a short list body — acceptable; leave a usable scroll strip for unpinned tips; do not add max-height/scroll inside pins unless it becomes a real complaint.
- Nested scroll: sticky is relative to `.branch-list` (`overflow: auto`), not the outer `.panel-scroll` — correct for “stick while this list scrolls.”
- Lane / protected assumptions: feature lane only; no electron/MCP changes.
- MCP / CLI surface: none.

## Verify

- [x] Sticky CSS fixture scrolled under pins — thread render
- [x] Lane Electron (smoke-repo): pin `main` + `feat/alpha`, scroll Local — `stuck: true`, divider `6px 10px`
- [ ] Remote sticky (same CSS path; not separately exercised)
- [x] Divider spacing even (`6px 10px`)
- [x] Opaque `surface-1` + z-index (pins stayed at listTop while scrollTop moved)
- [x] `npm test` (369 pass) on the lane
- [x] `feature-check --skip-test`: lane-surface ok; avoid-ai hits pre-existing
- [ ] Context menu pin/unpin + checkout on sticky rows (handlers unchanged; light smoke only)

## Open questions

- None blocking — even vertical divider margin (`6px 10px`) is the default; adjust after visual pass if it still feels tight.
