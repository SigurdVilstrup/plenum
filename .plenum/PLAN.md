# Feature plan: Sunset Windows distribution

## Goal

Stop shipping Plenum as a supported Windows download. Releases and the public update feed become **macOS-only**. The landing page and docs say so clearly. Windows remains buildable from source for contributors; runtime `win32` code paths stay so that keeps working. No half-supported unsigned installer.

## User-visible behavior

### Happy path (new visitors)

- **macOS visitor:** Same as today — primary Download → `Plenum.dmg`, version from `latest-mac.yml`. Split caret / “Other platforms” menu **removed** (Mac-only product; no second platform to pick).
- **Windows visitor (`is-win`):** Non-download composition only:
  - **Header:** No `Download` control (hide `nav-dl-*`). Docs + GitHub remain.
  - **Hero `#download`:** No installer CTA. Note (reuse `.osnote` / tertiary ink): **“Ships for macOS.”** + text link **“Build from source”** → GitHub README `#windows-from-source` (`https://github.com/SigurdVilstrup/plenum#windows-from-source`). Optional quiet “macOS .dmg” text link — not a second CTA button.
  - **Version foot:** Hide `ver` on `is-win`.
  - **⏎:** No-op.
- **Linux visitor (`is-linux`):** Same non-download pattern as Windows → `#linux-from-source`. Detect **desktop Linux only** — Android UAs contain `Linux`; order: mac → win → desktop linux (exclude Android/iPhone/iPad) → `not-desktop`.
- **Phone / tablet (`not-desktop`):** Mac-only send-link / open on a Mac. Share copy Mac-only.
- **Win/Linux note hierarchy:** Line 1 “Ships for macOS.” Line 2 clear **Build from source** link (ink-muted, readable — not buried 12px-only). Optional ` · ` + quiet macOS .dmg. No filled second CTA.
- **README / badges:** macOS download only. Drop Windows download badge and “unsigned” platform badge. Copy: macOS ships; Windows/Linux = from source.
- **README from-source sections (clone-and-build home):**
  - **Windows from source** (`#windows-from-source`) — Node 18+, Git for Windows, `npm install`, `npm run pack:win` / `dist:win`; last public Windows build no longer updates.
  - **Linux from source** (`#linux-from-source`) — Node 18+, Git, `npm install`, pack/dist for Linux (add minimal `pack:linux` / `dist:linux` + electron-builder `linux` target so the section is real; not a marketed download).
  - Site links must hit these anchors on the repo README (Docs), not CONTRIBUTING.
- **GitHub Release on next `v*` tag:** Mac artifacts only (dmg, zip, blockmap, `latest-mac.yml`). No `.exe`, no `latest.yml`.

### Existing Windows installers

- In-app updater may still poll `https://plenum.sh/updates/latest.yml`. We **do not delete** existing feed files on FTP (`dangerous-clean-slate` stays false). Last published Windows build remains at its URL; it stops advancing.
- Landing + README stop linking to `Plenum-Setup.exe`.
- One-line note in CONTRIBUTING / README Develop: the last public Windows build will not receive further updates.
- No in-app toast in this lane.

### Empty / first-run / errors

- Site Windows note must not read as a broken Download button (no greyed CTA).
- Release CI: removing `release-win` must leave `publish.needs: [release-mac]` only.

### Keyboard / shortcuts

- Landing ⏎ + version fetch/show only when `is-mac`. Win/Linux: ⏎ no-op; no `#dl-win` / Setup.exe left in DOM.

## Scope

| In | Out |
| --- | --- |
| Remove `release-win`; `publish` needs `[release-mac]` only; strip win from download-artifact / gh-release files / FTP stage | Deleting historical Windows artifacts from FTP/GitHub |
| Landing Mac-only + locked `is-win` / `is-linux` non-download layouts linking to README anchors | Code-signing Windows / shipping Linux binaries / bringing Win download back |
| README Quick start (Mac) + `#windows-from-source` + `#linux-from-source` with real commands; AGENTS.md, `docs/updates-feed.md`, package description | Removing `win32` runtime branches in `app/` / `electron/` |
| Keep `pack:win` / `dist:win` + `build.win`/`nsis`; add thin `pack:linux` / `dist:linux` + `build.linux` so Linux docs match scripts | Guaranteeing Windows/Linux CI on every PR; Linux OTA feed |
| Update release skill narrative to Mac-only shipping; **keep** OTA source gates that require `build.win` + nsis (still needed for local packs / current `checkSource`) | Soft-failing or removing `ota-win-nsis-target` / `--platform win` helpers |
| Soften “Mac and Windows” product one-liners; grep stale “ships unsigned Windows” comments (e..g. `electron/updates.mjs`) | Full landing redesign; new motion |

## Touch list

- [`.github/workflows/release.yml`](.github/workflows/release.yml) — **atomic:** delete `release-win`; `publish.needs: [release-mac]`; remove win artifact download, gh-release win globs, FTP win copies. `fail_on_unmatched_files` only for Mac files.
- [`site/index.html`](site/index.html) — meta; OS detect adds `is-linux` (don’t lump Linux into phone); drop win download UI / Mac split; `is-win` / `is-linux` notes link to README anchors on GitHub; hide ver + ⏎ no-op on both; phone stays Mac send-link; share copy; CSS.
- [`README.md`](README.md) — badges; Quick start = macOS from plenum.sh; **Windows from source** + **Linux from source** sections with real commands; Develop table cross-links.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — product = macOS; pointers to README `#windows-from-source` / `#linux-from-source` (recipes live in README).
- [`AGENTS.md`](AGENTS.md) — Mac-only one-liner.
- [`docs/updates-feed.md`](docs/updates-feed.md) — Mac-only automation; Windows rows marked **frozen leftovers** (not published); landing no longer links Setup.exe; call out `dangerous-clean-slate: false`.
- [`package.json`](package.json) — description; leave win scripts + `build.win`/`nsis`; add minimal linux pack/dist + `build.linux` for from-source docs.
- [`.agents/skills/plenum-release/`](.agents/skills/plenum-release/) — shipped gate = Mac; note tag CI no longer runs Windows pack smoke (full `npm test` still on `release-mac`). Do **not** weaken NSIS source check.
- Stale comments (e.g. updates.mjs) mentioning dual-platform shipping.
- tests — only if something asserts dual-platform release layout; no app UI change expected.

## Decisions (locked)

1. **Distribution sunset, not codebase fork.** Keep `win32` prefs, launcher `.cmd`, Explorer labels, etc.
2. **Do not scrub the live feed.** Old `latest.yml` / `Plenum-Setup.exe` may remain; product surfaces stop advertising them.
3. **Contributor packs stay.** `pack:win` / `dist:win` + electron-builder `win`/`nsis` config remain; documented, not marketed. **Do not** remove or soft-fail `ota-win-nsis-target` in `checkSource()` — Mac `release:check` still expects that config for local-pack integrity.
4. **Win/Linux landing = non-download only.** Each OS note + **Build from source** → that OS’s README section on GitHub Docs (`#windows-from-source` / `#linux-from-source`). No Download in nav. No second CTA button. No ⏎ download.
4b. **Clone-and-build lives in README.** Full Windows and Linux recipes in README, not only CONTRIBUTING.
5. **Mac landing = single Download.** No platform split menu.
6. **Copy tone:** “Ships for macOS.” + platform-specific build-from-source link — direct, no apology essay.
7. **Squash direction (when merging):** “Stop shipping Windows downloads; releases and the site are macOS-only, with Windows and Linux build-from-source docs kept.”
8. **Linux is docs + local pack only** — no Linux release job, feed, or landing installer.

## Risks

- **Regressions:** Partial `release.yml` edit leaves publish needing win artifacts → next `v*` fails. Mitigate with atomic checklist above.
- **OTA:** Must not weaken Mac `release:check` or remove NSIS from `package.json` “because we don’t ship Win.” Keep config; stop publishing.
- **Stale marketing:** README, site, share text, package description, AGENTS, updates-feed must move together.
- **Win/Linux visitors / cloners:** README platform sections are the escape hatch; site links must use the correct GitHub README anchors. Without those sections (and working pack scripts), “build from source” is a dead end.
- **Lost Windows tag smoke:** Accept; document in release skill so nobody restores `release-win` by habit.
- **Lane / protected:** Feature lane only.
- **MCP / CLI:** Unchanged.

## Verify

- [ ] `release.yml`: no `release-win`; `needs: [release-mac]`; FTP/gh-release Mac-only.
- [ ] Site Mac: one Download → DMG; no Windows menu; ⏎ works.
- [ ] Site Win: no nav Download; note + link to `#windows-from-source`; no Setup.exe; ⏎ no-op; no macOS ver.
- [ ] Site Linux: same pattern → `#linux-from-source` (not phone send-link).
- [ ] Site phone: Mac-only osnote + share copy.
- [ ] README `#windows-from-source` and `#linux-from-source` have real commands; site + CONTRIBUTING point there; updates-feed / AGENTS agree.
- [ ] Grep user-facing: `Plenum-Setup.exe`, `Download for Windows`, `Mac and Windows` gone (except intentional historical “frozen leftovers” in updates-feed).
- [ ] `npm test` on the lane; `ota-health-check` source still expects win nsis target.
- [ ] Mac OTA story unchanged.

## Open questions

None blocking. Deleting FTP Windows files later is a manual ops step outside this lane.

## Pattern scan

- Mature Mac-first Electron sites: one Download for the shipped OS; unsupported OS gets honest “available for X” + source/docs link (not a greyed fake installer).
- README holds platform build recipes (`build:win` / `build:linux` style) — clone users look there, not CONTRIBUTING.
- Gotcha: Linux must not fall into phone “Send download link”; detect `is-linux` separately.
- Gotcha: don’t scrub live Windows feed files; stop advertising them.
- Gotcha: keep electron-builder win/nsis config even when CI stops shipping Win (OTA source gates).

## Mock

- [`.scratch/smart-implement/sunset-windows/mock.html`](.scratch/smart-implement/sunset-windows/mock.html) — Mac / Win / Linux hero compositions side by side.

## Plan review notes (landed)

- UI/UX: locked `is-win` non-download hero/nav; Mac drops split; note uses existing `.osnote` chrome.
- Tech: keep NSIS/`build.win` source gates; atomic release.yml edit; frozen feed leftovers documented.
- Smart-implement: also `is-linux` → `#linux-from-source`; README hosts both recipes.
- Pre-impl fold: Android must not get `is-linux`; ⏎/ver Mac-only; stronger Build-from-source link hierarchy; middot before quiet dmg; phone send-link unchanged.
