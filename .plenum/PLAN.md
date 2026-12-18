# Feature plan: agent lane setup by feature

Spec: `docs/superpowers/specs/2026-12-18-setup-features-design.md`

## Tasks

1. `electron/lane/agent-prompt.mjs` — export `SETUP_FEATURES = ['ports','shared','resources','secrets','data','origins']` and `normalizeFeatures(list) -> string[]` (ports always on, canonical order, throws `Unknown feature "x". Valid: …`). `buildAgentPrompt(ctx)` gates sections on `ctx.features` (default all). Header lists covered / left out. Tests in `agent-prompt.test.mjs`.
2. `electron/lane/doctor.mjs` — `doctor(root, { features })`; computes `detectedFeatures` from scan + recipe; returns `features`, `detectedFeatures`. Tests in `doctor.test.mjs` (compose → shared, migrations dir → data, explicit list wins, unknown throws).
3. `electron/mcp/server.mjs` — `repo.doctor` `features` arg; `prompts` capability with `setup` prompt (`prompts/list`, `prompts/get`). Tests in `server.test.mjs`.
4. `bin/plenum.mjs` — `--features a,b` for `doctor`; USAGE. Test in `plenum.test.mjs`.
5. `electron/main.mjs` IPC `repo.doctor` / `repo.allowlistPort` pass features; `app/main.js` wizard checkboxes, one-line Copy, lazy tailored "Show prompt" + "Copy full prompt".
6. README/AGENTS mention; visual pass; reviews.

## Review focus

- Unknown / empty / duplicate feature names (CLI, MCP tool, MCP prompt).
- `ports` unticked can't happen (locked); passing `[]` still yields ports.
- Allowlisting a hit while custom ticks are set keeps the tailored prompt in sync.
- MCP clients that don't support prompts still work via the tool.
- Existing callers with no features: MCP/CLI get detected set; `buildAgentPrompt` with no features unchanged.
