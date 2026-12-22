# Feature plan: Plenum Team sign-in + signed module loader

Two repos, two lanes:
- public `plenum` → lane `feat/team-account` (this file): sign-in, account state, loader, hooks.
- private `plenum-team` → lane `feat/client-module`: the downloaded module, release/sign script, migration.

Design background: `plenum-team/SECURITY-DESIGN.md`.

## Goal

The shipped app contains only a Team sign-in and a loader. After sign-in with an active account, Plenum downloads the Team module, verifies its signature against a public key baked into the app, and loads it. The module brings the private vault (secrets + personal skills), recovery kit and the Team settings UI. Without an account, no Team code exists on the machine.

## User-visible behavior

Settings → new **Team** tab (after Accounts).
1. Signed out: email field → "Send code" → 6-digit code field → "Sign in". Supabase email OTP; no deep link.
2. Signed in, account not active: "Signed in as x@y. No active Team seat." + Sign out.
3. Signed in, active: module downloads, verifies, mounts its panel inside the tab. Footer: "Team module v3 · verified" + Sign out.
4. Errors stay in the tab, in plain words: wrong code, offline (uses cached verified module if present), signature failed ("Team module failed verification and was not loaded"), older version refused.

Module panel (v1, from plenum-team):
- First run on a Mac with no vault: "Set up vault" → creates device + user key → shows recovery key once (copy / save as file), must tick "I saved it".
- Second Mac: "This account already has a vault" → paste recovery key → device enrolled.
- Vault: lists repos (by origin URL) with secret names, last synced. "Sync now". Sync on launch and on local secret change.
- Skills: list personal skills, add from folder, conditions (repo glob, agent, lanes only/also protected). Matching skills are copied into a lane on create/repair and on Start.

## Public side (plenum) — files

- `electron/team/config.mjs` — constants: Supabase URL, publishable key, module Ed25519 public key (PEM). All public by nature.
- `electron/team/account.mjs` — Supabase Auth over `fetch` (GoTrue `/auth/v1/otp`, `/verify`, `/token?grant_type=refresh_token`, `/logout`). Session (refresh token) stored encrypted with the existing secrets master key under `~/.plenum/team/session.json`. `status()` → { signedIn, email, active }. `active` = REST select on `accounts` (own row via RLS).
- `electron/team/loader.mjs` —
  - `fetchLatest()`: REST select `module_releases` (latest version), download bundle from Storage with the user's JWT.
  - `verify(bundleBytes, sigB64, version)`: `crypto.verify(null, sha256(bundle)…)` Ed25519 against pinned key; reject version < `~/.plenum/team/state.json.lastVersion`.
  - Cache verified bundle at `~/.plenum/team/module/<version>/bundle.json` + `.sig`; re-verify on every load before use.
  - `load()`: writes `main.mjs` from the verified bundle and `import()`s it, calls `activate(api)`. Renderer part served via `plenum-mod:` protocol (bypassCSP, same pattern as `plenum-img:`), only from the verified in-memory bundle.
  - Not active / signed out → unload: `deactivate()`, unregister handlers, keep nothing running.
- `electron/team/api.mjs` — the fixed host API handed to `activate(api)`:
  - `api.secrets`: `listRepos()` (known repo roots + origin URL), `listKeys(root)`, `getMap(root)`, `set(root,k,v)`, `remove(root,k)`, `onChange(fn)`. Thin wrappers over `lane/secrets.mjs`. Synced values land in the existing local store, so Start/Test/exec/CLI/MCP all see them unchanged.
  - `api.lanes.onPrepare(fn({ root, laneRoot, branch, isProtected }))`: called from `prepareWorktreeEnvAndSetup` (create + repair) and `prepareUp` (Start). Module writes skill files; host adds written paths to `.git/info/exclude`.
  - `api.supabase`: `{ url, key, getAccessToken() }` for module REST calls.
  - `api.keychain`: `get(name)`, `set(name, value)` under service `sh.plenum.team` (device private keys).
  - `api.handle(method, fn)`: module RPC for its renderer, reached through one IPC channel `team.call`.
  - `api.dataDir`: `~/.plenum/team/data`.
- `electron/main.mjs` — IPC `team.status`, `team.sendCode`, `team.verifyCode`, `team.signOut`, `team.call`; register `plenum-mod:`; load module after `whenReady` if session exists. Preload: add those to `ALLOWED`.
- `app/main.js` — `SETTINGS_NAV` + `SETTINGS_PAGES.team` + load/bind; module mounts via `import('plenum-mod://module/renderer.js')` → `mount(el, { call })`.
- `electron/lane/ops.mjs`, `electron/lane/supervisor.mjs` — call `team.runPrepareHooks(ctx)` (no-op when no module). Hook errors are logged, never block Start.
- Tests: `electron/team/loader.test.mjs` (good sig loads; tampered byte, wrong key, older version, missing sig all refuse), `electron/team/account.test.mjs` (status mapping with stubbed fetch). Add to `scripts/run-tests.mjs`.

## Private side (plenum-team) — files

- `supabase/migrations/…_module_access.sql`: `accounts(user_id pk, active bool default false)` RLS own-row select only; `module_releases(version int pk, path, sha256, sig)` select only for active accounts; private Storage bucket `modules`, read policy for active accounts. Activation is manual SQL for now.
- Auth: email OTP template with `{{ .Token }}` (set via Management API).
- `module/main.mjs` — `activate(api)`: vault (device keys, user key, wrap/unwrap, item encrypt/decrypt, sync), recovery kit, skills store + condition matcher, `api.handle(...)` methods for the panel.
- `module/renderer.js` + `module/panel.css` — the Team panel. Plain DOM, uses Plenum's CSS variables (docs/design.md).
- `module/crypto.mjs` — node:crypto only: X25519 + HKDF-SHA256 + ChaCha20-Poly1305 for sealing to a device; ChaCha20-Poly1305 with random 96-bit nonce for items (AD = item id ‖ version); Ed25519 for item and device signatures. Deviation from SECURITY-DESIGN (libsodium) recorded there: no native dependency in a downloaded module.
- `scripts/release-module.mjs` — bundle `{ version, files: { 'main.mjs', 'renderer.js', 'panel.css', 'crypto.mjs' } }` as canonical JSON, sign sha256 with the Ed25519 private key read from macOS Keychain (`sh.plenum.team-signing`, never on disk/in Supabase/CI), upload to Storage, insert `module_releases` row.
- Tests: `module/*.test.mjs` (`node --test`): crypto round trip, tamper/AD swap fails, recovery key unwrap, condition matcher. Plus existing `supabase test db` extended for the new tables.

## Risks

- Downloaded code = full main-process power. Mitigated only by signature + pinned key + version floor; signing key lives on one Mac.
- Module and host API drift: module declares `apiVersion`; loader refuses unknown major.
- Skills written into worktrees must never be committed: always `.git/info/exclude` (shared across worktrees) and never overwrite tracked files.
- CLI-created lanes don't run module hooks (module only lives in the app). Skills arrive on next Start from the app. Accepted for the prototype.
- A revoked device keeps API access until its Supabase session ends (see migration note).

## Verify

- `npm test` green incl. loader tamper tests; `supabase test db` green.
- Fresh profile: sign in with OTP → inactive → activate via SQL → module loads, verifies, panel mounts.
- Flip one byte in cached bundle → refuses, error shown.
- Set up vault, add secret in Settings → Secrets, sync; second profile (other `PLENUM_HOME`) enrolls with recovery key and gets the secret; `lane.exec` sees it.
- Skill with condition repo=`plenum` appears in a new lane, ignored by git.

## Plan review outcomes (applied)

Tech:
- Signature is over the exact uploaded bytes, prefixed `plenum-team-module\n`. `version` and `apiMajor` are read from the signed bundle, never from the `module_releases` row. `config.MIN_MODULE_VERSION` + `state.json` floor.
- Bundle = one JSON `{ version, apiMajor, main, renderer, css }`; `main` is a single esbuild'ed ESM file imported from a `data:` URL built from the verified bytes in memory. Nothing executable written to disk. New version → load on next launch.
- `MODULE_KEYS` is a list (current + offline backup).
- Hooks are not called from ops/supervisor (CLI/MCP run those in other processes). The app runs `onPrepare` when it sees a lane's `.git/plenum-lane-prepared` marker change, and on app-initiated Start.
- `api.secrets.onChange` fires from the main.mjs secrets IPC handlers; module writes are tagged so they don't loop. Sync keeps last-synced state + tombstones (module side). Origin URL stays inside ciphertext.
- `plenum-mod:` added to the existing `registerSchemesAsPrivileged` call (standard, secure, corsEnabled), `script-src`/`style-src` widened in index.html instead of bypassCSP; serves only verified in-memory renderer/css with CORS header.
- Item signatures dropped (AEAD under the user key is the integrity check); AD = JSON.stringify([id, version]); ephemeral X25519 per seal, HKDF over both pubkeys; chacha20-poly1305 authTagLength 16.
- Two-Mac verify needs a second macOS user (Keychain is per user).

UI/UX:
- Nav label and title **Plenum Team** (Team already means the team branch), placed after Secrets, icon `users-three`.
- Copy per review: "This account doesn't have Plenum Team yet.", "Couldn't verify the Plenum Team download. Nothing was loaded.", offline states, footer "Version N · signature checked".
- OTP form: Enter submits, one numeric field, auto-submit at 6 digits, Resend after 30s, Use another email.
- Recovery key inline with Copy / Save as file…; "I saved it" enabled after either; unconfirmed warning row with Show key. Second Mac: enter key or "Start a new vault" (danger).
- Secrets page: synced keys show "Encrypted · synced to your vault"; remove asks about all Macs; lede adjusts when sync is on. Host gets `api.secrets.markSynced(root, keys)`.
- Module panel gets `{ call, iconHTML }` and uses existing Settings classes; panel.css near empty.
- Sign out: "Secrets already on this Mac stay. Sync and skills stop."
