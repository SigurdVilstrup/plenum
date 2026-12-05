---
name: plenum-release
description: >-
  Ship a Plenum desktop release without breaking OTA self-heal. Preflight
  release-check (tests, pack, asar graph, launch, updater/feed invariants),
  version bump, tag, watch CI, verify https://plenum.sh/updates/. Use when the
  user says "release", "ship", "cut a version", "tag a release", "publish
  update", or after a fix that must reach the fleet via in-app update.
license: MIT
compatibility: Works in any agent that reads agentskills.io SKILL.md. macOS for local pack/launch smoke (public releases are macOS-only). Node 18+. gh + git for publish.
metadata:
  author: plenum
  version: "1.2.0"
  tags: plenum release ota electron-updater packaging smoke
  agentskills_spec: "1.0"
---

# Plenum release

Ship desktop updates that **keep the OTA loop alive**.

**Invariant:** every build we publish must still be able to discover, download, and install a *later* build from https://plenum.sh/updates/. If that loop breaks, we cannot fix users over the air — they reinstall or churn. On a rapid cadence that is unacceptable. **Never bump or tag until the local *and* remote dry runs are green.**

Bad asar / launch crash is one failure mode (0.2.20). Wrong feed URL, missing zip, disabled updater, or a feed that is not newer than live are the same class of disaster: **OTA cannot heal the fleet.**

Details: [references/ota-invariants.md](references/ota-invariants.md). Feed ops: [`docs/updates-feed.md`](../../../docs/updates-feed.md).

## Hard rule

```
Do not run npm version / git tag / git push --tags until BOTH are green:
  1. npm run release:check                      (local dry run)
  2. gh workflow run release.yml --ref main     (remote dry run, never publishes)
```

The remote dry run is the real pipeline minus `publish`: signed + notarized build, packaged launch, OTA health against the live feed. It exists because CI differs from your machine (signing, runner, clean checkout). The tag run re-checks the same gates before GitHub Release + FTP.

## Scripts

Skill dir = `.agents/skills/plenum-release`.

```bash
npm run release:check
# = tests → pack → asar import graph → launch smoke → ota-health-check

node <skill>/scripts/ota-health-check.mjs --app release/mac-arm64/Plenum.app
node <skill>/scripts/ota-health-check.mjs --artifacts release --live-feed   # CI / post-dist
node <skill>/scripts/pack-imports-check.mjs --app release/mac-arm64/Plenum.app
node <skill>/scripts/pack-launch-smoke.mjs --app release/mac-arm64/Plenum.app
```

| Script | OTA role |
| --- | --- |
| `release-check.mjs` | Full pre-tag gate |
| `ota-health-check.mjs` | Source feed/publish/updater wiring; asar has updater; optional `latest-mac.yml` + zip + not-older-than-live |
| `pack-imports-check.mjs` | Packaged main process can load (no missing modules / no `electron`→`app` imports) |
| `pack-launch-smoke.mjs` | Packaged app stays up long enough to run (updater never starts if main dies on open) |

Flags: `--skip-test`, `--skip-pack`, `--skip-launch`, `--json`.

## Release workflow

```
Release progress:
- [ ] 1. Preconditions
- [ ] 2. Local dry run (release:check)
- [ ] 3. Remote dry run (workflow_dispatch; `notarize=true` if signing inputs changed)
- [ ] 4. Fix loop — any failure: small fix commit, restart at 2
- [ ] 5. Confirm bump + notes
- [ ] 6. Bump + tag + push (real release)
- [ ] 7. Watch Release workflow
- [ ] 8. Verify live feed
- [ ] 9. Hand back URLs
```

### 1. Preconditions

- On `main`, synced with `origin`.
- Release commits already landed. Do not mix unfinished work into the release.
- Bump: **patch** / **minor** / **major** — ask once if unclear.
- `git log $(git describe --tags --abbrev=0)..HEAD --oneline` — those subjects become update notes.

### 2. Local dry run (HARD GATE)

```bash
npm run release:check
```

If it fails: go to step 4. Do not “ship and hotfix” — users on a broken build may never receive the hotfix via OTA.

Common failures → [references/ota-invariants.md](references/ota-invariants.md).

### 3. Remote dry run (HARD GATE)

Only after step 2 is green, and only on commits that are pushed to `origin`:

```bash
gh workflow run release.yml --ref main
gh run list --workflow=release.yml --limit 1
gh run watch <id> --exit-status
```

Runs on the Mac runner with real code signing. **Notarization is skipped by default** (slow Apple queue; failures there are rare). Add `-f notarize=true` for the full thing:

```bash
gh workflow run release.yml --ref main -f notarize=true
```

Use `notarize=true` when anything notarization cares about changed since the last release: `build/entitlements.mac.plist`, the `build.mac` config, the Electron version, or native/unsigned binaries. Tag runs always notarize, so skipping it in the dry run leaves that one gap. The `publish` job is skipped unless the ref is a `v*` tag, so nothing reaches GitHub Releases or plenum.sh. Local can pass while remote fails (signing, clean checkout, runner env) — that is the point.

### 4. Fix loop

Any failure, local or remote:

1. Fix with a small `fix:` commit (or `chore:` if it is not user-facing) and push to `main`.
2. **Restart from step 2.** Always run both dry runs again from scratch, even if the failure was only remote.
3. Repeat until local and remote are both green on the same commit.

No version bump has happened yet, so a failed run never leaves a bump commit or tag behind.

### 5. Confirm bump + notes

One sentence: new version + why it matters. Ask before `npm version` unless they already named the bump.

### 6. Bump + tag + push

Only the green commit gets bumped; the bump is the sole difference from what the dry runs built.

```bash
npm version patch -m "%s"   # or minor / major
git push --atomic origin main vX.Y.Z
```

Tag form `v*`. The tag push triggers the real release. No force pushes, no skipped hooks.

### 7. Watch Release workflow

```bash
gh run list --workflow=release.yml --limit 1
gh run watch <id> --exit-status
```

Must succeed before claiming shipped. If it fails despite green dry runs: fix, then cut a **new** patch — do not yank a published feed without an explicit user ask.

Public tags run **macOS only** (`release-mac` → `publish`). There is no `release-win` job; do not restore one by habit. Windows/Linux packs stay local (`npm run dist:win` / `dist:linux`). Keep `build.win` + `nsis` in `package.json` — `release:check` / OTA source gates still expect them.

### 8. Verify live feed (OTA actually reachable)

```bash
curl -sL https://plenum.sh/updates/latest-mac.yml | head -30
# optional full gate:
node .agents/skills/plenum-release/scripts/ota-health-check.mjs \
  --skip-asar --artifacts /tmp/plenum-feed-check --live-feed
```

Confirm `version:` matches the tag, `path:` names a zip, and notes look right. Spot-check that the zip URL under the feed responds.

### 9. Hand back

- GitHub release URL
- https://plenum.sh/updates/
- One line: local + remote dry runs and CI OTA gates green; version live

## Anti-patterns

- Treating release as “tests green + tag” without packaged/OTA gates.
- Bumping or tagging before the remote dry run is green.
- Amending or force-pushing a pushed bump commit instead of fixing forward.
- Shipping after only `npm run dev` (dev loads repo trees; OTA clients run asar).
- Changing the default feed, publish provider, or disabling the updater “temporarily” in a release build.
- Publishing a feed version ≤ what is already live.
- Force-pushing tags or overwriting `latest-mac.yml` with an older build.
- Telling users to reinstall as the primary recovery — that means we broke OTA.

## Related

- Feature/fix workflow: `.agents/skills/plenum-dev/SKILL.md`
- Update feed: `docs/updates-feed.md`
