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
- Title bar (~52px): traffic lights, mark, tab strip; live sync + ⌘K on the right.
- Lanes panel (~260px): Filter, then accordion **Lanes** (Infrastructure first as a one-line tree root when the repo has `shared:`, then Protected as a marked row, then prepared worktrees — lanes hang off Infrastructure with hairline elbows) / Worktrees / Local / Remote — each open body has a persisted max-height with a hairline drag handle; bodies scroll inside the cap; Settings at the bottom. Exactly one run strip inside Lanes: under the selected lane (Protected included), or under Infrastructure when it is targeted — the selected lane then keeps a bold name without fill. Every runnable row shows run state as a knock-out badge on its mark (green running, amber starting, red failed; stopped has none), with reserved min-height so switching selection does not shove Local/Remote. Team tip (integration ref) is separate from the Protected workspace role.
- Board toolbar above panel + graph: lane facts left; Commit / Stash / Pop / Pull / Push, then Finder and Open in editor.
- Graph owns the rest of the window: column header, 30px rows, SVG edges/nodes. Default columns: Branch / Tag (~148px) | Graph (136px) | Author (22px) | Commit | When — SHA is off until turned on in Settings → Graph (`graphColumns` in prefs). Branch and tag pills sit left-aligned in the left lane, as many as the column width allows (fit-by-width; +N only when out of room); order is Settings → Graph (`graphRefPriority`), with the checked-out tip always force-visible, accented with a lit stub connector into a double-ring target node, and its subject semibold while `main` stays neutral unless checked out. Tracking remote appears as its own pill only when ahead/behind the current tip. Signature detail: one WIP row for the **selected** dirty lane only — prepared lanes show stack + name, plain worktrees show tree-structure + name (lane color); protected WIP leaves Branch / Tag blank. Other dirty lanes keep counts in the rail. Dashed node + change count as before.

Nothing is a card. Structure is list + full-height graph; Plenum facts (behind team branch, protected primary, authorship, running) are marks and pills on that structure — refs in the Branch/Tag lane, the rest on the row.

## Agent UI work

Prefer this contract over generic “AI default” layouts. The `avoid-ai-design` skill under `.agents/skills/` flags purple gradients, Inter-everywhere, three-card heroes, and the common “tasteful” replacements.
