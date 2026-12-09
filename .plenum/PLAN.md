# Plan: Secrets UI → declare in env.from

## Goal

From Settings → Secrets, let users make a stored key injectable on Start/Test without opening Lane settings. Keep the `env.from` allowlist; fix the missing UI bridge.

## UX flow (folded reviews)

1. **Add secret**: Save stores value **and** appends key to `env.from`. Toast: `Saved KEY · will inject on Start / Test`.
2. **Unused row**: primary **Use on Start / Test** (no ellipsis — immediate). Then Update… / Remove. Short detail only (drop duplicate “Not in env.from” in detail when button present).
3. **Empty state**: stop pushing Open Lane as the only path; point at Add secret (keys get listed in env.from on Save).
4. Allowlist kept; Remove does **not** strip `env.from`.

## UI surfaces

- Settings → Secrets only; production `.list-row.secrets` / `.btn` / status vocabulary.
- Add caption: “Saved keys are listed in env.from and injected on Start and Test.”
- Declare-fail: reuse warning-circle + Open Lane / Retry pattern (manifest unreadable).

## Data / API (folded tech/security)

- `appendEnvFromKey(root, key)` in **doctor.mjs** next to `writeManifest`: `validateSecretKey` → load full manifest → require existing file → append name if absent → `writeManifest(full object)` (normalize + patchManifestYaml + acceptManifest). Never pass values; never partial objects.
- IPC via `writeRecipe` + same mutation coordination as `repo.writeManifest` (`boardCoord.withMutation` / existing `writeRecipe` helper).
- `secrets.declare` `{ root, key }` → append + `secretsState`; register in `preload.cjs` ALLOWED.
- `secrets.set` gains `declare?: boolean`: store **first**, then declare; on declare failure return actionable error + state (value kept, still Unused). Add form `declare: true`; Update omits.
- Dirty Lane draft: merge key into `draft.env.from` **and** `lastLoadedDraft.env.from` only (no full reload).

## Edge cases

- No / unreadable `lane.yaml` → refuse declare; show error row / toast; Open Lane.
- Already listed → success no-op.
- `tabRoot` for all roots; no MCP secrets/declare tools.

## Test notes

- appendEnvFromKey: name in yaml, never value; idempotent; refuse missing/unreadable; validateSecretKey.
- set without declare leaves unused; set+declare / declare alone update env.from.
- preload allowlist includes `secrets.declare`.

## Critical surfaces

- secrets; `.plenum/lane.yaml` names-only write

## Size

Not tiny.
