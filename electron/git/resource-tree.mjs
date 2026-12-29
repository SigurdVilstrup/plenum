/**
 * Board tree for a recipe with resources (pure, serialisable). Infrastructure (the `shared: true`
 * resources) is the root; under it Protected, then the Plenum-started baseline with the lanes that
 * borrow from it, then every other lane. With `protected: shared` and Protected running, lanes that
 * borrow from Protected nest under Protected instead.
 *
 * Returns null for a legacy recipe (no resources) or invalid resources: the panel renders as before.
 * With nothing running the tree keeps its shape (all lanes plain under Infrastructure), so the panel
 * does not jump when the first lane starts.
 *
 * `lanes`: board lanes `{ index, isPrimary, running, state, resources?: [{ name, source }] }`.
 * `instances`: `getInstances()` rows `{ resource, owner, startedBy, external, running, state }`.
 * A lane that borrows from both the baseline and Protected sits under the baseline: stopping the
 * baseline is what affects it.
 */
export function buildResourceTree({ resources, valid = true, protectedMode = 'isolated', baselineOwner, lanes = [], instances = {} }) {
  const names = Object.keys(resources || {});
  if (!names.length || !valid) return null;
  const rows = Object.values(instances || {});
  const live = (l) => Boolean(l.running || l.state === 'starting');
  const borrows = (l, source) => live(l) && (l.resources || []).some((r) => r.source === source);

  const shared = names.filter((n) => resources[n]?.shared);
  const infraRows = rows.filter((r) => r.owner !== baselineOwner && shared.includes(r.resource));
  const baseRows = rows.filter((r) => r.owner === baselineOwner);

  const primary = lanes.find((l) => l.isPrimary);
  const sharing = protectedMode === 'shared' && Boolean(primary && live(primary));
  const others = lanes.filter((l) => !l.isPrimary);
  const underBase = others.filter((l) => borrows(l, 'baseline')).map((l) => l.index);
  const underProt = sharing ? others.filter((l) => !underBase.includes(l.index) && borrows(l, 'protected')).map((l) => l.index) : [];
  const nested = new Set([...underBase, ...underProt]);

  return {
    infra: shared.length
      ? { resources: shared, state: groupState(infraRows), external: infraRows.length > 0 && infraRows.every((r) => r.external) }
      : null,
    protected: { index: primary?.index ?? 0, sharing, lanes: underProt },
    baseline: baseRows.length || underBase.length
      ? {
        resources: [...new Set(baseRows.map((r) => r.resource))].sort((a, b) => names.indexOf(a) - names.indexOf(b)),
        state: groupState(baseRows),
        startedBy: baseRows.some((r) => r.external) ? 'external' : (baseRows.some((r) => r.startedBy === 'user') ? 'user' : 'plenum'),
        lanes: underBase,
      }
      : null,
    lanes: others.filter((l) => !nested.has(l.index)).map((l) => l.index),
  };
}

/** Row run states (the lane badge vocabulary): failed wins, then starting, then running. */
function rowRunState(r) {
  if (r.external) return 'running';
  if (!r.running) return r.state === 'failed' ? 'failed' : 'stopped';
  return r.state === 'failed' ? 'failed' : r.state === 'starting' ? 'starting' : 'running';
}

function groupState(rows) {
  const s = rows.map(rowRunState);
  return ['failed', 'starting', 'running'].find((x) => s.includes(x)) || 'stopped';
}
