# Feature plan: Lane secrets (`env.from` → process inject)

## Goal

Keep per-repository test/dev credentials encrypted on the user's machine, let `.plenum/lane.yaml` declare which environment variable names a repo needs (`env.from`), and inject those values into every lane, test, resource, and shared process at spawn time — so humans and agents can Start and Test features in worktrees without copying `.env` files by hand or exposing secret values through MCP, logs, or git.

## User-visible behavior

- **Happy path:**
  1. User (or recipe) adds key names under `env.from` in `.plenum/lane.yaml` (via editor or **Settings → Lane → Environment**).
  2. In **Settings → Secrets** (in Settings nav right after **Accounts**, icon `lock-key`), scoped to the active tab's repository (`board.root`, shown in a repo `.group-head` with tab title + display root), the user sees every key from `env.from` (with status `Set` or `Missing`) plus any extra stored keys for that repo.
  3. If missing keys exist, the user can fill them inline via **Set…** (or the **Add secret** form at the bottom) using password inputs and click **Save**. Values are never echoed back after save. When all `env.from` keys have values, a quiet summary confirms `All env.from secrets set`.
  4. Clicking **Start**, **Test**, or starting **Infrastructure (`shared`)** / **Resources** (from UI, CLI, or MCP) resolves `env.from` from the encrypted store and injects them into the spawned process environment.
- **Empty / loading / first-run:**
  - Loading: when `secrets.list` is in flight on initial open or tab switch, show a `Loading…` row (mirroring Settings → Lane) so the empty state doesn't flash.
  - No repo open: Secrets shows the same empty card pattern as Repository (`No repository open` / `Open one from the empty screen or ⌘P.`).
  - Repo open with no `env.from` keys and no stored secrets: shows an intentional empty state ("No secrets declared for this repo. Add keys under `env.from` in Lane settings to inject them on Start and Test.") with an **Open Lane** button, plus the **Add secret** form below (noting only `env.from` keys are injected).
  - Repo open with `env.from` keys declared but unset: lists them with amber `Missing` (`status warn`) (`Start / Test will refuse until set`) and an inline **Set…** button (expanding an inline password input + **Save** + **Cancel** in `<span class="row-actions">`). When arriving with missing keys (e.g. from the error sheet's **Open Secrets…**), auto-expand and focus the first missing row.
  - Stored keys **not** listed in `env.from`: shown with a neutral `Unused` status (never green `Set`) and detail `"Not in env.from — won’t be injected on Start or Test"`, with `Update…` and `Remove` actions.
- **Errors / conflicts:**
  - Starting/testing a lane, starting/restarting `shared`, or reconciling non-stop resource steps when any `env.from` key is unset refuses cleanly before killing or spawning anything, with an error naming the missing keys (e.g. `Missing secrets for env.from: DEMO_PASSWORD. Set them in Settings → Secrets.`).
  - In the desktop UI, `lane.up`, `lane.test`, `shared.up`, and `shared.restart` return `{ missingSecrets, message }` on `SECRETS_MISSING`; `app/main.js` checks `res?.missingSecrets` (before `openRunLog('shared')`, guarded by `state.store.activeId === tabId`) and opens `openTextErrorSheet('Missing secrets', res.message, 'Secrets', { actionLabel: 'Open Secrets…', onAction: () => openSettings('secrets') })` — never sending missing secrets into the `Report` bug-report toast.
  - If `~/.plenum/secrets/<hash>.json` is corrupt/unreadable, Secrets displays a `warning-circle` error row instead of pretending the repo has no secrets.
  - If the OS keychain/secret store is unavailable or locked during `secrets.set`, `set` refuses with an actionable error (no plaintext fallback) and the UI preserves the typed input in the row instead of collapsing/clearing it.
  - Secret values never appear in `lane.yaml`, `prefs.json`, `repo.doctor` output, `agentPrompt`, MCP responses, or run logs.
- **Keyboard / shortcuts:**
  - Command palette (`⌘K`/`⌘P`) includes `Secrets: manage env secrets…` (when a repo is open).
  - Standard form keyboard flow: Tab through inputs, Enter submits inline `Save` or `Add secret` form.
  - `Escape` when an inline secret editor is open cancels the inline edit (without closing Settings); pressing `Escape` again closes Settings.
  - In **Settings → Lane → Environment**, `+ Add key` appends a blank `env.from` row, keeps it in the DOM/draft until removed or saved, and focuses the new input; clicking **Open Secrets** (or **Save & Open Secrets** when `laneDraftDirty()`) saves dirty Lane changes before navigating to Secrets so newly added `env.from` keys appear immediately.

## Scope

| In | Out |
| --- | --- |
| Encrypted per-repo secrets store in `electron/lane/secrets.mjs` | Writing `.env` / `.env.plenum.local` files to disk |
| `env.from` parsing, normalization, YAML patch/dump, and `manifest.reference` | Per-lane secret overrides |
| Process env injection in `laneEnv`, `buildLaneEnv`, `buildInstanceEnv`, `buildCleanSharedEnv`, `waitUntilLaneReady`, and `ops.mjs` setup/prereq | Team sync, cloud vault, or secret rotation |
| Missing-key refusal before spawn/kill in `up`, `test`, `sharedUp`, `sharedRestart`, and `reconcileOnce` | CLI `plenum secrets` subcommands |
| Settings → Secrets page + Settings → Lane `env.from` editor + Setup/shared copy updates + palette entry | MCP get/set secret tools or Agents permission knobs |
| `doctor` + `agentPrompt` missing-secret findings (names only) | Auto-importing or reading `.env` files |
| Unit + integration tests (mocked OS key backend, no real keychain in CI) | |

## Architecture & Key Decisions

1. **Cross-process OS Keychain encryption (GUI + CLI + MCP):**
   - `bin/plenum.mjs` and `electron/mcp/server.mjs` run with `ELECTRON_RUN_AS_NODE=1` (pure Node, where Electron's `safeStorage` is unavailable).
   - Therefore `electron/lane/secrets.mjs` must **not** import `electron`. Instead, it stores a single 32-byte AES-256-GCM master key in the OS secret store:
     - **macOS (`darwin`):** `/usr/bin/security` via `security -i` stdin (`add-generic-password` **without `-U`** on initial creation, `find-generic-password -w` for read) under service `sh.plenum.secrets`, account `master-key`. Initial creation serializes under a lockfile in `runHome()` and handles duplicate-item error `-25299` by re-reading the existing key so concurrent GUI/CLI/MCP first-time `set` calls can never overwrite each other's master key. Key material is never passed on process `argv`.
     - **Linux:** `secret-tool` (`lookup` / `store` via stdin).
     - **Windows:** PowerShell DPAPI (`ProtectedData.Protect`/`Unprotect` via stdin/stdout).
   - `runHome()` (`electron/paths.mjs`) is resolved dynamically on each call (never cached at import time) so tests overriding `HOME` stay isolated.
   - `root` is normalized with `canonicalPath` inside `secrets.mjs` so GUI, CLI, and MCP always hash the same primary root across symlinks (`/var` vs `/private/var`).
   - Per-repo payloads live at `~/.plenum/secrets/<sha256(canonicalRoot)>.json` (`0700` dir, `0600` file, atomic temp-file + rename write):
     ```json
     { "version": 1, "keys": ["DATABASE_URL"], "iv": "...", "tag": "...", "ciphertext": "..." }
     ```
     Encrypted with AES-256-GCM using the master key and AAD = repo hash.
   - `listKeys(root)` reads only the metadata `keys` array without touching Keychain; `getMap(root, requiredKeys)` verifies all `requiredKeys` exist first and only calls Keychain to decrypt when `requiredKeys.length > 0`.
   - `validateSecretKey(key)` enforces `^[A-Za-z_][A-Za-z0-9_]*$` (no `=`, whitespace, or control chars). `set` rejects empty values or `\0`.
   - If the OS secret store is unavailable or locked, `set` / `getMap` fail with an explicit error — no plaintext fallback.
   - Unit tests inject an in-memory `keyProvider` so CI never touches the real macOS Keychain.

2. **Env injection precedence (locked):**
   In [`electron/lane/manifest.mjs`](electron/lane/manifest.mjs) `laneEnv`:
   1. `baseEnv` (strip stale `PLENUM_*` lane keys)
   2. Stored secret values for keys listed in `safeManifest.env?.from ?? []` (iterate `env.from` and overwrite `env[k]` if present in `secrets`; undeclared stored keys are never injected)
   3. `PLENUM_LANE` / `PLENUM_OFFSET` / `PLENUM_SLOTS` / `PLENUM_PORT_*` / `PLENUM_URL_*`
   4. `env.set` (recipe wins on collision; UI documents not to put secrets in `env.set`)
   In [`electron/lane/supervisor.mjs`](electron/lane/supervisor.mjs) `buildCleanSharedEnv(cfg, manifest, secrets)`:
   - Strip `PLENUM_*` lane keys and `manifest.env.set` keys from `process.env`, then apply stored `env.from` values (`secrets`), then apply `cfg.env` (`shared.env`). `manifest.env.set` still does not leak into `shared`.

3. **Validation & Failure timing (no kill before check):**
   - `prepareLane` (used by `up` → `prepareUp`, and `test`) calls `resolveSecretsForManifest(top, manifest)` (throws `SECRETS_MISSING` with `missingKeys` if any `env.from` key is unset) and passes `secrets` to `buildLaneEnv`.
   - `sharedUp` calls `resolveSecretsForManifest(top, manifest)` before starting anything.
   - `sharedRestart` calls `resolveSecretsForManifest(top, manifest)` **before** calling `sharedDown` so a missing secret never tears down running infrastructure.
   - `reconcileOnce`: after computing `steps` and **before** `claimReconcile` / `applyStep`, calls `resolveSecretsForManifest(top, manifest)` **only if `steps.some((s) => s.op !== 'stop')`**, passing `secrets` down into `applyStep` → `instanceSpec` → `startInstanceOnce`. In `startInstanceOnce`, for `shared: true` resources, pass `secrets` to both `buildCleanSharedEnv({}, manifest, secrets)` and `buildInstanceEnv(manifest, { ownerSlot: 0 }, cleanEnv, secrets)`. If `spec.secrets === undefined` (direct caller), resolve/read as needed.
   - `down`, `sharedDown`, `killInstance` (`stop` command), `waitUntilLaneReady`, and `ops.mjs` (`createLane` / `repairLane` → `prepareWorktreeEnvAndSetup` for `prereq`/`setup`) use `readAvailableSecrets(top, manifest)` (best-effort, swallowing Keychain lock/read errors to `{}`) so stopping or creating/repairing a lane never fails on a locked Keychain.

4. **YAML round-trip & Doctor:**
   - `buildManifestFromRaw`, `normalizeManifestInput`, `dumpManifest`, `manifest-patch.mjs` (`buildTargetObject`), and `doctor.mjs` all emit `env` keys in canonical order (`from`, `copy`, `set`) with `from` normalized via `normalizeSecretKeyList` (`[]` when empty).
   - `manifest-patch.mjs`: add `'env.from'` to `isListField` and `new Set(['from', 'copy'])` to `listKeys` when `fullPath === 'env'`.
   - `manifestReference().keys`: document `'env.from'`.
   - `doctor.mjs` & `agent-prompt.mjs`: when `existing?.env?.from?.length`, check `listKeys(primaryRoot)` (never `getMap`, never read `.env` contents), report missing keys by name in `findings`, and include a one-line `agentPrompt` note telling agents to ask the user to set missing `env.from` keys in Settings → Secrets and never invent a credentials MCP tool.

## Plan review decisions

- **UI:** Drop `→` arrows on links/buttons; show active repo `.group-head` + `Loading…` + corrupt-store error row; guard `.list-row.secrets` column widths for long uppercase keys; wrap multi-button actions in `<span class="row-actions">`; separate `Add secret` `.list` block; flex-align `Open Secrets` in Lane `Environment` `.group-head`.
- **UX:** Return structured `{ missingSecrets }` from `lane.test` too (no `Report` dead-end); save dirty Lane draft before `Open Secrets` (`Save & Open Secrets`); show `Unused` (never green `Set`) on keys not in `env.from`; handle `Escape` to cancel inline secret edit before closing Settings; validate secrets in `sharedRestart` before `sharedDown`; defer `openRunLog('shared')` until `missingSecrets` is ruled out; add command palette entry and update Step 4 / `shared.env` copy.
- **Tech:** Validate `reconcileOnce` before `claimReconcile`/`killInstance` only when `steps.some(s => s.op !== 'stop')`; pass `secrets` through both `buildCleanSharedEnv` and `buildInstanceEnv` for `shared: true` in `startInstanceOnce`; serialize and guard atomic macOS Keychain master-key creation (`-25299` re-read, no `-U` overwrite); dynamic `runHome()` and `canonicalPath(root)`.

## Touch list

- `electron/lane/secrets.mjs` (new) — OS keychain master-key provider, AES-256-GCM per-repo store, `listKeys`, `has`, `getMap`, `set`, `remove`, `resolveManifestSecrets`, `readAvailableSecrets`, `validateSecretKey`
- `electron/lane/secrets.test.mjs` (new) — round-trip encrypt/decrypt, AAD/tamper/corrupt errors, concurrent master-key race protection, missing keys refusal, canonical path hashing, dynamic `HOME`, never echoing values
- `electron/lane/manifest.mjs` — parse/normalize `env.from`, `laneEnv` / `buildLaneEnv` / `buildInstanceEnv` `secrets` param & precedence, `dumpManifest`, `normalizeManifestInput`, `manifestReference`
- `electron/lane/manifest-patch.mjs` — `env.from` in `buildTargetObject` & `patchMapBlock`
- `electron/lane/manifest.test.mjs` — `env.from` parse/dump/patch round-trip (comments preserved), inject precedence (`baseEnv` < `env.from` < `PLENUM_*` < `env.set`), undeclared stored keys excluded
- `electron/lane/supervisor.mjs` — `prepareLane`, `sharedUp`, `sharedRestart`, `sharedDown`, `reconcileOnce`, `applyStep`, `instanceSpec`, `startInstanceOnce`, `killInstance`, `waitUntilLaneReady`, `buildCleanSharedEnv`
- `electron/lane/supervisor.test.mjs` — missing `env.from` fails `up` / `test` / `sharedUp` / `sharedRestart` (without killing shared) / `reconcile` `restart` (without killing instance), passes when set, `shared` + `shared: true` resources receive `env.from`, `stop`-only reconcile & `down` succeed when missing
- `electron/git/ops.mjs` — best-effort `readAvailableSecrets` inject during `prepareWorktreeEnvAndSetup`
- `electron/lane/doctor.mjs` & `electron/lane/agent-prompt.mjs` (+ tests) — missing `env.from` names only in findings & one-line `agentPrompt`
- `electron/main.mjs` & `electron/preload.cjs` — `secrets.list`, `secrets.set`, `secrets.remove` IPC handlers; `SECRETS_MISSING` structured handling on `lane.up`, `lane.test`, `shared.up`, `shared.restart`
- `app/main.js` & `app/styles/mock.css` — Secrets nav/page, Lane `env.from` editor + Save & Open Secrets, error sheet jump, Escape handling, palette entry, copy updates
- `docs/icons.md` & `README.md` — note Secrets nav (`lock-key`) and `env.from` under lane environment

## Risks

- **Regressions:**
  - `manifest-patch.mjs` round-trip verification (`reparsed === nextManifest`) — keep `env` key order (`from`, `copy`, `set`) identical across `buildManifestFromRaw`, `normalizeManifestInput`, `buildTargetObject`, and `doctor.mjs`.
  - `laneDraftDirty` in `app/main.js` — `manifestToDraft` and `draftToWritePayload` must keep `env.from` shape aligned so opening Lane settings doesn't mark clean manifests dirty.
  - `buildLaneEnv` / `buildInstanceEnv` callers with 3 arguments must keep working identically when `secrets` is omitted.
- **Lane / protected assumptions:**
  - Protected (slot 0) and every lane share the same per-repo secrets keyed by `canonicalPath(primaryRoot)` (`top`), never by worktree path.
- **MCP / CLI surface:**
  - No `secrets.*` MCP tools added. `lane.up` / `lane.test` / `shared.up` via MCP/CLI work seamlessly because `secrets.mjs` uses OS keychain directly without Electron's `safeStorage`. `repo.doctor` and `manifest.reference` expose only key names and schema.

## Verify

- [ ] Unit tests: `secrets.test.mjs`, `manifest.test.mjs`, `supervisor.test.mjs`, `doctor` / `mcp` tests
- [ ] `npm test` + `node .agents/skills/plenum-dev/scripts/feature-check.mjs 1`
- [ ] Subagent UI / UX / Technical implementation reviews
- [ ] Manual UI walk in running Electron app: Secrets empty/loading/missing/set/unused/corrupt states, Lane `env.from` add/remove/save preserving comments + `Save & Open Secrets`, Start/Test/Shared missing-key error sheet → Open Secrets → set key → Start succeeds and process sees env var
