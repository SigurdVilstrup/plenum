# Feature plan: fix renderer sluggishness over time

## Goal

Stop Plenum’s board UI from getting slower the longer a window stays open (clears on ⌘R). Live diagnosis on a ~3-day `0.5.0` session showed sustained renderer/GPU CPU; prefs have `showLaneResources: false`, so lane-mem polling is not the user’s path. Ship fixes that keep idle/session cost bounded without changing everyday board UX.

## Diagnosis (ranked)

1. **Load-older viewport cascade (progressive, ⌘R-reset)** — `attachOlderSentinel` uses an IntersectionObserver + rAF `tryLoad` that calls `loadOlderHistory` whenever the foot is on screen. If the graph does not fill the viewport (or the foot stays intersecting after a page), `historyLimit` climbs `120 → … → 5000`. Every later settle/paint/`boardsEqual` walks that whole commit list and rebuilds the graph. ⌘R resets `historyLimit` to 120 → snappy again.
2. **Forever update-badge pulse + other infinite CSS (constant GPU)** — already fixed on `main` (`perf: stop forever pulse…`); live `0.5.0` still pulses while an update is available. Contributes constant ProMotion/GPU tax; not the ⌘R pattern alone.
3. **Hidden xterm still fed / cursor blink** — run log closed keeps the terminal alive and writing; secondary session cost.
4. **Warm tabs hold full boards + 8s refresh** — up to 8 heavy snapshots; worsens with (1).
5. **Full `paintPanel` on usage ticks** — only when `showLaneResources` is on (off for this prefs file); still fix cheaply while here.

## User-visible behavior

- Happy path:
  - Opening a repo still shows ~120 recent commits.
  - At most **one** automatic older page may load while the foot stays continuously intersecting (covers short-viewport fill). After that, auto pauses and the foot shows a quiet focusable **Load older** control whenever more history exists.
  - Clicking **Load older** loads one page (up to the existing 5000 hard max) and returns to the paused control if still more — no unbounded auto resume.
  - Scrolling so the foot leaves and re-enters may arm one more silent auto page (optional nicety); the button is always the reliable path when auto is paused.
  - Sessions no longer silently inflate to thousands of commits.
  - With an update available, the red badge stays static (already on `main`).
  - Closing the run-log drawer stops terminal parse/blink work until reopened.
- Empty / first-run: unchanged.
- Errors / conflicts: load-older failures still retry with the existing streak limit while auto is armed; when paused, fail restores the visible control (not sr-only). Soft-capped/paused is **not** “End of history.”
- Keyboard / shortcuts: Load older is a real `<button>` (Enter/Space). ⌘R remains a hard reset but should no longer be needed for this class of lag.

## Plan review decisions

- UI: paused/capped foot reuses `.load-older` chrome with muted “Load older” copy — not a primary CTA; state machine: silent auto → loading → auto-paused (visible control) → end.
- UX: visible control whenever auto is suppressed (not only at soft-cap 480); leave/re-enter alone is not the unlock.
- Tech: soft-cap / ≤1 auto page per continuous intersection is the required anti-cascade gate; apply to IO, scroll, rAF, and `scheduleOlderRetry`; extract pure helpers for tests; term close must drop/buffer writes + blink off and re-attach on open.

## Scope

| In | Out |
| --- | --- |
| Gate load-older so it cannot viewport-fill-cascade to 5000 | Full graph virtualization (follow-up if still needed) |
| Soft auto cap + optional explicit “Load older” when capped | Changing default history window size for first paint |
| Pause/dispose terminal work when drawer hidden | Rewriting warm-tab architecture |
| Skip full panel rebuild on usage-only updates when resources shown | Main-process git watch redesign |
| Tests for sentinel cascade + usage paint skip | Shipping the release / cherry-picking 0.5.2 side-branch features |

## Touch list

- `app/main.js` — load-older gating + soft cap; `closeRunLog` pause term; usage paint patch
- `app/lib/lane-term.js` — pause blink / optional pause writes when drawer closed (if not already)
- `app/styles/*` — none unless load-older foot needs a visible control when soft-capped
- tests — unit/DOM-ish coverage for “short viewport does not chain-load”; usage paint no full rebuild
- docs — none

## Risks

- Regressions: users who relied on short graphs auto-filling more history must scroll once (acceptable). Soft cap must still allow intentional loading.
- Lane / protected assumptions: none.
- MCP / CLI surface: none.

## Verify

- [ ] Manual: tall window, small history page — confirm limit stays ~120 until scroll near bottom; after scroll, one page loads; foot leaving/re-entering required for next page (no runaway).
- [ ] Manual: leave run log closed with a chatty lane — Activity Monitor renderer CPU should not climb from term parsing.
- [ ] Manual: with Resources “show numbers” on, RSS ticks update badges without full panel flicker.
- [ ] `npm test` / `feature-check`
- [ ] UX: load-older still feels effortless when scrolling history
- [ ] Technical: no new timers; existing IO/retry streak preserved

## Open questions

- Soft auto cap value: **480** (4 pages) vs **360** — defaulting to **480** unless review objects.
- Visible “Load older” button once soft-capped vs silent stop until scroll — prefer a quiet foot button when capped so deep history remains reachable without raising the auto ceiling.
