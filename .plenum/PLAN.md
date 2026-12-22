# Feature plan: keep the secrets master key away from agents (macOS)

## Goal

Today the master key that decrypts every stored secret (all repos, plus the Plenum Team session and vault keys) sits in the login Keychain with `/usr/bin/security` as its trusted reader. Any process the user runs, including an agent's shell, can print it with `security find-generic-password -s … -w` and no prompt. After this change only the Plenum app process can unwrap the key. The CLI and the MCP server (which run the Plenum binary as Node) ask the running app for the values they're allowed to inject, and never hold the key. Ships to every macOS user in the next release. Linux and Windows are unchanged.

## Threat and what closes it

| Route an agent could take | Closed by |
| --- | --- |
| `security find-generic-password -w` on the master key item | Key moves to Electron `safeStorage` (Keychain item ACL'd to Plenum's code signature); legacy item deleted after migration (packaged builds) |
| Run Plenum as Node (`ELECTRON_RUN_AS_NODE`) and read the key file / call `safeStorage` | Node mode has no `safeStorage`; the wrapped key file is useless without the Keychain item |
| Run Plenum as Node and load a native addon to call the Keychain under Plenum's signature | Library validation back on (drop `com.apple.security.cs.disable-library-validation`); only Plenum-team-signed code loads |
| Start Plenum's GUI with `NODE_OPTIONS=--require evil.js`, `--inspect`, or `kill -USR1` on the running app | Fuses: `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off |
| Edit `app.asar` / drop an `app/` folder in the bundle | Fuses: `EnableEmbeddedAsarIntegrityValidation` on, `OnlyLoadAppFromAsar` on |
| Connect to the app's secrets socket directly | Socket answers only what the CLI already may inject: `env.from` keys of a real repo's `lane.yaml`, never Plenum's own state folder. Same exposure as `lane.exec` today (documented "code agents write" limit) |

Stays open (documented): an agent can still print declared `env.from` values via `lane.exec`/the socket; dev (unsigned) builds get no signature protection; Linux `secret-tool` and Windows DPAPI keep their current behavior.

## Behavior (revised after review)

Review finding: `ELECTRON_RUN_AS_NODE` processes can reach safeStorage through `process._linkedBinding('electron_browser_safe_storage')`, so Node mode must be switched off (fuse `runAsNode` off) on macOS release builds. No broker.

- **Key (packaged macOS app process):** `safeStorage`-wrapped key at `~/.plenum/secrets/master.key.safe`.
  - Migration with rotation: write new key wrapped to `master.key.safe.pending`, re-seal every store file with it (unseal tries new key, then old), rename pending to final, then delete the legacy Keychain item. Resumable at every step.
  - Never mint a key while sealed store files exist: hard error with recovery text instead.
  - A Keychain deny / safeStorage unavailable never falls through to key creation.
- **Dev builds (unpackaged):** keep the legacy `security` provider and never touch `.safe` files, so dev and release never share a wrapped key.
- **CLI and MCP (packaged macOS):** launcher runs `Plenum --plenum-cli …`. A new entry (`electron/entry.mjs`) runs the CLI inside the Electron main process: dock hidden, no window, no GPU, no single-instance lock, exits with the CLI's code. Measured: ~1 s per command (was ~0.13 s), stdin/stdout/exit code and safeStorage all work, no dock icon. MCP starts once.
- **Lane log tee (macOS):** `/usr/bin/perl` script instead of Node. Plenum computes the redaction pairs with the existing JS (`makeRedactor` variants) and hands them over in an env var the tee removes before running the command. Same timestamps, same `[secret:NAME]` output.
- **GUI hardening (packaged):** single-instance lock; refuse `--remote-debugging-port` / `--remote-debugging-pipe`.
- **Build (macOS only, `afterPack` hook with `@electron/fuses`):** `runAsNode` off, `enableNodeOptionsEnvironmentVariable` off, `enableNodeCliInspectArguments` off, `enableEmbeddedAsarIntegrityValidation` on, `onlyLoadAppFromAsar` on. Entitlements drop `disable-library-validation`. `asarUnpack` narrowed to node-pty's `*.node` and `spawn-helper` if node-pty still loads.
- **release:check:** fuses as above, no `get-task-allow` / `allow-dyld-environment-variables`, CLI `--plenum-cli --version` works, node-pty spawns.

Scope decision (user): protect the master key and Plenum Team keys. Per-repo allow-list sealed in the store (so editing `lane.yaml` can't widen what a repo injects) is a follow-up.

## Scope

| In | Out |
| --- | --- |
| macOS key provider (`safeStorage`), migration + rotation, CLI-in-main entry, perl log tee, fuses, entitlement | Linux / Windows (keep Node mode) |
| Tests: migration/rotation with fakes, perl tee parity with the JS redactor | Sealed per-repo allow-list (follow-up) |
| `release:check` fuse/entitlement assertions | |

## Touch list (as built)

- `electron/lane/secrets.mjs` — `safeStorageKeyProvider` (migrate + rotate, resumable), `useSafeStorage`, lost-key guard
- `electron/entry.mjs` — new `main`: `--plenum-cli` runs the CLI/MCP in-app (+ hidden `self-check`); GUI gets single-instance lock and refuses remote debugging (packaged)
- `bin/plenum.mjs` — `runCli()` (MCP exits when stdin closes; Electron never exits on an empty loop)
- `electron/agents/launcher.mjs` — packaged macOS launcher: `exec Plenum --plenum-cli "$@"`
- `electron/lane/log-tee.pl`, `supervisor.mjs` `teeSpawnArgs`, `redact.mjs` `redactionPairs` — perl tee on macOS
- `scripts/after-pack.cjs`, `build/entitlements.mac.plist`, `package.json` — fuses, no disable-library-validation
- `.agents/skills/plenum-release/scripts/secrets-lockdown-check.mjs` — release gate; launch smoke + gate use a throwaway `HOME`
- tests — `secrets.test.mjs`, `log-tee.test.mjs`, `launcher.test.mjs`

Not done: `asarUnpack` narrowing (unpacked files are covered by the code signature + library validation; no gain).

Lesson from testing: a packaged build launched with the real `HOME` migrated the developer's real store. Legacy deletion now only happens when this home has sealed stores (or the legacy item is a copy of the same key), and release scripts use a temp `HOME`.

## Risks

- **Library validation:** node-pty and any other native module must be signed with the same team; verify in a signed build before merge.
- **Fuses break something that relied on Node options or inspect** (dev tooling uses unpackaged Electron, unaffected).
- **Migration loses the key:** only delete legacy after a verified round-trip; never overwrite an existing wrapped file.
- **CLI while app closed:** auto-start hidden; if that fails, clear error. Agents calling `lane.exec` with secrets need Plenum running.
- **safeStorage item first access prompt** in edge cases (renamed app, dev vs packaged): document.
