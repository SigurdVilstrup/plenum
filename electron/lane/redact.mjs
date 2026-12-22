/**
 * Replace secret values in text with `[secret:NAME]` before Plenum shows or returns it.
 *
 * Catches accidents (a test that logs its env, a stack trace with a connection string), not an agent
 * that sets out to leak a value: anything able to run code can print it reversed.
 */

const MIN_LEN = 8;
// Plain and JSON header forms; a token already shown as [secret:NAME] keeps its name.
const AUTH_HEADER = /(authorization"?\s*:\s*"?(?:basic|bearer)\s+)(?!\[secret)[^\s"']+/gi;

/** True when `value` is too short or plain digits to hide without mangling ports, flags, years. */
export function tooShortToHide(value) {
  const v = String(value ?? '');
  return v.length < MIN_LEN || /^\d+$/.test(v);
}

function variants(value) {
  const parts = [value, ...value.split(/\r?\n/)].filter((v) => !tooShortToHide(v));
  const out = new Set();
  for (const v of parts) {
    out.add(v);
    out.add(Buffer.from(v, 'utf8').toString('base64'));
    out.add(encodeURIComponent(v));
    out.add(JSON.stringify(v).slice(1, -1));
  }
  return [...out].filter((v) => !tooShortToHide(v));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every hideable form of each value with the name it shows as, longest first (the order matches
 * are tried in). `skipped` names had nothing long enough to hide.
 * @param {Record<string, string>} map secret name → value
 */
export function redactionPairs(map) {
  const names = new Map(); // variant -> first name that produced it
  const skipped = [];
  for (const [name, raw] of Object.entries(map || {})) {
    const value = String(raw ?? '');
    if (!value) continue;
    const vs = variants(value);
    if (!vs.length) { skipped.push(name); continue; }
    for (const v of vs) if (!names.has(v)) names.set(v, name);
  }
  return { pairs: [...names].sort((a, b) => b[0].length - a[0].length), skipped };
}

/**
 * @param {Record<string, string>} map secret name → value
 * @returns {((text: string) => string) & { skipped: string[] }} identity when nothing can be hidden
 */
export function makeRedactor(map) {
  const { pairs, skipped } = redactionPairs(map);
  if (!pairs.length) return Object.assign((text) => text, { skipped });
  const names = new Map(pairs);
  const re = new RegExp(pairs.map(([v]) => escapeRe(v)).join('|'), 'g');
  const redact = (text) => {
    if (text == null) return text;
    return String(text).replace(re, (m) => `[secret:${names.get(m)}]`).replace(AUTH_HEADER, '$1[secret]');
  };
  return Object.assign(redact, { skipped });
}

/** Redactor for the named keys as they appear in `env` (log-tee, terminal sessions). */
export function redactorFromEnv(env, keys) {
  const map = {};
  for (const k of keys || []) if (env?.[k]) map[k] = env[k];
  return makeRedactor(map);
}

/** Deep-redact every string in a JSON-like value. */
export function redactDeep(value, redact) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, redact)]));
  }
  return value;
}
