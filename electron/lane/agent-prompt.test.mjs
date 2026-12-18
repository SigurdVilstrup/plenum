import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAgentPrompt } from './agent-prompt.mjs';

test('buildAgentPrompt includes dual-use rules and hit paths', () => {
  const text = buildAgentPrompt({
    canAccept: true,
    hasManifest: false,
    proposed: {
      run: 'npm run dev',
      ports: { offset: 100, expose: { web: 5173 } },
      env: { set: { PORT: '{port.web}' } },
    },
    hits: [{ path: 'vite.config.ts', line: 12, snippet: 'localhost:5173' }],
    wiring: { unused: [], proposedWires: {} },
    findings: [],
  });
  assert.match(text, /fallbacks to today's hard-coded values/);
  assert.match(text, /without Plenum/);
  assert.match(text, /vite\.config\.ts:12/);
  assert.match(text, /localhost:5173/);
  assert.match(text, /`run`: `npm run dev`/);
  assert.match(text, /`web`: 5173/);
  assert.match(text, /Done when/);
});

test('buildAgentPrompt notes aspire/compose from findings', () => {
  const text = buildAgentPrompt({
    canAccept: false,
    proposed: { ports: { offset: 100, expose: {} }, env: { set: {} } },
    hits: [],
    wiring: {},
    findings: ['found tools/aspire/apphost.mts — no auto start command; add a run: line'],
  });
  assert.match(text, /Aspire and\/or compose/);
  assert.match(text, /No acceptable `run` yet/);
  assert.match(text, /multi-frontend|shared DBs/);
  assert.match(text, /resources:/);
  assert.match(text, /needs:/);
  assert.match(text, /shared: true/);
  assert.match(text, /protected: shared/);
  assert.match(text, /plenum up <lane> --with/);
  assert.match(text, /lane\.up/);
});

test('buildAgentPrompt suggests expose from hits when recipe expose empty', () => {
  const text = buildAgentPrompt({
    canAccept: true,
    proposed: {
      run: 'npm run dev',
      ports: { offset: 100, expose: {} },
      env: { set: {} },
    },
    hits: [
      { path: 'a.ts', line: 1, snippet: 'localhost:5100' },
      { path: 'b.ts', line: 2, snippet: 'listen(6100' },
    ],
    wiring: {},
    findings: [],
  });
  assert.match(text, /Suggested `ports\.expose` from open hits/);
  assert.match(text, /`web`: 5100/);
  assert.match(text, /`api`: 6100/);
});

test('buildAgentPrompt surfaces missing .gitignore entries and broad .plenum/ warning', () => {
  const text = buildAgentPrompt({
    canAccept: true,
    proposed: { run: 'npm run dev', ports: { offset: 100, expose: {} }, env: { set: {} } },
    missingIgnores: ['.plenum/prepared', '.plenum/applied-migrations'],
    ignoresManifest: true,
  });
  assert.match(text, /never ignore all of `\.plenum\/`/);
  assert.match(text, /Missing from `\.gitignore`: `\.plenum\/prepared`, `\.plenum\/applied-migrations`/);
  assert.match(text, /`\.gitignore` currently ignores `\.plenum\/lane\.yaml`/);
});

test('buildAgentPrompt always explains env.copy vs env.from and lists declared keys', () => {
  const text = buildAgentPrompt({
    canAccept: true,
    hasManifest: true,
    proposed: {
      run: 'npm run dev',
      ports: { offset: 100, expose: { web: 5173 } },
      env: {
        from: ['DEMO_PASSWORD', 'DATABASE_URL'],
        copy: ['.env'],
        set: {},
      },
    },
    missingSecrets: ['DEMO_PASSWORD'],
    hits: [],
    wiring: {},
    findings: [],
  });
  assert.match(text, /## Secrets & env/);
  assert.match(text, /`env\.copy`/);
  assert.match(text, /`env\.from`/);
  assert.match(text, /Settings → Secrets/);
  assert.match(text, /does \*\*not\*\* invent those files/);
  assert.match(text, /process environment/);
  assert.match(text, /secrets\.get/);
  assert.match(text, /Expose secret values to agents/);
  assert.match(text, /This recipe declares `env\.from`: `DEMO_PASSWORD`, `DATABASE_URL`/);
  assert.match(text, /This recipe declares `env\.copy`: `\.env`/);
  assert.match(text, /Missing `env\.from` values on this machine.*`DEMO_PASSWORD`/);
  assert.match(text, /through MCP `lane\.exec` \/ `lane\.test` \/ `lane\.up`/);
  assert.match(text, /Never ask the user to paste a secret/);
});

test('normalizeFeatures keeps ports, orders, dedupes, and rejects unknown names', async () => {
  const { normalizeFeatures } = await import('./agent-prompt.mjs');
  assert.deepEqual(normalizeFeatures([]), ['ports']);
  assert.deepEqual(normalizeFeatures('secrets, shared,SHARED,'), ['ports', 'shared', 'secrets']);
  assert.throws(() => normalizeFeatures(['ports', 'oauth']), /Unknown setup feature "oauth"\. Valid: ports, shared/);
});

test('buildAgentPrompt with features drops sections the user left out', () => {
  const ctx = {
    canAccept: true,
    proposed: { run: 'npm run dev', ports: { offset: 100, expose: { web: 5173 } }, env: { from: ['API_KEY'], set: {} } },
    hits: [],
    wiring: {},
    origins: [{ path: 'api/cors.ts', line: 3, kind: 'cors', snippet: 'origin: "http://localhost:5173"' }],
    missingSecrets: ['API_KEY'],
    findings: ['found docker-compose.yml'],
  };
  const all = buildAgentPrompt(ctx);
  assert.match(all, /Covers: ports, shared, resources, secrets, data, origins\.$/m);
  assert.match(all, /## Secrets & env/);
  assert.match(all, /api\/cors\.ts:3/);

  const portsOnly = buildAgentPrompt({ ...ctx, features: ['ports'] });
  assert.match(portsOnly, /Left out: shared, resources, secrets, data, origins/);
  assert.doesNotMatch(portsOnly, /## Secrets & env|Missing `env\.from`|api\/cors\.ts|resources:|data\.pending|shared: \{ run/);
  assert.match(portsOnly, /Never print secret values/);
  assert.match(portsOnly, /plenum verify --lanes 0,1/);
  assert.match(portsOnly, /^5\. Confirm without Plenum/m);

  const some = buildAgentPrompt({ ...ctx, features: ['secrets', 'data'] });
  assert.match(some, /## Secrets & env/);
  assert.match(some, /`API_KEY`/);
  assert.match(some, /data\.pending/);
  assert.doesNotMatch(some, /needs:/);
});

test('buildAgentPrompt shows the origins section when asked for even with no hits', () => {
  const base = { canAccept: true, proposed: { run: 'x', ports: { expose: {} }, env: {} }, hits: [], wiring: {}, findings: [] };
  assert.doesNotMatch(buildAgentPrompt(base), /Origin allowlists/);
  assert.match(buildAgentPrompt({ ...base, features: ['origins'] }), /Origin allowlists[\s\S]*found no origin\/redirect checks/);
});
