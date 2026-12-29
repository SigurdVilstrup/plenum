/** Product marks for known AI tools (authorship badge + pill). */

/** Tools with a brand mark, display order. */
export const AI_BADGE_TOOLS = [
  'Cursor', 'Claude', 'Codex', 'ChatGPT', 'Copilot', 'Gemini', 'Jules', 'Muse', 'Windsurf', 'Devin', 'Aider',
  'Amp', 'OpenCode', 'Crush', 'OpenHands', 'Qwen Code', 'GLM', 'CodeRabbit',
];

/** Agents whose commit credit lines Settings → Conventions can strip. */
export const STRIP_CREDIT_AGENTS = AI_BADGE_TOOLS;

/** Vendor names the strip matches when a credit line does not name the product. */
export const STRIP_CREDIT_VENDORS = ['OpenAI', 'Anthropic'];

/** Static new URL() so Vite emits every asset (dynamic paths are dropped). */
const TOOL_URLS = {
  Cursor: { href: new URL('../ai-badges/cursor.png', import.meta.url).href, tone: 'light' },
  Claude: { href: new URL('../ai-badges/claude.png', import.meta.url).href, tone: 'light' },
  Codex: { href: new URL('../ai-badges/codex.svg', import.meta.url).href, tone: 'light' },
  ChatGPT: { href: new URL('../ai-badges/chatgpt.svg', import.meta.url).href, tone: 'dark' },
  Copilot: { href: new URL('../ai-badges/copilot.svg', import.meta.url).href, tone: 'dark' },
  Gemini: { href: new URL('../ai-badges/gemini.png', import.meta.url).href, tone: 'light' },
  Jules: { href: new URL('../ai-badges/jules.svg', import.meta.url).href, tone: 'light', fit: 'contain' },
  Muse: { href: new URL('../ai-badges/muse.png', import.meta.url).href, tone: 'light' },
  Windsurf: { href: new URL('../ai-badges/windsurf.svg', import.meta.url).href, tone: 'light' },
  Devin: { href: new URL('../ai-badges/devin.png', import.meta.url).href, tone: 'light' },
  Aider: { href: new URL('../ai-badges/aider.png', import.meta.url).href, tone: 'light' },
  Amp: { href: new URL('../ai-badges/amp.svg', import.meta.url).href, tone: 'light' },
  OpenCode: { href: new URL('../ai-badges/opencode.png', import.meta.url).href, tone: 'light' },
  Crush: { href: new URL('../ai-badges/crush.png', import.meta.url).href, tone: 'light' },
  OpenHands: { href: new URL('../ai-badges/openhands.png', import.meta.url).href, tone: 'light' },
  'Qwen Code': { href: new URL('../ai-badges/qwen.png', import.meta.url).href, tone: 'light' },
  GLM: { href: new URL('../ai-badges/glm.svg', import.meta.url).href, tone: 'light' },
  CodeRabbit: { href: new URL('../ai-badges/coderabbit.svg', import.meta.url).href, tone: 'light' },
};

/** @param {string|null|undefined} tool */
export function aiToolBadge(tool) {
  const t = String(tool || '');
  return TOOL_URLS[t] || null;
}

/** Absolute URL Vite/Node can resolve for a badge asset. */
export function aiToolBadgeUrl(tool) {
  return aiToolBadge(tool)?.href || '';
}

/**
 * Corner badge HTML for graph avatars. Empty when tool is unknown.
 * @param {string|null|undefined} tool
 */
export function aiToolBadgeHTML(tool) {
  const meta = aiToolBadge(tool);
  if (!meta) return '';
  const tone = meta.tone === 'dark' ? ' dark' : '';
  const fit = meta.fit === 'contain' ? ' contain' : '';
  const esc = String(meta.href).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<span class="ai-badge${tone}${fit}" aria-hidden="true"><img src="${esc}" alt="" width="8" height="8" decoding="async" /></span>`;
}

/**
 * Inline mark for authorship pills (replaces sparkle/robot when known).
 * @param {string|null|undefined} tool
 */
export function aiToolPillIconHTML(tool) {
  const meta = aiToolBadge(tool);
  if (!meta) return '';
  const tone = meta.tone === 'dark' ? ' dark' : '';
  const fit = meta.fit === 'contain' ? ' contain' : '';
  const esc = String(meta.href).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<span class="ai-pill-icon${tone}${fit}" aria-hidden="true"><img src="${esc}" alt="" width="12" height="12" decoding="async" /></span>`;
}

/**
 * Settings Appearance legend: sample avatars + tool names.
 * @param {(name: string, cls?: string) => string} [iconFn]
 */
export function authorshipBadgeLegendHTML(iconFn) {
  const samples = AI_BADGE_TOOLS.map((tool, i) => {
    const letter = tool[0];
    const hue = (i * 47 + 210) % 360;
    return `<div class="ab-sample" title="Assisted by ${tool}">
      <span class="who-mark">
        <span class="avatar" style="--avatar-hue:${hue}">${letter}</span>
        ${aiToolBadgeHTML(tool)}
      </span>
      <span class="ab-name">${tool}</span>
    </div>`;
  }).join('');
  const human = `<div class="ab-sample" title="Human, no badge">
    <span class="who-mark"><span class="avatar" style="--avatar-hue:210">H</span></span>
    <span class="ab-name">Human</span>
  </div>`;
  const pill = iconFn
    ? `<span class="pill assisted" title="Assisted by Cursor">${aiToolPillIconHTML('Cursor') || iconFn('sparkle')}Cursor</span>`
    : '';
  return `<div class="authorship-preview" aria-hidden="true">
    <div class="ab-row">${samples}${human}</div>
    ${pill ? `<div class="ab-pill-row"><span class="ab-label">Lane tip</span>${pill}</div>` : ''}
  </div>`;
}

/**
 * Settings → Conventions: a checkbox per agent whose credit lines Remove strips.
 * keep: agents left unchecked. disabled: when AI co-author lines are set to Keep.
 */
export function stripCreditAgentsHTML(keep = [], disabled = false) {
  const off = disabled ? ' disabled' : '';
  const chips = STRIP_CREDIT_AGENTS.map((tool) => {
    const meta = aiToolBadge(tool);
    const href = String(meta?.href || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const name = String(tool).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const tone = meta?.tone === 'dark' ? ' dark' : '';
    const img = href ? `<img src="${href}" alt="" width="16" height="16" decoding="async" />` : '';
    const on = keep.includes(tool) ? '' : ' checked';
    return `<li><label class="conv-agent${tone}"><input type="checkbox" data-conv-strip="${name}"${on}${off} />${img}<span>${name}</span></label></li>`;
  }).join('');
  const all = STRIP_CREDIT_AGENTS.every((t) => !keep.includes(t)) ? ' checked' : '';
  return `<div class="list-row conv-agents"><div class="conv-agent-cover"><p>Remove strips credit lines from:</p><ul class="conv-agent-list"><li><label class="conv-agent"><input type="checkbox" data-conv-strip-all${all}${off} /><span>All</span></label></li>${chips}</ul><p class="conv-agent-also">Also lines that name GPT, OpenAI, or Anthropic, and Agent-Logs-Url session links.</p></div></div>`;
}

export { TOOL_URLS };
