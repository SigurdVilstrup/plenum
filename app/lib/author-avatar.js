import { aiToolBadgeHTML } from './ai-tool-badge.js';

/** First grapheme of the author name (or `?`). */
export function authorInitial(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  return [...s][0].toLocaleUpperCase();
}

/** Stable hue 0–359 from name/email for letter-avatar wash. */
export function authorHue(key) {
  let h = 2166136261;
  for (const c of String(key || '')) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

/** Gravatar URL from a SHA-256 email hash. `d=404` so missing faces fall back to the letter glyph. */
export function gravatarUrl(hash, size = 36) {
  const h = String(hash || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(h)) return '';
  const s = Math.max(1, Math.min(512, Number(size) || 36));
  return `https://www.gravatar.com/avatar/${h}?s=${s}&d=404`;
}

const escAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Author mark used by the graph's Author column and the commit panel header:
 * gravatar face over a coloured initial, plus the agent tool badge for non-human authorship.
 * @param {{ author?: string, email?: string, avatarHash?: string, kind?: string, tool?: string|null }} c
 * @param {{ gravatar?: boolean, size?: number }} [opts]
 */
export function whoMarkHTML(c, { gravatar = true, size = 18 } = {}) {
  const hue = authorHue(c.email || c.author);
  const face = gravatar ? gravatarUrl(c.avatarHash, size * 2) : '';
  const img = face
    ? `<img src="${escAttr(face)}" alt="" width="${size}" height="${size}" decoding="async" referrerpolicy="no-referrer" />`
    : '';
  const badge = c.kind && c.kind !== 'human' ? aiToolBadgeHTML(c.tool) : '';
  return `<span class="who-mark" aria-hidden="true"><span class="avatar" style="--avatar-hue:${hue}">${img}${escAttr(authorInitial(c.author))}</span>${badge}</span>`;
}

/** CSP blocks inline onerror: drop gravatar imgs that fail (or already failed from cache) so the initial shows. */
export function dropBrokenAvatars(root) {
  root?.querySelectorAll('.avatar img').forEach((img) => {
    const drop = () => img.remove();
    img.addEventListener('error', drop);
    if (img.complete && !img.naturalWidth) drop();
  });
}
