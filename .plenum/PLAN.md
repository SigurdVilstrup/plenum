# Plan: shorter titlebar tabs + silhouette melt

See also parent scratch: `.scratch/smart-implement/shorter-titlebar-tabs/PLAN.md` (may live on protected checkout).

## Goal
Shorter tabs (~8px top inset in 40px bar) + active-tab SVG silhouette: convex R=8 top, concave R=8 ears, tips at `tabH + 0.5` on the hairline.

## Folded review constraints
- Silhouette **outside** `.tabstrip-scroll` (overflow clips DROP) — titlebar-level overlay.
- Sync on paintTabs **fast path** + full rebuild + ResizeObserver (one, disconnect on change).
- `.titlebar-hair` replaces border-bottom; total height stays **40px**.
- `pointer-events: none` + `aria-hidden` on sil; keep production tab gaps; R=8 end-to-end (drop hardcoded 10px ears).
- DROP minimal (~2px) so fill covers hair without painting over the lanes rail.

## Files
`app/index.html`, `app/styles/mock.css`, `app/styles/app.css`, `app/main.js`, `docs/design.md`
