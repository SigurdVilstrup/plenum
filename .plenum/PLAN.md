# Feature plan: snappiness

## Goal

Make Plenum feel extremely responsive (#168): instant selection chrome, cheaper `loadBoard`, progressive loading UX, and DOM-scale levers — without lying about git readiness or clipping graph SVG.

## User-visible behavior

- Happy path: click commit/WIP → selection + changes skeleton same frame; file open → chrome then diff (truncated message if huge); filter typing stays smooth; quiet refresh does not hitch.
- Empty / first-run: unchanged cold-tab skeleton.
- Errors / conflicts: mutate gates still require fresh readiness; never optimistic `safe`.
- Keyboard / shortcuts: unchanged; `aria-busy` on loading panes.

## Scope

| In | Out |
| --- | --- |
| Phase 0–3 from #168 research (revised) | libgit2, React, syntax highlight |
| WIP cwd allowlist without full board | Clipped-SVG graph virtualizer |
| Coalesce + tiered board refresh | Optimistic `safe` from Light boards |
| content-visibility on rows/hunks | Unbounded warm DOM cache |

Note: 036c05e already landed instant commit selection + diff size caps (#169/#171). This lane finishes the rest.

## Touch list

- `app/main.js` — paint-before-prettyPath; debounce filter; skeletons; prefetch; softer changes enter
- `app/lib/file-pane.js` / `app/styles/*.css` — content-visibility; skeleton chrome
- `electron/main.mjs` — WIP allowlist; board coalesce
- `electron/git/board.mjs` — tiers, parallel status, defer cherry, history cache, skip enrich on light
- `electron/git/remote-health.mjs` — decouple from interactive board
- `electron/git/ops.mjs` — keep fresh readiness gates; one post board where safe
- tests — board/file/ops unit tests for allowlist, tiers, coalesce

## Risks / folded review findings

- Light never **emits** `readiness: 'safe'`; mutate paths always Full (or dedicated readiness) and ignore Light.
- Coalesce: Light must not cancel/satisfy in-flight Full — upgrade or queue.
- WIP allowlist: cwd ∈ this tab’s open worktrees only.
- Filter: keep showing current list; debounce expensive paint; drop stale epochs.
- Skeletons and “diff too large” are mutually exclusive frames; match production selection/empty chrome (no card, no left-edge flag).
- Retain last Full readiness for mutate affordances across quiet Light refreshes.
- History cache invalidates on tips + teamRef + worktree add/remove + detached HEAD.
- `content-visibility` + `contain-intrinsic-size`; prefer hunks/off-fold rows.

## Verify

- [ ] Manual: commit click, WIP file open, filter type, load-older, remove still gated
- [ ] `npm test` / feature-check
- [ ] No optimistic `safe` without cherry
- [ ] Diff too-large affordance still visible
