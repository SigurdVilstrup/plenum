/* Live graph. Escapes all git-sourced strings before innerHTML. */

import { authorLabel } from './authorship-pill.js';
import { authorHue, authorInitial, gravatarUrl } from './author-avatar.js';
import { aiToolBadgeHTML } from './ai-tool-badge.js';
import { visibleRefs, defaultGraphRefPriority, maxRefsForWidth, isShortRef } from './graph-refs.js';
import { defaultGraphColumns, normalizeGraphColumns, visibleColumns } from './graph-columns-pref.js';

const maxRefsForWidthSafe = (w) => maxRefsForWidth(w);

const ROW = 30;
const COL_X0 = 14;
const COL_W = 24;
/** Default `--graph-svg-w` on `.graph`. Column is resizable; canvas grows without scaling lanes. */
export const GRAPH_SVG_W = 136;

/** Live Graph column width from CSS. */
export function graphSvgWidth(root) {
  if (!root || typeof getComputedStyle !== 'function') return GRAPH_SVG_W;
  const n = parseFloat(getComputedStyle(root).getPropertyValue('--graph-svg-w'));
  return Number.isFinite(n) && n >= 40 ? n : GRAPH_SVG_W;
}

const laneColor = (c) => `var(--lane-${c})`;
/** WIP node + stem: warning for dirty worktrees, danger when Protected is dirty. */
const wipStroke = (c) => (c?.danger
  ? 'color-mix(in srgb, var(--danger) 65%, var(--ink-muted))'
  : 'color-mix(in srgb, var(--warning) 65%, var(--ink-muted))');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const icon = (name, cls = '') => {
  const safe = String(name || 'circle-dashed').replace(/[^a-z0-9-]/g, '');
  return `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${safe}"></use></svg>`;
};

const COL_CLASS = {
  labels: 'labels',
  author: 'who',
  commit: 'msg',
  sha: 'sha',
  when: 'time',
};

const cell = (id, html, title = '') => {
  const cls = COL_CLASS[id];
  const classAttr = cls ? ` class="${cls}"` : '';
  const titleAttr = title ? ` title="${esc(title)}"` : '';
  return `<span data-col="${id}"${classAttr}${titleAttr}>${html}</span>`;
};

function rowCells(cols, cells, titles = {}) {
  return visibleColumns(cols).map((c) => cell(c.id, cells[c.id] ?? '', titles[c.id] || '')).join('');
}

const driftHTML = (r) => {
  const ahead = Number(r.driftAhead) || 0;
  const behind = Number(r.driftBehind) || 0;
  const unpushed = Number(r.driftUnpushed) || 0;
  const one = (n, name) => `<span class="ref-drift-n">${icon(name)}${n}</span>`;
  return (behind ? one(behind, 'arrow-down') : '') + (ahead ? one(ahead, 'arrow-up') : '')
    + (unpushed ? `<span class="ref-drift-n" title="${unpushed} commit${unpushed === 1 ? '' : 's'}, branch not on origin yet">${icon('cloud-arrow-up')}${unpushed}</span>` : '');
};

/** Branch/Tag cell: pills clip inside the column; +N popover stays outside the clip. */
const labelsCellHTML = (shownPillsHTML, overflowHTML = '') => (
  `<span class="labels-pills">${shownPillsHTML}</span>${overflowHTML}`
);

const refPill = (r, { current = false, readonly = false } = {}) => {
  const drifted = (Number(r.driftAhead) || 0) > 0 || (Number(r.driftBehind) || 0) > 0 || (Number(r.driftUnpushed) || 0) > 0;
  const bisect = r.bisect ? String(r.bisect) : '';
  const cls = [
    'ref',
    r.primary && 'primary',
    r.remote && 'remote',
    r.tag && 'tag',
    bisect && `bisect bisect-${bisect}`,
    r.worktree && 'worktree',
    current && 'current',
    drifted && 'drift',
    isShortRef(r) && 'ref-short',
  ].filter(Boolean).join(' ');
  const ic = bisect
    ? 'magnifying-glass'
    : current
      ? 'check-circle'
      : r.tag ? 'git-commit'
        : r.primary ? 'shield-check'
          : r.worktree ? 'tree-structure'
            : 'git-branch';
  const drift = driftHTML(r);
  const body = `${icon(ic)}<span class="ref-name">${esc(r.name)}</span>${drift ? `<span class="ref-drift">${drift}</span>` : ''}`;
  // Bisect marks are facts only (not interactive).
  if (bisect) {
    return `<span class="${cls}" title="Bisect ${esc(bisect)}">${body}</span>`;
  }
  // Tag pills: right-click Delete tag…
  if (r.tag) {
    if (readonly) return `<span class="${cls}" title="${esc(r.name)}">${body}</span>`;
    return `<button type="button" class="${cls}" data-tag-name="${esc(r.name)}" title="${esc(r.name)} · Right-click to delete">${body}</button>`;
  }
  if (readonly) {
    return `<span class="${cls}" title="${esc(r.name)}${esc(drift)}">${body}</span>`;
  }
  const title = current
    ? `${esc(r.name)}${esc(drift)} · checked out here`
    : drifted
      ? `${esc(r.name)}${esc(drift)} · vs tracking remote`
      : `${esc(r.name)} · Right-click to checkout, or open as lane`;
  return `<button type="button" class="${cls}" data-branch-name="${esc(r.name)}" title="${title}">${body}</button>`;
};

/**
 * Graph column per row. WIP rows carry the board lane index in `lane`, so place them:
 * on the parent's column when nothing above the parent uses it (work on top of a tip
 * continues straight up), else the first column free from the top down to the parent.
 */
export function graphColumns(commits) {
  const index = new Map(commits.map((c, i) => [c.id, i]));
  // Edges run on the child's column, so a column is clear above row `to` iff no commit there sits on it.
  const busy = (col, to) => commits.some((c, i) => !c.isWIP && i <= to && c.lane === col);
  return commits.map((c) => {
    if (!c.isWIP) return c.lane;
    const p = index.get(c.parents[0]);
    if (p == null) return c.lane;
    const want = commits[p].lane;
    if (!busy(want, p - 1)) return want;
    let col = 0;
    while (busy(col, p)) col++;
    return col;
  });
}

/** Uniform row centers - no day-divider gaps. */
export function layoutGraphRows(commits) {
  const rows = commits.map((_, i) => ({ cy: i * ROW + ROW / 2 }));
  return { rows, height: Math.max(ROW, commits.length * ROW) };
}

/** True when `commit` is the checked-out HEAD of the selected lane. */
const isCurrentCommit = (commit, { currentHead = null, currentBranch = null } = {}) => {
  if (!commit || commit.isWIP) return false;
  if (currentHead) return commit.id === currentHead;
  return Boolean(
    currentBranch
    && (commit.refs || []).some((r) => !r.tag && !r.remote && r.name === currentBranch),
  );
};

/** Emit SVG ref-stub only when Branch/Tag sits directly before Graph. */
const hasAdjacentRefStub = (cols) => {
  const vis = visibleColumns(cols);
  const labelsIdx = vis.findIndex((c) => c.id === 'labels');
  const graphIdx = vis.findIndex((c) => c.id === 'graph');
  return labelsIdx !== -1 && graphIdx === labelsIdx + 1;
};

const refStubSvg = (cx, cy, { isCurrent = false, dim = '' } = {}) => (
  isCurrent
    ? `<path class="edge ref-stub current-tip" d="M0 ${cy} H${cx}" stroke="var(--primary)" stroke-width="2"/>`
    : `<path class="edge ref-stub${dim}" d="M0 ${cy} H${cx}" stroke="var(--hairline-strong)" stroke-width="1"/>`
);

const currentTargetNodeSvg = (cx, cy) => (
  `<circle class="node tip-ring" cx="${cx}" cy="${cy}" r="8" fill="var(--canvas)" stroke="var(--primary)" stroke-opacity="0.55" stroke-width="1.5"/>`
  + `<circle class="node tip current-tip" cx="${cx}" cy="${cy}" r="5.5" fill="var(--primary)" stroke="var(--canvas)" stroke-width="1.5"/>`
);

function buildGraphSvgParts({
  commits,
  gcol,
  layout,
  width,
  svgH,
  showSvg,
  showRefStub,
  selectedLane,
  currentHead,
  currentBranch,
  historyHasMore,
  tips,
}) {
  let edges = '';
  let nodes = '';
  if (!showSvg) return { edges, nodes, width, svgH };
  const index = new Map(commits.map((c, i) => [c.id, i]));
  const x = (lane) => COL_X0 + Math.min(lane, 4) * COL_W;
  const y = (i) => layout[i].cy;

  commits.forEach((c, i) => {
    c.parents.forEach((pid) => {
      const p = index.get(pid);
      const dash = c.isWIP || c.unpushed ? ' stroke-dasharray="3 3"' : '';
      if (p == null) {
        const dim = c.lane !== selectedLane ? ' dim' : '';
        // WIP must never float: HEAD can sit outside the painted window.
        if (c.isWIP) {
          const stemTo = historyHasMore ? svgH : y(i) + ROW;
          edges += `<path class="edge${dim}" d="M${x(gcol[i])} ${y(i)} V${stemTo}" stroke="${wipStroke(c)}"${dash}/>`;
          return;
        }
        if (!historyHasMore) return;
        // Continue past the last painted tip so load-older doesn't look cut off.
        edges += `<path class="edge${dim}" d="M${x(gcol[i])} ${y(i)} V${svgH}" stroke="${laneColor(c.lane)}"/>`;
        return;
      }
      const parent = commits[p];
      const dim = c.lane !== selectedLane && parent.lane !== selectedLane ? ' dim' : '';
      const color = c.isWIP
        ? wipStroke(c)
        : laneColor(c.lane === 0 && parent.lane !== 0 ? parent.lane : c.lane);
      const cx = x(gcol[i]);
      const px = x(gcol[p]);
      let d;
      if (cx === px) {
        d = `M${cx} ${y(i)} V${y(p)}`;
      } else {
        const yTurn = y(p) - ROW;
        d = `M${cx} ${y(i)} V${yTurn} C${cx} ${yTurn + ROW * 0.6}, ${px} ${y(p) - ROW * 0.6}, ${px} ${y(p)}`;
      }
      edges += `<path class="edge${dim}" d="${d}" stroke="${color}"${dash}/>`;
    });
  });

  commits.forEach((c, i) => {
    const cx = x(gcol[i]);
    const cy = y(i);
    const isCur = isCurrentCommit(c, { currentHead, currentBranch });
    const dim = !isCur && c.lane !== selectedLane ? ' dim' : '';
    // #178 short stub from the labels column edge into the commit node when refs exist.
    if (showRefStub && !c.isWIP && (c.refs || []).length) {
      edges += refStubSvg(cx, cy, { isCurrent: isCur, dim });
    }
    if (c.isWIP) {
      nodes += `<circle class="node wip${dim}" cx="${cx}" cy="${cy}" r="5" fill="var(--canvas)" stroke="${wipStroke(c)}" stroke-width="1.5" stroke-dasharray="2.5 2"/>`;
    } else if (isCur) {
      nodes += currentTargetNodeSvg(cx, cy);
    } else if (c.isMerge) {
      nodes += `<circle class="node${dim}" cx="${cx}" cy="${cy}" r="4" fill="var(--canvas)" stroke="${laneColor(c.lane)}" stroke-width="1.5"/>`;
    } else if (c.unpushed && !tips.has(c.id)) {
      // Not on origin yet: hollow ring, dashed edge below (see edges).
      nodes += `<circle class="node unpushed${dim}" cx="${cx}" cy="${cy}" r="3.5" fill="var(--canvas)" stroke="${laneColor(c.lane)}" stroke-width="1.5"/>`;
    } else if (tips.has(c.id)) {
      nodes += `<circle class="node tip${dim}" cx="${cx}" cy="${cy}" r="5.5" fill="${laneColor(c.lane)}" stroke="var(--canvas)" stroke-width="1.5"/>`;
    } else {
      nodes += `<circle class="node${dim}" cx="${cx}" cy="${cy}" r="3.5" fill="${laneColor(c.lane)}"/>`;
    }
  });

  return { edges, nodes, width, svgH };
}

function buildCommitLabelsHTML(c, refOpts) {
  const list = c.refs || [];
  if (!list.length) return labelsCellHTML('', '');
  const { shown, overflow, ranked } = visibleRefs(list, refOpts);
  const hidden = overflow ? ranked.filter((r) => !shown.includes(r)) : [];
  const pillOpts = (r) => ({
    current: !!refOpts.currentBranch && !r.tag && !r.remote && r.name === refOpts.currentBranch,
  });
  const overflowHTML = overflow
    ? `<span class="ref-more">
        <span class="ref overflow" aria-label="${overflow} more refs">+${overflow}</span>
        <span class="ref-more-pop" role="menu"><span class="ref-more-pop-inner">${hidden.map((r) => refPill(r, pillOpts(r))).join('')}</span></span>
      </span>`
    : '';
  // Pills clip inside Branch/Tag; +N popover sits outside the clip so it can open.
  return labelsCellHTML(shown.map((r) => refPill(r, pillOpts(r))).join(''), overflowHTML);
}

function buildWipRowHTML(c, { cols, selectedLane, selectedCommit }) {
  const sel = c.lane === selectedLane ? ' selected-lane' : ' dim';
  const on = selectedCommit === `wip-${c.lane}` ? ' active-commit' : '';
  const laneStyle = ` style="--row-lane: ${laneColor(c.lane)}"`;
  const n = Number(c.dirtyCount) || 0;
  const files = `${n} file${n === 1 ? '' : 's'}`;
  const laneLabel = c.laneName || `lane ${c.lane}`;
  const msg = `<span class="wip-compose">
          <input class="wip-msg" type="text" data-wip-msg="${c.lane}" placeholder="Work In Progress" aria-label="Commit message for ${esc(laneLabel)}" autocomplete="off" spellcheck="true" />
          <span class="wip-files" title="${esc(files)}">${icon('pencil-simple', 'sm')}<span class="wip-count mono">${esc(String(n))}</span></span>
        </span>`;
  return `<div class="row wip${c.danger ? ' danger' : ''}${sel}${on}"${laneStyle} role="button" tabindex="0" data-wip-lane="${c.lane}" title="Review uncommitted changes${c.danger ? '' : ` · ${esc(laneLabel)}`}">${rowCells(cols, {
    labels: '',
    graph: '',
    author: icon('circle-dashed', 'wip-mark'),
    commit: msg,
    sha: '',
    when: 'now',
  }, { author: 'Uncommitted changes' })}</div>`;
}

export function renderGraph(root, {
  commits,
  selectedLane = 0,
  selectedCommit = null,
  currentBranch = null,
  currentHead = null,
  upstream = null,
  upstreamAhead = 0,
  upstreamBehind = 0,
  unpushed: noRemote = 0,
  refPriority = null,
  labelsWidth = 0,
  gravatar = true,
  columns = null,
  historyHasMore = false,
} = {}) {
  const rowsEl = root.querySelector('.rows');
  const scrollTop = rowsEl.scrollTop;
  const cols = normalizeGraphColumns(columns ?? defaultGraphColumns());
  const showSvg = visibleColumns(cols).some((c) => c.id === 'graph');
  const showRefStub = showSvg && hasAdjacentRefStub(cols);
  // Canvas matches column width; lane x stays absolute (wider = slack, never scale).
  const width = graphSvgWidth(root);
  const gcol = graphColumns(commits);
  const { rows: layout, height } = layoutGraphRows(commits);
  const tips = new Set(commits.filter((c) => (c.isTip || c.refs?.some((r) => !r.tag))).map((c) => c.id));
  // Extra canvas only while older commits can still load — a dangling stem at the
  // true end of history looked like a broken infinite scroll.
  const svgH = historyHasMore ? height + ROW : height;

  const { edges, nodes } = buildGraphSvgParts({
    commits,
    gcol,
    layout,
    width,
    svgH,
    showSvg,
    showRefStub,
    selectedLane,
    currentHead,
    currentBranch,
    historyHasMore,
    tips,
  });

  const svg = showSvg
    ? `<svg width="${width}" height="${svgH}" viewBox="0 0 ${width} ${svgH}" preserveAspectRatio="xMinYMin meet" aria-hidden="true">
    <g fill="none" stroke-width="1.5" stroke-linecap="round">${edges}</g>
    <g>${nodes}</g>
  </svg>`
    : '';

  const refOpts = {
    currentBranch,
    upstream,
    upstreamAhead,
    upstreamBehind,
    unpushed: noRemote,
    priority: refPriority || defaultGraphRefPriority(),
    labelsWidth,
    max: maxRefsForWidthSafe(labelsWidth),
  };

  const parts = [];
  commits.forEach((c) => {
    if (c.isWIP) {
      parts.push(buildWipRowHTML(c, { cols, selectedLane, selectedCommit }));
      return;
    }
    const sel = c.lane === selectedLane ? ' selected-lane' : ' dim';
    const refs = buildCommitLabelsHTML(c, refOpts);
    const tip = tips.has(c.id);
    const kind = authorLabel[c.kind] ? c.kind : 'human';
    const whoName = c.author && c.email
      ? `${c.author} <${c.email}>`
      : (c.author || c.email || '');
    const whoTitle = [whoName, tip && (c.tool || authorLabel[kind])].filter(Boolean).join(' · ');
    const hue = authorHue(c.email || c.author);
    const face = gravatar ? gravatarUrl(c.avatarHash) : '';
    const img = face
      ? `<img src="${esc(face)}" alt="" width="18" height="18" decoding="async" referrerpolicy="no-referrer" />`
      : '';
    const badge = kind !== 'human' ? aiToolBadgeHTML(c.tool) : '';
    const who = `<span class="who-mark" aria-hidden="true"><span class="avatar" style="--avatar-hue:${hue}">${img}${esc(authorInitial(c.author))}</span>${badge}</span>`;
    const sha = esc(String(c.id || '').slice(0, 7));
    const on = selectedCommit === c.id ? ' active-commit' : '';
    const isCur = isCurrentCommit(c, { currentHead, currentBranch });
    const curCls = isCur ? ' current-tip' : '';
    const unpushed = c.unpushed ? ' unpushed' : '';
    const laneStyle = on ? ` style="--row-lane: ${laneColor(c.lane)}"` : '';
    const whenTitle = c.at
      ? `${new Date(c.at * 1000).toISOString()}${c.unpushed ? ' · not on remote' : ''} · Show commit changes`
      : (c.unpushed ? 'Not on remote · Show commit changes' : 'Show commit changes');
    const refsAttr = c.refs?.length ? ' data-has-refs="1"' : '';
    // Keep author tooltip on `.who` only - a title on the row steals hover from the avatar.
    // Refs: clipped pills + optional +N (hover menu of the rest).
    parts.push(`<div class="row clickable${sel}${on}${curCls}${unpushed}"${laneStyle} role="button" tabindex="0" data-commit="${esc(c.id)}"${refsAttr}>${rowCells(cols, {
      labels: refs,
      graph: '',
      author: who,
      commit: `<span class="text">${esc(c.subject)}</span>`,
      sha,
      when: esc(c.when),
    }, {
      author: whoTitle,
      commit: whenTitle,
      sha: whenTitle,
      when: whenTitle,
    })}</div>`);
  });

  rowsEl.innerHTML = svg + parts.join('');
  if (rowsEl.dataset) {
    rowsEl.dataset.colsSig = visibleColumns(cols).map((c) => c.id).join(',');
    rowsEl.dataset.labelsWidth = String(labelsWidth);
    rowsEl.dataset.gravatar = gravatar ? '1' : '0';
    rowsEl.dataset.historyHasMore = historyHasMore ? '1' : '0';
  }
  // CSP blocks inline onerror; bind after paint. Cached 404s may already be complete.
  rowsEl.querySelectorAll('.avatar img').forEach((img) => {
    const drop = () => img.remove();
    img.addEventListener('error', drop);
    if (img.complete && !img.naturalWidth) drop();
  });
  rowsEl.scrollTop = scrollTop;
}

/**
 * In-place fast-path update when switching lanes/selection on an already-rendered commit list.
 * Keeps unchanged `.row[data-commit]` DOM nodes, decoded avatar `<img>` elements, and the
 * `load-older` sentinel intact. Returns `{ patched: boolean, wipChanged: boolean }`.
 */
export function patchGraphLaneSelection(root, {
  commits = [],
  selectedLane = 0,
  selectedCommit = null,
  currentBranch = null,
  currentHead = null,
  upstream = null,
  upstreamAhead = 0,
  upstreamBehind = 0,
  unpushed: noRemote = 0,
  refPriority = null,
  labelsWidth = 0,
  gravatar = true,
  columns = null,
  historyHasMore = false,
} = {}) {
  const rowsEl = root?.querySelector?.('.rows');
  if (!rowsEl || typeof rowsEl.querySelectorAll !== 'function') return { patched: false, wipChanged: false };
  const cols = normalizeGraphColumns(columns ?? defaultGraphColumns());
  const colsSig = visibleColumns(cols).map((c) => c.id).join(',');
  if (rowsEl.dataset) {
    if (rowsEl.dataset.colsSig && rowsEl.dataset.colsSig !== colsSig) return { patched: false, wipChanged: false };
    if (rowsEl.dataset.labelsWidth && rowsEl.dataset.labelsWidth !== String(labelsWidth)) return { patched: false, wipChanged: false };
    if (rowsEl.dataset.gravatar && rowsEl.dataset.gravatar !== (gravatar ? '1' : '0')) return { patched: false, wipChanged: false };
    if (rowsEl.dataset.historyHasMore && rowsEl.dataset.historyHasMore !== (historyHasMore ? '1' : '0')) return { patched: false, wipChanged: false };
  }
  const wipCommits = commits.filter((c) => c.isWIP);
  if (wipCommits.length > 1 || (wipCommits.length === 1 && !commits[0]?.isWIP)) {
    return { patched: false, wipChanged: false };
  }
  const nonWip = commits.filter((c) => !c.isWIP);
  const existingCommitRows = [...rowsEl.querySelectorAll('.row[data-commit]')];
  if (existingCommitRows.length !== nonWip.length) return { patched: false, wipChanged: false };
  for (let i = 0; i < nonWip.length; i += 1) {
    if (existingCommitRows[i].dataset?.commit !== nonWip[i].id) return { patched: false, wipChanged: false };
  }
  const showSvg = visibleColumns(cols).some((c) => c.id === 'graph');
  const existingSvg = rowsEl.querySelector(':scope > svg');
  if (Boolean(existingSvg) !== showSvg) return { patched: false, wipChanged: false };
  if (showSvg && (!existingSvg.children || existingSvg.children.length < 2)) return { patched: false, wipChanged: false };

  const showRefStub = showSvg && hasAdjacentRefStub(cols);
  const width = graphSvgWidth(root);
  const gcol = graphColumns(commits);
  const { rows: layout, height } = layoutGraphRows(commits);
  const tips = new Set(commits.filter((c) => (c.isTip || c.refs?.some((r) => !r.tag))).map((c) => c.id));
  const svgH = historyHasMore ? height + ROW : height;

  if (showSvg && existingSvg) {
    const { edges, nodes } = buildGraphSvgParts({
      commits,
      gcol,
      layout,
      width,
      svgH,
      showSvg,
      showRefStub,
      selectedLane,
      currentHead,
      currentBranch,
      historyHasMore,
      tips,
    });
    existingSvg.setAttribute('width', String(width));
    existingSvg.setAttribute('height', String(svgH));
    existingSvg.setAttribute('viewBox', `0 0 ${width} ${svgH}`);
    existingSvg.children[0].innerHTML = edges;
    existingSvg.children[1].innerHTML = nodes;
  }

  let wipChanged = false;
  const wantWip = commits[0]?.isWIP ? commits[0] : null;
  const existingWip = rowsEl.querySelector('.row.wip');
  if (!wantWip && existingWip) {
    existingWip.remove();
    wipChanged = true;
  } else if (wantWip) {
    const wipHTML = buildWipRowHTML(wantWip, { cols, selectedLane, selectedCommit });
    if (existingWip && existingWip.dataset?.wipLane === String(wantWip.lane)) {
      const sel = wantWip.lane === selectedLane;
      const on = selectedCommit === `wip-${wantWip.lane}`;
      existingWip.classList.toggle('danger', Boolean(wantWip.danger));
      existingWip.classList.toggle('selected-lane', sel);
      existingWip.classList.toggle('dim', !sel);
      existingWip.classList.toggle('active-commit', on);
      existingWip.style?.setProperty?.('--row-lane', laneColor(wantWip.lane));
      const n = Number(wantWip.dirtyCount) || 0;
      const filesLabel = `${n} file${n === 1 ? '' : 's'}`;
      const countEl = existingWip.querySelector('.wip-count');
      if (countEl) countEl.textContent = String(n);
      const filesEl = existingWip.querySelector('.wip-files');
      if (filesEl) filesEl.setAttribute?.('title', filesLabel);
    } else {
      if (existingWip) existingWip.remove();
      if (existingSvg) existingSvg.insertAdjacentHTML('afterend', wipHTML);
      else rowsEl.insertAdjacentHTML('afterbegin', wipHTML);
      wipChanged = true;
    }
  }

  const refOpts = {
    currentBranch,
    upstream,
    upstreamAhead,
    upstreamBehind,
    unpushed: noRemote,
    priority: refPriority || defaultGraphRefPriority(),
    labelsWidth,
    max: maxRefsForWidthSafe(labelsWidth),
  };

  for (let i = 0; i < nonWip.length; i += 1) {
    const c = nonWip[i];
    const row = existingCommitRows[i];
    const isSel = c.lane === selectedLane;
    const on = selectedCommit === c.id;
    const isCur = isCurrentCommit(c, { currentHead, currentBranch });
    row.classList.toggle('selected-lane', isSel);
    row.classList.toggle('dim', !isSel);
    row.classList.toggle('active-commit', on);
    row.classList.toggle('current-tip', isCur);
    row.classList.toggle('unpushed', Boolean(c.unpushed));
    if (on) row.style?.setProperty?.('--row-lane', laneColor(c.lane));
    else row.style?.removeProperty?.('--row-lane');

    if ((c.refs && c.refs.length) || row.dataset?.hasRefs === '1') {
      const labelsEl = row.querySelector('[data-col="labels"]');
      if (labelsEl) {
        const nextHTML = buildCommitLabelsHTML(c, refOpts);
        if (labelsEl.dataset?.refHtml !== nextHTML) {
          labelsEl.innerHTML = nextHTML;
          if (labelsEl.dataset) labelsEl.dataset.refHtml = nextHTML;
        }
        if (row.dataset) row.dataset.hasRefs = c.refs?.length ? '1' : '';
      }
    }
    const whenEl = row.querySelector('[data-col="when"]');
    if (whenEl) {
      const nextWhen = String(c.when ?? '');
      if (whenEl.textContent !== nextWhen) whenEl.textContent = nextWhen;
      const whenTitle = c.at
        ? `${new Date(c.at * 1000).toISOString()}${c.unpushed ? ' · not on remote' : ''} · Show commit changes`
        : (c.unpushed ? 'Not on remote · Show commit changes' : 'Show commit changes');
      if (whenEl.getAttribute?.('title') !== whenTitle) whenEl.setAttribute?.('title', whenTitle);
    }
  }

  return { patched: true, wipChanged };
}

/**
 * Linear history (branch overview): same Branch/Tag · Author · Commit · SHA · When
 * chrome as the board graph, with a slim single-lane spine instead of multi-lane SVG.
 */
export function renderLinearHistory(root, {
  commits = [],
  selectedCommit = null,
  currentBranch = null,
  currentHead = null,
  refPriority = null,
  labelsWidth = 0,
  gravatar = true,
  columns = null,
} = {}) {
  const rowsEl = root.querySelector('.rows') || root;
  const cols = normalizeGraphColumns(columns ?? defaultGraphColumns());
  const showSvg = visibleColumns(cols).some((c) => c.id === 'graph');
  const showRefStub = showSvg && hasAdjacentRefStub(cols);
  const width = 28;
  const { rows: layout, height } = layoutGraphRows(commits);
  const y = (i) => layout[i].cy;
  const cx = 14;
  const color = 'var(--lane-0, var(--primary))';
  let edges = '';
  let nodes = '';
  if (showSvg) {
    commits.forEach((c, i) => {
      const isCur = isCurrentCommit(c, { currentHead, currentBranch });
      if (i < commits.length - 1) {
        edges += `<path class="edge" d="M${cx} ${y(i)} V${y(i + 1)}" stroke="${color}"/>`;
      } else {
        edges += `<path class="edge" d="M${cx} ${y(i)} V${height + ROW}" stroke="${color}"/>`;
      }
      if (showRefStub && (c.refs || []).length) {
        edges += refStubSvg(cx, y(i), { isCurrent: isCur });
      }
      if (isCur) {
        nodes += currentTargetNodeSvg(cx, y(i));
      } else if (i === 0) {
        nodes += `<circle class="node tip" cx="${cx}" cy="${y(i)}" r="5.5" fill="${color}" stroke="var(--canvas)" stroke-width="1.5"/>`;
      } else {
        nodes += `<circle class="node" cx="${cx}" cy="${y(i)}" r="3.5" fill="${color}"/>`;
      }
    });
  }
  const svg = showSvg && commits.length
    ? `<svg width="${width}" height="${height + ROW}" viewBox="0 0 ${width} ${height + ROW}" preserveAspectRatio="xMinYMin meet" aria-hidden="true">
    <g fill="none" stroke-width="1.5" stroke-linecap="round">${edges}</g>
    <g>${nodes}</g>
  </svg>`
    : '';

  const tips = new Set(commits.filter((c) => c.isTip || c.refs?.some((r) => !r.tag)).map((c) => c.id));
  const parts = commits.map((c) => {
    const list = c.refs || [];
    const { shown, overflow, ranked } = visibleRefs(list, {
      currentBranch,
      priority: refPriority || defaultGraphRefPriority(),
      labelsWidth,
      max: maxRefsForWidthSafe(labelsWidth),
    });
    const hidden = overflow ? ranked.filter((r) => !shown.includes(r)) : [];
    const pillOpts = (r) => ({
      current: !!currentBranch && !r.tag && !r.remote && r.name === currentBranch,
      readonly: true,
    });
    const overflowHTML = overflow
      ? `<span class="ref-more">
          <span class="ref overflow" aria-label="${overflow} more refs">+${overflow}</span>
          <span class="ref-more-pop" role="menu"><span class="ref-more-pop-inner">${hidden.map((r) => refPill(r, pillOpts(r))).join('')}</span></span>
        </span>`
      : '';
    const refs = labelsCellHTML(shown.map((r) => refPill(r, pillOpts(r))).join(''), overflowHTML);
    const tip = tips.has(c.id);
    const kind = authorLabel[c.kind] ? c.kind : 'human';
    const whoName = c.author && c.email
      ? `${c.author} <${c.email}>`
      : (c.author || c.email || '');
    const whoTitle = [whoName, tip && (c.tool || authorLabel[kind])].filter(Boolean).join(' · ');
    const hue = authorHue(c.email || c.author);
    const face = gravatar ? gravatarUrl(c.avatarHash) : '';
    const img = face
      ? `<img src="${esc(face)}" alt="" width="18" height="18" decoding="async" referrerpolicy="no-referrer" />`
      : '';
    const badge = kind !== 'human' ? aiToolBadgeHTML(c.tool) : '';
    const who = `<span class="who-mark" aria-hidden="true"><span class="avatar" style="--avatar-hue:${hue}">${img}${esc(authorInitial(c.author))}</span>${badge}</span>`;
    const sha = esc(String(c.id || '').slice(0, 7));
    const on = selectedCommit === c.id ? ' active-commit' : '';
    const isCur = isCurrentCommit(c, { currentHead, currentBranch });
    const curCls = isCur ? ' current-tip' : '';
    const laneStyle = on ? ` style="--row-lane: ${color}"` : '';
    const whenTitle = c.at
      ? `${new Date(c.at * 1000).toISOString()} · Show commit on board`
      : 'Show commit on board';
    return `<div class="row clickable selected-lane${on}${curCls}"${laneStyle} role="button" tabindex="0" data-overview-commit="${esc(c.id)}">${rowCells(cols, {
      labels: refs,
      graph: '',
      author: who,
      commit: `<span class="text">${esc(c.subject)}</span>`,
      sha,
      when: esc(c.when),
    }, {
      author: whoTitle,
      commit: whenTitle,
      sha: whenTitle,
      when: whenTitle,
    })}</div>`;
  });

  rowsEl.innerHTML = svg + parts.join('');
  rowsEl.querySelectorAll('.avatar img').forEach((img) => {
    const drop = () => img.remove();
    img.addEventListener('error', drop);
    if (img.complete && !img.naturalWidth) drop();
  });
}
