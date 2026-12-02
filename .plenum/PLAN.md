# Orientation: where am I? (#184 + #185)

## Scope

- **User job:** Instantly see which lane/worktree you’re on, without the left rail jumping when selection expands run/setup.
- **Surfaces:** Left panel (`paintPanel` in [`app/main.js`](../../../app/main.js) — Protected vs Lanes, `laneRunHTML`), graph WIP rows ([`docs/design.md`](../../../docs/design.md) “one WIP per dirty worktree”).
- **Data/auth:** Selection is already `state.selectedLane`; no IPC change. WIP visibility is a render filter on existing `dirty` / `dirtyFiles`.
- **Done when (proposed):**
  1. Protected lives as the first row under **Lanes** (still marked Protected), so “where am I / what’s open” is one map.
  2. Selecting a lane does not shove Local/Remote — reserve a fixed run-strip slot (or keep ≥1 expanded height) so the rail geometry stays put.
  3. Graph shows **WIP only for the selected lane** (other dirty tips stay visible via lane meta / dirty counts, not extra WIP rows).
  4. **Keep today’s pill system** (one primary-looking pill + `+N`) — no twin chips / lane tint.
  5. **Current tip is louder** — checked-out / selected-lane branch always wins the visible slot and reads clearly as “you are here” (stronger `.ref.current` / HEAD mark; still one pill).
  6. **Upstream remote is a prioritized label type when drifted only** — if the tracking remote is ahead or behind the current tip, promote that remote into the visible set (second pill; displaces sibling locals/tags before `+N`). **Hard rule: never show a separate remote pill when local and upstream are on the same commit** (in sync → remote stays in `+N`). Touch: [`app/lib/graph-refs.js`](../../../app/lib/graph-refs.js) `visibleRefs`, [`app/lib/graph-live.js`](../../../app/lib/graph-live.js) `refKindRank` / pill classes.

## Pattern scan

- Fork / SourceTree: “filter by active branch” — history/WIP focus follows checkout; sidebar still lists everything.
- Tower: dedicated Worktrees section; current worktree is obvious by selection, not by scattering WIP into every dirty tip.
- Gotcha: hiding non-selected WIP must not hide that other lanes are dirty — keep dirty counts on lane rows.
- Gotcha: putting Protected under Lanes must keep its special role (never force-push, root workspace) visually distinct.

## UX flow (proposed)

1. Open a repo → Lanes accordion lists **Protected** first, then feature lanes.
2. Click any lane → selection wash + run strip appear in a **reserved** band (no accordion/Local jump).
3. Graph: one WIP row at top for the selected dirty lane only; switch selection → WIP row follows.
4. Dirty-but-not-selected lanes still show `N uncommitted` in the rail.

## Edge cases

- Clean selected lane → no WIP row (same as today when nothing dirty).
- Multiple dirty lanes → only selected shows WIP; others still dirty in rail.
- Collapse Lanes accordion → Protected collapses with it (intentional for one map); filter search still expands.
- No `lane.yaml` → reserved strip shows setup CTA without growing past reserved height.
- Worktrees section unchanged (still “not a lane”).

## Ref priority (graph pills) — decided

Keep pill chrome; change who wins, how loud, and **how many fit**.

### Fit policy
- Show **as many names as the Branch/Tag column has room for** — do **not** hard-cap at 1.
- Collapse into `+N` **only when there isn’t room**.
- Prefer showing one more pill with **light truncation/ellipsis on the last visible name** over hiding it in `+N`.

### Left → right priority (default)

**Hard: current / checked-out local is always forced into the visible set** (never collapses to `+N`), even if tags rank higher for remaining slots.

Remaining slots fill by configurable order (default below); lower ranks collapse first:

1. **Tags**
2. **Current** (also force-pinned)
3. **Tracking remote when drifted only** (skip when in sync)
4. **Protected / team primary**
5. **Other lane / worktree tips**
6. **Other local branches**
7. **Other remotes**

### Run strip (#185)

Exactly one selected lane always → one run strip under that row inside Lanes (Protected included). Empty inert shell when strip content is short; min-height reserved so switching lanes does not change Local’s offset.

### Configurable in Settings

- Pref: `graphRefPriority` — ordered kinds; Settings → Graph up/down + reset.
- Fit policy fixed; only order configurable.
- Drifted-remote gate is not configurable (always: no remote pill when tips match).

## Out of scope (this plan)

- Moving Worktrees under Lanes.
- Auto-opening ≥1 lane body forever if reserved height solves the shift.
- Twin local\|origin chips, history tint, or full Local/Remote sidebar redesign (options B–E).

## Test notes (later)

- Panel paint: Protected rendered inside Lanes body; run-strip height stable across select/deselect.
- Graph: WIP row count ≤ 1 and matches `selectedLane` when dirty.
- Manual: switch between dirty Protected and dirty feature lane — rail Local header does not jump.
