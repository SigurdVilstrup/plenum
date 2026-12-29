# Design

Visual contract for the Plenum Mac app. Near-black canvas, charcoal panels, hairline borders, one lavender accent for real actions, focus, and the selected lane — never decoration. Four surface looks: dark/light × muted/vibrant (Appearance → Surfaces).

## Colors (roles)

| Role | Dark | Light | Use |
| --- | --- | --- | --- |
| Canvas | `#010102` | `#f5f6f8` | Window ground |
| Surface 1–3 | `#0f1011` → `#18191a` | `#eef0f4` → `#dce1e9` | Panel, hover, selection |
| Hairline / strong | `#23252a` / `#34343a` | `#d2d7e1` / `#bcc3d0` | Separation (no inner shadows) |
| Ink → tertiary | `#f7f8f8` → `#62666d` | `#0c0d12` → `#858d9b` | Four reading levels |
| Primary | `#5e6ad2` | `#5e6ad2` | Buttons, focus, selected lane, checked-out branch pill + target node |
| Success / warning / danger | green / amber / red | same roles | Ready, drift, destructive |
| Human / assisted / agent | blue / amber / coral | same roles | Authorship on tips |

Lane 0 (primary) stays neutral in the graph; the selected lane takes primary; others cycle secondary lane hues.

## Typography and icons

System UI stack. Display at 600 with slight negative tracking for the selected lane name and page titles. Body 13px. Mono 11px for refs, SHAs, paths, WIP counts.

Icons: Phosphor Regular, 16px, `currentColor`, vendored in `app/icons.svg`. No tiles behind icons. Action → glyph map: [`icons.md`](icons.md).

## Layout

- Window ~1280×800, hairline-strong border, soft desk shadow only.
- Title bar (40px = 39px main + 1px hair): traffic lights, inset tab strip (~8px top pad so tabs sit shorter), mark + Jump on the right. Active tab uses an SVG silhouette (R=8 convex top / concave ears) that melts into the page; hairline tips sit on the hair pixel center.
- Lanes panel (~260px): Filter, then accordion **Lanes** (Infrastructure first as a one-line tree root when the repo has `shared:` or shared resources, then Protected as a marked row, then prepared worktrees — lanes hang off Infrastructure with hairline elbows) / Worktrees (collapsed by default) / Local / Remote (collapsed by default) — each open body has a persisted max-height with a hairline drag handle; bodies scroll inside the cap; Settings at the bottom. Exactly one run strip inside Lanes: under the selected lane (Protected included), or under Infrastructure when it is targeted — the selected lane then keeps a bold name without fill. Default strip is Start · Test · Services · ⋯ (Settings → General → Lane run strip); Start always stays; optional controls move between the strip and ⋯; Frontend links can pin per-frontend open buttons. Action buttons sit in a nowrap `.lane-run-acts` row so a narrow panel does not wrap them. Every runnable row shows run state as a knock-out badge on its mark (green running, amber starting, red failed; stopped has none), with reserved min-height so switching selection does not shove Local/Remote. Team tip (integration ref) is separate from the Protected main checkout role.
- Board toolbar above panel + graph: lane facts left; Commit / Stash / Pop / Pull / Push, then Finder and Open in editor.
- Graph owns the rest of the window: column header, 30px rows, SVG edges/nodes. Default columns: Branch / Tag (~148px) | Graph (136px) | Author (22px) | Commit | When — SHA is off until turned on in Settings → Appearance (`graphColumns` in prefs). Branch and tag pills sit left-aligned in the left lane, as many as the column width allows (fit-by-width; +N only when out of room); order is Settings → Appearance (`graphRefPriority`), with the checked-out tip always force-visible, accented with a lit stub connector into a double-ring target node, and its subject semibold while `main` stays neutral unless checked out. Tracking remote appears as its own pill only when ahead/behind the current tip. Signature detail: one WIP row for the **selected** dirty lane only — prepared lanes show stack + name, plain worktrees show tree-structure + name (lane color); protected WIP leaves Branch / Tag blank. Other dirty lanes keep counts in the rail. Dashed node + change count as before.

Nothing is a card. Structure is list + full-height graph; Plenum facts (behind team branch, protected primary, authorship, running) are marks and pills on that structure — refs in the Branch/Tag lane, the rest on the row.

## Lane resources

Only for recipes with a valid `resources:` block. Legacy recipes keep the panel above unchanged.

- **Start guide** (sheet, up to 880px wide): eyebrow `sliders-horizontal` + "Resources · <lane>", title "What will you change in this lane?", one line of explanation. When the lane’s changed files map to some resources, a 12px ink-subtle reason sits under that paragraph and those boxes start checked. Left: one `list-row choice` per resource (checkbox, palette icon, name, a small line "runs in this lane" / "borrows from baseline" / "borrows from Protected" / "shared by every lane", mono port on the right, 44px min row). Shared resources are fixed and unchecked. Right: the read-only resource graph on canvas with a hairline border; it drops under the list below 820px. Footer: a 12px plan line in ink-subtle ("Starts shared infra, a baseline backend and web."), warning-coloured when nothing is checked, then Cancel / Start. On a saved set that differs from the suggestion, a full-width 12px “Use suggested: …” text control sits above the plan line. On a running lane the primary button reads Apply (`check-circle`) and the sheet closes on submit so the panel's load state is visible. Resources… reopens it from the run strip, the ⋯ menu, or the lane context menu (when the recipe has resources). Protected never gets the guide.
- **Run-strip hint:** when the selected feature lane’s saved set differs from the current suggestion, one full-width 11px ink-muted line under the acts: “Files now match …” plus a text Resources… control. No fill, no notice border. Hidden until the suggestion is known, and on Protected or a matching set.
- **Board tree:** Infrastructure (`plugs-connected`) is the root. Under it, in order: Protected; the baseline as its own row (resource icon, names joined with " · ", line "shared · started by Plenum" or "started outside Plenum") with the lanes that borrow from it one level deeper; then lanes that run everything themselves. With `protected: shared` and Protected running, lanes that borrow from Protected nest under Protected. Hairline elbows as elsewhere; lane rows stay plain, name plus one line like `web · backend from baseline` (owned first, borrowed in ink-tertiary, shared left out). No per-resource rows. With nothing running the tree keeps its shape.
- **Run log:** one segmented tab per instance the lane uses, with its palette icon: the lane's own first, then borrowed ones, whose tooltip names the source and says they are read only.
- **Load state:** while Plenum applies a change, a strip at the top of the Lanes section (5% primary tint, hairline bottom) shows "Applying changes", a done/total count, and one 11px line per step: `circle-dashed` pending, spinner running, `check-circle` done (success), `warning-circle` failed (danger), `minus` skipped (ink-tertiary). It disappears when the work settles and a toast sums up the result.
- **Lane notices:** inside the run strip, a 2px left border (danger for a failed lane, warning for "couldn't move" and similar) with a one-line headline, a Details link, and up to 76px of mono log tail on canvas.
- **Cleanup hints:** `broom` rows under the Lanes body, 11px ink-muted, hairline dividers, capped at 96px and scrolling. An idle baseline started by Plenum gets a small Stop; everything else is text only. Auto-stops arrive as a plain toast.
- **Stop confirmations:** sheets with a `warning-circle` warn eyebrow and the affected lanes as a compact list. Baseline: "Stop backend?" / "Stop backend and 2 lanes". Protected: "Lanes borrow from Protected" / "Move lanes and stop". The destructive button is danger-styled.

## Resources page

Settings → Resources (`gauge` in the nav). Title, one line "Measured from each process tree. Shared instances count once.", and a "Show numbers in the lane list" switch on the right (off by default).

- **Budget box:** `gauge`, the total in a large mono figure, "of <budget> memory budget", total CPU with `cpu`, and the budget select (Auto (70% RAM), 4–32 GB). Below it a 10px stacked bar on surface 3, one segment per instance in lane hues, 1px gaps.
- **Instance table:** columns Instance / bar / Memory (`memory`) / CPU (`cpu`) / Up (`timer`) / By, 12px rows with hairline separators, sorted by memory. Instance cell: palette icon, name, a "Heavy" warning pill when its lane uses more than a quarter of the budget, and the lane or "started by Plenum" underneath. Heavy rows get an 8% warning tint. Numbers are tabular.
- **Lane list numbers** (when the switch is on): memory at 10.5px ink-tertiary on each running lane row, warning and semibold when heavy, and a "Memory" total row above the panel foot.
- Empty: "No services running. Start a lane to measure memory and CPU." Windows shows a notice instead of numbers.

## Agent UI work

Prefer this contract over generic “AI default” layouts. The `avoid-ai-design` skill under `.agents/skills/` flags purple gradients, Inter-everywhere, three-card heroes, and the common “tasteful” replacements.
