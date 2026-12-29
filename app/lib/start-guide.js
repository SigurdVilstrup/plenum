/**
 * Pure helpers for the Start guide and the run strip's resource set (no DOM).
 * `resources` is the recipe's `resources` map; `plan` is what `lane.plan` returns
 * (`start` / `reuse` items `{ resource, source, ports }`, `bindings` resource → `{ source }`).
 */
import { resourceIcon } from './lane-resources.js';

// UI wording: the baseline is "the shared <name>" (the code and CLI keep "baseline").
const OF = { baseline: 'the shared', protected: 'Protected’s' };

/** Every non-shared resource, in file order: the today-like default (the lane runs its whole stack). */
export function defaultSelection(resources) {
  return Object.entries(resources || {}).filter(([, r]) => !r.shared).map(([n]) => n);
}

/** First-Start / never-saved boxes: the suggestion when it narrowed the set, else the default. */
export function suggestedSelection(resources, suggestion) {
  const fallback = defaultSelection(resources);
  const names = (suggestion?.suggested || []).filter((n) => resources?.[n] && !resources[n].shared);
  return names.length ? names : fallback;
}

function capNames(names, n = 2) {
  const list = [...(names || [])];
  if (list.length <= n) return list.join(' and ');
  return `${list.slice(0, n).join(', ')}, and ${list.length - n} more`;
}

/** Resources… offer when the current boxes differ from the suggestion. */
export function suggestOffer(selected, suggestion) {
  if (suggestion?.gitError) return '';
  const want = suggestion?.suggested || [];
  if (!want.length) return '';
  const have = new Set(selected || []);
  if (want.length === have.size && want.every((n) => have.has(n))) return '';
  const dropped = [...have].filter((n) => !want.includes(n));
  const borrow = dropped.length ? ` ${capNames(dropped)} would be borrowed.` : '';
  return `Use suggested: ${capNames(want)}.${borrow}`;
}

/** Run-strip hint when a saved set no longer matches the files. */
export function suggestHint(selection, suggestion) {
  if (suggestion?.gitError || !selection || !suggestion?.suggested) return '';
  const a = [...selection].sort().join('\0');
  const b = [...suggestion.suggested].sort().join('\0');
  if (a === b) return '';
  return `Files now match ${capNames(suggestion.suggested)}`;
}

/** '' when the selection can start; otherwise the hint shown next to a disabled Start. */
export function selectionProblem(selected, resources) {
  const res = resources || {};
  return (selected || []).some((n) => res[n] && !res[n].shared)
    ? ''
    : 'Pick at least one resource to run in this lane.';
}

function planItems(plan) {
  return [...(plan?.start || []), ...(plan?.reuse || [])];
}

/** One row per resource: checkbox state, source, ports and the line under the name. */
export function guideRows(resources, selected, plan) {
  const items = planItems(plan);
  const sel = new Set(selected || []);
  return Object.entries(resources || {}).map(([name, r]) => {
    const shared = !!r.shared;
    const source = plan ? (plan.bindings?.[name]?.source ?? null) : null;
    const item = items.find((i) => i.resource === name);
    const line = shared ? 'shared by every lane'
      : !plan ? ''
        : source === 'own' ? 'runs in this lane'
          : OF[source] ? `uses ${OF[source]} ${name}`
            : 'not used in this lane';
    return {
      name, icon: resourceIcon(r.icon), shared, checked: !shared && sel.has(name), source,
      ports: Object.values(item?.ports || {}), line,
    };
  });
}

export function planCounts(plan) {
  const sources = Object.values(plan?.bindings || {}).map((b) => b.source);
  const owned = sources.filter((s) => s === 'own').length;
  return { owned, borrowed: sources.length - owned };
}

const list = (xs) => (xs.length < 2 ? xs.join('')
  : xs.length === 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`);

/** "Starts shared infra, one shared backend for all lanes, and web." plus what is reused. */
export function planPreview(plan) {
  if (!plan) return '';
  const starts = (plan.start || []).map(({ resource: n, source: s }) => (
    s === 'shared' ? `shared ${n}` : s === 'baseline' ? `one shared ${n} for all lanes` : s === 'protected' ? `Protected’s ${n}` : n));
  const uses = (plan.reuse || []).map(({ resource: n, source: s }) => (
    s === 'shared' ? `shared ${n}` : s === 'baseline' ? `the shared ${n}` : s === 'protected' ? `Protected’s ${n}` : n));
  return [
    starts.length ? `Starts ${list(starts)}.` : '',
    uses.length ? `Uses ${list(uses)}, already running.` : '',
  ].filter(Boolean).join(' ');
}

/**
 * The legend under the Start guide when the plan uses a shared (baseline) copy, plus a cost line
 * when Start would start one. '' otherwise.
 */
export function planNote(plan) {
  const names = (xs) => list([...new Set(xs.filter((i) => i.source === 'baseline').map((i) => i.resource))]);
  const starting = names(plan?.start || []);
  const using = starting || names(plan?.reuse || []);
  if (!using) return '';
  const legend = `A shared ${using} is one copy Plenum starts for every lane that doesn’t change it.`;
  return starting ? `${legend} Plenum will also start a shared ${starting}. You can stop it from the lane list.` : legend;
}

const SHORT = { baseline: 'shared', protected: 'Protected’s' };

/**
 * Lane-row / run-strip parts from `{ name, source }` entries, shared infra left out: the lane's
 * leading own resource (the last in recipe order, e.g. web) bare, then its other own ones
 * ("own backend"), then borrowed ones ("shared backend", "Protected’s backend").
 */
export function resourceSetParts(entries) {
  const rows = (entries || []).filter((e) => e.source !== 'shared');
  const own = rows.filter((e) => e.source === 'own');
  const lead = own.at(-1);
  return [...(lead ? [lead] : []), ...own.slice(0, -1), ...rows.filter((e) => e.source !== 'own')]
    .map(({ name, source }) => ({
      name,
      source,
      text: source === 'own' ? (lead?.name === name ? name : `own ${name}`) : SHORT[source] ? `${SHORT[source]} ${name}` : name,
    }));
}

/** "web · shared backend" */
export function resourceSetLabel(entries) {
  return resourceSetParts(entries).map((p) => p.text).join(' · ');
}
