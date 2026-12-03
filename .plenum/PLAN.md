# Feature plan: relevant-update-notes

## Goal

Ship “What’s new” lists that only show **user-relevant** conventional commits (`feat`, `fix`, `perf`), with the type/scope prefix stripped so people read the plain message. Agents and humans writing commits for this repo know that only those prefixes reach the update feed.

## User-visible behavior

- Happy path: Settings → About and the “Close & update” sheet list only notes from `feat` / `fix` / `perf` (optional scope, optional `!`). Display is the description only — `fix(ui): quieter remove` → `quieter remove` (leave casing as authored; writers should write a readable description).
- Empty: if a release has no matching subjects, hide the “What’s new” block entirely (same as today when `releaseNotes` is empty).
- Breaking: `!` is stripped with the prefix; if a change is disruptive, say so in the description — don’t rely on `feat!:`.
- Errors / conflicts: none new; updater status machine unchanged.
- Keyboard / shortcuts: none.

## Scope

| In | Out |
| --- | --- |
| Keep types: `feat`, `fix`, `perf` (case-insensitive) | `chore`, `ci`, `build`, `test`, `style`, `docs`, `refactor`, `revert`, other types |
| Drop unprefixed / non-conventional subjects | Heuristic “Add/Fix …” without a type |
| Strip `type(scope)!: ` before display | Sentence-case rewrite |
| Filter at release CI (feed source of truth) | Changing electron-updater / feed URL |
| Filter+strip in `notesText` / main so stored notes are clean | Renderer logic changes; Settings toggle |
| Update `AGENTS.md` + `plenum-dev` skill (+ commit-msg-check warn for **unprefixed** only) | Hard-reject non-prefixed commits; warn on intentional `chore`/`docs` |
| Unit tests; mock notes use prefixes | Redesign of update UI chrome |

## Touch list

- `electron/release-notes.mjs` (new) — pure helpers + CLI (`stdin` → stdout). CI emits prefixed `- feat|fix|perf: …` lines; `filterReleaseNotes(raw)` (default) strips to `- <description>` for the app. Round-trip must not wipe notes.
- `electron/updates.mjs` — `notesText` runs `filterReleaseNotes` so `state.releaseNotes` is display-ready; update mock notes to `feat:` / `fix:` subjects.
- `electron/release-notes.test.mjs` (new) — table: keep/drop/strip/scope/`!`/list markers/version lines/case.
- `.github/workflows/release.yml` — `git log … | node electron/release-notes.mjs > build/release-notes.md` (single pipe; version drop lives in the module).
- `app/main.js` — **no change** (already splits/list-trims cleaned notes).
- `AGENTS.md` — require `feat` / `fix` / `perf` for What’s new; description after colon is what users read; `!` does not show.
- `.agents/skills/plenum-dev/SKILL.md` — same; squash for user-facing work = `feat: …`.
- `.agents/skills/plenum-dev/scripts/commit-msg-check.mjs` — **warn** only when subject is **unprefixed** (won’t appear in What’s new). Do not warn on `chore:` / `docs:` etc.
- `docs/updates-feed.md` — short note: in-app notes come from `latest-mac.yml` via this filter, not GitHub’s `generate_release_notes`.

## Risks

- Regressions: next releases may show **empty** What’s new until commit culture uses prefixes — intentional; empty UI already handled. Agent docs must steer writers.
- Dual logic drift — one module only (`electron/release-notes.mjs`), CI + `updates.mjs` both call it.
- Lane / protected: feature lane only.
- MCP / CLI surface: none.

## Verify

- [x] Manual UI walk: mock update with mixed notes → only stripped feat/fix/perf in Settings + Close & update; chore-only → no What’s new block.
- [x] `npm test` / `feature-check` on lane `relevant-update-notes`
- [x] Dry-run: sample `git log` through `node electron/release-notes.mjs`
- [x] Unit table covers drop `chore:`, unprefixed, keep `fix(ui)!: …`

## Open questions

- None blocking — allowlist **`feat` | `fix` | `perf`**.
