# infra-tree

## Goal

The repo-level `shared:` service row in the Lanes panel becomes **Infra**: a compact one-line root at the top of Lanes, with tree lines to Protected and every prepared lane, so it reads as "every lane sits on this". It becomes a selectable target with its own run strip. Run state (running / starting / stopped / failed) becomes obvious on every row. The per-lane agent CLI mark is removed.

## User-visible behavior

1. **Infra root row** (only when `board.shared.configured`):
   - First row inside Lanes, above Protected. One line (same density as today's shared row, ~30px).
   - Database icon with a state badge; name `Infra`; right-aligned state word (Running / Starting… / Stopped / Failed / External). Failed also shows `warning-circle`.
   - Tooltip: `Infrastructure · <command>` + ready checks + error text if failed.
   - Click → targets Infra (`state.infraSelected = true`). The selected lane keeps driving header + graph; only the panel strip moves. Clicking any lane row clears it. Keyboard: it's a `<button>` with `aria-pressed`.
   - Right-click → existing ctx menu (renamed strings).
2. **Infra strip** (when targeted), same height as a lane's `.lane-run`:
   - Start/Stop toggle (existing `sharedToggleBtnHTML` rules), Terminal toggle, and a **Checks ▾** dropdown (`plugs-connected` + caret).
   - Dropdown: because we don't know how many services a `shared.run` starts, list what we actually know — each ready check (port → `:5432`, URL, or command), then the `run` command (and `stop` if set), and "Edit in Settings…". No invented per-service status.
   - Only one strip is shown in Lanes: Infra's when targeted, otherwise the selected lane's. Reserve strip behavior unchanged.
3. **Tree lines**: Protected + prepared lane rows get an elbow connector from the Infra icon column when Infra exists. Lines are hairline-strong (neutral). No lines when Infra isn't configured. Lines stop at the last lane; reserve strip has none.
4. **Run state on every row**:
   - Lane / Protected mark gets a small run badge (bottom-right of the mark) when runnable: green Running, amber pulsing Starting, red Failed. Stopped = no badge (calm). Replaces the current green ring (`.mark.running::before`).
   - Failed lanes also show a trailing `warning-circle` (danger) with title "Last run failed".
   - Protected subtitle gains `Failed` alongside Running/Starting.
5. **Rename** user-facing "Shared service/Shared terminal/Shared: …" to **Infra / Infrastructure** in panel, ctx menu, error sheet, toasts, run log empty text, palette commands, lane settings group head (keeps `shared:` yaml key mentioned). "Shared data" (lane data mode) is a different concept and stays.
6. **Remove agent mark**: delete `laneAgentsHTML`, `.lane-agents` CSS, `agents` on board lanes, and `electron/lane/agents.mjs` (+ test) if nothing else uses it (only consumer is board.mjs → also saves a `ps` scan per board load).

## Files

- `app/main.js` — `sharedRowHTML` → `infraRowHTML` + `infraRunHTML` + `openInfraChecksMenu`; `paintPanel` ordering/tree classes/selection; lane mark badge; strings; remove `laneAgentsHTML`.
- `app/lib/protected-row.js` (+ test) — Failed in subtitle.
- `app/styles/mock.css` / `app.css` — badge, tree elbows, infra row/strip, remove ring + `.lane-agents` + old `.shared-row`.
- `electron/git/board.mjs`, `electron/lane/agents.mjs`(+test) — drop agents.
- `docs/design.md` — Lanes panel line mentions Infra root.

## Risks

- `state.selectedLane` is numeric everywhere; Infra targeting must NOT touch it (separate flag).
- Strip min-height reserve logic (#185) must count Infra strip as "strip in Lanes".
- Filter: Infra row hidden unless query matches "infra"/command (keep current behavior).
- Reduced motion: pulse already disabled globally.

## Verify

- `npm test`
- `npm run smoke:init` + dev app with a `shared:` in `tmp/smoke-repo/.plenum/lane.yaml`: states stopped → starting → ready → failed (bad command) → external.
- Visual: light + dark, selected/unselected, panel 260px.

## Plan review decisions (UI / UX / tech)

- Label is **Infrastructure** (user call). Icon `plugs-connected`; `database` stays the Data-mode fact.
- Targeting is keyed `root#selectedLane` (`state.infraFor`): any selection change or repo switch drops it — no need to touch the ~14 places that set `selectedLane`.
- While Infrastructure holds the strip, the selected lane keeps a bold name, no fill (`.lane-row.current`).
- Failed wins over running everywhere (`laneRunState`). One signal per row: red badge + `failed` meta (lanes) / `Failed` in Protected subtitle. No extra warning icon.
- Run badge is a knock-out dot on the mark (stopped = none); replaces the old green ring.
- State word: Ready for a one-shot that exited 0; Running for a live process or one started outside Plenum (tooltip + details say "outside Plenum").
- Details menu: state, Show error…, ready checks, run/stop commands, Restart, Open terminal, Edit in Settings…. Palette adds "Go to Infrastructure".
- Known limit: a lane's failed state can disappear when the registry prunes a dead pid (unchanged behavior).
- Also fixed: Shared/Infrastructure right-click menu was never attached (did nothing).
