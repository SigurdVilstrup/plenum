import path from 'node:path';
import { envSignature, validateResources } from './manifest.mjs';

// Pure copies of supervisor.mjs's helpers (that module does I/O). Callers pass canonical paths;
// resource-plan.test.mjs asserts these match supervisor's exports for canonical input.
export const instanceKey = (owner, resource) => `${owner}::${resource}`;
export const baselineOwner = (top) => path.join(top, '.plenum', 'baseline');

const sortObj = (o) => Object.fromEntries(Object.keys(o).sort().map((x) => [x, o[x]]));

/**
 * Which resource instances the active lanes need, and what each lane is bound to.
 * `top` and every lane `path` must be canonical (`canonicalPath`); keys are built from them as-is.
 * `lanes`: active lanes `{ path, slot, isPrimary, owned }` (`owned: null` = every non-shared resource).
 * `baselineSlot` is required (finite number) whenever a baseline instance is planned; throws otherwise.
 * `baselineCwd` is where baseline instances run: Plenum's own checkout of the base branch, or `top`.
 * `bindings[lane]` = how the lane itself resolves each resource in its own needs closure (the env
 * of its OWN instances). `uses[lane]` = every instance key the lane really depends on, following
 * `instances[key].needs` from its own instances (a borrowed provider's needs are the provider's).
 * Invalid resources (cycle, unknown need, …) plan nothing and are listed in `problems`.
 * `declared` = the recipe's resource names (empty when invalid).
 */
export function desiredState({ manifest, top, protectedMode, lanes = [], baselineSlot, baselineCwd = top }) {
  const res = manifest?.resources;
  if (!res) return { instances: {}, bindings: {}, uses: {}, problems: [], declared: [] };
  const problems = validateResources(manifest);
  if (problems.length) return { instances: {}, bindings: {}, uses: {}, problems, declared: [] };

  const names = Object.keys(res).sort();
  const base = baselineOwner(top);
  const instances = {};
  const ownedOf = (l) => new Set((l.owned ?? names).filter((r) => Object.hasOwn(res, r) && !res[r].shared));
  const prot = lanes.find((l) => l.isPrimary);
  const protOwned = prot && protectedMode === 'shared' ? ownedOf(prot) : new Set();

  // ctx = { path, slot, owned } of a lane, or null for the baseline.
  function provide(ctx, r) {
    if (res[r].shared) return { ...ensure(top, r, 0, top, null), source: 'shared' };
    if (ctx?.owned.has(r)) return { ...ensure(ctx.path, r, ctx.slot, ctx.path, ctx), source: 'own' };
    if (ctx && protOwned.has(r)) return { ...ensure(prot.path, r, prot.slot, prot.path, protCtx), source: 'protected' };
    if (!Number.isFinite(baselineSlot)) throw new Error(`desiredState: baselineSlot is required (resource "${r}" is borrowed from the baseline)`);
    return { ...ensure(base, r, baselineSlot, baselineCwd, null), source: 'baseline' };
  }
  function ensure(owner, r, slot, cwd, ctx) {
    const key = instanceKey(owner, r);
    if (!instances[key]) {
      // Acyclic per validateResources, so recursion terminates.
      instances[key] = { key, resource: r, owner, cwd, slot, shared: Boolean(res[r].shared), envSig: '', needs: {} };
      const needs = {};
      for (const n of [...(res[r].needs ?? [])].sort()) {
        const p = provide(ctx, n);
        needs[n] = { key: p.key, slot: p.slot };
      }
      instances[key].needs = needs;
      instances[key].envSig = envSignature(needs);
    }
    return { key, slot };
  }
  const protCtx = prot && { path: prot.path, slot: prot.slot, owned: ownedOf(prot) };

  const bindings = {};
  const uses = {};
  for (const l of [...lanes].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const ctx = { path: l.path, slot: l.slot, owned: ownedOf(l) };
    const b = {};
    const todo = [...ctx.owned];
    while (todo.length) {
      const r = todo.pop();
      if (b[r]) continue;
      const p = provide(ctx, r);
      b[r] = { key: p.key, source: p.source };
      todo.push(...(res[r].needs ?? []));
    }
    bindings[l.path] = sortObj(b);
    const used = new Set();
    const walk = Object.values(b).filter((x) => x.source === 'own').map((x) => x.key);
    while (walk.length) {
      const key = walk.pop();
      if (used.has(key)) continue;
      used.add(key);
      walk.push(...Object.values(instances[key].needs).map((n) => n.key));
    }
    uses[l.path] = [...used].sort();
  }
  return { instances: sortObj(instances), bindings, uses, problems, declared: names };
}

/** Active lanes that depend on instance `key`, directly or through other instances' needs. */
export function dependentsOf(desired, key) {
  return Object.keys(desired.uses ?? {}).filter((lane) => desired.uses[lane].includes(key)).sort();
}

/**
 * Steps from the registry (`actual` = getInstances) to `desired`: start/restart/stale/keep in
 * dependency order, then stops. A running instance whose env is out of date is restarted when
 * Plenum started it or when its owner is an active lane (Protected included): restarting a lane's
 * own dependents onto a new provider is what the user asked for. Any other out-of-date instance
 * (external, or user-started outside the active lanes) gets `stale`: a hint, never applied.
 * Stops (never for external rows), with a reason the caller acts on:
 * - `deselected`: an active lane's own instance of a declared resource it no longer owns (the user
 *   narrowed the lane). A resource the recipe no longer declares is never stopped here;
 * - `replaced`: a Plenum-started instance whose resource is now lent by another instance
 *   (Protected's or the baseline's) — consolidation stops the one it replaced;
 * - `redundant`: a Plenum-started instance nothing wants (idle cleanup's call, not the reconciler's).
 * Adopting is the caller's call.
 */
export function diffState(desired, actual = {}) {
  const want = desired.instances;
  const active = (owner) => Object.hasOwn(desired.bindings ?? {}, owner);
  const order = [];
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key) || !want[key]) return;
    seen.add(key);
    for (const n of Object.values(want[key].needs)) visit(n.key);
    order.push(key);
  };
  Object.keys(want).sort().forEach(visit);

  const steps = order.map((key) => {
    const d = want[key];
    const a = actual[key];
    const dependsOn = Object.values(d.needs).map((n) => n.key);
    const step = (op, reason) => ({ op, key, reason, dependsOn });
    if (a?.external) return a.envSig != null && a.envSig !== d.envSig ? step('stale', 'bindings-changed') : step('keep', 'external');
    if (!a?.running) return step('start', a ? 'not-running' : 'missing');
    const changed = a.envSig !== d.envSig ? 'bindings-changed' : a.slot !== d.slot ? 'slot-changed' : null;
    if (!changed) return step('keep', 'running');
    return step(a.startedBy === 'plenum' || active(d.owner) ? 'restart' : 'stale', changed);
  });
  const lent = new Set();
  for (const b of Object.values(desired.bindings ?? {})) {
    for (const [r, x] of Object.entries(b)) if (x.source === 'protected' || x.source === 'baseline') lent.add(r);
  }
  // ponytail: stops go in key order, not reverse dependency order; registry rows carry no needs.
  for (const key of Object.keys(actual).sort()) {
    const a = actual[key];
    if (want[key] || !a || a.external) continue;
    const owner = key.slice(0, key.lastIndexOf('::'));
    const resource = a.resource ?? key.slice(key.lastIndexOf('::') + 2);
    let reason = null;
    if (!a.shared && active(owner)) reason = desired.declared?.includes(resource) ? 'deselected' : null;
    else if (a.startedBy === 'plenum') reason = lent.has(resource) ? 'replaced' : 'redundant';
    if (reason) steps.push({ op: 'stop', key, reason, dependsOn: [] });
  }
  return steps;
}
