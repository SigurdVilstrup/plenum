import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_BADGE_TOOLS, STRIP_CREDIT_AGENTS, STRIP_CREDIT_VENDORS, aiToolBadge, aiToolBadgeHTML, aiToolPillIconHTML, authorshipBadgeLegendHTML, stripCreditAgentsHTML } from './ai-tool-badge.js';

test('maps known tools', () => {
  for (const t of AI_BADGE_TOOLS) {
    assert.ok(aiToolBadge(t), t);
  }
  assert.equal(aiToolBadge('OpenAI'), null);
  assert.equal(aiToolBadge(null), null);
});

test('badge HTML for Cursor', () => {
  const html = aiToolBadgeHTML('Cursor');
  assert.match(html, /class="ai-badge"/);
  assert.match(html, /cursor/);
  assert.equal(aiToolBadgeHTML('UnknownTool'), '');
});

test('Copilot and ChatGPT use dark chips', () => {
  assert.match(aiToolBadgeHTML('Copilot'), /ai-badge dark/);
  assert.match(aiToolPillIconHTML('Copilot'), /ai-pill-icon dark/);
  assert.match(aiToolBadgeHTML('ChatGPT'), /ai-badge dark/);
});

test('pill icon for Muse', () => {
  const html = aiToolPillIconHTML('Muse');
  assert.match(html, /ai-pill-icon/);
  assert.match(html, /muse/);
});

test('Devin and Windsurf badges render', () => {
  assert.match(aiToolBadgeHTML('Devin'), /devin/);
  assert.match(aiToolBadgeHTML('Windsurf'), /windsurf/);
  assert.match(aiToolPillIconHTML('Aider'), /aider/);
});

test('settings legend lists known tools plus human', () => {
  const html = authorshipBadgeLegendHTML((n) => `[${n}]`);
  for (const t of AI_BADGE_TOOLS) assert.match(html, new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /Human/);
  assert.match(html, /authorship-preview/);
  assert.match(html, /pill assisted/);
});

test('conventions list names every agent whose credit lines can be stripped', () => {
  const html = stripCreditAgentsHTML();
  assert.match(html, /Remove strips credit lines from:/);
  assert.deepEqual(STRIP_CREDIT_AGENTS, AI_BADGE_TOOLS);
  for (const t of STRIP_CREDIT_AGENTS) {
    assert.match(html, new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.ok(aiToolBadge(t), t);
  }
  for (const v of STRIP_CREDIT_VENDORS) assert.match(html, new RegExp(v));
  assert.match(html, /\bGPT\b/);
  assert.match(html, /jules/);
  assert.match(html, /opencode/);
  assert.match(html, /coderabbit/);
  assert.match(html, /chatgpt/);
  assert.match(html, /conv-agent dark/);
  assert.match(html, /data-conv-strip-all checked/);
  const some = stripCreditAgentsHTML(['Claude'], true);
  assert.match(some, /data-conv-strip="Claude" disabled/);
  assert.match(some, /data-conv-strip="Cursor" checked disabled/);
  assert.doesNotMatch(some, /data-conv-strip-all checked/);
});
