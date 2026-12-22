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
  version: "1.3.0"
  tags: plenum release ota electron-updater packaging smoke
  agentskills_spec: "1.0"
---

# Plenum release

Ship desktop updates that **keep the OTA loop alive**.

**Invariant:** every build we publish must still be able to discover, download, and install a *later* build from https://plenum.sh/updates/. If that loop breaks, we cannot fix users over the air — they reinstall or churn. On a rapid cadence that is unacceptable. **Never bump or tag until the local *and* remote dry runs are green.**

Bad asar / launch crash is one failure mode (0.2.20). Wrong feed URL, missing zip, disabled updater, or a feed that is not newer than live are the same class of disaster: **OTA cannot heal the fleet.**

Details: [references/ota-invariants.md](references/ota-invariants.md). Feed ops: [`docs/updates-feed.md`](../../../docs/updates-feed.md). Cadence lessons: [references/release-cadence.md](references/release-cadence.md).

## Hard rule

```
Do not run npm version / git tag / git push --tags until BOTH are green:
  1. npm run release:check                      (local dry run)
  2. gh workflow run release.yml --ref main     (remote dry run, never publishes)
```

The remote dry run is the real pipeline minus `publish`: signed build (notarize optional), packaged launch, OTA health against the live feed. It exists because CI differs from your machine (signing, runner, clean checkout). The tag run re-checks the same gates before GitHub Release + FTP.

## Time budget

Happy path on a clean `main` is roughly **20–25 minutes** wall clock (local check ~2m with ~1m `npm test` + remote dry run ~6m without notarize + tag ship ~9m with notarize). If you are past ~40 minutes, you are almost certainly in **waste** (Mac queue starvation, flake fix loops, or re-running full packs after test-only fixes) — fix the waste, do not grind the happy path harder. See [references/release-cadence.md](references/release-cadence.md).

## Scripts

Skill dir = `.agents/skills/plenum-release`.

```bash
# Prefer unsetting GIT_EDITOR: a shell GIT_EDITOR=false breaks git -c core.editor=true in tests.
env -u GIT_EDITOR npm run release:check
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

Flags: `--skip-test`, `--skip-pack`, `--skip-launch`, `--json`. Pass through npm with an extra `--`, e.g. `env -u GIT_EDITOR npm run release:check -- --skip-pack`.

## Release workflow

```
Release progress:
- [ ] 1. Preconditions (incl. Test green on HEAD)
- [ ] 2. Local dry run (release:check)
- [ ] 3. Remote dry run (workflow_dispatch; fail-fast on Mac queue; notarize=true if signing inputs changed)
- [ ] 4. Fix loop — scoped re-check, then both gates green on the same commit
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
- **Test workflow green on this HEAD** before spending Mac minutes:

```bash
gh run list --workflow=test.yml --branch main --limit 3 \
  --json databaseId,headSha,conclusion,url
```

If the latest run for `$(git rev-parse HEAD)` is red or missing, fix or re-run Test first. Do not discover Ubuntu flakes inside the release dry run — that is how releases balloon past 30 minutes.

### 2. Local dry run (HARD GATE)

```bash
env -u GIT_EDITOR npm run release:check
```

If it fails: go to step 4. Do not “ship and hotfix” — users on a broken build may never receive the hotfix via OTA.

Common failures → [references/ota-invariants.md](references/ota-invariants.md).

### 3. Remote dry run (HARD GATE)

Only after step 2 is green, and only on commits that are pushed to `origin`:

```bash
gh workflow run release.yml --ref main
gh run list --workflow=release.yml --limit 1
# note the run id, then watch — but see Mac queue fail-fast below
gh run watch <id> --exit-status
```

Runs on `macos-latest` with real code signing. **Notarization is skipped by default** (slow Apple queue; failures there are rare). Add `-f notarize=true` for the full thing:

```bash
gh workflow run release.yml --ref main -f notarize=true
```

Use `notarize=true` when anything notarization cares about changed since the last release: `build/entitlements.mac.plist`, the `build.mac` config, the Electron version, or native/unsigned binaries. Tag runs always notarize, so skipping it in the dry run leaves that one gap. The `publish` job is skipped unless the ref is a `v*` tag, so nothing reaches GitHub Releases or plenum.sh. Local can pass while remote fails (signing, clean checkout, runner env) — that is the point.

#### Mac queue fail-fast (do not burn 15 minutes)

GitHub-hosted Mac runners sometimes sit `queued` with **zero steps** and then cancel around the 15-minute mark (billable Mac time stays 0). That is pure wall-clock waste.

After dispatch, within ~3 minutes check:

```bash
gh api repos/SigurdVilstrup/plenum/actions/runs/<id>/jobs \
  --jq '.jobs[]|{name,status,conclusion,steps:(.steps|length),runner:.runner_name}'
```

If `release-mac` is still `queued`, `steps` is 0, and no `runner_name` after **~3 minutes**:

1. `gh run cancel <id>`
2. Re-dispatch once (`gh workflow run release.yml --ref main`).
3. If the second attempt also starves past ~3 minutes queued, **stop and tell the user** — do not keep polling for 15 minutes, and do not bump/tag. Options for the user: wait for capacity, retry later, or change the workflow runner label (e.g. pin `macos-14` / `macos-15`) outside this skill.

A job that is `in_progress` with steps is fine — keep `gh run watch`.

### 4. Fix loop

Any failure, local or remote:

1. Fix with a small `fix:` commit (or `chore:` if it is not user-facing) and push to `main`.
2. Re-check with the **smallest gate that still proves the failure class**, then get both hard gates green on the **same** commit (see below).
3. Repeat until local and remote are both green on that commit.

No version bump has happened yet, so a failed run never leaves a bump commit or tag behind.

#### Scoped local re-check (avoid triple full packs)

Always re-run the remote dry run after a push — CI is the point of that gate.

For **local**, do **not** always re-run a full pack (~5+ minutes) after a tiny fix:

| What failed / what you changed | Local re-check |
| --- | --- |
| Test-only flake or assertion (no pack/updater/electron/main/asar change); previous local `release:check` on this machine left `release/mac-arm64/Plenum.app` | `env -u GIT_EDITOR npm test`, then `env -u GIT_EDITOR npm run release:check -- --skip-pack` (reuses the app dir for import + launch + ota source checks) |
| Pack, launch, asar, updater, `electron/`, packaging, or OTA script change | Full `env -u GIT_EDITOR npm run release:check` |
| Unsure | Full local check |

`--skip-pack` is only valid when the packaged app on disk is from the **current tree’s last successful pack** (or you accept that import/launch are smoke on a slightly older asar while tests cover the delta). If `release/mac-arm64/Plenum.app` is missing, pack again.

Never use `--skip-test` or `--skip-pack` to paper over a red gate on the way to a tag.

### 5. Confirm bump + notes

One sentence: new version + why it matters. Ask before `npm version` unless they already named the bump.

### 6. Bump + tag + push

Only the green commit gets bumped; the bump is the sole difference from what the dry runs built.

```bash
npm version patch -m "%s"   # or minor / major
git push --atomic origin main vX.Y.Z
```

Tag form `v*`. The tag push triggers the real release. No force pushes, no skipped hooks.

Expect the tag workflow to spend ~5 minutes on `npm test` again and ~5 minutes on signed+notarized build — that duplication vs the dry run is known; do not skip it in CI without an explicit project change.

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
# optional full gate (download yml into artifacts first if the script expects files on disk):
mkdir -p /tmp/plenum-feed-check
curl -sL -o /tmp/plenum-feed-check/latest-mac.yml https://plenum.sh/updates/latest-mac.yml
# spot-check zip HTTP 200:
# curl -sI "https://plenum.sh/updates/$(rg -n '^path:' /tmp/plenum-feed-check/latest-mac.yml | head -1 | sed 's/.*: //')"
node .agents/skills/plenum-release/scripts/ota-health-check.mjs \
  --skip-asar --artifacts /tmp/plenum-feed-check --live-feed
```

Confirm `version:` matches the tag, `path:` names a zip, and notes look right. Spot-check that the zip URL under the feed responds **200**. The artifacts-only ota check may still want a local zip/blockmap copy; the live `version:` + zip HEAD is enough to claim the feed is reachable after a green tag workflow.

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
- Force-pushing tags or overwriting `latest-mac.yml` with an older version.
- Telling users to reinstall as the primary recovery — that means we broke OTA.
- Waiting out a Mac job that is `queued` with zero steps for ~15 minutes (cancel by ~3 minutes and retry or stop).
- Starting a release while `test.yml` on `main` HEAD is already red.
- Re-running a full local pack three times for test-only flake fixes when `--skip-pack` would have been enough.
- Leaving `GIT_EDITOR=false` (or similar) in the environment for `npm test` / `release:check`.
- Launching a packaged build (`release/…/Plenum.app`, signed or not) by hand with your real `HOME`. On macOS a packaged Plenum migrates `~/.plenum/secrets` to its own signature and removes the old Keychain item, so the installed Plenum and dev builds lose your secrets. The release scripts use a throwaway `HOME`: do the same (`HOME=$(mktemp -d) …/Plenum --plenum-cli …`).

## Related

- Feature/fix workflow: `.agents/skills/plenum-dev/SKILL.md`
- Update feed: `docs/updates-feed.md`
- Cadence / postmortem notes: [references/release-cadence.md](references/release-cadence.md)
