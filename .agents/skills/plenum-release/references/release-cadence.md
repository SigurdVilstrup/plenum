# Release cadence (v0.5.1 lessons + faster tests)

Wall-clock budget for a clean ship is about **20–25 minutes** once tests are ~1 minute. Longer almost always means waste, not “more thorough”.

## Happy-path slices (approx.)

| Gate | Typical | Notes |
| --- | --- | --- |
| Local `release:check` | ~1.5–2 min | `npm test` ~1 min (parallel unit + integration); pack + launch + ota smaller locally |
| Remote dry run (no notarize) | ~5–7 min | Tests ~1–2 min + signed pack ~3–4 min + OTA smoke |
| Tag ship (notarize + publish) | ~8–10 min | Tests again + signed+notarized ~5 min + FTP |
| **Total** | **~20–25 min** | Assumes Mac runner picks up immediately and Test on `main` is already green |

## Waste that doubled v0.5.1 (~78 min continuation)

| Waste | What it looked like | Rule now |
| --- | --- | --- |
| Mac queue cancels | Two dry runs `queued` 15 min, 0 steps, then cancelled | Fail-fast at ~3 min; cancel + one retry; then stop |
| Flakes found in release | Race tests red on Ubuntu Test / Mac release `npm test` | Preconditions: Test green on HEAD |
| Full local pack after test-only fix | Re-ran full `release:check` after assertion-only commits | `--skip-pack` when app dir still valid |
| Env-induced test fail | `GIT_EDITOR=false` broke rebase editor tests locally | `env -u GIT_EDITOR` for test / release:check |
| Serial `--test-concurrency=1` | ~5 min unit suite | `scripts/run-tests.mjs`: parallel unit + integration |

## What the skill does *not* change (yet)

- Tag workflow still re-runs `npm test` and a full notarized build after a green dry run on the same tree — intentional CI safety; shrinking that needs a workflow change, not an agent shortcut.
- Runner label stays whatever is in `.github/workflows/release.yml`; pinning `macos-14` / `macos-15` is a product/CI decision if `macos-latest` keeps starving.
