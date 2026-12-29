/** Setup features an agent brief can cover, in brief order. `ports` is the core and always on. */
export const SETUP_FEATURES = ['ports', 'shared', 'resources', 'secrets', 'data', 'origins'];

/**
 * Validate a feature list (array or comma string): canonical order, deduped, `ports` always included.
 * @param {string[]|string} list
 * @returns {string[]}
 */
export function normalizeFeatures(list) {
  const raw = Array.isArray(list) ? list : String(list ?? '').split(',');
  const want = new Set(['ports']);
  for (const item of raw) {
    const name = String(item ?? '').trim().toLowerCase();
    if (!name) continue;
    if (!SETUP_FEATURES.includes(name)) {
      throw new Error(`Unknown setup feature "${name}". Valid: ${SETUP_FEATURES.join(', ')}.`);
    }
    want.add(name);
  }
  return SETUP_FEATURES.filter((f) => want.has(f));
}

/**
 * Build a paste-ready agent brief from a doctor scan.
 * Plenum never edits the app; this tells an agent how to wire ports safely.
 *
 * @param {{
 *   proposed: object,
 *   existing?: object|null,
 *   diff?: { summary?: string[] }|null,
 *   findings?: string[],
 *   hits?: Array<{ path: string, line: number, snippet: string, kind?: string }>,
 *   origins?: Array<{ path: string, line: number, kind?: string, snippet: string }>,
 *   frontends?: string[],
 *   wiring?: { unused?: string[], proposedWires?: Record<string, string>, unreferencedHits?: number },
 *   canAccept?: boolean,
 *   hasManifest?: boolean,
 *   missingIgnores?: string[],
 *   ignoresManifest?: boolean,
 *   isVite?: boolean,
 *   scanStats?: { scannedFiles?: number, totalFiles?: number, truncated?: boolean, method?: string },
 *   features?: string[],
 * }} ctx  `features` limits the brief to those setup features (default: all).
 * @returns {string}
 */
export function buildAgentPrompt(ctx = {}) {
  const proposed = ctx.proposed && typeof ctx.proposed === 'object' ? ctx.proposed : {};
  const hits = Array.isArray(ctx.hits) ? ctx.hits : [];
  const origins = Array.isArray(ctx.origins) ? ctx.origins : [];
  const frontends = Array.isArray(ctx.frontends) ? ctx.frontends : [];
  const wiring = ctx.wiring && typeof ctx.wiring === 'object' ? ctx.wiring : {};
  const unused = Array.isArray(wiring.unused) ? wiring.unused : [];
  const proposedWires = wiring.proposedWires && typeof wiring.proposedWires === 'object'
    ? wiring.proposedWires
    : {};
  const expose = proposed.ports?.expose && typeof proposed.ports.expose === 'object'
    ? proposed.ports.expose
    : {};
  const envSet = proposed.env?.set && typeof proposed.env.set === 'object'
    ? proposed.env.set
    : {};
  const findings = Array.isArray(ctx.findings) ? ctx.findings : [];
  const missingSecrets = Array.isArray(ctx.missingSecrets) ? ctx.missingSecrets : [];
  const missingIgnores = Array.isArray(ctx.missingIgnores) ? ctx.missingIgnores : [];
  const features = ctx.features ? normalizeFeatures(ctx.features) : SETUP_FEATURES;
  const on = (f) => features.includes(f);
  const left = SETUP_FEATURES.filter((f) => !on(f));

  const lines = [];
  lines.push('# Plenum lane wiring');
  lines.push('');
  lines.push('You are wiring this repo so Plenum lanes can run in parallel. A `.plenum/lane.yaml` recipe alone is not enough: the app must honor the ports Plenum injects.');
  lines.push('');
  lines.push(`Covers: ${features.join(', ')}.${left.length ? ` Left out: ${left.join(', ')} — if the repo turns out to need one, call MCP \`repo.doctor\` again with it added to the \`features\` list above (no MCP: ask the user to tick it in Plenum Lane setup and copy the prompt again).` : ''}`);
  lines.push('');
  lines.push('## Rules (non-negotiable)');
  lines.push('');
  lines.push('- Prefer **environment variables** with **fallbacks to today\'s hard-coded values** so `npm run dev` / the usual start still works without Plenum.');
  lines.push('- Do **not** require Plenum to boot the app, and avoid checking in Plenum-specific wrapper scripts when a standard env/port fallback works.');
  lines.push('- Do **not** delete hard-coded ports without an env-or-default path.');
  lines.push('- Use `localhost` as the standard hostname (matching Plenum\'s default Services host; avoid mixing `127.0.0.1` and `localhost` when CORS/OAuth origins care).');
  lines.push('- Plenum exports `PLENUM_LANE`, `PLENUM_OFFSET`, `PLENUM_SLOTS` (when `ports.slots` is set), plus `PLENUM_PORT_<NAME>` and `PLENUM_URL_<NAME>` for every `ports.expose` entry. Use `env.set` for repo-specific renames or `{port.<name>}` / `{url.<name>}` / `{ports.<name>.all}` / `{urls.<name>.all}` templates.');
  lines.push('- If a hit is intentional and must stay fixed, allowlist it under `.plenum/port-allowlist` instead of fighting it.');
  lines.push('- Keep `.plenum/lane.yaml` (and `.plenum/port-allowlist` if used) tracked in git; ignore local markers (`.plenum/prepared`, `.plenum/applied-migrations`) in `.gitignore` — never ignore all of `.plenum/`.');
  lines.push(on('secrets')
    ? '- Credentials: prefer `env.from` + Settings → Secrets (see Secrets & env below). Never print secret values, invent a parallel credentials store, or treat a missing `.env` as broken when `env.from` is in use.'
    : '- Never print secret values or write them into files.');
  if (on('secrets')) {
    lines.push('');
    lines.push('## Secrets & env');
    lines.push('');
    lines.push('Two separate mechanisms — do not conflate them:');
    lines.push('- **`env.copy`**: on lane create / Repair / Open as lane, Plenum copies listed **existing** files from Protected into the lane at the same relative path (e.g. `.env`). It does **not** invent those files or write Settings secrets into them. If a listed source is missing on Protected, create/repair fails.');
    lines.push('- **`env.from`**: `lane.yaml` lists **key names only**. Values live encrypted on this machine in **Settings → Secrets** (not in the worktree, not in git). On `lane.up` / `lane.test` / shared / resource start, Plenum injects those keys into the **process environment** of the commands it spawns. Apps started outside Plenum do not get them unless a copied `.env` (or similar) is already on disk.');
    lines.push('- Prefer **`env.from`** for passwords and API tokens so lanes work without a root `.env`. Use **`env.copy`** only when the stack truly needs untracked files present in each worktree.');
    lines.push('- **Use secrets through Plenum, by name.** For sign-in tests, API calls and scripts, run them with MCP `lane.exec` (or `plenum exec <lane> -- \'<command>\'`), `lane.test` or `lane.up`, and refer to the value as `$NAME` / `process.env.NAME`. Plenum injects it into that process and shows `[secret:NAME]` in everything it returns, so you never see the value. Never ask the user to paste a secret, never write one into a file, and don\'t read `.env` files or process environments for one.');
    lines.push('- `secrets.get` returns raw values only when the user has set **Settings → Agents → Expose secret values to agents** to Allow and turned on **Agents can read** for that key (both off by default). Use it only when a value must be typed by hand and `lane.exec` can\'t do the job. If Start/Test fails for missing secrets, ask the user to set the named keys in Settings → Secrets.');
    const envFrom = Array.isArray(proposed.env?.from)
      ? proposed.env.from.map((k) => String(k || '').trim()).filter(Boolean)
      : [];
    if (envFrom.length) {
      lines.push(`- This recipe declares \`env.from\`: ${envFrom.map((k) => `\`${k}\``).join(', ')}.`);
    }
    const envCopy = Array.isArray(proposed.env?.copy)
      ? proposed.env.copy.map((p) => String(p || '').trim()).filter(Boolean)
      : [];
    if (envCopy.length) {
      lines.push(`- This recipe declares \`env.copy\`: ${envCopy.map((p) => `\`${p}\``).join(', ')} (must exist on Protected).`);
    }
  }
  lines.push('');
  lines.push('## Recipe snapshot');
  lines.push('');
  if (ctx.hasManifest) {
    lines.push('- This repo already has `.plenum/lane.yaml` — edit that file; do not replace it blindly. Numbers below are the **doctor proposal**, not necessarily what is on disk.');
    if (ctx.diff?.summary?.length) {
      for (const line of ctx.diff.summary) lines.push(`  - Diff: ${line}`);
    }
  } else if (ctx.canAccept) {
    lines.push('- No recipe yet. Write `.plenum/lane.yaml` from the proposal below (or MCP `repo.doctor` with `write: true` when allowed), then wire the app.');
  } else {
    lines.push('- No acceptable `run` yet. Add a start command to the recipe before wiring ports.');
  }
  if (proposed.run) lines.push(`- \`run\`: \`${proposed.run}\``);
  if (proposed.setup) lines.push(`- \`setup\`: \`${proposed.setup}\` (add \`prereq:\` for one-time non-interactive machine prerequisites)`);
  if (proposed.test) lines.push(`- \`test\`: \`${proposed.test}\``);
  const offset = proposed.ports?.offset ?? 100;
  lines.push(`- \`ports.offset\`: ${offset} (lane N gets base + offset × N; set \`ports.slots\` if OAuth/CORS caps total slots)`);
  const exposeNames = Object.keys(expose);
  if (exposeNames.length) {
    lines.push('- `ports.expose` (use `{ port, kind: frontend|backend }` for visible links; bare numbers are `kind: hidden`):');
    for (const [name, entry] of Object.entries(expose)) {
      const base = entry != null && typeof entry === 'object' ? Number(entry.port) : Number(entry);
      const kind = entry != null && typeof entry === 'object' && entry.kind ? ` (${entry.kind})` : '';
      lines.push(`  - \`${name}\`: ${base}${kind} → lane 1 = ${base + Number(offset)}`);
    }
  } else {
    lines.push('- `ports.expose`: empty — name every listener the stack needs (`web`, `api`, …) with `{ port, kind }`.');
    const suggested = suggestedExposeFromHits(hits);
    if (Object.keys(suggested).length) {
      lines.push('- Suggested `ports.expose` from open hits (edit names to match the stack):');
      for (const [name, entry] of Object.entries(suggested)) {
        const port = entry != null && typeof entry === 'object' ? entry.port : entry;
        const kind = entry != null && typeof entry === 'object' && entry.kind ? ` (${entry.kind})` : '';
        lines.push(`  - \`${name}\`: ${port}${kind}`);
      }
    }
  }
  const setKeys = Object.keys(envSet);
  if (setKeys.length) {
    lines.push('- `env.set` (proposed):');
    for (const [k, v] of Object.entries(envSet)) {
      lines.push(`  - \`${k}\`: \`${v}\``);
    }
  } else {
    lines.push('- `env.set`: empty — add wires for repo-specific env names (standard `PLENUM_PORT_*` and `PLENUM_URL_*` are already exported).');
  }
  const wireKeys = Object.keys(proposedWires);
  if (wireKeys.length) {
    lines.push('- Suggested wires to add:');
    for (const [k, v] of Object.entries(proposedWires)) {
      lines.push(`  - \`${k}\`: \`${v}\``);
    }
  }
  if (unused.length) {
    lines.push(`- Exposed without explicit template reference in run/ready/env.set (still available via \`PLENUM_PORT_<NAME>\`): ${unused.map((n) => `\`${n}\``).join(', ')}`);
  }
  if (ctx.ignoresManifest) {
    lines.push('- **Warning**: `.gitignore` currently ignores `.plenum/lane.yaml` — narrow the ignore rule to `.plenum/prepared` and `.plenum/applied-migrations`.');
  }
  if (missingIgnores.length) {
    lines.push(`- Missing from \`.gitignore\`: ${missingIgnores.map((p) => `\`${p}\``).join(', ')}`);
  }
  if (on('secrets') && missingSecrets.length) {
    lines.push(`- **Missing \`env.from\` values on this machine**: ${missingSecrets.map((k) => `\`${k}\``).join(', ')}. Ask the user to set them in Settings → Secrets — do not invent values or dig \`.env\` contents for credentials.`);
  }
  lines.push('');
  lines.push('## Port hits to fix or allowlist');
  lines.push('');
  if (ctx.scanStats?.truncated) {
    lines.push(`- Note: scan stopped early at ${ctx.scanStats.scannedFiles}/${ctx.scanStats.totalFiles} files (${ctx.scanStats.method}). Check remaining files if ports still collide.`);
  }
  if (!hits.length) {
    lines.push('No open hard-coded localhost/bind hits in the scan window. Still verify the start path reads the env names above.');
  } else {
    lines.push(`Found ${hits.length} hit${hits.length === 1 ? '' : 's'} (path:line — snippet):`);
    for (const h of hits.slice(0, 40)) {
      const snip = String(h.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      lines.push(`- \`${h.path}:${h.line}\` — \`${snip}\``);
    }
    if (hits.length > 40) lines.push(`- …and ${hits.length - 40} more`);
  }

  // Asked for explicitly: show it even with no hits, so the agent still checks by hand.
  if (on('origins') && (origins.length || ctx.features)) {
    lines.push('');
    lines.push('## Origin allowlists & OAuth redirects');
    lines.push('');
    if (origins.length) {
      lines.push('Found origin/redirect checks that often reject lane ports unless updated:');
      for (const o of origins.slice(0, 15)) {
        lines.push(`- \`${o.path}:${o.line}\` (${o.kind}) — \`${o.snippet}\``);
      }
    } else {
      lines.push('The scan found no origin/redirect checks. Still look for CORS allowlists and OAuth redirect URIs that name a fixed port.');
    }
    lines.push('- Set `ports.slots` in `.plenum/lane.yaml` to bound slot count, use `{urls.<name>.all}` for CORS/allowlists, and run `plenum origins --format entra` (or `csv`/`json`) to hand external OAuth redirect URIs to whoever manages the IdP.');
  }

  if (frontends.some((f) => f === 'angular' || f === 'ionic-gulp' || f === 'webpack')) {
    lines.push('');
    lines.push('## Static bundle frontends');
    lines.push('');
    lines.push(`Detected ${frontends.join(', ')} which often compile API URLs at build time instead of proxying through a dev server:`);
    lines.push('- Generate a small dev-ports file at dev start (`plenum ports --write <file> --format js --var devPorts` or `json`) and read it only in development mode with hard-coded defaults as fallback.');
    lines.push('- Either gitignore the generated file or commit lane 0 defaults and rely on `plenum ports --write` skipping rewrites when contents match (so lane 0 stays clean).');
  }

  lines.push('');
  lines.push('## What to do');
  lines.push('');
  const steps = [
    'Ensure `.plenum/lane.yaml` has `run`, named `ports.expose` (with `{ port, kind }`), `ready` probes where helpful, and `env.set` for renamed vars, and ensure `.gitignore` ignores `.plenum/prepared` and `.plenum/applied-migrations` (not all of `.plenum/`).',
    'For each hit (or each service that listens/calls a port), teach the code to read `PLENUM_PORT_*` / `PLENUM_URL_*` or matching `env.set` vars with today\'s hard-coded value as default.',
    `Keep frontends pointing at backends via env (e.g. \`${ctx.isVite ? 'VITE_API_URL' : 'API_URL'}\` → \`http://localhost:{port.api}\`), not fixed localhost ports.`,
  ];
  if (on('shared')) steps.push('Shared infra (Aspire / docker-compose): pin host ports from env; use `shared: { run, ready, stop }` for shared DBs/infra (runs once in Protected with clean env, survives lane `down`).');
  if (on('data')) steps.push('Migrations: declare `data.pending` / `data.apply` so Plenum can tell when shared schema migrations drift between lanes (see `manifest.reference`).');
  if (on('resources')) steps.push('For a multi-app stack, describe the slices as `resources:` with `needs:` (mark infra `shared: true`; optional `protected: shared` lets lanes borrow from a running Protected instead of a separate baseline; optional `paths:` lists the folders that belong to each resource; see `manifest.reference`) so a lane runs only the resources it changes and borrows the rest. Start a partial stack with `plenum up <lane> --with web` or MCP `lane.up { resources: ["web"] }`. After files change, `lane.status` lists `suggestedResources`; apply them with `lane.up { resources: "suggested" }` (again if more files change). `lane.status` then shows each resource as own, protected, baseline or shared.');
  if (on('secrets')) steps.push('For credentials: declare names under `env.from` and have the user set values in Settings → Secrets; use them by name through MCP `lane.exec` / `lane.test` / `lane.up` (or the board) so injection happens. `secrets.get` is a last resort — never dump all keys.');
  steps.push('Preserve existing line endings (`CRLF`/`LF`) and run the repo formatter before committing.');
  steps.push('Confirm without Plenum: usual start still works. Confirm parallel lanes with `plenum verify --lanes 0,1`.');
  steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`));
  lines.push('');
  lines.push('## Done when');
  lines.push('');
  lines.push('- Parallel lanes do not collide on `web`, `api`, or any other exposed/background ports (`plenum verify` passes).');
  lines.push('- Non-Plenum developers can still start the stack with the existing scripts.');
  lines.push('- Remaining hard-coded ports are either env-backed or intentionally allowlisted.');
  lines.push('- `.plenum/lane.yaml` is tracked while `.plenum/prepared` and `.plenum/applied-migrations` are gitignored.');
  if ((on('shared') || on('resources')) && findings.some((f) => /apphost|aspire|docker-compose|compose\./i.test(f))) {
    lines.push('');
    lines.push('## Note');
    lines.push('');
    lines.push('Doctor found Aspire and/or compose files. Pin listeners to the recipe env yourself (avoid free-port allocation that ignores `ports.expose`).');
    lines.push('For multi-frontend / multi-backend / DB stacks: expose every **app** listener that must differ per lane (`link: false` or `kind: hidden` for OTLP/internal ports, `scheme: https` for HTTPS dashboards); shared DBs stay on fixed ports under `shared: { run, ready, stop }`.');
  }
  lines.push('');
  return lines.join('\n');
}

/** @param {Array<{ snippet?: string }>} hits */
function suggestedExposeFromHits(hits) {
  const nums = [];
  const seen = new Set();
  for (const h of hits || []) {
    for (const m of String(h?.snippet || '').matchAll(/\b(\d{2,5})\b/g)) {
      const n = Number(m[1]);
      if (n >= 1024 && n <= 65535 && !seen.has(n)) {
        seen.add(n);
        nums.push(n);
      }
    }
  }
  const names = ['web', 'api', 'app'];
  const out = {};
  nums.slice(0, 6).forEach((n, i) => {
    out[names[i] || `port${i + 1}`] = { port: n, scheme: 'http', link: true, ...(i === 0 ? { kind: 'frontend' } : i === 1 ? { kind: 'backend' } : {}) };
  });
  return out;
}
