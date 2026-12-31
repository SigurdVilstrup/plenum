import './lib/icons.js';
import { renderGraph, renderLinearHistory, patchGraphLaneSelection } from './lib/graph-live.js';
import { authorshipBadgeLegendHTML, aiToolPillIconHTML, stripCreditAgentsHTML } from './lib/ai-tool-badge.js';
import {
  shouldFreeze,
  evictOldest,
  markFrozen,
  WARM_MAX,
  WARM_REFRESH_MS,
  emptyViewChrome,
  captureViewChrome,
  applyChromeToEntry,
  boardsEqual,
} from './lib/warm-tabs.js';
import {
  asLaneViewsMap,
  captureLaneView,
  emptyLaneView,
  switchLaneView,
  syncSelectedIntoLaneViews,
  laneCommitDraft,
  setLaneCommitDraft,
  putLaneView,
} from './lib/lane-views.js';
import {
  HISTORY_PAGE,
  HISTORY_HARD_CAP,
  nextHistoryLimit,
  canAutoLoadOlder,
  shouldShowLoadOlderControl,
} from './lib/load-older.js';
import { renderDiffBody, renderHistoryList, renderBlameBody } from './lib/file-pane.js';
import {
  canStylePreview,
  previewKindFromPath,
  previewMediaUrl,
  renderMarkdown,
  rewriteHtmlAssets,
  renderFacts,
  renderMediaPreview,
  renderCsv,
  renderPdfPreview,
  renderMermaidPreview,
} from './lib/file-preview.js';
import { paintMermaid, refreshMermaidTheme } from './lib/mermaid-preview.js';
import { groupBranchesByPrefix } from './lib/branch-folders.js';
import { mountFirstRun } from './lib/first-run-ui.js';
import { createLaneTerm } from './lib/lane-term.js';
import { createSnapMark } from './lib/snap-mark.js';
import { deriveMarkStops } from './lib/mark-colors.js';
import { cloneTarget, parentDir, repoNameFromUrl } from './lib/clone-dir.js';
import { remoteCommitUrl, remoteBranchUrl, remotePrUrl } from './lib/remote-urls.js';
import { noteLaunch, pickNudge, markShown } from './lib/nudge.js';
import { bindLayoutResizers } from './lib/layout-widths.js';
import {
  SECTION_HEIGHT_DEFAULTS,
  layoutPanelSections,
  measureOpenBodyBudget,
  openSectionKeys,
  readSectionHeights,
  sectionHeightDefaults,
  resizeSectionHeights,
  writeSectionHeights,
} from './lib/section-heights.js';
import {
  readWipSectionHeights,
  writeWipSectionHeights,
  clampWipSectionHeight,
  WIP_SECTION_HEIGHT_MIN,
} from './lib/wip-section-heights.js';
import { enhanceSelects, closeSelectMenus, placeCtxMenu } from './lib/select.js';
import {
  applyGraphColumnLayout,
  defaultGraphColumns,
  GRAPH_COLUMN_META,
  headersMatchColumns,
  moveColumn,
  normalizeGraphColumns,
  setColumnOn,
} from './lib/graph-columns-pref.js';
import {
  defaultLaneRunStrip,
  LANE_RUN_STRIP_META,
  laneRunStripOn,
  normalizeLaneRunStrip,
  setLaneRunStripOn,
} from './lib/lane-run-strip-pref.js';
import {
  defaultGraphRefPriority,
  GRAPH_REF_PRIORITY_LABELS,
  moveGraphRefPriority,
  normalizeGraphRefPriority,
} from './lib/graph-refs.js';
import {
  planCleanup,
  resolveCleanupCandidate,
  orderCleanupActions,
} from './lib/cleanup.js';
import { actionsFor, tomorrowAt9 } from './lib/lane-reminders.js';
import { protectedRowSubtitle, laneRunState, infraRunState } from './lib/protected-row.js';
import { projectMapModel, mergeRepoHistories } from './lib/project-map.js';
import { halfState, planLaneSync } from './lib/lane-sync.js';
import {
  RESOURCE_ICONS, resourceIcon, resourcesToDraft, draftToResources, draftResourceProblems, resourceGraphSvg, renameResource,
} from './lib/lane-resources.js';
import {
  defaultSelection, suggestedSelection, selectionProblem, guideRows, planPreview, planNote, resourceSetParts, resourceSetLabel,
  suggestOffer, suggestHint,
} from './lib/start-guide.js';
import {
  firstLine,
  reconcileProgressModel,
  reconcileSettledNotice,
  laneNotices,
  createRefreshCoalescer,
} from './lib/reconcile-ui.js';
import {
  createBoardSeqGuard,
  createWipQueueManager,
  mergeTieredBoard,
  dirtyIsStaged,
  dirtyIsUnstaged,
} from './lib/wip-queue.js';
import {
  buildUsageViewModel,
  formatBytes,
  laneUsageFor,
  usageTotalSummary,
} from './lib/resource-usage.js';
import { followWipChangesToLane } from './lib/changes-follow-lane.js';
import { splitPath, uncommittableReason, deriveCommitFacts, wipChecks } from './lib/changes-panel.js';
import { whoMarkHTML, dropBrokenAvatars } from './lib/author-avatar.js';

const api = window.plenum;
const isMac = api?.isMac ?? (api?.platform === 'darwin');
const isWindows = api?.isWindows ?? (api?.platform === 'win32');
const MOD = isMac ? '⌘' : 'Ctrl+';
const REVEAL_LABEL = isMac ? 'Reveal in Finder' : (isWindows ? 'Show in Explorer' : 'Show in folder');
const MACHINE = isMac ? 'this Mac' : (isWindows ? 'this PC' : 'this computer');
try {
  document.documentElement.dataset.platform = api?.platform || (isMac ? 'darwin' : (isWindows ? 'win32' : 'other'));
  if (!isMac) {
    for (const el of document.querySelectorAll('kbd.mod-p')) el.textContent = 'Ctrl+P';
  }
} catch { /* ignore */ }

const icon = (n, c = '') => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon ${c}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${n}`);
  svg.appendChild(use);
  return svg;
};
const iconHTML = (n, c = '') => {
  // Trusted static icon names only - never pass user input as n.
  const safe = String(n).replace(/[^a-z0-9-]/g, '');
  return `<svg class="icon ${c}" aria-hidden="true"><use href="#i-${safe}"></use></svg>`;
};

const TAB_ICONS = [
  'folder-simple', 'tree-structure', 'git-branch', 'git-commit',
  'sparkle', 'robot', 'shield-check', 'files', 'flask', 'database',
  'gear-six', 'command', 'stack',
];

const pathCache = new Map();
async function prettyPath(p) {
  if (!p) return '';
  if (pathCache.has(p)) return pathCache.get(p);
  try {
    const d = await invoke('os.displayPath', p);
    pathCache.set(p, d);
    return d;
  } catch { return p; }
}

const state = {
  store: { tabs: [], activeId: null },
  // Transient New Tab: lives only in the strip (never in tabs.json) next to repo tabs.
  newTab: false,
  newTabActive: false,
  board: null,
  selectedLane: 0,
  laneSuggest: null,
  loading: false,
  loadingSoft: false,
  loadError: null,
  enteringLanes: new Set(),
  flashMarks: new Set(),
  busy: false,
  /** @type {Map<string, { act?: string }>} in-flight git/lane ops keyed by tab id */
  opsByTab: new Map(),
  pendingFinishByTab: new Map(),
  conflictRoot: null,
  branchesOpen: true,
  /** Remotes fold-out - collapsed by default; locals are the active work. */
  remotesOpen: false,
  /** Lanes open by default; Worktrees stay collapsed until needed. */
  lanesOpen: true,
  worktreesOpen: false,
  /** Session expand/collapse for branch path folders (#21). */
  collapsedBranchFolders: new Set(),
  /** Remote path folders start collapsed (#62); keys here are the ones the user opened. */
  openRemoteFolders: new Set(),
  changes: null, // { kind:'wip', laneIndex } | { kind:'commit', sha }
  runLog: null, // { laneIndex } | null — bottom drawer; independent of changes
  branchFilter: '', // #69 panel filter across lanes, worktrees, local + remote
  filePane: null, // { sha, path, mode: 'diff'|'preview'|'blame'|'history', view?: 'source'|'preview' } | null
  collapsedDirs: new Set(),
  changesPaintKey: '',
  changesTreePaintKey: '',
  changesCache: null,
  commitDraft: '',
  /** @type {Map<number, { changes: object|null, filePane: object|null, collapsedDirs: string[], commitDraft: string }>} */
  laneViews: new Map(),
  selectedWipEntries: new Map(),
  wipSelectionAnchor: new Map(),
  warmTabs: new Map(),
  prefs: {},
  identity: null,
  accounts: null,
  secrets: { root: null, loading: false, data: null, error: null, editingKey: null },
  /** Plenum account: sign-in form + loaded Vault and Skills module status. */
  team: { status: null, email: '', invite: '', creating: false, inviteReady: false, code: '', codeSent: false, busy: false, error: '', resendAt: 0, codeExpiresAt: 0 },
  repoBoards: new Map(),
  repoBoardErrors: new Map(),
  setup: null,
  /** Settings → Lane: live .plenum/lane.yaml editor (keyed by board.root). */
  lane: null,
  laneByRoot: new Map(),
  identityScope: 'global',
  warmTtlMs: 120000,
  settings: { open: false, page: 'general', setupRoot: null, setupTabId: null },
  /** Full-window branch compare page (see docs/branch-overview.md). */
  branchOverview: {
    open: false,
    branch: null,
    vs: null,
    tab: 'commits',
    query: '',
    data: null,
    loading: false,
    error: null,
    selectedSha: null,
  },
  /** Full-window cleanup page (see docs/cleanup.md). */
  cleanup: {
    open: false,
    /** @type {Set<string>} */
    selected: new Set(),
    deleteBranchAfter: false,
    applying: false,
    /** @type {null | { id: string, label: string, status: string, error?: string }[]} */
    progress: null,
    focusId: null,
  },
  appInfo: { version: '', commit: '', committedAt: '' },
  /** electron-updater state from main (`app.update.state` / `onUpdate`). */
  update: null,
  historyLimit: 120,
  editors: [],
  diffMergeTools: [],
  shells: null, // { default, shells } from os.shells
  loadingOlder: false,
  /** Tab ids with a quiet board/branch refresh in flight (#47). */
  refreshingByTab: new Set(),
  loudRefreshByTab: new Set(), // #116 only an asked-for refresh shows spinners / blocks rows
  /** Active reconcile state keyed by repo root (steps + status). */
  reconcileByRoot: new Map(),
  /** Latest measured resource usage keyed by repo root when showLaneResources is enabled. */
  laneUsageByRoot: new Map(),
  /** Lanes open past the reminder threshold, keyed by repo root (from reminders.list). */
  remindersByRoot: new Map(),
  agentRequestsByRoot: new Map(),
  /** Bumped on every tab switch so superseded select/load work stops painting. */
  switchSeq: 0,
  pendingGraphScroll: null,
  /** ⌘Z stack: { label, tabId|null, run, opts } - newest last. */
  undoStack: [],
};

const boardSeq = createBoardSeqGuard();
const wipQueue = createWipQueueManager();
const reconcileSeqByRoot = new Map();
const reconcileLastByRoot = new Map();
const reconcileSettledSeqByRoot = new Map();
const seenResourceNoticesByRoot = new Map();
/** root → the latest auto-stop notice that arrived while the app was open; it stays in the hints until dismissed. */
const lastResourceNoticeByRoot = new Map();
const refreshCoalescer = createRefreshCoalescer();

function syncResourceNotices(board) {
  const root = board?.root;
  if (!root || !Array.isArray(board.resourceNotices)) return;
  const notices = board.resourceNotices.filter((n) => n?.id && n?.message);
  if (!seenResourceNoticesByRoot.has(root)) {
    seenResourceNoticesByRoot.set(root, new Set(notices.map((n) => n.id)));
    return;
  }
  const seen = seenResourceNoticesByRoot.get(root);
  const fresh = [];
  for (const n of notices) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    fresh.push(n);
  }
  if (fresh.length) {
    toast(fresh.map((n) => n.message).join(' · '));
    lastResourceNoticeByRoot.set(root, fresh.at(-1));
  }
}

async function syncReconcileState(root) {
  if (!root || !api) return;
  const seq = (reconcileSeqByRoot.get(root) || 0) + 1;
  reconcileSeqByRoot.set(root, seq);
  const rec = await api.invoke('reconcile.state', { __root: root }).catch(() => null);
  if (reconcileSeqByRoot.get(root) !== seq) return;
  if (rec?.steps?.length) {
    state.reconcileByRoot.set(root, rec);
    reconcileLastByRoot.set(root, rec);
  } else {
    state.reconcileByRoot.delete(root);
  }
  if (state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
    paintPanel();
  }
}

async function handleReconcileChanged(root) {
  if (!root || !api) return;
  const seq = (reconcileSeqByRoot.get(root) || 0) + 1;
  reconcileSeqByRoot.set(root, seq);
  const prev = state.reconcileByRoot.get(root) || null;
  const rec = await api.invoke('reconcile.state', { __root: root }).catch(() => null);
  if (reconcileSeqByRoot.get(root) !== seq) return;
  if (rec?.steps?.length) {
    state.reconcileByRoot.set(root, rec);
    reconcileLastByRoot.set(root, rec);
    if (state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
      paintPanel();
    }
    return;
  }
  const finished = prev || reconcileLastByRoot.get(root) || null;
  state.reconcileByRoot.delete(root);
  reconcileLastByRoot.delete(root);
  if (finished) {
    reconcileSettledSeqByRoot.set(root, (reconcileSettledSeqByRoot.get(root) || 0) + 1);
    revealSelectedLane = true;
  }
  if (state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
    paintPanel();
  }
  if (state.board?.root === root) {
    await refresh().catch(() => {});
    if (finished && state.board?.root === root) {
      const notice = reconcileSettledNotice(finished, state.board);
      if (notice) toast(notice.text, notice.kind);
    }
  }
}

async function drainWipBeforeOp(tabId, laneIndex = null) {
  if (!tabId) return;
  if (laneIndex != null) await wipQueue.drainLane(tabId, laneIndex);
  else await wipQueue.drainTab(tabId);
}

const el = {
  tabstrip: document.getElementById('tabstrip'),
  tabstripScroll: document.getElementById('tabstrip-scroll'),
  tabstripEdgeLeft: document.getElementById('tabstrip-edge-left'),
  tabstripEdgeRight: document.getElementById('tabstrip-edge-right'),
  tabScrollPrev: document.getElementById('tab-scroll-prev'),
  tabScrollNext: document.getElementById('tab-scroll-next'),
  tabAdd: document.getElementById('tab-add'),
  loading: document.getElementById('loading'),
  loadingTitle: document.getElementById('loading-title'),
  loadingPath: document.getElementById('loading-path'),
  loadingErrorMsg: document.getElementById('loading-error-msg'),
  loadingErrorActions: document.getElementById('loading-error-actions'),
  loadingRetry: document.getElementById('loading-retry'),
  loadingCloseTab: document.getElementById('loading-close-tab'),
  loadingGlyphSlot: document.getElementById('loading-glyph-slot'),
  empty: document.getElementById('empty'),
  emptyGlyphSlot: document.getElementById('empty-glyph-slot'),
  openRepo: document.getElementById('open-repo'),
  cloneRepo: document.getElementById('clone-repo'),
  initRepo: document.getElementById('init-repo'),
  emptyRecents: document.getElementById('empty-recents'),
  panel: document.getElementById('panel'),
  main: document.getElementById('main'),
  changes: document.getElementById('changes'),
  runLog: document.getElementById('run-log'),
  fileStage: document.getElementById('file-stage'),
  settings: document.getElementById('settings'),
  settingsNav: document.getElementById('settings-nav'),
  settingsBody: document.getElementById('settings-body'),
  branchOverview: document.getElementById('branch-overview'),
  branchOverviewBody: document.getElementById('branch-overview-body'),
  cleanup: document.getElementById('cleanup'),
  cleanupBody: document.getElementById('cleanup-body'),
  body: document.getElementById('body'),
  laneHead: document.getElementById('lane-head'),
  graph: document.querySelector('.graph'),
  projectMap: document.getElementById('project-map'),
  paletteLayer: document.getElementById('palette-layer'),
  paletteInput: document.getElementById('palette-input'),
  paletteResults: document.getElementById('palette-results'),
  sheetLayer: document.getElementById('sheet-layer'),
  toast: document.getElementById('toast'),
  appVersion: document.getElementById('app-version'),
  appBeta: document.getElementById('app-beta'),
  searchbtn: document.querySelector('.titlebar .searchbtn'),
  titlebar: document.querySelector('.titlebar'),
  tabSilLayer: document.getElementById('tab-sil-layer'),
};

/** Panel + graph column widths (localStorage). Remount rails after panel/settings paint. */
function graphColumnPrefs() {
  return normalizeGraphColumns(state.prefs?.graphColumns);
}

/** Signature of order + visibility — skip header rebuild when unchanged. */
function graphColumnsSig(cols = graphColumnPrefs()) {
  return normalizeGraphColumns(cols).map((c) => `${c.id}:${c.on ? 1 : 0}`).join(',');
}
let lastGraphColsSig = '';

/**
 * Headers + CSS tracks / SVG left.
 * `headers` rebuilds header cells; `remount` re-attaches board resize handles.
 * Measure-only passes must not rebuild headers (that wipes the handles).
 */
function syncGraphColumnChrome(graphEl = el.graph, {
  remount = true,
  measure = false,
  headers = remount,
} = {}) {
  if (!graphEl) return;
  applyGraphColumnLayout(graphEl, graphColumnPrefs(), {
    widths: layout.widths,
    measure,
    headers,
  });
  if (remount && graphEl === el.graph) layout.remountGraphCols();
}

/** Repo colour in a project tab: the same on map cards, graph tags and header chips. */
const repoColor = (tab, r) => `var(--pm-c${tab.repos.indexOf(r) % 6})`;

/**
 * The repos a project lane is in, in project order: the lane's worktree folder in each repo.
 * A Protected lane is its own repo's main checkout only.
 */
function projectLaneHalves(lane) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || !lane) return [];
  if (lane.isPrimary) return [{ repo: tab.path, lane }];
  const folder = baseName(lane.path);
  return tab.repos.flatMap((r) => {
    if (r === tab.path) return [{ repo: r, lane }];
    const half = projectBoards.get(r)?.lanes.find((l) => !l.isPrimary && baseName(l.path) === folder);
    return half ? [{ repo: r, lane: half }] : [];
  });
}

/** Project tabs: a lane's graph interleaves every repo the lane is in; rows say which repo. */
function laneGraphCommits(commits, lane) {
  const tab = activeTab();
  const halves = projectLaneHalves(lane);
  if (halves.length < 2) return commits;
  // The open repo goes first: its uncommitted row and columns lead.
  halves.sort((x, y) => (y.repo === tab.path) - (x.repo === tab.path));
  return mergeRepoHistories(halves.map((h) => (h.repo === tab.path
    ? { commits, tag: { name: baseName(h.repo), color: repoColor(tab, h.repo) } }
    : { commits: projectBoards.get(h.repo).commits || [], tag: { name: baseName(h.repo), path: h.repo, lanePath: h.lane.path, color: repoColor(tab, h.repo) } })));
}

function paintBoardGraph({ laneSwitch = false } = {}) {
  if (!state.board || !el.graph) return;
  const cols = graphColumnPrefs();
  const head = el.graph.querySelector('.graph-cols');
  // Rebuild headers whenever prefs diverge from the DOM — skipping caused drift
  // (e.g. hide SHA → titles sat on the wrong tracks).
  const needHeaders = !headersMatchColumns(head, cols) || graphColumnsSig(cols) !== lastGraphColsSig;
  lastGraphColsSig = graphColumnsSig(cols);
  if (needHeaders || !laneSwitch) {
    syncGraphColumnChrome(el.graph, { remount: needHeaders, headers: needHeaders, measure: false });
  }
  const selectedCommit = state.changes?.kind === 'commit'
    ? state.changes.sha
    : state.changes?.kind === 'wip'
      ? `wip-${state.changes.laneIndex}`
      : null;
  const lane = laneByIndex(state.selectedLane);
  const tip = laneBranchTip(lane);
  const labelsCol = el.graph.querySelector('.graph-cols [data-col="labels"], .graph-cols .labels');
  const labelsWidth = labelsCol?.getBoundingClientRect?.().width
    || parseFloat(getComputedStyle(el.graph).getPropertyValue('--graph-labels-w'))
    || 148;
  // #184: WIP row only for the selected dirty lane; others keep dirty counts in the rail.
  const commits = laneGraphCommits((state.board.commits || []).filter((c) => !c.isWIP || c.lane === state.selectedLane), lane);
  const graphOpts = {
    commits,
    selectedLane: state.selectedLane,
    selectedCommit,
    currentBranch: lane?.branch || null,
    currentHead: lane?.head || null,
    upstream: tip?.upstream || null,
    upstreamAhead: tip?.upstreamAhead || 0,
    upstreamBehind: tip?.upstreamBehind || 0,
    unpushed: unpushedOnlyCount(tip),
    refPriority: state.prefs.graphRefPriority,
    labelsWidth,
    gravatar: state.prefs.gravatar !== false,
    columns: cols,
    historyHasMore: !!state.board.historyHasMore,
  };
  const fast = !needHeaders && patchGraphLaneSelection(el.graph, graphOpts);
  if (fast?.patched) {
    if (fast.wipChanged) {
      layout.refresh();
      bindWipCommitFields();
    }
    return;
  }
  renderGraph(el.graph, graphOpts);
  // Remeasure SVG left when a flex column sits before Graph — keep header/handles.
  syncGraphColumnChrome(el.graph, { remount: false, headers: false, measure: true });
  // Guarantee header cells still match row cells after paint.
  if (!headersMatchColumns(el.graph.querySelector('.graph-cols'), cols)) {
    syncGraphColumnChrome(el.graph, { remount: true, headers: true, measure: true });
  }
  layout.refresh(); // re-sync SVG canvas width/viewBox after paint
  bindWipCommitFields();
  const rowsEl = el.graph.querySelector('.rows');
  bindGraphScrollReveal(rowsEl);
  attachOlderSentinel(rowsEl);
}

bindProjectMap();
const layout = bindLayoutResizers({
  panel: el.panel,
  changes: el.changes,
  settingsNav: el.settingsNav,
  graph: el.graph,
  onChange: (_widths, key) => {
    syncGraphColumnChrome(el.graph, { remount: false, measure: true });
    // Branch/Tag width drives how many pills fit — repaint after labels resize.
    if (key === 'labels' || key === 'graph') paintBoardGraph();
  },
});

let emptyMark = null;
let loadingMark = null;

let emptyWasShown = false;
let loadingWasShown = false;
let loadingHadError = false;
let loadingExit = null;

/** Called on every paint: starts and stops the marks as their screens appear and go. */
function syncMarkScreens() {
  const emptyShown = Boolean(el.empty && !el.empty.hidden);
  const loadingShown = Boolean(el.loading && !el.loading.hidden);
  if (emptyShown !== emptyWasShown) {
    emptyWasShown = emptyShown;
    if (emptyShown) enterNewTab();
    else emptyMark?.hide();
  }
  const error = Boolean(state.loadError);
  if (loadingShown) {
    stopLoadingExit();
    if (!loadingWasShown || error !== loadingHadError) {
      loadingHadError = error;
      if (error) loadingMark?.play('settle');
      else playLoadingMark();
    }
  } else if (loadingWasShown) {
    if (state.board && !state.newTabActive && !error) startLoadingExit();
    // An error re-shows this screen next, so keep the pose and let Settle ease from it.
    else if (!error) loadingMark?.hide();
  }
  loadingWasShown = loadingShown;
}

// The mark assembles, then loops for as long as the repository is still loading.
function playLoadingMark() {
  loadingMark?.play('in').then((done) => {
    if (done && loadingWasShown && !state.loadError) loadingMark.play('loop');
  });
}

// New Tab: the mark assembles while the actions rise in underneath it (clickable throughout).
function enterNewTab() {
  emptyMark?.play('in');
  el.empty.classList.remove('is-entering');
  void el.empty.offsetWidth;
  el.empty.classList.add('is-entering');
}

// The board is ready: show it at once and let the mark play Out on a layer above it that
// fades and lets clicks through, so nothing waits on the animation.
function startLoadingExit() {
  const svg = el.loadingGlyphSlot?.firstElementChild;
  if (!loadingMark || !svg) return;
  stopLoadingExit();
  const layer = document.createElement('div');
  layer.className = 'loading-screen loading-exit';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = '<div class="empty-content"><div class="glyph-slot"></div><p class="empty-title"></p><p class="loading-path mono muted"></p></div>';
  layer.querySelector('.empty-title').textContent = el.loadingTitle.textContent;
  layer.querySelector('.loading-path').textContent = el.loadingPath.textContent;
  // Move the running mark across so Out starts exactly where the loop is.
  layer.querySelector('.glyph-slot').appendChild(svg);
  el.body.appendChild(layer);
  const exit = { layer, svg };
  loadingExit = exit;
  loadingMark.play('out').then(() => { if (loadingExit === exit) stopLoadingExit(); });
}

function stopLoadingExit() {
  if (!loadingExit) return;
  const { layer, svg } = loadingExit;
  loadingExit = null;
  el.loadingGlyphSlot?.appendChild(svg);
  layer.remove();
}

function applyTheme() {
  const t = state.prefs.theme || 'system';
  const dark = t === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : t === 'dark';
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  delete root.dataset.accent;
  delete root.dataset.lightPalette;
  const chroma = state.prefs.chroma || 'muted';
  if (chroma === 'muted') delete root.dataset.chroma;
  else root.dataset.chroma = chroma;
  emptyMark?.refreshTheme();
  loadingMark?.refreshTheme();
  if (state.filePane) refreshMermaidTheme().catch(() => {});
}

function applyPrefs() {
  applyTheme();
  const pack = state.prefs.fontPack || 'system';
  if (pack === 'system') delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = pack;
  api?.setZoom?.(state.prefs.zoom || 1);
  if (state.prefs.warmTabTtlMs) state.warmTtlMs = state.prefs.warmTabTtlMs;
}

async function setPref(partial, render = true) {
  state.prefs = await invoke('prefs.set', partial);
  applyPrefs();
  // Debounce so rapid field edits coalesce to one acknowledgment.
  clearTimeout(setPref._toast);
  setPref._toast = setTimeout(() => toast('Preferences saved', 'ok', { detail: 'Applied to this Mac' }), 320);
  if ('gravatar' in partial || 'graphColumns' in partial || 'graphRefPriority' in partial || 'laneRunStrip' in partial) paint();
  if ('gravatar' in partial) paintAccountBtn();
  // Editor chrome lives on the board / file pane — refresh even while Settings is open
  // so closing Settings (or a later paint) never keeps a stale Cursor/VS Code glyph.
  if ('editor' in partial || 'editorPath' in partial) {
    if (!state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
      if (state.board) paintHeader();
      if (state.filePane) paintFilePane(state.filePane);
    }
  }
  if ('laneReminders' in partial || 'laneReminderAfterH' in partial) {
    state.remindersByRoot.clear();
    reminderSigByRoot.clear();
    if (state.board) loadReminders(state.board.root);
  }
  if ('tabFavicons' in partial) {
    applyStore(await invoke('tabs.list'));
    paintTabs();
  }
  if ('showLaneResources' in partial) {
    if (partial.showLaneResources && state.board?.root) {
      if (resourcesView.data && resourcesView.root === state.board.root) {
        state.laneUsageByRoot.set(state.board.root, resourcesView.data);
      }
      loadBoardUsage(state.board.root, { force: true });
    } else if (!partial.showLaneResources) {
      state.laneUsageByRoot.clear();
    }
    if (!state.settings.open && state.board) paintPanel();
  }
  if ('resourcesBudgetBytes' in partial) {
    if (state.prefs.showLaneResources && state.board?.root) loadBoardUsage(state.board.root, { force: true });
    if (isResourcesPageVisible()) loadResourcesUsage();
  }
  if (!render) return;
  const top = el.settingsBody.scrollTop;
  renderSettings();
  el.settingsBody.scrollTop = top;
}

/** Glyph for a repo tab: custom/auto favicon when present, else preset SVG. */
function tabGlyph(tab) {
  if (state.prefs.tabFavicons !== false && tab.favicon) {
    const img = document.createElement('img');
    img.className = 'tab-favicon';
    img.alt = '';
    img.draggable = false;
    img.src = tab.favicon;
    img.addEventListener('error', () => {
      img.replaceWith(icon(tab.icon || 'folder-simple', 'sm'));
    });
    return img;
  }
  return icon(tab.icon || 'folder-simple', 'sm');
}
const markStops = () => deriveMarkStops(
  getComputedStyle(document.documentElement).getPropertyValue('--primary'),
  document.documentElement.dataset.theme || 'dark',
);
emptyMark = createSnapMark({ slot: el.emptyGlyphSlot, getStops: markStops });
loadingMark = createSnapMark({ slot: el.loadingGlyphSlot, getStops: markStops });
// Marks stay still while the window is hidden; start the loop when it is seen again.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && loadingWasShown && !state.loadError && loadingMark.state() === 'rest') loadingMark.play('loop');
});
applyTheme();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

const TOAST_STACK_MAX = 3;

/** Prompt stickies (and the post-update what’s-new note) block new nudges; download stickies do not. */
function toastStackBusy() {
  return Boolean(el.toast?.querySelector('.toast-note[data-prompt], .toast-note[data-toast-id="whats-new"]'));
}

function dismissToastNote(note, reason = 'dismiss') {
  if (!note?.isConnected) return;
  clearTimeout(note._ttl);
  const onDismiss = note._onDismiss;
  note._onDismiss = null;
  note.classList.add('is-leaving');
  const done = () => {
    note.removeEventListener('animationend', onEnd);
    note.remove();
    if (el.toast && !el.toast.querySelector('.toast-note')) el.toast.hidden = true;
  };
  const onEnd = (e) => {
    if (e.target === note) done();
  };
  note.addEventListener('animationend', onEnd);
  setTimeout(done, 280);
  try { onDismiss?.(reason); } catch { /* best effort */ }
}

function dismissToastById(id) {
  if (!id || !el.toast) return;
  const note = el.toast.querySelector(`.toast-note[data-toast-id="${CSS.escape(String(id))}"]`);
  if (note) dismissToastNote(note, 'replace');
}

/** Height-ease morph after mutating a sticky note’s body (Not great → compose). */
function growToastNote(note, mutate) {
  if (!note?.isConnected) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const from = note.offsetHeight;
  mutate();
  const to = note.scrollHeight;
  if (reduce || from === to) {
    note.style.height = '';
    return;
  }
  note.classList.add('is-growing');
  note.style.height = `${from}px`;
  note.getBoundingClientRect();
  requestAnimationFrame(() => {
    note.style.height = `${to}px`;
  });
  const done = () => {
    note.classList.remove('is-growing');
    note.style.height = '';
    note.removeEventListener('transitionend', onEnd);
  };
  const onEnd = (e) => {
    if (e.target === note && e.propertyName === 'height') done();
  };
  note.addEventListener('transitionend', onEnd);
  setTimeout(done, 400);
}

function setToastCopy(note, title, detail) {
  const titleEl = note.querySelector('.toast-title');
  if (titleEl) titleEl.textContent = title;
  let detailEl = note.querySelector('.toast-detail');
  if (detail) {
    if (!detailEl) {
      detailEl = document.createElement('div');
      detailEl.className = 'toast-detail';
      note.querySelector('.toast-top > div')?.append(detailEl);
    }
    detailEl.textContent = detail;
  } else if (detailEl) {
    detailEl.remove();
  }
}

function clearToastActs(note) {
  note.querySelectorAll('.toast-acts, .toast-compose').forEach((n) => n.remove());
}

function appendToastActions(note, actions, { kind = '' } = {}) {
  if (!actions?.length) return;
  const body = note.querySelector('.toast-body');
  if (!body) return;
  const acts = document.createElement('div');
  acts.className = 'toast-acts';
  for (const act of actions) {
    const a = document.createElement('button');
    a.type = 'button';
    a.className = act.className
      || (act.danger || kind === 'bad' ? 'btn danger' : act.primary ? 'btn primary' : act.ghost ? 'btn ghost' : 'btn');
    if (act.html) a.innerHTML = act.html;
    else a.textContent = act.label;
    if (act.title) a.title = act.title;
    if (act.ariaLabel) a.setAttribute('aria-label', act.ariaLabel);
    a.addEventListener('click', () => {
      if (a.disabled || a.classList.contains('busy')) return;
      if (!act.keep) dismissToastNote(note, 'action');
      try { act.run?.(note, a); } catch { /* action owns errors */ }
    });
    acts.append(a);
  }
  body.append(acts);
}

function trimToastStack() {
  const stack = el.toast;
  if (!stack) return;
  // Ignore notes already leaving — dismiss is async (animation) and must not busy-loop.
  const notes = [...stack.querySelectorAll('.toast-note:not(.is-leaving)')];
  if (notes.length <= TOAST_STACK_MAX) return;
  const overflow = notes.length - TOAST_STACK_MAX;
  const oldestFirst = [...notes].reverse();
  const drop = [];
  for (const n of oldestFirst) {
    if (n.dataset.sticky !== '1') drop.push(n);
  }
  for (const n of oldestFirst) {
    if (n.dataset.sticky === '1' && n.dataset.prompt !== '1' && !drop.includes(n)) drop.push(n);
  }
  for (const n of oldestFirst) {
    if (!drop.includes(n)) drop.push(n);
  }
  drop.slice(0, overflow).forEach((n) => dismissToastNote(n, 'overflow'));
}

/**
 * Bottom-right outcome / prompt stack.
 * `sticky` / `prompt` stay until dismiss or action. `actions` is the custom button row
 * (`keep: true` leaves the note up so a flow can morph it). Returns the note element.
 */
function toast(msg, kind = '', {
  undo = false, link = null, action = null, actions = null, duration = null, detail = null,
  sticky: stickyOpt = null, prompt = false, id = null, onDismiss = null,
  items = null,
} = {}) {
  const stack = el.toast;
  if (!stack) return null;
  if (id) dismissToastById(id);
  const k = String(kind || '').trim();
  const sticky = stickyOpt === true || prompt || k === 'bad';
  const raw = String(msg).replace(/^Error:\s*/i, '');
  const rawLines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const title = rawLines[0] || '';
  const explainParts = [];
  if (detail != null && detail !== false) {
    const d = String(detail).split('\n')[0].trim();
    if (d) explainParts.push(d);
  } else if (rawLines.length > 1) {
    explainParts.push(rawLines.slice(1).join(' '));
  }
  if (undo) explainParts.push(`${MOD}Z to undo`);
  if (!explainParts.length && sticky) explainParts.push('Stays until you dismiss');
  const explain = explainParts.filter(Boolean).join(' · ');

  const note = document.createElement('div');
  note.className = `toast-note ${k}`.trim();
  note.setAttribute('role', prompt ? 'group' : 'status');
  if (sticky) note.dataset.sticky = '1';
  if (prompt) {
    note.dataset.prompt = '1';
    note.setAttribute('data-feedback-ignore', '');
  }
  if (id) note.dataset.toastId = String(id);
  note._onDismiss = onDismiss;

  const body = document.createElement('div');
  body.className = 'toast-body';

  const top = document.createElement('div');
  top.className = 'toast-top';
  const copy = document.createElement('div');
  const titleEl = document.createElement('div');
  titleEl.className = 'toast-title';
  titleEl.textContent = title;
  copy.append(titleEl);
  if (explain) {
    const detailEl = document.createElement('div');
    detailEl.className = 'toast-detail';
    detailEl.textContent = explain;
    copy.append(detailEl);
  }
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'toast-x';
  x.setAttribute('aria-label', 'Dismiss');
  x.textContent = '×';
  x.addEventListener('click', () => dismissToastNote(note, 'dismiss'));
  top.append(copy, x);
  body.append(top);

  if (Array.isArray(items) && items.length) {
    const ul = document.createElement('ul');
    ul.className = 'toast-items';
    for (const it of items) {
      const li = document.createElement('li');
      li.textContent = String(it);
      ul.append(li);
    }
    body.append(ul);
  }

  note.append(body);

  const actList = [];
  if (link?.url && link?.label) {
    actList.push({
      label: link.label,
      run: () => { invoke('os.openExternal', link.url).catch(() => {}); },
    });
  }
  if (action) {
    actList.push({
      label: action.label,
      primary: k !== 'bad',
      danger: k === 'bad',
      className: action.className,
      html: action.html,
      title: action.title,
      ariaLabel: action.ariaLabel,
      keep: action.keep,
      run: action.run,
    });
  }
  if (Array.isArray(actions)) actList.push(...actions);
  appendToastActions(note, actList, { kind: k });

  const timer = document.createElement('div');
  timer.className = 'toast-timer';
  timer.setAttribute('aria-hidden', 'true');
  const bar = document.createElement('i');
  timer.append(bar);

  // Hover/focus pauses the same CSS animation in place (no restart) and the dismiss timeout.
  const ms = duration ?? (actList.length && !sticky ? 10000 : sticky ? null : k === 'warn' ? 7500 : undo || link ? 9000 : 5500);
  if (ms != null) {
    note._remain = ms;
    note._paused = false;
    // Duration before mount so the drain starts at the right length (never re-armed).
    bar.style.animationDuration = `${ms}ms`;
    const armTimeout = () => {
      clearTimeout(note._ttl);
      note._ttl = null;
      if (note._remain <= 0) {
        dismissToastNote(note, 'timeout');
        return;
      }
      note._startedAt = Date.now();
      note._ttl = setTimeout(() => dismissToastNote(note, 'timeout'), note._remain);
    };
    const pause = () => {
      if (note._paused) return;
      note._paused = true;
      clearTimeout(note._ttl);
      note._ttl = null;
      if (note._startedAt != null) {
        note._remain = Math.max(0, note._remain - (Date.now() - note._startedAt));
        note._startedAt = null;
      }
      bar.style.animationPlayState = 'paused';
      if (note._remain <= 0) dismissToastNote(note, 'timeout');
    };
    const resume = () => {
      if (!note._paused) return;
      if (note.contains(document.activeElement) || note.matches(':hover')) return;
      note._paused = false;
      bar.style.animationPlayState = 'running';
      armTimeout();
    };
    note.addEventListener('mouseenter', pause);
    note.addEventListener('mouseleave', resume);
    note.addEventListener('focusin', pause);
    note.addEventListener('focusout', resume);
    note._armTimeout = armTimeout;
  } else {
    bar.classList.add('is-sticky');
  }

  note.append(timer);
  stack.hidden = false;
  stack.prepend(note);
  trimToastStack();
  // Arm after mount so the CSS drain and dismiss timeout start together.
  note._armTimeout?.();
  return note;
}

let loadingTimer = null;
const LOADING_SOFT_DELAY_MS = 85;
function setLoading(on, title = 'Opening repository…', path = '', { immediate = false, soft = false } = {}) {
  state.loading = on;
  clearTimeout(loadingTimer);
  if (on) {
    state.loadError = null;
    const canSoft = Boolean(soft && !immediate && el.loading.hidden);
    state.loadingSoft = canSoft;
    el.loadingTitle.textContent = title;
    el.loadingPath.textContent = path;
    if (el.loadingErrorMsg) el.loadingErrorMsg.hidden = true;
    if (el.loadingErrorActions) el.loadingErrorActions.hidden = true;
    el.empty.hidden = true;
    const show = () => {
      if (!state.loading || state.settings.open) return;
      state.loadingSoft = false;
      el.body.classList.remove('is-tab-loading-soft');
      el.loading.hidden = false;
      el.panel.hidden = true;
      el.main.hidden = true;
      el.laneHead.hidden = true;
      closeChanges();
      closeRunLog();
      syncMarkScreens();
    };
    if (immediate) show();
    else {
      if (canSoft && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
        el.body.classList.add('is-tab-loading-soft');
      }
      syncMarkScreens();
      loadingTimer = setTimeout(show, canSoft ? LOADING_SOFT_DELAY_MS : 150);
    }
  } else {
    state.loadingSoft = false;
    el.body.classList.remove('is-tab-loading-soft');
    if (!el.loading.hidden) el.loading.hidden = true;
    syncMarkScreens();
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function formatCommitAt(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function betaMarkHTML(inline = false) {
  return `<span class="beta-mark${inline ? ' inline' : ''}" title="Plenum is in beta">BETA</span>`;
}

function versionDetailHTML() {
  const { version, commit, committedAt } = state.appInfo;
  const ver = esc(version || '…');
  const beta = betaMarkHTML(true);
  if (!commit) return `<span class="mono version-line">${ver}${beta}</span>`;
  const when = formatCommitAt(committedAt);
  const rest = when ? `${esc(commit)} · ${esc(when)}` : esc(commit);
  return `<span class="mono version-line">${ver}${beta} · ${rest}</span>`;
}

/**
 * Release notes are one conventional subject per line ("- feat: …").
 * Updater keeps the type prefix; strip to the description for display.
 * Already-stripped lines (legacy) pass through unchanged.
 */
function displayNoteLine(line) {
  const raw = String(line || '').replace(/^\s*[-*•]\s*/, '').trim();
  if (!raw) return '';
  const m = raw.match(/^(feat|fix|perf)(\([^)]*\))?!?:\s+(.+)$/i);
  return (m ? m[3] : raw).trim();
}

function updateNotes(u = state.update) {
  return String(u?.releaseNotes || '').split('\n').map(displayNoteLine).filter(Boolean);
}

function updateNotesHTML(u = state.update) {
  const items = updateNotes(u);
  if (!u || !items.length || !(u.status === 'available' || u.status === 'downloaded')) return '';
  return `<div class="update-notes"><div class="update-notes-head">What’s new in ${esc(updateTargetVersion(u) || 'this update')}</div><ul>${items.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>`;
}

function updateTargetVersion(u = state.update) {
  return u?.availableVersion || u?.downloadedVersion || null;
}

/** Mirror of electron/updates.mjs actionLabel for the Settings text button. */
function updateActionLabel(u = state.update) {
  if (!u || !u.enabled) return null;
  const v = updateTargetVersion(u);
  switch (u.status) {
    case 'available': return v ? `Download ${v}` : 'Download update';
    case 'downloading': {
      const pct = u.downloadPercent;
      return pct != null ? `Downloading ${Math.round(pct)}%` : 'Downloading…';
    }
    case 'downloaded': return 'Close & update';
    case 'checking': return 'Checking…';
    case 'error': return u.canRetry ? 'Try again' : 'Update unavailable';
    case 'up-to-date':
    case 'idle': return 'Check for updates';
    default: return null;
  }
}

/** Glyph for both foot icon + Settings text leading icon. */
function updateActionIcon(u = state.update) {
  if (u?.status === 'available') return 'cloud-arrow-down';
  return 'arrows-clockwise';
}

/** Hover / aria: icon must name the version when one is in play. */
function updateHoverTip(u = state.update) {
  if (!u) return '';
  if (u.status === 'disabled') return u.message || 'Updates unavailable';
  if (u.status === 'error') return u.message || 'Update failed — try again';
  const cur = u.currentVersion || state.appInfo.version || '?';
  const next = updateTargetVersion(u);
  switch (u.status) {
    case 'available':
      return next ? `Download ${next}` : 'Download update';
    case 'downloading': {
      const pct = u.downloadPercent != null ? ` (${Math.round(u.downloadPercent)}%)` : '';
      return next ? `Downloading ${next}${pct}` : `Downloading update${pct}`;
    }
    case 'downloaded':
      return next ? `Close & update to ${next}` : 'Close & update';
    case 'checking':
      return `Checking for updates… (installed ${cur})`;
    case 'up-to-date':
      return `You’re on ${cur} — check again`;
    case 'idle':
      return `Installed ${cur}. Check for updates`;
    default:
      return next || `Installed ${cur}`;
  }
}

const RING_C = 2 * Math.PI * 12;
const ringOffset = (pct) => RING_C * (1 - Math.min(100, Math.max(0, Number(pct) || 0)) / 100);

function updateRingHTML(u = state.update) {
  if (u?.status !== 'downloading') return '';
  return `<svg class="foot-update-ring" viewBox="0 0 28 28" aria-hidden="true"><circle class="ring-track" cx="14" cy="14" r="12"/><circle class="ring-bar" cx="14" cy="14" r="12" style="stroke-dasharray:${RING_C};stroke-dashoffset:${ringOffset(u.downloadPercent)}"/></svg>`;
}

function updateStatusClass(u = state.update) {
  const s = u?.status;
  if (!s || s === 'disabled') return '';
  return s;
}

function updateNotifyDot(u = state.update) {
  return u?.status === 'available' || u?.status === 'downloaded'
    ? '<span class="foot-update-dot" aria-hidden="true"></span>'
    : '';
}

function updateControlHTML() {
  const u = state.update;
  if (!u) return '';
  if (!u.enabled) {
    return `<span class="status" title="${esc(u.message || 'Updates unavailable')}"><i></i>Dev</span>`;
  }
  const label = updateActionLabel(u);
  if (!label) return '';
  const tip = updateHoverTip(u);
  const status = updateStatusClass(u);
  const checking = u.status === 'checking';
  const downloading = u.status === 'downloading';
  const icon = downloading
    ? updateRingHTML(u)
    : iconHTML(updateActionIcon(u), checking ? 'spin' : '');
  return `<button class="btn update-act ${esc(status)}" type="button" data-update-act title="${esc(tip)}">${icon}<span class="update-act-label">${esc(label)}</span>${updateNotifyDot(u)}</button>`;
}

/** Session-only: dismissing available must not suppress a later downloaded/ready prompt. */
const updateToastDismissed = { available: null, downloaded: null };

function showUpdateSticky(next, prev) {
  if (!next?.enabled) {
    dismissToastById('update-available');
    dismissToastById('update-ready');
    return;
  }
  if (next.status === 'available' && prev?.status !== 'available') {
    const ver = next.availableVersion || '';
    if (updateToastDismissed.available === ver) return;
    const label = ver ? `Download ${ver}` : 'Download update';
    const acts = [
      { label, primary: true, run: () => { runUpdateAct(); } },
    ];
    if (updateNotes(next).length) {
      acts.push({ label: 'What’s new', keep: true, run: () => openSettings('general') });
    }
    toast(ver ? `Update ${ver} available` : 'Update available', '', {
      id: 'update-available',
      sticky: true,
      detail: 'Download when you’re ready — stays until you dismiss',
      actions: acts,
      onDismiss: (reason) => {
        // Only × suppresses re-show; Download dismissal follows status changes.
        if (reason === 'dismiss') updateToastDismissed.available = ver;
      },
    });
  } else if (next.status !== 'available') {
    dismissToastById('update-available');
  }

  if (next.status === 'downloaded' && prev?.status !== 'downloaded') {
    const ver = next.downloadedVersion || next.availableVersion || '';
    if (updateToastDismissed.downloaded === ver) return;
    toast(ver ? `Update ${ver} ready` : 'Update ready', '', {
      id: 'update-ready',
      sticky: true,
      detail: 'Close Plenum to finish — it reopens on its own',
      actions: [
        // keep: confirm sheet may cancel — only × marks session-dismissed
        { label: 'Close & update', primary: true, keep: true, run: () => { runUpdateAct(); } },
      ],
      onDismiss: (reason) => {
        if (reason === 'dismiss') updateToastDismissed.downloaded = ver;
      },
    });
  } else if (next.status !== 'downloaded') {
    dismissToastById('update-ready');
  }
}

function applyUpdateState(next) {
  if (!next || typeof next !== 'object') return;
  const prev = state.update;
  state.update = next;
  const statusChanged = !prev
    || prev.status !== next.status
    || prev.availableVersion !== next.availableVersion
    || prev.downloadedVersion !== next.downloadedVersion
    || prev.message !== next.message
    || Boolean(prev?.enabled) !== Boolean(next.enabled);
  const progressChanged = prev?.downloadPercent !== next.downloadPercent;
  if (!statusChanged && !progressChanged) return;
  if (statusChanged) showUpdateSticky(next, prev);
  if (state.settings.open) {
    renderSettings();
    return;
  }
  if (statusChanged) {
    paint();
    return;
  }
  // Progress-only: keep the ring + tip in sync without a full paint.
  const tip = updateHoverTip(next);
  document.querySelectorAll('[data-update-act]').forEach((btn) => {
    btn.title = tip;
    btn.setAttribute('aria-label', tip.replace(/\n/g, ' — '));
    const bar = btn.querySelector('.ring-bar');
    if (bar) bar.style.strokeDashoffset = ringOffset(next.downloadPercent);
    const label = btn.querySelector('.update-act-label');
    if (label) label.textContent = updateActionLabel(next) || '';
  });
}

function paintVersion() {
  const { version, commit, committedAt } = state.appInfo;
  if (!version) {
    el.appVersion.hidden = true;
    el.appVersion.textContent = '';
    el.appVersion.removeAttribute('title');
    if (el.appBeta) el.appBeta.hidden = true;
    return;
  }
  el.appVersion.hidden = false;
  el.appVersion.textContent = version;
  if (el.appBeta) el.appBeta.hidden = false;
  const when = formatCommitAt(committedAt);
  el.appVersion.title = commit
    ? (when ? `${commit} · ${when}` : commit)
    : '';
}

function activeTab() {
  return state.store.tabs.find((t) => t.id === state.store.activeId) ?? null;
}

function laneByIndex(i) {
  return state.board?.lanes.find((l) => l.index === i) ?? null;
}

function cleanIpcError(e, fallback = '') {
  const raw = e?.message || (e != null ? String(e) : '');
  const cleaned = raw
    .replace(/^Error invoking remote method [^:]+:\s*/, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  // Node uses this when git is spawned with a missing cwd; the folder is the real problem.
  if (/^spawn git ENOENT$/i.test(cleaned)) return 'Folder not found';
  return cleaned || fallback;
}

function isMissingFolderError(e) {
  return /^folder not found/i.test(cleanIpcError(e));
}

function toastIpcError(e, channel, fallback = 'Request failed') {
  const msg = cleanIpcError(e, fallback);
  // One tap from an error to a pre-filled report. The feedback and updater channels
  // are excluded so a failed send can't offer to report itself.
  const reportable = state.prefs?.feedbackPrompts !== false && !/^(feedback|app\.update)\./.test(channel);
  toast(msg, 'bad', reportable
    ? { action: { label: 'Report', run: () => openFeedbackSheet({ comment: `${msg.split('\n')[0]}\n\nWhat I was doing: ` }) } }
    : {});
  return msg;
}

async function invoke(channel, ...args) {
  try {
    return await api.invoke(channel, ...args);
  } catch (e) {
    toastIpcError(e, channel);
    throw e;
  }
}

function applyStore(store) {
  if (store) state.store = store;
}

function dropWarm(id) {
  const e = state.warmTabs.get(id);
  if (!e) return;
  markFrozen(e);
  state.warmTabs.delete(id);
}

function graphScrollTop() {
  return el.graph?.querySelector('.rows')?.scrollTop ?? 0;
}

function snapshotWarm(id) {
  if (!id || !state.board) return;
  const tab = state.store.tabs.find((t) => t.id === id);
  const prev = state.warmTabs.get(id);
  if (prev?.timerId) clearInterval(prev.timerId);
  const chrome = captureViewChrome(state, graphScrollTop());
  const entry = {
    path: tab?.path || state.board.root,
    board: state.board,
    leftAt: Date.now(),
    timerId: null,
    frozen: false,
    ...chrome,
  };
  entry.timerId = setInterval(() => warmRefresh(id), WARM_REFRESH_MS);
  state.warmTabs.set(id, entry);
  evictOldest(state.warmTabs, WARM_MAX);
  for (const [k, v] of [...state.warmTabs]) {
    if (k === id) continue;
    if (shouldFreeze(v.leftAt, Date.now(), state.warmTtlMs) && !v.frozen) markFrozen(v);
  }
  setTimeout(() => {
    const e = state.warmTabs.get(id);
    if (!e || e.frozen) return;
    if (shouldFreeze(e.leftAt, Date.now(), state.warmTtlMs)) markFrozen(e);
  }, state.warmTtlMs + 50);
}

function hideChangesDom() {
  el.changes.hidden = true;
  el.changes.innerHTML = '';
  delete el.changes.dataset.wipLane;
  el.body.classList.remove('with-changes');
}

function hideFilePaneDom() {
  el.fileStage.hidden = true;
  el.fileStage.innerHTML = '';
  el.body.classList.remove('with-file-pane');
}

const IMMUTABLE_CACHE_MAX = 24;
const commitChangesLru = new Map();
const immutableFileLru = new Map();

function lruGet(map, key) {
  if (!key || !map.has(key)) return null;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet(map, key, val, max = IMMUTABLE_CACHE_MAX) {
  if (!key || val == null) return;
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** Park live view into `laneViews` and restore the next lane's parked chrome. */
function setSelectedLane(index, { reveal = false, clearResourceFocus = true } = {}) {
  const next = Number(index);
  if (!Number.isFinite(next)) return false;
  const wasWip = state.changes?.kind === 'wip';
  const changed = switchLaneView(state, next);
  if (changed) {
    state.changesPaintKey = '';
    state.changesTreePaintKey = '';
    state.changesCache = null;
    // Keep #changes mounted when switching between dirty lanes in WIP mode to avoid slide-in flash;
    // always close #file-stage so the prior lane's diff never lingers.
    const stayWipMounted = wasWip && state.changes?.kind === 'wip' && Boolean(laneByIndex(next)?.dirty);
    if (!stayWipMounted) hideChangesDom();
    hideFilePaneDom();
  }
  if (clearResourceFocus) {
    state.infraFor = null;
    state.baselineFor = null;
  }
  if (reveal) {
    revealSelectedLane = true;
    const lane = laneByIndex(next);
    // Unprepared worktrees live under Worktrees — open that section so reveal isn’t a dead end.
    if (lane && !lane.isPrimary && state.board?.hasManifest && !lane.prepared) state.worktreesOpen = true;
    else state.lanesOpen = true;
  }
  return changed;
}

/** Lane indices are list positions — wipe parked views when the worktree set changes. */
function pruneLaneViewsForBoard(board) {
  if (!board?.lanes) {
    state.laneViews = new Map();
    return;
  }
  const live = new Set(board.lanes.map((l) => l.index));
  const map = asLaneViewsMap(state.laneViews);
  let changed = false;
  for (const key of [...map.keys()]) {
    if (!live.has(key)) {
      map.delete(key);
      changed = true;
    }
  }
  if (changed) state.laneViews = map;
  if (!live.has(state.selectedLane)) {
    setSelectedLane(board.lanes[1]?.index ?? board.lanes[0]?.index ?? 0, { clearResourceFocus: false });
  }
}

function parkCurrentLaneView() {
  state.laneViews = putLaneView(state.laneViews, state.selectedLane ?? 0, captureLaneView(state));
}

function resetViewChrome({ preserveDom = false } = {}) {
  const chrome = emptyViewChrome();
  state.selectedLane = chrome.selectedLane;
  state.laneViews = new Map();
  state.changes = null;
  state.filePane = null;
  state.collapsedDirs = new Set();
  state.commitDraft = '';
  state.historyLimit = chrome.historyLimit;
  olderAutoArmed = true;
  state.branchesOpen = chrome.branchesOpen;
  state.conflictRoot = null;
  state.changesPaintKey = '';
  state.changesTreePaintKey = '';
  state.changesCache = null;
  state.pendingGraphScroll = null;
  if (preserveDom) return;
  hideChangesDom();
  hideFilePaneDom();
  closeRunLog();
}

function restoreViewChrome(entry) {
  const chrome = entry
    ? captureViewChrome(entry, entry.graphScrollTop || 0)
    : emptyViewChrome();
  state.laneViews = asLaneViewsMap(chrome.laneViews);
  state.selectedLane = chrome.selectedLane;
  state.changes = chrome.changes ? { ...chrome.changes } : null;
  state.filePane = chrome.filePane ? { ...chrome.filePane } : null;
  state.collapsedDirs = new Set(chrome.collapsedDirs || []);
  state.commitDraft = chrome.commitDraft || '';
  // Keep map entry aligned with live slice after restore.
  syncSelectedIntoLaneViews(state);
  state.historyLimit = chrome.historyLimit || 120;
  // Soft cap still blocks auto when this tab already grew; re-arm for a fresh window.
  olderAutoArmed = true;
  state.branchesOpen = chrome.branchesOpen !== false;
  state.conflictRoot = chrome.conflictRoot || null;
  state.changesPaintKey = '';
  state.changesTreePaintKey = '';
  state.changesCache = null;
  state.pendingGraphScroll = chrome.graphScrollTop || 0;
  // Blank first; paint repopulates the restored lane's chrome without a cross-tab flash.
  hideChangesDom();
  hideFilePaneDom();
}

/** Apply a board only if this tab is still visible; otherwise refresh its warm cache. */
const nonWipSeqByTab = new Map();

function preserveDisplayPaths(target, prev) {
  if (!target) return target;
  if (!target.displayRoot) {
    if (prev?.root === target.root && prev.displayRoot) target.displayRoot = prev.displayRoot;
    else if (pathCache.has(target.root)) target.displayRoot = pathCache.get(target.root);
  }
  for (const l of target.lanes || []) {
    if (l.displayPath) continue;
    const old = prev?.lanes?.find((x) => x.path === l.path);
    if (old?.displayPath) l.displayPath = old.displayPath;
    else if (pathCache.has(l.path)) l.displayPath = pathCache.get(l.path);
  }
  return target;
}

function settleBoard(tabId, root, board, opts) {
  if (!board) return false;
  if (opts?.expectedSeq != null && !boardSeq.accept(tabId, opts.expectedSeq)) return false;
  if (opts?.expectedSeq == null) boardSeq.bump(tabId);
  if (!opts?.fromWip && tabId) nonWipSeqByTab.set(tabId, (nonWipSeqByTab.get(tabId) || 0) + 1);
  if (state.store.activeId === tabId) {
    const merged = mergeTieredBoard(board, state.board);
    const projected = tabId && merged ? wipQueue.projectBoard(tabId, merged) : merged;
    if (
      opts?.selectLane == null
      && opts?.enterLane == null
      && !opts?.forcePaint
      && boardsEqual(state.board, projected)
    ) {
      if (state.board && projected) {
        if (projected.readAt) state.board.readAt = projected.readAt;
        if (projected.tier === 'full') state.board.tier = 'full';
      }
      if (state.prefs.showLaneResources && state.board?.root && !state.settings.open) {
        loadBoardUsage(state.board.root);
      }
      return true;
    }
    applyBoard(board, opts);
    return true;
  }
  const w = state.warmTabs.get(tabId);
  if (w && (!root || w.path === root || board.root === w.path)) {
    const merged = mergeTieredBoard(board, w.board) || board;
    preserveDisplayPaths(merged, w.board);
    w.board = merged;
    if (board.historyLimit) w.historyLimit = board.historyLimit;
  }
  return false;
}

/* ---- Undo (⌘Z) and copy/paste ---- */
const UNDO_MAX = 20;

/** `run` re-applies the inverse and returns a board to settle (or nothing). tabId null = tab-strip action. */
function pushUndo(label, tabId, run, opts) {
  state.undoStack.push({ label, tabId, run, opts });
  if (state.undoStack.length > UNDO_MAX) state.undoStack.shift();
}

async function undoLast() {
  if (el.sheetLayer.classList.contains('open') || !el.paletteLayer.hidden) return;
  // The repo under the New Tab is out of sight; don't change it blind.
  if (state.newTabActive) return;
  if (state.busy) { toast('Wait for the current operation to finish'); return; }
  const active = state.store.activeId;
  const i = state.undoStack.findLastIndex((u) => u.tabId == null || u.tabId === active);
  if (i < 0) { toast('Nothing to undo'); return; }
  const [entry] = state.undoStack.splice(i, 1);
  const root = state.board?.root;
  const opTab = active ? beginOp('undo', entry.label) : null;
  if (active && !opTab) {
    state.undoStack.splice(i, 0, entry);
    toast('Wait for the current operation to finish');
    return;
  }
  try {
    if (opTab) await drainWipBeforeOp(opTab);
    const board = await entry.run();
    if (board) settleBoard(active, root, board, entry.opts);
    toast(`Undid: ${entry.label}`, 'ok');
  } catch (e) {
    toast(String(e?.message || e).replace(/^Error invoking remote method [^:]+:\s*/, ''), 'bad');
  } finally {
    if (opTab) endOp(opTab, 'undo');
  }
}

/* plenum.sh headline reads "Work in plenum.sh with <from>" when the link has ?from=. Name is the git author's first name. */
async function shareLink() {
  closePalette();
  let first = '';
  try {
    const id = await invoke('git.identity.get');
    first = ((id.local?.name || id.global?.name || '').trim().split(/\s+/)[0] || '').slice(0, 40);
  } catch { /* no name: plain link */ }
  copyText('https://plenum.sh/' + (first ? `?from=${encodeURIComponent(first)}` : ''), first ? `link (headline says “with ${first}”)` : 'link');
}

async function copyAccountInvite() {
  closePalette();
  if (!state.team.status?.signedIn) { openTeamSignIn(); return; }
  try {
    const invite = await invoke('team.createInvite');
    const link = await invoke('team.inviteLink', invite.code);
    await copyText(link, 'invite link');
  } catch (err) {
    toast(cleanIpcError(err, 'Couldn’t make an invite'), 'bad');
  }
}

async function copyText(text, what) {
  try {
    await api.invoke('clipboard.write', text);
    toast(`Copied ${what}`, 'ok');
  } catch { toast('Couldn’t copy', 'bad'); }
}

/** ⌘C with no text selected: selected changed files, else the open commit's SHA, else the lane's branch. */
function copyFocused() {
  if (state.newTabActive) return;
  const rows = [...el.changes.querySelectorAll('[data-select-file][aria-selected="true"], [data-select-dir][aria-selected="true"]')];
  if (!el.changes.hidden && rows.length) {
    const paths = rows.map((r) => r.dataset.selectFile || r.dataset.selectDir);
    return copyText(paths.join('\n'), paths.length === 1 ? 'path' : `${paths.length} paths`);
  }
  if (state.changes?.kind === 'commit') return copyText(state.changes.sha, 'SHA');
  const lane = laneByIndex(state.selectedLane);
  if (lane?.branch) return copyText(lane.branch, 'branch name');
}

/** ⌘V outside a text field: a repo path opens that repo, anything else goes to the palette search. */
async function pasteIntoApp(clip) {
  if (el.sheetLayer.classList.contains('open') || state.settings.open || state.branchOverview.open || state.cleanup.open) return;
  const text = String(clip ?? '').trim();
  if (!text || text.includes('\n')) return;
  if (/^(\/|~\/)/.test(text)) return openRepoPath(text);
  openPalette();
  el.paletteInput.value = text;
  renderPalette(text);
}

const isEditable = (n) => Boolean(n?.matches?.('textarea, select, [contenteditable="true"], input:not([type=checkbox]):not([type=radio]):not([type=button])'));
api?.onEdit((cmd, text) => {
  // Menu ⌘C / ⌘V reach us here, not as keydown: route them to the lane terminal when it has focus.
  if (laneTerm?.hasFocus()) {
    if (cmd === 'copy') { const sel = laneTerm.selection(); if (sel) invoke('clipboard.write', sel).catch(() => {}); }
    else if (cmd === 'paste' && text) laneTerm.paste(text);
    return;
  }
  const editable = isEditable(document.activeElement);
  if (cmd === 'undo') return editable ? api.invoke('edit.native', 'undo') : undoLast();
  if (cmd === 'copy') return editable || window.getSelection()?.toString() ? api.invoke('edit.native', 'copy') : copyFocused();
  if (cmd === 'paste') return editable ? api.invoke('edit.native', 'paste') : pasteIntoApp(text);
});

/** Undo for create lane: remove the new worktree (and its branch when we made it) if still untouched. */
function pushCreateLaneUndo(tabId, created, { newBranch }) {
  if (!created) return;
  pushUndo(`create lane ${created.name}`, tabId, async () => {
    const cur = state.board?.lanes.find((l) => l.path === created.path);
    if (!cur) return null;
    if (cur.dirty) throw new Error('That lane has uncommitted changes now. Remove it from the lane menu.');
    let board = await invoke('lane.remove', ...pin(cur.index, { force: true }));
    if (newBranch && created.branch) board = (await api.invoke('branch.delete', ...pin(created.branch)).catch(() => null)) || board;
    return board;
  }, { selectLane: 0 });
}

/** Undo for tab rename / icon / close: put the stored tab back as it was. */
function pushTabRestoreUndo(before, label) {
  const index = state.store.tabs.findIndex((t) => t.id === before.id);
  pushUndo(label, null, async () => {
    applyStore(await invoke('tabs.restore', before, index));
    if (label.startsWith('close')) await selectTab(before.id);
    else paintTabs();
  });
}
const tabLook = (t) => JSON.stringify([t?.title, t?.icon, t?.iconManual, t?.favicon, t?.faviconRel]);

const OP_LABELS = {
  create: 'Creating lane',
  checkout: 'Checkout',
  'branch-update': 'Pull',
  'branch-push': 'Push',
  push: 'Push',
  forcePush: 'Force push',
  pull: 'Pull',
  rebase: 'Rebase',
  merge: 'Merge',
  finish: 'Finish',
  commit: 'Commit',
  revert: 'Discarding',
  applyHunk: 'Updating hunk',
  clean: 'Cleaning',
  amend: 'Amending',
  reset: 'Resetting',
  revertCommit: 'Reverting',
  cherryPick: 'Cherry-picking',
  stash: 'Stash',
  stashPop: 'Pop stash',
  stashApply: 'Apply stash',
  stashDrop: 'Drop stash',
  stashClear: 'Clear stashes',
  repair: 'Preparing lane',
  cleanup: 'Cleaning up',
  undo: 'Undoing',
  up: 'Starting',
  down: 'Stopping',
  test: 'Testing',
  remove: 'Removing',
  history: 'Loading history',
};

function beginOp(act, detail, lane) {
  const id = state.store.activeId;
  if (!id || state.opsByTab.has(id)) return null;
  state.opsByTab.set(id, { act, detail: detail || '', phase: '', ...(lane != null ? { lane } : {}) });
  state.busy = true;
  if (act) setActionBusy(act, true);
  paintOpBusy();
  return id;
}

function endOp(tabId, act) {
  if (tabId) state.opsByTab.delete(tabId);
  state.busy = state.opsByTab.has(state.store.activeId);
  if (act && state.store.activeId === tabId) setActionBusy(act, false);
  paintOpBusy();
}

/** These acts also busy the action button itself (spinner). Strip still shows for all board ops. */
const INLINE_BUSY_ACTS = new Set(['shared.up', 'shared.down', 'shared.restart', 'infra.up', 'infra.down', 'baseline.down', 'up', 'down', 'test', 'stash', 'stashPop', 'stashApply', 'stashDrop', 'stashClear', 'commit', 'stage', 'unstage', 'pull', 'push', 'forcePush']);

function ensureOpStrip(host) {
  let clip = document.getElementById('op-strip-clip');
  let bar = document.getElementById('op-busy');
  if (!clip) {
    clip = document.createElement('div');
    clip.id = 'op-strip-clip';
    clip.className = 'op-strip-clip';
    bar = document.createElement('div');
    bar.id = 'op-busy';
    bar.className = 'op-busy';
    bar.setAttribute('aria-live', 'polite');
    clip.appendChild(bar);
    host.appendChild(clip);
  } else if (clip.parentElement !== host) {
    host.appendChild(clip);
  }
  return { clip, bar: bar || document.getElementById('op-busy') };
}

function hideOpStrip(bar) {
  if (!bar || (!bar.classList.contains('is-in') && bar.hidden)) {
    if (bar) {
      bar.hidden = true;
      bar.classList.remove('is-in', 'is-out');
      bar.innerHTML = '';
      bar._hideGen = (bar._hideGen || 0) + 1;
    }
    return;
  }
  const gen = (bar._hideGen = (bar._hideGen || 0) + 1);
  bar.classList.remove('is-in');
  bar.classList.add('is-out');
  const done = () => {
    if (bar._hideGen !== gen || bar.classList.contains('is-in')) return;
    bar.removeEventListener('transitionend', onEnd);
    bar.hidden = true;
    bar.classList.remove('is-out');
    bar.innerHTML = '';
  };
  const onEnd = (e) => {
    if (e.target === bar && e.propertyName === 'transform') done();
  };
  bar.addEventListener('transitionend', onEnd);
  setTimeout(done, 280);
}

function paintOpBusy() {
  const host = el.graph || el.main || document.body;
  const { bar } = ensureOpStrip(host);
  const op = state.opsByTab.get(state.store.activeId);
  // Lane being rebased gets a spinner in its row (css: .lane-row.is-rebasing).
  document.querySelectorAll('.lane-row.is-rebasing').forEach((r) => r.classList.remove('is-rebasing'));
  if (op?.lane != null && /^rebase/.test(op.act)) document.querySelector(`.lane-row[data-lane="${op.lane}"]`)?.classList.add('is-rebasing');
  if (!op?.act) {
    hideOpStrip(bar);
    el.body?.classList.remove('is-busy');
    return;
  }
  el.body?.classList.add('is-busy');
  const label = OP_LABELS[op.act] || 'Working';
  const detailText = op.phase || op.detail;
  const detail = detailText
    ? `<span class="detail" title="${esc(detailText)}">${esc(detailText)}</span>`
    : '';
  const next = `<i class="spinner" aria-hidden="true"></i><span class="label">${esc(label)}</span>${detail}`;
  const wasIn = bar.classList.contains('is-in') && !bar.hidden;
  bar._hideGen = (bar._hideGen || 0) + 1; // cancel any in-flight hide
  bar.hidden = false;
  bar.innerHTML = next;
  if (!wasIn) {
    bar.classList.remove('is-out');
    void bar.offsetWidth;
    bar.classList.add('is-in');
  }
}

/** Pin IPC to the repo root that started the call (survives tab switches). */
function pin(...args) {
  const root = state.board?.root;
  return root ? [...args, { __root: root }] : args;
}

async function warmRefresh(id) {
  if (typeof document !== 'undefined' && document.hidden) return;
  if (state.loading || (state.store.activeId && state.opsByTab.has(state.store.activeId))) return;
  const e = state.warmTabs.get(id);
  if (!e || e.frozen || wipQueue.hasPendingTab(id)) return;
  if (shouldFreeze(e.leftAt, Date.now(), state.warmTtlMs)) {
    markFrozen(e);
    return;
  }
  const seq = boardSeq.current(id);
  try {
    const board = await api.invoke('board.get', e.path, {
      historyLimit: e.historyLimit || 120,
      tier: 'light',
    });
    if (!board || !boardSeq.accept(id, seq) || wipQueue.hasPendingTab(id)) return;
    const cur = state.warmTabs.get(id);
    if (!cur || cur.frozen) return;
    const merged = mergeTieredBoard(board, cur.board) || board;
    preserveDisplayPaths(merged, cur.board);
    cur.board = merged;
    if (board.historyLimit) cur.historyLimit = board.historyLimit;
    if (state.store.activeId === id) {
      const projected = wipQueue.projectBoard(id, merged);
      if (!boardsEqual(state.board, projected)) applyBoard(board, { keepSeq: true });
    }
  } catch { /* silent */ }
}

async function applyBoard(board, { selectLane, enterLane, skipGraph = false, skipFilePane = false, keepSeq = false, tabSwitch = false } = {}) {
  const prev = state.board;
  const tabId = state.store.activeId;
  if (!keepSeq && tabId) boardSeq.bump(tabId);
  board = mergeTieredBoard(board, prev);
  if (tabId && board) board = wipQueue.projectBoard(tabId, board);
  state.board = board;
  if (board && pendingLaneReminder?.root === board.root) {
    const req = pendingLaneReminder;
    pendingLaneReminder = null;
    setTimeout(() => showLaneReminder(req).catch(() => {}), 0);
  }
  if (board) {
    state.loading = false;
    state.loadingSoft = false;
    state.loadError = null;
    clearTimeout(loadingTimer);
    el.body.classList.remove('is-tab-loading-soft');
    if (board.historyLimit) state.historyLimit = board.historyLimit;
    // Paint immediately; fill pretty paths synchronously from cache when warm.
    preserveDisplayPaths(board, prev);
    if (enterLane != null) state.enteringLanes.add(enterLane);
    const prevPaths = prev ? new Set(prev.lanes.map((l) => l.path)) : null;
    const nextPaths = new Set(board.lanes.map((l) => l.path));
    // Indices are worktree list positions; a removed worktree renumbers the rest.
    const removedWorktree = Boolean(prevPaths && [...prevPaths].some((p) => !nextPaths.has(p)));
    if (removedWorktree) state.laneViews = new Map();
    else pruneLaneViewsForBoard(board);
    const wantLane = selectLane != null ? selectLane : state.selectedLane;
    const laneOk = board.lanes.some((l) => l.index === wantLane);
    setSelectedLane(
      laneOk ? wantLane : (board.lanes[1]?.index ?? board.lanes[0]?.index ?? 0),
      { clearResourceFocus: false },
    );
    if (prev) {
      for (const l of board.lanes) {
        if (!l.isPrimary && !prevPaths.has(l.path)) state.enteringLanes.add(l.index);
      }
    }
  }
  if (tabSwitch) el.body.classList.add('is-tab-switching');
  syncResourceNotices(board);
  paint({ skipGraph, skipFilePane });
  if (board) loadRemindersIfChanged(board);
  if (state.pendingGraphScroll != null) {
    const rows = el.graph?.querySelector('.rows');
    if (rows) {
      rows.scrollTop = state.pendingGraphScroll;
      state.pendingGraphScroll = null;
    }
  }
  maybeStartTour();
  requestAnimationFrame(() => {
    state.enteringLanes.clear();
    state.flashMarks.clear();
    if (state.pendingGraphScroll != null) {
      const rows = el.graph?.querySelector('.rows');
      if (rows) rows.scrollTop = state.pendingGraphScroll;
      state.pendingGraphScroll = null;
    }
    const op = state.opsByTab.get(state.store.activeId);
    if (op?.act) setActionBusy(op.act, true);
    if (tabSwitch) {
      requestAnimationFrame(() => el.body.classList.remove('is-tab-switching'));
    }
  });
  if (board?.root) {
    if (prev?.root !== board.root || tabSwitch) {
      syncReconcileState(board.root);
    }
    if (state.prefs.showLaneResources && !state.settings.open) {
      const prevRunning = (prev?.lanes || []).filter((l) => l.running).length;
      const nextRunning = (board.lanes || []).filter((l) => l.running).length;
      loadBoardUsage(board.root, { force: !prev || prev.root !== board.root || prevRunning !== nextRunning || tabSwitch });
    }
    const tabId = state.store.activeId;
    const root = board.root;
    if (!board.displayRoot) {
      prettyPath(board.root).then((p) => {
        if (state.store.activeId !== tabId || state.board?.root !== root) return;
        if (state.board.displayRoot !== p) {
          state.board.displayRoot = p;
          paintHeader();
        }
      }).catch(() => {});
    }
    const missingLanes = (board.lanes || []).filter((l) => !l.displayPath);
    if (missingLanes.length) {
      Promise.all(missingLanes.map(async (l) => {
        const p = await prettyPath(l.path);
        return { path: l.path, displayPath: p };
      })).then((rows) => {
        if (state.store.activeId !== tabId || state.board?.root !== root) return;
        let changed = false;
        for (const row of rows) {
          const lane = state.board.lanes.find((l) => l.path === row.path);
          if (lane && lane.displayPath !== row.displayPath) {
            lane.displayPath = row.displayPath;
            changed = true;
          }
        }
        if (changed) {
          paintPanel();
          paintHeader();
        }
      }).catch(() => {});
    }
  }
}

function paint(opts) {
  try {
    paintInner(opts);
  } finally {
    syncMarkScreens();
  }
}

/** Switching lanes scrolls the graph to that lane's tip (or its WIP row). Not on tab switch / first paint. */
let followed = null;
function followSelectedLane() {
  const prev = followed;
  followed = { root: state.board?.root, lane: state.selectedLane };
  if (!prev || prev.root !== followed.root || prev.lane === followed.lane || state.pendingGraphScroll != null) return;
  requestAnimationFrame(() => {
    const g = el.graph;
    (g?.querySelector('.row.current-tip') || g?.querySelector('.row.wip.selected-lane'))
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}

function paintInner({ skipGraph = false, skipFilePane = false, laneSwitch = false } = {}) {
  syncResourcesPolling();
  paintTabs();
  const overviewOpen = state.branchOverview.open;
  const cleanupOpen = state.cleanup.open;
  el.settings.hidden = !state.settings.open;
  if (el.branchOverview) el.branchOverview.hidden = !overviewOpen;
  if (el.cleanup) el.cleanup.hidden = !cleanupOpen;
  el.body.classList.toggle('settings-open', state.settings.open);
  el.body.classList.toggle('branch-overview-open', overviewOpen);
  el.body.classList.toggle('cleanup-open', cleanupOpen);
  if (state.settings.open) {
    // Settings owns the body; the board repaints on close.
    el.body.classList.remove('is-tab-loading-soft');
    closeRunLog();
    for (const n of [el.empty, el.loading, el.laneHead, el.panel, el.main, el.changes]) n.hidden = true;
    if (el.branchOverview) el.branchOverview.hidden = true;
    if (el.cleanup) el.cleanup.hidden = true;
    return;
  }
  if (overviewOpen) {
    el.body.classList.remove('is-tab-loading-soft');
    closeRunLog();
    for (const n of [el.empty, el.loading, el.laneHead, el.panel, el.main, el.changes]) n.hidden = true;
    if (el.cleanup) el.cleanup.hidden = true;
    renderBranchOverview();
    return;
  }
  if (cleanupOpen) {
    el.body.classList.remove('is-tab-loading-soft');
    closeRunLog();
    for (const n of [el.empty, el.loading, el.laneHead, el.panel, el.main, el.changes]) n.hidden = true;
    if (el.branchOverview) el.branchOverview.hidden = true;
    renderCleanup();
    return;
  }
  const tab = activeTab();
  // Empty state is for "no tabs" or the New Tab. A selected tab without a board yet is
  // loading - never the empty screen (that was the dogfood bug).
  // New Tab covers the repo without closing its changes pane / run log, so they come back.
  el.body.classList.toggle('new-tab-open', Boolean(tab && state.newTabActive));
  if (!tab || state.newTabActive) {
    el.body.classList.remove('is-tab-loading-soft');
    if (el.empty.hidden) paintRecents();
    el.empty.hidden = false;
    el.loading.hidden = true;
    el.laneHead.hidden = true;
    el.panel.hidden = true;
    el.main.hidden = true;
    if (!tab) {
      closeChanges();
      closeRunLog();
    }
    maybeStartTour();
    return;
  }
  if (!state.board) {
    if (state.loadingSoft && !state.loadError && el.loading.hidden) {
      return;
    }
    el.body.classList.remove('is-tab-loading-soft');
    el.empty.hidden = true;
    el.laneHead.hidden = true;
    el.panel.hidden = true;
    el.main.hidden = true;
    closeChanges();
    closeRunLog();
    el.loading.hidden = false;
    if (state.loadError) {
      el.loadingTitle.textContent = 'Couldn’t open repository';
      el.loadingPath.textContent = state.loadError.path || tab.path || '';
      if (el.loadingErrorMsg) {
        el.loadingErrorMsg.textContent = state.loadError.message || 'Check that the folder exists and is a git repository.';
        el.loadingErrorMsg.hidden = false;
      }
      if (el.loadingErrorActions) el.loadingErrorActions.hidden = false;
      if (el.loadingRetry) el.loadingRetry.hidden = !tab.path;
    } else {
      if (el.loadingErrorMsg) el.loadingErrorMsg.hidden = true;
      if (el.loadingErrorActions) el.loadingErrorActions.hidden = true;
      if (!state.loading) {
        el.loadingTitle.textContent = 'Opening repository…';
        el.loadingPath.textContent = tab.path || '';
      }
    }
    return;
  }
  el.body.classList.remove('is-tab-loading-soft');
  el.empty.hidden = true;
  el.loading.hidden = true;
  el.laneHead.hidden = false;
  el.panel.hidden = false;
  el.main.hidden = false;
  // #198: right-side WIP pane follows lane focus (graph already does via #184).
  {
    const next = followWipChangesToLane(
      state.changes,
      state.selectedLane,
      laneByIndex(state.selectedLane),
    );
    if (next.switched || next.closed) {
      state.changes = next.changes;
      state.changesPaintKey = '';
      state.changesTreePaintKey = '';
      clearFileStage();
      if (next.closed) {
        el.changes.hidden = true;
        el.changes.innerHTML = '';
        delete el.changes.dataset.wipLane;
        el.body.classList.remove('with-changes');
      }
    }
  }
  paintPanel();
  paintHeader();
  paintProjectMap();
  if (!skipGraph || !el.graph?.querySelector('.rows .row')) paintBoardGraph({ laneSwitch });
  followSelectedLane();
  if (state.changes) paintChanges({ skipFilePane });
  else if (!el.changes.hidden || !el.fileStage.hidden) closeChanges();
  // Drawer picks its own lane via the header select — do not snap to board selection.
  if (state.runLog && !laneSwitch) paintRunLog().catch(() => {});
  else if (!state.runLog && el.runLog && !el.runLog.hidden) closeRunLog();
  const op = state.opsByTab.get(state.store.activeId);
  if (op?.act) setActionBusy(op.act, true);
  queueLaneSuggest();
}

let laneSuggestSeq = 0;
function laneSuggestKey(lane) {
  if (!lane) return '';
  const dirty = (lane.dirtyFiles || []).map((f) => f.path).join('\0');
  return `${state.board?.root || ''}:${lane.path}:${lane.head || ''}:${lane.ahead || 0}:${dirty}`;
}

async function queueLaneSuggest() {
  const lane = laneByIndex(state.selectedLane);
  if (!lane || lane.isPrimary || !laneHasResources(lane)) {
    if (state.laneSuggest) { state.laneSuggest = null; }
    return;
  }
  const key = laneSuggestKey(lane);
  if (state.laneSuggest?.key === key) {
    const hint = state.laneSuggest.data ? suggestHint(lane.selection, state.laneSuggest.data) : '';
    if (hint === (state.laneSuggest.hint || '')) return;
    state.laneSuggest = { ...state.laneSuggest, hint };
    paint({ skipGraph: true, skipFilePane: true });
    return;
  }
  const mine = ++laneSuggestSeq;
  const data = await api.invoke('lane.suggest', ...pin(lane.index)).catch(() => null);
  if (mine !== laneSuggestSeq) return;
  const prev = state.laneSuggest?.hint || '';
  const hint = data ? suggestHint(laneByIndex(lane.index)?.selection ?? lane.selection, data) : '';
  state.laneSuggest = { key, data, hint };
  if (hint !== prev) paint({ skipGraph: true, skipFilePane: true });
}

let olderObserver = null;
let olderScrollBound = null;
let olderRetryTimer = null;
/** One silent auto page per continuous foot intersection; button when false. */
let olderAutoArmed = true;
let olderFailStreak = 0;
/** Overlay a thin scrollbar — no reserved gutter; only while scrolling. */
function bindOverlayScrollThumb(scroller, host, thumbClass) {
  if (!scroller || !host) return;
  let thumb = host.querySelector(`:scope > .${thumbClass}`);
  if (!thumb) {
    thumb = document.createElement('div');
    thumb.className = thumbClass;
    thumb.setAttribute('aria-hidden', 'true');
    host.appendChild(thumb);
  }
  // Rows persist across paints; panel-scroll is recreated — skip only when already bound.
  if (scroller.dataset.overlayScrollBound === thumbClass) return;
  scroller.dataset.overlayScrollBound = thumbClass;

  let hideTimer = null;
  const syncThumb = () => {
    const { scrollTop, scrollHeight, clientHeight } = scroller;
    if (scrollHeight <= clientHeight + 1) {
      thumb.classList.remove('is-visible');
      return;
    }
    const topOffset = scroller.offsetTop;
    const trackH = clientHeight;
    const thumbH = Math.max(20, Math.round(trackH * (clientHeight / scrollHeight)));
    const maxTop = Math.max(0, trackH - thumbH);
    const range = scrollHeight - clientHeight;
    const top = topOffset + (range > 0 ? (scrollTop / range) * maxTop : 0);
    thumb.style.height = `${thumbH}px`;
    thumb.style.transform = `translateY(${top}px)`;
    thumb.classList.add('is-visible');
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      thumb.classList.remove('is-visible');
      hideTimer = null;
    }, 900);
  };

  scroller.addEventListener('scroll', syncThumb, { passive: true });
}

function bindGraphScrollReveal(rowsEl) {
  const graph = rowsEl?.closest('.graph') || el.graph;
  bindOverlayScrollThumb(rowsEl, graph, 'graph-scroll-thumb');
}

function bindPanelScrollReveal(scrollEl) {
  bindOverlayScrollThumb(scrollEl, el.panel, 'panel-scroll-thumb');
}

/** True when the graph scroller is within `px` of the bottom (load-older trigger). */
function nearOlderBottom(rowsEl, px = 96) {
  if (!rowsEl) return false;
  return rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < px;
}

function detachOlderSentinel() {
  if (olderObserver) {
    olderObserver.disconnect();
    olderObserver = null;
  }
  if (olderScrollBound) {
    olderScrollBound.el.removeEventListener('scroll', olderScrollBound.fn);
    olderScrollBound = null;
  }
  if (olderRetryTimer) {
    clearTimeout(olderRetryTimer);
    olderRetryTimer = null;
  }
}

function olderGateOpts() {
  return {
    historyHasMore: Boolean(state.board?.historyHasMore),
    loadingOlder: Boolean(state.loadingOlder),
    historyLimit: state.historyLimit || HISTORY_PAGE,
    autoArmed: olderAutoArmed,
  };
}

function scheduleOlderRetry(ms = 250, { afterFail = false, force = false } = {}) {
  if (olderRetryTimer) return;
  if (afterFail && olderFailStreak >= 5) return;
  olderRetryTimer = setTimeout(() => {
    olderRetryTimer = null;
    if (force) {
      loadOlderHistory({ force: true });
      return;
    }
    // Silent retries never climb past the soft gate while paused.
    if (canAutoLoadOlder(olderGateOpts())) loadOlderHistory();
  }, ms);
}

function attachOlderSentinel(rowsEl) {
  detachOlderSentinel();
  olderFailStreak = 0;
  if (!rowsEl || !state.board?.commits?.length) return;

  // End of local history — say so clearly instead of a silent dead stop.
  if (!state.board.historyHasMore) {
    const end = document.createElement('div');
    end.className = 'load-older history-end';
    end.dataset.historyEnd = '1';
    end.setAttribute('role', 'status');
    end.innerHTML = '<span>End of history</span>';
    rowsEl.appendChild(end);
    return;
  }

  const gate = olderGateOpts();
  const showControl = shouldShowLoadOlderControl(gate);
  const foot = showControl ? document.createElement('button') : document.createElement('div');
  foot.className = 'load-older';
  foot.dataset.loadOlder = '1';
  foot.setAttribute('aria-live', 'polite');
  if (showControl) {
    foot.type = 'button';
    foot.setAttribute('aria-label', 'Load older commits');
    foot.innerHTML = state.loadingOlder
      ? `<i class="spinner btn-spin" aria-hidden="true"></i><span>Loading older…</span>`
      : '<span>Load older</span>';
    foot.addEventListener('click', (e) => {
      e.preventDefault();
      loadOlderHistory({ force: true });
    });
  } else {
    // Keep a real node so the sentinel has layout; empty flex boxes can miss IO in Electron.
    foot.innerHTML = state.loadingOlder
      ? `<i class="spinner btn-spin" aria-hidden="true"></i><span>Loading older…</span>`
      : '<span class="sr-only">Load older commits</span>';
  }
  rowsEl.appendChild(foot);

  const tryAuto = () => {
    if (!nearOlderBottom(rowsEl)) return;
    if (canAutoLoadOlder(olderGateOpts())) loadOlderHistory();
  };

  // rootMargin pulls the trigger early so the last rows aren't a dead zone.
  olderObserver = new IntersectionObserver((entries) => {
    const hit = entries.some((e) => e.isIntersecting);
    if (!hit) {
      // Foot left the viewport — arm one more silent page when it returns (soft cap still applies).
      olderAutoArmed = true;
      return;
    }
    if (canAutoLoadOlder(olderGateOpts())) loadOlderHistory();
  }, { root: rowsEl, rootMargin: '0px 0px 96px 0px', threshold: 0 });
  olderObserver.observe(foot);

  // Backup: IO does not re-fire if the foot stays intersecting after a failed/busy attempt.
  const onScroll = () => tryAuto();
  rowsEl.addEventListener('scroll', onScroll, { passive: true });
  olderScrollBound = { el: rowsEl, fn: onScroll };

  if (!showControl) requestAnimationFrame(tryAuto);
}

let tabDragId = null;
let tabDidDrag = false;

async function applyTabOrder(fromId, overId, after) {
  if (!fromId || !overId || fromId === overId) return;
  const tabs = [...state.store.tabs];
  const from = tabs.findIndex((t) => t.id === fromId);
  if (from < 0) return;
  const [moved] = tabs.splice(from, 1);
  let insert = tabs.findIndex((t) => t.id === overId);
  if (insert < 0) return;
  if (after) insert += 1;
  tabs.splice(insert, 0, moved);
  const oldIds = state.store.tabs.map((t) => t.id);
  const store = await invoke('tabs.reorder', tabs.map((t) => t.id));
  applyStore(store);
  paintTabs();
  pushUndo('move tab', null, async () => {
    applyStore(await invoke('tabs.reorder', oldIds));
    paintTabs();
  });
  toast('Moved tab', 'ok', { undo: true });
}

/** Spare room tabs should keep before we reclaim the search label. */
const SEARCH_COLLAPSE_CUSHION = 48;
let searchLabelWidth = 0;

function tabsPreferredWidth() {
  const scroller = el.tabstripScroll;
  if (!scroller) return 0;
  const gap = parseFloat(getComputedStyle(scroller).gap) || 0;
  const tabs = scroller.querySelectorAll('.tab');
  let need = 0;
  for (const n of tabs) need += n.offsetWidth;
  if (tabs.length > 1) need += gap * (tabs.length - 1);
  if (el.tabAdd) {
    const stripGap = el.tabstrip ? (parseFloat(getComputedStyle(el.tabstrip).gap) || 0) : gap;
    need += el.tabAdd.offsetWidth + stripGap;
  }
  return need;
}

/** Collapse the palette label when open tabs need the room; expand when they don't. */
function syncSearchCollapse() {
  const btn = el.searchbtn;
  if (!btn) return;
  const label = btn.querySelector('span');
  if (label && !btn.classList.contains('compact')) {
    const gap = parseFloat(getComputedStyle(btn).gap) || 0;
    searchLabelWidth = label.offsetWidth + gap;
  }
  const labelW = searchLabelWidth || 160;
  const need = tabsPreferredWidth();
  const avail = el.tabstrip.clientWidth;
  if (btn.classList.contains('compact')) {
    if (need + SEARCH_COLLAPSE_CUSHION <= avail - labelW) btn.classList.remove('compact');
  } else if (need + SEARCH_COLLAPSE_CUSHION > avail) {
    btn.classList.add('compact');
  }
  syncTabScrollFades();
}

/**
 * Max scroll from tab boxes only. Active-tab ear ::before/::after are absolute and
 * inflate scrollWidth, which used to flash the left arrow on the rightmost tab.
 */
function tabStripScrollMax(scroller = el.tabstripScroll) {
  if (!scroller) return 0;
  const tabs = scroller.querySelectorAll('.tab');
  if (!tabs.length) return 0;
  const last = tabs[tabs.length - 1];
  const padRight = parseFloat(getComputedStyle(scroller).paddingRight) || 0;
  return Math.max(0, last.offsetLeft + last.offsetWidth + padRight - scroller.clientWidth);
}

function syncTabScrollFades() {
  const scroller = el.tabstripScroll;
  if (!scroller) return;
  const max = tabStripScrollMax(scroller);
  // Pin to start when tabs fit; ear overhang can leave a stray scrollLeft.
  if (max <= 2 && scroller.scrollLeft !== 0) scroller.scrollLeft = 0;
  const canLeft = max > 2 && scroller.scrollLeft > 2;
  const canRight = max > 2 && scroller.scrollLeft < max - 2;
  if (el.tabScrollPrev) el.tabScrollPrev.hidden = !canLeft;
  if (el.tabScrollNext) el.tabScrollNext.hidden = !canRight;
  if (el.tabstripEdgeLeft) el.tabstripEdgeLeft.hidden = !canLeft;
  if (el.tabstripEdgeRight) el.tabstripEdgeRight.hidden = !canRight;
  el.tabstrip?.classList.toggle('has-scroll', canLeft || canRight);
}

function scrollTabsBy(dir) {
  const scroller = el.tabstripScroll;
  if (!scroller) return;
  const step = Math.max(120, Math.round(scroller.clientWidth * 0.7));
  scroller.scrollBy({ left: dir * step, behavior: 'smooth' });
}

function scrollActiveTabIntoView() {
  const scroller = el.tabstripScroll;
  const active = scroller?.querySelector('.tab.active');
  if (!scroller || !active) {
    syncTabScrollFades();
    return;
  }
  const max = tabStripScrollMax(scroller);
  if (max <= 2) {
    if (scroller.scrollLeft !== 0) scroller.scrollLeft = 0;
    syncTabScrollFades();
    return;
  }
  // Manual nearest-inline scroll so absolute ears / scroll-padding don't nudge.
  const sRect = scroller.getBoundingClientRect();
  const tRect = active.getBoundingClientRect();
  const pad = 8;
  if (tRect.left < sRect.left + pad) {
    scroller.scrollLeft -= (sRect.left + pad) - tRect.left;
  } else if (tRect.right > sRect.right - pad) {
    scroller.scrollLeft += tRect.right - (sRect.right - pad);
  }
  syncTabScrollFades();
}

let lastTabsRenderSig = '';
let lastTabsActiveId = null;
let lastTabsLoadingId = null;
let lastTabsNewTabActive = false;
const closingTabIds = new Set();
let activeTabEditCancel = null;

/** Active-tab melt silhouette (titlebar overlay — outside the scroll clip). */
const TAB_SIL_R = 8;
const TAB_SIL_DROP = 2;
let tabSilRo = null;
let tabSilRoTarget = null;
let tabSilRaf = 0;

function buildTabSilhouette(w, tabH) {
  const R = TAB_SIL_R;
  const hairY = tabH + 0.5;
  const W = w + 2 * R;
  const L = R;
  const Right = R + w;
  const viewH = tabH + 1 + TAB_SIL_DROP;
  const outline = [
    `M 0 ${hairY}`,
    `A ${R} ${R} 0 0 0 ${L} ${hairY - R}`,
    `L ${L} ${R}`,
    `A ${R} ${R} 0 0 1 ${L + R} 0`,
    `L ${Right - R} 0`,
    `A ${R} ${R} 0 0 1 ${Right} ${R}`,
    `L ${Right} ${hairY - R}`,
    `A ${R} ${R} 0 0 0 ${W} ${hairY}`,
  ].join(' ');
  const fill = `${outline} L ${W} ${viewH} L 0 ${viewH} Z`;
  return { W, H: viewH, outline, fill };
}

function clearTabSilhouetteObserver() {
  if (tabSilRo) {
    tabSilRo.disconnect();
    tabSilRo = null;
  }
  tabSilRoTarget = null;
}

function scheduleTabSilhouetteSync() {
  if (tabSilRaf) return;
  tabSilRaf = requestAnimationFrame(() => {
    tabSilRaf = 0;
    syncTabSilhouette();
  });
}

function syncTabSilhouette() {
  const layer = el.tabSilLayer;
  const bar = el.titlebar;
  if (!layer || !bar) return;

  const active = el.tabstripScroll?.querySelector('.tab.active');
  if (!active) {
    clearTabSilhouetteObserver();
    layer.replaceChildren();
    return;
  }

  if (tabSilRoTarget !== active) {
    clearTabSilhouetteObserver();
    tabSilRoTarget = active;
    if (typeof ResizeObserver !== 'undefined') {
      tabSilRo = new ResizeObserver(() => scheduleTabSilhouetteSync());
      tabSilRo.observe(active);
    }
  }

  const tabRect = active.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  const w = Math.max(1, Math.round(tabRect.width));
  const h = Math.max(1, Math.round(tabRect.height));
  const s = buildTabSilhouette(w, h);
  const left = tabRect.left - barRect.left - TAB_SIL_R;
  const top = tabRect.top - barRect.top;

  let wrap = layer.firstElementChild;
  if (!wrap || !wrap.classList.contains('tab-sil')) {
    layer.replaceChildren();
    wrap = document.createElement('div');
    wrap.className = 'tab-sil';
    wrap.setAttribute('aria-hidden', 'true');
    layer.appendChild(wrap);
  }
  wrap.style.left = `${left}px`;
  wrap.style.top = `${top}px`;
  wrap.style.width = `${s.W}px`;
  wrap.style.height = `${s.H}px`;
  wrap.innerHTML = `<svg width="${s.W}" height="${s.H}" viewBox="0 0 ${s.W} ${s.H}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="${s.fill}" fill="var(--canvas)"/>
      <path d="${s.outline}" fill="none" stroke="var(--hairline)" stroke-width="1" stroke-linejoin="round"/>
    </svg>`;
}

function tabsRenderSignature(tabs = state.store.tabs) {
  const fav = state.prefs?.tabFavicons !== false ? '1' : '0';
  // Only presence of the New Tab pill changes strip structure; active flips toggle in place.
  const newTab = state.newTab ? '1' : '0';
  return `${fav}${newTab}\n${tabs.map((t) => `${t.id}\0${t.title}\0${t.icon || ''}\0${t.iconManual ? 1 : 0}\0${t.favicon || ''}`).join('\n')}`;
}

function paintTabs({ force = false } = {}) {
  // With no repo tabs the window already is the new tab; a pill would just repeat it.
  if (!state.store.tabs.length) state.newTab = state.newTabActive = false;
  const activeId = state.store.activeId;
  const loadingId = state.loading && activeId ? activeId : null;
  const newTabActive = Boolean(state.newTab && state.newTabActive);
  const sig = tabsRenderSignature(state.store.tabs);
  const existing = el.tabstripScroll.children;
  const expectedCount = state.store.tabs.length + (state.newTab ? 1 : 0);
  if (
    !force
    && sig === lastTabsRenderSig
    && existing.length === expectedCount
  ) {
    if (
      activeId === lastTabsActiveId
      && loadingId === lastTabsLoadingId
      && newTabActive === lastTabsNewTabActive
    ) return;
    const activeChanged = activeId !== lastTabsActiveId || newTabActive !== lastTabsNewTabActive;
    for (let i = 0; i < state.store.tabs.length; i += 1) {
      const btn = existing[i];
      const t = state.store.tabs[i];
      const isActive = t.id === activeId && !newTabActive;
      if (!btn.classList.contains('renaming')) {
        btn.classList.toggle('active', isActive);
        btn.classList.toggle('is-loading', t.id === loadingId);
        if (isActive) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      }
    }
    if (state.newTab && existing[state.store.tabs.length]) {
      const pill = existing[state.store.tabs.length];
      pill.classList.toggle('active', newTabActive);
      if (newTabActive) pill.setAttribute('aria-current', 'page');
      else pill.removeAttribute('aria-current');
    }
    lastTabsActiveId = activeId;
    lastTabsLoadingId = loadingId;
    lastTabsNewTabActive = newTabActive;
    if (activeChanged) {
      requestAnimationFrame(() => {
        scrollActiveTabIntoView();
        syncTabSilhouette();
      });
    } else {
      scheduleTabSilhouetteSync();
    }
    return;
  }

  if (activeTabEditCancel) activeTabEditCancel();

  const frag = document.createDocumentFragment();
  for (const t of state.store.tabs) {
    const isActive = t.id === state.store.activeId && !state.newTabActive;
    const btn = document.createElement('button');
    btn.className = `tab${isActive ? ' active' : ''}${t.id === loadingId ? ' is-loading' : ''}`;
    btn.type = 'button';
    btn.dataset.id = t.id;
    btn.draggable = true;
    if (isActive) btn.setAttribute('aria-current', 'page');
    btn.appendChild(tabGlyph(t));
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = t.title;
    btn.appendChild(title);
    const liveTab = () => state.store.tabs.find((x) => x.id === t.id) || t;
    const close = document.createElement('span');
    close.className = 'close';
    close.setAttribute('role', 'button');
    close.tabIndex = 0;
    close.setAttribute('aria-label', `Close ${t.title}`);
    close.title = 'Close tab';
    close.appendChild(icon('x', 'sm'));
    close.addEventListener('mousedown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(liveTab()); });
    close.addEventListener('dblclick', (e) => e.stopPropagation());
    close.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        closeTab(liveTab());
      }
    });
    btn.appendChild(close);
    btn.addEventListener('click', () => {
      if (tabDidDrag) { tabDidDrag = false; return; }
      selectTab(t.id);
    });
    btn.addEventListener('dblclick', (e) => {
      if (e.target.closest('.close')) return;
      e.preventDefault();
      openTabEdit(liveTab(), btn, { mode: 'rename' });
    });
    btn.addEventListener('auxclick', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(liveTab()); }
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openCtxMenu(e.clientX, e.clientY, liveTab(), btn);
    });
    btn.addEventListener('dragstart', (e) => {
      if (e.target.closest('.close')) { e.preventDefault(); return; }
      tabDragId = t.id;
      tabDidDrag = false;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', t.id);
      btn.classList.add('dragging');
    });
    btn.addEventListener('dragend', () => {
      tabDragId = null;
      btn.classList.remove('dragging');
      el.tabstripScroll.querySelectorAll('.tab.drop-before, .tab.drop-after').forEach((n) => {
        n.classList.remove('drop-before', 'drop-after');
      });
    });
    btn.addEventListener('dragover', (e) => {
      if (!tabDragId || tabDragId === t.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const mid = btn.getBoundingClientRect().left + btn.offsetWidth / 2;
      const after = e.clientX > mid;
      btn.classList.toggle('drop-after', after);
      btn.classList.toggle('drop-before', !after);
      el.tabstripScroll.querySelectorAll('.tab').forEach((n) => {
        if (n !== btn) n.classList.remove('drop-before', 'drop-after');
      });
    });
    btn.addEventListener('dragleave', () => {
      btn.classList.remove('drop-before', 'drop-after');
    });
    btn.addEventListener('drop', async (e) => {
      e.preventDefault();
      const fromId = tabDragId || e.dataTransfer.getData('text/plain');
      const after = btn.classList.contains('drop-after');
      btn.classList.remove('drop-before', 'drop-after');
      if (!fromId || fromId === t.id) return;
      tabDidDrag = true;
      try { await applyTabOrder(fromId, t.id, after); } catch { /* toasted */ }
    });
    frag.appendChild(btn);
  }
  lastTabsRenderSig = sig;
  lastTabsActiveId = activeId;
  lastTabsLoadingId = loadingId;
  lastTabsNewTabActive = newTabActive;
  if (state.newTab) frag.appendChild(newTabPill());
  el.tabstripScroll.replaceChildren(frag);

  requestAnimationFrame(() => {
    syncSearchCollapse();
    scrollActiveTabIntoView();
    syncTabSilhouette();
  });
}

function newTabPill() {
  const btn = document.createElement('button');
  btn.className = `tab new-tab${state.newTabActive ? ' active' : ''}`;
  btn.type = 'button';
  if (state.newTabActive) btn.setAttribute('aria-current', 'page');
  btn.appendChild(icon('plenum', 'sm'));
  const title = document.createElement('span');
  title.className = 'tab-title';
  title.textContent = 'New Tab';
  btn.appendChild(title);
  const close = document.createElement('span');
  close.className = 'close';
  close.setAttribute('role', 'button');
  close.tabIndex = 0;
  close.setAttribute('aria-label', 'Close new tab');
  close.title = `Close (${MOD}W)`;
  close.appendChild(icon('x', 'sm'));
  close.addEventListener('mousedown', (e) => e.stopPropagation());
  close.addEventListener('click', (e) => { e.stopPropagation(); closeNewTab(); });
  close.addEventListener('dblclick', (e) => e.stopPropagation());
  close.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      closeNewTab();
    }
  });
  btn.appendChild(close);
  btn.addEventListener('click', openNewTab);
  btn.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeNewTab(); } });
  return btn;
}

function openNewTab() {
  activeTabEditCancel?.();
  closePushChoice();
  if (state.cleanup.open) closeCleanup({ repaint: false });
  if (state.branchOverview.open) closeBranchOverview({ repaint: false });
  state.settings.open = false;
  state.newTab = state.newTabActive = state.store.tabs.length > 0;
  paint();
}

function closeNewTab() {
  if (!state.newTab) return;
  state.newTab = state.newTabActive = false;
  paint();
}

async function paintRecents() {
  const box = el.emptyRecents;
  if (!box || !api) return;
  let list = [];
  try { list = await api.invoke('tabs.recents'); } catch { /* quiet: recents are a convenience */ }
  box.hidden = !list.length;
  box.innerHTML = list.length ? `
    <h2 class="empty-recents-head">Recent</h2>
    <ul class="empty-recents-list">${list.map((r) => `
      <li class="recent-row">
        <button class="recent-open" type="button" data-recent="${esc(r.path)}" title="${esc(r.path)}">
          ${iconHTML(r.kind === 'project' ? 'stack' : 'folder-simple', 'sm')}
          <span class="recent-name">${esc(r.title)}</span>
          <span class="recent-path">${esc(r.display || r.path)}</span>
        </button>
        <button class="recent-remove" type="button" data-recent-remove="${esc(r.path)}" aria-label="Remove ${esc(r.title)} from recent" title="Remove from recent">${iconHTML('x', 'sm')}</button>
      </li>`).join('')}
    </ul>` : '';
}

async function closeTab(tab) {
  if (!tab || closingTabIds.has(tab.id)) return;
  closingTabIds.add(tab.id);
  try {
    const wasActive = tab.id === state.store.activeId;
    if (wasActive) {
      state.switchSeq += 1;
      state.loadError = null;
    }
    dropWarm(tab.id);
    state.opsByTab.delete(tab.id);
    state.pendingFinishByTab.delete(tab.id);
    state.refreshingByTab.delete(tab.id);
    state.loudRefreshByTab.delete(tab.id);
    refreshCoalescer.clear(tab.id);
    const before = { ...tab };
    pushTabRestoreUndo(before, `close ${tab.title}`);
    let res;
    try {
      res = await invoke('tabs.close', tab.id);
    } catch (e) {
      // Store mutation succeeds before tabs.close loads the next tab's board; sync store if next tab failed.
      const store = await invoke('tabs.list').catch(() => null);
      if (store) applyStore(store);
      if (wasActive) {
        const nextTab = activeTab();
        state.board = null;
        state.loadError = nextTab
          ? {
              message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
              path: nextTab.path || '',
            }
          : null;
        paint();
      } else {
        paintTabs();
      }
      return;
    }
    applyStore(res.store);
    toast(`Closed ${tab.title}`, 'ok', { undo: true });
    if (!wasActive) {
      paintTabs();
      return;
    }
    const nextId = res.store.activeId;
    const nextTab = nextId ? res.store.tabs.find((t) => t.id === nextId) : null;
    const warm = nextId ? state.warmTabs.get(nextId) : null;
    state.busy = Boolean(nextId && state.opsByTab.has(nextId));
    if (!nextTab) {
      resetViewChrome();
      state.board = null;
      setLoading(false);
      paint();
      if (state.settings.open) syncSettingsAfterTabSwitch();
    } else if (warm?.board) {
      restoreViewChrome(warm);
      if (warm.timerId) { clearInterval(warm.timerId); warm.timerId = null; }
      applyBoard(warm.board, { selectLane: warm.selectedLane, tabSwitch: true });
      if (state.settings.open) syncSettingsAfterTabSwitch();
      if (warm.frozen) {
        warm.frozen = false;
        warm.leftAt = Date.now();
        await refresh();
      } else {
        refresh().catch(() => {});
      }
    } else {
      const seq = state.switchSeq;
      resetViewChrome({ preserveDom: el.loading.hidden });
      state.board = null;
      setLoading(true, 'Opening repository…', nextTab.path || '', { soft: true });
      paintTabs();
      if (state.settings.open) syncSettingsAfterTabSwitch({ afterSelect: false });
      try {
        const board = await api.invoke('board.get', nextTab.path, { historyLimit: state.historyLimit || 120, tier: 'local' });
        if (seq !== state.switchSeq || state.store.activeId !== nextId) return;
        setLoading(false);
        applyBoard(board, { selectLane: board.lanes[1]?.index ?? 0, tabSwitch: true });
        if (state.settings.open) syncSettingsAfterTabSwitch();
        if (board?.root) {
          triggerBackgroundFetch(nextId, board.root, nonWipSeqByTab.get(nextId) || 0, { checkOrigin: true, force: true });
        }
      } catch (e) {
        if (seq !== state.switchSeq || state.store.activeId !== nextId) return;
        state.board = null;
        state.loadError = {
          message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
          path: nextTab.path || '',
        };
        setLoading(false);
        paint();
        if (state.settings.open) syncSettingsAfterTabSwitch();
      }
    }
  } finally {
    closingTabIds.delete(tab.id);
  }
}

function openCtxMenu(x, y, tab, anchor) {
  const { menu, add, addSep } = ctxMenuAt(x, y);
  add('Edit…', () => openTabEdit(tab, anchor, { mode: 'both' }), { icon: 'pencil-simple' });
  add('Set Icon…', () => openTabEdit(tab, anchor, { mode: 'icon' }), { icon: 'globe-simple' });
  addSep();
  add('Close Tab', () => closeTab(tab), { icon: 'x', danger: true });
  attachCtxMenu(menu);
}

/**
 * Edit a repo tab inline and/or pick its icon.
 * mode: 'rename' (inline text only), 'icon' (popover only), or 'both' (inline text + popover).
 */
function openTabEdit(tabArg, anchor, { mode = 'both' } = {}) {
  if (activeTabEditCancel) activeTabEditCancel();
  document.querySelector('.rename-pop')?.remove();
  const tab = state.store.tabs.find((t) => t.id === tabArg?.id) || tabArg;
  const btn = el.tabstrip.querySelector(`.tab[data-id="${CSS.escape(tab.id)}"]`) || anchor;
  if (!btn || !btn.isConnected || !state.store.tabs.some((t) => t.id === tab.id)) return;
  const wantRename = mode === 'rename' || mode === 'both';
  const wantIcon = mode === 'icon' || mode === 'both';
  const autoOn = state.prefs.tabFavicons !== false;
  // 'auto' | 'image' | preset name
  let chosen = tab.iconManual
    ? (tab.favicon && autoOn ? 'image' : (tab.icon || 'folder-simple'))
    : (autoOn ? 'auto' : (tab.icon || 'folder-simple'));
  let saving = false;
  let pickingImage = false;
  let closed = false;
  let docMouseTimer = null;
  let wrap = null;
  let input = null;
  let pop = null;

  const imgGlyph = (src) => {
    const img = document.createElement('img');
    img.className = 'tab-favicon';
    img.alt = '';
    img.draggable = false;
    img.src = src;
    return img;
  };
  const autoGlyph = () => {
    if (tab.favicon && autoOn) return imgGlyph(tab.favicon);
    return icon(tab.icon || 'folder-simple', 'sm');
  };
  const previewGlyph = () => {
    if (chosen === 'auto') return autoGlyph();
    if (chosen === 'image' && tab.favicon) return imgGlyph(tab.favicon);
    return icon(chosen, 'sm');
  };

  const syncBtnState = () => {
    const isActive = tab.id === state.store.activeId && !state.newTabActive;
    const isLoading = Boolean(state.loading && tab.id === state.store.activeId);
    btn.classList.toggle('active', isActive);
    btn.classList.toggle('is-loading', isLoading);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  };

  const cleanup = () => {
    closed = true;
    if (docMouseTimer) { clearTimeout(docMouseTimer); docMouseTimer = null; }
    document.removeEventListener('mousedown', onDocMouseDown);
    document.removeEventListener('keydown', onDocKeyDown, true);
    pop?.remove();
    if (activeTabEditCancel === cancel) activeTabEditCancel = null;
  };

  const iconArgForChoice = (choice) => {
    if (choice === 'image') return undefined;
    if (choice === 'auto') return tab.iconManual ? 'auto' : undefined;
    if (choice !== (tab.icon || 'folder-simple') || !tab.iconManual || tab.favicon) return choice;
    return undefined;
  };

  const applyImmediateIcon = async (nextChoice) => {
    if (saving) return;
    saving = true;
    cleanup();
    const iconArg = iconArgForChoice(nextChoice);
    if (iconArg == null) return;
    try {
      const store = await invoke('tabs.setIcon', tab.id, iconArg);
      applyStore(store);
      if (tabLook(store.tabs.find((t) => t.id === tab.id)) !== tabLook(tab)) {
        pushTabRestoreUndo({ ...tab }, 'tab icon');
        toast('Tab icon updated', 'ok', { undo: true });
      }
      paintTabs();
    } catch {
      paintTabs();
    }
  };

  if (wantRename) {
    wrap = document.createElement('div');
    wrap.className = 'tab renaming';
    wrap.setAttribute('aria-label', 'Renaming repository tab');
    wrap.dataset.id = tab.id;
    input = document.createElement('input');
    input.type = 'text';
    input.className = 'input';
    input.value = tab.title;
    input.setAttribute('aria-label', 'Repository display name');
    input.spellcheck = false;
    wrap.appendChild(previewGlyph());
    wrap.appendChild(input);
  }

  let paintIcons = () => {};
  const syncPreview = () => {
    if (wrap && input) wrap.replaceChildren(previewGlyph(), input);
    paintIcons();
  };

  if (wantIcon) {
    pop = document.createElement('div');
    pop.className = 'rename-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', `Icon for ${tab.title}`);
    const grid = document.createElement('div');
    grid.className = 'icon-grid inline';
    const keepInputFocus = (el) => {
      if (wantRename) el.addEventListener('mousedown', (e) => e.preventDefault());
    };
    paintIcons = () => {
      grid.replaceChildren();
      if (autoOn) {
        const autoBtn = document.createElement('button');
        autoBtn.type = 'button';
        autoBtn.className = 'icon-auto';
        autoBtn.title = 'Auto: use repo favicon when found';
        autoBtn.setAttribute('aria-label', 'Auto: use repo favicon when found');
        if (chosen === 'auto') autoBtn.classList.add('on');
        autoBtn.appendChild(autoGlyph());
        const tag = document.createElement('span');
        tag.className = 'icon-auto-tag';
        tag.textContent = 'A';
        autoBtn.appendChild(tag);
        keepInputFocus(autoBtn);
        autoBtn.addEventListener('click', () => {
          if (!wantRename) { applyImmediateIcon('auto'); return; }
          chosen = 'auto';
          syncPreview();
          input.focus();
        });
        grid.appendChild(autoBtn);
        if (chosen === 'image' && tab.favicon) {
          const imgBtn = document.createElement('button');
          imgBtn.type = 'button';
          imgBtn.className = 'icon-auto on';
          imgBtn.title = 'Custom image from repo';
          imgBtn.setAttribute('aria-label', 'Custom image from repo');
          imgBtn.appendChild(imgGlyph(tab.favicon));
          keepInputFocus(imgBtn);
          imgBtn.addEventListener('click', () => {
            if (!wantRename) cleanup();
            else input.focus();
          });
          grid.appendChild(imgBtn);
        }
      }
      for (const name of TAB_ICONS) {
        const b = document.createElement('button');
        b.type = 'button';
        if (name === chosen) b.classList.add('on');
        b.setAttribute('aria-label', name);
        b.appendChild(icon(name, 'sm'));
        keepInputFocus(b);
        b.addEventListener('click', () => {
          if (!wantRename) { applyImmediateIcon(name); return; }
          chosen = name;
          syncPreview();
          input.focus();
        });
        grid.appendChild(b);
      }
    };
    paintIcons();
    pop.appendChild(grid);
    if (autoOn) {
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'rename-pick-image';
      pick.textContent = 'Choose image from repo…';
      keepInputFocus(pick);
      pick.addEventListener('click', async () => {
        pickingImage = true;
        cleanup();
        if (wrap) {
          const title = input.value.trim() || tab.title;
          syncBtnState();
          wrap.replaceWith(btn);
          try {
            if (title !== tab.title) {
              const before = { ...tab };
              applyStore(await invoke('tabs.rename', tab.id, title));
              pushTabRestoreUndo(before, 'rename tab');
            }
          } catch { /* toasted */ }
          paintTabs();
        }
        const fresh = state.store.tabs.find((t) => t.id === tab.id) || tab;
        await openTabImageSheet(fresh);
      });
      pop.appendChild(pick);
    }
    document.body.appendChild(pop);
  }

  const placePop = (anchorEl) => {
    if (!pop) return;
    const r = anchorEl.getBoundingClientRect();
    pop.style.position = 'fixed';
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.zIndex = '40';
    const maxLeft = Math.max(8, window.innerWidth - pop.offsetWidth - 8);
    pop.style.left = `${Math.max(8, Math.min(r.left, maxLeft))}px`;
  };

  const finish = async (commit) => {
    if (saving || pickingImage) return;
    saving = true;
    cleanup();
    if (!wantRename) return;
    if (!commit) {
      syncBtnState();
      wrap.replaceWith(btn);
      return;
    }
    const nextTitle = input.value.trim() || tab.title;
    // Optimistic: put the real tab back immediately so rename doesn't stutter (#85).
    const titleNode = btn.querySelector('.tab-title');
    if (titleNode) titleNode.textContent = nextTitle;
    const closeNode = btn.querySelector('.close');
    if (closeNode) closeNode.setAttribute('aria-label', `Close ${nextTitle}`);
    syncBtnState();
    wrap.replaceWith(btn);
    try {
      const iconArg = wantIcon ? iconArgForChoice(chosen) : undefined;
      if (nextTitle === tab.title && iconArg == null) return;
      const store = await invoke('tabs.rename', tab.id, nextTitle, iconArg);
      applyStore(store);
      if (tabLook(store.tabs.find((t) => t.id === tab.id)) !== tabLook(tab)) {
        pushTabRestoreUndo({ ...tab }, 'rename tab');
        toast(wantIcon && iconArg != null ? 'Updated tab' : 'Renamed tab', 'ok', { undo: true });
      }
      // Rebuild only when glyph/look changed; title already matches the strip.
      if (iconArg != null) paintTabs();
    } catch {
      paintTabs();
    }
  };

  const cancel = () => finish(false);
  activeTabEditCancel = cancel;

  const onDocMouseDown = (ev) => {
    if (wrap?.contains(ev.target) || pop?.contains(ev.target)) return;
    if (el.sheetLayer?.classList.contains('open')) return;
    finish(wantRename);
  };
  const onDocKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    }
  };

  if (wantRename) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    btn.replaceWith(wrap);
    placePop(wrap);
    input.focus();
    input.select();
  } else {
    placePop(btn);
    const focusTarget = pop.querySelector('.icon-grid button.on') || pop.querySelector('.icon-grid button');
    focusTarget?.focus();
  }
  document.addEventListener('keydown', onDocKeyDown, true);
  docMouseTimer = setTimeout(() => {
    docMouseTimer = null;
    if (!closed) document.addEventListener('mousedown', onDocMouseDown);
  }, 0);
}

/** Modal: pick a PNG / JPEG / SVG from the checkout as the tab icon. */
async function openTabImageSheet(tab) {
  openSheet(`
    <form class="modal wide" role="dialog" aria-labelledby="tab-img-title">
      <div class="eyebrow">${iconHTML('globe-simple', 'sm')}Tab icon</div>
      <h1 id="tab-img-title">Choose an image</h1>
      <p>PNG, JPEG, or SVG in this repo. Names with icon / logo / glyph rise to the top. Skips node_modules and build folders.</p>
      <div class="tab-image-scroll" data-tab-images>
        <div class="muted">Scanning…</div>
      </div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
      </div>
    </form>`);
  const root = el.sheetLayer.querySelector('[data-tab-images]');
  let images = [];
  try {
    images = await invoke('tabs.listImages', tab.id);
  } catch {
    root.innerHTML = `<div class="muted">Couldn’t scan the repo.</div>`;
    return;
  }
  if (!images.length) {
    root.innerHTML = `<div class="muted">No PNG, JPEG, or SVG found. Drop a logo.png or favicon.svg in the project.</div>`;
    return;
  }
  const suggested = images.filter((x) => x.suggested);
  const rest = images.filter((x) => !x.suggested);
  const mountSection = (title, items) => {
    if (!items.length) return;
    const head = document.createElement('div');
    head.className = 'tab-image-section';
    head.textContent = title;
    root.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'tab-image-grid';
    for (const item of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tab-image-opt';
      b.title = item.rel;
      b.setAttribute('aria-label', item.rel);
      const img = document.createElement('img');
      img.src = item.fileUrl;
      img.alt = '';
      b.appendChild(img);
      const cap = document.createElement('span');
      cap.textContent = item.rel;
      b.appendChild(cap);
      b.addEventListener('click', async () => {
        try {
          const before = { ...(state.store.tabs.find((t) => t.id === tab.id) || tab) };
          applyStore(await invoke('tabs.setImage', tab.id, item.rel));
          closeSheet();
          paintTabs();
          pushTabRestoreUndo(before, 'tab icon');
          toast('Tab icon updated', 'ok', { undo: true });
        } catch { /* toasted */ }
      });
      grid.appendChild(b);
    }
    root.appendChild(grid);
  };
  root.replaceChildren();
  mountSection('Suggested', suggested);
  if (rest.length) mountSection(suggested.length ? 'All' : 'Images', rest);
  else if (!suggested.length) mountSection('Images', images);
}


// Same pencil + count as the graph's WIP row; only on lane cards, not the header.
function laneWipHTML(l) {
  const n = Number(l.dirty) || 0;
  return n ? `<span class="lane-wip" title="${n} uncommitted file${n === 1 ? '' : 's'}">${iconHTML('pencil-simple', 'sm')}<span class="mono">${n}</span></span>` : '';
}

const PAUSED_OP_LABEL = { rebase: 'rebasing', merge: 'merging', 'cherry-pick': 'cherry-picking', revert: 'reverting' };
// Spinner in front of the label while a rebase is on the lane, running or stopped.
const opLabelHTML = (op) => `${op === 'rebase' ? '<i class="spinner btn-spin op-spin" aria-hidden="true"></i>' : ''}${esc(PAUSED_OP_LABEL[op] || 'paused')}`;

function laneMemBadgeHTML(lu) {
  if (!lu) return '';
  const tip = lu.heavy ? `${lu.formatted} · Heavy (> 25% of memory budget)` : `${lu.formatted} memory in use`;
  return `<span class="lane-mem mono${lu.heavy ? ' heavy' : ''}" data-lane-mem title="${esc(tip)}">${esc(lu.formatted)}</span>`;
}

function baselineMemHTML(usage) {
  if (!usage || usage.unsupported) return '';
  const insts = (usage.instances || []).filter((i) => !i.shared && !i.lane && i.measured !== false && Number.isFinite(i.rssBytes));
  if (!insts.length) return '';
  const rssBytes = insts.reduce((n, i) => n + (Number(i.rssBytes) || 0), 0);
  return laneMemBadgeHTML({
    rssBytes,
    formatted: formatBytes(rssBytes),
    heavy: Number(usage.budgetBytes) > 0 && rssBytes > Number(usage.budgetBytes) * 0.25,
  });
}

function sharedMemHTML(usage) {
  if (!usage || usage.unsupported) return '';
  const insts = (usage.instances || []).filter((i) => i.shared && i.measured !== false && Number.isFinite(i.rssBytes));
  if (!insts.length) return '';
  const rssBytes = insts.reduce((n, i) => n + (Number(i.rssBytes) || 0), 0);
  return laneMemBadgeHTML({
    rssBytes,
    formatted: formatBytes(rssBytes),
    heavy: false,
  });
}

function panelUsageFootHTML(b) {
  if (!state.prefs.showLaneResources || !b?.root) return '';
  const sum = usageTotalSummary(state.laneUsageByRoot.get(b.root));
  if (!sum) return '';
  return `<div class="panel-usage-foot${sum.overBudget ? ' over' : ''}" data-panel-usage-total title="Total memory across running services (${esc(sum.totalFormatted)} of ${esc(sum.budgetFormatted)} budget)">
    <span class="panel-usage-label">${iconHTML('gauge', 'sm')}<span>Memory</span></span>
    <span class="mono">${esc(sum.totalFormatted)} / ${esc(sum.budgetFormatted)}</span>
  </div>`;
}

function laneRowHTML(l, b, selected, { infraOn = false, treeCls = '', sub = '' } = {}) {
  sub = sub || projectLaneSub(l);
  const enter = state.enteringLanes.has(l.index) ? ' enter' : '';
  const flash = state.flashMarks.has(l.index) ? ' flash' : '';
  const rs = laneRunState(l);
  // Long-lived lanes (kept open on purpose) get their own icon; the colour still shows readiness.
  const ic = iconHTML(l.longLived ? 'calendar-check' : 'stack');
  const ll = l.longLived ? 'Long-lived: no old-lane reminders. ' : '';
  let mark;
  if (l.readiness === 'working') mark = `<span class="mark working${flash}" title="${ll}Working: uncommitted changes.${runStateTitle(rs)}">${ic}${runBadgeHTML(rs)}</span>`;
  else if (l.readiness === 'safe') mark = `<span class="mark safe${flash}" title="${ll}Safe to remove: merged, tree clean.${runStateTitle(rs)}">${ic}${runBadgeHTML(rs)}</span>`;
  else mark = `<span class="mark unmerged${flash}" title="${ll}Not merged yet.${runStateTitle(rs)}">${ic}${runBadgeHTML(rs)}</span>`;
  const meta = l.operation
    ? `<span class="meta bad" title="${esc(l.operation)} is stopped half-way · select the lane and use Resolve">${opLabelHTML(l.operation)}</span>`
    : rs === 'failed'
    ? `<span class="meta bad" title="Last run failed · open the terminal for output">failed</span>`
    : (l.warnings?.length
      ? `<span class="meta warn" title="${esc(firstLine(l.warnings[0].message))}">notice</span>`
      : (l.readiness === 'safe' ? `<span class="meta ok">merged</span>` : `<span class="meta"></span>`));
  const mem = state.prefs.showLaneResources && b?.root
    ? laneMemBadgeHTML(laneUsageFor(state.laneUsageByRoot.get(b.root), l))
    : '';
  const isSelected = l.index === selected;
  const hasStrip = isSelected && !infraOn;
  const rowCls = hasStrip ? ' selected' : (isSelected ? ' current' : '');
  // #185: one strip under the selected lane inside Lanes — section height stays put when switching.
  return `<div class="lane-block${hasStrip ? ' selected' : ''}${treeCls}">
    ${sub
    ? `<button class="lane-row lane-row-two-line${enter}${rowCls}" type="button" data-lane="${l.index}" aria-pressed="${isSelected}" title="${esc(l.name)}">
      ${mark}<span class="lane-stack"><span class="lane-main"><span class="name">${esc(l.name)}</span>${meta}${laneWipHTML(l)}${mem}</span><span class="protected-sub" title="${esc(sub)}">${esc(sub)}</span></span>
    </button>`
    : `<button class="lane-row${enter}${rowCls}" type="button" data-lane="${l.index}" aria-pressed="${isSelected}" title="${esc(l.name)}">
      ${mark}<span class="lane-main"><span class="name">${esc(l.name)}</span>${meta}${laneWipHTML(l)}${mem}</span>
    </button>`}
    ${hasStrip ? laneRunHTML(l) : ''}
  </div>`;
}

const RUN_STATE_LABEL = { running: 'Running', starting: 'Starting…', failed: 'Failed', stopped: 'Stopped' };

/** Small knock-out badge on a row mark: running / starting / failed. Stopped stays calm (no badge). */
function runBadgeHTML(rs) {
  if (!rs || rs === 'stopped') return '';
  return `<b class="run-badge ${rs}" role="img" aria-label="${RUN_STATE_LABEL[rs]}"></b>`;
}

function runStateTitle(rs) {
  return rs && rs !== 'stopped' ? ` ${RUN_STATE_LABEL[rs]}.` : '';
}

/** Infra holds the panel strip only while the user stays on the lane they targeted it from. */
function infraTargeted(b = state.board) {
  return Boolean(b?.shared?.configured || b?.resourceTree?.infra) && state.infraFor === `${b.root}#${state.selectedLane}`;
}

function targetInfra() {
  state.branchFilter = '';
  state.baselineFor = null;
  state.infraFor = `${state.board?.root}#${state.selectedLane}`;
  paint();
}

/** The Plenum-started baseline row holds the strip like Infra does (resource recipes only). */
function baselineTargeted(b = state.board) {
  return Boolean(b?.resourceTree?.baseline) && state.baselineFor === `${b.root}#${state.selectedLane}`;
}

function targetBaseline() {
  state.infraFor = null;
  state.baselineFor = `${state.board?.root}#${state.selectedLane}`;
  paint();
}

const TREE_STATE_LABEL = { running: 'Running', starting: 'Starting…', failed: 'Failed', stopped: 'Stopped' };
const TREE_META_CLS = { running: 'ok', starting: 'warn', failed: 'bad' };

/** Infrastructure root for a recipe whose infra is `shared: true` resources (no top-level `shared:`). */
function resInfraRowHTML(infra, on, hasKids) {
  const rs = infra.state;
  const names = infra.resources.join(' · ');
  const mem = state.prefs.showLaneResources && state.board?.root
    ? sharedMemHTML(state.laneUsageByRoot.get(state.board.root))
    : '';
  return `<div class="lane-block infra-root${hasKids ? ' has-kids' : ''}${on ? ' selected' : ''}" data-res-infra>
    <button class="lane-row infra-row${on ? ' selected' : ''}" type="button" data-infra aria-pressed="${on}" title="${esc(`Infrastructure · ${TREE_STATE_LABEL[rs]}${infra.external ? ' outside Plenum' : ''}\nShared by every lane: ${names}`)}">
      <span class="mark infra ${rs}">${iconHTML('plugs-connected')}${runBadgeHTML(rs)}</span>
      <span class="lane-main"><span class="name">Infrastructure</span><span class="meta ${TREE_META_CLS[rs] || ''}">${esc(names)}</span>${mem}</span>
    </button>
    ${on ? `<div class="lane-run">${resInfraPowerHTML(infra)}</div>` : ''}
  </div>`;
}

function resInfraPowerHTML(infra) {
  const rs = infra.state;
  if (infra.external) {
    const tip = 'Plenum stops only what it started';
    return `<span class="lane-run-tip" title="${tip}"><button class="iconbtn power" type="button" disabled aria-label="Stop infrastructure (${tip})">${iconHTML('power')}</button></span>`;
  }
  if (rs === 'stopped') return `<button class="iconbtn power" type="button" data-infra-act="up" data-busy-act="infra.up" title="Stopped · Start" aria-label="Start infrastructure" aria-pressed="false">${iconHTML('power')}</button>`;
  return `<button class="iconbtn power ${POWER_TONE[rs] || ''}" type="button" data-infra-act="down" data-busy-act="infra.down" title="${esc(RUN_STATE_LABEL[rs])} · Stop" aria-label="Stop infrastructure" aria-pressed="true">${iconHTML('power')}</button>`;
}

/** The Plenum-started baseline (e.g. `backend`): lanes that borrow it nest under this row. */
function baselineRowHTML(base, on, cls) {
  const rs = base.state;
  const name = base.resources.join(' · ') || 'baseline';
  const icons = state.board?.manifestSummary?.resourceIcons || {};
  // plenum = Plenum started it for lanes; user = you started it (app, CLI or MCP); external = it was already running.
  const by = { plenum: 'started by Plenum', user: 'started by you' }[base.startedBy] || 'already running outside Plenum';
  const canStop = base.startedBy !== 'external' && rs !== 'stopped';
  const stopTip = base.startedBy === 'external' ? 'Plenum stops only what it started' : 'Already stopped';
  // `rev` is set while it runs from Plenum's own checkout of the base branch.
  const at = base.rev ? `${base.branch} @ ${base.rev}${base.behind > 0 ? ` · ${base.behind} behind` : ''}` : '';
  const sub = rs === 'running' ? (at ? `${at} · ${by}` : `shared · ${by}`) : `${TREE_STATE_LABEL[rs]} · ${by}`;
  const from = base.rev
    ? `One copy Plenum runs from the last commit on ${base.branch} for every lane that doesn’t change it, never your uncommitted edits.${base.behind > 0 ? ' Stop it to move to the latest commit (lanes using it stop too).' : ''}`
    : 'One copy Plenum starts for every lane that doesn’t change it.';
  const title = `Shared ${name} · ${TREE_STATE_LABEL[rs]}${at ? ` · ${at}` : ''}\n${from}`;
  return `<div class="lane-block tree-parent${cls}${on ? ' selected' : ''}" data-baseline-row>
    <button class="lane-row lane-row-two-line${on ? ' selected' : ''}" type="button" data-baseline aria-pressed="${on}" title="${esc(title)}">
      <span class="mark infra ${rs}">${iconHTML(resourceIcon(icons[base.resources[0]]))}${runBadgeHTML(rs)}</span>
      <span class="lane-stack">
        <span class="lane-main"><span class="name">${esc(name)}</span>${state.prefs.showLaneResources && state.board?.root ? baselineMemHTML(state.laneUsageByRoot.get(state.board.root)) : ''}</span>
        <span class="protected-sub" title="${esc(sub)}">${esc(sub)}</span>
      </span>
    </button>
    ${on ? `<div class="lane-run">${canStop
    ? `<button class="iconbtn power ${POWER_TONE[rs] || ''}" type="button" data-baseline-act="down" data-busy-act="baseline.down" title="Stop the shared ${esc(name)}" aria-label="Stop the shared ${esc(name)}" aria-pressed="true">${iconHTML('power')}</button>`
    : `<span class="lane-run-tip" title="${esc(stopTip)}"><button class="iconbtn power" type="button" disabled aria-label="Stop ${esc(name)} (${esc(stopTip)})">${iconHTML('power')}</button></span>`}</div>` : ''}
  </div>`;
}

/** Scroll the selected lane into view on the next panel paint (after a selection or a settled change). */
let revealSelectedLane = false;
/** Whether the last panel paint showed the load state ("Applying changes"). */
let panelShowedReconcile = false;

/** `${root}#${lanePath}` → the lane's resource line when no change was being applied. */
const settledResLabels = new Map();

/**
 * Lanes body for a recipe with resources (`board.resourceTree`): Infrastructure root → Protected
 * (with its borrowers when it shares) → the Plenum-started baseline with its borrowers → other lanes.
 * Rows stay plain: name plus one line of what the lane runs and borrows.
 */
function resourceTreeHTML({ b, tree, selected, q, primaryBlockFor, visibleLanes, legacyRootFor, infraOn, baselineOn }) {
  const taken = infraOn || baselineOn;
  const visible = new Set(visibleLanes.map((l) => l.index));
  const pick = (idxs) => idxs.filter((i) => visible.has(i)).map((i) => laneByIndex(i)).filter(Boolean);
  // While Plenum applies a change the planner already shows the new bindings: keep the last settled line.
  const applying = Boolean(reconcileProgressModel(state.reconcileByRoot.get(b.root)));
  const subOf = (l) => {
    const label = l.resources?.length ? resourceSetLabel(l.resources) : '';
    const k = `${b.root}#${l.path}`;
    if (!applying) settledResLabels.set(k, label);
    return applying && settledResLabels.has(k) ? settledResLabels.get(k) : label;
  };
  const kidsHTML = (lanes) => lanes.map((l, i) => laneRowHTML(l, b, selected, {
    infraOn: taken, treeCls: ` tree-kid2${i === lanes.length - 1 ? ' last' : ''}`, sub: subOf(l),
  })).join('');
  const items = []; // d1 entries, each a function of its tree classes
  const protKids = pick(tree.protected.lanes);
  if (primaryBlockFor('') && protKids.length) {
    items.push((cls) => `<div class="lane-block tree-group${cls}">${primaryBlockFor(' tree-parent has-kids')}${kidsHTML(protKids)}</div>`);
  } else if (primaryBlockFor('')) {
    items.push((cls) => primaryBlockFor(cls));
  }
  const base = tree.baseline;
  const baseKids = base ? pick(base.lanes) : [];
  if (base && (!q || baseKids.length || base.resources.some((n) => n.toLowerCase().includes(q)))) {
    items.push((cls) => `<div class="lane-block tree-group${cls}">${baselineRowHTML(base, baselineOn, baseKids.length ? ' has-kids' : '')}${kidsHTML(baseKids)}</div>`);
  }
  for (const l of pick(tree.lanes)) {
    items.push((cls) => laneRowHTML(l, b, selected, { infraOn: taken, treeCls: cls, sub: subOf(l) }));
  }
  const showInfra = tree.infra && (!q || 'infrastructure'.includes(q) || tree.infra.resources.some((n) => n.toLowerCase().includes(q)));
  const rootHTML = legacyRootFor(items.length > 0) || (showInfra ? resInfraRowHTML(tree.infra, infraOn, items.length > 0) : '');
  return rootHTML + items.map((fn, i) => fn(rootHTML ? ` infra-kid${i === items.length - 1 ? ' last' : ''}` : ' rootless')).join('');
}

/** Stop the baseline: when lanes use it, a confirm names them (they stop first). */
async function stopBaselineFlow() {
  const base = state.board?.resourceTree?.baseline;
  if (!base || base.startedBy === 'external') return;
  const name = base.resources.join(' · ') || 'baseline';
  const root = state.board?.root;
  const go = async (lanes) => {
    const tabId = beginOp('baseline.down');
    if (!tabId) return;
    let res;
    try {
      res = await invoke('baseline.stop', ...pin({ lanes: lanes.map((l) => l.path) }));
    } catch {
      refresh().catch(() => {}); // invoke already toasted the error
      return;
    } finally {
      endOp(tabId, 'baseline.down');
    }
    if (res?.refused) {
      toast(`The shared ${name} was already running outside Plenum, so Plenum won’t stop it.`, 'warn');
      refresh().catch(() => {});
      return;
    }
    if (res?.confirm) {
      // A lane started using it since the sheet opened: ask again with the current list.
      await refresh().catch(() => {});
      askBaselineStop(name, res.confirm, go);
      return;
    }
    if (settleBoard(tabId, root, res)) {
      state.baselineFor = null;
      paint();
      toast(res.stoppedLanes?.length ? `Stopped the shared ${name} and ${res.stoppedLanes.length} lane${res.stoppedLanes.length === 1 ? '' : 's'}` : `Stopped the shared ${name}`, 'ok');
    }
  };
  const lanes = base.lanes.map((i) => laneByIndex(i)).filter(Boolean).map((l) => ({ path: l.path, name: l.name }));
  if (!lanes.length) { await go([]); return; }
  askBaselineStop(name, lanes, go);
}

/** "a", "a and b", "a, b, and c" */
function andList(xs) {
  return xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`;
}

/** `lanes`: `{ path, name }` of every lane that uses the baseline (they stop first). */
function askBaselineStop(name, lanes, go) {
  const list = lanes.map((l) => `<div class="list-row compact"><div class="name">${esc(l.name)}</div></div>`).join('');
  const n = lanes.length;
  const ownNames = andList([...new Set(lanes.flatMap((x) => ((state.board?.lanes || []).find((l) => l.path === x.path)?.resources || [])
    .filter((r) => r.source === 'own').map((r) => r.name)))]) || 'web';
  openSheet(`
    <form class="modal baseline-stop" role="dialog" aria-labelledby="bl-stop-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}${state.board?.resourceTree?.baseline?.startedBy === 'user' ? 'Started by you' : 'Started by Plenum for your lanes'}</div>
      <h1 id="bl-stop-title">Stop the shared ${esc(name)}?</h1>
      <p>${n === 1 ? 'This lane uses' : `These ${n} lanes use`} it. They stop first, so none keeps running without its ${esc(name)}. ${n === 1 ? 'Its' : 'Their'} ${esc(ownNames)} ${/ and /.test(ownNames) ? 'stop' : 'stops'}; ${n === 1 ? 'its' : 'their'} code and logs stay. Protected and Infrastructure keep running.</p>
      <div class="list" data-bl-lanes>${list}</div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit">Stop the shared ${esc(name)} and ${n === 1 ? 'the lane' : `${n} lanes`}</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form.baseline-stop');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    closeSheet();
    await go(lanes);
  });
}

/** Start a resource recipe's Infrastructure (its `shared: true` resources) without a lane. */
async function startInfraFlow() {
  const tabId = beginOp('infra.up');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const res = await invoke('infra.start', ...pin());
    if (res?.missingSecrets) {
      if (state.store.activeId === tabId) showMissingSecretsSheet(res);
      refresh().catch(() => {});
      return;
    }
    if (res?.sharedError) {
      if (state.store.activeId === tabId) openSharedErrorSheet(res.message || 'Infrastructure failed');
      refresh().catch(() => {});
      return;
    }
    if (settleBoard(tabId, root, res)) toast('Infrastructure ready', 'ok');
  } catch {
    refresh().catch(() => {}); // invoke already toasted the error
  } finally {
    endOp(tabId, 'infra.up');
  }
}

/** What runs on Infrastructure and stops with it: running lanes using it, and the shared backend. */
function infraDependents(b = state.board) {
  const legacy = Boolean(b?.shared?.configured);
  const lanes = (b?.lanes || [])
    .filter((l) => l.running && (legacy || (l.resources || []).some((r) => r.source === 'shared')))
    .map((l) => ({ path: l.path, name: l.name }));
  const base = b?.resourceTree?.baseline;
  const backend = base && base.state !== 'stopped' && base.startedBy !== 'external' ? (base.resources.join(' · ') || 'backend') : null;
  return { lanes, backend };
}

/** Stop Infrastructure: what runs on it (lanes, Protected's stack, the shared backend) stops first. */
async function stopInfraFlow() {
  const root = state.board?.root;
  const go = async (lanes) => {
    const tabId = beginOp('infra.down');
    if (!tabId) return;
    let res;
    try {
      res = await invoke('infra.stop', ...pin({ lanes: lanes.map((l) => l.path) }));
    } catch {
      refresh().catch(() => {}); // invoke already toasted the error
      return;
    } finally {
      endOp(tabId, 'infra.down');
    }
    if (res?.refused) {
      toast('Infrastructure was already running outside Plenum, so Plenum won’t stop it.', 'warn');
      refresh().catch(() => {});
      return;
    }
    if (res?.confirm) {
      // A lane started using it since the sheet opened: ask again with the current list.
      await refresh().catch(() => {});
      askInfraStop({ lanes: res.confirm, backend: infraDependents().backend }, go);
      return;
    }
    if (settleBoard(tabId, root, res)) {
      const n = res.stoppedLanes?.length || 0;
      toast(n ? `Stopped infrastructure and ${n} lane${n === 1 ? '' : 's'}` : 'Stopped infrastructure', 'ok');
    }
  };
  const deps = infraDependents();
  if (!deps.lanes.length && !deps.backend) { await go([]); return; }
  askInfraStop(deps, go);
}

function askInfraStop({ lanes, backend }, go) {
  const rows = [...lanes.map((l) => l.name), ...(backend ? [`Shared ${backend}`] : [])];
  const list = rows.map((name) => `<div class="list-row compact"><div class="name">${esc(name)}</div></div>`).join('');
  const n = rows.length;
  openSheet(`
    <form class="modal infra-stop" role="dialog" aria-labelledby="infra-stop-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Runs on Infrastructure</div>
      <h1 id="infra-stop-title">Stop infrastructure?</h1>
      <p>${n === 1 ? 'This needs' : `These ${n} need`} it, so ${n === 1 ? 'it stops' : 'they stop'} first. Code and logs stay. Starting a lane later starts infrastructure again.</p>
      <div class="list">${list}</div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit">${n === 1 ? 'Stop both' : `Stop all ${n + 1}`}</button>
      </div>
    </form>`);
  el.sheetLayer.querySelector('form.infra-stop').addEventListener('submit', async (e) => {
    e.preventDefault();
    closeSheet();
    await go(lanes);
  });
}

/** `dependents`: `{ path, name }` of active lanes borrowing from Protected. */
function askProtectedStop(lane, dependents) {
  const list = dependents.map((d) => `<div class="list-row compact"><div class="name">${esc(d.name)}</div></div>`).join('');
  const n = dependents.length;
  const lanes = dependents.map((d) => (state.board?.lanes || []).find((l) => l.path === d.path)).filter(Boolean);
  const names = (source, from) => [...new Set(from.flatMap((l) => (l.resources || []).filter((r) => r.source === source).map((r) => r.name)))];
  const lent = andList(names('protected', lanes)) || 'backend';
  const theirs = andList(names('own', lanes)) || 'web';
  const protOwn = andList(names('own', [lane])) || lent;
  const who = andList(dependents.map((d) => d.name));
  openSheet(`
    <form class="modal protected-stop" role="dialog" aria-labelledby="prot-stop-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Lanes use ${esc(lane.name)}’s ${esc(lent)}</div>
      <h1 id="prot-stop-title">Stop ${esc(lane.name)}?</h1>
      <p>${esc(who)} ${n === 1 ? 'uses' : 'use'} ${esc(lane.name)}’s ${esc(lent)}. Plenum starts a shared ${esc(lent)}, restarts ${n === 1 ? 'its' : 'their'} ${esc(theirs)}, then stops ${esc(lane.name)}’s ${esc(protOwn)}.</p>
      <div class="list" data-prot-lanes>${list}</div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit">Move ${n} ${n === 1 ? 'lane' : 'lanes'} and stop ${esc(lane.name)}</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form.protected-stop');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    closeSheet();
    await stopLaneFlow(lane, { confirm: true }).catch(() => {});
  });
}

function resourceHintsList(b) {
  const hints = [];
  const notice = lastResourceNoticeByRoot.get(b?.root);
  if (notice) hints.push({ key: `notice:${notice.id}`, kind: 'notice', message: notice.message, dismiss: true });
  const base = b?.resourceTree?.baseline;
  // Mid-change the tree already shows the new bindings while lanes still use the baseline: no idle hint then.
  const applying = Boolean(reconcileProgressModel(state.reconcileByRoot.get(b?.root)));
  if (!applying && base && base.startedBy === 'plenum' && base.state === 'running' && !base.lanes?.length) {
    const name = base.resources.join(' · ') || 'baseline';
    hints.push({
      key: `baseline:${name}`,
      kind: 'idle',
      startedBy: 'plenum',
      external: false,
      stopKind: 'baseline',
      stopLabel: name,
      message: `The shared ${name} is idle: no lane uses it`,
    });
  }
  for (const h of b?.resourceHints || []) {
    let stopKind = null;
    let stopLaneIndex = null;
    if (!h.external && h.startedBy === 'plenum') {
      const ownerLane = (b.lanes || []).find((l) => l.path === h.owner);
      if (ownerLane) {
        stopKind = 'lane';
        stopLaneIndex = ownerLane.index;
      } else {
        stopKind = 'baseline';
      }
    }
    hints.push({ ...h, stopKind, stopLaneIndex });
  }
  return mergeOwnerHints(hints, b?.root);
}

/**
 * One hint per owner and kind for what Plenum won't stop (Protected's backend and web), e.g.
 * "Protected's backend and web have been running for 8h with no other lanes using it".
 */
function mergeOwnerHints(hints, root) {
  const out = [];
  const groups = new Map();
  for (const h of hints) {
    if (h.stopKind || !h.owner || !h.resource) { out.push(h); continue; }
    const k = `${h.owner}|${h.kind}`;
    if (!groups.has(k)) { groups.set(k, []); out.push(k); }
    groups.get(k).push(h);
  }
  return out.map((x) => {
    if (typeof x !== 'string') return x;
    const g = groups.get(x);
    if (g.length === 1) return g[0];
    const first = g[0];
    const where = first.owner === root ? 'Protected' : (state.board?.lanes || []).find((l) => l.path === first.owner)?.name || 'This lane';
    const dur = formatSince(Math.min(...g.map((h) => h.since || Date.now())));
    const what = `${where}’s ${andList(g.map((h) => h.resource))}`;
    const message = first.kind === 'idle'
      ? `${what} have been idle for ${dur} (no active lanes use them)`
      : `${what} have been running for ${dur}${first.owner === root ? ' with no other lanes using them' : ''}`;
    return { ...first, key: g.map((h) => h.key).join('+'), message };
  });
}

/** "45s", "12m", "8h" since `at`. */
function formatSince(at) {
  const sec = Math.max(1, Math.round((Date.now() - at) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min}m` : `${Math.round(min / 60)}h`;
}

function resourceHintsHTML(b, q = '') {
  const all = resourceHintsList(b);
  const items = q ? all.filter((h) => String(h.message || '').toLowerCase().includes(q)) : all;
  if (!items.length) return '';
  return `<div class="resource-hints" data-resource-hints>${items.map((h) => {
    const stopBtn = h.stopKind === 'baseline'
      ? `<button class="lane-notice-btn resource-hint-stop" type="button" data-hint-stop-baseline title="Stop the idle shared ${esc(h.stopLabel || h.resource || 'backend')}">Stop</button>`
      : h.stopKind === 'lane'
        ? `<button class="lane-notice-btn resource-hint-stop" type="button" data-hint-stop-lane="${h.stopLaneIndex}" title="Stop idle ${esc(h.resource || 'lane')}">Stop</button>`
        : h.dismiss
          ? `<button class="lane-notice-btn resource-hint-stop" type="button" data-hint-dismiss title="Hide this notice">Dismiss</button>`
          : '';
    return `<div class="resource-hint" data-hint-key="${esc(h.key)}" data-hint-kind="${esc(h.kind)}">
      ${iconHTML('broom', 'sm')}
      <span class="resource-hint-msg">${esc(h.message)}</span>
      ${stopBtn}
    </div>`;
  }).join('')}</div>`;
}

function sharedStateLabel(sh) {
  if (!sh?.configured) return '';
  if (sh.state === 'starting') return 'Starting…';
  if (sh.state === 'external') return 'Running';
  // A one-shot `docker compose up -d` that exited 0 is Ready, not Running.
  if (sh.state === 'ready') return sh.running ? 'Running' : 'Ready';
  if (sh.state === 'failed') return 'Failed';
  return 'Stopped';
}

/** A one-shot `shared` (e.g. `docker compose up -d`) that already ran reads Ready while not running. */
function sharedStartLabel(sh) {
  return sh?.state === 'ready' && !sh.running ? 'Run infrastructure command again' : 'Start infrastructure';
}

/** Plenum-owned process, or anything `shared.stop` can tear down (detached containers, external). */
function sharedCanStop(sh) {
  return Boolean(sh?.running || (sh?.stopCommand && (sh.external || sh.state === 'ready')));
}

function sharedToggleBtnHTML(sh) {
  if (sharedCanStop(sh)) return `<button class="iconbtn power ${POWER_TONE[infraRunState(sh)] || 'on'}" type="button" data-shared-act="down" data-busy-act="infra.down" title="Stop infrastructure" aria-label="Stop infrastructure" aria-pressed="true">${iconHTML('power')}</button>`;
  if (sh.external) return `<button class="iconbtn power" type="button" disabled title="Started outside Plenum — set shared.stop in lane.yaml to stop it from here" aria-label="Infrastructure running outside Plenum">${iconHTML('power')}</button>`;
  return sharedStartBtnHTML(sh);
}

function sharedStartBtnHTML(sh) {
  const label = sharedStartLabel(sh);
  return `<button class="iconbtn power" type="button" data-shared-act="up" data-busy-act="shared.up" title="${label}" aria-label="${label}" aria-pressed="false">${iconHTML('power')}</button>`;
}

function infraTitle(sh) {
  const lines = [`Infrastructure · ${sharedStateLabel(sh)}${sh.external ? ' outside Plenum' : ''}`];
  if (sh.command) lines.push(`Runs: ${sh.command}`);
  if (sh.error) lines.push(`Error: ${String(sh.error).split('\n')[0]}`);
  return lines.join('\n');
}

/** Root of the Lanes tree: the repo's `shared:` infra. One line; its strip matches a lane strip. */
function infraRowHTML(sh, on, hasKids) {
  const rs = infraRunState(sh);
  const mem = state.prefs.showLaneResources && state.board?.root
    ? sharedMemHTML(state.laneUsageByRoot.get(state.board.root))
    : '';
  return `<div class="lane-block infra-root${hasKids ? ' has-kids' : ''}${on ? ' selected' : ''}" data-shared-row>
    <button class="lane-row infra-row${on ? ' selected' : ''}" type="button" data-infra aria-pressed="${on}" title="${esc(infraTitle(sh))}">
      <span class="mark infra ${rs}">${iconHTML('plugs-connected')}${runBadgeHTML(rs)}</span>
      <span class="lane-main"><span class="name">Infrastructure</span><span class="meta ${{ running: 'ok', starting: 'warn', failed: 'bad' }[rs] || ''}">${esc(sharedStateLabel(sh))}</span>${mem}</span>
    </button>
    ${on ? infraRunHTML(sh) : ''}
  </div>`;
}

function infraRunHTML(sh) {
  const logOpen = state.runLog?.laneIndex === 'shared';
  return `<div class="lane-run">
    ${sharedToggleBtnHTML(sh)}
    <button class="iconbtn${logOpen ? ' log-open' : ''}" type="button" data-shared-act="logs" title="Infrastructure terminal" aria-label="Infrastructure terminal" aria-pressed="${logOpen ? 'true' : 'false'}">${iconHTML('terminal-window')}</button>
    <button class="iconbtn" type="button" data-shared-act="details" aria-haspopup="menu" title="Infrastructure details" aria-label="Infrastructure details">${iconHTML('list')}${iconHTML('caret-down', 'sm')}</button>
  </div>`;
}

const clip44 = (t) => (String(t).length > 44 ? `${String(t).slice(0, 43)}…` : String(t));

/** We can't know how many services `shared.run` starts — list what Plenum actually checks and runs. */
function openInfraDetailsMenu(anchor) {
  const sh = state.board?.shared;
  if (!sh?.configured) return;
  const r = anchor.getBoundingClientRect();
  const { menu, add, addSep } = ctxMenuAt(Math.max(8, r.left), r.bottom + 4);
  add(`${sharedStateLabel(sh)}${sh.external ? ' · started outside Plenum' : ''}`, () => {}, { icon: 'plugs-connected', disabled: true });
  if (sh.state === 'failed') add('Show error…', () => openSharedErrorSheet(sh.error), { icon: 'warning-circle', danger: true });
  const probes = sh.readyProbes || [];
  if (probes.length) {
    addSep();
    for (const p of probes) add(typeof p === 'number' ? `Ready check · port ${p}` : `Ready check · ${clip44(p)}`, () => {}, { icon: 'circle-dashed', disabled: true });
  }
  if (sh.command || sh.stopCommand) addSep();
  if (sh.command) add(`Runs: ${clip44(sh.command)}`, () => {}, { icon: 'play', disabled: true });
  if (sh.stopCommand) add(`Stops: ${clip44(sh.stopCommand)}`, () => {}, { icon: 'stop', disabled: true });
  addSep();
  if (sh.running) add('Restart', () => handleSharedAction('restart'), { icon: 'arrows-clockwise' });
  else if (!sh.external) add(sharedStartLabel(sh), () => handleSharedAction('up'), { icon: 'play' });
  add('Open terminal', () => { openRunLog('shared'); paint(); }, { icon: 'terminal-window' });
  add('Edit in Settings…', () => openSettings('lane'), { icon: 'gear-six' });
  attachCtxMenu(menu, anchor);
}

/** Status for a member repo the tab is not showing: missing folder, fetch state. */
function projectRepoStatus(tab, r) {
  if ((tab.missing || []).includes(r)) return { text: 'not found', bad: true };
  if (r === tab.path) return { text: '' };
  const f = projectFetch.get(r);
  if (f?.busy) return { text: 'fetching…' };
  if (f?.error) return { text: 'fetch failed', bad: true, detail: f.error };
  return { text: '' };
}


const projectFetch = new Map(); // member repo → { busy, at, error }
let projectLanes = {}; // member repo → worktree folder names

/** Load which repos hold each lane, so lane rows can say where else a lane lives. */
async function loadProjectLanes() {
  const tab = activeTab();
  if (!api || tab?.kind !== 'project') return;
  try { projectLanes = await api.invoke('project.lanes', tab.repos); } catch { return; }
  if (activeTab()?.id === tab.id) paint();
}

function projectLaneSub(l) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || !l?.path) return '';
  const folder = baseName(l.path);
  const others = tab.repos.filter((r) => r !== tab.path && projectLanes[r]?.includes(folder));
  return others.length ? `Also in ${others.map(baseName).join(', ')}` : '';
}

/** Fetch every other repo in the project tab, so their rows can say if one fails. */
async function fetchProjectRepos({ force = false } = {}) {
  const tab = activeTab();
  if (!api || tab?.kind !== 'project') return;
  const missing = new Set(tab.missing || []);
  loadProjectLanes();
  loadProjectBoards();
  const due = tab.repos.filter((r) => r !== tab.path && !missing.has(r) && !projectFetch.get(r)?.busy
    && (force || Date.now() - (projectFetch.get(r)?.at || 0) > 60_000));
  if (force && tab.path) triggerBackgroundFetch(tab.id, tab.path, nonWipSeqByTab.get(tab.id) || 0, { force: true });
  if (!due.length) return;
  for (const r of due) projectFetch.set(r, { ...projectFetch.get(r), busy: true });
  paint();
  await Promise.all(due.map(async (r) => {
    let error = null;
    try { error = (await api.invoke('repo.fetch', r))?.error || null; } catch (e) { error = cleanIpcError(e, 'Fetch failed'); }
    projectFetch.set(r, { busy: false, at: Date.now(), error });
  }));
  await loadProjectBoards();
  if (activeTab()?.id === tab.id) paint();
}

const projectMapOn = new Set(); // project tab ids showing the map instead of the graph

const projectBoards = new Map(); // member repo → board, for repos the tab is not showing

function setProjectMap(on) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || on === projectMapOn.has(tab.id)) return;
  if (on) {
    projectMapOn.add(tab.id);
    loadProjectBoards();
  } else projectMapOn.delete(tab.id);
  paint();
}

/** Read every other member repo's board, so the map can show its main and lanes. */
async function loadProjectBoards() {
  const tab = activeTab();
  if (!api || tab?.kind !== 'project') return;
  const missing = new Set(tab.missing || []);
  await Promise.all(tab.repos.filter((r) => r !== tab.path && !missing.has(r)).map(async (r) => {
    try { projectBoards.set(r, await api.invoke('board.get', r, { historyLimit: 40, tier: 'local' })); } catch { /* card says not loaded */ }
  }));
  if (activeTab()?.id === tab.id) paint();
}

const PM_STATUS = {
  failed: ['Failing', 'warning-circle'], paused: ['Paused', 'git-merge'], half: ['Half merged', 'warning-circle'],
  running: ['Running', 'play'], agent: ['Agent', 'robot'], working: ['In progress', 'pencil-simple'],
  idle: ['Idle', ''], merged: ['Merged', 'check-circle'],
};

function pmCountsHTML(l) {
  const bits = [];
  if (l.ahead) bits.push(`<span title="${l.ahead} ahead of main">↑${l.ahead}</span>`);
  if (l.behind) bits.push(`<span class="warn" title="${l.behind} behind">↓${l.behind}</span>`);
  if (l.dirty) bits.push(`<span class="warn" title="${l.dirty} uncommitted file${l.dirty === 1 ? '' : 's'}">✎${l.dirty}</span>`);
  return bits.length ? bits.join('') : '<span class="muted">clean</span>';
}

/** A lane's tone on the map: what it is doing right now. */
function pmTone(l) {
  const rs = laneRunState(l);
  if (rs === 'failed') return 'failed';
  if (l.operation) return 'paused';
  if (rs === 'running' || rs === 'starting') return 'running';
  if (l.readiness === 'safe') return 'merged';
  if (l.authorship === 'agent') return 'agent';
  return 'working';
}

/**
 * Small git graph for a repo card: main along the bottom, oldest on the left, and each lane
 * branching up from the commit it forked from, ending at its tip on the right.
 */
function pmGraphSVG(c) {
  const W = 280; const G = 11; const PAD = 6;
  const main = c.history.slice().reverse(); // oldest first
  const forks = c.forks.slice(0, 4);
  const H = 10 + (forks.length + 1) * G;
  const y0 = H - 6;
  const n = Math.max(main.length, 2);
  const x = (i) => PAD + (i * (W - PAD * 2 - 64)) / (n - 1); // leave room for lane commits and tips at the right
  const tipX = W - PAD;
  let out = `<line class="pm-g-main" x1="${PAD}" y1="${y0}" x2="${x(main.length - 1)}" y2="${y0}"/>`;
  forks.forEach((f, k) => {
    const y = y0 - (k + 1) * G;
    const fx = f.at < 0 ? PAD : x(main.length - 1 - f.at);
    const tone = pmTone(f.lane);
    const sx = fx + 10;
    const own = Math.min(f.own, 4);
    let dots = '';
    for (let j = 1; j < own; j++) dots += `<circle class="pm-g-c" cx="${sx + ((tipX - sx) * j) / own}" cy="${y}" r="2.2"/>`;
    out += `<g class="pm-g-lane t-${tone}"><title>${esc(f.lane.name)}${f.own ? ` · ${f.own} commit${f.own === 1 ? '' : 's'}` : ''}${f.lane.dirty ? ` · ${f.lane.dirty} uncommitted` : ''}</title>
      <path d="M${fx} ${y0} C${fx} ${y} ${fx} ${y} ${sx} ${y} L${tipX} ${y}"/>${dots}
      <circle class="pm-g-tip${f.lane.dirty ? ' dirty' : ''}" cx="${tipX}" cy="${y}" r="3.4"/></g>`;
  });
  main.forEach((m, i) => {
    out += `<circle class="pm-g-c${i === main.length - 1 ? ' head' : ''} k-${esc(m.kind || 'human')}" cx="${x(i)}" cy="${y0}" r="${i === main.length - 1 ? 3.4 : 2.6}"><title>${esc(m.id.slice(0, 7))} ${esc(m.subject)}</title></circle>`;
  });
  const more = c.forks.length - forks.length;
  return `<span class="pm-graph"><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(c.name)}: main and ${c.forks.length} lane${c.forks.length === 1 ? '' : 's'}">${out}</svg>${more > 0 ? `<span class="pm-sub">+${more} more</span>` : ''}</span>`;
}

function pmCardHTML(c, tab, i) {
  const st = projectRepoStatus(tab, c.path);
  const b = c.board;
  const current = c.path === tab.path;
  const lanes = (b?.lanes?.length || 1) - 1;
  const infra = b?.shared?.configured ? infraRunState(b.shared) : null;
  const main = c.main;
  return `<button class="pm-card${current ? ' current' : ''}${st.bad ? ' bad' : ''}" type="button" data-pm-repo="${esc(c.path)}" title="${esc(c.path)}">
    <span class="pm-card-head"><i class="pm-dot" style="--c:var(--pm-c${i % 6})"></i><strong>${esc(c.name)}</strong>${c.path === tab.root ? '<span class="pm-tag">root</span>' : ''}${current ? '<span class="pm-tag on">open</span>' : ''}${st.text ? `<span class="pm-st${st.bad ? ' bad' : ''}" title="${esc(st.detail || st.text)}">${esc(st.text)}</span>` : ''}</span>
    ${b ? `<span class="pm-row">${iconHTML('shield-check', 'sm')}<span class="mono">${esc(main?.branch || main?.name || 'main')}</span><span class="pm-counts mono">${pmCountsHTML(main || {})}</span><span class="pm-sub">${lanes} lane${lanes === 1 ? '' : 's'}</span></span>
    ${pmGraphSVG(c)}
    ${c.last ? `<span class="pm-last"><span class="mono">${esc(c.last.id.slice(0, 7))}</span><span class="pm-subj">${esc(c.last.subject)}</span><span class="pm-sub">${esc(c.last.when || '')}</span></span>` : ''}
    ${infra ? `<span class="pm-row pm-infra ${infra}">${iconHTML('database', 'sm')}Infrastructure ${esc(RUN_STATE_LABEL[infra].toLowerCase())}</span>` : ''}`
    : `<span class="pm-row pm-sub">${(tab.missing || []).includes(c.path) ? 'Folder not found' : 'Loading…'}</span>`}
  </button>`;
}

function pmLaneHTML(ln, row, cols, sel) {
  const [label, ic] = PM_STATUS[ln.status];
  const halves = new Map(ln.halves.map((h) => [h.col, h]));
  const ports = ln.halves.flatMap((h) => Object.values(h.lane.ports || {})).slice(0, 2);
  const cells = [];
  for (let i = ln.from; i <= ln.to; i++) {
    const h = halves.get(i);
    if (!h) { cells.push(`<span class="pm-half none">not in ${esc(cols[i].name)}</span>`); continue; }
    const l = h.lane;
    const rs = laneRunState(l);
    const note = l.operation ? `${PAUSED_OP_LABEL[l.operation] || 'paused'}`
      : l.readiness === 'safe' ? 'merged'
        : rs && rs !== 'stopped' ? RUN_STATE_LABEL[rs].toLowerCase()
          : l.authorship === 'agent' ? 'agent' : '';
    cells.push(`<button class="pm-half${sel === l.path ? ' selected' : ''}" type="button" data-pm-lane="${esc(l.path)}" data-pm-in="${esc(h.repo)}" title="${esc(l.name)} in ${esc(cols[i].name)}">
      <i class="pm-dot" style="--c:var(--pm-c${i % 6})"></i><span class="pm-counts mono">${pmCountsHTML(l)}</span>${note ? `<span class="pm-note ${esc(rs || '')}">${esc(note)}</span>` : ''}
    </button>`);
  }
  const first = ln.halves[0];
  return `<div class="pm-band s-${ln.status}" style="grid-column:${ln.from + 1} / ${ln.to + 2};grid-row:${row}">
    <button class="pm-band-head" type="button" data-pm-lane="${esc(first.lane.path)}" data-pm-in="${esc(first.repo)}">
      ${iconHTML('stack', 'sm')}<strong>${esc(ln.name)}</strong><span class="pm-status">${ic ? iconHTML(ic, 'sm') : ''}${label}</span>
      ${ln.halves.length > 1 ? `<span class="pm-sub">${ln.halves.length} repos</span>` : ''}
      ${ports.length ? `<span class="pm-sub mono">${ports.map((x) => `:${x}`).join(' ')}</span>` : ''}
    </button>
    <div class="pm-halves" style="grid-template-columns:repeat(${ln.to - ln.from + 1}, minmax(0, 1fr))">${cells.join('')}</div>
  </div>`;
}

/** Project tabs: the map replaces the commit graph while it is on; the lanes panel stays. */
function paintProjectMap() {
  const tab = activeTab();
  const on = tab?.kind === 'project' && projectMapOn.has(tab.id) && Boolean(state.board);
  if (el.graph) el.graph.hidden = on;
  if (!el.projectMap) return;
  el.projectMap.hidden = !on;
  if (!on) { el.projectMap.innerHTML = ''; return; }
  const boards = Object.fromEntries(tab.repos.map((r) => [r, r === tab.path ? state.board : projectBoards.get(r)]));
  const { cols, lanes } = projectMapModel(tab.repos, boards);
  const sel = laneByIndex(state.selectedLane)?.path;
  const need = lanes.filter((l) => ['failed', 'paused', 'half'].includes(l.status)).length;
  const running = lanes.filter((l) => l.status === 'running').length;
  const scroll = el.projectMap.querySelector('.pm-scroll')?.scrollTop || 0;
  el.projectMap.innerHTML = `<div class="pm-bar">
      <span><strong>${cols.length}</strong> repos</span><span><strong>${lanes.length}</strong> lane${lanes.length === 1 ? '' : 's'}</span>
      ${running ? `<span class="ok"><strong>${running}</strong> running</span>` : ''}
      ${need ? `<span class="bad"><strong>${need}</strong> need${need === 1 ? 's' : ''} you</span>` : ''}
      <button class="btn" type="button" data-pm-fetch>${iconHTML('arrows-clockwise', 'sm')}Fetch all</button>
    </div>
    <div class="pm-scroll"><div class="pm-grid" style="--cols:${cols.length}">
      ${cols.map((c, i) => pmCardHTML(c, tab, i)).join('')}
      <div class="pm-label" style="grid-row:2">Lanes <span>each one sits under the repos it spans</span></div>
      ${lanes.map((ln, i) => pmLaneHTML(ln, i + 3, cols, sel)).join('') || '<div class="pm-empty" style="grid-row:3">No lanes yet. A lane with the same folder name in several repos shows up once, across them.</div>'}
    </div></div>`;
  el.projectMap.querySelector('.pm-scroll').scrollTop = scroll;
}

function bindProjectMap() {
  el.projectMap?.addEventListener('click', (e) => {
    const tab = activeTab();
    if (tab?.kind !== 'project') return;
    if (e.target.closest('[data-pm-fetch]')) { fetchProjectRepos({ force: true }); return; }
    // A repo card opens that repo's Protected lane; a lane opens that lane.
    const lane = e.target.closest('[data-pm-lane]');
    const repo = lane?.dataset.pmIn || e.target.closest('[data-pm-repo]')?.dataset.pmRepo;
    if (!repo || (tab.missing || []).includes(repo)) return;
    projectMapOn.delete(tab.id);
    openProjectLane(repo, lane?.dataset.pmLane || repo);
  });
}

/** Select a lane of a project tab by repo and worktree path; a repo's own path is its Protected lane. */
function openProjectLane(repo, lanePath, { sha = null } = {}) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || !repo || (tab.missing || []).includes(repo)) return Promise.resolve();
  if (repo !== tab.path) return selectProjectRepo(repo, { lanePath, sha });
  const hit = state.board.lanes.find((l) => l.path === lanePath) || (lanePath === repo ? state.board.lanes[0] : null);
  if (hit) setSelectedLane(hit.index, { reveal: true });
  paint();
  return Promise.resolve();
}

async function selectProjectRepo(repoPath, { lanePath = null, sha = null } = {}) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || !repoPath || repoPath === tab.path) return;
  const id = tab.id;
  const seq = ++state.switchSeq;
  closePushChoice();
  if (state.cleanup.open) closeCleanup({ repaint: false });
  if (state.branchOverview.open) closeBranchOverview({ repaint: false });
  dropWarm(id);
  // The repo being left stays loaded, so switching back is instant too.
  if (state.board?.root === tab.path) projectBoards.set(tab.path, state.board);
  const cached = projectBoards.get(repoPath);
  resetViewChrome({ preserveDom: true });
  if (cached) return showProjectRepo(id, seq, tab.path, repoPath, cached, { lanePath, sha });
  setLoading(true, 'Opening repository…', repoPath, { soft: true });
  try {
    const [res, board] = await Promise.all([
      invoke('tabs.selectRepo', id, repoPath),
      invoke('board.get', repoPath, { historyLimit: state.historyLimit || 120, tier: 'local' }),
    ]);
    if (seq !== state.switchSeq || state.store.activeId !== id) return;
    applyStore(res.store);
    setLoading(false);
    const want = lanePath && (board.lanes.find((l) => l.path === lanePath) || (lanePath === repoPath ? board.lanes[0] : null));
    applyBoard(board, { selectLane: want ? want.index : (board.lanes[1]?.index ?? 0), tabSwitch: true });
    loadProjectBoards();
    if (sha) {
      state.changes = { kind: 'commit', sha };
      state.changesPaintKey = '';
      state.changesTreePaintKey = '';
      applyGraphCommitSelection(sha);
      paint();
    }
    triggerBackgroundFetch(id, board.root, nonWipSeqByTab.get(id) || 0, { checkOrigin: true, force: true });
  } catch {
    if (seq !== state.switchSeq) return;
    setLoading(false);
    paint();
  }
}

/**
 * Switch a project tab to a member repo it already loaded in the background: paint that board at
 * once instead of a loading screen, then load the full history over it.
 */
async function showProjectRepo(id, seq, fromPath, repoPath, cached, { lanePath, sha }) {
  const setPath = (p) => { state.store = { ...state.store, tabs: state.store.tabs.map((t) => (t.id === id ? { ...t, path: p } : t)) }; };
  setPath(repoPath);
  const limit = state.historyLimit || 120; // read before the cached board's shorter limit replaces it
  const want = lanePath && (cached.lanes.find((l) => l.path === lanePath) || (lanePath === repoPath ? cached.lanes[0] : null));
  applyBoard(cached, { selectLane: want ? want.index : (cached.lanes[1]?.index ?? 0), tabSwitch: true });
  if (sha) {
    state.changes = { kind: 'commit', sha };
    state.changesPaintKey = '';
    state.changesTreePaintKey = '';
    applyGraphCommitSelection(sha);
    paint();
  }
  const full = invoke('board.get', repoPath, { historyLimit: limit, tier: 'local' }).catch(() => null);
  try {
    const res = await invoke('tabs.selectRepo', id, repoPath);
    if (seq !== state.switchSeq || state.store.activeId !== id) return;
    applyStore(res.store);
  } catch {
    // The switch didn't take: go back to the repo the tab really is on.
    if (seq !== state.switchSeq || state.store.activeId !== id) return;
    setPath(fromPath);
    const back = projectBoards.get(fromPath);
    if (back) applyBoard(back, { tabSwitch: true });
    return;
  }
  loadProjectBoards();
  const board = await full;
  if (seq !== state.switchSeq || state.store.activeId !== id) return;
  settleBoard(id, repoPath, board, { forcePaint: true });
  triggerBackgroundFetch(id, repoPath, nonWipSeqByTab.get(id) || 0, { checkOrigin: true, force: true });
}

/** A lane row for a repo the tab is not showing; clicking it opens that repo on the lane. */
function projectForeignRowHTML(repo, l, name, sub) {
  const mark = l.isPrimary
    ? `<span class="mark protected">${iconHTML('shield-check')}${runBadgeHTML(laneRunState(l))}</span>`
    : `<span class="mark ${l.readiness === 'working' ? 'working' : l.readiness === 'safe' ? 'safe' : 'unmerged'}">${iconHTML('stack')}${runBadgeHTML(laneRunState(l))}</span>`;
  return `<div class="lane-block"><button class="lane-row lane-row-two-line" type="button" data-project-lane="${esc(repo)}" data-project-path="${esc(l.path)}" title="${esc(name)} in ${esc(baseName(repo))}">
    ${mark}<span class="lane-stack"><span class="lane-main"><span class="name">${esc(name)}</span><span class="meta"></span>${laneWipHTML(l)}</span><span class="protected-sub${sub.bad ? ' bad' : ''}" title="${esc(sub.text)}">${esc(sub.text)}</span></span>
  </button></div>`;
}

/**
 * Project tabs list lanes for the whole project: each repo's Protected lane, then every lane
 * once, with the repos it spans. Rows of the open repo are the usual rows (run strip and all).
 */
function projectLanesPanel({ b, selected, q, primaryBlock, sharedRow, laneList, infraOn }) {
  const tab = activeTab();
  const hit = (...xs) => !q || xs.some((x) => String(x || '').toLowerCase().includes(q));
  const out = [];
  let rows = 0;
  for (const r of tab.repos) {
    if (r === tab.path) {
      if (primaryBlock) rows++;
      out.push(sharedRow + primaryBlock);
      continue;
    }
    const main = projectBoards.get(r)?.lanes?.[0];
    if (!main || !hit(baseName(r))) continue;
    const st = projectRepoStatus(tab, r);
    out.push(projectForeignRowHTML(r, main, baseName(r), { text: `Protected · ${st.text || main.branch || 'main'}`, bad: st.bad }));
    rows++;
  }
  const groups = new Map();
  for (const r of tab.repos) {
    const b2 = r === tab.path ? null : projectBoards.get(r);
    const lanes = r === tab.path ? laneList : (b2?.hasManifest ? b2.lanes.filter((l) => !l.isPrimary && l.prepared) : []);
    for (const l of lanes) {
      const key = baseName(l.path);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ repo: r, lane: l });
    }
  }
  const sorted = [...groups.values()].sort((x, y) => x[0].lane.name.localeCompare(y[0].lane.name));
  for (const halves of sorted) {
    const sub = halves.map((h) => baseName(h.repo)).join(' · ');
    if (!hit(halves[0].lane.name, halves[0].lane.branch, sub)) continue;
    const own = halves.find((h) => h.repo === tab.path);
    out.push(own
      ? laneRowHTML(own.lane, b, selected, { infraOn, sub })
      : projectForeignRowHTML(halves[0].repo, halves[0].lane, halves[0].lane.name, { text: sub }));
    rows++;
  }
  return { html: out.join(''), rows };
}

function paintPanel() {
  const b = state.board;
  const selected = state.selectedLane;
  const primary = b.lanes[0];
  const rest = b.lanes.slice(1);
  const hasManifest = Boolean(b.hasManifest);
  // Lanes = prepared worktrees (recipe applied). Worktrees = not opened as lane yet.
  const laneList = hasManifest ? rest.filter((l) => l.prepared) : [];
  const worktrees = hasManifest
    ? rest.filter((l) => !l.prepared)
    : rest;
  const markPrimary = iconHTML('shield-check');
  const primarySelected = selected === 0;
  const q = state.branchFilter.trim().toLowerCase();
  const matchLane = (l) => !q
    || String(l.name || '').toLowerCase().includes(q)
    || String(l.branch || '').toLowerCase().includes(q)
    || String(l.folder || '').toLowerCase().includes(q);
  const inProject = activeTab()?.kind === 'project';
  // Project tabs name each Protected lane after its repo.
  const primaryName = inProject ? baseName(b.root) : primary.name;
  const primaryVisible = inProject ? (!q || primaryName.toLowerCase().includes(q)) : matchLane(primary);
  const visibleLanes = laneList.filter(matchLane);
  const visibleWorktrees = worktrees.filter(matchLane);
  const lanesOpen = state.lanesOpen || !!q;
  const worktreesOpen = state.worktreesOpen || !!q;
  // #185: Filter first; Protected lives under Lanes for one “what’s open” map.
  let html = `<div class="section branch-search">
    <label class="branch-search-box">${iconHTML('magnifying-glass', 'sm')}<input type="search" data-branch-filter value="${esc(state.branchFilter)}" placeholder="Filter" aria-label="Filter lanes, worktrees, and branches" spellcheck="false" autocomplete="off" /></label>
  </div>`;

  // Count already says 0 — skip the redundant "None" label; keep real CTAs / filter misses.
  const emptyNote = (msg) => (msg ? `<div class="empty-note">${msg}</div>` : '');
  const lanesEmpty = q
    ? 'No match'
    : (hasManifest
      ? ''
      : `<button class="env-link" type="button" data-act="doctor">${iconHTML('gear-six', 'sm')}Set up lane runner</button>`);
  const primarySub = protectedRowSubtitle(primary);
  const primaryRs = laneRunState(primary);
  const sh = b.shared;
  const infraVisible = Boolean(sh?.configured) && (!q || 'infrastructure'.includes(q) || 'shared'.includes(q) || String(sh.command || '').toLowerCase().includes(q));
  const tree = b.resourceTree;
  const infraOn = (infraVisible || Boolean(tree?.infra)) && infraTargeted(b);
  const kids = [...(primaryVisible ? [0] : []), ...visibleLanes.map((l) => l.index)];
  const treeCls = (idx) => (infraVisible ? ` infra-kid${idx === kids.at(-1) ? ' last' : ''}` : '');
  const baselineOn = Boolean(tree) && baselineTargeted(b);
  const primaryStrip = primarySelected && !infraOn && !baselineOn;
  const primaryRowCls = primaryStrip ? ' selected' : (primarySelected ? ' current' : '');
  const primaryMarkCls = 'mark protected';
  const primaryMem = state.prefs.showLaneResources && b?.root
    ? laneMemBadgeHTML(laneUsageFor(state.laneUsageByRoot.get(b.root), primary))
    : '';
  const primaryBlockFor = (cls) => (primaryVisible
    ? `<div class="lane-block${primaryStrip ? ' selected' : ''}${cls}">
      <button class="lane-row lane-row-two-line${primaryRowCls}" type="button" data-lane="0" aria-pressed="${primarySelected}" title="Protected · Main checkout. You still commit and push here; Start works when a lane runner is configured.">
        <span class="${primaryMarkCls}">${markPrimary}${runBadgeHTML(primaryRs)}</span>
        <span class="lane-stack">
          <span class="lane-main"><span class="name" title="${esc(primaryName)}">${esc(primaryName)}</span>${laneWipHTML(primary)}${primaryMem}</span>
          <span class="protected-sub" title="${esc(primarySub.title)}">${esc(primarySub.text)}</span>
        </span>
      </button>
      ${primaryStrip ? laneRunHTML(primary) : ''}
    </div>`
    : '');
  const primaryBlock = primaryBlockFor(treeCls(0));
  const sharedRow = infraVisible ? infraRowHTML(sh, infraOn, kids.length > 0) : '';
  const stripInLanes = infraOn || baselineOn || (primaryVisible && primarySelected)
    || visibleLanes.some((l) => l.index === selected);
  // Keep a reserved empty strip when selection is under Worktrees so Local/Remote stay put.
  const lanesReserve = (primaryBlock || visibleLanes.length) && !stripInLanes
    ? '<div class="lane-run" aria-hidden="true"></div>'
    : '';
  const treeBody = tree
    ? resourceTreeHTML({
      b, tree, selected, q, primaryBlockFor, visibleLanes, infraOn, baselineOn,
      legacyRootFor: (hasKids) => (infraVisible ? infraRowHTML(sh, infraOn, hasKids) : ''),
    })
    : '';
  const hintsHTML = tree ? resourceHintsHTML(b, q) : '';
  let lanesBody = tree
    ? (treeBody ? `${treeBody}${lanesReserve}` : emptyNote(lanesEmpty))
    : (primaryBlock || sharedRow || visibleLanes.length)
      ? `${sharedRow}${primaryBlock}${visibleLanes.map((l) => laneRowHTML(l, b, selected, { infraOn, treeCls: treeCls(l.index) })).join('')}${lanesReserve}`
      : emptyNote(lanesEmpty);
  let laneCount = (primaryVisible ? 1 : 0) + visibleLanes.length;
  if (inProject) {
    const p = projectLanesPanel({ b, selected, q, primaryBlock: primaryBlockFor(''), sharedRow, laneList, infraOn });
    lanesBody = p.rows ? `${p.html}${lanesReserve}` : emptyNote(lanesEmpty);
    laneCount = p.rows;
  }
  const reconcileHTML = reconcileProgressHTML(state.reconcileByRoot.get(b.root));
  const sectionResize = (key) =>
    `<i class="section-resize" data-section-resize="${key}" title="Drag to resize · double-click to reset" aria-hidden="true"></i>`;
  html += `<div class="section section-accordion">
    <div class="branch-head">
      <button class="lane-row branch-toggle" type="button" data-lanes aria-expanded="${lanesOpen}" title="Protected root plus worktrees with Plenum runner setup.">
        <span class="mark">${iconHTML('caret-right')}</span>
        <span class="section-icon">${iconHTML('stack', 'sm')}</span>
        <span class="name">Lanes</span>
        <span class="meta">${laneCount}</span>
      </button>
      <button class="iconbtn add" type="button" data-new-lane aria-label="New lane from main">${iconHTML('plus', 'sm')}</button>
    </div>
    ${reconcileHTML}
    ${laneRemindersHTML(b)}
    ${agentRequestsHTML(b)}
    <div class="section-body" data-section="lanes"${lanesOpen ? '' : ' hidden'}>${lanesBody}</div>
    ${lanesOpen ? hintsHTML : ''}
    ${lanesOpen ? sectionResize('lanes') : ''}
  </div>`;

  // #176 worktrees match branch-row density — only prepared lanes expand a run strip.
  const worktreesBody = visibleWorktrees.length
    ? visibleWorktrees.map((l) => {
      const isSelected = l.index === selected;
      return `<button class="lane-row branch-row${isSelected ? (infraOn ? ' current' : ' selected') : ''}" type="button" data-lane="${l.index}" aria-pressed="${isSelected}" title="${esc(l.name)} · Open as lane via header or right-click">
        <span class="mark">${iconHTML('git-branch')}</span>
        <span class="lane-main"><span class="name">${esc(l.name)}</span>${projectLaneSub(l) ? `<span class="meta" title="${esc(projectLaneSub(l))}">+${projectLaneSub(l).split(',').length}</span>` : ''}</span>
      </button>`;
    }).join('')
    : emptyNote(q ? 'No match' : '');
  html += `<div class="section section-accordion">
    <button class="lane-row branch-toggle" type="button" data-worktrees aria-expanded="${worktreesOpen}" title="Worktrees without runner setup yet.">
      <span class="mark">${iconHTML('caret-right')}</span>
      <span class="section-icon">${iconHTML('tree-structure', 'sm')}</span>
      <span class="name">Worktrees</span>
      <span class="meta">${visibleWorktrees.length}</span>
    </button>
    <div class="section-body" data-section="worktrees"${worktreesOpen ? '' : ' hidden'}>${worktreesBody}</div>
    ${worktreesOpen ? sectionResize('worktrees') : ''}
  </div>`;

  const allBranches = b.branches || [];
  const matches = (br) => !q || br.name.toLowerCase().includes(q);
  const locals = allBranches.filter((br) => !br.remote && matches(br));
  const remotes = allBranches.filter((br) => br.remote && matches(br));
  const refreshing = state.loudRefreshByTab.has(state.store.activeId);
  const localBody = locals.length
    ? renderBranchListHTML(locals, b, selected, refreshing)
    : emptyNote(q ? 'No match' : '');
  const remoteBody = remotes.length
    ? renderBranchListHTML(remotes, b, selected, refreshing, true)
    : emptyNote(q ? 'No match' : '');
  const vsRef = branchVsRef(b);
  const branchMeta = refreshing
    ? `<i class="spinner btn-spin" aria-hidden="true"></i><span class="sr-only">Refreshing</span>`
    : `${locals.length}`;
  const remoteMeta = refreshing
    ? `<i class="spinner btn-spin" aria-hidden="true"></i><span class="sr-only">Refreshing</span>`
    : `${remotes.length}`;
  const origin = b.origin;
  if (origin && (origin.status === 'missing' || origin.status === 'renamed' || origin.status === 'none')) {
    const label = origin.status === 'none'
      ? 'No origin remote set'
      : origin.status === 'renamed'
        ? `Origin moved: ${esc(origin.display)}${origin.effectiveDisplay ? ` → ${esc(origin.effectiveDisplay)}` : ''}`
        : `Origin URL is stale: ${esc(origin.display || 'unknown')}`;
    html += `<div class="section">
      <div class="remote-alert" title="${esc(origin.detail || label)}">${iconHTML('warning-circle', 'sm')}<span>${label}</span></div>
    </div>`;
  }
  const localOpen = state.branchesOpen || !!q;
  const remoteOpen = state.remotesOpen || !!q;
  html += `<div class="section section-accordion section-branches${refreshing ? ' is-refreshing' : ''}">
    <div class="branch-head">
    <button class="lane-row branch-toggle" type="button" data-branches aria-expanded="${localOpen}" title="Local tips. ↓↑ ${vsRef ? `vs ${esc(vsRef)}` : 'only when drifted from upstream (origin/…)'}. Vs team tip stays on the lane header.">
      <span class="mark">${iconHTML('caret-right')}</span>
      <span class="section-icon">${iconHTML('desktop', 'sm')}</span>
      <span class="name">Local</span>
      <span class="meta">${branchMeta}</span>
    </button>
    <button class="linkbtn cleanup-entry" type="button" data-cleanup title="Clear safe lanes, worktrees, and local tips">Cleanup…</button>
    ${branchVsSelectHTML(b)}
    </div>
    <div class="branch-list${refreshing ? ' is-refreshing' : ''}" data-section="local"${localOpen ? '' : ' hidden'} aria-busy="${refreshing ? 'true' : 'false'}">${localBody}</div>
    ${localOpen ? sectionResize('local') : ''}
  </div>`;
  html += `<div class="section section-accordion section-branches${refreshing ? ' is-refreshing' : ''}">
    <button class="lane-row branch-toggle" type="button" data-remotes aria-expanded="${remoteOpen}" title="Branches that exist only on the remote. Check one out to work on it locally; tips you already track live under Local.">
      <span class="mark">${iconHTML('caret-right')}</span>
      <span class="section-icon">${iconHTML('cloud', 'sm')}</span>
      <span class="name">Remote</span>
      <span class="meta">${remoteMeta}</span>
    </button>
    <div class="branch-list${refreshing ? ' is-refreshing' : ''}" data-section="remote"${remoteOpen ? '' : ' hidden'} aria-busy="${refreshing ? 'true' : 'false'}">${remoteBody}</div>
    ${remoteOpen ? sectionResize('remote') : ''}
  </div>`;

  const activeFilter = document.activeElement?.matches?.('[data-branch-filter]')
    ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd }
    : null;
  const prevPanelScroll = el.panel.querySelector('.panel-scroll')?.scrollTop || 0;
  const prevSectionScroll = new Map();
  el.panel.querySelectorAll('[data-section]').forEach((sec) => {
    if (sec.dataset.section) prevSectionScroll.set(sec.dataset.section, sec.scrollTop || 0);
  });
  closeSelectMenus();
  el.panel.innerHTML = `<div class="panel-scroll">${html}</div>${panelUsageFootHTML(b)}${panelFootHTML()}`;
  if (activeFilter) {
    const inp = el.panel.querySelector('[data-branch-filter]');
    if (inp) {
      inp.focus();
      try { inp.setSelectionRange(activeFilter.start, activeFilter.end); } catch { /* ignore */ }
    }
  }
  el.panel.classList.toggle('is-refreshing', refreshing);
  enhanceSelects(el.panel);
  el.panel.querySelector('[data-settings]')?.addEventListener('click', () => openSettings());
  bindAccountBtn(el.panel.querySelector('[data-account]'));
  el.panel.querySelector('[data-feedback]')?.addEventListener('click', () => openFeedbackSheet());
  bindUpdateAct(el.panel);
  el.panel.querySelectorAll('[data-lane]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (setSelectedLane(Number(btn.dataset.lane), { reveal: true })) {
        paint({ laneSwitch: true });
      }
    });
    btn.addEventListener('contextmenu', (e) => {
      if (e.target.closest('[data-act]')) return;
      e.preventDefault();
      e.stopPropagation();
      const lane = laneByIndex(Number(btn.dataset.lane));
      if (lane) openLaneCtxMenu(e.clientX, e.clientY, lane);
    });
  });
  bindLaneReminders(el.panel);
  bindAgentRequests(el.panel);
  el.panel.querySelector('[data-infra]')?.addEventListener('click', () => targetInfra());
  el.panel.querySelector('[data-baseline]')?.addEventListener('click', () => targetBaseline());
  el.panel.querySelector('[data-infra-act]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.dataset.infraAct === 'up') startInfraFlow();
    else stopInfraFlow();
  });
  el.panel.querySelector('[data-baseline-act="down"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    stopBaselineFlow();
  });
  el.panel.querySelectorAll('[data-hint-stop-baseline]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      stopBaselineFlow();
    });
  });
  el.panel.querySelectorAll('[data-hint-stop-lane]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const lane = laneByIndex(Number(btn.dataset.hintStopLane));
      if (lane) stopLaneFlow(lane).catch(() => {}); // invoke already toasted
    });
  });
  el.panel.querySelector('[data-hint-dismiss]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    lastResourceNoticeByRoot.delete(state.board?.root);
    paint();
  });
  el.panel.querySelectorAll('[data-shared-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.sharedAct === 'details') openInfraDetailsMenu(btn);
      else handleSharedAction(btn.dataset.sharedAct);
    });
  });
  el.panel.querySelector('[data-shared-row]')?.addEventListener('contextmenu', (e) => {
    if (e.target.closest('[data-shared-act]')) return;
    e.preventDefault();
    e.stopPropagation();
    openSharedCtxMenu(e.clientX, e.clientY);
  });
  el.panel.querySelectorAll('.lane-run [data-act], .empty-note [data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.act === 'doctor') {
        openLaneSetup();
        return;
      }
      const lane = laneByIndex(state.selectedLane);
      if (!lane) return;
      if (btn.dataset.act === 'servicesMenu') {
        openServicesMenu(btn, lane);
        return;
      }
      if (btn.dataset.act === 'runMore') {
        openLaneRunMoreMenu(btn, lane);
        return;
      }
      if (btn.dataset.act === 'noticeFix') {
        openSettings('lane');
        return;
      }
      if (btn.dataset.act === 'noticeDetails') {
        const items = laneNotices(lane);
        const item = items[Number(btn.dataset.noticeIdx)] || items[0];
        if (item) {
          openTextErrorSheet(
            item.kind === 'bad' ? `${lane.name} failed` : item.headline,
            item.full,
            item.kind === 'bad' ? 'Lane' : 'Lane notice',
            { actionLabel: 'Open terminal', onAction: () => { openRunLog(lane.index); paint(); } },
          );
        }
        return;
      }
      handleAction(btn.dataset.act, lane, btn.dataset.url);
    });
  });
  el.panel.querySelectorAll('[data-project-lane]').forEach((btn) => btn.addEventListener('click', () => openProjectLane(btn.dataset.projectLane, btn.dataset.projectPath)));
  el.panel.querySelector('[data-new-lane]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openCreateLane();
  });
  el.panel.querySelector('[data-lanes]')?.addEventListener('click', () => {
    state.lanesOpen = !state.lanesOpen;
    paint();
  });
  el.panel.querySelector('[data-worktrees]')?.addEventListener('click', () => {
    state.worktreesOpen = !state.worktreesOpen;
    paint();
  });
  el.panel.querySelector('[data-branches]')?.addEventListener('click', () => {
    state.branchesOpen = !state.branchesOpen;
    paint();
  });
  el.panel.querySelector('[data-cleanup]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openCleanup().catch(() => {});
  });
  el.panel.querySelector('[data-branch-filter]')?.addEventListener('input', (e) => {
    state.branchFilter = e.target.value;
    const pos = e.target.selectionStart;
    // Keep the field live; debounce the expensive panel/graph paint.
    if (state.branchFilterTimer) clearTimeout(state.branchFilterTimer);
    state.branchFilterTimer = setTimeout(() => {
      state.branchFilterTimer = null;
      paintPanel();
      const inp = el.panel.querySelector('[data-branch-filter]');
      if (inp) {
        inp.focus();
        try { inp.setSelectionRange(pos, pos); } catch { /* gone */ }
      }
    }, 80);
  });
  el.panel.querySelector('[data-branch-vs]')?.addEventListener('change', (e) => {
    setBranchVs(b.root, e.target.value);
    paint();
  });
  el.panel.querySelector('[data-remotes]')?.addEventListener('click', () => {
    state.remotesOpen = !state.remotesOpen;
    paint();
  });
  el.panel.querySelectorAll('[data-branch-folder]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = btn.dataset.branchFolder;
      const set = key.startsWith('r:') ? state.openRemoteFolders : state.collapsedBranchFolders;
      if (set.has(key)) set.delete(key);
      else set.add(key);
      paint();
    });
  });
  el.panel.querySelectorAll('[data-branch-name]').forEach((btn) => {
    // Left-click is inert (#126); double-click checks out / selects worktree (#145).
    btn.addEventListener('click', (e) => { e.stopPropagation(); });
    btn.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      checkoutBranchRow(btn.dataset.branchName);
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBranchCtxMenu(e.clientX, e.clientY, btn.dataset.branchName);
    });
    bindBranchRebaseDrag(btn);
  });
  layout.remountRails();
  layoutPanelSections(el.panel, panelSectionHeights());
  const nextPanelScroll = el.panel.querySelector('.panel-scroll');
  if (nextPanelScroll && prevPanelScroll) nextPanelScroll.scrollTop = prevPanelScroll;
  el.panel.querySelectorAll('[data-section]').forEach((sec) => {
    const prev = prevSectionScroll.get(sec.dataset.section);
    if (prev) sec.scrollTop = prev;
  });
  // The Lanes section has a fixed height: keep the selected lane's strip in view after a selection,
  // a settled change, or while a notice / the load state shows. When the load state first appears,
  // start from the top so the Infrastructure root isn't clipped.
  const lanesEl = el.panel.querySelector('[data-section="lanes"]');
  if (lanesEl && reconcileHTML && !panelShowedReconcile) lanesEl.scrollTop = 0;
  panelShowedReconcile = Boolean(reconcileHTML);
  if (revealSelectedLane || reconcileHTML || lanesEl?.querySelector('.lane-notice')) {
    el.panel.querySelector('.lane-block.selected')?.scrollIntoView({ block: 'nearest' });
  }
  revealSelectedLane = false;
  el.panel.querySelectorAll('[data-section-resize]').forEach(bindSectionResize);
  ensureSectionLayoutObserver();
  bindPanelScrollReveal(el.panel.querySelector('.panel-scroll'));
}

/** #163 in-flight drag source (getData is empty during dragover in Chromium). */
let rebaseDragFrom = '';

/** #163 drag a tip onto another branch row → Rebase onto (GitKraken-style). */
function bindBranchRebaseDrag(btn) {
  const name = btn.dataset.branchName;
  if (!name) return;
  const br = branchByName(name);
  // Any local tip can be dragged onto another; drop asks before rebasing.
  const canDrag = br && !br.remote;
  if (canDrag) btn.draggable = true;
  btn.addEventListener('dragstart', (e) => {
    if (!canDrag) {
      e.preventDefault();
      return;
    }
    rebaseDragFrom = name;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', name);
    btn.classList.add('is-dragging');
  });
  btn.addEventListener('dragend', () => {
    rebaseDragFrom = '';
    btn.classList.remove('is-dragging');
    el.panel?.querySelectorAll('.branch-row.drop-target').forEach((n) => n.classList.remove('drop-target'));
  });
  btn.addEventListener('dragover', (e) => {
    if (!rebaseDragFrom || rebaseDragFrom === name) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    btn.classList.add('drop-target');
  });
  btn.addEventListener('dragleave', () => btn.classList.remove('drop-target'));
  btn.addEventListener('drop', (e) => {
    e.preventDefault();
    btn.classList.remove('drop-target');
    const from = rebaseDragFrom || e.dataTransfer.getData('text/plain');
    rebaseDragFrom = '';
    if (!from || from === name) return;
    openRebaseDropMenu(e.clientX, e.clientY, from, name);
  });
}

function openRebaseDropMenu(x, y, fromName, ontoName) {
  const from = branchByName(fromName);
  const onto = branchByName(ontoName);
  if (!from || !onto) return;
  const lane = from.hasLane ? laneByIndex(from.laneIndex) : null;
  if (!lane) {
    toast('Open this tip as a lane before rebasing', 'warn');
    return;
  }
  const label = lane.branch || lane.name;
  const { menu, add, addSep } = ctxMenuAt(x, y);
  add(`Rebase ${label} on ${onto.name}`, () => runConflictable(
    'lane.rebase',
    lane,
    onto.name,
    'rebase',
    `Rebased ${label} onto ${onto.name}`,
  ), { icon: 'arrow-counter-clockwise' });
  addSep();
  add('Cancel', () => {}, { icon: 'x' });
  attachCtxMenu(menu);
}

let sectionLayoutRo = null;
function ensureSectionLayoutObserver() {
  const scroll = el.panel?.querySelector('.panel-scroll');
  if (!scroll) return;
  if (!sectionLayoutRo) {
    sectionLayoutRo = new ResizeObserver(() => {
      if (!el.panel || el.panel.hidden) return;
      layoutPanelSections(el.panel, panelSectionHeights());
    });
  }
  sectionLayoutRo.disconnect();
  sectionLayoutRo.observe(scroll);
}

/** Saved section heights; Lanes starts taller when it holds the resource tree (a saved height wins). */
function panelSectionHeights() {
  return readSectionHeights(globalThis.localStorage, sectionHeightDefaults({ tree: Boolean(state.board?.resourceTree) || activeTab()?.kind === 'project' }));
}

function bindSectionResize(handle) {
  if (!handle || handle.dataset.bound === '1') return;
  handle.dataset.bound = '1';
  const key = handle.dataset.sectionResize;
  if (!key || !(key in SECTION_HEIGHT_DEFAULTS)) return;

  const persist = (px) => {
    const scroll = el.panel?.querySelector('.panel-scroll');
    const preferred = panelSectionHeights();
    const keys = openSectionKeys(el.panel);
    const budget = measureOpenBodyBudget(scroll);
    const heights = writeSectionHeights(
      resizeSectionHeights(preferred, key, px, keys, budget),
    );
    layoutPanelSections(el.panel, heights);
  };

  handle.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const body = el.panel?.querySelector(`[data-section="${key}"]`);
    const startH = body?.offsetHeight || panelSectionHeights()[key];
    handle.classList.add('is-active');
    document.body.classList.add('is-row-resizing');
    const onMove = (ev) => {
      persist(startH + (ev.clientY - startY));
    };
    const onUp = () => {
      handle.classList.remove('is-active');
      document.body.classList.remove('is-row-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  handle.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    persist(sectionHeightDefaults({ tree: Boolean(state.board?.resourceTree) || activeTab()?.kind === 'project' })[key]);
  });
}

// #117 pinned branches per repo (right-click → Pin to top). Per-viewer convenience, like the baseline pick.
const BRANCH_PINS_KEY = 'plenum.branchPins';

function branchPins(root) {
  try { return JSON.parse(localStorage.getItem(BRANCH_PINS_KEY) || '{}')?.[root] || []; } catch { return []; }
}

function toggleBranchPin(root, name) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem(BRANCH_PINS_KEY) || '{}') || {}; } catch { /* fresh */ }
  const cur = all[root] || [];
  all[root] = cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name];
  if (!all[root].length) delete all[root];
  try { localStorage.setItem(BRANCH_PINS_KEY, JSON.stringify(all)); } catch { /* session only */ }
}

// #46 - which tip the branch list counts against. '' = each branch's upstream (default).
const BRANCH_VS_KEY = 'plenum.branchVs';

function readBranchVs() {
  try { return JSON.parse(localStorage.getItem(BRANCH_VS_KEY) || '{}') || {}; } catch { return {}; }
}

function setBranchVs(root, name) {
  const all = readBranchVs();
  if (name) all[root] = name;
  else delete all[root];
  try { localStorage.setItem(BRANCH_VS_KEY, JSON.stringify(all)); } catch { /* session only */ }
}

/** Chosen baseline name for this repo, or '' for upstream. Only offered once an extra baseline is configured. */
function branchVs(board) {
  if (!board?.baselines?.length) return '';
  const v = readBranchVs()[board.root] || '';
  return v === board.teamBranch || board.baselines.some((x) => x.name === v) ? v : '';
}

/** Resolved ref (origin/demo) for the chosen baseline, or '' for upstream. */
function branchVsRef(board) {
  const v = branchVs(board);
  if (!v) return '';
  return v === board.teamBranch ? board.teamRef : board.baselines.find((x) => x.name === v).ref;
}

function branchVsSelectHTML(board) {
  if (!board?.baselines?.length) return '';
  const cur = branchVs(board);
  const opt = (value, label) => `<option value="${esc(value)}"${value === cur ? ' selected' : ''}>${esc(label)}</option>`;
  // #79/#80 clear label + body face; baselines also listed under Settings (#101)
  // #107 icon button over a native select: compact header, still keyboard/VoiceOver friendly.
  return `<label class="branch-vs-wrap${cur ? ' is-set' : ''}" title="↓↑ compare against: ${esc(cur || 'upstream')}. Add baselines in Settings → Branches &amp; folders.">
    ${iconHTML('arrows-left-right', 'sm')}${cur ? `<span class="branch-vs-label">${esc(cur)}</span>` : ''}
    <select class="branch-vs" data-branch-vs aria-label="Count branches ahead and behind against">
      ${opt('', 'upstream')}${opt(board.teamBranch, board.teamBranch)}${board.baselines.map((x) => opt(x.name, x.name)).join('')}
    </select>
  </label>`;
}

/** { behind, ahead, ref } vs the chosen baseline (or upstream); null when there is nothing to compare to. */
function branchDrift(br, board) {
  const vs = branchVs(board);
  if (!vs) {
    return br.upstream ? { behind: br.upstreamBehind || 0, ahead: br.upstreamAhead || 0, ref: br.upstream } : null;
  }
  if (br.remote) return null; // counts are only read for local tips
  const c = vs === board.teamBranch ? br : br.vs?.[vs];
  return c ? { behind: c.behind || 0, ahead: c.ahead || 0, ref: branchVsRef(board) } : null;
}

/** Commits on a local branch that has no remote copy yet (cloud count); 0 when it has one or the repo has no remote. */
function unpushedOnlyCount(br) {
  if (!br || br.remote || br.isTeam || br.upstream || br.hasRemote) return 0;
  if (!state.board?.origin?.url) return 0;
  return br.ahead || 0;
}

function branchMetaHTML(br, board) {
  if (br.operation) return `<span class="metas"><span class="meta bad" title="${esc(br.operation)} is stopped half-way on this branch's lane">${opLabelHTML(br.operation)}</span></span>`;
  // Branch list: vs upstream by default (pull/push); a named baseline when one is picked in the header (#46).
  const d = branchDrift(br, board);
  const local = !d && unpushedOnlyCount(br);
  if (local) {
    return `<span class="metas"><span class="meta drift" title="${local} commit${local === 1 ? '' : 's'}, branch not on origin yet"><span class="drift-n">${iconHTML('cloud-arrow-up')}${local}</span></span></span>`;
  }
  if (!d?.behind && !d?.ahead) return `<span class="metas"></span>`;
  const one = (n, name) => `<span class="drift-n">${iconHTML(name)}${n}</span>`;
  const bits = (d.behind ? one(d.behind, 'arrow-down') : '') + (d.ahead ? one(d.ahead, 'arrow-up') : '');
  return `<span class="metas"><span class="meta drift" title="vs ${esc(d.ref)}">${bits}</span></span>`;
}

function branchRowHTML(br, label, board, selectedLane, refreshing = false, pinned = false) {
  const where = br.isPrimary
    ? 'primary'
    : br.hasLane
      ? 'lane'
      : br.remote
        ? 'remote'
        : 'local';
  const current = laneByIndex(selectedLane);
  const isCurrent = (br.hasLane && br.laneIndex === selectedLane)
    || (!br.hasLane && current && (current.branch === br.name || current.branch === br.short));
  const drift = branchDrift(br, board);
  const title = [
    br.name,
    refreshing ? 'list refreshing' : null,
    br.operation ? `${br.operation} stopped half-way · select the lane to resolve` : null,
    isCurrent ? 'checked out here' : where,
    'Double-click to checkout · Right-click for more',
    br.upstream ? `tracks ${br.upstream}` : 'no upstream',
    drift && (drift.behind || drift.ahead)
      ? `vs ${drift.ref}: ${drift.behind} behind, ${drift.ahead} ahead`
      : (drift ? `in sync with ${drift.ref}` : ''),
  ].filter(Boolean).join(' · ');
  const mark = br.operation
    ? iconHTML('warning-circle', 'sm')
    : isCurrent
    ? iconHTML('check-circle', 'sm current')
    : iconHTML(pinned ? 'push-pin' : br.remote ? 'cloud-arrow-down' : 'git-branch', 'sm');
  const kind = br.remote ? 'remote' : 'local';
  // #126 actions are right-click only (context menu); kind stays on the wrap for styling/copy
  return `<div class="branch-row-wrap${isCurrent ? ' current' : ''}${refreshing ? ' refreshing' : ''}${pinned ? ' pinned' : ''}" data-branch-kind="${kind}">
    <button class="lane-row branch-row${isCurrent ? ' selected current' : ''}${refreshing ? ' refreshing' : ''}" type="button" title="${esc(title)}" data-branch-name="${esc(br.name)}" aria-current="${isCurrent ? 'true' : 'false'}">
      ${mark}
      <span class="lane-main"><span class="name">${esc(label)}</span>${branchMetaHTML(br, board)}</span>
    </button>
  </div>`;
}

function renderBranchListHTML(branches, board, selectedLane, refreshing = false, remote = false) {
  // #117 pinned tips sit on top with their full name; the rest keep folders.
  const pins = branchPins(board.root);
  const pinned = branches.filter((br) => pins.includes(br.name)).sort((a, b) => pins.indexOf(a.name) - pins.indexOf(b.name));
  const { singles, folders } = groupBranchesByPrefix(branches.filter((br) => !pins.includes(br.name)));
  // #117 local: standalone tips first, then folders. Remote: folders first (#63), then tips.
  const foldersFirst = remote;
  const entries = [
    ...singles.map((s) => ({ kind: 'single', sort: s.label, ...s })),
    ...[...folders.keys()].map((key) => ({ kind: 'folder', sort: key, key, items: folders.get(key) })),
  ].sort((a, b) => (a.kind === b.kind ? a.sort.localeCompare(b.sort) : (a.kind === 'folder') === foldersFirst ? -1 : 1));
  const parts = [];
  // #166 sticky pin zone: pinned tips stay at the top while the list scrolls (pin icon only — no divider).
  if (pinned.length) {
    const pinParts = pinned.map((br) => branchRowHTML(br, br.short || br.name.replace(/^origin\//, ''), board, selectedLane, refreshing, true));
    parts.push(`<div class="branch-pins">${pinParts.join('')}</div>`);
  }
  for (const entry of entries) {
    if (entry.kind === 'single') {
      parts.push(branchRowHTML(entry.br, entry.label, board, selectedLane, refreshing));
      continue;
    }
    const key = remote ? `r:${entry.key}` : entry.key;
    const open = state.branchFilter.trim() || (remote ? state.openRemoteFolders.has(key) : !state.collapsedBranchFolders.has(key));
    parts.push(`<button class="lane-row branch-folder" type="button" data-branch-folder="${esc(key)}" aria-expanded="${open}">
      <span class="mark">${iconHTML('folder-simple', 'sm')}</span>
      <span class="name">${esc(entry.key)}/</span>
      <span class="meta">${entry.items.length}</span>
    </button>`);
    if (open) {
      const kids = [...entry.items].sort((a, b) => a.label.localeCompare(b.label));
      parts.push(`<div class="branch-folder-kids">${kids.map(({ br, label }) => branchRowHTML(br, label, board, selectedLane, refreshing)).join('')}</div>`);
    }
  }
  return parts.join('');
}

/** Local branch tip for a lane (ahead/behind vs its upstream). */
function laneBranchTip(l) {
  return (state.board?.branches || []).find((x) => !x.remote && (x.name === l.branch || x.short === l.branch)) || null;
}

/** Remote name for Push labels: upstream’s remote, else origin (first-push default). */
function pushRemoteName(br) {
  const up = br?.upstream;
  if (up) {
    const slash = up.indexOf('/');
    return slash > 0 ? up.slice(0, slash) : up;
  }
  return 'origin';
}

/** True when this tip has commits to push (upstream ahead, lane unpushed, or first push). */
function branchHasPush(br) {
  if (!br || br.remote) return false;
  if (br.upstream) return (br.upstreamAhead || 0) > 0;
  if (!br.hasRemote) return true;
  if (br.hasLane) {
    const holder = laneByIndex(br.laneIndex);
    return Boolean(holder?.unpushed);
  }
  // No upstream yet: allow a first push to create origin/<name>, even when the
  // branch currently points at the same commit as its base.
  return (br.ahead || 0) > 0;
}

/** Local and upstream have diverged (typical after rebase) — needs an explicit force push. */
function laneDivergedFromUpstream(l) {
  const br = laneBranchTip(l);
  return Boolean(br && (br.upstreamAhead || 0) > 0 && (br.upstreamBehind || 0) > 0);
}

/** True when a non-lane local branch actually has unpushed or diverged history on a remote. */
function branchCanForcePush(br) {
  if (!br || br.remote) return false;
  if (!br.hasRemote && !br.upstream) return false;
  return Boolean(branchHasPush(br) || (br.upstreamAhead || 0) > 0 || (br.upstreamBehind || 0) > 0);
}

function laneDetached(l) {
  return Boolean(l && (l.detached || !l.branch));
}

function boardBisecting() {
  return Boolean(state.board?.bisecting);
}

/** Follow main applies to lanes on their own branch: not Protected, detached, mid-operation, or on the team branch. */
function canFollow(l) {
  return Boolean(l && !l.isPrimary && l.branch && !l.detached && !l.onTeamBranch && !l.operation && !boardBisecting());
}

/** While following a lane that can just fast-forward, "Rebase onto…" is redundant. */
function followHandlesBehind(l) {
  return Boolean(l?.follow && !['diverged', 'paused', 'error'].includes(l.follow.state));
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** [Pull][↻ main 3↓]: off, following, waiting, or paused on a conflict. */
function followSegHTML(l) {
  if (!canFollow(l)) return '';
  const team = state.board?.teamBranch || 'main';
  const f = l.follow;
  const behind = Number(l.behind) || 0;
  const label = `<span class="mono">${esc(team)}${behind ? ` ${behind}↓` : ''}</span>`;
  const seg = (cls, ico, act, title) => `<button class="btn follow-seg${cls ? ` ${cls}` : ''}" type="button" data-act="${act}" data-follow title="${esc(title)}" aria-label="${esc(title)}">${iconHTML(ico, 'sm')}${label}</button>`;
  // Off: no chip. Follow is switched on from the lane menu, so the row next to Pull isn't about main.
  if (!f) return '';
  if (f.state === 'paused') {
    return seg('warn', 'warning-circle', 'followPull', `${team} conflicts with ${l.branch} in ${plural(f.files || 0, 'file')}. Click to pull and resolve. Right-click to stop following.`);
  }
  if (f.state === 'error') {
    return seg('warn', 'warning-circle', 'followPull', `Couldn’t pull ${team}: ${f.message || 'git failed'}. Click to pull now. Right-click to stop following.`);
  }
  if (behind && f.state === 'diverged') {
    return seg('on', 'git-merge', 'followPull', `${l.branch} has its own commits, so ${team} needs a merge or rebase. Plenum won’t do that on its own. Click to choose. Right-click to stop following.`);
  }
  if (behind && f.state === 'waiting') {
    return seg('on', 'clock', 'follow', `Waiting: commit or stash your changes and ${team} pulls in on the next fetch. Click to stop following.`);
  }
  const last = f.state === 'pulled' && f.count ? ` Last pulled ${plural(f.count, 'commit')}.` : '';
  return seg('on', 'arrows-clockwise', 'follow', `Following ${team}.${last} Click to stop.`);
}

/**
 * Auto-pull status for the Pull button: { cls, title }. On = a primary line circling the Pull icon;
 * waiting = amber. Off = nothing (turned on from the ▾ menu).
 */
function autoPullState(l) {
  const a = l?.autoPull;
  if (!a || !l.branch) return null;
  const tip = laneBranchTip(l);
  const up = tip?.upstream || '';
  if (!up) return { cls: 'auto-on', title: `Auto-pull is on and starts once ${l.branch} is pushed: it has no remote branch of its own yet.` };
  const behind = tip.upstreamBehind || 0;
  if (behind && (tip.upstreamAhead || 0) > 0) return { cls: 'auto-on', title: `Auto-pull is on but can’t fast-forward: ${l.branch} has commits ${up} doesn’t. Plenum won’t merge on its own.` };
  if (behind && a.waiting) return { cls: 'auto-wait', title: `Auto-pull is waiting: local changes are in the way of ${up}. Commit or stash them and it pulls on the next fetch.` };
  return { cls: 'auto-on', title: `Auto-pull is on: after every fetch, ${l.branch} fast-forwards to ${up} when it can.` };
}

/** Auto-pull on and a background fetch (+ pull) running: Pull shows the normal busy spinner. */
const autoPulling = () => fetchingByRoot.has(state.board?.root);

function paintPullSync() {
  const on = autoPulling();
  const manual = state.opsByTab.get(state.store.activeId)?.act === 'pull';
  document.querySelectorAll('.btn-join.sync > [data-act="pull"]').forEach((b) => {
    if (on) b.classList.add('busy');
    else if (!manual) b.classList.remove('busy');
  });
}

/** ▾ next to Pull: pull now, and the opt-ins (auto-pull, follow main) as checkboxes. */
function openPullMenu(anchor, lane) {
  const r = anchor.getBoundingClientRect();
  const { menu, add, addSep } = ctxMenuAt(r.left, r.bottom + 4);
  menu.setAttribute('role', 'menu');
  const check = (on) => {
    const item = menu.lastElementChild;
    item.setAttribute('role', 'menuitemcheckbox');
    item.setAttribute('aria-checked', String(on));
  };
  // Same rule as handleAction: a diverged open repo pulls on its own.
  const spans = laneSyncHalves(lane).length > 0 && !laneDivergedFromUpstream(lane);
  const here = spans ? ` in ${baseName(state.board.root)}` : '';
  add(spans ? 'Pull in all repos' : 'Pull now', () => handleAction('pull', lane), { icon: 'cloud-arrow-down' });
  if (spans) add(`Pull only${here}`, () => handleAction('pullOne', lane));
  addSep();
  add(`Auto-pull after fetch${here}`, () => toggleAutoPull(lane, !lane.autoPull), lane.autoPull ? { icon: 'check' } : false);
  check(Boolean(lane.autoPull));
  if (canFollow(lane)) {
    const team = state.board?.teamBranch || 'main';
    add(`Follow ${team}${here}`, () => toggleFollow(lane, !lane.follow), lane.follow ? { icon: 'check' } : false);
    check(Boolean(lane.follow));
  }
  attachCtxMenu(menu, anchor);
}

async function toggleAutoPull(lane, on) {
  const tabId = beginOp('autoPull');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const res = await invoke('lane.autoPull', ...pin(lane.index, on));
    if (!settleBoard(tabId, root, res?.board)) return;
    if (res.follow?.length) toastFollowEvents(res.follow);
    else if (on) toast(`Auto-pull on for ${lane.branch}`, 'ok', { detail: 'After every fetch, Plenum fast-forwards it from its remote when it can. It never merges.' });
    else toast(`Auto-pull off for ${lane.branch}`, 'ok', { action: { label: 'Turn on again', run: () => toggleAutoPull(laneByIndex(lane.index) || lane, true) } });
  } finally {
    endOp(tabId, 'autoPull');
  }
}

/** Long-lived lanes (demo, staging, release) stay open on purpose, so old-lane reminders skip them. */
async function toggleLongLived(lane, on) {
  const tabId = beginOp('longLived');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const res = await invoke('lane.longLived', ...pin(lane.index, on));
    if (!settleBoard(tabId, root, res?.board)) return;
    const again = { label: 'Undo', run: () => toggleLongLived(laneByIndex(lane.index) || lane, !on) };
    if (on) toast(`${lane.branch} is long-lived`, 'ok', { detail: 'No more reminders about it being old.', action: again });
    else toast(`${lane.branch} is a feature lane again`, 'ok', { detail: 'You get reminded when it has been open a while.', action: again });
  } finally {
    endOp(tabId, 'longLived');
  }
}

async function toggleFollow(lane, on) {
  const team = state.board?.teamBranch || 'main';
  const tabId = beginOp('follow');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const res = await invoke('lane.follow', ...pin(lane.index, on));
    if (!settleBoard(tabId, root, res?.board)) return;
    if (res.follow?.length) toastFollowEvents(res.follow);
    else if (on) toast(`${lane.branch} follows ${team}`, 'ok', { detail: `After every fetch, Plenum fast-forwards to ${team} when it can, and flags anything that needs a merge or rebase.` });
    else toast(`${lane.branch} stopped following ${team}`, 'ok', { action: { label: 'Follow again', run: () => toggleFollow(laneByIndex(lane.index) || lane, true) } });
  } finally {
    endOp(tabId, 'follow');
  }
}

/** Flagged lanes go through the normal Pull sheet: you pick merge or rebase, conflicts open the walk. */
function pullTeamNow(lane) {
  // Not ahead: 'merge' pulls origin/<team> and git fast-forwards ('ff-only' would pull the lane's own upstream).
  return Number(lane.ahead) > 0 ? openPullChoiceSheet(lane) : pullWithMode(lane, 'merge');
}

function toastFollowEvents(events) {
  for (const ev of events) {
    const lane = laneByIndex(ev.laneIndex);
    const team = ev.team || 'main';
    if (ev.state === 'pulled') {
      toast(`Pulled ${plural(ev.count, 'commit')} from ${team} into ${ev.branch}`, 'ok');
    } else if (['diverged', 'paused', 'error'].includes(ev.state)) {
      const msg = ev.state === 'diverged'
        ? `${team} moved ${plural(ev.count, 'commit')} ahead of ${ev.branch}, which has its own commits. Pull when you’re ready; Plenum won’t merge or rebase on its own.`
        : ev.state === 'paused'
          ? `${team} conflicts with ${ev.branch} in ${plural(ev.files, 'file')}. Nothing changed.`
          : `Couldn’t pull ${team} into ${ev.branch}: ${ev.message}`;
      toast(msg, ev.state === 'diverged' ? '' : 'warn', {
        actions: lane ? [
          { label: ev.state === 'paused' ? 'Pull and resolve…' : 'Pull…', primary: true, run: () => pullTeamNow(laneByIndex(ev.laneIndex) || lane) },
          { label: 'Stop following', run: () => toggleFollow(laneByIndex(ev.laneIndex) || lane, false) },
        ] : null,
      });
    }
  }
}

/** Halves of a project lane with the board each one lives in; empty unless it spans 2+ repos on one branch. */
function laneSyncHalves(lane) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || !lane || lane.isPrimary || !lane.branch) return [];
  const halves = projectLaneHalves(lane).map((h) => ({
    ...h,
    board: h.repo === tab.path ? state.board : projectBoards.get(h.repo),
    missing: (tab.missing || []).includes(h.repo),
  }));
  return halves.filter((h) => h.lane.branch === lane.branch).length > 1 ? halves : [];
}

/** Header numbers for a spanning lane: summed behind and to-push counts, plus a per-repo tooltip. */
function laneSyncSummary(lane, halves) {
  const rows = halves.filter((h) => h.board && h.lane.branch === lane.branch).map((h) => ({ repo: baseName(h.repo), ...halfState(h.board, h.lane) }));
  const names = rows.map((r) => r.repo);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return {
    n: rows.length,
    behind: rows.reduce((t, r) => t + r.behind, 0),
    push: rows.reduce((t, r) => t + (r.diverged ? 0 : r.pushCount), 0), // diverged repos are skipped
    canPush: rows.some((r) => r.hasPush && !r.diverged),
    pullTitle: `Pull ${lane.name} in ${list}${rows.some((r) => r.behind) ? ` (${rows.filter((r) => r.behind).map((r) => `${r.repo} ${r.behind}↓`).join(', ')})` : ''}`,
    pushTitle: `Push ${lane.name} in ${list}${rows.some((r) => r.pushCount) ? ` (${rows.filter((r) => r.pushCount).map((r) => `${r.repo} ${r.diverged ? 'diverged, skipped' : `${r.pushCount}↑`}`).join(', ')}, as of the last fetch)` : ''}`,
  };
}

const SYNC_WORDS = { pull: ['Pull', 'Pulled', 'Pulling', 'pulled'], push: ['Push', 'Pushed', 'Pushing', 'pushed'] };

/**
 * Pull or Push a lane in every repo it spans, one repo at a time. Keeps going past a failure,
 * stops at a conflict, and ends with one toast that names what still needs you.
 */
async function syncLaneHalves(act, lane) {
  const tab = activeTab();
  const tabId = tab?.id;
  if (!tabId || !beginOp(act)) return;
  const [Verb, Done, Doing, done] = SYNC_WORDS[act];
  const openRoot = state.board?.root;
  const results = [];
  let stop = null;
  let plan = [];
  try {
    await loadProjectBoards(); // fresh lane indexes and counts for the other repos
    if (state.store.activeId !== tabId) return;
    const lead = laneByIndex(lane.index) || lane;
    plan = planLaneSync(act, laneSyncHalves(lead), lead.branch);
    for (const p of plan.filter((x) => x.run)) {
      setOpProgress(act, `${Doing} ${baseName(p.repo)}…`);
      const own = p.repo === openRoot;
      try {
        if (own) await drainWipBeforeOp(tabId, p.lane.index);
        const res = await api.invoke(`lane.${act}`, p.lane.index, act === 'pull' ? { mode: 'ff-only' } : undefined, { __root: p.repo });
        if (res?.conflict) { stop = { p, res }; break; }
        if (own) settleBoard(tabId, openRoot, res);
        else if (res?.lanes) projectBoards.set(p.repo, res);
        results.push({ p, ok: true });
      } catch (e) {
        const rejected = act === 'push' && isPushRejected(e);
        results.push({ p, reason: rejected ? 'rejected, pull first' : (cleanGitMessage(e) || String(e?.message || e)).split('\n')[0], fix: rejected ? 'push' : 'open' });
      }
    }
  } finally {
    endOp(tabId, act);
  }
  loadProjectBoards();
  if (state.store.activeId !== tabId) return;
  const ok = results.filter((r) => r.ok).map((r) => baseName(r.p.repo));
  const left = plan.filter((p) => p.run && !results.some((r) => r.p === p) && p !== stop?.p).map((p) => baseName(p.repo));
  if (stop) {
    const { p, res } = stop;
    if (p.repo !== openRoot) await openProjectLane(p.repo, p.lane.path);
    if (state.store.activeId !== tabId) return;
    state.conflictRoot = res.conflictRoot || null;
    openConflictSheet(laneByIndex(state.selectedLane) || p.lane, res);
    if (left.length) toast(`${left.join(', ')} not ${done} yet`, 'warn', { detail: `Resolve ${baseName(p.repo)}, then ${Verb} again` });
    return;
  }
  const needs = [...plan.filter((p) => !p.run && !p.quiet), ...results.filter((r) => !r.ok).map((r) => ({ ...r.p, reason: r.reason, fix: r.fix }))];
  if (!needs.length) {
    if (ok.length) toast(`${Done} ${lane.name} in ${ok.length === 1 ? ok[0] : `${ok.length} repos`}`, 'ok');
    else toast(`Nothing to ${act} in ${lane.name}`, '');
    return;
  }
  const first = needs.find((n) => n.fix);
  const fixLabel = first?.fix === 'pull' ? `Pull ${baseName(first.repo)}…` : first?.fix === 'push' ? `Push ${baseName(first.repo)}…` : `Open ${baseName(first?.repo || '')}`;
  toast(ok.length ? `${Done} ${lane.name} in ${ok.join(', ')}` : `Couldn’t ${act} ${lane.name}`, 'warn', {
    sticky: true, // the only place that says what is left
    detail: needs.map((n) => `${baseName(n.repo)}: ${n.reason}`).join(' · '),
    actions: first ? [{
      label: fixLabel,
      primary: true,
      run: async () => {
        if (state.store.activeId !== tabId) return;
        await openProjectLane(first.repo, first.lane.path);
        if (state.store.activeId !== tabId) return;
        const here = laneByIndex(state.selectedLane);
        if (!here) return;
        if (first.fix === 'pull') openPullChoiceSheet(here);
        else if (first.fix === 'push') openPushChoice({ kind: 'lane', lane: here, reason: 'rejected' });
      },
    }] : null,
  });
}

function gitActionsHTML(l) {
  // Fixed slots: Commit · Stash · Pop · Pull · Push (or Force push when diverged).
  const stashes = state.board?.stashCount || 0;
  const a = [];
  if (l?.operation) {
    // Half-done rebase/merge: pull/push/stash would fail or make it worse, so the only way forward is the walk (Continue / Skip / Abort).
    a.push(`<button class="btn primary" type="button" data-act="conflicts" title="Finish or abort the ${esc(l.operation)} that was left half-done">${iconHTML('warning-circle', 'sm')}Resolve ${esc(l.operation)}…</button>`);
    return a.join('');
  }
  if (state.conflictRoot) {
    a.push(`<button class="btn" type="button" data-act="conflicts" title="Pick up the conflict walk">${iconHTML('warning-circle', 'sm')}Resolve conflicts</button>`);
  }
  if (boardBisecting()) {
    a.push(`<button class="btn" type="button" data-act="bisect" title="Bisect in progress">${iconHTML('magnifying-glass', 'sm')}Bisect…</button>`);
    return a.join('');
  }
  if (laneDetached(l)) {
    a.push(`<button class="btn primary" type="button" data-act="createBranchDetached" title="Create a branch at this tip">${iconHTML('git-branch', 'sm')}Create branch here…</button>`);
    return a.join('');
  }
  // Keep data-act even when muted so busy overlays can reattach after paint.
  a.push(l.dirty
    ? `<button class="btn" type="button" data-act="commit" title="Commit on ${esc(l.name)}">${iconHTML('git-commit', 'sm')}Commit</button>`
    : `<button class="btn" type="button" data-act="commit" disabled title="Working tree clean">${iconHTML('git-commit', 'sm')}Commit</button>`);
  a.push(l.dirty
    ? `<button class="btn" type="button" data-act="stash" title="Stash uncommitted changes">${iconHTML('stack', 'sm')}Stash</button>`
    : `<button class="btn" type="button" data-act="stash" disabled title="Nothing to stash">${iconHTML('stack', 'sm')}Stash</button>`);
  a.push(stashes
    ? `<button class="btn" type="button" data-act="stashPop" title="Pop, apply or drop a stash">${iconHTML('stack', 'sm')}Pop stash…${stashes > 1 ? ` · ${stashes}` : ''}</button>`
    : `<button class="btn" type="button" data-act="stashPop" disabled title="No stash">${iconHTML('stack', 'sm')}Pop stash…</button>`);
  const tip = laneBranchTip(l);
  const diverged = !l.isPrimary && laneDivergedFromUpstream(l);
  // A lane in several repos: Pull and Push run in each of them (Force push stays per repo).
  const span = diverged ? null : (() => { const h = laneSyncHalves(l); return h.length ? laneSyncSummary(l, h) : null; })();
  const pullBehind = span ? span.behind : (tip?.upstreamBehind || 0);
  const repos = span ? ` <span class="btn-repos" aria-hidden="true">×${span.n}</span>` : '';
  // When diverged (typical after rebase), Force push is the one next step — don't also light Pull.
  const pullTitle = diverged
    ? `Diverged from ${esc(tip?.upstream || 'upstream')}. Pull would re-merge the old remote tip — Force push is usually right after a rebase.`
    : `${pullBehind ? `${pullBehind} behind ${esc(tip.upstream)}. ` : ''}Pull ${esc(l.name)} (ff-only)`;
  const auto = autoPullState(l);
  const pullBtn = `<button class="btn${pullBehind && !diverged ? ' primary' : ''}${auto && autoPulling() ? ' busy' : ''}" type="button" data-act="pull" title="${auto ? `${esc(auto.title)} ` : ''}${span ? esc(span.pullTitle) : pullTitle}"${span ? ` aria-label="Pull in ${span.n} repos"` : ''}>${iconHTML('cloud-arrow-down', 'sm')}Pull${pullBehind ? ` <span class="mono">${pullBehind}↓</span>` : ''}${repos}</button>`;
  const caret = `<button class="btn pull-caret" type="button" data-act="pullMenu" data-follow aria-haspopup="menu" aria-label="Pull options" title="Pull options: auto-pull, follow ${esc(state.board?.teamBranch || 'main')}">${iconHTML('caret-down', 'sm')}</button>`;
  const sync = auto ? ` sync ${auto.cls}` : '';
  a.push(`<span class="btn-join${sync}">${pullBtn}${caret}${followSegHTML(l)}</span>`);
  if (diverged) {
    const up = tip?.upstream || 'upstream';
    const ahead = tip?.upstreamAhead || 0;
    const behind = tip?.upstreamBehind || 0;
    a.push(`<button class="btn danger" type="button" data-act="forcePush" title="Recommended after a rebase. Diverged from ${esc(up)} (${ahead}↑ ${behind}↓). Uses Settings → Force push mode (default: with lease).">${iconHTML('warning-circle', 'sm')}Force push</button>`);
  } else if (span) {
    a.push(span.canPush
      ? `<button class="btn" type="button" data-act="push" title="${esc(span.pushTitle)}" aria-label="Push in ${span.n} repos">${iconHTML('arrow-up', 'sm')}Push${span.push ? ` <span class="mono">${span.push}</span>` : ''}${repos}</button>`
      : `<button class="btn" type="button" data-act="push" disabled title="Nothing to push in ${span.n} repos">${iconHTML('arrow-up', 'sm')}Push${repos}</button>`);
  } else {
    // Prefer upstream ahead when the tip tracks a remote; else lane.unpushed (first-push / no upstream).
    const pushCount = tip?.upstream ? (tip.upstreamAhead || 0) : (l.unpushed || 0);
    const remote = pushRemoteName(tip);
    const pushTitle = tip?.upstream
      ? `Push ${esc(l.name)} to ${esc(remote)} (${pushCount} ahead of ${esc(tip.upstream)})`
      : `Push ${esc(l.name)} to ${esc(remote)}`;
    const canPush = tip ? branchHasPush(tip) : pushCount > 0;
    a.push(canPush
      ? `<button class="btn" type="button" data-act="push" title="${pushTitle}">${iconHTML('arrow-up', 'sm')}Push${pushCount ? ` <span class="mono">${pushCount}</span>` : ''}</button>`
      : `<button class="btn" type="button" data-act="push" disabled title="Nothing to push">${iconHTML('arrow-up', 'sm')}Push</button>`);
  }
  if (!l.isPrimary && l.readiness !== 'safe') {
    if (l.behind && !followHandlesBehind(l)) {
      a.push(`<button class="btn" type="button" data-act="rebase" title="Rebase onto a tip (default ${esc(state.board.teamRef)})">${iconHTML('arrow-counter-clockwise', 'sm')}Rebase onto…</button>`);
    } else if (l.ahead && !l.dirty) {
      a.push(`<button class="btn" type="button" data-act="finish" title="Finish this lane: pick merge target, stop, remove">${iconHTML('git-merge', 'sm')}Finish…</button>`);
    }
  }
  return a.join('');
}

const EDITOR_ICON = { cursor: 'cursor', vscode: 'vscode', zed: 'zed', windsurf: 'windsurf', custom: 'arrow-square-out' };
const EDITOR_LABEL = { cursor: 'Cursor', vscode: 'VS Code', zed: 'Zed', windsurf: 'Windsurf' };
/** Saved editor, or the first installed one when it isn't on this Mac (mirrors os.openEditor). */
const effectiveEditor = () => {
  const p = state.prefs.editor;
  if (p === 'custom' || !state.editors.length || state.editors.find((e) => e.id === p)?.available) return p;
  return state.editors.find((e) => e.available && e.id !== 'custom')?.id || p;
};
const editorLabelOf = (id) => EDITOR_LABEL[id] || (id === 'custom' ? 'editor' : 'editor');
/** What Open actually launches (may fall back when the saved app is missing). */
const editorName = () => editorLabelOf(effectiveEditor());
const editorIcon = () => EDITOR_ICON[effectiveEditor()] || 'arrow-square-out';
/** Icon for the Settings → Editor row: always the saved choice, not the fallback. */
const savedEditorIcon = () => {
  const p = state.prefs.editor;
  if (p === 'custom') return 'folder-simple';
  return EDITOR_ICON[p] || 'arrow-square-out';
};

function editorBtnHTML() {
  const n = editorName();
  const saved = state.prefs.editor;
  const eff = effectiveEditor();
  const tip = saved !== eff && saved !== 'custom'
    ? `Open in ${n} (${editorLabelOf(saved)} isn’t installed — using ${n})`
    : `Open in ${n}`;
  return `<button class="iconbtn framed primary" type="button" data-act="editor" title="${esc(tip)}" aria-label="${esc(tip)}">${iconHTML(editorIcon())}</button>`;
}

/** Inline reconcile progress shown at the top of the Lanes section while shared/lane services rewire. */
function reconcileProgressHTML(rec) {
  const model = reconcileProgressModel(rec);
  if (!model) return '';
  const stepIcon = (s) => {
    if (s === 'running') return '<i class="spinner btn-spin reconcile-spin" aria-hidden="true"></i>';
    if (s === 'done') return iconHTML('check-circle', 'sm');
    if (s === 'failed') return iconHTML('warning-circle', 'sm');
    if (s === 'skipped') return iconHTML('minus', 'sm');
    return iconHTML('circle-dashed', 'sm');
  };
  const rows = model.steps.map((s) => `
    <li class="reconcile-step is-${esc(s.state)}" data-reconcile-step="${esc(s.key)}" data-step-state="${esc(s.state)}" title="${esc(s.title)}">
      <span class="reconcile-mark" aria-hidden="true">${stepIcon(s.state)}</span>
      <span class="reconcile-msg">${esc(s.headline)}</span>
    </li>`).join('');
  return `<div class="reconcile-progress" data-reconcile-progress role="status" aria-live="polite">
    <div class="reconcile-head">
      <span class="reconcile-title">${esc(model.title)}</span>
      <span class="reconcile-count mono">${model.doneCount}/${model.totalCount}</span>
    </div>
    <ul class="reconcile-steps">${rows}</ul>
  </div>`;
}

/* Lane reminders: lanes open longer than the reminder threshold get a note above Lanes and a
   prompt to finish, clean up or snooze them. In a project the note lists every repo's old lanes.
   Lanes marked long-lived are never reminded about. */

const REMINDER_PRIMARY = {
  cleanup: ['broom', 'Clean up'],
  finish: ['git-merge', 'Finish'],
  open: ['stack', 'Open'],
};
const reminderSigByRoot = new Map(); // root → lane fields the due list depends on
const remindersInFlight = new Map(); // root → another load was asked for meanwhile

function reminderFacts(l) {
  return { landed: l.landed ?? l.readiness === 'safe', dirty: l.dirty, running: l.running, detached: l.detached };
}

const reminderLabel = (l) => l.name || l.label || l.branch || l.folder;
const reminderAge = (l) => `${Math.floor(l.ageHours || 0)}h`;

/** Due lanes for this board's project. This repo's come from the live board (a removed or newly
    long-lived lane drops out before the next load); other repos' are as last loaded. */
function dueLanes(b) {
  const due = state.remindersByRoot.get(b?.root) || [];
  return due.map((d) => {
    if (d.root !== b.root) return d;
    const l = b.lanes.find((x) => x.path === d.path);
    return l && !l.longLived ? { ...l, root: b.root } : null;
  }).filter(Boolean);
}

async function loadReminders(root) {
  if (!api || !root) return;
  if (remindersInFlight.has(root)) { remindersInFlight.set(root, true); return; }
  remindersInFlight.set(root, false);
  try {
    const due = await api.invoke('reminders.list', root);
    const key = (list) => list.map((d) => `${d.path}|${Math.floor(d.ageHours)}|${actionsFor(d).primary}`).join('\n');
    const changed = key(state.remindersByRoot.get(root) || []) !== key(due || []);
    state.remindersByRoot.set(root, due || []);
    if (changed && state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
      paintPanel();
    }
  } catch { /* the note just stays as it was */ }
  finally {
    const again = remindersInFlight.get(root);
    remindersInFlight.delete(root);
    if (again) loadReminders(root);
  }
}

/** Ask again only when something a reminder depends on changed; snoozes and the sweep announce themselves. */
function loadRemindersIfChanged(b) {
  const sig = b.lanes.map((l) => `${l.path}|${l.readiness}|${Boolean(l.dirty)}|${Boolean(l.running)}|${Boolean(l.detached)}`).join('\n');
  if (reminderSigByRoot.get(b.root) === sig) return;
  reminderSigByRoot.set(b.root, sig);
  loadReminders(b.root);
  loadAgentRequests(b.root);
}

function laneRemindersHTML(b) {
  const lanes = dueLanes(b);
  if (!lanes.length) return '';
  const rows = lanes.map((l) => {
    const [ic, text] = REMINDER_PRIMARY[actionsFor(reminderFacts(l)).primary];
    const other = l.root !== b.root;
    const repo = other ? `${l.repoName || l.root.split(/[\\/]/).pop()} · ` : '';
    const at = `data-reminder-root="${esc(l.root)}"`;
    return `<li class="lane-reminder">
      <button class="lane-reminder-name" type="button" data-reminder-open="${esc(l.path)}" ${at} title="${esc(repo + reminderLabel(l))} · open for ${reminderAge(l)}">
        <span class="name">${esc(reminderLabel(l))}</span><span class="meta mono">${esc(repo)}${reminderAge(l)}</span>
      </button>
      <button class="lane-notice-btn" type="button" data-reminder-act="${esc(l.path)}" ${at}>${iconHTML(ic, 'sm')}${text}</button>
      <button class="lane-notice-btn" type="button" data-reminder-snooze="${esc(l.path)}" ${at} aria-haspopup="menu">Snooze</button>
    </li>`;
  }).join('');
  return `<div class="lane-reminders" role="region" aria-label="Old lanes">
    <div class="lane-reminders-title">${iconHTML('clock', 'sm')}Old lanes</div>
    <ul class="lane-reminders-list">${rows}</ul>
  </div>`;
}

async function loadAgentRequests(root) {
  if (!api || !root) return;
  try {
    const list = await api.invoke('agents.requests', root);
    const key = (l) => (l || []).map((r) => r.id).join(',');
    const changed = key(state.agentRequestsByRoot.get(root)) !== key(list);
    state.agentRequestsByRoot.set(root, list || []);
    if (changed && state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) paintPanel();
  } catch { /* the list just stays as it was */ }
}

/** Board-level entry for lanes an agent asked to remove, so a missed notification can still be answered. */
function agentRequestsHTML(b) {
  const reqs = (state.agentRequestsByRoot.get(b?.root) || []).filter((r) => b.lanes.some((l) => l.path === r.path));
  if (!reqs.length) return '';
  const rows = reqs.map((r) => {
    const l = b.lanes.find((x) => x.path === r.path);
    return `<li class="lane-reminder">
      <span class="lane-reminder-name"><span class="name">${esc(l.name)}</span></span>
      <button class="lane-notice-btn" type="button" data-agent-remove="${esc(r.id)}">Review</button>
    </li>`;
  }).join('');
  return `<div class="lane-reminders" role="region" aria-label="Agent requests">
    <div class="lane-reminders-title">${iconHTML('robot', 'sm')}Agent asked to remove</div>
    <ul class="lane-reminders-list">${rows}</ul>
  </div>`;
}

function bindAgentRequests(root) {
  root.querySelectorAll('[data-agent-remove]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (state.agentRequestsByRoot.get(state.board?.root) || []).find((x) => x.id === btn.getAttribute('data-agent-remove'));
    if (r) showAgentRemoveRequest(r).catch(() => {});
  }));
}

/** Open the Remove sheet for a lane an agent asked to remove. The lane comes from the board, not from the request. */
async function showAgentRemoveRequest({ id, root, path: lanePath, reason } = {}) {
  if (!id || !root || !lanePath) return;
  if (el.sheetLayer.querySelector(`[data-rm-request="${CSS.escape(id)}"]`)) return;
  // A sheet the user is working in stays; the board entry keeps the request reachable.
  if (el.sheetLayer.classList.contains('open')) return;
  if (state.board?.root !== root) {
    const tab = state.store.tabs.find((t) => t.path === root) || state.store.tabs.find((t) => t.repos?.includes(root));
    if (!tab) return;
    if (tab.id !== state.store.activeId || state.newTabActive) await selectTab(tab.id);
    if (state.board?.root !== root) await selectProjectRepo(root);
    if (state.board?.root !== root) return;
  }
  if (state.settings.open) closeSettings();
  if (state.cleanup.open) closeCleanup();
  if (state.branchOverview.open) closeBranchOverview();
  const lane = state.board.lanes.find((l) => l.path === lanePath);
  if (!lane || lane.isPrimary) {
    if (!lane) { api.invoke('agents.decide', id, 'removed').catch(() => {}); toast('That lane is already gone', 'warn'); }
    return;
  }
  return openRemoveSheet(lane, { request: { id, reason: String(reason || '') } });
}

function bindLaneReminders(root) {
  const on = (attr, run) => root.querySelectorAll(`[${attr}]`).forEach((btn) => btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    run(btn.getAttribute(attr), btn);
  }));
  // A lane in another repo of the project: switch to that repo and show its prompt there.
  const elsewhere = (btn) => {
    const r = btn.dataset.reminderRoot;
    return r && r !== state.board?.root ? r : null;
  };
  on('data-reminder-open', (path, btn) => {
    const r = elsewhere(btn);
    if (r) showLaneReminder({ root: r, path }).catch(() => {});
    else openLaneReminder(path);
  });
  on('data-reminder-act', (path, btn) => {
    const r = elsewhere(btn);
    if (r) { showLaneReminder({ root: r, path }).catch(() => {}); return; }
    const l = reminderLaneOrGone(path);
    if (l) runReminderAction(actionsFor(reminderFacts(l)).primary, l);
  });
  on('data-reminder-snooze', (path, btn) => openSnoozeMenu(path, btn, elsewhere(btn) || undefined));
}

/** The lane at `path` on the current board, or a "gone" toast and a refresh. */
function reminderLaneOrGone(path) {
  const l = state.board?.lanes.find((x) => x.path === path);
  if (l) return l;
  toast('That lane is gone', 'warn');
  if (state.board) loadReminders(state.board.root);
  refresh().catch(() => {});
  return null;
}

function runReminderAction(act, l) {
  if (act === 'finish') return handleAction('finish', l);
  if (act === 'remove') return handleAction('remove', l);
  if (act === 'open') {
    closeSheet();
    if (setSelectedLane(l.index, { reveal: true })) paint({ laneSwitch: true });
    return;
  }
  if (act === 'cleanup') {
    closeSheet();
    // Same path as Cleanup: remove the worktree, then delete its local branch.
    const plan = cleanupPlan();
    const cand = [...plan.safe, ...plan.confirm].find((c) => c.path === l.path);
    if (!cand) { toast('Can’t clean up this lane right now', 'warn'); return; }
    const run = () => applyCleanupSelection([cand], { deleteBranchAfter: true });
    if (cand.tier === 'confirm') openCleanupConfirm([cand], run);
    else run();
  }
}

function openSnoozeMenu(path, anchor, root = state.board?.root) {
  if (!root) return;
  const r = anchor.getBoundingClientRect();
  const { menu, add } = ctxMenuAt(Math.max(8, r.left), r.bottom + 4);
  const snooze = (until) => {
    if (el.sheetLayer.querySelector('[data-reminder-sheet]')) closeSheet();
    invoke('reminders.snooze', root, path, until).catch(() => {}); // invoke shows the error
  };
  add('4 hours', () => snooze(Date.now() + 4 * 3600e3), { icon: 'clock' });
  add('Tomorrow', () => snooze(tomorrowAt9(Date.now())), { icon: 'sun-horizon' });
  const lane = root === state.board?.root && state.board.lanes.find((l) => l.path === path);
  if (lane?.branch) {
    add('Long-lived, stop reminding', () => {
      if (el.sheetLayer.querySelector('[data-reminder-sheet]')) closeSheet();
      toggleLongLived(lane, true);
    }, { icon: 'calendar-check' });
  }
  attachCtxMenu(menu, anchor);
}

function openLaneReminder(path) {
  const l = reminderLaneOrGone(path);
  if (!l) return;
  const { primary, secondary } = actionsFor(reminderFacts(l));
  const team = state.board.teamBranch || 'main';
  const [ic, text] = REMINDER_PRIMARY[primary];
  const fact = (icn, name, detail) => `<div class="list-row compact">${iconHTML(icn)}<div class="name">${name}</div><div class="detail">${detail}</div></div>`;
  const { landed } = reminderFacts(l);
  const lede = landed
    ? `Already merged into ${esc(team)}. Clean up removes the folder and deletes the local branch.`
    : l.dirty || l.running
      ? 'Still has work in progress. Open it to wrap up, or snooze.'
      : 'Finish it, or snooze this reminder.';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="remind-title" data-reminder-sheet>
      <div class="eyebrow">${iconHTML('clock', 'sm')}Open for ${reminderAge(l)}</div>
      <h1 id="remind-title">${esc(reminderLabel(l))}</h1>
      <p>${lede}</p>
      <div class="list">
        ${l.branch ? fact('git-branch', 'Branch', `<span class="mono">${esc(l.branch)}</span>`) : fact('git-branch', 'Branch', 'Detached')}
        ${fact(landed ? 'check-circle' : 'git-merge', 'Merged', landed ? `Yes, into ${esc(team)}` : l.readiness === 'working' ? 'Unknown (uncommitted work)' : 'Not yet')}
        ${landed ? '' : fact('git-commit', 'Ahead', `${l.ahead || 0} commit${l.ahead === 1 ? '' : 's'} ahead of ${esc(team)}`)}
        ${fact('files', 'Uncommitted', l.dirty ? `${l.dirty} file${l.dirty === 1 ? '' : 's'}` : 'None')}
      </div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        ${secondary.includes('remove') ? '<button class="btn" type="button" data-reminder-remove>Remove…</button>' : ''}
        <button class="btn" type="button" data-reminder-snooze="${esc(l.path)}" aria-haspopup="menu">Snooze</button>
        <button class="btn primary" type="submit">${iconHTML(ic, 'sm')}${text}</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form[data-reminder-sheet]');
  // The board may have moved on while the sheet was open: act on the lane as it is now.
  const act = (a) => {
    const live = reminderLaneOrGone(l.path);
    if (live) runReminderAction(a, live);
    else closeSheet();
  };
  form.addEventListener('submit', () => act(primary));
  form.querySelector('[data-reminder-remove]')?.addEventListener('click', () => act('remove'));
  form.querySelector('[data-reminder-snooze]').addEventListener('click', (e) => openSnoozeMenu(l.path, e.currentTarget));
  form.querySelector('button[type=submit]').focus();
}

let pendingLaneReminder = null;

/** A notification was clicked: show that repo, then the prompt for the lane. */
async function showLaneReminder({ root, path } = {}) {
  if (!root || !path) return;
  if (state.board?.root !== root) {
    const tab = state.store.tabs.find((t) => t.path === root) || state.store.tabs.find((t) => t.repos?.includes(root));
    if (!tab) return;
    if (tab.id !== state.store.activeId || state.newTabActive) await selectTab(tab.id);
    if (state.board?.root !== root) await selectProjectRepo(root);
    // Board still loading (e.g. window just reopened): applyBoard retries once it arrives.
    if (state.board?.root !== root) { pendingLaneReminder = { root, path }; return; }
  }
  if (state.settings.open) closeSettings();
  if (state.cleanup.open) closeCleanup();
  if (state.branchOverview.open) closeBranchOverview();
  openLaneReminder(path);
}

/** Inline lane error (with log tail) and warning notices inside the selected lane's run strip. */
function laneNoticeHTML(l) {
  const items = laneNotices(l);
  if (!items.length) return '';
  return items.map((n, idx) => `
    <div class="lane-notice ${n.kind}" data-lane-notice="${esc(n.code)}">
      <div class="lane-notice-head">
        ${iconHTML('warning-circle', 'sm')}
        <span class="lane-notice-title" title="${esc(n.full)}">${esc(n.headline)}</span>
        ${n.code === 'resources-invalid'
          ? `<button class="lane-notice-btn" type="button" data-act="noticeFix" title="Open Settings → Lane recipe to fix the resources">Fix</button>`
          : ''}
        ${n.tail || n.kind === 'bad'
          ? `<button class="lane-notice-btn" type="button" data-act="noticeDetails" data-notice-idx="${idx}" title="Show full details and log tail">Details</button>`
          : ''}
      </div>
      ${n.tail ? `<pre class="lane-notice-tail mono" data-lane-notice-tail>${esc(n.tail)}</pre>` : ''}
    </div>`).join('');
}

function laneRunStripList() {
  return normalizeLaneRunStrip(state.prefs?.laneRunStrip);
}

function stripPrefOn(id) {
  return laneRunStripOn(laneRunStripList(), id);
}

/** Frontend URL buttons for the strip when Frontend links is on. */
function frontendLinkBtnsHTML(l) {
  const urls = l.urls || {};
  const kinds = l.urlKinds || {};
  return Object.entries(urls)
    .filter(([name]) => kinds[name] === 'frontend')
    .map(([name, url]) => {
      const tip = `${name} · ${url}`;
      return `<button class="iconbtn" type="button" data-act="openUrl" data-url="${esc(url)}" title="${esc(tip)}" aria-label="${esc(tip)}">${iconHTML('browser')}</button>`;
    })
    .join('');
}

/** Off-strip actions that apply to this lane (⋯ menu). Data mode is never here. */
function laneRunOverflowItems(l) {
  const items = [];
  const testTitle = l.lastTest
    ? `Test · last ${l.lastTest.ok ? 'passed' : 'failed'}`
    : 'Run tests';
  if (!stripPrefOn('test')) items.push({ id: 'test', label: 'Test', icon: 'flask', title: testTitle });
  if (!stripPrefOn('services')) items.push({ id: 'servicesMenu', label: 'Services', icon: 'globe-simple', title: 'Open a service' });
  if (!stripPrefOn('terminal')) items.push({ id: 'logs', label: 'Terminal', icon: 'terminal-window', title: 'Terminal' });
  if (!stripPrefOn('resources') && laneHasResources(l)) {
    items.push({ id: 'resources', label: 'Resources…', icon: 'sliders-horizontal', title: 'Resources…' });
  }
  if (!stripPrefOn('finish') && !l.isPrimary && l.ahead && !l.dirty) {
    items.push({ id: 'finish', label: 'Finish', icon: 'git-merge', title: 'Finish: merge, stop, remove' });
  }
  return items;
}

function openLaneRunMoreMenu(anchor, lane) {
  const items = laneRunOverflowItems(lane);
  if (!items.length) return;
  const rect = anchor.getBoundingClientRect();
  dismissCtxMenus();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu lane-run-more-menu';
  menu.setAttribute('role', 'menu');
  menu.style.left = `${Math.max(8, rect.left)}px`;
  menu.style.top = `${rect.bottom + 4}px`;
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.title = item.title || item.label;
    btn.innerHTML = `${iconHTML(item.icon, 'sm')}<span class="ctx-label">${esc(item.label)}</span>`;
    btn.addEventListener('click', () => {
      menu.remove();
      if (item.id === 'servicesMenu') {
        openServicesMenu(anchor, lane);
        return;
      }
      handleAction(item.id, lane);
    });
    menu.appendChild(btn);
  }
  attachCtxMenu(menu, anchor);
  const menuRect = menu.getBoundingClientRect();
  if (menuRect.right > window.innerWidth - 8) {
    menu.style.left = `${Math.max(8, window.innerWidth - menuRect.width - 8)}px`;
  }
}

/**
 * One power button starts and stops a lane. Its colour is the run state: green running,
 * amber while it starts, red when the ready check failed, plain when stopped. While a
 * Start or Stop is in flight, setActionBusy swaps the icon for a spinner.
 */
/** Run state → power button colour. */
const POWER_TONE = { running: 'on', starting: 'starting', failed: 'failed' };

function runToggleHTML(l) {
  const rs = laneRunState(l);
  if (l.running) {
    const tone = rs === 'starting' ? 'starting' : rs === 'failed' ? 'failed' : 'on';
    const title = rs === 'starting' ? 'Starting… · Stop' : rs === 'failed' ? 'Failed ready check · Stop' : 'Running · Stop';
    return `<button class="iconbtn power ${tone}" type="button" data-act="down" title="${title}" aria-label="Stop" aria-pressed="true">${iconHTML('power')}</button>`;
  }
  if (boardBisecting() || laneDetached(l)) {
    return `<button class="iconbtn power" type="button" data-act="up" disabled title="${boardBisecting() ? 'End bisect before Start' : 'Create a branch before Start'}" aria-pressed="false">${iconHTML('power')}</button>`;
  }
  return `<button class="iconbtn power" type="button" data-act="up" title="Stopped · Start" aria-label="Start" aria-pressed="false">${iconHTML('power')}</button>`;
}

/** Run controls on the selected lane: Start always, then prefs-driven strip + optional ⋯. */
function laneRunHTML(l) {
  if (l.prepared === false && !l.isPrimary) {
    if (!state.board?.hasManifest) {
      return `<div class="lane-run lane-run-setup"><button class="btn lane-setup-btn" type="button" data-act="doctor" title="Inspect this repo and configure a lane runner">${iconHTML('gear-six', 'sm')}Set up lane runner</button></div>`;
    }
    return `<div class="lane-run"><span class="hint">${iconHTML('warning-circle', 'sm')}setup incomplete</span><button class="btn" type="button" data-act="repair">${iconHTML('gear-six', 'sm')}Repair</button></div>`;
  }
  if (!l.runnable) {
    return `<div class="lane-run lane-run-setup"><button class="btn lane-setup-btn" type="button" data-act="doctor" title="Inspect this repo and configure a lane runner">${iconHTML('gear-six', 'sm')}Set up lane runner</button></div>`;
  }
  if (l.slotOverflow) {
    return `<div class="lane-run"><span class="hint">${iconHTML('warning-circle', 'sm')}slot limit reached</span><button class="btn" type="button" data-act="editLane">${iconHTML('gear-six', 'sm')}Edit recipe</button></div>`;
  }
  const runToggle = runToggleHTML(l);
  const parts = [runToggle];
  if (stripPrefOn('test')) {
    const testTitle = l.lastTest
      ? `Test · last ${l.lastTest.ok ? 'passed' : 'failed'}`
      : 'Run tests';
    parts.push(`<button class="iconbtn" type="button" data-act="test" title="${esc(testTitle)}" aria-label="Test">${iconHTML('flask')}</button>`);
  }
  if (stripPrefOn('services')) {
    parts.push(`<button class="iconbtn" type="button" data-act="servicesMenu" aria-haspopup="menu" title="Open a service">${iconHTML('globe-simple')}${iconHTML('caret-down', 'sm')}</button>`);
  }
  if (stripPrefOn('frontendLinks')) parts.push(frontendLinkBtnsHTML(l));
  if (stripPrefOn('terminal')) {
    const logOpen = state.runLog?.laneIndex === l.index;
    parts.push(`<button class="iconbtn${logOpen ? ' log-open' : ''}" type="button" data-act="logs" title="Terminal" aria-label="Terminal" aria-pressed="${logOpen ? 'true' : 'false'}">${iconHTML('terminal-window')}</button>`);
  }
  if (stripPrefOn('resources') && laneHasResources(l)) {
    parts.push(`<button class="iconbtn" type="button" data-act="resources" title="Resources…" aria-label="Resources…">${iconHTML('sliders-horizontal')}</button>`);
  }
  if (stripPrefOn('finish') && !l.isPrimary && l.ahead && !l.dirty) {
    parts.push(`<button class="iconbtn" type="button" data-act="finish" title="Finish: merge, stop, remove" aria-label="Finish">${iconHTML('git-merge')}</button>`);
  }
  if (stripPrefOn('dataMode') && !l.isPrimary && (l.dataMode === 'snapshot' || l.dataMode === 'shared' || !l.dataMode)) {
    const dataTitle = l.dataMode === 'snapshot'
      ? 'Snapshot data: seeds its own copy via services.*.snapshot before Start.'
      : 'Shared data: local throwaway DBs shared across lanes — not staging or production.';
    parts.push(`<span class="lane-fact data" title="${esc(dataTitle)}" aria-label="${l.dataMode === 'snapshot' ? 'Snapshot data' : 'Shared data'}">${iconHTML('database')}</span>`);
  }
  const overflow = laneRunOverflowItems(l);
  if (overflow.length) {
    parts.push(`<button class="iconbtn" type="button" data-act="runMore" aria-haspopup="menu" title="More" aria-label="More">${iconHTML('dots-three')}</button>`);
  }
  return `<div class="lane-run" data-run-lane="${l.index}">
    <div class="lane-run-acts">${parts.join('')}</div>
    ${laneResourceSetHTML(l)}
    ${laneSuggestHintHTML(l)}
    ${laneNoticeHTML(l)}
  </div>`;
}

/**
 * Header title. In a project tab it reads `Graph|Map  lane`, and a lane that spans repos gets
 * one chip per repo: the chip picks the repo Commit, Stash, Pull and Push act on.
 */
function headTitleHTML(l, iconName, inner, tip) {
  const tab = activeTab();
  if (tab?.kind !== 'project') return `<div class="title" title="${esc(tip)}">${iconHTML(iconName)}${inner}</div>`;
  const mapOn = projectMapOn.has(tab.id);
  const halves = projectLaneHalves(l);
  const title = l.isPrimary
    ? `<div><h1 title="${esc(tab.path)}">${esc(baseName(tab.path))}</h1><div class="path">Protected · ${esc(l.branch || l.name)}</div></div>`
    : `<div><h1 title="${esc(l.name)}">${esc(l.name)}</h1><div class="path">${halves.length} repo${halves.length === 1 ? '' : 's'}</div></div>`;
  const chips = halves.length > 1
    ? `<div class="half-chips" role="group" aria-label="Repo this lane acts on">${halves.map((h) => `<button class="half-chip" type="button" data-half="${esc(h.repo)}" data-half-lane="${esc(h.lane.path)}" aria-pressed="${h.repo === tab.path}" title="Commit, stash, pull and push in ${esc(baseName(h.repo))}"><i style="--c:${repoColor(tab, h.repo)}"></i>${esc(baseName(h.repo))}${h.lane.dirty ? `<span class="mono">✎${h.lane.dirty}</span>` : ''}</button>`).join('')}</div>`
    : '';
  return `<div class="title crumbs">
    <div class="file-pane-modes pm-toggle" role="group" aria-label="Project view">${[['graph', 'Graph'], ['map', 'Map']].map(([k, label]) => `<button type="button" class="file-mode-btn${(k === 'map') === mapOn ? ' on' : ''}" data-pm-view="${k}" aria-pressed="${(k === 'map') === mapOn}">${label}</button>`).join('')}</div>
    <div class="lane-title" title="${esc(tip)}">${title}</div>
    ${chips}
  </div>`;
}


function paintHeader() {
  const b = state.board;
  const l = laneByIndex(state.selectedLane) || b.lanes[0];
  let html = '';
  if (l.isPrimary) {
    const br = laneBranchTip(l);
    const upBehind = br?.upstreamBehind || 0;
    const upAhead = br?.upstreamAhead || 0;
    // #138 Push-adjacent ahead/behind vs upstream remote tip, not teamRef.
    // #153 dirty pull auto-stashes — no longer block the fact row.
    html = `<div class="head-row">
      ${headTitleHTML(l, 'shield-check', `<h1 title="${esc(l.name)}">${esc(l.name)}</h1>`, `Primary checkout · ${l.displayPath || l.path}`)}
      <div class="facts">
        ${boardBisecting() ? `<span class="fact warn">${iconHTML('magnifying-glass', 'sm')}<strong>bisecting</strong></span>` : ''}
        ${!boardBisecting() && laneDetached(l) ? `<span class="fact warn">${iconHTML('git-branch', 'sm')}<strong>detached</strong> HEAD</span>` : ''}
        ${l.onTeamBranch || laneDetached(l) || boardBisecting() ? '' : `<span class="fact bad">${iconHTML('shield-check', 'sm')}<strong>not on</strong> ${esc(b.teamBranch)}</span>`}
        ${(l.submodules?.uninitialized)
          ? `<button class="fact bad" type="button" data-act="submodules" title="Init required submodules"><strong>submodules</strong> need init</button>`
          : (l.submodules?.dirty
            ? `<button class="fact warn" type="button" data-act="submodules" title="Submodule checkouts moved"><strong>submodules</strong> dirty</button>`
            : '')}
        ${upBehind
          ? `<span class="fact warn" title="vs ${esc(br.upstream || 'upstream')}">${iconHTML('cloud-arrow-down', 'sm')}<strong>${upBehind}↓</strong> ${esc(br.upstream || 'upstream')}</span>`
          : ''}
        ${br?.upstream && upAhead
          ? `<span class="fact bad" title="vs ${esc(br.upstream)}">${iconHTML('arrow-up', 'sm')}<strong>${upAhead}</strong> ahead of ${esc(br.upstream)}</span>`
          : ''}
      </div>
      <div class="actions">
        ${gitActionsHTML(l)}
        <span class="env-sep"></span>
        <button class="iconbtn framed" type="button" data-act="reveal" title="${REVEAL_LABEL}" aria-label="${REVEAL_LABEL}">${iconHTML('folder-simple')}</button>
        ${editorBtnHTML()}
      </div>
    </div>`;
  } else {
    // #94 skip behind/up-to-date direction chrome on lanes; WIP count lives on the lane card
    const bisectFact = boardBisecting()
      ? `<span class="fact warn">${iconHTML('magnifying-glass', 'sm')}<strong>bisecting</strong></span>`
      : '';
    const detachedFact = !boardBisecting() && laneDetached(l)
      ? `<span class="fact warn">${iconHTML('git-branch', 'sm')}<strong>detached</strong> HEAD</span>`
      : '';
    const merged = l.readiness === 'safe'
      ? `<span class="fact ok">${iconHTML('check-circle', 'sm')}<strong>merged</strong> into ${esc(b.teamBranch)}</span>`
      : '';
    const sub = l.submodules || {};
    const subFact = sub.uninitialized
      ? `<button class="fact bad" type="button" data-act="submodules" title="Init required submodules"><strong>submodules</strong> need init</button>`
      : sub.dirty
        ? `<button class="fact warn" type="button" data-act="submodules" title="Submodule checkouts moved"><strong>submodules</strong> dirty</button>`
        : '';
    // #159 worktree vs lane wording; #158 only surface safe remove in the header —
    // unsafe stays on right-click so it does not look like an alert that needs attention.
    const removeNoun = removeNounFor(l);
    const remove = l.readiness === 'safe'
      ? `<button class="btn ghost-danger" type="button" data-act="remove">${iconHTML('x', 'sm')}Remove ${removeNoun}</button>`
      : '';
    // #176 Open as lane lives in the header (worktrees no longer expand a run strip).
    const openAsLane = l.prepared === false
      ? (state.board?.hasManifest
        ? `<button class="btn primary" type="button" data-act="openAsLane">${iconHTML('play', 'sm')}Open as lane</button>`
        : `<button class="btn" type="button" data-act="doctor">${iconHTML('gear-six', 'sm')}Lane setup</button>`)
      : '';
    html = `<div class="head-row">
      ${headTitleHTML(l, 'tree-structure', `<div><h1 title="${esc(l.name)}">${esc(l.name)}</h1>${activeTab()?.kind === 'project' ? '' : `<div class="path" title="${esc(l.folder || l.displayPath || l.path)}">${esc(l.folder || l.displayPath || l.path)}</div>`}</div>`, l.folder || l.displayPath || l.path)}
      <div class="facts">${bisectFact}${detachedFact}${merged}${subFact}</div>
      <div class="actions">
        ${openAsLane}${remove}${gitActionsHTML(l)}
        <span class="env-sep"></span>
        <button class="iconbtn framed" type="button" data-act="reveal" title="${REVEAL_LABEL}" aria-label="${REVEAL_LABEL}">${iconHTML('folder-simple')}</button>
        ${editorBtnHTML()}
      </div>
    </div>`;
  }
  el.laneHead.innerHTML = html;
  el.laneHead.querySelectorAll('[data-half]').forEach((btn) => btn.addEventListener('click', () => openProjectLane(btn.dataset.half, btn.dataset.halfLane)));
  el.laneHead.querySelectorAll('[data-pm-view]').forEach((btn) => btn.addEventListener('click', () => setProjectMap(btn.dataset.pmView === 'map')));
  el.laneHead.querySelector('.title')?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openLaneCtxMenu(e.clientX, e.clientY, l);
  });
  el.laneHead.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (btn.dataset.act === 'pullMenu') return openPullMenu(btn, l);
      handleAction(btn.dataset.act, l, btn.dataset.url);
    });
  });
  el.laneHead.querySelector('[data-follow]')?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openLaneCtxMenu(e.clientX, e.clientY, l);
  });
}

function openServicesMenu(anchor, lane) {
  const entries = Object.entries(lane.urls || {});
  const kinds = lane.urlKinds || {};
  const rect = anchor.getBoundingClientRect();
  dismissCtxMenus();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu services-menu';
  menu.setAttribute('role', 'menu');
  menu.style.left = `${Math.max(8, rect.left)}px`;
  menu.style.top = `${rect.bottom + 4}px`;
  if (!entries.length) {
    const empty = document.createElement('button');
    empty.type = 'button';
    empty.className = 'services-menu-empty';
    if (lane.hasPorts) {
      empty.textContent = 'No browsable URLs · Edit ports in Settings…';
      empty.addEventListener('click', () => {
        menu.remove();
        openSettings('lane');
      });
    } else {
      empty.textContent = 'Add ports.expose in lane.yaml';
      empty.addEventListener('click', () => {
        menu.remove();
        if (state.board?.hasManifest) openSettings('lane');
        else openLaneSetup(state.board?.root);
      });
    }
    menu.appendChild(empty);
  } else {
    for (const [name, url] of entries) {
      let port = '';
      let host = '';
      try { const u = new URL(url); port = u.port; host = u.hostname; } catch { /* ignore */ }
      const kind = kinds[name];
      const kindIcon = kind === 'frontend' ? 'browser' : kind === 'backend' ? 'hard-drives' : '';
      const kindLabel = kind === 'frontend' ? 'Frontend' : kind === 'backend' ? 'Backend' : '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.title = url;
      // A host other than the default is shown, so the row says where the link goes.
      const hostLabel = host && host !== 'localhost' ? host : '';
      btn.innerHTML = `<span class="service-kind"${kindLabel ? ` title="${kindLabel}"` : ''}>${kindIcon ? iconHTML(kindIcon, 'sm') : ''}</span><span class="service-name">${esc(name)}</span><span class="mono">${esc(hostLabel)}:${esc(port)}</span>${iconHTML('arrow-square-out', 'sm')}`;
      btn.addEventListener('click', () => {
        menu.remove();
        invoke('os.openExternal', url).catch(() => {});
      });
      menu.appendChild(btn);
    }
  }
  attachCtxMenu(menu, anchor);
  const menuRect = menu.getBoundingClientRect();
  if (menuRect.right > window.innerWidth - 8) {
    menu.style.left = `${Math.max(8, window.innerWidth - menuRect.width - 8)}px`;
  }
}

async function handleAction(act, lane, url) {
  try {
    if (act === 'reveal') return invoke('os.reveal', lane.path);
    if (act === 'editor') return invoke('os.openEditor', lane.path);
    if (act === 'openUrl') return invoke('os.openExternal', url);
    if (act === 'commit') return openCommitSheet(lane);
    if (act === 'push') {
      if (laneDetached(lane) || boardBisecting()) {
        toast(boardBisecting() ? 'End bisect before Push' : 'Create a branch before Push', 'warn');
        return;
      }
      return laneSyncHalves(lane).length ? syncLaneHalves('push', lane) : pushLaneTip(lane);
    }
    if (act === 'forcePush') {
      if (lane?.isPrimary) {
        toast('Protected primary never force-pushes', 'bad');
        return;
      }
      if (laneDetached(lane) || boardBisecting()) {
        toast(boardBisecting() ? 'End bisect before Push' : 'Create a branch before Push', 'warn');
        return;
      }
      return pushLaneTip(lane, { force: forcePushModePref() });
    }
    if (act === 'pull' && laneSyncHalves(lane).length && !laneDivergedFromUpstream(lane)) return syncLaneHalves('pull', lane);
    if (act === 'pull' || act === 'pullOne') {
      if (laneDetached(lane) || boardBisecting()) {
        toast(boardBisecting() ? 'End bisect before Pull' : 'Create a branch before Pull', 'warn');
        return;
      }
      if (lane.isPrimary && Number(lane.ahead) > 0 && Number(lane.behind) > 0) {
        return openProtectedDivergeSheet(lane);
      }
      // lane.ahead/behind are vs the team branch; a tip strictly behind its own upstream just fast-forwards (matches the Pull badge).
      const tip = laneBranchTip(lane);
      const ffUpstream = tip?.upstream && !tip.upstreamAhead && tip.upstreamBehind > 0;
      if (!lane.isPrimary && !ffUpstream && Number(lane.behind) > 0 && Number(lane.ahead) > 0) {
        return openPullChoiceSheet(lane);
      }
      if (lane.dirty > 0) setOpProgress('pull', 'stash');
      return pullWithMode(lane, 'ff-only');
    }
    if (act === 'follow') return toggleFollow(lane, !lane.follow);
    if (act === 'followPull') return pullTeamNow(lane);
    if (act === 'rebase') {
      if (laneDetached(lane) || boardBisecting()) {
        toast(boardBisecting() ? 'End bisect first' : 'Create a branch first', 'warn');
        return;
      }
      return openRebaseOntoSheet(lane);
    }
    if (act === 'merge' || act === 'finish') {
      if (laneDetached(lane) || boardBisecting()) {
        toast(boardBisecting() ? 'End bisect first' : 'Create a branch first', 'warn');
        return;
      }
      return openFinishSheet(lane);
    }
    if (act === 'remove') {
      if (laneDetached(lane) && !boardBisecting()) {
        toast('Create a branch before Remove', 'warn');
        return;
      }
      return openRemoveSheet(lane).catch(() => {});
    }
    if (act === 'doctor') return openLaneSetup();
    if (act === 'resources') return openStartGuide(lane);
    if (act === 'editLane') return openSettings('lane');
    if (act === 'repair') return repairSelectedLane(lane);
    if (act === 'openAsLane') return openAsLaneSheet(lane);
    if (act === 'conflicts') return openConflictSheet(lane);
    if (act === 'stash') {
      return runGit('lane.stash', lane.index, `Stashed ${lane.name}`, 'stash', {
        label: `stash on ${lane.name}`,
        run: () => invoke('lane.stashPop', ...pin(lane.index, 'stash@{0}')),
      }, undefined, 'Working tree cleaned');
    }
    if (act === 'stashPop') {
      return openStashPopSheet(lane);
    }
    if (act === 'bisect') {
      return openBisectSheet(lane);
    }
    if (act === 'submodules') {
      return openSubmodulesSheet(lane);
    }
    if (act === 'createBranchDetached') {
      return createBranchAtCommit(lane.head);
    }
    if (act === 'up') {
      if (boardBisecting()) {
        toast('End bisect before Start', 'warn');
        return openBisectSheet(lane);
      }
      if (laneDetached(lane)) {
        toast('Create a branch before Start', 'warn');
        return createBranchAtCommit(lane.head);
      }
      return runUp(lane);
    }
    if (act === 'down') {
      return stopLaneFlow(lane).catch(() => false); // invoke already toasted the error
    }
    if (act === 'logs') {
      // Select first so paint() retarget does not snap back to the prior lane.
      setSelectedLane(lane.index);
      toggleRunLog(lane.index);
      paint();
      return;
    }
    if (act === 'test') {
      const tabId = beginOp('test', '', lane.index);
      if (!tabId) return;
      const root = state.board?.root;
      try {
        const board = await invoke('lane.test', ...pin(lane.index));
        if (board?.missingSecrets) {
          if (state.store.activeId === tabId) showMissingSecretsSheet(board);
          return;
        }
        if (settleBoard(tabId, root, board)) {
          state.flashMarks.add(lane.index);
          const ok = board?.lanes?.find((x) => x.index === lane.index)?.lastTest?.ok;
          toast(ok ? `Tests passed for ${lane.name}` : `Tests failed for ${lane.name}`, ok ? 'ok' : 'bad');
        }
      } finally {
        endOp(tabId, 'test');
      }
      return;
    }
  } catch { /* toasted */ }
}

const PULL_PHASE_LABEL = {
  stash: 'Stashing…',
  pull: 'Pulling…',
  pop: 'Restoring…',
};

function setActionBusy(act, on) {
  // A lane op only spins its own lane's buttons (the terminal drawer can show another lane).
  const lane = on ? state.opsByTab.get(state.store.activeId)?.lane : null;
  document.querySelectorAll(`[data-act="${act}"], [data-busy-act="${act}"]`).forEach((btn) => {
    const owner = btn.closest('[data-run-lane]')?.dataset.runLane;
    if (lane != null && owner != null && Number(owner) !== lane) return;
    btn.classList.toggle('busy', on);
    // CSS ::after draws the spinner — never inject a node (that was widening flex buttons).
    btn.querySelectorAll(':scope > .btn-spin').forEach((n) => n.remove());
    if (on) {
      if (btn.dataset.busyDisable == null) btn.dataset.busyDisable = btn.disabled ? '1' : '0';
      if (btn.dataset.idleTitle == null) btn.dataset.idleTitle = btn.title || '';
      btn.disabled = true;
    } else if (btn.dataset.busyDisable != null) {
      btn.disabled = btn.dataset.busyDisable === '1';
      delete btn.dataset.busyDisable;
      if (btn.dataset.idleTitle != null) {
        btn.title = btn.dataset.idleTitle;
        delete btn.dataset.idleTitle;
      }
    }
  });
}

/** Update busy phase text on `#op-busy` `.detail` or inline button `title` (keeping `.btn.busy` spinner-only). */
function setOpProgress(act, phase) {
  const label = act === 'pull' ? (PULL_PHASE_LABEL[phase] || phase) : String(phase || '');
  if (!label) return;
  const activeId = state.store.activeId;
  const op = activeId ? state.opsByTab.get(activeId) : null;
  if (op && op.act === act) {
    op.phase = label;
    paintOpBusy();
  }
  document.querySelectorAll(`[data-act="${act}"].busy`).forEach((btn) => {
    if (btn.dataset.idleTitle == null) btn.dataset.idleTitle = btn.title || '';
    btn.title = label;
  });
}

async function stopLaneFlow(lane, { confirm = false } = {}) {
  const tabId = beginOp('down', '', lane.index);
  if (!tabId) return false;
  const root = state.board?.root;
  let res;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    res = await invoke('lane.down', ...pin(lane.index, ...(confirm ? [{ confirm: true }] : [])));
  } catch (err) {
    refresh().catch(() => {});
    throw err;
  } finally {
    endOp(tabId, 'down');
  }
  if (res?.needsConfirm) {
    if (state.store.activeId === tabId) askProtectedStop(lane, res.dependents || []);
    return false;
  }
  if (settleBoard(tabId, root, res)) {
    state.flashMarks.add(lane.index);
    toast(`Stopped ${lane.name}`, 'ok', { detail: 'Runner and ports shut down' });
  }
  // An open drawer stays open: the stopped terminal's exit event swaps in a plain shell.
  return true;
}

async function runGit(channel, laneIndex, okMsg, act, undo, extra, detail = null) {
  const tabId = beginOp(act);
  if (!tabId) return;
  const root = state.board?.root;
  try {
    await drainWipBeforeOp(tabId, laneIndex);
    const board = await invoke(channel, ...pin(laneIndex, ...(extra === undefined ? [] : [extra])));
    if (undo) pushUndo(undo.label, tabId, undo.run);
    if (settleBoard(tabId, root, board)) {
      state.flashMarks.add(laneIndex);
      toast(okMsg, 'ok', { undo: Boolean(undo), detail });
    }
  } finally {
    endOp(tabId, act);
  }
}

function isPushRejected(err) {
  const msg = err?.message || String(err || '');
  return err?.code === 'PUSH_REJECTED' || /non-fast-forward|rejected by origin|Force push/i.test(msg);
}

function isForceLeaseRejected(err) {
  const msg = err?.message || String(err || '');
  return err?.code === 'FORCE_LEASE_REJECTED'
    || /lease refused|stale info|remote.*(contain|have).*(work|commits)|fetch first/i.test(msg);
}

/** Settings → Force push. Default lease. */
function forcePushModePref() {
  return state.prefs?.forcePushMode === 'force' ? 'force' : 'lease';
}

/** Strip git chatter ("To /path.git") so toasts stay human. */
function cleanGitMessage(err) {
  return String(err?.message || err || '')
    .replace(/^Error invoking remote method [^:]+:\s*/i, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l
      && !/^To\s+\S/i.test(l)
      && !/^Everything up-to-date\.?$/i.test(l)
      && !/^error:\s*failed to push some refs/i.test(l))
    .join('\n')
    .replace(/^Error:\s*/i, '')
    .trim();
}

function humanForcePushError(err) {
  const raw = String(err?.message || err || '');
  const msg = cleanGitMessage(err) || raw;
  if (/uncommitted|local changes|overwritten|index|working tree/i.test(msg + raw)) {
    return 'Commit or stash before force-pushing.';
  }
  if (isForceLeaseRejected(err)) {
    return 'Force push aborted — the remote moved. Pull, or force push to overwrite.';
  }
  if (/protected|never force/i.test(msg)) return msg;
  return msg.split('\n')[0] || 'Force push failed.';
}

function closePushChoice() {
  document.getElementById('push-choice')?.remove();
}

/**
 * Overlay on the graph after push reject or lease refuse.
 * reason 'lease-failed' → Force push button overwrites (plain --force) for that click.
 */
function openPushChoice({ kind, lane, branch, reason = 'rejected' }) {
  const allowForce = kind === 'branch' || (lane && !lane.isPrimary);
  const overwrite = reason === 'lease-failed';
  const tip = kind === 'lane' && lane ? laneBranchTip(lane) : null;
  const label = kind === 'branch'
    ? (branch?.short || branch?.name || 'branch')
    : (lane?.name || 'lane');
  const remote = tip?.upstream
    || (kind === 'branch' ? `origin/${branch?.short || branch?.name}` : `origin/${lane?.branch || label}`);
  const msg = overwrite
    ? `Lease refused — <span class="mono">${esc(remote)}</span> moved. Pull to update, or force push to overwrite it.`
    : `Local and remote diverged on <span class="mono">${esc(label)}</span>. Pull to update, or force push to rewrite <span class="mono">${esc(remote)}</span>.`;
  const forceTitle = overwrite
    ? 'Overwrites origin even if it moved. Use only when you mean to discard those remote commits.'
    : (forcePushModePref() === 'force'
      ? 'Overwrites the remote tip (Settings → Force).'
      : 'Rewrites the remote tip with lease (Settings default). Refuses if someone else moved origin.');
  const forceLabel = overwrite ? 'Force push · overwrite' : 'Force push';

  closePushChoice();
  closeSheet();
  const host = el.graph;
  if (!host) {
    toast(overwrite ? humanForcePushError({ message: 'lease refused' }) : 'Push rejected — local and remote diverged.', 'bad');
    return;
  }
  const bar = document.createElement('div');
  bar.id = 'push-choice';
  bar.className = 'push-choice';
  bar.setAttribute('role', 'dialog');
  bar.setAttribute('aria-label', overwrite ? 'Force push lease refused' : 'Push rejected');
  bar.innerHTML = `
    <div class="msg">${msg}</div>
    <div class="actions">
      <button class="btn" type="button" data-push-choice="pull" title="Update this tip from origin. Fast-forward when possible.">${iconHTML('cloud-arrow-down', 'sm')}Pull · fast-forward</button>
      ${allowForce ? `<button class="btn danger" type="button" data-push-choice="force" title="${esc(forceTitle)}">${iconHTML('warning-circle', 'sm')}${esc(forceLabel)}</button>` : ''}
      <button class="btn" type="button" data-push-choice="cancel" title="Dismiss">Cancel</button>
    </div>`;
  host.append(bar);
  bar.querySelector('[data-push-choice=cancel]')?.focus();

  bar.querySelector('[data-push-choice=pull]')?.addEventListener('click', async () => {
    const ctx = { kind, lane, branch, reason };
    closePushChoice();
    try {
      if (kind === 'lane' && lane) {
        if (lane.dirty > 0) setOpProgress('pull', 'stash');
        await runGit('lane.pull', lane.index, `Pulled ${lane.name}`, 'pull', null, undefined, 'Fast-forward from origin');
      } else if (kind === 'branch' && branch) {
        // Call invoke directly so ff failures rethrow (updateBranchRow swallows).
        const tip = branch.short || branch.name;
        const tabId = beginOp('branch-update', tip);
        if (!tabId) throw new Error('busy');
        const root = state.board?.root;
        try {
          const board = await invoke('branch.update', ...pin({ branch: branch.name }));
          if (settleBoard(tabId, root, board)) {
            toast(
              branch.remote ? `Fetched ${branch.name}` : `Pulled ${tip}`,
              'ok',
              { detail: branch.remote ? 'Updated remote-tracking tip' : 'Fast-forward from origin' },
            );
          }
        } finally {
          endOp(tabId, 'branch-update');
        }
      }
    } catch {
      // ff-only pull often refuses on diverge — keep the choice available.
      openPushChoice(ctx);
    }
  });
  bar.querySelector('[data-push-choice=force]')?.addEventListener('click', async () => {
    closePushChoice();
    const mode = overwrite ? 'force' : forcePushModePref();
    if (kind === 'branch' && branch) await pushBranchRow(branch.name, { force: mode });
    else if (lane) await pushLaneTip(lane, { force: mode });
  });
  bar.querySelector('[data-push-choice=cancel]')?.addEventListener('click', () => closePushChoice());
}

async function pushLaneTip(lane, { force } = {}) {
  const act = force ? 'forcePush' : 'push';
  const tabId = beginOp(act);
  if (!tabId) return;
  const root = state.board?.root;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    const board = await api.invoke('lane.push', ...pin(lane.index, force ? { force } : undefined));
    if (settleBoard(tabId, root, board)) {
      state.flashMarks.add(lane.index);
      closePushChoice();
      toast(
        force === 'force'
          ? `Force-pushed ${lane.name}`
          : force === 'lease'
            ? `Force-pushed ${lane.name}`
            : `Pushed ${lane.name}`,
        'ok',
        {
          detail: force === 'force'
            ? `Overwrote origin/${lane.branch || lane.name}`
            : force === 'lease'
              ? `origin/${lane.branch || lane.name} · with lease`
              : `to origin/${lane.branch || lane.name}`,
        },
      );
    }
  } catch (e) {
    if (!force && isPushRejected(e)) {
      openPushChoice({ kind: 'lane', lane, reason: 'rejected' });
    } else if (force === 'lease' && isForceLeaseRejected(e)) {
      openPushChoice({ kind: 'lane', lane, reason: 'lease-failed' });
    } else if (force) {
      toast(humanForcePushError(e), 'bad');
    } else {
      toast(cleanGitMessage(e) || String(e?.message || e), 'bad');
    }
  } finally {
    endOp(tabId, act);
  }
}

async function handleSharedAction(act) {
  if (act === 'logs') {
    toggleRunLog('shared');
    paint();
    return;
  }
  if (act === 'down') { stopInfraFlow(); return; }
  const sh = state.board?.shared;
  if (sh?.external && (act === 'up' || act === 'restart')) {
    toast('Started outside Plenum — manage externally', 'warn');
    return;
  }
  const tabId = beginOp(`shared.${act}`);
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const channel = act === 'down' ? 'shared.down' : (act === 'restart' ? 'shared.restart' : 'shared.up');
    const res = await invoke(channel, { __root: root });
    if (res?.missingSecrets) {
      if (state.store.activeId === tabId) showMissingSecretsSheet(res);
      refresh().catch(() => {});
      return;
    }
    if (res?.sharedError) {
      if (act !== 'down') { openRunLog('shared'); paint(); }
      if (state.store.activeId === tabId) openSharedErrorSheet(res.message || 'Infrastructure failed');
      refresh().catch(() => {});
      return;
    }
    if (act !== 'down') { openRunLog('shared'); paint(); }
    if (settleBoard(tabId, root, res)) {
      toast(
        act === 'down' ? 'Stopped infrastructure' : (act === 'restart' ? 'Restarted infrastructure' : 'Infrastructure ready'),
        'ok',
        {
          detail: act === 'down'
            ? 'Shared services shut down'
            : act === 'restart'
              ? 'Shared services recycled'
              : 'Shared services are up',
        },
      );
    }
  } finally {
    endOp(tabId, `shared.${act}`);
  }
}

function openSharedCtxMenu(x, y) {
  const sh = state.board?.shared;
  if (!sh?.configured) return;
  const { menu, add, addSep } = ctxMenuAt(x, y);
  if (sh.external) add('Started outside Plenum', () => {}, { icon: 'plugs-connected', disabled: true });
  if (sharedCanStop(sh)) add('Stop infrastructure', () => handleSharedAction('down'), { icon: 'stop' });
  if (sh.running) add('Restart infrastructure', () => handleSharedAction('restart'), { icon: 'arrows-clockwise' });
  else if (!sh.external) add(sharedStartLabel(sh), () => handleSharedAction('up'), { icon: 'play' });
  addSep();
  add('Open infrastructure terminal', () => { openRunLog('shared'); paint(); }, { icon: 'terminal-window' });
  attachCtxMenu(menu);
}

function openTextErrorSheet(title, message, eyebrow = 'Lane', { actionLabel = null, onAction = null } = {}) {
  openSheet(`
    <div class="modal" role="dialog" aria-labelledby="err-sheet-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}${esc(eyebrow)}</div>
      <h1 id="err-sheet-title">${esc(title)}</h1>
      <pre class="mono" style="max-height:240px;overflow:auto;margin:8px 0 0;padding:8px 10px;background:var(--surface-2);border-radius:var(--radius-sm);white-space:pre-wrap">${esc(message || 'Unknown error')}</pre>
      <div class="row-end" style="margin-top:14px">
        <button class="btn${actionLabel ? '' : ' primary'}" type="button" data-close>${actionLabel ? 'Cancel' : 'Close'}</button>
        ${actionLabel ? `<button class="btn primary" type="button" data-err-action>${esc(actionLabel)}</button>` : ''}
      </div>
    </div>`);
  if (actionLabel && typeof onAction === 'function') {
    el.sheetLayer.querySelector('[data-err-action]')?.addEventListener('click', () => {
      closeSheet();
      onAction();
    });
  }
}

function showMissingSecretsSheet(res) {
  openTextErrorSheet('Missing secrets', res?.message || 'Set missing env.from secrets in Settings → Secrets.', 'Secrets', {
    actionLabel: 'Open Secrets…',
    onAction: () => openSettings('secrets', { focusMissing: true }),
  });
}

function openSharedErrorSheet(message) {
  openSheet(`
    <div class="modal" role="dialog" aria-labelledby="shared-err-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Infrastructure</div>
      <h1 id="shared-err-title">Infrastructure failed</h1>
      <pre class="mono" style="max-height:240px;overflow:auto;margin:8px 0 0;padding:8px 10px;background:var(--surface-2);border-radius:var(--radius-sm);white-space:pre-wrap">${esc(message || 'Infrastructure exited before becoming ready')}</pre>
      <div class="row-end" style="margin-top:14px">
        <button class="btn" type="button" data-close>Close</button>
        <button class="btn primary" type="button" data-open-shared-term>${iconHTML('terminal-window', 'sm')}Open infrastructure terminal</button>
      </div>
    </div>`);
  el.sheetLayer.querySelector('[data-open-shared-term]')?.addEventListener('click', () => {
    closeSheet();
    openRunLog('shared');
    paint();
  });
}

function formatPortConflictLine(c, { showUnknown = false } = {}) {
  const name = esc(c.name);
  const port = esc(c.port);
  const listeners = Array.isArray(c.listeners) ? c.listeners : [];
  if (!listeners.length) {
    return showUnknown ? `<li>${name}: ${port} · unknown</li>` : `<li>${name}: ${port}</li>`;
  }
  const who = listeners.map((l) => {
    const comm = String(l.comm || 'process').replace(/\s+/g, ' ').trim() || 'process';
    return `${esc(comm)} (${esc(l.pid)})`;
  }).join(', ');
  return `<li>${name}: ${port} · ${who}</li>`;
}

function openPortInUseSheet(lane, info) {
  const conflicts = Array.isArray(info?.conflicts) ? info.conflicts : [];
  const canForceKill = Boolean(info?.canForceKill);
  const list = conflicts.length
    ? `<ul class="mono" data-port-conflict-list style="margin:0;padding-left:1.2em">${conflicts.map((c) => formatPortConflictLine(c, { showUnknown: canForceKill })).join('')}</ul>`
    : `<p class="mono">${esc(info?.message || 'Port already in use')}</p>`;
  const canReassign = Boolean(info?.canReassign && !lane.isPrimary);
  // Title already says the port is in use — keep the body to one short line.
  const body = canForceKill
    ? (canReassign
      ? 'Reassign a free slot, Force kill, or stop the conflicting process.'
      : 'Force kill frees the port and starts, or edit ports in Lane settings.')
    : (canReassign
      ? 'Reassign a free slot or stop the conflicting process.'
      : 'Stop the conflicting process or update ports in Lane settings.');
  const forceBtn = canForceKill
    ? `<button class="btn danger" type="button" data-port-force-kill>${iconHTML('stop', 'sm')}Force kill &amp; Start</button>`
    : '';
  openSheet(`
    <div class="modal" role="dialog" aria-labelledby="port-busy-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Port conflict</div>
      <h1 id="port-busy-title">Port already in use for ${esc(lane.name)}</h1>
      <p data-port-conflict-body>${body}</p>
      ${list}
      <div class="row-end" style="margin-top:14px;flex-wrap:wrap">
        <button class="btn" type="button" data-close>Cancel</button>
        ${canReassign ? '' : '<button class="btn" type="button" data-edit-lane-ports>Edit ports in Lane settings…</button>'}
        <button class="btn" type="button" data-port-retry>Retry</button>
        ${canReassign ? `${forceBtn}<button class="btn primary" type="button" data-port-reassign>${iconHTML('play', 'sm')}Reassign free slot &amp; Start</button>` : forceBtn}
      </div>
    </div>`);
  const modal = el.sheetLayer.querySelector('.modal');
  const sheetAtOpen = sheetSeq;
  const setBusy = (busy) => {
    for (const sel of ['[data-edit-lane-ports]', '[data-port-retry]', '[data-port-reassign]', '[data-port-force-kill]']) {
      const btn = modal.querySelector(sel);
      if (!btn) continue;
      btn.disabled = busy;
      btn.classList.toggle('busy', busy && sel === '[data-port-force-kill]');
    }
  };
  const refreshConflicts = (next, { keepForceKill = true } = {}) => {
    const ul = modal.querySelector('[data-port-conflict-list]');
    if (ul && Array.isArray(next) && next.length) {
      ul.innerHTML = next.map((c) => formatPortConflictLine(c, { showUnknown: keepForceKill })).join('');
    }
    if (!keepForceKill) modal.querySelector('[data-port-force-kill]')?.remove();
  };
  modal.querySelector('[data-edit-lane-ports]')?.addEventListener('click', () => {
    closeSheet();
    openSettings('lane');
  });
  modal.querySelector('[data-port-retry]')?.addEventListener('click', () => {
    closeSheet();
    runUp(lane);
  });
  modal.querySelector('[data-port-force-kill]')?.addEventListener('click', async () => {
    const ports = conflicts.map((c) => Number(c.port)).filter((p) => Number.isInteger(p) && p > 0);
    const tabId = state.store.activeId;
    setBusy(true);
    try {
      const res = await invoke('ports.killListeners', ports);
      // Cancel / backdrop / another sheet: kill may have run, but do not Start.
      if (sheetSeq !== sheetAtOpen) return;
      if (!res?.ok) {
        const still = res?.canForceKill !== false;
        if (res?.conflicts) refreshConflicts(res.conflicts, { keepForceKill: still });
        else if (!still) refreshConflicts([], { keepForceKill: false });
        toast(res?.message || 'Could not free the conflicting port', 'warn');
        setBusy(false);
        return;
      }
      closeSheet();
      if (state.store.activeId !== tabId) return;
      await runUp(lane);
    } catch (err) {
      if (sheetSeq !== sheetAtOpen) return;
      toast(err?.message || 'Could not free the conflicting port', 'warn');
      setBusy(false);
    }
  });
  modal.querySelector('[data-port-reassign]')?.addEventListener('click', async () => {
    const btn = modal.querySelector('[data-port-reassign]');
    if (btn) btn.disabled = true;
    const tabId = state.store.activeId;
    const root = state.board?.root;
    try {
      const board = await invoke('lane.reassignSlot', ...pin(lane.index));
      settleBoard(tabId, root, board);
      if (modal.isConnected) closeSheet();
      if (state.store.activeId !== tabId) return;
      const fresh = laneByIndex(lane.index) || lane;
      await runUp(fresh);
    } catch {
      if (btn) btn.disabled = false;
    }
  });
}

/** A lane (not Protected) whose recipe declares valid resources: Start goes through the Start guide. */
const laneHasResources = (lane) => !lane?.isPrimary && Boolean(state.board?.manifestSummary?.resourcesValid);

async function runUp(lane, { force = false } = {}) {
  const tabId = beginOp('up', lane.name, lane.index);
  if (!tabId) return;
  const root = state.board?.root;
  const hadBaseline = Boolean(state.board?.resourceTree?.baseline);
  let handoff = false;
  try {
    // First Start with no saved selection asks which resources the lane changes; later Starts reuse it.
    if (laneHasResources(lane)) {
      setOpProgress('up', 'Checking…');
      const plan = await api.invoke('lane.plan', ...pin(lane.index)).catch(() => null);
      if (state.store.activeId !== tabId || state.board?.root !== root) return;
      if (plan && !plan.problems?.length && plan.owned == null) {
        handoff = true;
        endOp(tabId, 'up');
        openStartGuide(lane, { force, plan });
        return;
      }
    }
    if (!force) {
      setOpProgress('up', 'Checking submodules…');
      try {
        const rows = await invoke('submodule.status', ...pin(lane.index));
        if (state.store.activeId !== tabId || state.board?.root !== root) return;
        const uninitialized = (rows || []).filter((r) => r.uninitialized);
        const dirty = (rows || []).filter((r) => r.dirty);
        if (uninitialized.length) {
          handoff = true;
          endOp(tabId, 'up');
          openSubmoduleStartSheet(lane, { kind: 'block', rows: uninitialized });
          return;
        }
        if (dirty.length) {
          handoff = true;
          endOp(tabId, 'up');
          openSubmoduleStartSheet(lane, { kind: 'warn', rows: dirty });
          return;
        }
      } catch { /* no submodule status */ }
    }
    setOpProgress('up', 'Starting…');
    const res = await invoke('lane.up', ...pin(lane.index, force ? { force: true } : undefined));
    if (res?.unprepared) {
      if (state.store.activeId === tabId) {
        openTextErrorSheet('Worktree not opened as lane', res.message || 'Open as lane or Repair first.', 'Lane', {
          actionLabel: 'Open as lane…',
          onAction: () => handleAction('openAsLane', lane),
        });
      }
      return;
    }
    if (res?.slotsExhausted) {
      if (state.store.activeId === tabId) {
        openTextErrorSheet('Port slot limit reached', res.message || 'All configured port slots are in use.', 'Ports', {
          actionLabel: 'Edit recipe…',
          onAction: () => openSettings('lane'),
        });
      }
      return;
    }
    if (res?.missingSecrets) {
      if (state.store.activeId === tabId) showMissingSecretsSheet(res);
      return;
    }
    if (res?.portInUse) {
      if (state.store.activeId === tabId) openPortInUseSheet(lane, res);
      return;
    }
    if (res?.sharedError) {
      refresh().catch(() => {});
      if (state.store.activeId === tabId) openSharedErrorSheet(res.message || 'Infrastructure failed');
      return;
    }
    if (res?.driftError) {
      if (state.store.activeId === tabId) openTextErrorSheet('Migration check failed', res.message || 'Migration check failed', 'Shared database');
      return;
    }
    if (res?.drift) {
      if (state.store.activeId === tabId) openDriftSheet(lane, res.pending || [], { canApply: !!res.canApply });
      return;
    }
    if (settleBoard(tabId, root, res)) {
      state.flashMarks.add(lane.index);
      const fresh = res?.lanes?.find((x) => x.index === lane.index);
      // This Start also started the shared backend (the baseline) the lane uses: say so once.
      const base = res?.resourceTree?.baseline;
      const newBase = !hadBaseline && base?.lanes?.includes(lane.index) ? ` and a shared ${base.resources.join(' and ') || 'backend'} for it` : '';
      const baseMsg = fresh?.state === 'starting' ? `Starting ${lane.name}…` : `Started ${lane.name}${newBase}`;
      const codes = new Set((res?.warnings || []).map((w) => w.code));
      if (codes.has('resources-invalid')) {
        toast(`${baseMsg} with run: the resources in lane.yaml are invalid`, 'warn', { action: { label: 'Fix', run: () => openSettings('lane') } });
      } else if (codes.has('recipe-mismatch')) toast(`${baseMsg} · recipe differs from Protected`, 'warn');
      else toast(baseMsg, 'ok');
      // Show its terminal, but leave focus on the board so the next keys don't land in the shell.
      if (state.store.activeId === tabId) { openRunLog(lane.index); paint(); }
    }
  } finally {
    if (!handoff) endOp(tabId, 'up');
  }
}

/**
 * Start guide: one checkbox per resource (checked = this lane runs its own instance), the plan's
 * port and source per row, the dependency graph beside it. Start saves the selection, then starts.
 */
async function openStartGuide(lane, { force = false, plan = null } = {}) {
  const tabId = state.store.activeId;
  const root = state.board?.root;
  const liveInit = Boolean(laneByIndex(lane.index)?.running);
  openSheet(`
    <form class="modal start-guide" role="dialog" aria-labelledby="sg-title">
      <div class="eyebrow">${iconHTML('sliders-horizontal', 'sm')}Resources · ${esc(lane.name)}</div>
      <h1 id="sg-title">What will you change in this lane?</h1>
      <p>Checked resources run here, from this lane’s code. The rest are borrowed from an instance that is already running or that Plenum starts once for every lane.</p>
      <p class="sg-reason" data-sg-reason hidden></p>
      <div class="sg-body">
        <div class="list sg-list" data-sg-rows aria-busy="true">
          <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w80"></div></div>
        </div>
        <div class="rg-box sg-graph sg-graph-skeleton" aria-hidden="true">
          <div class="pane-skeleton"><div class="sk h14 w60"></div><div class="sk h14 w80"></div><div class="sk h14 w40"></div></div>
        </div>
      </div>
      <div class="sg-foot">
        <p class="sg-offer" data-sg-offer hidden></p>
        <p class="sg-preview is-pending" data-sg-preview aria-live="polite">Loading resource plan…</p>
        <p class="sg-note" data-sg-note hidden></p>
        <div class="row-end">
          <button class="btn" type="button" data-close>Cancel</button>
          <button class="btn primary" type="submit" data-sg-start disabled>${iconHTML(liveInit ? 'check-circle' : 'play', 'sm')}${liveInit ? 'Apply' : 'Start'}</button>
        </div>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const form = el.sheetLayer.querySelector('form.start-guide');
  const [res, saved] = await Promise.all([
    invoke('repo.getManifest', root).catch(() => null),
    plan ? Promise.resolve(plan) : api.invoke('lane.plan', ...pin(lane.index)).catch(() => null),
  ]);
  if (mySeq !== sheetSeq || !form?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
  const resources = res?.manifest?.resources;
  if (!resources) {
    closeSheet();
    // invoke already toasted a thrown read; a read that came back without resources is said here.
    if (res) toast(res.error ? `Could not read .plenum/lane.yaml: ${res.error}` : 'Could not read the resources in .plenum/lane.yaml', 'bad');
    return;
  }
  const live = Boolean(laneByIndex(lane.index)?.running);
  const suggestion = saved?.suggestion || null;
  let selected = saved?.owned ?? suggestedSelection(resources, suggestion);
  let current = null;
  let pending = true;
  let seq = 0;
  let timer = null;
  // Rows are built once and updated in place, so the focused checkbox survives every toggle and plan answer.
  const rowsHTML = guideRows(resources, selected, null).map((r) => `
      <label class="list-row compact choice sg-row${r.shared ? ' is-fixed' : ''}" data-sg-row="${esc(r.name)}"${r.shared ? ' title="Shared: one instance for every lane, never run by a single lane"' : ''}>
        <input type="checkbox" data-sg-res="${esc(r.name)}"${r.checked ? ' checked' : ''}${r.shared ? ' disabled' : ''} />
        <span class="sg-icon">${iconHTML(r.icon, 'sm')}</span>
        <div class="name">${esc(r.name)}<small data-sg-line></small></div>
        <span class="mono sg-port" data-sg-port></span>
      </label>`).join('');
  const rowsEl = form.querySelector('[data-sg-rows]');
  const graphBox = form.querySelector('.sg-graph');
  const previewEl = form.querySelector('[data-sg-preview]');
  const noteEl = form.querySelector('[data-sg-note]');
  const reasonEl = form.querySelector('[data-sg-reason]');
  const offerEl = form.querySelector('[data-sg-offer]');
  const startBtn = form.querySelector('[data-sg-start]');
  rowsEl.removeAttribute('aria-busy');
  rowsEl.innerHTML = rowsHTML;
  graphBox.classList.remove('sg-graph-skeleton');
  graphBox.removeAttribute('aria-hidden');
  graphBox.innerHTML = resourceGraphSvg(resourcesToDraft(resources));
  const graphSvg = form.querySelector('.sg-graph svg');
  if (graphSvg) graphSvg.style.maxWidth = `${graphSvg.getAttribute('width')}px`;
  const paintGuide = () => {
    for (const r of guideRows(resources, selected, current)) {
      const row = rowsEl.querySelector(`[data-sg-row="${CSS.escape(r.name)}"]`);
      if (!row) continue;
      row.querySelector('[data-sg-res]').checked = r.checked;
      row.querySelector('[data-sg-line]').textContent = r.line;
      row.querySelector('[data-sg-port]').textContent = r.ports.map((p) => `:${p}`).join(' ');
    }
    const problem = selectionProblem(selected, resources);
    // While the plan for the new selection is on its way, the old lines are dimmed, not presented as current.
    rowsEl.classList.toggle('is-pending', pending && !problem);
    startBtn.disabled = Boolean(problem) || form.dataset.sending === '1';
    previewEl.classList.toggle('warn', Boolean(problem));
    previewEl.classList.toggle('is-pending', pending && !problem);
    previewEl.textContent = problem || (pending ? (live ? 'Checking what Apply would change…' : 'Checking what Start would run…') : planPreview(current));
    const note = problem || pending ? '' : planNote(current);
    noteEl.textContent = note;
    noteEl.hidden = !note;
    const savedSet = saved?.owned;
    if (suggestion?.gitError) {
      reasonEl.textContent = savedSet
        ? 'Could not read changed files.'
        : 'Could not read changed files. Every non-shared resource is checked.';
      reasonEl.hidden = false;
      reasonEl.classList.add('is-muted');
    } else if (!savedSet && suggestion?.reason) {
      reasonEl.innerHTML = reasonWithMonoPaths(suggestion);
      reasonEl.hidden = false;
      reasonEl.classList.remove('is-muted');
    } else {
      reasonEl.hidden = true;
    }
    const offer = savedSet ? suggestOffer(selected, suggestion) : '';
    if (offer) {
      const names = offer.replace(/^Use suggested: /, '').replace(/\.$/, '').split('. ')[0];
      const rest = offer.includes('. ') ? offer.slice(offer.indexOf('. ') + 2) : '';
      offerEl.innerHTML = `${rest ? `<span>${esc(rest)}</span> ` : ''}<button class="sg-offer-use" type="button" data-sg-use>Use suggested: ${esc(names)}</button>`;
      offerEl.hidden = false;
    } else {
      offerEl.hidden = true;
      offerEl.innerHTML = '';
    }
  };
  const replan = () => {
    clearTimeout(timer);
    const mine = ++seq;
    pending = true;
    if (selectionProblem(selected, resources)) { current = null; paintGuide(); return; }
    paintGuide();
    timer = setTimeout(async () => {
      const next = await api.invoke('lane.plan', ...pin(lane.index, { resources: selected })).catch(() => null);
      if (mine !== seq || !form.isConnected) return;
      current = next;
      pending = false;
      paintGuide();
    }, 120);
  };
  offerEl.addEventListener('click', (e) => {
    if (!e.target.closest('[data-sg-use]')) return;
    selected = suggestedSelection(resources, suggestion);
    offerEl.querySelector('[data-sg-use]')?.focus();
    replan();
  });
  rowsEl.addEventListener('change', (e) => {
    const box = e.target.closest('[data-sg-res]');
    if (!box) return;
    const on = new Set(selected);
    if (box.checked) on.add(box.dataset.sgRes);
    else on.delete(box.dataset.sgRes);
    selected = Object.keys(resources).filter((n) => on.has(n));
    replan();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (selectionProblem(selected, resources) || form.dataset.sending === '1') return;
    const runningNow = Boolean(laneByIndex(lane.index)?.running);
    if (runningNow) {
      const tabId = state.store.activeId;
      const targetRoot = state.board?.root;
      const settledBefore = reconcileSettledSeqByRoot.get(targetRoot) || 0;
      closeSheet();
      try {
        const board = await invoke('lane.setResources', ...pin(lane.index, selected));
        if (board?.missingSecrets) {
          if (state.store.activeId === tabId) showMissingSecretsSheet(board);
          return;
        }
        if (board) settleBoard(tabId, targetRoot, board);
        if ((reconcileSettledSeqByRoot.get(targetRoot) || 0) === settledBefore
            && !state.reconcileByRoot.has(targetRoot)
            && state.store.activeId === tabId) {
          const fresh = board?.lanes?.find((x) => x.index === lane.index);
          const warn = fresh?.warnings?.find((w) => w.code === 'switch-failed');
          if (fresh?.state === 'failed' && fresh?.error) toast(`${lane.name}: ${firstLine(fresh.error)}`, 'bad');
          else if (warn) toast(firstLine(warn.message), 'warn');
          else toast(`Updated resources for ${lane.name}`, 'ok');
        }
      } catch { /* toasted */ }
      return;
    }
    form.dataset.sending = '1';
    startBtn.disabled = true;
    try {
      const res = await invoke('lane.setResources', ...pin(lane.index, selected));
      if (res?.missingSecrets) {
        delete form.dataset.sending;
        if (form.isConnected) paintGuide();
        showMissingSecretsSheet(res);
        return;
      }
    } catch {
      delete form.dataset.sending;
      if (form.isConnected) paintGuide();
      return;
    }
    if (!form.isConnected) return;
    closeSheet();
    runUp(laneByIndex(lane.index) || lane, { force });
  });
  paintGuide();
  replan();
}

/** Reason copy with changed paths in 11px mono. */
function reasonWithMonoPaths(suggestion) {
  const paths = [...new Set([...(suggestion.files || []), ...(suggestion.unmatched || [])])]
    .filter((p) => p && !/^\d+ more$/.test(p))
    .sort((a, b) => b.length - a.length);
  let html = esc(suggestion.reason || '');
  for (const p of paths) {
    const e = esc(p);
    html = html.split(e).join(`<span class="mono">${e}</span>`);
  }
  return html;
}

/** One muted line when the saved set no longer matches the files this lane changed. */
function laneSuggestHintHTML(l) {
  if (l.isPrimary || state.selectedLane !== l.index) return '';
  const cached = state.laneSuggest?.key === laneSuggestKey(l) ? state.laneSuggest : null;
  const hint = cached?.data ? suggestHint(l.selection, cached.data) : '';
  if (!hint) return '';
  return `<div class="lane-suggest-hint"><span>${esc(hint)}</span><button class="lane-notice-btn" type="button" data-act="resources">Resources…</button></div>`;
}

/** Run strip line for a resource lane: what it runs itself and what it borrows, with the recipe's icons. */
function laneResourceSetHTML(l) {
  // The board tree already prints this set on the lane's own row; don't repeat it in the strip.
  if (state.board?.resourceTree && !l.isPrimary && l.resources?.length) return '';
  // Stopped: the saved selection (what the lane will run itself) until a Start resolves what it borrows.
  const parts = resourceSetParts(l.resources || (l.selection || []).map((name) => ({ name, source: 'own' })));
  if (!parts.length) return '';
  const icons = state.board?.manifestSummary?.resourceIcons || {};
  const html = parts.map((p) => `<span class="lane-resset-part${p.source === 'own' ? '' : ' borrowed'}">${iconHTML(resourceIcon(icons[p.name]), 'sm')}${esc(p.text)}</span>`).join('<span class="lane-resset-sep">·</span>');
  return `<div class="lane-resset" title="${esc(parts.map((p) => p.text).join(' · '))}">${html}</div>`;
}

function openSubmoduleStartSheet(lane, { kind, rows }) {
  const block = kind === 'block';
  const list = rows.map((r) => `<div class="list-row compact"><div class="name">${esc(r.path || '')}<small>${block ? 'uninitialized' : 'dirty'}</small></div></div>`).join('');
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="sub-start-title">
      <div class="eyebrow ${block ? 'warn' : ''}">${iconHTML('tree-structure', 'sm')}Submodules</div>
      <h1 id="sub-start-title">${block ? 'Init submodules before Start' : 'Submodules are dirty'}</h1>
      <p>${block
        ? 'Required modules are uninitialized. Init or Update first.'
        : 'Local submodule checkouts have moved. Update… is the usual next step; you can still Start after dismiss.'}</p>
      <div class="list">${list}</div>
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Cancel</button>
        ${block ? '' : '<button class="btn" type="button" data-start-anyway>Start anyway</button>'}
        <button class="btn" type="button" data-sub-init>Init</button>
        <button class="btn primary" type="button" data-sub-update>Update…</button>
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  modal.querySelector('[data-start-anyway]')?.addEventListener('click', () => {
    closeSheet();
    runUp(lane, { force: true });
  });
  modal.querySelector('[data-sub-init]')?.addEventListener('click', async () => {
    try {
      const board = await invoke('submodule.init', ...pin(lane.index));
      settleBoard(state.store.activeId, state.board?.root, board);
      toast('Submodule init', 'ok');
      closeSheet();
      openSubmodulesSheet(lane);
    } catch { /* toasted */ }
  });
  modal.querySelector('[data-sub-update]')?.addEventListener('click', async () => {
    try {
      const board = await invoke('submodule.update', ...pin(lane.index));
      settleBoard(state.store.activeId, state.board?.root, board);
      toast('Submodule update', 'ok');
      closeSheet();
    } catch { /* toasted */ }
  });
}

function openDriftSheet(lane, pending, { canApply = false } = {}) {
  const n = pending.length;
  const list = pending.length
    ? `<ul class="mono" style="margin:0;padding-left:1.2em;max-height:140px;overflow:auto">${pending.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
    : '';
  const others = (state.board?.lanes || [])
    .filter((x) => x.running && x.index !== lane.index)
    .map((x) => x.name);
  const applyChoice = canApply
    ? `<label class="list-row compact choice">
          <input type="radio" name="up" value="apply" checked />
          <div class="name">Apply migrations &amp; Start<small>Runs <span class="mono">data.apply</span> against the shared database, then starts this lane.</small></div>
        </label>`
    : '';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="up-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Shared database</div>
      <h1 id="up-title">Run ${esc(lane.name)}</h1>
      <p>${n} migration${n === 1 ? '' : 's'} missing from the shared database. Every lane uses it${others.length ? `, including ${others.map(esc).join(' and ')}` : ''}.</p>
      ${list}
      <div class="list">
        ${applyChoice}
        <label class="list-row compact choice">
          <input type="radio" name="up" value="force"${canApply ? '' : ' checked'} />
          <div class="name">Start without them<small>App boots; this lane’s code may not match the schema.</small></div>
        </label>
        <label class="list-row compact choice">
          <input type="radio" name="up" value="snapshot" />
          <div class="name">Switch service to snapshot<small>Open Lane settings: set <span class="mono">mode: snapshot</span> and a <span class="mono">snapshot:</span> command in <span class="mono">.plenum/lane.yaml</span>. Next Start seeds that copy on the offset ports.</small></div>
        </label>
      </div>
      <pre class="mono" data-drift-err hidden style="max-height:180px;overflow:auto;margin:8px 0 0;padding:8px 10px;background:var(--surface-2);border-radius:var(--radius-sm);color:var(--danger);white-space:pre-wrap"></pre>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit" data-drift-go>${iconHTML('play', 'sm')}Continue</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const goBtn = form.querySelector('[data-drift-go]');
  const cancelBtn = form.querySelector('[data-close]');
  const errBox = form.querySelector('[data-drift-err]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const choice = form.querySelector('input[name=up]:checked')?.value;
    if (choice === 'snapshot') {
      closeSheet();
      openSettings('lane');
      return;
    }
    if (choice === 'force') {
      closeSheet();
      await runUp(lane, { force: true });
      return;
    }
    if (choice === 'apply') {
      if (errBox) { errBox.hidden = true; errBox.textContent = ''; }
      if (goBtn) { goBtn.disabled = true; goBtn.classList.add('busy'); goBtn.textContent = 'Applying…'; }
      if (cancelBtn) cancelBtn.disabled = true;
      // Escape / backdrop honour data-sending, so the sheet stays put while the apply runs.
      form.dataset.sending = '1';
      form.querySelectorAll('input[name=up]').forEach((r) => { r.disabled = true; });
      const tabId = state.store.activeId;
      const root = state.board?.root;
      try {
        const board = await api.invoke('lane.applyMigrations', ...pin(lane.index));
        settleBoard(tabId, root, board);
        if (form.isConnected) closeSheet();
        if (state.store.activeId === tabId) await runUp(lane);
      } catch (err) {
        delete form.dataset.sending;
        form.querySelectorAll('input[name=up]').forEach((r) => { r.disabled = false; });
        if (errBox) {
          errBox.textContent = cleanIpcError(err, 'Failed to apply migrations');
          errBox.hidden = false;
        }
        if (goBtn) {
          goBtn.disabled = false;
          goBtn.classList.remove('busy');
          goBtn.innerHTML = `${iconHTML('play', 'sm')}Continue`;
        }
        if (cancelBtn) cancelBtn.disabled = false;
      }
    }
  });
}

async function runConflictable(channel, lane, extra, act, okMsg) {
  const tabId = beginOp(act);
  if (!tabId) {
    if (channel === 'lane.finish' && state.store.activeId) {
      state.pendingFinishByTab.delete(state.store.activeId);
    }
    return false;
  }
  if (channel !== 'lane.finish') state.pendingFinishByTab.delete(tabId);
  const root = state.board?.root;
  state.opsByTab.get(tabId).lane = lane.index;
  paintOpBusy();
  try {
    await drainWipBeforeOp(tabId, lane.index);
    const res = await invoke(channel, ...pin(lane.index, extra));
    if (res?.conflict) {
      if (state.store.activeId === tabId) {
        state.conflictRoot = res.conflictRoot || null;
        openConflictSheet(lane, res);
      }
      return false;
    }
    if (channel === 'lane.finish') {
      const pending = state.pendingFinishByTab.get(tabId);
      state.pendingFinishByTab.delete(tabId);
      if (pending) {
        settleFinishedBoard(tabId, root, res, pending);
        return true;
      }
    }
    if (settleBoard(tabId, root, res)) {
      state.flashMarks.add(lane.index);
      const team = state.board?.teamBranch || 'main';
      toast(okMsg || (channel.includes('rebase')
        ? `Rebased ${lane.name} onto ${team}`
        : `Merged ${lane.name} into ${team}`), 'ok');
    }
    return true;
  } catch (e) {
    if (channel === 'lane.finish') state.pendingFinishByTab.delete(tabId);
    throw e;
  } finally {
    endOp(tabId, act);
  }
}

let sheetSeq = 0;

function openSheet(html) {
  sheetSeq += 1;
  closeSelectMenus();
  el.sheetLayer.innerHTML = html;
  el.sheetLayer.classList.add('open');
  enhanceSelects(el.sheetLayer);
  el.sheetLayer.querySelector('[data-close]')?.addEventListener('click', () => {
    if (el.sheetLayer.querySelector('form[data-sending="1"]')) return;
    closeSheet();
  });
  const form = el.sheetLayer.querySelector('form');
  form?.addEventListener('submit', (e) => e.preventDefault());
}

/** Small yes/no sheet. Resolves true when confirmed. */
function confirmSheet({ title, body = '', confirm = 'OK', danger = false, eyebrow = '' }) {
  return new Promise((resolve) => {
    openSheet(`
      <form class="modal confirm-sheet" role="dialog" aria-labelledby="confirm-title">
        ${eyebrow ? `<div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}${esc(eyebrow)}</div>` : ''}
        <h1 id="confirm-title">${esc(title)}</h1>
        ${body ? `<p>${esc(body)}</p>` : ''}
        <div class="row-end">
          <button class="btn" type="button" data-cancel>Cancel</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" type="submit">${esc(confirm)}</button>
        </div>
      </form>`);
    const form = el.sheetLayer.querySelector('form.confirm-sheet');
    let done = false;
    let mo = null;
    const finish = (v) => { if (done) return; done = true; mo?.disconnect(); closeSheet(); resolve(v); };
    form.addEventListener('submit', (e) => { e.preventDefault(); finish(true); });
    form.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    mo = new MutationObserver(() => { if (!el.sheetLayer.contains(form)) finish(false); });
    mo.observe(el.sheetLayer, { childList: true });
    form.querySelector('button[type=submit]').focus();
  });
}

function closeSheet() {
  sheetSeq += 1;
  closeSelectMenus();
  stopTeamResendTimer();
  el.sheetLayer.classList.remove('open');
  el.sheetLayer.innerHTML = '';
}

el.sheetLayer.addEventListener('click', (e) => {
  if (e.target !== el.sheetLayer) return;
  if (el.sheetLayer.querySelector('form[data-sending="1"]')) return;
  closeSheet();
});

const firstRun = mountFirstRun({
  invoke,
  pin,
  iconHTML,
  esc,
  getBoard: () => state.board,
  settleBoard: (board, opts) => settleBoard(state.store.activeId, state.board?.root, board, opts),
  openRepo,
  cleanError: (err, fallback) => cleanIpcError(err, fallback),
  isDone: () => Boolean(state.prefs.firstRunDone),
  blocked: () => Boolean(state.settings.open || state.branchOverview.open || state.cleanup.open || el.sheetLayer.classList.contains('open')),
  finish: () => {
    if (state.prefs.firstRunDone && state.prefs.tourDone) return;
    invoke('prefs.set', { firstRunDone: true, tourDone: true }).then((p) => {
      state.prefs = p;
    }).catch(() => {});
  },
});

function openQuickStart() {
  closePalette();
  firstRun.open();
}

// Fresh install: counted setup wizard. People who finished the old tour skip it.
function maybeStartTour() {
  firstRun.maybeStart();
}
document.querySelector('[data-tour]')?.addEventListener('click', openQuickStart);
document.querySelector('[data-team-open]')?.addEventListener('click', () => openTeam());

const WARM_PRESETS = [[30000, '30 seconds'], [120000, '2 minutes'], [300000, '5 minutes'], [600000, '10 minutes']];

function openWarmSheet() {
  const cur = state.prefs.warmTabTtlMs || state.warmTtlMs;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="warm-title">
      <h1 id="warm-title">Tab warm time</h1>
      <p>How long a tab you left keeps refreshing in the background. Come back inside that window and the board paints immediately.</p>
      <div class="list">
        ${WARM_PRESETS.map(([ms, t]) => `<label class="list-row compact choice"><input type="radio" name="ttl" value="${ms}"${ms === cur ? ' checked' : ''} /><div class="name">${t}</div></label>`).join('')}
      </div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Save</button>
      </div>
    </form>`);
  el.sheetLayer.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ms = Number(el.sheetLayer.querySelector('input[name=ttl]:checked')?.value);
    closeSheet();
    try { await setPref({ warmTabTtlMs: ms }); } catch { /* toasted */ }
  });
}

let feedbackDraft = { comment: '', target: null, includeScreenshot: true };
/** Last known `gh` sign-in, so the sheet opens on the right button; refreshed on every open. */
let feedbackGh = { signedIn: false, login: '' };

function stopFeedbackPick() {
  document.getElementById('feedback-pick-layer')?.remove();
}

function feedbackPickLabel(node) {
  // Never put the account's name or email into a feedback report.
  if (node.closest('[data-account], [data-account-row], .account-menu')) return 'Account';
  const email = state.team.status?.email || '';
  const scrub = (t) => {
    for (const s of [email, email.split('@')[0], email && accountDisplayName(email)]) if (s?.length > 2) t = t.split(s).join('…');
    return t;
  };
  const aria = node.getAttribute('aria-label')?.trim();
  if (aria) return scrub(aria).slice(0, 40);
  const title = node.getAttribute('title')?.trim();
  if (title) return scrub(title).slice(0, 40);
  const text = scrub((node.innerText || '').replace(/\s+/g, ' ').trim());
  if (text) return text.slice(0, 40);
  return node.tagName.toLowerCase();
}

function startFeedbackPick() {
  stopFeedbackPick();
  const layer = document.createElement('div');
  layer.id = 'feedback-pick-layer';
  layer.setAttribute('data-feedback-ignore', '');
  const box = document.createElement('div');
  box.className = 'feedback-pick-box';
  layer.appendChild(box);
  (document.querySelector('.window.app') || document.body).appendChild(layer);

  const hitAt = (x, y) => {
    layer.style.pointerEvents = 'none';
    let n = document.elementFromPoint(x, y);
    layer.style.pointerEvents = '';
    while (n && n.closest?.('[data-feedback-ignore]')) {
      n = n.closest('[data-feedback-ignore]').parentElement;
    }
    return n && n !== document.documentElement && n !== document.body ? n : null;
  };

  const placeBox = (node) => {
    if (!node) {
      box.style.display = 'none';
      return;
    }
    const r = node.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${r.x}px`;
    box.style.top = `${r.y}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  };

  layer.addEventListener('mousemove', (e) => placeBox(hitAt(e.clientX, e.clientY)));
  layer.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const node = hitAt(e.clientX, e.clientY);
    stopFeedbackPick();
    const seed = { comment: feedbackDraft.comment, includeScreenshot: feedbackDraft.includeScreenshot !== false };
    if (!node) {
      openFeedbackSheet({ ...seed, target: feedbackDraft.target });
      return;
    }
    const r = node.getBoundingClientRect();
    openFeedbackSheet({
      ...seed,
      target: { label: feedbackPickLabel(node), rect: { x: r.x, y: r.y, w: r.width, h: r.height } },
    });
  });
}

/** Footer shared by the board sidebar and the Settings sidebar so both look identical. */
function panelFootHTML(active = '', { account = true } = {}) {
  const settingsActive = active === 'settings';
  const u = state.update;
  const showUpdate = Boolean(u?.enabled);
  const tip = updateHoverTip(u);
  const tipAttr = esc(tip);
  const aria = esc(tip.replace(/\n/g, ' — '));
  const status = updateStatusClass(u);
  const checking = u?.status === 'checking';
  const downloading = u?.status === 'downloading';
  const icon = downloading
    ? updateRingHTML(u)
    : iconHTML(updateActionIcon(u), checking ? 'spin' : '');
  const updateBtn = showUpdate
    ? `<button class="foot-update ${esc(status)}" type="button" data-update-act title="${tipAttr}" aria-label="${aria}">
        ${icon}${updateNotifyDot(u)}
      </button>`
    : '';
  return `<div class="panel-foot">
    ${account ? accountBtnHTML() : ''}
    <div class="foot-tools">
      ${updateBtn}
      <button class="iconbtn${settingsActive ? ' active' : ''}" type="button" data-settings title="Settings ${MOD}," aria-label="Settings"${settingsActive ? ' aria-pressed="true"' : ''}>${iconHTML('gear-six')}</button>
      <button class="iconbtn" type="button" data-feedback title="Feedback" aria-label="Feedback">${iconHTML('pencil-simple')}</button>
    </div>
  </div>`;
}

/** Signed in, but Vault & skills need a retry. The footer dot and the Account page's warning row both use this. */
const teamNeedsAttention = (st) => Boolean(st?.signedIn && st.phase !== 'loaded' && st.phase !== 'loading'
  && (st.active === true || st.phase === 'error'));

/** Footer account row: a crossed-out user and "Sign in" when signed out, the account's avatar and name when signed in. */
function accountBtnHTML() {
  const st = state.team.status;
  const open = Boolean(document.querySelector('.account-menu'));
  const cls = `foot-account${open ? ' active' : ''}`;
  const aria = `aria-haspopup="menu" aria-expanded="${open}"`;
  const name = (text) => `<span class="foot-account-name">${esc(text)}</span>`;
  if (!st) return `<button class="${cls}" type="button" data-account title="Account" ${aria}><span class="foot-account-mark">${iconHTML('user')}</span>${name('Account')}</button>`;
  if (!st.signedIn) {
    return `<button class="${cls} signed-out" type="button" data-account title="Sign in" aria-label="Sign in"><span class="foot-account-mark">${iconHTML('user')}<span class="account-x">${iconHTML('x')}</span></span>${name('Sign in')}</button>`;
  }
  const email = st.email || '';
  const dot = teamNeedsAttention(st) ? '<span class="account-dot"></span>' : '';
  return `<button class="${cls}" type="button" data-account title="${esc(email)}" aria-label="Account, signed in" ${aria}><span class="foot-account-mark">${accountAvatarHTML(st, 20)}${dot}</span>${name(accountDisplayName(email))}</button>`;
}

/** "jane.doe@…" reads as "Jane Doe": the account stores no name, so the email's local part stands in. */
const accountDisplayName = (email) => (email.split('@')[0] || 'Account')
  .split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'Account';

/** Gravatar face over the email's initial; follows the Privacy → Gravatar switch. */
function accountAvatarHTML(st, size) {
  const email = st.email || '';
  return whoMarkHTML({ author: email.split('@')[0] || email, email, avatarHash: st.avatarHash }, { gravatar: state.prefs.gravatar !== false, size });
}

/** Swap the footer account button when the account or the Gravatar switch changes, without repainting the board. */
function paintAccountBtn() {
  const btn = el.panel?.querySelector('[data-account]');
  if (!btn) return;
  const html = accountBtnHTML();
  if (btn.dataset.html === html) return; // unchanged: keep the loaded avatar image
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const next = tpl.content.firstElementChild;
  next.dataset.html = html;
  btn.replaceWith(next);
  bindAccountBtn(next);
}

function bindAccountBtn(btn) {
  if (!btn) return;
  dropBrokenAvatars(btn);
  // Keep the outside-click handler from closing the menu, so this click can toggle it instead.
  btn.addEventListener('mousedown', (e) => { if (document.querySelector('.account-menu')) e.stopPropagation(); });
  btn.addEventListener('click', () => toggleAccountMenu(btn));
}

async function toggleAccountMenu(btn) {
  const openMenu = document.querySelector('.account-menu');
  if (openMenu) { openMenu.remove(); return; }
  if (!state.team.status) {
    try { state.team.status = await invoke('team.status'); } catch { return; }
    paintAccountBtn();
    btn = el.panel.querySelector('[data-account]') || btn;
  }
  if (!state.team.status?.signedIn) { openTeamSignIn(); return; }
  openAccountMenu(btn);
}

/** Account menu above the footer button: who is signed in, account shortcuts, sign out. The board stays put. */
function openAccountMenu(btn) {
  const st = state.team.status;
  const r = btn.getBoundingClientRect();
  const { menu, add, addSep } = ctxMenuAt(r.left, r.top);
  menu.classList.add('account-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `Signed in as ${st.email || 'Plenum account'}`);
  const warn = teamNeedsAttention(st);
  const line = st.offline ? ['warn', 'Offline']
    : st.phase === 'loading' ? ['', 'Checking…']
      : warn ? ['warn', 'Vault & skills not loaded'] : null;
  // Signed in goes without saying here: show the plan instead.
  const plan = st.active
    ? `<span class="account-plan">${iconHTML('user')}Pro</span>`
    : `<span class="account-plan">${iconHTML('user-circle-dashed')}Free</span>`;
  const head = document.createElement('div');
  head.className = 'account-menu-head';
  head.setAttribute('aria-hidden', 'true');
  head.innerHTML = `${accountAvatarHTML(st, 32)}<span class="account-menu-who"><span class="account-menu-email">${esc(st.email || 'Plenum account')}</span>${line ? `<span class="status ${line[0]}"><i></i>${esc(line[1])}</span>` : plan}</span>`;
  dropBrokenAvatars(head);
  menu.appendChild(head);
  addSep();
  if (warn) {
    add('Retry', () => retryTeam(), { icon: 'arrows-clockwise' });
    addSep();
  }
  if (st.phase === 'loaded') {
    add('Vault', () => openSettings('vault'), { icon: 'lock-key' });
    add('Skills', () => openSettings('skills'), { icon: 'sparkle' });
  }
  if (accountConventions()) add('Conventions', () => openSettings('conventions'), { icon: 'sliders-horizontal' });
  addSep();
  if (st.active === false) {
    add('Upgrade to Pro', () => invoke('team.openUpgrade').catch(() => toast('Could not open the browser', 'error')), { icon: 'arrow-square-out' });
  }
  add('Account settings…', () => openSettings('account'), { icon: 'gear-six' });
  addSep();
  add('Sign out…', () => signOutFromMenu());
  const items = [...menu.querySelectorAll('button')];
  items.forEach((b) => b.setAttribute('role', 'menuitem'));
  // Every close path (item click, outside click, Esc, dismissCtxMenus) ends in remove(): sync the button there.
  const remove = menu.remove.bind(menu);
  menu.remove = () => {
    if (!menu.isConnected) return; // a stale outside-click listener must not repaint the button mid-click
    remove();
    paintAccountBtn();
  };
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      menu.remove();
      el.panel.querySelector('[data-account]')?.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      items[(i + step + items.length) % items.length]?.focus();
    }
  });
  attachCtxMenu(menu);
  placeCtxMenu(menu, r.left, r.top - menu.offsetHeight - 6);
  paintAccountBtn();
  items[0]?.focus();
}

async function retryTeam() {
  try { state.team.status = await invoke('team.start'); } catch { return; }
  paintAccountBtn();
}

/** Ask before signing out. Settings and the account menu both go through this. */
async function confirmTeamSignOut() {
  const ok = await confirmSheet({
    title: 'Sign out of Plenum?',
    body: teamLoaded() ? 'Conventions, secrets and skills already on this Mac stay. Sync stops.' : 'Conventions stop applying on this Mac until you sign in again.',
    confirm: 'Sign out',
  });
  if (ok) clearTeamPanelState();
  return ok;
}

async function signOutFromMenu() {
  if (!(await confirmTeamSignOut())) return;
  try { state.team.status = await invoke('team.signOut'); } catch { return; }
  paintAccountBtn();
  toast('Signed out', 'ok');
}

/** Ask before quitting — lanes and their services stop when Plenum closes. */
function confirmCloseAndUpdate() {
  const v = updateTargetVersion();
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="upd-title">
      <div class="eyebrow">${iconHTML('arrows-clockwise', 'sm')}Update ready</div>
      <h1 id="upd-title">Close Plenum and update${v ? ` to ${esc(v)}` : ''}?</h1>
      <p>Plenum will close and reopen by itself on the new version. Anything running in your lanes (dev servers, services) stops when it closes.</p>
      ${updateNotesHTML()}
      <div class="row-end">
        <button class="btn" type="button" data-close>Not now</button>
        <button class="btn primary" type="submit">Close &amp; update</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    closeSheet();
    runUpdateAct(true);
  });
  form.querySelector('[type=submit]').focus();
}

async function runUpdateAct(confirmed = false) {
  try {
    const prev = state.update;
    if (prev?.status === 'downloaded' && !confirmed) return confirmCloseAndUpdate();
    if (prev?.status === 'downloaded') toast('Closing Plenum to finish the update — it will reopen on its own.', 'ok');
    const next = await invoke('app.update.act');
    if (next) applyUpdateState(next);
    // Sticky available/ready come from applyUpdateState; only surface errors / odd messages here.
    if (next?.message && next.message !== prev?.message) {
      const kind = next.status === 'downloaded' || next.status === 'available' || next.status === 'error'
        ? 'bad'
        : '';
      toast(next.message, kind);
    }
  } catch { /* toasted */ }
}

function bindUpdateAct(root) {
  root.querySelectorAll('[data-update-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      runUpdateAct();
    });
  });
}

let feedbackPreviewPng = null;

function setFeedbackRedact(on) {
  document.documentElement.classList.toggle('feedback-redact', !!on);
}

async function captureFeedbackPreview(target) {
  const sheet = el.sheetLayer;
  const sheetOpen = sheet.classList.contains('open');
  const prevVis = sheet.style.visibility;
  const host = document.querySelector('.window.app') || document.body;
  // Paint redact under the open sheet scrim when possible (user still sees the modal).
  setFeedbackRedact(true);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  if (sheetOpen) sheet.style.visibility = 'hidden';
  // One paint of the redacted board is required for capturePage.
  await new Promise((r) => requestAnimationFrame(r));
  try {
    const { pngBase64 } = await invoke('feedback.capture', { target: target || null });
    feedbackPreviewPng = pngBase64;
    return pngBase64;
  } finally {
    // Opaque cover while tearing down redact so the board doesn't "un-skeleton" in view.
    const cover = document.createElement('div');
    cover.className = 'feedback-capture-cover';
    cover.setAttribute('data-feedback-ignore', '');
    host.appendChild(cover);
    setFeedbackRedact(false);
    if (sheetOpen) sheet.style.visibility = prevVis;
    requestAnimationFrame(() => cover.remove());
  }
}

async function openFeedbackSheet(seed = {}) {
  const target = seed.target || null;
  const comment = seed.comment ?? '';
  const includeScreenshot = seed.includeScreenshot !== false;
  const chip = target?.label
    ? `<span class="feedback-target-chip">${esc(target.label)}</span>`
    : `<span class="feedback-target-chip muted">No element selected</span>`;
  const previewSrc = includeScreenshot ? (seed.pngBase64 || feedbackPreviewPng) : null;
  // Set when gh was signed in but failed; this sheet stays on the browser path.
  let ghFailed = !!seed.ghFailed;
  const previewBlock = includeScreenshot
    ? `<div class="feedback-preview">
        <span>Screenshot</span>
        <figure>
          ${previewSrc
            ? `<img alt="Blurred window preview" src="data:image/png;base64,${previewSrc}" />`
            : '<div class="feedback-preview-pending">Grabbing a blurred preview…</div>'}
          <figcaption>Branch names and faces are blanked. Say what was on screen if it matters.</figcaption>
        </figure>
      </div>`
    : '';
  openSheet(`
    <form class="modal feedback-modal" role="dialog" aria-labelledby="feedback-title" data-feedback-ignore>
      <div class="eyebrow">${iconHTML('pencil-simple', 'sm')}Feedback</div>
      <h1 id="feedback-title">What’s broken?</h1>
      <label class="field">Comment<textarea name="comment" rows="6" required autofocus placeholder="What happened?">${esc(comment)}</textarea></label>
      <div class="field">
        <span>Target</span>
        <div class="feedback-target-row">
          ${chip}
          <button class="btn" type="button" data-pick>Point at UI</button>
          ${target ? '<button class="btn" type="button" data-clear-target>Clear</button>' : ''}
        </div>
      </div>
      <div class="feedback-shot">
        <label class="feedback-credit-row">
          <input type="checkbox" name="includeScreenshot" ${includeScreenshot ? 'checked' : ''} />
          <span><strong>Include screenshot</strong>. Redacted preview of this window.</span>
        </label>
      </div>
      ${previewBlock}
      <p class="feedback-credit-hint" data-feedback-path-note></p>
      <p class="feedback-warn">${iconHTML('warning-circle', 'sm')}<span>Becomes a public GitHub issue on <code>SigurdVilstrup/plenum</code>. Plenum has no server of its own.</span></p>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel <kbd>esc</kbd></button>
        <button class="btn primary" type="submit" data-feedback-send></button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const form = el.sheetLayer.querySelector('form');
  const ta = form.querySelector('[name=comment]');
  const pathNoteEl = form.querySelector('[data-feedback-path-note]');
  const shotToggle = form.querySelector('[name=includeScreenshot]');
  const sendBtn = form.querySelector('[data-feedback-send]');
  const wantsScreenshot = () => !!shotToggle?.checked;
  const viaGh = () => feedbackGh.signedIn && !ghFailed;

  const paintSendLabel = () => {
    const kbd = document.createElement('kbd');
    kbd.textContent = `${MOD}↩`;
    sendBtn.replaceChildren(document.createTextNode(viaGh() ? 'Send feedback ' : 'Open on GitHub '), kbd);
  };

  const renderMeta = () => {
    if (!form.isConnected || mySeq !== sheetSeq) return;
    const shot = wantsScreenshot();
    form.dataset.via = viaGh() ? 'gh' : 'browser';
    pathNoteEl.innerHTML = viaGh()
      ? `Posts as ${feedbackGh.login ? `<strong>@${esc(feedbackGh.login)}</strong>` : 'you'} with your GitHub CLI (<code>gh</code>).${shot ? ' Finder then shows the screenshot so you can add it to the issue.' : ''}`
      : `Opens a prefilled issue in your browser. Needs a GitHub account. Nothing is sent until you submit it there.${shot ? ' Finder shows the screenshot; drag it into the issue.' : ''}`;
    paintSendLabel();
  };
  renderMeta();

  const ghPromise = invoke('feedback.ghStatus').catch(() => ({ signedIn: false, login: '' })).then((gh) => {
    feedbackGh = gh;
    renderMeta();
  });

  const focusComment = () => {
    if (!form.isConnected) return;
    ta.focus();
    if (ta.value) ta.setSelectionRange(ta.value.length, ta.value.length);
  };

  const setSendBusy = (on) => {
    sendBtn.classList.toggle('busy', on);
    sendBtn.setAttribute('aria-busy', on ? 'true' : 'false');
    form.querySelectorAll('button, textarea, input').forEach((node) => { node.disabled = on; });
  };

  const refreshPreview = async () => {
    if (!wantsScreenshot()) return;
    try {
      const b64 = await captureFeedbackPreview(target);
      const fig = form.querySelector('.feedback-preview figure');
      if (!fig || !form.isConnected) return;
      fig.querySelector('img, .feedback-preview-pending')?.remove();
      const img = document.createElement('img');
      img.alt = 'Redacted window preview';
      img.src = `data:image/png;base64,${b64}`;
      fig.insertBefore(img, fig.querySelector('figcaption'));
    } catch (e) {
      const pending = form.querySelector('.feedback-preview-pending');
      if (pending) pending.textContent = e.message || 'Couldn’t capture preview';
    } finally {
      // Capture hides the sheet; put focus back in the comment (#144).
      focusComment();
    }
  };
  if (includeScreenshot) {
    if (!previewSrc) refreshPreview();
    else feedbackPreviewPng = previewSrc;
  }

  const draftFromForm = () => ({
    comment: ta.value,
    target,
    includeScreenshot: wantsScreenshot(),
    pngBase64: wantsScreenshot() ? feedbackPreviewPng : null,
    ghFailed,
  });

  const done = (res) => {
    feedbackPreviewPng = null;
    closeSheet();
    stopFeedbackPick();
    const shot = res.screenshot ? ' Finder shows the screenshot if you want to add it.' : '';
    if (res.via === 'gh') {
      const link = { url: res.issueUrl, label: res.issueNumber != null ? `#${res.issueNumber}` : 'Open issue' };
      toast('Opened as a public GitHub issue. Thanks.', 'ok', { link, detail: shot.trim() || undefined });
    } else {
      toast('Finish the issue in your browser. Thanks.', 'ok', { detail: shot.trim() || undefined });
    }
  };

  const send = async () => {
    if (sendBtn.disabled) return;
    const text = ta.value.trim();
    if (!text) {
      ta.focus();
      return;
    }
    setSendBusy(true);
    await ghPromise;
    if (!form.isConnected || mySeq !== sheetSeq) return;
    const omitScreenshot = !wantsScreenshot();
    let dir;
    try {
      let pngBase64 = null;
      if (!omitScreenshot) pngBase64 = feedbackPreviewPng || await captureFeedbackPreview(target);
      ({ dir } = await invoke('feedback.save', {
        comment: text,
        target,
        omitScreenshot,
        ...(omitScreenshot ? {} : { pngBase64 }),
      }));
    } catch {
      setSendBusy(false); // invoke toasted
      if (!form.isConnected) openFeedbackSheet({ ...draftFromForm(), comment: text });
      return;
    }
    if (viaGh()) {
      try {
        done(await api.invoke('feedback.sendViaGh', dir));
        return;
      } catch (e) {
        // Usually an expired gh login. Keep the draft and switch this sheet to the browser path.
        ghFailed = true;
        setSendBusy(false);
        renderMeta();
        toast('gh couldn’t file the issue. You can open it on GitHub instead.', 'bad', { detail: cleanIpcError(e) || null });
        return;
      }
    }
    try {
      done(await invoke('feedback.openInBrowser', dir));
    } catch {
      setSendBusy(false); // invoke toasted
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  bindCommitChord(ta, send);
  shotToggle?.addEventListener('change', () => {
    const on = wantsScreenshot();
    // Rebuild so preview is hidden when off (no empty box).
    openFeedbackSheet({
      ...draftFromForm(),
      includeScreenshot: on,
      pngBase64: on ? feedbackPreviewPng : null,
    });
  });
  form.querySelector('[data-pick]')?.addEventListener('click', () => {
    feedbackDraft = draftFromForm();
    feedbackPreviewPng = null;
    closeSheet();
    startFeedbackPick();
  });
  form.querySelector('[data-clear-target]')?.addEventListener('click', () => {
    feedbackPreviewPng = null;
    openFeedbackSheet({
      ...draftFromForm(),
      target: null,
    });
  });
  focusComment();
}



async function openStashPopSheet(lane) {
  const list = state.board?.stashes?.length
    ? state.board.stashes
    : Array.from({ length: state.board?.stashCount || 0 }, (_, i) => ({ ref: `stash@{${i}}`, age: '', subject: '' }));
  if (!list.length) {
    openSheet(`
      <form class="modal" role="dialog" aria-labelledby="stash-empty-title">
        <div class="eyebrow">${iconHTML('stack', 'sm')}Stash</div>
        <h1 id="stash-empty-title">No stashes in this repo</h1>
        <p>Stash uncommitted work from the toolbar when the tree is dirty. Entries show up here for Pop, Apply, Drop, and Clear.</p>
        <div class="row-end">
          <button class="btn" type="button" data-close>Close</button>
          ${lane?.dirty ? '<button class="btn primary" type="button" data-stash-now>Stash now</button>' : ''}
        </div>
      </form>`);
    el.sheetLayer.querySelector('[data-stash-now]')?.addEventListener('click', () => {
      closeSheet();
      handleAction('stash', lane);
    });
    return;
  }
  let selected = list[0].ref;
  const renderFiles = (files) => files.length
    ? `<ul class="stash-files">${files.map((f) => `<li><span class="mono">${esc(f.code)}</span> ${esc(f.path)}</li>`).join('')}</ul>`
    : '<p class="lede">No file list for this stash.</p>';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="stash-sheet-title">
      <div class="eyebrow">${iconHTML('stack', 'sm')}Stash</div>
      <h1 id="stash-sheet-title">Pop or apply onto ${esc(lane.name)}</h1>
      <p>Pop removes the entry. Apply keeps it. Drop confirms on the selected row.</p>
      <div class="list" data-stash-list>
        ${list.map((s, i) => `
          <label class="list-row compact choice" data-stash-row="${esc(s.ref)}">
            <input type="radio" name="stash" value="${esc(s.ref)}"${i === 0 ? ' checked' : ''} />
            <div class="name"><span class="mono">${esc(s.ref)}</span>${s.age ? ` · ${esc(s.age)}` : ''}<small>${esc(s.subject || '')}</small></div>
            <button class="btn" type="button" data-stash-drop="${esc(s.ref)}">Drop</button>
          </label>`).join('')}
      </div>
      <div class="group-head">Files in stash</div>
      <div data-stash-files class="stash-files-pane is-loading" aria-busy="true">
        <p class="lede"><i class="btn-spin" aria-hidden="true"></i> Loading files…</p>
      </div>
      <label class="check" data-clear-unlock>
        <input type="checkbox" name="clearAck" /> I get it. Clear every stash in this repo.
      </label>
      <div class="row-end">
        <button class="btn danger" type="button" data-stash-clear disabled>Clear…</button>
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn" type="button" data-stash-apply>Apply</button>
        <button class="btn primary" type="submit" data-stash-pop-submit>${iconHTML('stack', 'sm')}Pop selected</button>
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  const filesEl = modal.querySelector('[data-stash-files]');
  const submitBtn = modal.querySelector('[data-stash-pop-submit]');
  const applyBtn = modal.querySelector('[data-stash-apply]');
  const clearBtn = modal.querySelector('[data-stash-clear]');
  const setBusy = (on) => {
    [submitBtn, applyBtn, clearBtn].forEach((b) => {
      if (!b) return;
      b.classList.toggle('busy', on && b === submitBtn);
      b.disabled = on || (b === clearBtn && !modal.querySelector('[name=clearAck]')?.checked);
    });
    modal.querySelectorAll('input[name=stash], [data-close], [data-stash-drop]').forEach((n) => { n.disabled = on; });
  };
  const loadPreview = async (ref) => {
    filesEl.classList.add('is-loading');
    filesEl.setAttribute('aria-busy', 'true');
    filesEl.innerHTML = '<p class="lede"><i class="btn-spin" aria-hidden="true"></i> Loading files…</p>';
    try {
      const data = await invoke('lane.stashShow', ...pin(ref));
      filesEl.classList.remove('is-loading');
      filesEl.removeAttribute('aria-busy');
      filesEl.innerHTML = renderFiles(data.files || []);
    } catch (e) {
      filesEl.classList.remove('is-loading');
      filesEl.removeAttribute('aria-busy');
      filesEl.innerHTML = `<p class="lede">${esc(e.message || 'Couldn’t load stash')}</p>`;
    }
  };
  const runStashOp = async (channel, act, okMsg) => {
    const tabId = beginOp(act);
    if (!tabId) { toast('Wait for the current operation to finish'); return; }
    const root = state.board?.root;
    setBusy(true);
    try {
      await drainWipBeforeOp(tabId, lane.index);
      const board = await invoke(channel, ...pin(lane.index, selected));
      if (board?.conflict) {
        closeSheet();
        state.conflictRoot = board.conflictRoot || null;
        openConflictSheet(lane, board);
        return;
      }
      closeSheet();
      if (settleBoard(tabId, root, board)) toast(okMsg, 'ok');
    } catch { /* toasted */ }
    finally {
      endOp(tabId, act);
      if (modal.isConnected) setBusy(false);
    }
  };
  loadPreview(selected);
  modal.querySelectorAll('input[name=stash]').forEach((input) => {
    input.addEventListener('change', () => {
      selected = input.value;
      loadPreview(selected);
    });
  });
  modal.querySelector('[name=clearAck]')?.addEventListener('change', (e) => {
    clearBtn.disabled = !e.target.checked;
  });
  modal.querySelectorAll('[data-stash-drop]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ref = btn.dataset.stashDrop;
      openSheet(`
        <form class="modal" role="dialog" aria-labelledby="stash-drop-title">
          <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Drop stash</div>
          <h1 id="stash-drop-title">Drop ${esc(ref)}?</h1>
          <p>Removes this stash entry. This cannot be undone.</p>
          <label class="check"><input type="checkbox" name="ack" /> I get it. Drop ${esc(ref)}.</label>
          <div class="row-end">
            <button class="btn" type="button" data-close>Cancel</button>
            <button class="btn danger" type="submit" disabled data-drop-submit>Drop</button>
          </div>
        </form>`);
      const df = el.sheetLayer.querySelector('form');
      const submit = df.querySelector('[data-drop-submit]');
      df.querySelector('[name=ack]')?.addEventListener('change', (ev) => { submit.disabled = !ev.target.checked; });
      df.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (!df.querySelector('[name=ack]')?.checked) return;
        closeSheet();
        selected = ref;
        await runStashOp('lane.stashDrop', 'stashDrop', `Dropped ${ref}`);
      });
    });
  });
  applyBtn?.addEventListener('click', async (e) => {
    e.preventDefault();
    await runStashOp('lane.stashApply', 'stashApply', `Applied ${selected} (kept)`);
  });
  clearBtn?.addEventListener('click', async (e) => {
    e.preventDefault();
    if (!modal.querySelector('[name=clearAck]')?.checked) return;
    const tabId = beginOp('stashClear');
    if (!tabId) { toast('Wait for the current operation to finish'); return; }
    const root = state.board?.root;
    setBusy(true);
    try {
      await drainWipBeforeOp(tabId, lane.index);
      const board = await invoke('lane.stashClear', ...pin(lane.index));
      closeSheet();
      if (settleBoard(tabId, root, board)) toast('Cleared all stashes', 'ok');
    } catch { /* toasted */ }
    finally {
      endOp(tabId, 'stashClear');
      if (modal.isConnected) setBusy(false);
    }
  });
  modal.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitBtn.disabled) return;
    await runStashOp('lane.stashPop', 'stashPop', `Popped ${selected} onto ${lane.name}`);
  });
}

function branchByName(name, tipSha = '') {
  const branches = state.board?.branches || [];
  const exact = branches.find((b) => b.name === name);
  if (exact) return exact;
  const raw = String(name || '');
  if (raw.startsWith('origin/')) {
    const short = raw.slice('origin/'.length);
    const local = branches.find((b) => !b.remote && b.short === short);
    if (local?.hasRemote || tipSha) {
      const team = state.board?.teamBranch || '';
      return {
        name: raw,
        short,
        remote: true,
        head: String(tipSha || '').trim(),
        upstream: '',
        upstreamAhead: 0,
        upstreamBehind: 0,
        hasLane: false,
        laneIndex: null,
        isPrimary: false,
        isTeam: Boolean(team && short === team) || Boolean(local?.isTeam),
        hasRemote: true,
        ahead: 0,
        behind: 0,
      };
    }
  }
  return branches.find((b) => b.short === name);
}

function dismissCtxMenus() {
  document.querySelector('.ctx-menu')?.remove();
  closeSelectMenus();
}

async function updateBranchRow(name) {
  if (state.loudRefreshByTab.has(state.store.activeId)) return;
  const br = branchByName(name);
  if (!br) return;
  const tabId = beginOp('branch-update', br.short || br.name);
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const board = await invoke('branch.update', ...pin({ branch: br.name }));
    if (settleBoard(tabId, root, board)) {
      toast(
        br.remote ? `Fetched ${br.name}` : `Pulled ${br.short || br.name}`,
        'ok',
        { detail: br.remote ? 'Updated remote-tracking tip' : 'Fast-forward from origin' },
      );
    }
  } catch { /* toasted */ }
  finally { endOp(tabId, 'branch-update'); }
}

async function pushBranchRow(name, { force } = {}) {
  if (state.loudRefreshByTab.has(state.store.activeId)) return;
  const br = branchByName(name);
  if (!br || br.remote) return;
  const tabId = beginOp('branch-push', br.short || br.name);
  if (!tabId) return;
  const root = state.board?.root;
  try {
    const payload = force ? { branch: br.name, force } : { branch: br.name };
    const board = await invoke('branch.push', ...pin(payload));
    if (settleBoard(tabId, root, board)) {
      const tip = br.short || br.name;
      closePushChoice();
      toast(
        force === 'force' ? `Force-pushed ${tip}`
          : force === 'lease' ? `Force-pushed ${tip}`
            : `Pushed ${tip}`,
        'ok',
        {
          detail: force === 'force'
            ? `Overwrote origin/${tip}`
            : force === 'lease'
              ? `origin/${tip} · with lease`
              : `to origin/${tip}`,
        },
      );
    }
  } catch (e) {
    if (!force && isPushRejected(e)) openPushChoice({ kind: 'branch', branch: br, reason: 'rejected' });
    else if (force === 'lease' && isForceLeaseRejected(e)) openPushChoice({ kind: 'branch', branch: br, reason: 'lease-failed' });
    else if (force) toast(humanForcePushError(e), 'bad');
  } finally { endOp(tabId, 'branch-push'); }
}

async function checkoutBranchRow(name) {
  if (state.loudRefreshByTab.has(state.store.activeId)) return;
  const br = branchByName(name);
  if (!br) return;
  // Already checked out somewhere → select that worktree (no second checkout).
  if (br.hasLane) {
    setSelectedLane(br.laneIndex, { reveal: true });
    paint({ laneSwitch: true });
    const holder = laneByIndex(br.laneIndex);
    toast(holder?.isPrimary ? `Selected primary (${br.short || br.name})` : `Selected lane ${holder?.name || br.short || br.name}`, 'ok');
    return;
  }
  // Switch the selected worktree onto this tip — including Protected/primary.
  // Open as lane stays a separate verb (right-click / Worktrees).
  const lane = laneByIndex(state.selectedLane) || state.board?.lanes?.[0];
  if (!lane) return;
  const tabId = beginOp('checkout', br.short || br.name);
  if (!tabId) return;
  const root = state.board?.root;
  const prev = lane.branch;
  const wasDirty = Boolean(lane.dirty);
  const stashBefore = state.board?.stashCount || 0;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    const board = await invoke('branch.checkout', ...pin({ branch: br.name, laneIndex: lane.index }));
    if (board?.conflict) {
      if (state.store.activeId === tabId) {
        state.conflictRoot = board.conflictRoot || null;
        openConflictSheet(lane, board);
      }
      return;
    }
    if (prev && prev !== br.name) {
      pushUndo(`switch to ${br.short || br.name}`, tabId, () => invoke('branch.checkout', ...pin({ branch: prev, laneIndex: lane.index })), { selectLane: lane.index });
    }
    if (settleBoard(tabId, root, board, { selectLane: lane.index })) {
      const tip = br.short || br.name;
      const where = lane.isPrimary ? '' : ` in ${lane.name}`;
      const stashKept = wasDirty && (board.stashCount || 0) > stashBefore;
      const note = wasDirty
        ? (stashKept ? ' · uncommitted kept in stash' : ' · uncommitted restored')
        : '';
      toast(`Checked out ${tip}${where}${note}`, 'ok', { undo: Boolean(prev && prev !== br.name) });
    }
  } catch { /* toasted */ }
  finally { endOp(tabId, 'checkout'); }
}

/** anchor: the button that opened the menu. Clicking it again closes the menu instead of reopening it. */
function attachCtxMenu(menu, anchor) {
  while (menu.lastElementChild?.classList.contains('ctx-sep')) {
    menu.lastElementChild.remove();
  }
  if (!menu.childElementCount) return;
  document.body.appendChild(menu);
  const x = Number.parseFloat(menu.style.left) || 0;
  const y = Number.parseFloat(menu.style.top) || 0;
  placeCtxMenu(menu, x, y);
  const off = (ev) => {
    if (!menu.contains(ev.target)) {
      menu.remove();
      document.removeEventListener('mousedown', off);
      if (anchor?.contains(ev.target)) {
        document.addEventListener('click', (e) => { if (anchor.contains(e.target)) e.stopPropagation(); }, { capture: true, once: true });
      }
    }
  };
  setTimeout(() => document.addEventListener('mousedown', off), 0);
}

function ctxMenuAt(x, y) {
  dismissCtxMenus();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  // Overload: add(label, run, danger?) or add(label, run, { icon, danger })
  const add = (label, run, dangerOrOpts = false) => {
    let danger = false;
    let iconName = '';
    if (dangerOrOpts && typeof dangerOrOpts === 'object') {
      danger = Boolean(dangerOrOpts.danger);
      iconName = dangerOrOpts.icon || '';
    } else {
      danger = Boolean(dangerOrOpts);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    if (danger) btn.className = 'danger';
    if (dangerOrOpts?.disabled) btn.disabled = true;
    if (iconName) btn.appendChild(icon(iconName));
    else {
      const slot = document.createElement('span');
      slot.className = 'ctx-icon-slot';
      slot.setAttribute('aria-hidden', 'true');
      btn.appendChild(slot);
    }
    const text = document.createElement('span');
    text.className = 'ctx-label';
    text.textContent = label;
    btn.appendChild(text);
    btn.addEventListener('click', () => {
      menu.remove();
      run();
    });
    menu.appendChild(btn);
  };
  const addSep = () => {
    if (!menu.childElementCount) return;
    if (menu.lastElementChild?.classList.contains('ctx-sep')) return;
    const sep = document.createElement('div');
    sep.className = 'ctx-sep';
    sep.setAttribute('role', 'separator');
    menu.appendChild(sep);
  };
  return { menu, add, addSep };
}

function openLaneCtxMenu(x, y, lane) {
  if (!lane) return;
  const { menu, add, addSep } = ctxMenuAt(x, y);
  // nav
  if (lane.index !== state.selectedLane) {
    add('Select', () => {
      setSelectedLane(lane.index, { reveal: true });
      paint();
    }, { icon: 'check-circle' });
  }
  if (lane.operation) {
    add(`Resolve ${lane.operation}…`, () => handleAction('conflicts', lane), { icon: 'warning-circle' });
    addSep();
  }
  add(REVEAL_LABEL, () => handleAction('reveal', lane), { icon: 'folder-simple' });
  add(`Open in ${editorName()}`, () => handleAction('editor', lane), { icon: editorIcon() });
  add('Copy path', () => copyText(lane.path, 'path'), { icon: 'files' });
  if (lane.branch) add('Copy branch name', () => copyText(lane.branch, 'branch name'), { icon: 'git-branch' });
  // sync
  addSep();
  add('Pull from remote', () => handleAction('pull', lane), { icon: 'cloud-arrow-down' });
  if (lane.branch && !lane.detached) {
    add(lane.autoPull ? 'Turn off auto-pull' : 'Turn on auto-pull', () => toggleAutoPull(lane, !lane.autoPull), { icon: 'cloud-arrow-down' });
  }
  if (!lane.isPrimary && lane.branch && !lane.onTeamBranch) {
    add(lane.longLived ? 'Mark as feature lane' : 'Mark as long-lived', () => toggleLongLived(lane, !lane.longLived), { icon: 'calendar-check' });
  }
  if (canFollow(lane)) {
    const team = state.board?.teamBranch || 'main';
    add(lane.follow ? `Stop following ${team}` : `Follow ${team}`, () => toggleFollow(lane, !lane.follow), { icon: 'arrows-clockwise' });
    if (Number(lane.behind) > 0) add(`Pull ${team}…`, () => pullTeamNow(lane), { icon: 'git-merge' });
  }
  {
    const tip = laneBranchTip(lane);
    const canPush = tip ? branchHasPush(tip) : Boolean(lane.unpushed);
    if (canPush) add(`Push to ${pushRemoteName(tip)}`, () => handleAction('push', lane), { icon: 'arrow-up' });
  }
  if (!lane.isPrimary) {
    add('Force push', () => pushLaneTip(lane, { force: forcePushModePref() }), { icon: 'warning-circle' });
  }
  addSep();
  add('Terminal', () => handleAction('logs', lane), { icon: 'terminal-window' });
  // run
  if (lane.runnable && (lane.prepared !== false || lane.isPrimary)) {
    if (lane.running) add('Stop', () => handleAction('down', lane), { icon: 'stop' });
    else add('Start', () => handleAction('up', lane), { icon: 'play' });
    if (laneHasResources(lane)) add('Resources…', () => handleAction('resources', lane), { icon: 'sliders-horizontal' });
  }
  if (!lane.isPrimary) {
    if (lane.prepared === false) {
      addSep();
      if (lane.runnable || state.board?.hasManifest) {
        add('Open as lane…', () => handleAction('openAsLane', lane), { icon: 'play' });
        add('Repair', () => handleAction('repair', lane), { icon: 'gear-six' });
      } else {
        add('Lane setup…', () => openLaneSetup(), { icon: 'gear-six' });
      }
    }
    if (lane.ahead && !lane.dirty) {
      addSep();
      add('Finish…', () => handleAction('finish', lane), { icon: 'git-merge' });
    }
    addSep();
    add('Rebase onto…', () => openRebaseOntoSheet(lane), { icon: 'arrow-counter-clockwise' });
    add(`Remove ${removeNounFor(lane)}…`, () => handleAction('remove', lane), { icon: 'x', danger: true });
  }
  attachCtxMenu(menu);
}

function openBranchCtxMenu(x, y, name, opts = {}) {
  if (state.loudRefreshByTab.has(state.store.activeId)) return;
  const br = branchByName(name, opts.tipSha || '');
  if (!br) return;
  const lane = laneByIndex(state.selectedLane);
  const bisecting = boardBisecting();
  const canRename = !br.remote && !br.isTeam && !br.isPrimary;
  const canDelete = !br.isTeam && !br.isPrimary && !(br.hasLane && br.laneIndex === 0);
  const originUrl = state.board?.origin?.url || '';
  const tipSha = String(opts.tipSha || br.head || '').trim();
  const fromGraph = Boolean(opts.fromGraph && tipSha);
  const { menu, add, addSep } = ctxMenuAt(x, y);
  if (br.operation && br.hasLane) {
    const holder = laneByIndex(br.laneIndex);
    if (holder) {
      add(`Resolve ${br.operation}…`, () => handleAction('conflicts', holder), { icon: 'warning-circle' });
      addSep();
    }
  }
  // nav
  if (br.hasLane || !bisecting) {
    add(
      br.hasLane ? 'Select worktree' : (br.remote ? 'Check out' : 'Checkout branch'),
      () => checkoutBranchRow(br.name),
      { icon: br.hasLane ? 'tree-structure' : 'git-branch' },
    );
  }
  add('Overview…', () => openBranchOverview(br.name), { icon: 'magnifying-glass' });
  add('Copy name', () => copyText(br.name, 'branch name'), { icon: 'git-branch' });
  if (br.hasLane) {
    const holder = laneByIndex(br.laneIndex);
    if (holder) {
      add(`Open in ${editorName()}`, () => handleAction('editor', holder), { icon: editorIcon() });
      add(REVEAL_LABEL, () => handleAction('reveal', holder), { icon: 'folder-simple' });
    }
  }
  if (fromGraph) {
    addSep();
    add('Copy tip SHA', () => copyText(tipSha, 'SHA'), { icon: 'git-commit' });
    add('Create tag…', () => openCreateTagSheet(tipSha), { icon: 'star' });
    const head = String(lane?.head || '');
    const onTip = Boolean(head && tipSha && (head === tipSha || head.startsWith(tipSha) || tipSha.startsWith(head)));
    if (lane && !laneDetached(lane) && !bisecting && lane.branch !== br.name && !onTip) {
      const targetLabel = lane.branch || lane.name;
      add(`Reset ${targetLabel} to tip…`, () => openResetSheet(tipSha, br.name), { icon: 'arrow-counter-clockwise' });
    }
  }
  // remote web
  if (originUrl && (br.remote || br.hasRemote)) {
    const webUrl = remoteBranchUrl(originUrl, br.name);
    const prUrl = !br.isTeam
      ? remotePrUrl(originUrl, br.name, { baseBranch: state.board?.teamBranch || '' })
      : null;
    if (webUrl || prUrl) addSep();
    if (webUrl) {
      add('Copy remote link', () => copyText(webUrl, 'remote link'), { icon: 'link-simple' });
    }
    if (prUrl) {
      add('Start pull request…', () => {
        invoke('os.openExternal', prUrl).catch(() => {});
        if (!br.remote && ((br.upstreamAhead || 0) > 0 || !br.hasRemote)) {
          toast('Opened PR page — push local commits first if needed', 'warn');
        }
      }, { icon: 'arrow-square-out' });
    }
  }
  // sync
  if (br.remote || !bisecting) {
    addSep();
    if (br.remote) {
      add('Fetch', () => updateBranchRow(br.name), { icon: 'arrows-clockwise' });
    } else {
      // #139 Push for lane-backed tips via lane.push / holder; free tips via branch.push.
      if (branchHasPush(br)) {
        const label = `Push to ${pushRemoteName(br)}`;
        if (br.hasLane) {
          const holder = laneByIndex(br.laneIndex);
          if (holder) add(label, () => handleAction('push', holder), { icon: 'arrow-up' });
        } else {
          add(label, () => pushBranchRow(br.name), { icon: 'arrow-up' });
        }
      }
      add('Pull from remote', () => {
        if (br.hasLane) {
          const holder = laneByIndex(br.laneIndex);
          if (holder) handleAction('pull', holder);
          return;
        }
        updateBranchRow(br.name);
      }, { icon: 'cloud-arrow-down' });
      if (!br.hasLane && branchCanForcePush(br)) {
        add('Force push', () => pushBranchRow(br.name, { force: forcePushModePref() }), { icon: 'warning-circle' });
      }
    }
  }
  // mutate
  addSep();
  if (!br.hasLane && !br.isTeam && !bisecting) {
    const localMatch = br.remote ? branchByName(br.short) : null;
    if (!localMatch?.hasLane) {
      add('Open as lane…', () => openLaneFromBranch(br.name), { icon: 'play' });
    }
  }
  if (!bisecting && (tipSha || br.name)) {
    add('New branch from here…', () => openBranchNameSheet({
      mode: 'branch',
      sha: tipSha || br.name,
      title: `New branch from ${br.name}`,
      defaultName: `feat/${(br.short || br.name).replace(/^feat\//, '')}-2`,
    }), { icon: 'git-branch' });
    add('New lane from here…', () => openCreateLane({
      fromHead: br.name,
      baseLabel: br.name,
    }), { icon: 'plus' });
  }
  const root = state.board?.root;
  add(branchPins(root).includes(br.name) ? 'Unpin' : 'Pin to top', () => { toggleBranchPin(root, br.name); paint(); }, { icon: 'push-pin' });
  if (canRename) add('Rename…', () => openRenameBranchSheet(br), { icon: 'pencil-simple' });
  // #163 rebase + merge into selected lane
  if (lane && !lane.isPrimary && !laneDetached(lane) && lane.branch !== br.name && !bisecting) {
    const targetLabel = lane.branch || lane.name;
    add(`Merge ${br.name} into ${targetLabel}`, () => runConflictable('lane.mergeBranch', lane, br.name, 'merge',
      `Merged ${br.name} into ${targetLabel}`), { icon: 'git-merge' });
    add(`Rebase ${targetLabel} on ${br.name}`, () => runConflictable('lane.rebase', lane, br.name, 'rebase',
      `Rebased ${targetLabel} onto ${br.name}`), { icon: 'arrow-counter-clockwise' });
  }
  if (br.hasLane && br.laneIndex !== 0 && !bisecting) {
    const holder = laneByIndex(br.laneIndex);
    if (holder && !holder.isPrimary) {
      add(`Rebase ${holder.name} onto…`, () => openRebaseOntoSheet(holder), { icon: 'arrow-counter-clockwise' });
    }
  }
  // danger last
  if (canDelete) {
    addSep();
    add('Delete…', () => openDeleteBranchSheet(br), { icon: 'x', danger: true });
  }
  attachCtxMenu(menu);
}

function openRenameBranchSheet(br) {
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="rename-br-title">
      <div class="eyebrow">${iconHTML('git-branch', 'sm')}Rename branch</div>
      <h1 id="rename-br-title">${esc(br.name)}</h1>
      <label class="field">New name<input name="to" class="input mono" value="${esc(br.name)}" required autofocus /></label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Rename</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const to = form.querySelector('[name=to]').value.trim();
    const tabId = state.store.activeId;
    const root = state.board?.root;
    try {
      const board = await invoke('branch.rename', ...pin(br.name, to));
      closeSheet();
      if (to !== br.name) pushUndo(`rename ${br.name}`, tabId, () => invoke('branch.rename', ...pin(to, br.name)));
      if (settleBoard(tabId, root, board)) toast(`Renamed ${br.name} → ${to}`, 'ok', { undo: to !== br.name });
    } catch { /* toasted */ }
  });
}

function openDeleteBranchSheet(br) {
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="del-br-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Delete branch</div>
      <h1 id="del-br-title">${esc(br.name)}</h1>
      <p>Deletes the ${br.remote ? 'remote' : 'local'} ref. Won’t touch a checked-out tip or the team branch.</p>
      ${!br.remote ? `<label class="check"><input type="checkbox" name="force" /> Force delete even if not merged</label>` : ''}
      ${!br.remote && br.hasRemote ? `<label class="check"><input type="checkbox" name="remote" /> Also delete origin/${esc(br.short || br.name)}</label>` : ''}
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit">Delete</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const force = Boolean(form.querySelector('[name=force]')?.checked);
    const alsoRemote = Boolean(form.querySelector('[name=remote]')?.checked);
    const tabId = state.store.activeId;
    const root = state.board?.root;
    // Remote deletes hit the network: keep the sheet open with a spinner until it settles.
    const controls = form.querySelectorAll('button, input');
    const setBusy = (on) => {
      controls.forEach((c) => { c.disabled = on; });
      form.querySelector('[type=submit]').classList.toggle('busy', on);
    };
    setBusy(true);
    try {
      let board = await invoke('branch.delete', ...pin(br.name, { force, remote: br.remote }));
      if (alsoRemote && !br.remote) {
        board = await invoke('branch.delete', ...pin(`origin/${br.short || br.name}`, { remote: true }));
      }
      closeSheet();
      // Only a local-only delete can be undone; a deleted remote ref is gone for good.
      const undoable = !br.remote && !alsoRemote && Boolean(br.head);
      if (undoable) pushUndo(`delete ${br.name}`, tabId, () => invoke('undo.restoreBranch', ...pin(br.name, br.head)));
      if (settleBoard(tabId, root, board)) toast(`Deleted ${br.name}`, 'ok', { undo: undoable });
    } catch {
      setBusy(false); // toasted; let the user retry or cancel
    }
  });
}

function openRebaseOntoSheet(lane) {
  const team = state.board?.teamRef || 'main';
  const opts = (state.board?.branches || [])
    .filter((br) => !br.remote || true)
    .map((br) => `<option value="${esc(br.name)}"${br.name === team || br.isTeam ? ' selected' : ''}>${esc(br.name)}${br.isTeam ? ' (team)' : ''}</option>`)
    .join('');
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="rebase-onto-title">
      <div class="eyebrow">${iconHTML('arrow-counter-clockwise', 'sm')}Rebase onto…</div>
      <h1 id="rebase-onto-title">${esc(lane.name)}</h1>
      <p>Defaults to the team tip. Any local or remote tip works as the new base.</p>
      <label class="field">Onto<select name="onto" class="input">${opts}</select></label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Rebase</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const onto = form.querySelector('[name=onto]').value;
    closeSheet();
    await runConflictable('lane.rebase', lane, onto, 'rebase', `Rebased ${lane.name} onto ${onto}`);
  });
}

function openLaneInEditorCheckHTML() {
  return `<label class="check"><input type="checkbox" name="openInEditor" /> Also open in ${esc(editorName())}</label>`;
}

async function openLaneFromBranch(branch) {
  const name = String(branch || '').trim();
  if (!name) return;
  if (!state.board?.hasManifest) {
    toast('Lane setup first — write .plenum/lane.yaml', 'warn');
    return openLaneSetup();
  }
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="open-br-lane-title">
      <div class="eyebrow">${iconHTML('play', 'sm')}Open as lane</div>
      <h1 id="open-br-lane-title">${esc(name)}</h1>
      <p>Creates a worktree if needed and applies the repo recipe so it can Start on its own ports.</p>
      <div class="check">
        ${iconHTML('database')}
        <div><strong>Shared data.</strong> Lanes share one local throwaway database by default — not staging or production.</div>
      </div>
      ${openLaneInEditorCheckHTML()}
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${iconHTML('play', 'sm')}Open as lane</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const openInEditor = Boolean(form.querySelector('[name=openInEditor]')?.checked);
    const tabId = beginOp('create', name);
    if (!tabId) { toast('Wait for the current operation to finish'); return; }
    closeSheet();
    const root = state.board?.root;
    try {
      await drainWipBeforeOp(tabId);
      const board = await invoke('lane.create', ...pin({ existing: true, branch: name }));
      const created = board.lanes.find((l) => l.branch === name) || board.lanes[board.lanes.length - 1];
      pushCreateLaneUndo(tabId, created, { newBranch: false });
      if (settleBoard(tabId, root, board, { selectLane: created?.index, enterLane: created?.index })) {
        if (state.runLog?.setupActive || state.runLog?.setupLabel) {
          state.runLog.setupActive = false;
          state.runLog.setupFailed = false;
          state.runLog.setupLabel = '';
          if (created?.index != null) state.runLog.laneIndex = created.index;
          paintRunLog().catch(() => {});
        }
        toast(`Lane ${created?.name || name} opened`, 'ok', { undo: Boolean(created) });
        if (created && openInEditor) invoke('os.openEditor', created.path).catch(() => {});
      }
    } catch {
      if (state.runLog?.setupActive) {
        state.runLog.setupActive = false;
        state.runLog.setupFailed = true;
        paintRunLog().catch(() => {});
      }
    }
    finally { endOp(tabId, 'create'); }
  });
}

/** Branch for a new lane: the account's pattern when signed in, else feat/<name>. */
const laneBranchTypes = () => String(accountConventions()?.branchTypes || 'feat').split(/[\s,]+/).filter(Boolean);
const laneBranchFor = (slug, type = laneBranchTypes()[0]) =>
  (accountConventions()?.branchPattern || 'feat/<topic>').replaceAll('<topic>', slug).replaceAll('<type>', type);

function openCreateLane(opts = {}) {
  const team = state.board.teamRef;
  const fromHead = String(opts.fromHead || '').trim();
  const isSha = /^[0-9a-f]{7,40}$/i.test(fromHead);
  const baseLabel = String(opts.baseLabel || (fromHead ? (isSha ? fromHead.slice(0, 7) : fromHead) : state.board.teamBranch));
  const lede = opts.lede
    || (fromHead
      ? `Makes a linked worktree on a new branch starting from <span class="mono">${esc(baseLabel)}</span>.`
      : `Makes a linked worktree on its own branch. Leaves primary <span class="mono">${esc(state.board.teamBranch)}</span> alone.`);
  const teamStepCopy = fromHead
    ? `<strong>Base.</strong> Starts at <span class="mono">${esc(baseLabel)}</span>${isSha ? ' (commit)' : ''}.`
    : `<strong>Team step.</strong> Base is <span class="mono">${esc(baseLabel)}</span>. When that tip moves, this lane shows as behind.`;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="new-lane-title">
      <div class="eyebrow">${iconHTML('tree-structure', 'sm')}New lane</div>
      <h1 id="new-lane-title">${fromHead ? `From ${esc(baseLabel)}` : `From latest ${esc(state.board.teamBranch)}`}</h1>
      <p>${lede}</p>
      <label class="field">Name<input name="name" placeholder="invoice-pdf" required autofocus /></label>
      ${(accountConventions()?.branchPattern || '').includes('<type>') ? `<label class="field">Type<select name="type">${laneBranchTypes().map((t) => `<option>${esc(t)}</option>`).join('')}</select></label>` : ''}
      <label class="field">Branch<input name="branch" placeholder="${esc(laneBranchFor('invoice-pdf'))}" /></label>
      <label class="field">Base<select name="base" disabled><option>${esc(baseLabel)}</option></select></label>
      ${laneReposFieldHTML(fromHead)}
      <div class="check">
        ${iconHTML('shield-check')}
        <div>${teamStepCopy}</div>
      </div>
      ${fromHead ? '' : '<p class="lede" style="margin:0">Already have a branch? Right-click it → <strong>Checkout branch</strong> or <strong>Open as lane…</strong>.</p>'}
      ${openLaneInEditorCheckHTML()}
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${iconHTML('tree-structure', 'sm')}Create</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const nameInput = form.querySelector('[name=name]');
  const branchInput = form.querySelector('[name=branch]');
  const typeInput = form.querySelector('[name=type]');
  const suggestBranch = () => {
    if (branchInput.dataset.touched) return;
    const slug = nameInput.value.trim().replace(/\s+/g, '-');
    branchInput.value = slug ? laneBranchFor(slug, typeInput?.value) : '';
  };
  nameInput.addEventListener('input', suggestBranch);
  typeInput?.addEventListener('change', suggestBranch);
  branchInput.addEventListener('input', () => { branchInput.dataset.touched = '1'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    const branch = branchInput.value.trim();
    const openInEditor = Boolean(form.querySelector('[name=openInEditor]')?.checked);
    const tabId = beginOp('create', name || branch);
    if (!tabId) { toast('Wait for the current operation to finish'); return; }
    const submitBtn = form.querySelector('[type=submit]');
    if (submitBtn) submitBtn.disabled = true;
    closeSheet();
    const root = state.board?.root;
    try {
      await drainWipBeforeOp(tabId);
      const alsoIn = [...form.querySelectorAll('[data-lane-repo]')].filter((c) => c.checked).map((c) => c.dataset.laneRepo);
      const board = await invoke('lane.create', ...pin({ name, branch, startPoint: fromHead || undefined }));
      const created = board.lanes.find((l) => l.branch === branch || l.name.includes(name))
        || board.lanes[board.lanes.length - 1];
      if (alsoIn.length) createLaneInRepos(alsoIn, { name, branch, folder: baseName(created?.path || name) });
      pushCreateLaneUndo(tabId, created, { newBranch: true });
      if (settleBoard(tabId, root, board, { selectLane: created?.index, enterLane: created?.index })) {
        if (state.runLog?.setupActive || state.runLog?.setupLabel) {
          state.runLog.setupActive = false;
          state.runLog.setupFailed = false;
          state.runLog.setupLabel = '';
          if (created?.index != null) state.runLog.laneIndex = created.index;
          paintRunLog().catch(() => {});
        }
        toast(`Lane ${created?.name || name} created`, 'ok', { undo: Boolean(created) });
        if (created && openInEditor) invoke('os.openEditor', created.path).catch(() => {});
      }
    } catch {
      if (state.runLog?.setupActive) {
        state.runLog.setupActive = false;
        state.runLog.setupFailed = true;
        paintRunLog().catch(() => {});
      }
    }
    finally { endOp(tabId, 'create'); }
  });
  nameInput.focus();
}

/** In a project tab, New lane can make the same lane in other repos too. */
function laneReposFieldHTML(fromHead) {
  const tab = activeTab();
  if (tab?.kind !== 'project' || fromHead) return '';
  const missing = new Set(tab.missing || []);
  const others = tab.repos.filter((r) => r !== tab.path && !missing.has(r));
  if (!others.length) return '';
  return `<div class="field">Also in
    <div class="list">${others.map((r) => `
      <label class="list-row compact"><input type="checkbox" data-lane-repo="${esc(r)}" />
        <div class="name">${esc(baseName(r))}</div></label>`).join('')}
    </div></div>`;
}

/**
 * Make the lane in other repos of the project, one at a time, under the same folder
 * name so it keeps one port slot. A failure in one repo leaves the others in place.
 */
async function createLaneInRepos(repos, { name, branch, folder }) {
  const made = [];
  const failed = [];
  for (const r of repos) {
    try {
      await api.invoke('lane.create', { name: folder, branch }, { __root: r });
      made.push(baseName(r));
    } catch (e) {
      failed.push(`${baseName(r)}: ${cleanIpcError(e, 'failed').split('\n')[0]}`);
    }
  }
  await loadProjectLanes();
  if (failed.length) {
    toast(`${name}: not made in ${failed.length} repo${failed.length === 1 ? '' : 's'}`, 'bad', {
      detail: `${made.length ? `Made in ${made.join(', ')}. ` : ''}${failed.join(' · ')}`,
    });
  } else {
    toast(`Lane ${name} also made in ${made.join(', ')}`, 'ok');
  }
}

/** #159 prepared lanes say “lane”; plain worktrees say “worktree”. */
function removeNounFor(lane) {
  return lane?.prepared === false ? 'worktree' : 'lane';
}

function laneRemoveRisks(lane) {
  const team = state.board?.teamBranch || 'main';
  const risks = [];
  if (lane.dirty) {
    risks.push(`${lane.dirty} uncommitted file${lane.dirty === 1 ? '' : 's'} will be discarded from disk`);
  }
  if (lane.readiness === 'unmerged') {
    risks.push(`Not merged into ${team}. The worktree goes away; branch ${lane.name} is kept`);
  } else if (lane.readiness === 'working' && lane.ahead > 0) {
    risks.push(`${lane.ahead} commit${lane.ahead === 1 ? '' : 's'} ahead of ${team} stay on the branch`);
  }
  if (lane.running) risks.push('Running process will be stopped');
  if (!risks.length && lane.readiness !== 'safe') {
    risks.push('Lane is not marked safe to remove');
  }
  return risks;
}

async function openRemoveSheet(lane, { request = null } = {}) {
  // Open immediately with neutral checking state, then revalidate with Local cherry before enabling remove.
  const tabId = state.store.activeId;
  const root = state.board?.root;
  const expectedSeq = boardSeq.current(tabId);
  let fresh = lane;
  let validated = false;
  let checkFailed = false;
  const noun0 = removeNounFor(lane);
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="remove-title"${request ? ` data-rm-request="${esc(request.id)}"` : ''}>
      <div class="eyebrow" data-rm-eyebrow><span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Checking merge status…</span></div>
      <h1 id="remove-title">Remove ${noun0} ${esc(lane.name)}</h1>
      <p data-rm-lede>Verifying whether this branch is merged into ${esc(state.board?.teamBranch || 'main')}…</p>
      <div class="list" data-rm-list>
        <div class="list-row compact">
          ${iconHTML('folder-simple')}
          <div class="name">Folder<small class="mono">${esc(lane.folder || lane.path)}</small></div>
          <div class="detail">Deleted from disk</div>
        </div>
        <div class="list-row compact">
          ${iconHTML('git-branch')}
          <div class="name">Branch<small class="mono">${esc(lane.name)}</small></div>
          <div class="detail">Kept</div>
        </div>
      </div>
      <div data-rm-gate></div>
      <div class="row-end">
        ${request ? '<button class="btn" type="button" data-rm-decline>Decline</button>' : ''}
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit" data-rm-submit disabled>${iconHTML('x', 'sm')}Remove</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const form = el.sheetLayer.querySelector('form');
  const eyebrowEl = form.querySelector('[data-rm-eyebrow]');
  const ledeEl = form.querySelector('[data-rm-lede]');
  const listEl = form.querySelector('[data-rm-list]');
  const gateEl = form.querySelector('[data-rm-gate]');
  const submit = form.querySelector('[data-rm-submit]');
  let shownName = lane.name;
  const decide = (outcome) => { if (request) api.invoke('agents.decide', request.id, outcome).catch(() => {}); };
  // Cancel leaves the request open on the board; only Decline answers it.
  form.querySelector('[data-rm-decline]')?.addEventListener('click', () => {
    decide('dismissed');
    closeSheet();
  });

  const renderVerdict = () => {
    const safe = validated && !checkFailed && fresh.readiness === 'safe';
    const noun = removeNounFor(fresh);
    const risks = laneRemoveRisks(fresh);
    if (checkFailed && !risks.length) {
      risks.push('Could not verify merge status — confirm to remove anyway');
    }
    const riskList = risks.map((r) => `
      <div class="list-row compact">
        ${iconHTML('warning-circle')}
        <div class="name">${esc(r)}</div>
      </div>`).join('');
    eyebrowEl.className = `eyebrow${safe ? '' : ' warn'}`;
    eyebrowEl.innerHTML = `${iconHTML(safe ? 'check-circle' : 'warning-circle', 'sm')}${safe ? 'Safe to remove' : 'Remove anyway'}`;
    form.querySelector('#remove-title').textContent = `Remove ${noun} ${fresh.name}`;
    ledeEl.textContent = safe
      ? `Merged into ${state.board.teamBranch} and clean. This only deletes the folder.`
      : checkFailed
        ? 'Could not verify merge status. You can still delete the worktree folder. The branch ref stays.'
        : 'Not ready yet. You can still delete the worktree folder. The branch ref stays.';
    shownName = fresh.name;
    const agentRow = request ? `
      <div class="list-row compact">
        ${iconHTML('robot')}
        <div class="name">${request.reason ? `Agent's reason (not checked by Plenum)<small>${esc(request.reason)}</small>` : 'Requested by an agent'}</div>
      </div>` : '';
    listEl.innerHTML = `
      <div class="list-row compact">
        ${iconHTML('folder-simple')}
        <div class="name">Folder<small class="mono">${esc(fresh.folder || fresh.path)}</small></div>
        <div class="detail">Deleted from disk</div>
      </div>
      <div class="list-row compact">
        ${iconHTML('git-branch')}
        <div class="name">Branch<small class="mono">${esc(fresh.name)}</small></div>
        <div class="detail">Kept</div>
      </div>
      ${riskList}${agentRow}`;
    gateEl.innerHTML = safe
      ? `<div class="check">${iconHTML('shield-check')}<div>One lane at a time. Merge + clean first when you can.</div></div>`
      : `<label class="check"><input type="checkbox" name="confirm" /> I get it. Remove the folder anyway</label>`;
    submit.innerHTML = `${iconHTML('x', 'sm')}${safe ? 'Remove folder' : 'Remove anyway'}`;
    const confirm = gateEl.querySelector('[name=confirm]');
    submit.disabled = !safe;
    confirm?.addEventListener('change', () => {
      submit.disabled = !confirm.checked;
    });
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validated) return;
    const safe = !checkFailed && fresh.readiness === 'safe';
    const confirm = gateEl.querySelector('[name=confirm]');
    if (!safe && !confirm?.checked) return;
    const curTabId = state.store.activeId;
    const curRoot = state.board?.root;
    if (request) {
      const cur = state.board?.lanes.find((l) => l.path === lane.path);
      if (!cur || cur.isPrimary || cur.name !== shownName) {
        closeSheet();
        toast(cur ? 'That lane changed since the agent asked. Nothing was removed.' : 'That lane is already gone', 'warn');
        if (!cur) decide('removed');
        return;
      }
      fresh = cur;
    }
    const force = !safe;
    submit.disabled = true;
    closeSheet();
    // #162 keep the board up — busy bar instead of a full-window loading reload.
    // Indices renumber after remove — drop all parked views rather than rekeying.
    state.laneViews = new Map();
    if (state.selectedLane === fresh.index) setSelectedLane(0);
    const opTab = beginOp('remove', fresh.name);
    if (!opTab) return;
    const detail = (text) => {
      state.opsByTab.set(opTab, { act: 'remove', detail: text });
      paintOpBusy();
    };
    try {
      await drainWipBeforeOp(opTab, fresh.index);
      if (fresh.running) {
        detail(`Stopping ${fresh.name}`);
        await invoke('lane.down', ...pin(fresh.index)).catch(() => {});
      }
      detail(force ? `Force-removing ${fresh.name}` : fresh.name);
      // Uncommitted files get a private snapshot so ⌘Z can bring the lane back whole.
      const snap = fresh.dirty ? await api.invoke('undo.snapshot', ...pin(fresh.index)).catch(() => null) : null;
      const board = await invoke(
        'lane.remove',
        ...pin(fresh.index, { ...(force ? { force: true } : {}), ...(request ? { expectPath: fresh.path } : {}) }),
      );
      const undoable = Boolean(fresh.head) && (!fresh.dirty || Boolean(snap));
      if (undoable) {
        pushUndo(`remove lane ${fresh.name}`, curTabId, () => invoke('undo.restoreLane', ...pin({
          path: fresh.path, sha: snap?.sha,
        })), { selectLane: fresh.index });
      }
      decide('removed');
      if (settleBoard(curTabId, curRoot, board, { selectLane: 0 })) {
        toast(`Removed worktree for ${fresh.name}`, 'ok', { undo: undoable });
      }
    } catch {
      paint();
    } finally {
      endOp(opTab, 'remove');
    }
  });

  try {
    const board = await invoke('board.get', root, {
      historyLimit: state.historyLimit || 120,
      tier: 'local',
    });
    if (mySeq !== sheetSeq || !form.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
    if (board && settleBoard(tabId, root, board, { expectedSeq })) {
      fresh = board.lanes.find((l) => (request ? l.path === lane.path : l.index === lane.index)) || lane;
    }
    validated = true;
  } catch {
    if (mySeq !== sheetSeq || !form.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
    validated = true;
    checkFailed = true;
  }
  renderVerdict();
}

function dirtyKind(code) {
  const c = String(code || '');
  if (c === '??') return 'new';
  if (c.includes('D')) return 'deleted';
  if (c.includes('R') || c.includes('C')) return 'renamed';
  if (c.includes('A')) return 'added';
  return 'modified';
}

function dirtyMark(code) {
  const kind = dirtyKind(code);
  return { new: 'U', deleted: 'D', renamed: 'R', added: 'A', modified: 'M' }[kind] || 'M';
}

function nestDirty(files) {
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = String(f.path).split('/').filter(Boolean);
    if (!parts.length) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push({ ...f, name: parts[parts.length - 1] });
  }
  return root;
}

function sumStats(files) {
  let added = 0;
  let deleted = 0;
  for (const f of files || []) {
    added += Number(f.added) || 0;
    deleted += Number(f.deleted) || 0;
  }
  return { added, deleted };
}

function formatStat(f) {
  const a = Number(f.added) || 0;
  const d = Number(f.deleted) || 0;
  if (!a && !d) return '';
  const fmt = (n) => n.toLocaleString('en-US');
  return `<span class="stat">${a ? `<span class="add">+${fmt(a)}</span>` : ''}${d ? `<span class="del">−${fmt(d)}</span>` : ''}</span>`;
}

function sumTreeStats(node) {
  let added = 0;
  let deleted = 0;
  for (const f of node.files) {
    added += Number(f.added) || 0;
    deleted += Number(f.deleted) || 0;
  }
  for (const child of node.dirs.values()) {
    const s = sumTreeStats(child);
    added += s.added;
    deleted += s.deleted;
  }
  return { added, deleted };
}

function renderDirtyTree(node, depth = 0, prefix = '', selectable = false, selected = new Set(), stageAction = null) {
  const pad = `padding-left:${6 + depth * 12}px`;
  let html = '';
  for (const [name, child] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const key = prefix ? `${prefix}/${name}` : name;
    const collapsed = state.collapsedDirs.has(key);
    const selectedFolder = selected.has(`d:${key}`);
    html += `<div class="fx-folder-row${selectedFolder ? ' selected' : ''}"${selectable ? ` data-select-dir="${esc(key)}" tabindex="0" role="treeitem" aria-selected="${selectedFolder}"` : ''} style="${pad}">
      <button class="fx-folder-toggle${collapsed ? ' collapsed' : ''}" type="button" data-dir="${esc(key)}" aria-label="${collapsed ? 'Expand' : 'Collapse'} ${esc(name)}">${iconHTML('caret-down', 'sm caret')}</button>
      ${iconHTML('folder-simple', 'sm')}<span class="name">${esc(name)}</span>${collapsed ? formatStat(sumTreeStats(child)) : ''}
    </div>`;
    if (!collapsed) html += renderDirtyTree(child, depth + 1, key, selectable, selected, stageAction);
  }
  for (const f of node.files.sort((a, b) => a.name.localeCompare(b.name))) {
    html += fileRowHTML(f, pad, `<span class="name">${esc(f.name)}</span>`, selectable, selected, stageAction);
  }
  return html;
}

/** One file row; tree and path views share it so selection, keyboard and staging behave the same. */
function fileRowHTML(f, pad, nameHTML, selectable, selected, stageAction) {
  const kind = dirtyKind(f.code);
  const on = state.filePane?.path === f.path ? ' on' : '';
  const marked = selected.has(`f:${f.path}`);
  const junk = uncommittableReason(f.path, f.code);
  const name = f.name || splitPath(f.path).name;
  const stageBtn = stageAction === 'stage'
    ? `<button class="iconbtn fx-stage-act" type="button" data-stage-file="${esc(f.path)}" title="Stage" aria-label="Stage ${esc(name)}">${iconHTML('plus', 'sm')}</button>`
    : stageAction === 'unstage'
      ? `<button class="iconbtn fx-stage-act" type="button" data-unstage-file="${esc(f.path)}" title="Unstage" aria-label="Unstage ${esc(name)}">${iconHTML('minus', 'sm')}</button>`
      : '';
  const title = junk ? `${f.path} · looks ${junk === 'local' ? 'local-only' : 'generated'}` : f.path;
  return `<div class="fx-file-row${marked ? ' selected' : ''}${junk ? ' dimmed' : ''}"${selectable ? ` data-select-file="${esc(f.path)}" tabindex="0" role="treeitem" aria-selected="${marked}"` : ''} style="${pad}"><button class="fx-file${on}" type="button" data-file="${esc(f.path)}" title="${esc(title)}"${on ? ' aria-current="true"' : ''}>
      ${iconHTML('files', 'sm')}${nameHTML}${formatStat(f)}<span class="mark ${kind}">${dirtyMark(f.code)}</span>
    </button>${stageBtn}</div>`;
}

/** Path view: flat rows sorted by path, folder part dim and cut from the left. */
function renderDirtyList(files, selectable = false, selected = new Set(), stageAction = null) {
  return [...files].sort((a, b) => String(a.path).localeCompare(String(b.path))).map((f) => {
    const { dir, name } = splitPath(f.path);
    const nameHTML = `<span class="name fx-path">${dir ? `<span class="dir"><bdi>${esc(dir)}</bdi></span>` : ''}<span class="fn">${esc(name)}</span></span>`;
    return fileRowHTML({ ...f, name }, 'padding-left:6px', nameHTML, selectable, selected, stageAction);
  }).join('');
}

function changesView() {
  return state.prefs?.changesView === 'path' ? 'path' : 'tree';
}

function renderFileList(files, selectable = false, selected = new Set(), stageAction = null) {
  return changesView() === 'path'
    ? renderDirtyList(files, selectable, selected, stageAction)
    : renderDirtyTree(nestDirty(files), 0, '', selectable, selected, stageAction);
}

const CHANGES_VIEWS = [['tree', 'tree-view', 'Tree'], ['path', 'list-bullets', 'Path']];

/** Uncommitted header: two icon buttons. */
function changesViewIconsHTML() {
  const v = changesView();
  return `<div class="changes-view-icons" role="group" aria-label="File view">${CHANGES_VIEWS.map(([k, icon, label]) => `<button class="iconbtn${v === k ? ' on' : ''}" type="button" data-changes-view="${k}" title="${label} view" aria-label="${label} view" aria-pressed="${v === k}">${iconHTML(icon, 'sm')}</button>`).join('')}</div>`;
}

/** Commit file bar: text segmented control. */
function changesViewSegHTML() {
  const v = changesView();
  return `<div class="file-pane-modes changes-seg" role="group" aria-label="File view">${CHANGES_VIEWS.map(([k, , label]) => `<button type="button" class="file-mode-btn${v === k ? ' on' : ''}" data-changes-view="${k}" aria-pressed="${v === k}">${label}</button>`).join('')}</div>`;
}

function bindChangesViewToggle() {
  if (el.changes.dataset.viewBound) return;
  el.changes.dataset.viewBound = '1';
  el.changes.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-changes-view]');
    if (!btn || !el.changes.contains(btn)) return;
    e.preventDefault();
    const next = btn.dataset.changesView === 'path' ? 'path' : 'tree';
    if (next === changesView()) return;
    state.prefs = { ...state.prefs, changesView: next };
    paintChanges();
    invoke('prefs.set', { changesView: next }).catch(() => {});
  });
}

/** Upstream-behind count worth acting on (hidden when diverged: Pull would re-merge the old tip). */
function laneUpstreamBehind(lane) {
  const tip = laneBranchTip(lane);
  if (!tip?.upstream || laneDivergedFromUpstream(lane)) return { behind: 0, upstream: '' };
  return { behind: Number(tip.upstreamBehind) || 0, upstream: tip.upstream };
}

/** Quiet line of failing checks above the commit buttons; empty when nothing fails. */
function wipChecksHTML(lane) {
  const { behind, upstream } = laneUpstreamBehind(lane);
  const checks = wipChecks({ testState: lane.testState || null, behind });
  if (!checks.length) return '';
  const icon = { tests: 'flask', behind: 'cloud-arrow-down' };
  const title = {
    tests: lane.testState === 'failed' ? 'Tests failed on exactly these files. Run again' : 'Files changed since the last test run. Run tests',
    behind: `Pull ${behind} commit${behind === 1 ? '' : 's'} from ${upstream}`,
  };
  const label = (c) => (c.key === 'behind' ? `${behind} behind ${upstream}` : c.label);
  return checks.map((c) => `<button type="button" class="wip-check ${c.tone}" data-wip-check="${c.key}" title="${esc(title[c.key])}">${iconHTML(icon[c.key], 'sm')}${esc(label(c))}</button>`)
    .join('<span class="wip-check-sep" aria-hidden="true">·</span>');
}

function changesKey(view) {
  if (!view) return '';
  const fold = [...state.collapsedDirs].join(',');
  const pane = state.filePane;
  const paneKey = pane ? `${pane.sha}:${pane.path}` : '';
  if (view.kind === 'wip') {
    const lane = laneByIndex(view.laneIndex);
    const files = lane?.dirtyFiles || [];
    const selected = [...(state.selectedWipEntries.get(view.laneIndex) || [])].sort().join(',');
    const checks = lane ? `${lane.testState || ''}:${laneUpstreamBehind(lane).behind}` : '';
    return `wip:${view.laneIndex}:${files.map((f) => `${f.path}:${f.code}:${f.added}:${f.deleted}`).join(';')}:${fold}:${paneKey}:${selected}:${changesView()}:${checks}`;
  }
  return `c:${view.sha}:${fold}:${paneKey}:${changesView()}:${commitFactsSig()}`;
}

/** Tree identity without the open file — used to avoid full rebuild on file click (#154). */
function changesTreeKey(view) {
  if (!view) return '';
  const fold = [...state.collapsedDirs].join(',');
  if (view.kind === 'wip') {
    const lane = laneByIndex(view.laneIndex);
    const files = lane?.dirtyFiles || [];
    const selected = [...(state.selectedWipEntries.get(view.laneIndex) || [])].sort().join(',');
    return `wip:${view.laneIndex}:${files.map((f) => `${f.path}:${f.code}:${f.added}:${f.deleted}`).join(';')}:${fold}:${selected}:${changesView()}`;
  }
  return `c:${view.sha}:${fold}:${changesView()}`;
}

function syncOpenFileHighlight() {
  const path = state.filePane?.path || '';
  el.changes.querySelectorAll('.fx-file[data-file]').forEach((btn) => {
    const on = Boolean(path) && btn.dataset.file === path;
    btn.classList.toggle('on', on);
    if (on) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
}

function rememberChangesTreeScroll() {
  const staged = el.changes.querySelector('[data-wip-scroll="staged"]');
  const unstaged = el.changes.querySelector('[data-wip-scroll="unstaged"]');
  if (staged || unstaged) {
    return {
      staged: staged?.scrollTop || 0,
      unstaged: unstaged?.scrollTop || 0,
    };
  }
  const tree = el.changes.querySelector('.changes-tree');
  return tree ? tree.scrollTop : 0;
}

function restoreChangesTreeScroll(scrollTop) {
  if (scrollTop && typeof scrollTop === 'object') {
    const staged = el.changes.querySelector('[data-wip-scroll="staged"]');
    const unstaged = el.changes.querySelector('[data-wip-scroll="unstaged"]');
    if (staged) staged.scrollTop = scrollTop.staged || 0;
    if (unstaged) unstaged.scrollTop = scrollTop.unstaged || 0;
    return;
  }
  const tree = el.changes.querySelector('.changes-tree');
  if (tree) tree.scrollTop = scrollTop;
}



function clearFileStage() {
  state.filePane = null;
  el.fileStage.hidden = true;
  el.fileStage.innerHTML = '';
  el.body.classList.remove('with-file-pane');
}

function activeFilePane() {
  const view = state.changes;
  const pane = state.filePane;
  if (!view || !pane) return null;
  if (view.kind === 'commit' && pane.sha === view.sha) return pane;
  if (view.kind === 'wip' && pane.sha === 'WORKTREE') return pane;
  return null;
}

function closeChanges() {
  state.changes = null;
  state.changesPaintKey = '';
  state.changesTreePaintKey = '';
  state.changesCache = null;
  hideChangesDom();
  clearFileStage();
  parkCurrentLaneView();
}

/** Instant graph selection without rebuilding rows (#171). */
function applyGraphCommitSelection(selectedCommit) {
  if (!el.graph) return;
  el.graph.querySelectorAll('.row.active-commit').forEach((row) => {
    row.classList.remove('active-commit');
    row.style.removeProperty('--row-lane');
  });
  if (!selectedCommit) return;
  let row = null;
  if (String(selectedCommit).startsWith('wip-')) {
    row = el.graph.querySelector(`[data-wip-lane="${CSS.escape(String(selectedCommit).slice(4))}"]`);
  } else {
    row = el.graph.querySelector(`[data-commit="${CSS.escape(selectedCommit)}"]`);
  }
  if (!row) return;
  row.classList.add('active-commit');
  const commit = state.board?.commits?.find((c) => c.id === selectedCommit);
  if (commit && Number.isFinite(commit.lane)) {
    const laneTone = ((Math.trunc(commit.lane) % 5) + 5) % 5;
    row.style.setProperty('--row-lane', `var(--lane-${laneTone})`);
  }
}

/** @type {ReturnType<typeof setInterval> | null} */
let runLogTimer = null;
let runLogPaintGen = 0;
const RUN_LOG_H_KEY = 'plenum.runLogHeight';
const RUN_LOG_H_DEFAULT = 180;
const RUN_LOG_H_MIN = 100;

function runLogHeightMax() {
  return Math.max(RUN_LOG_H_MIN + 40, Math.round(window.innerHeight * 0.7));
}

function clampRunLogHeight(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return RUN_LOG_H_DEFAULT;
  return Math.round(Math.min(runLogHeightMax(), Math.max(RUN_LOG_H_MIN, v)));
}

function readRunLogHeight() {
  try {
    return clampRunLogHeight(localStorage.getItem(RUN_LOG_H_KEY) || RUN_LOG_H_DEFAULT);
  } catch {
    return RUN_LOG_H_DEFAULT;
  }
}

function applyRunLogHeight(px = readRunLogHeight()) {
  const h = clampRunLogHeight(px);
  document.documentElement.style.setProperty('--run-log-h', `${h}px`);
  return h;
}

function persistRunLogHeight(px) {
  const h = applyRunLogHeight(px);
  try { localStorage.setItem(RUN_LOG_H_KEY, String(h)); } catch { /* session only */ }
  return h;
}

/** Lane terminal: one xterm, attached to whichever lane the drawer shows. */
let laneTerm = null;
/** { root, laneIndex, owned, live, offset, pending: [] | null, logText } — what the xterm currently shows. */
let termView = null;
/** `root#lane` where opening a shell failed; skipped until the drawer is opened again. */
const shellFailed = new Set();

function ensureRunLogShell() {
  if (el.runLog.querySelector('.run-term')) return;
  el.runLog.innerHTML = `
    <i class="run-log-resize" data-run-log-resize title="Drag to resize · double-click to reset" aria-hidden="true"></i>
    <div class="run-log-head"></div>
    <div class="run-term-wrap">
      <div class="run-term"></div>
      <div class="run-term-empty" hidden></div>
    </div>`;
  bindRunLogResize(el.runLog.querySelector('[data-run-log-resize]'));
  laneTerm = createLaneTerm(el.runLog.querySelector('.run-term'), {
    onInput: (data) => {
      if (!termView?.owned || !termView.live) return;
      invoke('term.write', termView.lanePath ?? termView.laneIndex, data, { __root: termView.root }).catch(() => {});
    },
    onResize: (cols, rows) => {
      if (!termView?.owned || !termView.live) return;
      invoke('term.resize', termView.lanePath ?? termView.laneIndex, cols, rows, { __root: termView.root }).catch(() => {});
    },
    onOpenLink: (url) => {
      invoke('os.openExternal', url).catch(() => {});
    },
  });
}

function setTermEmpty(text) {
  const n = el.runLog?.querySelector('.run-term-empty');
  if (!n) return;
  n.hidden = !text;
  n.textContent = text || '';
}

function normalizeTermTarget(raw) {
  return raw === 'shared' ? 'shared' : Number(raw);
}

/** Point the xterm at a lane or `'shared'`: replay the app-owned terminal, or tail the log file. */
async function attachTerm(target) {
  const root = state.board?.root;
  if (!root || !laneTerm) return;
  const idx = normalizeTermTarget(target);
  const initialPath = idx === 'shared' ? 'shared' : (laneByIndex(idx)?.path || null);
  const view = { root, laneIndex: idx, lanePath: initialPath, owned: false, live: false, offset: 0, pending: [], logText: '' };
  termView = view;
  laneTerm.reset({ input: false });
  setTermEmpty('Loading…');
  if (idx === 'shared') {
    view.pending = null;
    await tailLogIntoTerm(view);
    return;
  }
  // Resource lanes run detached instances (no PTY): the drawer reads one instance log at a time.
  if (resourceLogLane(laneByIndex(idx))) {
    view.pending = null;
    view.resLane = true;
    view.instanceKey = state.runLog?.instance;
    if (view.instanceKey) await tailLogIntoTerm(view);
    else if (view.instanceKey === null) setTermEmpty(RES_LOG_EMPTY);
    return;
  }
  let att;
  try {
    att = await invoke('term.attach', view.laneIndex, { __root: root });
  } catch {
    att = null;
  }
  if (termView !== view) return;
  if (!(att?.owned && att.live)) {
    // No live terminal here. Running from elsewhere (`plenum up`, MCP): show that run's log.
    // Otherwise open a plain shell in the worktree, so the terminal works whether or not the lane runs.
    const running = !!(await api.invoke('lane.status', view.laneIndex, { __root: root }).catch(() => null))?.running;
    if (termView !== view) return;
    const failKey = `${root}#${view.laneIndex}`;
    if (running) {
      att = null;
    } else if (!shellFailed.has(failKey)) {
      try {
        att = await invoke('term.shell', view.laneIndex, { __root: root });
      } catch {
        shellFailed.add(failKey); // toasted once; reopening the drawer tries again
      }
      if (termView !== view) return;
    }
  }
  if (att?.lanePath) view.lanePath = att.lanePath;
  if (att?.owned) {
    view.owned = true;
    view.live = att.live;
    view.offset = att.offset;
    laneTerm.reset({ input: att.live });
    laneTerm.write(att.buffer);
    for (const p of view.pending) if (p.offset > view.offset) { laneTerm.write(p.data); view.offset = p.offset; }
    view.pending = null;
    setTermEmpty(att.buffer ? '' : (state.runLog?.setupActive ? 'Running setup…' : 'No output yet.'));
    laneTerm.refit();
    if (att.live) {
      const { cols, rows } = laneTerm.term;
      invoke('term.resize', view.lanePath ?? view.laneIndex, cols, rows, { __root: root }).catch(() => {});
    }
    return;
  }
  view.pending = null;
  await tailLogIntoTerm(view);
}

const RES_LOG_EMPTY = 'No output yet.\nStart the lane to see each resource’s log.';

/** A lane whose recipe has valid resources: it has no lane-level run log, only instance logs. */
function resourceLogLane(l) {
  return Boolean(l?.runnable && state.board?.manifestSummary?.resourcesValid);
}

/** Output-only view: append new log-file lines (`shared`, CLI/MCP-started lanes, or no PTY). */
async function tailLogIntoTerm(view) {
  if (view.resLane && !view.instanceKey) {
    if (termView === view) setTermEmpty(RES_LOG_EMPTY);
    return;
  }
  let data;
  try {
    data = view.laneIndex === 'shared'
      ? await invoke('shared.logs', { __root: view.root })
      : view.resLane
        ? await invoke('lane.instanceLogs', view.laneIndex, view.instanceKey, { __root: view.root })
        : await invoke('lane.logs', view.laneIndex, { __root: view.root });
  } catch {
    if (termView === view) setTermEmpty('Couldn’t read the run log.');
    return;
  }
  if (termView !== view || view.owned) return;
  view.command = data?.command || '';
  const emptyShared = () => {
    const sh = state.board?.shared;
    if (sh?.external) return 'Infrastructure is running outside Plenum.\nNo Plenum log output.';
    return 'No output yet.\nStart Infrastructure or a lane to stream logs here.';
  };
  const emptyText = view.laneIndex === 'shared'
    ? emptyShared()
    : view.resLane ? RES_LOG_EMPTY : 'No output yet.\nStart the lane to open its terminal.';
  // Drop log-tee's HH:MM:SS prefix: the terminal shows output as the program printed it.
  const text = (data?.lines || []).map((l) => String(l).replace(/^\d{2}:\d{2}:\d{2} /, '')).join('\r\n');
  if (text === view.logText) {
    if (!text) setTermEmpty(emptyText);
    return;
  }
  if (view.logText && text.startsWith(view.logText)) {
    laneTerm.write(text.slice(view.logText.length));
  } else {
    laneTerm.reset({ input: false });
    laneTerm.write(text);
  }
  view.logText = text;
  setTermEmpty(text ? '' : emptyText);
}

api?.onTerm?.((kind, p) => {
  const v = termView;
  const sameTarget = Boolean(
    v
    && p?.root === v.root
    && ((p?.lanePath && v.lanePath) ? p.lanePath === v.lanePath : String(p?.laneIndex) === String(v.laneIndex)),
  );
  if (!sameTarget) {
    if (kind === 'exit' && p?.root === state.board?.root) refresh().catch(() => {});
    return;
  }
  if (kind === 'data') {
    if (v.paused || el.runLog?.hidden) return;
    if (v.pending) { v.pending.push(p); return; }
    if (!v.owned) { attachTerm(v.laneIndex).catch(() => {}); return; }
    if (p.offset <= v.offset) return;
    laneTerm.write(p.data);
    v.offset = p.offset;
    setTermEmpty('');
    return;
  }
  if (kind === 'exit') {
    const matchesDrawer = Boolean(
      state.runLog
      && ((p?.lanePath && v?.lanePath) ? p.lanePath === v.lanePath : String(state.runLog.laneIndex) === String(p?.laneIndex)),
    );
    // Stopped, or the shell / run command ended: fall back to a fresh shell in the same drawer.
    if (matchesDrawer && !el.runLog?.hidden && p?.mode !== 'setup' && (!p?.destroyed || p?.stopped)) {
      v.live = false;
      attachTerm(v.laneIndex).catch(() => {});
      refresh().catch(() => {});
      return;
    }
    if (p?.destroyed) {
      if (v) {
        laneTerm?.reset({ input: false });
        termView = null;
      }
      if (matchesDrawer) {
        closeRunLog();
      }
      refresh().catch(() => {});
      paint();
      return;
    }
    v.live = false;
    laneTerm.term.options.disableStdin = true;
    if (p?.mode === 'setup' && matchesDrawer) {
      state.runLog.setupActive = false;
      if ((p.code != null && p.code !== 0) || p.signal) state.runLog.setupFailed = true;
    }
    refresh().catch(() => {});
    paintRunLog().catch(() => {});
  }
});

function closeRunLog() {
  state.runLog = null;
  runLogPaintGen += 1;
  if (runLogTimer) {
    clearInterval(runLogTimer);
    runLogTimer = null;
  }
  // Keep the xterm host; stop parsing/blinking until the drawer opens again.
  if (termView) termView.paused = true;
  laneTerm?.setPaused?.(true);
  if (el.runLog) {
    if (el.runLog.contains(document.activeElement)) document.activeElement.blur();
    el.runLog.hidden = true;
  }
  el.body?.classList.remove('with-run-log');
}

function openRunLog(laneIndex, opts = {}) {
  const idx = normalizeTermTarget(laneIndex);
  shellFailed.delete(`${state.board?.root}#${idx}`);
  if (opts.setupActive && state.runLog?.setupActive && state.runLog.laneIndex === idx && !el.runLog?.hidden) {
    if (opts.setupLabel) state.runLog.setupLabel = opts.setupLabel;
    paintRunLog().catch(() => {});
    return;
  }
  const setupMode = Boolean(opts.setupActive || opts.setupLabel);
  state.runLog = {
    laneIndex: idx,
    setupLabel: opts.setupLabel || '',
    setupActive: Boolean(opts.setupActive),
    setupFailed: false,
  };
  applyRunLogHeight();
  el.body.classList.add('with-run-log');
  if (!el.runLog) return;
  el.runLog.hidden = false;
  ensureRunLogShell();
  // Re-attach after a pause so PTY offset / scrollback stay honest (writes were dropped).
  // Keep pause until attach/refit so stray term.data cannot hit the pre-reset xterm.
  const needAttach = setupMode
    || !termView
    || termView.paused
    || termView.laneIndex !== idx
    || termView.root !== state.board?.root;
  if (needAttach) {
    attachTerm(idx).then(() => {
      if (termView) termView.paused = false;
      laneTerm?.setPaused?.(false);
    }).catch(() => {});
  } else {
    if (termView) termView.paused = false;
    laneTerm?.setPaused?.(false);
    requestAnimationFrame(() => laneTerm?.refit());
  }
  if (runLogTimer) clearInterval(runLogTimer);
  runLogTimer = setInterval(() => { paintRunLog().catch(() => {}); }, 750);
  paintRunLog().catch(() => {});
}

function toggleRunLog(laneIndex) {
  const idx = normalizeTermTarget(laneIndex);
  if (state.runLog && state.runLog.laneIndex === idx) {
    closeRunLog();
    return;
  }
  openRunLog(idx);
}

function runLogLaneOptions(cur) {
  // Same set as the sidebar's Lanes section: protected + prepared lanes (plain worktrees have no runner).
  const list = (state.board?.lanes || []).filter((l, i) => i === 0 || l.prepared || Number(l.index) === Number(cur));
  const hasShared = Boolean(state.board?.shared?.configured);
  const hasCur = (cur === 'shared' && hasShared) || list.some((l) => Number(l.index) === Number(cur));
  const opts = list.map((l) =>
    `<option value="${l.index}"${cur !== 'shared' && Number(l.index) === Number(cur) ? ' selected' : ''}>${esc(l.name)}</option>`);
  if (hasShared) {
    opts.unshift(`<option value="shared"${cur === 'shared' ? ' selected' : ''}>Infrastructure</option>`);
  }
  if (!hasCur && state.runLog?.setupLabel) {
    opts.unshift(`<option value="${cur}" selected>${esc(state.runLog.setupLabel)}</option>`);
  }
  return opts.join('');
}

/** One tab per instance log: the lane's own resources, then borrowed ones (labelled with their source). */
function runLogSourcesHTML(sources, cur) {
  if (!sources?.length) return '';
  const icons = state.board?.manifestSummary?.resourceIcons || {};
  const from = { baseline: 'the shared one', protected: 'Protected’s', shared: 'shared by every lane' };
  return `<div class="file-pane-modes run-log-res" role="group" aria-label="Resource logs">${sources.map((x) => {
    const note = x.own ? 'runs in this lane' : `${from[x.source] || x.source}, read only`;
    return `<button type="button" class="file-mode-btn${x.own ? '' : ' borrowed'}${x.key === cur ? ' on' : ''}" data-log-inst="${esc(x.key)}" aria-pressed="${x.key === cur}" title="${esc(`${x.resource} · ${note}`)}">${iconHTML(resourceIcon(icons[x.resource]), 'sm')}${esc(x.resource)}</button>`;
  }).join('')}</div>`;
}

function runLogSharedActsHTML(sh) {
  if (!sh?.configured) return '';
  const toggleBtn = sharedToggleBtnHTML(sh);
  const restartBtn = sh.external
    ? ''
    : `<button class="iconbtn" type="button" data-shared-act="restart" title="Restart infrastructure" aria-label="Restart infrastructure">${iconHTML('arrows-clockwise')}</button>`;
  return `<div class="run-log-acts lane-run">${toggleBtn}${restartBtn}</div>`;
}

/** Start/Stop · Test · services — same as the lane panel row, for the drawer header. */
function runLogActsHTML(l) {
  if (!l) return '';
  if (l.prepared === false && !l.isPrimary) {
    if (!state.board?.hasManifest) return '';
    return `<div class="run-log-acts lane-run"><button class="btn" type="button" data-act="repair" title="Repair">${iconHTML('gear-six', 'sm')}Repair</button></div>`;
  }
  if (!l.runnable) return '';
  const runToggle = runToggleHTML(l);
  const testTitle = l.lastTest
    ? `Test · last ${l.lastTest.ok ? 'passed' : 'failed'}`
    : 'Run tests';
  const services = `<button class="iconbtn" type="button" data-act="servicesMenu" aria-haspopup="menu" title="Open a service">${iconHTML('globe-simple')}${iconHTML('caret-down', 'sm')}</button>`;
  return `<div class="run-log-acts lane-run" data-run-lane="${l.index}">${runToggle}<button class="iconbtn" type="button" data-act="test" title="${esc(testTitle)}" aria-label="Test">${iconHTML('flask')}</button>${services}</div>`;
}

function bindRunLogActs() {
  if (!el.runLog) return;
  if (state.runLog?.laneIndex === 'shared') {
    el.runLog.querySelectorAll('.run-log-acts [data-shared-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handleSharedAction(btn.dataset.sharedAct);
      });
    });
    return;
  }
  const lane = laneByIndex(state.runLog?.laneIndex);
  if (!lane) return;
  el.runLog.querySelectorAll('.run-log-acts [data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.dataset.act === 'servicesMenu') {
        openServicesMenu(btn, lane);
        return;
      }
      handleAction(btn.dataset.act, lane, btn.dataset.url);
    });
  });
}

function bindRunLogResize(handle) {
  if (!handle || handle.dataset.bound === '1') return;
  handle.dataset.bound = '1';
  handle.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = readRunLogHeight();
    handle.classList.add('is-active');
    document.body.classList.add('is-row-resizing');
    const onMove = (ev) => {
      // Dragging the top edge up grows the drawer.
      persistRunLogHeight(startH + (startY - ev.clientY));
    };
    const onUp = () => {
      handle.classList.remove('is-active');
      document.body.classList.remove('is-row-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
  handle.addEventListener('dblclick', (e) => {
    e.preventDefault();
    persistRunLogHeight(RUN_LOG_H_DEFAULT);
  });
}

async function paintRunLog() {
  if (!state.runLog || !el.runLog) return;
  ensureRunLogShell();
  const gen = ++runLogPaintGen;
  const laneIndex = state.runLog.laneIndex;
  const view = termView;
  const isShared = laneIndex === 'shared';

  let tstat = null;
  let proc = null;
  let shStat = null;
  try {
    if (isShared) {
      shStat = await invoke('shared.status', { __root: state.board?.root });
    } else {
      [tstat, proc] = await Promise.all([invoke('term.status', ...pin(laneIndex)), invoke('lane.status', ...pin(laneIndex))]);
    }
  } catch { /* lane gone */ }
  if (gen !== runLogPaintGen || !state.runLog || state.runLog.laneIndex !== laneIndex) return;

  const otherRepo = view && view.root !== state.board?.root;
  if (isShared) {
    if (view && !view.pending && (otherRepo || view.laneIndex !== 'shared')) {
      await attachTerm('shared');
    } else if (view && !view.pending && !view.owned && view.laneIndex === 'shared') {
      await tailLogIntoTerm(view);
    }
    if (gen !== runLogPaintGen || !state.runLog) return;
    const sh = shStat || state.board?.shared || { configured: false, state: 'stopped' };
    const statusLabel = sharedStateLabel(sh).toLowerCase() || 'stopped';
    const dotCls = sh.state === 'failed'
      ? ' bad'
      : sh.state === 'starting'
        ? ' warn'
        : (sh.state === 'ready' || sh.state === 'external')
          ? ' on'
          : '';
    const cmd = sh.command || termView?.command || '';
    const metaBits = [statusLabel, cmd].filter(Boolean);
    const metaHtml = metaBits.length
      ? `<span class="run-log-meta" title="${esc(metaBits.join(' · '))}"><span class="dot${dotCls}" aria-hidden="true"></span>${metaBits.map(esc).join(' · ')}</span>`
      : '';
    const head = `
        <div class="title">Terminal</div>
        <label class="run-log-lane">
          <select class="select mono" data-run-log-lane aria-label="Lane">${runLogLaneOptions(laneIndex)}</select>
        </label>
        ${metaHtml}
        <span class="spacer"></span>
        ${runLogSharedActsHTML(sh)}
        <button class="btn" type="button" data-clear-run-log title="Clear the shared log">Clear</button>
        <button class="iconbtn" type="button" data-close-run-log title="Close" aria-label="Close">${iconHTML('x')}</button>`;
    const headNode = el.runLog.querySelector('.run-log-head');
    if (headNode.dataset.html === head) return;
    headNode.dataset.html = head;
    headNode.innerHTML = head;
    enhanceSelects(headNode);
    bindRunLogActs();
    headNode.querySelector('[data-close-run-log]')?.addEventListener('click', () => {
      closeRunLog();
      paint();
    });
    headNode.querySelector('[data-clear-run-log]')?.addEventListener('click', async () => {
      try {
        await invoke('shared.clearLogs', { __root: state.board?.root });
        laneTerm?.term.clear();
        if (termView && !termView.owned) termView.logText = '';
      } catch (err) {
        toast(String(err?.message || err || 'Couldn’t clear the shared log'), 'bad');
      }
    });
    headNode.querySelector('[data-run-log-lane]')?.addEventListener('change', (e) => {
      const next = normalizeTermTarget(e.target.value);
      if (next === state.runLog?.laneIndex) return;
      openRunLog(next);
      paint();
    });
    return;
  }

  // Resource lane: one tab per instance it uses (own first). Sources come from the registry, so a
  // stopped lane shows none and never an older run's log.
  const resLane = resourceLogLane(laneByIndex(laneIndex));
  let sources = null;
  if (resLane) {
    sources = await invoke('lane.logSources', ...pin(laneIndex)).catch(() => null);
    if (gen !== runLogPaintGen || !state.runLog || state.runLog.laneIndex !== laneIndex) return;
    const keys = (sources || []).map((x) => x.key);
    state.runLog.instance = keys.includes(state.runLog.instance) ? state.runLog.instance : (keys[0] ?? null);
  }
  // The pid registry, not the board: `plenum up` from a shell doesn't trigger a board refresh.
  const running = !!proc?.running;
  const elsewhere = running && !tstat?.live;
  // Switched to another repo tab with the drawer open: the view still points at the old repo.
  if (view && !view.pending && resLane && (otherRepo || view.laneIndex !== laneIndex || view.instanceKey !== state.runLog.instance)) {
    await attachTerm(laneIndex);
  } else if (view && !view.pending && (otherRepo || view.laneIndex !== laneIndex
    || (!!tstat?.live !== (view.owned && view.live) || (elsewhere && view.owned)))) {
    if (otherRepo || view.laneIndex !== laneIndex || tstat?.live || view.owned) await attachTerm(laneIndex);
  } else if (view && !view.pending && !view.owned && view.laneIndex === laneIndex) {
    if (!running && !resLane && !shellFailed.has(`${view.root}#${laneIndex}`)) await attachTerm(laneIndex);
    else await tailLogIntoTerm(view);
  }
  if (gen !== runLogPaintGen || !state.runLog) return;

  const boardLane = laneByIndex(laneIndex);
  const owned = !!termView?.owned && termView.laneIndex === laneIndex;
  const isSetup = Boolean(state.runLog?.setupActive || state.runLog?.setupFailed || tstat?.mode === 'setup');
  const setupLive = isSetup && ((owned && tstat?.live) || state.runLog?.setupActive);
  const setupMissingLane = !boardLane && (state.runLog?.setupActive || state.runLog?.setupFailed);
  const cmd = (owned ? tstat?.command : termView?.command) || '';
  const isStarting = running && proc?.state === 'starting';
  const status = resLane
    ? ({ ready: 'running', starting: 'starting…', failed: 'failed' }[proc?.state] || (running ? 'running' : 'stopped'))
    : setupLive
    ? 'running setup'
    : state.runLog?.setupFailed
      ? 'setup failed'
      : running
        ? (owned
          ? (tstat?.idle ? 'command ended · shell open' : (isStarting ? 'starting…' : 'running'))
          : (isStarting ? 'starting outside Plenum…' : 'started outside Plenum · output only'))
        : (owned && tstat?.mode === 'setup')
          ? 'setup complete'
          : (owned && tstat?.mode === 'shell' && !boardLane?.runnable)
            ? ''
          : (owned || termView?.logText ? 'stopped' : '');
  const dotOn = !isStarting && (setupLive || (running && !(owned && tstat?.idle)));
  const dotWarn = isStarting && !(owned && tstat?.idle);
  const dotBad = Boolean(state.runLog?.setupFailed);
  const dotCls = dotBad ? ' bad' : (dotWarn ? ' warn' : (dotOn ? ' on' : ''));
  const metaBits = [status, cmd].filter(Boolean);
  const metaHtml = metaBits.length
    ? `<span class="run-log-meta" title="${esc(metaBits.join(' · '))}"><span class="dot${dotCls}" aria-hidden="true"></span>${metaBits.map(esc).join(' · ')}</span>`
    : '';
  // ponytail: instance logs have no Clear; each one is reset when its instance starts.
  const clearBtn = setupMissingLane || resLane ? '' : '<button class="btn" type="button" data-clear-run-log title="Clear the terminal and the run log">Clear</button>';
  const head = `
      <div class="title">Terminal</div>
      <label class="run-log-lane">
        <select class="select mono" data-run-log-lane aria-label="Lane">${runLogLaneOptions(laneIndex)}</select>
      </label>
      ${resLane ? runLogSourcesHTML(sources, state.runLog.instance) : ''}
      ${metaHtml}
      <span class="spacer"></span>
      ${runLogActsHTML(boardLane)}
      ${clearBtn}
      <button class="iconbtn" type="button" data-close-run-log title="Close" aria-label="Close">${iconHTML('x')}</button>`;
  const headNode = el.runLog.querySelector('.run-log-head');
  if (headNode.dataset.html === head) return;
  // Header only — the terminal below survives every repaint.
  headNode.dataset.html = head;
  headNode.innerHTML = head;
  enhanceSelects(headNode);
  bindRunLogActs();
  headNode.querySelector('[data-close-run-log]')?.addEventListener('click', () => {
    closeRunLog();
    paint();
  });
  headNode.querySelectorAll('[data-log-inst]').forEach((btn) => btn.addEventListener('click', () => {
    if (!state.runLog || btn.dataset.logInst === state.runLog.instance) return;
    state.runLog.instance = btn.dataset.logInst;
    paintRunLog().catch(() => {});
  }));
  headNode.querySelector('[data-clear-run-log]')?.addEventListener('click', async () => {
    try {
      await invoke('lane.clearLogs', ...pin(state.runLog.laneIndex));
      laneTerm?.term.clear();
      if (termView && !termView.owned) termView.logText = '';
    } catch (err) {
      toast(String(err?.message || err || 'Couldn’t clear the run log'), 'bad');
    }
  });
  headNode.querySelector('[data-run-log-lane]')?.addEventListener('change', (e) => {
    const next = normalizeTermTarget(e.target.value);
    if (next === state.runLog?.laneIndex) return;
    openRunLog(next);
    paint();
  });
}

function jumpToCommitOnGraph(sha) {
  if (!sha) return;
  const hit = state.board?.commits?.find((c) => c.id === sha || c.id.startsWith(sha));
  if (hit) setSelectedLane(hit.lane);
  clearFileStage();
  state.changes = { kind: 'commit', sha: hit?.id || sha };
  state.changesPaintKey = '';
  state.changesTreePaintKey = '';
  parkCurrentLaneView();
  paint();
  requestAnimationFrame(() => {
    el.graph.querySelector('.active-commit')?.scrollIntoView({ block: 'nearest' });
  });
}

function closeFilePane() {
  clearFileStage();
  state.changesPaintKey = '';
  state.changesTreePaintKey = '';
  paintChanges();
}

function bindFilePaneChrome() {
  el.fileStage.querySelector('[data-file-pane-back]')?.addEventListener('click', closeFilePane);
  el.fileStage.querySelectorAll('[data-file-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.fileMode;
      if (!mode || mode === state.filePane?.mode) return;
      const next = { ...state.filePane, mode };
      if (mode === 'preview' && !next.view) {
        next.view = canStylePreview(next.path) ? 'preview' : 'source';
      }
      state.filePane = next;
      paintFilePane(state.filePane);
    });
  });
  el.fileStage.querySelectorAll('[data-file-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.fileView;
      if (!view || view === state.filePane?.view) return;
      state.filePane = { ...state.filePane, view };
      paintFilePane(state.filePane);
    });
  });
  // Editor button also bound in paintFilePane when present
}

function bindFilePaneJumps() {
  el.fileStage.querySelectorAll('[data-jump-sha]').forEach((node) => {
    const go = () => jumpToCommitOnGraph(node.dataset.jumpSha);
    // #77 a drag-select across blame text must not jump away
    node.addEventListener('click', () => { if (!window.getSelection()?.toString()) go(); });
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    });
  });
}

function bindHunkActions(pane, hunks) {
  const lane = laneByIndex(state.selectedLane);
  if (!lane) return;
  el.fileStage.querySelectorAll('[data-hunk-stage], [data-hunk-unstage]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.hunkStage ?? btn.dataset.hunkUnstage);
      const hunk = hunks[idx];
      if (!hunk) return;
      const reverse = btn.hasAttribute('data-hunk-unstage');
      const tabId = beginOp('applyHunk');
      if (!tabId) return;
      const root = state.board?.root;
      try {
        await drainWipBeforeOp(tabId, lane.index);
        const board = await invoke('lane.applyHunk', ...pin(lane.index, {
          path: pane.path,
          hunk: { header: hunk.header, lines: hunk.lines },
          reverse,
        }));
        settleBoard(tabId, root, board, { skipFilePane: true });
        toast(reverse ? 'Unstaged hunk' : 'Staged hunk', 'ok');
        paintFilePane({ ...pane });
      } catch { /* toasted */ }
      finally { endOp(tabId, 'applyHunk'); }
    });
  });
}

function filePaneStill(pane) {
  return state.filePane?.sha === pane.sha
    && state.filePane?.path === pane.path
    && state.filePane?.mode === pane.mode
    && state.filePane?.view === pane.view
    && state.filePane?.cwd === pane.cwd;
}

function normalizeFileMode(pane) {
  const wip = pane.sha === 'WORKTREE';
  const raw = pane.mode === 'read' ? 'preview' : pane.mode;
  if (wip) return raw === 'preview' ? 'preview' : 'diff';
  if (raw === 'blame' || raw === 'history' || raw === 'preview') return raw;
  return 'diff';
}

function previewViewFor(pane) {
  if (pane.view === 'source' || pane.view === 'preview') return pane.view;
  return canStylePreview(pane.path) ? 'preview' : 'source';
}

function previewCtx(pane) {
  const root = state.board?.root || '';
  return {
    path: pane.path,
    mediaUrl: (rel) => previewMediaUrl({
      cwd: pane.cwd || root,
      root,
      sha: pane.sha,
      filePath: rel,
    }),
  };
}

function binaryDiffCopy(filePath, { binary, tooLarge }) {
  if (tooLarge) return 'Diff too large. Use Editor.';
  if (binary && canStylePreview(filePath)) return 'This file can be viewed in Preview.';
  if (binary) return 'Binary file. Use Editor.';
  return '';
}

function bindPreviewLinks(body) {
  body.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const external = a.hasAttribute('data-preview-ext') || /^https?:\/\//i.test(href);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (external) invoke('os.openExternal', href).catch(() => {});
    });
  });
}

async function paintPreviewBody(pane, body) {
  const wip = pane.sha === 'WORKTREE';
  const shown = wip
    ? await invoke('file.workingShow', ...pin(pane.path, pane.cwd))
    : await invoke('file.preview', ...pin(pane.sha, pane.path));
  if (!filePaneStill(pane) || !body) return;
  if (shown.missing) {
    body.innerHTML = `<div class="fx-empty">${wip ? 'Missing on disk.' : 'Not in this commit.'}</div>`;
    return;
  }
  if (shown.tooLarge) {
    body.innerHTML = '<div class="fx-empty">File too large. Use Editor.</div>';
    return;
  }
  if (shown.binary) {
    body.innerHTML = '<div class="fx-empty">Binary file. Use Editor.</div>';
    return;
  }
  const kind = shown.kind || previewKindFromPath(pane.path);
  const view = previewViewFor(pane);
  const styled = canStylePreview(pane.path) && view === 'preview';
  if ((kind === 'image' || kind === 'video' || kind === 'pdf') && !styled) {
    body.innerHTML = renderFacts({ path: pane.path, kind, size: shown.size });
    return;
  }
  if (kind === 'image' || kind === 'video') {
    const src = previewMediaUrl({
      cwd: pane.cwd || state.board?.root,
      root: state.board?.root,
      sha: pane.sha,
      filePath: pane.path,
    });
    body.innerHTML = renderMediaPreview({ kind, src, path: pane.path });
    const media = body.querySelector('img, video');
    media?.addEventListener('error', () => {
      if (filePaneStill(pane) && body) {
        body.innerHTML = '<div class="fx-empty">Could not load preview. Use Editor.</div>';
      }
    });
    return;
  }
  if (kind === 'pdf') {
    const src = previewMediaUrl({
      cwd: pane.cwd || state.board?.root,
      root: state.board?.root,
      sha: pane.sha,
      filePath: pane.path,
    });
    body.innerHTML = renderPdfPreview({ src, path: pane.path });
    return;
  }
  if (styled && kind === 'markdown') {
    if (!String(shown.text || '').trim()) {
      body.innerHTML = '<div class="fx-empty">Empty file</div>';
      return;
    }
    body.innerHTML = `<article class="file-preview-md">${renderMarkdown(shown.text, previewCtx(pane))}</article>`;
    bindPreviewLinks(body);
    await paintMermaid(body);
    if (!filePaneStill(pane) || !body) return;
    bindPreviewLinks(body);
    return;
  }
  if (styled && kind === 'html') {
    if (!String(shown.text || '').trim()) {
      body.innerHTML = '<div class="fx-empty">Empty file</div>';
      return;
    }
    body.innerHTML = '<iframe class="file-preview-html" sandbox="" title="HTML preview"></iframe>';
    const frame = body.querySelector('iframe');
    if (frame) frame.srcdoc = rewriteHtmlAssets(shown.text, previewCtx(pane));
    return;
  }
  if (styled && kind === 'csv') {
    body.innerHTML = renderCsv(shown.text, pane.path);
    return;
  }
  if (styled && kind === 'mermaid') {
    if (!String(shown.text || '').trim()) {
      body.innerHTML = '<div class="fx-empty">Empty file</div>';
      return;
    }
    body.innerHTML = renderMermaidPreview(shown.text);
    await paintMermaid(body);
    if (!filePaneStill(pane) || !body) return;
    bindPreviewLinks(body);
    return;
  }
  body.innerHTML = `<pre class="file-read mono">${esc(shown.text)}</pre>`;
}

async function paintFilePane(pane) {
  const wip = pane.sha === 'WORKTREE';
  const mode = normalizeFileMode(pane);
  const view = previewViewFor(pane);
  const title = mode === 'blame' ? 'Blame' : mode === 'history' ? 'History' : mode === 'preview' ? 'File' : 'Diff View';
  const modeBtn = (id, label) =>
    `<button type="button" class="file-mode-btn${mode === id ? ' on' : ''}" data-file-mode="${id}" aria-pressed="${mode === id ? 'true' : 'false'}">${label}</button>`;
  const modes = wip
    ? `${modeBtn('diff', 'Diff')}${modeBtn('preview', 'Preview')}`
    : `${modeBtn('diff', 'Diff')}${modeBtn('preview', 'Preview')}${modeBtn('blame', 'Blame')}${modeBtn('history', 'History')}`;
  const nested = mode === 'preview' && canStylePreview(pane.path)
    ? `<div class="file-pane-modes" role="group" aria-label="Preview format">
        <button type="button" class="file-mode-btn${view === 'source' ? ' on' : ''}" data-file-view="source" aria-pressed="${view === 'source' ? 'true' : 'false'}">Source</button>
        <button type="button" class="file-mode-btn${view === 'preview' ? ' on' : ''}" data-file-view="preview" aria-pressed="${view === 'preview' ? 'true' : 'false'}">Rendered</button>
      </div>`
    : '';
  // #103 commit files have no cwd: a bare relative path resolved against / in the packaged app.
  const openPath = `${pane.cwd || state.board?.root}/${pane.path}`;
  el.body.classList.add('with-file-pane');
  el.fileStage.hidden = false;
  el.fileStage.innerHTML = `
    <div class="changes-head file-pane-head">
      <div class="title">${title}<small title="${esc(pane.path)}">${esc(pane.path)}</small></div>
      <div class="file-pane-modes" role="group" aria-label="File view mode">
        ${modes}
      </div>
      ${nested}
      <button class="btn" type="button" data-open-external title="Open in ${esc(editorName())}">${iconHTML(editorIcon(), 'sm')}${esc(editorName())}</button>
      <button class="iconbtn file-pane-back" type="button" data-file-pane-back title="Close (back to graph)" aria-label="Close file view">${iconHTML('x')}</button>
    </div>
    <div class="file-pane-body" role="region" aria-label="${esc(title)}" aria-busy="true"><div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w40"></div><div class="sk h14 w80"></div></div></div>`;
  bindFilePaneChrome();
  el.fileStage.querySelector('[data-open-external]')?.addEventListener('click', () => {
    invoke('os.openEditor', openPath).catch(() => {});
  });
  const rootKey = state.board?.root || '';
  const body = el.fileStage.querySelector('.file-pane-body');
  try {
    if (wip && mode === 'diff') {
      const data = await invoke('file.workingDiff', ...pin(pane.path, pane.cwd));
      if (!filePaneStill(pane) || !body) return;
      if (data.binary || data.tooLarge) {
        body.innerHTML = `<div class="fx-empty">${binaryDiffCopy(pane.path, data) || 'Binary file. Use Editor.'}</div>`;
      } else if (data.empty && !data.hunks?.length) {
        body.innerHTML = '<div class="fx-empty">No textual changes vs HEAD</div>';
      } else {
        body.innerHTML = `<div class="file-pane-diff">${renderDiffBody(data.hunks, { path: pane.path, hunkActions: true })}</div>`;
        bindHunkActions(pane, data.hunks || []);
      }
    } else if (mode === 'preview') {
      await paintPreviewBody(pane, body);
    } else if (mode === 'diff') {
      const cacheKey = `${rootKey}:${pane.sha}:${pane.path}:diff`;
      let data = lruGet(immutableFileLru, cacheKey);
      if (!data) {
        data = await invoke('file.diff', ...pin(pane.sha, pane.path));
        if (data) lruSet(immutableFileLru, cacheKey, data);
      }
      if (!filePaneStill(pane) || !body) return;
      if (data.binary || data.tooLarge) {
        const copy = data.tooLarge
          ? 'Diff too large. Use Editor.'
          : (binaryDiffCopy(pane.path, data) || 'Binary file. Use Editor.');
        body.innerHTML = `<div class="fx-empty">${copy}</div>`;
      } else {
        body.innerHTML = `<div class="file-pane-diff">${renderDiffBody(data.hunks, { path: pane.path })}</div>`;
      }
    } else if (mode === 'history') {
      const history = await invoke('file.history', ...pin(pane.path));
      if (!filePaneStill(pane) || !body) return;
      body.innerHTML = `<div class="file-history">${renderHistoryList(history, pane.sha)}</div>`;
      bindFilePaneJumps();
    } else {
      const blameKey = `${rootKey}:${pane.sha}:${pane.path}:blame`;
      const showKey = `${rootKey}:${pane.sha}:${pane.path}:show`;
      const cachedBlame = lruGet(immutableFileLru, blameKey);
      const cachedShow = lruGet(immutableFileLru, showKey);
      const [history, blame, shown] = await Promise.all([
        invoke('file.history', ...pin(pane.path)),
        cachedBlame ? Promise.resolve(cachedBlame) : invoke('file.blame', ...pin(pane.sha, pane.path)).then((b) => { if (b) lruSet(immutableFileLru, blameKey, b); return b; }),
        cachedShow ? Promise.resolve(cachedShow) : invoke('file.show', ...pin(pane.sha, pane.path)).then((s) => { if (s) lruSet(immutableFileLru, showKey, s); return s; }),
      ]);
      if (!filePaneStill(pane) || !body) return;
      body.innerHTML = `
        <div class="file-pane-split">
          <div class="file-history">${renderHistoryList(history, pane.sha)}</div>
          ${renderBlameBody(shown.text, blame.blocks)}
        </div>`;
      bindFilePaneJumps();
    }
  } catch {
    if (filePaneStill(pane) && body) {
      body.innerHTML = `<div class="fx-empty">Could not load ${esc(title.toLowerCase())}</div>`;
    }
  } finally {
    if (filePaneStill(pane) && body) body.removeAttribute('aria-busy');
  }
}

function bindCommitChord(textarea, onCommit, { enterCommits = false } = {}) {
  textarea.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if ((e.metaKey || e.ctrlKey) || (enterCommits && !e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      onCommit();
    }
  });
}

function bindWipCommitFields() {
  el.graph.querySelectorAll('[data-wip-msg]').forEach((input) => {
    const laneIdx = Number(input.dataset.wipMsg);
    if (!laneByIndex(laneIdx)) return;
    input.value = laneCommitDraft(state.laneViews, laneIdx, state.selectedLane, state.commitDraft);
    const openWip = () => {
      if (state.changes?.kind === 'wip' && state.changes.laneIndex === laneIdx) return;
      setSelectedLane(laneIdx);
      clearFileStage();
      state.changes = { kind: 'wip', laneIndex: laneIdx };
      state.changesPaintKey = '';
      state.changesTreePaintKey = '';
      parkCurrentLaneView();
      paint();
      el.graph.querySelector(`[data-wip-msg="${laneIdx}"]`)?.focus();
    };
    const doCommit = async () => {
      const curLane = laneByIndex(laneIdx);
      if (!curLane) return;
      const tabId = beginOp('commit');
      if (!tabId) return;
      input.classList.add('busy');
      input.disabled = true;
      input.setAttribute('aria-busy', 'true');
      try {
        await commitLaneMessage(curLane, input.value);
      } catch { /* toasted */ }
      finally {
        if (input.isConnected) {
          input.classList.remove('busy');
          input.disabled = false;
          input.removeAttribute('aria-busy');
        }
        endOp(tabId, 'commit');
      }
    };
    input.addEventListener('click', (e) => {
      e.stopPropagation();
      openWip();
    });
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('input', () => {
      setLaneCommitDraft(state, laneIdx, input.value);
      const ta = el.changes.querySelector('.commit-msg');
      if (ta && state.changes?.kind === 'wip' && state.changes.laneIndex === laneIdx) {
        ta.value = input.value;
      }
    });
    bindCommitChord(input, doCommit, { enterCommits: true });
  });
}

/** `paths` omitted → stage-all then commit; `[]` → index only; `[…]` → path-scoped. */
/** ⌥ held right now. Commits made while holding it skip the account's checks. */
let altHeld = false;
for (const ev of ['keydown', 'keyup', 'pointerdown']) window.addEventListener(ev, (e) => { altHeld = e.altKey; }, true);
window.addEventListener('blur', () => { altHeld = false; });

/** Message problems and secret values the account's conventions catch. Resolves true to commit anyway. */
function commitCheckSheet(problems) {
  const blocking = problems.some((p) => p.level === 'block');
  const style = problems.find((p) => p.kind === 'style');
  const secret = problems.find((p) => p.kind === 'secret');
  const unchecked = problems.find((p) => p.kind === 'unchecked');
  const where = (h) => (h.where === 'message' ? 'the message' : h.where);
  const secretBody = secret ? `Changes include the value of ${secret.hits.map((h) => `${h.key} (in ${where(h)})`).join(', ')}. Remove it before committing.` : '';
  const uncheckedBody = unchecked
    ? (unchecked.files?.length ? `Too large to check for secret values: ${unchecked.files.join(', ')}.` : `Plenum couldn’t check this commit for secret values (${unchecked.reason || 'unknown error'}).`)
    : '';
  const styleBody = style ? 'Conventional commits start with a type, like feat: or fix:, before the summary.' : '';
  const title = secret ? 'Secret value in commit' : unchecked ? 'Commit not checked for secrets' : 'Message doesn’t match Conventional commits';
  return new Promise((resolve) => {
    openSheet(`
      <form class="modal confirm-sheet commit-check" role="dialog" aria-labelledby="commit-check-title">
        <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Conventions</div>
        <h1 id="commit-check-title">${esc(title)}</h1>
        ${secretBody ? `<p>${esc(secretBody)}</p>` : ''}${uncheckedBody ? `<p>${esc(uncheckedBody)}</p>` : ''}${styleBody ? `<p>${esc(styleBody)}</p>` : ''}
        <div class="row-end">
          <button class="btn" type="button" data-cancel>${secret || unchecked ? 'Cancel' : 'Edit message'}</button>
          <button class="btn danger" type="submit"${blocking ? ' disabled' : ''}>${blocking ? 'Hold ⌥ to commit anyway' : 'Commit anyway'}</button>
        </div>
      </form>`);
    const form = el.sheetLayer.querySelector('form.commit-check');
    const go = form.querySelector('[type=submit]');
    const paintAlt = (e) => {
      if (!blocking) return;
      go.disabled = !e.altKey;
      go.textContent = e.altKey ? 'Commit anyway' : 'Hold ⌥ to commit anyway';
    };
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      window.removeEventListener('keydown', paintAlt, true);
      window.removeEventListener('keyup', paintAlt, true);
      mo.disconnect();
      closeSheet();
      resolve(v);
    };
    window.addEventListener('keydown', paintAlt, true);
    window.addEventListener('keyup', paintAlt, true);
    form.addEventListener('submit', (e) => { e.preventDefault(); if (!go.disabled) finish(true); });
    form.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
    const mo = new MutationObserver(() => { if (!el.sheetLayer.contains(form)) finish(false); });
    mo.observe(el.sheetLayer, { childList: true });
    form.querySelector('[data-cancel]').focus();
  });
}

/** Signed in: add trailers and run the account's checks. Returns the message to commit, or null to stop. */
async function commitPreflight(lane, msg, paths, { secretsOnly = false } = {}) {
  const conv = accountConventions();
  if (!conv) return msg;
  const force = altHeld;
  let res;
  try { res = await api.invoke('lane.checkCommit', ...pin(lane.index, { message: msg, paths })); } catch (err) {
    const reason = cleanIpcError(err, 'unknown error');
    if (force || conv.secretCheck !== 'block') {
      if (!force) toast(`Commit checks didn’t run: ${reason}`, 'warn');
      return msg;
    }
    // A secret check that can't run doesn't pass: committing anyway takes ⌥, like a hit.
    return (await commitCheckSheet([{ kind: 'unchecked', level: 'block', reason }])) ? msg : null;
  }
  const problems = (res?.problems || []).filter((p) => !secretsOnly || p.kind !== 'style');
  if (force || !problems.length) return res?.message || msg;
  return (await commitCheckSheet(problems)) ? res.message : null;
}

async function commitLaneMessage(lane, message, paths, { reopen } = {}) {
  let msg = String(message || '').trim();
  if (!msg) {
    toast('Commit message required', 'bad');
    return false;
  }
  const tabId = state.store.activeId;
  const root = state.board?.root;
  await drainWipBeforeOp(tabId, lane.index); // check exactly what gets committed
  msg = await commitPreflight(lane, msg, paths);
  if (msg == null) {
    reopen?.();
    return false;
  }
  // The check sheet waits on the user: never commit into a tab they switched to meanwhile.
  if (state.store.activeId !== tabId || state.board?.root !== root) {
    toast('Switched projects, so nothing was committed.', 'warn');
    return false;
  }
  const board = await invoke('lane.commit', ...pin(lane.index, msg, paths));
  if (state.selectedLane === lane.index) state.commitDraft = '';
  if (state.changes?.kind === 'wip' && state.changes.laneIndex === lane.index) closeChanges();
  else if (state.selectedLane === lane.index) parkCurrentLaneView();
  else state.laneViews = putLaneView(state.laneViews, lane.index, emptyLaneView());
  if (!settleBoard(tabId, root, board)) return true;
  state.flashMarks.add(lane.index);
  const tip = board.lanes.find((l) => l.index === lane.index)?.head;
  if (tip) {
    pushUndo(`commit on ${lane.name}`, tabId, async () => {
      const back = await invoke('undo.uncommit', ...pin(lane.index, tip));
      setLaneCommitDraft(state, lane.index, msg);
      return back;
    });
  }
  toast(`Committed on ${lane.name}`, 'ok', {
    undo: Boolean(tip),
    detail: tip ? String(msg).split('\n')[0].slice(0, 72) : null,
  });
  return true;
}

async function revertWorkingFiles(lane, paths, { confirmed = false } = {}) {
  const names = paths.length === 1 ? paths[0] : `${paths.length} files`;
  const allDirty = (lane.dirtyFiles || []).length > 0
    && paths.length >= (lane.dirtyFiles || []).length;
  if (!confirmed) {
    if (allDirty) {
      openDiscardAllSheet(lane, paths);
      return;
    }
    if (!window.confirm(`Discard uncommitted changes to ${names}?`)) return;
  }
  const tabId = beginOp('revert');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    // Private snapshot first: it is what ⌘Z restores from.
    const snap = await api.invoke('undo.snapshot', ...pin(lane.index, paths)).catch(() => null);
    const board = await invoke('lane.revert', ...pin(lane.index, paths));
    if (snap) pushUndo(`discard ${names}`, tabId, () => invoke('undo.restorePaths', ...pin(lane.index, { sha: snap.sha, paths })));
    if (!settleBoard(tabId, root, board)) return;
    state.selectedWipEntries.delete(lane.index);
    state.filePane = null;
    toast(paths.length === 1 ? `Discarded ${paths[0]}` : `Discarded ${paths.length} files`, 'ok', { undo: Boolean(snap) });
    if (state.changes?.kind === 'wip' && state.changes.laneIndex === lane.index) paintChanges();
  } catch { /* toasted */ }
  finally { endOp(tabId, 'revert'); }
}

function openDiscardAllSheet(lane, paths) {
  const n = paths?.length || (lane.dirtyFiles || []).length;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="discard-all-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Discard all</div>
      <h1 id="discard-all-title">Discard ${n} uncommitted path${n === 1 ? '' : 's'}</h1>
      <p>Restores tracked files to HEAD and removes matching untracked paths. Tip stays put.</p>
      <label class="check"><input type="checkbox" name="ack" /> I get it. Discard all local changes.</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit" data-discard-all-go disabled>Discard all</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const go = form.querySelector('[data-discard-all-go]');
  form.querySelector('[name=ack]')?.addEventListener('change', (e) => { go.disabled = !e.target.checked; });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!form.querySelector('[name=ack]')?.checked) return;
    const list = paths?.length ? paths : (lane.dirtyFiles || []).map((f) => f.path);
    closeSheet();
    await revertWorkingFiles(lane, list, { confirmed: true });
  });
}

function wipSelectedPaths(lane, selected) {
  const files = lane?.dirtyFiles || [];
  if (!selected?.size) return files.map((f) => f.path);
  const paths = new Set();
  for (const entry of selected) {
    if (entry.startsWith('f:')) paths.add(entry.slice(2));
    if (entry.startsWith('d:')) {
      const dir = entry.slice(2);
      for (const file of files) if (file.path.startsWith(`${dir}/`)) paths.add(file.path);
    }
  }
  return [...paths];
}

function bindChangesTree(basePath, { onFile, onRevert, onTreeRevert } = {}) {
  const closeChangesBtn = el.changes.querySelector('[data-close-changes]');
  if (closeChangesBtn && !closeChangesBtn.dataset.closeBound) {
    closeChangesBtn.dataset.closeBound = '1';
    closeChangesBtn.addEventListener('click', () => {
      closeChanges();
      paint();
    });
  }
  const toggleDirtyDir = (key) => {
    const laneIndex = state.changes?.laneIndex;
    if (laneIndex != null) state.wipSelectionAnchor.set(laneIndex, null);
    if (state.collapsedDirs.has(key)) state.collapsedDirs.delete(key);
    else state.collapsedDirs.add(key);
    paintChanges({ skipFilePane: true });
  };
  // Whole folder row expands/collapses (#151); caret alone was too small a target.
  el.changes.querySelectorAll('.fx-folder-row').forEach((row) => {
    const key = row.querySelector('[data-dir]')?.dataset.dir;
    if (!key) return;
    row.addEventListener('click', (e) => {
      // WIP trees: ⌘/Ctrl/Shift+click still multi-selects the folder for revert / (un)stage.
      if (row.dataset.selectDir && (e.metaKey || e.ctrlKey || e.shiftKey)) return;
      e.preventDefault();
      toggleDirtyDir(key);
    });
  });
  el.changes.querySelectorAll('[data-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filePath = btn.dataset.file;
      // Clicking the file that is already open closes it.
      if (onFile && state.filePane?.path === filePath) closeFilePane();
      else if (onFile) onFile(filePath);
      else invoke('os.openEditor', `${basePath}/${filePath}`);
    });
  });
  const rows = [...el.changes.querySelectorAll('[data-select-file], [data-select-dir]')];
  const keyOf = (row) => row.dataset.selectFile ? `f:${row.dataset.selectFile}` : `d:${row.dataset.selectDir}`;
  const select = (row, e) => {
    const laneIndex = state.changes?.laneIndex;
    if (laneIndex == null) return;
    const key = keyOf(row);
    let selected = new Set(state.selectedWipEntries.get(laneIndex) || []);
    if (e.shiftKey) {
      const anchorKey = state.wipSelectionAnchor.get(laneIndex) || key;
      const start = rows.findIndex((item) => keyOf(item) === anchorKey);
      const end = rows.indexOf(row);
      if (!e.metaKey && !e.ctrlKey) selected.clear();
      rows.slice(Math.min(start < 0 ? end : start, end), Math.max(start < 0 ? end : start, end) + 1).forEach((item) => selected.add(keyOf(item)));
    } else if (e.metaKey || e.ctrlKey) {
      if (selected.has(key)) selected.delete(key); else selected.add(key);
      state.wipSelectionAnchor.set(laneIndex, key);
    } else {
      selected = new Set([key]);
      state.wipSelectionAnchor.set(laneIndex, key);
    }
    state.selectedWipEntries.set(laneIndex, selected);
    paintChanges({ skipFilePane: true });
  };
  rows.forEach((row) => {
    row.addEventListener('click', (e) => {
      // Folder plain-click toggles expand; modifiers (and file rows) select.
      if (row.dataset.selectDir && !(e.metaKey || e.ctrlKey || e.shiftKey)) return;
      select(row, e);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      select(row, e);
    });
  });
  // Read-only trees (commit view) have no select rows: Copy path on the file button.
  el.changes.querySelectorAll('[data-file]').forEach((btn) => {
    if (btn.closest('[data-select-file]')) return;
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const { menu, add } = ctxMenuAt(e.clientX, e.clientY);
      add('Copy path', () => copyText(btn.dataset.file, 'path'), { icon: 'files' });
      attachCtxMenu(menu);
    });
  });
  if (onRevert) rows.forEach((row) => row.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    const key = keyOf(row);
    let selected = state.selectedWipEntries.get(state.changes?.laneIndex) || new Set();
    if (!selected.has(key)) {
      selected = new Set([key]);
      state.selectedWipEntries.set(state.changes?.laneIndex, selected);
      state.wipSelectionAnchor.set(state.changes?.laneIndex, key);
      row.classList.add('selected');
      row.setAttribute('aria-selected', 'true');
    }
    const paths = wipSelectedPaths(laneByIndex(state.changes?.laneIndex), selected.has(key) ? selected : new Set([key]));
    const { menu, add, addSep } = ctxMenuAt(e.clientX, e.clientY);
    add(paths.length > 1 ? `Copy ${paths.length} paths` : 'Copy path', () => copyText(paths.join('\n'), paths.length > 1 ? `${paths.length} paths` : 'path'), { icon: 'files' });
    addSep();
    const folderName = key.startsWith('d:') ? key.slice(2).split('/').pop() : '';
    const label = selected.size === 1 && folderName
      ? `Discard folder “${folderName}”…`
      : paths.length > 1 ? `Discard ${paths.length} selected files…` : 'Discard changes…';
    add(label, () => onRevert(paths), { icon: 'arrow-counter-clockwise', danger: true });
    attachCtxMenu(menu);
  }));
  if (onTreeRevert) el.changes.querySelector('.changes-tree')?.addEventListener('contextmenu', (e) => {
    if (e.target.closest('[data-select-file], [data-select-dir]')) return;
    e.preventDefault();
    const { menu, add } = ctxMenuAt(e.clientX, e.clientY);
    add('Discard all changes…', onTreeRevert, { icon: 'arrow-counter-clockwise', danger: true });
    attachCtxMenu(menu);
  });
}

function applyOptimisticOrRollbackBoard(tabId, root, board) {
  if (!board) return;
  if (state.store.activeId === tabId) {
    state.board = mergeTieredBoard(board, state.board) || board;
    paint({ skipGraph: true, skipFilePane: true });
    return;
  }
  const w = state.warmTabs.get(tabId);
  if (w && (!root || w.path === root || board.root === w.path)) {
    w.board = mergeTieredBoard(board, w.board) || board;
  }
}

function runWipStage(lane, channel, paths) {
  const act = channel === 'lane.stage' ? 'stage' : 'unstage';
  const tabId = state.store.activeId;
  const root = state.board?.root;
  if (!tabId || !root || !state.board) return Promise.resolve();
  // Do not hold `state.opsByTab` so rapid clicks queue instead of dropping, and `⌘↩`/Stash can claim `beginOp`.
  if (state.opsByTab.has(tabId)) {
    toast('Wait for the current operation to finish');
    return Promise.resolve();
  }
  const baseBoard = state.board;
  return wipQueue.enqueue({
    tabId,
    laneIndex: lane.index,
    op: { action: act, paths },
    baseBoard,
    runIpc: (cur) => api.invoke(channel, ...pin(lane.index, cur.paths)),
    onOptimistic: (optBoard) => applyOptimisticOrRollbackBoard(tabId, root, optBoard),
    onSettle: (finalBoard) => {
      const prevLane = laneByIndex(lane.index);
      const nextLane = finalBoard?.lanes?.find((l) => l.index === lane.index);
      const wipRowChanged = (prevLane?.dirty > 0) !== (nextLane?.dirty > 0) || prevLane?.head !== nextLane?.head;
      settleBoard(tabId, root, finalBoard, { skipGraph: !wipRowChanged, skipFilePane: true, fromWip: true });
    },
    onRollback: (rollbackBoard, err) => {
      if (rollbackBoard) {
        boardSeq.bump(tabId);
        applyOptimisticOrRollbackBoard(tabId, root, rollbackBoard);
      } else {
        refresh().catch(() => {});
      }
      const msg = cleanIpcError(err, 'Could not update staging');
      toast(msg, 'bad');
    },
  }).catch(() => {});
}

function bindWipStageActions(lane) {
  const stagePaths = (paths) => {
    const list = paths?.length ? paths : undefined;
    return runWipStage(lane, 'lane.stage', list || []);
  };
  const unstagePaths = (paths) => {
    const list = paths?.length ? paths : undefined;
    return runWipStage(lane, 'lane.unstage', list || []);
  };
  el.changes.querySelectorAll('[data-stage-file]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      stagePaths([btn.dataset.stageFile]);
    });
  });
  el.changes.querySelectorAll('[data-unstage-file]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      unstagePaths([btn.dataset.unstageFile]);
    });
  });
  el.changes.querySelector('[data-stage-all]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const unstaged = (lane.dirtyFiles || []).filter((f) => dirtyIsUnstaged(f.code));
    const keep = unstaged.filter((f) => !uncommittableReason(f.path, f.code));
    // Greyed-out files stay out of "Stage all"; stage them one by one if they really belong.
    // Never pass [] when something was skipped: [] means "everything" downstream.
    if (keep.length === unstaged.length) stagePaths([]);
    else if (keep.length) stagePaths(keep.map((f) => f.path));
  });
  el.changes.querySelector('[data-ignore-junk]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    ignoreJunkFiles(lane);
  });
  el.changes.querySelector('[data-unstage-all]')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    unstagePaths([]);
  });
}

async function ignoreJunkFiles(lane) {
  const paths = (lane.dirtyFiles || []).filter((f) => uncommittableReason(f.path, f.code)).map((f) => f.path);
  if (!paths.length) return;
  try {
    const added = await invoke('repo.excludePaths', lane.path, paths, ...pin());
    await refresh();
    if (!added?.length) return;
    toast(`Ignored ${paths.length} file${paths.length === 1 ? '' : 's'} in this repo (all lanes)`, 'ok', {
      detail: `Added to .git/info/exclude: ${added.join(', ')}`,
      action: {
        label: 'Undo',
        run: async () => {
          await invoke('repo.unexcludeLines', lane.path, added, ...pin());
          await refresh();
        },
      },
    });
  } catch (err) {
    toast(cleanIpcError(err, 'Could not ignore files'), 'bad');
  }
}

function bindWipSectionResize() {
  const handle = el.changes.querySelector('[data-wip-resize]');
  const staged = el.changes.querySelector('[data-wip-section="staged"]');
  const unstaged = el.changes.querySelector('[data-wip-section="unstaged"]');
  const split = el.changes.querySelector('[data-wip-split]');
  if (!handle || !staged || !unstaged || !split) return;
  const apply = (topH) => {
    const total = split.clientHeight - handle.offsetHeight;
    const nextUnstaged = clampWipSectionHeight(topH, { max: Math.max(WIP_SECTION_HEIGHT_MIN, total - WIP_SECTION_HEIGHT_MIN) });
    const nextStaged = clampWipSectionHeight(total - nextUnstaged);
    unstaged.style.flexBasis = `${nextUnstaged}px`;
    staged.style.flex = `1 1 ${nextStaged}px`;
    writeWipSectionHeights({ staged: nextStaged, unstaged: nextUnstaged });
  };
  const onMove = (clientY, startY, startH) => {
    apply(startH + (clientY - startY));
  };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = unstaged.offsetHeight;
    handle.setPointerCapture?.(e.pointerId);
    const move = (ev) => onMove(ev.clientY, startY, startH);
    const up = () => {
      handle.releasePointerCapture?.(e.pointerId);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    apply(unstaged.offsetHeight + (e.key === 'ArrowUp' ? -12 : 12));
  });
}

/** #191 Unstaged above Staged; both sections always show, an empty side says so. */
function renderWipSections(files, selected) {
  const staged = files.filter((f) => dirtyIsStaged(f.code));
  const unstaged = files.filter((f) => dirtyIsUnstaged(f.code));
  const junk = unstaged.filter((f) => uncommittableReason(f.path, f.code));
  const heights = readWipSectionHeights();
  const body = (list, mode, empty) => (list.length
    ? renderFileList(list, true, selected, mode)
    : `<div class="fx-empty">${empty}</div>`);
  const stageAllTitle = junk.length ? `Stage all (skips ${junk.length} greyed-out file${junk.length === 1 ? '' : 's'})` : 'Stage all';
  const ignoreLine = junk.length
    ? `<div class="fx-ignore-line">${junk.length} file${junk.length === 1 ? ' looks' : 's look'} local or generated · <button type="button" class="link-btn" data-ignore-junk title="${esc(`Hide in this repo (all lanes) via info/exclude: ${junk.map((f) => f.path).join(', ')}`)}">Ignore</button></div>`
    : '';
  return `<div class="changes-split" data-wip-split>
    <div class="fx-section" role="group" aria-label="Unstaged" data-wip-section="unstaged" style="flex-basis:${heights.unstaged}px">
      <div class="fx-section-label">Unstaged · ${unstaged.length}
        ${unstaged.length ? `<button class="iconbtn fx-stage-act" type="button" data-stage-all title="${esc(stageAllTitle)}" aria-label="${esc(stageAllTitle)}">${iconHTML('plus', 'sm')}</button>` : ''}
      </div>
      <div class="fx-scroll" data-wip-scroll="unstaged">${body(unstaged, 'stage', 'Nothing unstaged')}</div>
      ${ignoreLine}
    </div>
    <div class="changes-split-resize" data-wip-resize role="separator" aria-orientation="horizontal" aria-label="Resize unstaged and staged" tabindex="0"></div>
    <div class="fx-section" role="group" aria-label="Staged" data-wip-section="staged" style="flex:1 1 ${heights.staged}px">
      <div class="fx-section-label">Staged · ${staged.length}
        ${staged.length ? `<button class="iconbtn fx-stage-act" type="button" data-unstage-all title="Unstage all" aria-label="Unstage all">${iconHTML('minus', 'sm')}</button>` : ''}
      </div>
      <div class="fx-scroll" data-wip-scroll="staged">${body(staged, 'unstage', 'Nothing staged')}</div>
    </div>
  </div>`;
}

/** Header toggle + quiet check line for the WIP panel, updated in place without remounting the tree. */
function syncWipChrome(lane) {
  if (!lane) return;
  const icons = el.changes.querySelector('.changes-view-icons');
  if (icons) icons.outerHTML = changesViewIconsHTML();
  const checks = el.changes.querySelector('[data-wip-checks]');
  if (checks) checks.innerHTML = wipChecksHTML(lane);
}

/** Ref state that can change a commit's facts (push, fetch, new lane, merge). */
function commitFactsSig() {
  const b = state.board;
  if (!b) return '';
  return `${(b.branches || []).map((x) => `${x.name}@${x.head || ''}`).join(',')}|${(b.lanes || []).map((l) => `${l.branch || ''}@${l.head || ''}`).join(',')}`;
}

function commitFactsHTML(facts) {
  const { refs = [], hasRemote, test } = facts;
  const lanes = (state.board?.lanes || []).map((l) => ({ name: l.name, branch: l.branch, protected: l.isPrimary }));
  const d = deriveCommitFacts({ refs, lanes, protectedBranch: state.board?.teamBranch || '' });
  const item = (icon, text, cls = '', title = '') => `<span class="fact ${cls}"${title ? ` title="${esc(title)}"` : ''}>${iconHTML(icon, 'sm')}<span class="fact-text">${esc(text)}</span></span>`;
  const parts = [];
  if (d.branch) parts.push(item(d.onProtected ? 'shield-check' : 'git-branch', d.branch, 'branch', d.onProtected ? 'On the protected branch' : `On ${d.branch}`));
  else if (!refs.length) parts.push(item('git-commit', 'not on any branch', '', 'No branch contains this commit'));
  if (hasRemote && refs.length) {
    parts.push(d.pushed
      ? item('cloud', 'pushed', '', 'A remote branch contains this commit')
      : item('cloud-arrow-up', 'not pushed', 'ink', 'No remote branch contains this commit yet'));
  }
  if (test) parts.push(test.ok
    ? item('flask', 'tests passed', '', 'lane.test passed on exactly this tree')
    : item('flask', 'tests failed', 'danger', 'lane.test failed on exactly this tree'));
  if (d.lanesBehind.length) {
    const n = d.lanesBehind.length;
    parts.push(item('stack', `${n} lane${n === 1 ? '' : 's'} behind`, 'warn end', `Not in: ${d.lanesBehind.join(', ')}`));
  }
  return parts.join('');
}

/** Load the status bar facts for the commit on screen. Stale replies (fast j/k) are dropped. */
let commitFactsGen = 0;
async function refreshCommitFacts(sha) {
  const bar = el.changes.querySelector('[data-commit-facts]');
  if (!bar || !sha) return;
  const sig = `${sha}|${commitFactsSig()}`;
  if (state.commitFacts?.sig === sig) {
    bar.innerHTML = state.commitFacts.html;
    return;
  }
  const gen = ++commitFactsGen;
  try {
    const facts = await invoke('commit.facts', ...pin(sha));
    if (gen !== commitFactsGen || state.changes?.kind !== 'commit' || state.changes.sha !== sha) return;
    const html = commitFactsHTML(facts || {});
    state.commitFacts = { sig, html };
    const live = el.changes.querySelector('[data-commit-facts]');
    if (live) live.innerHTML = html;
  } catch {
    if (gen === commitFactsGen) {
      const live = el.changes.querySelector('[data-commit-facts]');
      if (live) live.innerHTML = '';
    }
  }
}

async function paintChanges({ skipFilePane = false } = {}) {
  const view = state.changes;
  if (!view) {
    closeChanges();
    return;
  }
  const key = changesKey(view);
  if (key && key === state.changesPaintKey && !el.changes.hidden) {
    layout.remountChanges();
    return;
  }
  // #154 Opening another file only changes the highlight + file pane — keep the tree mounted.
  const treeKey = changesTreeKey(view);
  const prevTreeKey = state.changesTreePaintKey || '';
  bindChangesViewToggle();
  if (treeKey && treeKey === prevTreeKey && !el.changes.hidden && el.changes.querySelector('.changes-tree')) {
    state.changesPaintKey = key;
    syncOpenFileHighlight();
    if (view.kind === 'wip') syncWipChrome(laneByIndex(view.laneIndex));
    else if (view.kind === 'commit') refreshCommitFacts(view.sha);
    layout.remountChanges();
    const pane = activeFilePane();
    if (!pane) clearFileStage();
    else if (!skipFilePane) await paintFilePane(pane);
    return;
  }
  const savedScroll = rememberChangesTreeScroll();
  state.changesPaintKey = key;
  state.changesTreePaintKey = treeKey;
  el.changes.hidden = false;
  el.body.classList.add('with-changes');
  if (!activeFilePane()) clearFileStage();

  if (view.kind === 'wip') {
    const lane = laneByIndex(view.laneIndex);
    if (!lane?.dirty) {
      closeChanges();
      return;
    }
    const files = lane.dirtyFiles || [];
    const selected = state.selectedWipEntries.get(lane.index) || new Set();
    state.selectedWipEntries.set(lane.index, selected);
    const totals = sumStats(files);
    const fileLabel = `${files.length} file${files.length === 1 ? '' : 's'}`;
    const treeHtml = files.length ? renderWipSections(files, selected) : '<div class="fx-empty">No uncommitted files</div>';
    const treeBindOpts = {
      onFile: (filePath) => {
        state.filePane = { sha: 'WORKTREE', cwd: lane.path, path: filePath, mode: 'diff' };
        paintChanges();
      },
      onRevert: (paths) => revertWorkingFiles(lane, paths),
      onTreeRevert: () => revertWorkingFiles(lane, files.map((f) => f.path)),
    };
    const wipMounted = Boolean(el.changes.dataset.wipLane)
      && !el.changes.hidden
      && Boolean(el.changes.querySelector('.changes-tree'))
      && Boolean(el.changes.querySelector('.changes-foot .commit-msg'));
    if (wipMounted) {
      const wipLaneChanged = el.changes.dataset.wipLane !== String(lane.index);
      el.changes.dataset.wipLane = String(lane.index);
      // Preserve `.commit-msg` DOM node & focus while updating `.changes-tree` in-place.
      const treeEl = el.changes.querySelector('.changes-tree');
      const activeEl = document.activeElement;
      const focusSelectors = [];
      if (!wipLaneChanged && activeEl && treeEl?.contains(activeEl)) {
        if (activeEl.dataset?.stageFile) {
          const escPath = CSS.escape(activeEl.dataset.stageFile);
          focusSelectors.push(`[data-stage-file="${escPath}"]`, `[data-unstage-file="${escPath}"]`);
        } else if (activeEl.dataset?.unstageFile) {
          const escPath = CSS.escape(activeEl.dataset.unstageFile);
          focusSelectors.push(`[data-unstage-file="${escPath}"]`, `[data-stage-file="${escPath}"]`);
        } else if (activeEl.hasAttribute('data-stage-all')) {
          focusSelectors.push('[data-stage-all]', '[data-unstage-all]', '.commit-msg');
        } else if (activeEl.hasAttribute('data-unstage-all')) {
          focusSelectors.push('[data-unstage-all]', '[data-stage-all]', '.commit-msg');
        }
      }
      const titleSub = el.changes.querySelector('.changes-head .title small');
      if (titleSub) titleSub.textContent = `${lane.name} · ${fileLabel}`;
      const statHtml = formatStat(totals);
      const statEl = el.changes.querySelector('.changes-head .stat');
      if (statEl) statEl.outerHTML = statHtml;
      else if (statHtml) el.changes.querySelector('.changes-head [data-close-changes]')?.insertAdjacentHTML('beforebegin', statHtml);
      if (treeEl) treeEl.innerHTML = treeHtml;
      syncWipChrome(lane);
      if (wipLaneChanged) {
        const ta = el.changes.querySelector('.commit-msg');
        if (ta) ta.value = laneCommitDraft(state.laneViews, lane.index, state.selectedLane, state.commitDraft);
      }
      bindChangesTree(lane.path, treeBindOpts);
      bindWipStageActions(lane);
      bindWipSectionResize();
      layout.remountChanges();
      restoreChangesTreeScroll(wipLaneChanged ? 0 : savedScroll);
      for (const sel of focusSelectors) {
        const target = el.changes.querySelector(sel);
        if (target) { target.focus(); break; }
      }
      const pane = activeFilePane();
      if (!pane) clearFileStage();
      else if (!skipFilePane) await paintFilePane(pane);
      return;
    }

    el.changes.dataset.wipLane = String(lane.index);
    el.changes.innerHTML = `
      <div class="changes-head">
        <div class="title">Uncommitted<small>${esc(lane.name)} · ${fileLabel}</small></div>
        ${formatStat(totals)}
        ${changesViewIconsHTML()}
        <button class="iconbtn" type="button" data-close-changes title="Close" aria-label="Close">${iconHTML('x')}</button>
      </div>
      <div class="changes-tree" role="tree">
          ${treeHtml}
      </div>
      <div class="changes-foot">
        ${files.length ? `
          <textarea class="commit-msg" name="message" rows="2" placeholder="Commit message" aria-label="Commit message"></textarea>
          <div class="wip-checks" data-wip-checks>${wipChecksHTML(lane)}</div>
          <div class="foot-actions">
            <button class="btn" type="button" data-stash>${iconHTML('stack', 'sm')}Stash</button>
            <button class="btn primary" type="button" data-commit title="Commit staged files">${iconHTML('git-commit', 'sm')}Commit <kbd>${MOD}↩</kbd></button>
          </div>` : ''}
      </div>`;
    bindChangesTree(lane.path, treeBindOpts);
    bindWipStageActions(lane);
    bindWipSectionResize();
    const ta = el.changes.querySelector('.commit-msg');
    const doCommit = async () => {
      // #182: panel Commit always ships the full index; read live lane state after in-place patches/switches.
      const liveIdx = Number(el.changes.dataset.wipLane);
      const curLane = (Number.isFinite(liveIdx) ? laneByIndex(liveIdx) : null) || laneByIndex(state.selectedLane) || lane;
      const curStaged = (curLane.dirtyFiles || []).filter((f) => dirtyIsStaged(f.code)).length;
      if (!curStaged) {
        toast('Nothing staged to commit. Stage files with + first.', 'warn');
        return;
      }
      const tabId = beginOp('commit');
      if (!tabId) return;
      const busyBtns = [...el.changes.querySelectorAll('[data-commit], [data-stash]')];
      busyBtns.forEach((btn) => {
        btn.classList.add('busy');
        if (btn.dataset.busyDisable == null) btn.dataset.busyDisable = btn.disabled ? '1' : '0';
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
      });
      try {
        await commitLaneMessage(curLane, ta?.value, []);
      } catch { /* toasted */ }
      finally {
        busyBtns.forEach((btn) => {
          if (!btn.isConnected) return;
          btn.classList.remove('busy');
          btn.removeAttribute('aria-busy');
          if (btn.dataset.busyDisable != null) {
            btn.disabled = btn.dataset.busyDisable === '1';
            delete btn.dataset.busyDisable;
          }
        });
        endOp(tabId, 'commit');
      }
    };
    el.changes.querySelector('[data-commit]')?.addEventListener('click', doCommit);
    el.changes.querySelector('[data-wip-checks]')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wip-check]');
      if (!btn) return;
      const liveIdx = Number(el.changes.dataset.wipLane);
      const curLane = (Number.isFinite(liveIdx) ? laneByIndex(liveIdx) : null) || lane;
      handleAction(btn.dataset.wipCheck === 'tests' ? 'test' : 'pull', curLane);
    });
    el.changes.querySelector('[data-stash]')?.addEventListener('click', () => {
      const liveIdx = Number(el.changes.dataset.wipLane);
      const curLane = (Number.isFinite(liveIdx) ? laneByIndex(liveIdx) : null) || laneByIndex(state.selectedLane) || lane;
      handleAction('stash', curLane);
    });
    if (ta) {
      ta.value = laneCommitDraft(state.laneViews, lane.index, state.selectedLane, state.commitDraft);
      ta.addEventListener('input', () => {
        const liveIdx = Number(el.changes.dataset.wipLane);
        const idx = Number.isFinite(liveIdx) ? liveIdx : lane.index;
        setLaneCommitDraft(state, idx, ta.value);
        const wip = el.graph.querySelector(`[data-wip-msg="${idx}"]`);
        if (wip) wip.value = ta.value;
      });
      bindCommitChord(ta, doCommit);
    }
    layout.remountChanges();
    restoreChangesTreeScroll(savedScroll);
    const pane = activeFilePane();
    if (!pane) clearFileStage();
    else if (!skipFilePane) await paintFilePane(pane);
    return;
  }

  if (view.kind === 'commit') {
    delete el.changes.dataset.wipLane;
    const token = view.sha;
    const renderCommit = (data) => {
      const files = data.files || [];
      const totals = sumStats(files);
      const fileLabel = `${files.length} file${files.length === 1 ? '' : 's'}`;
      const rootPath = state.board?.root || '';
      const scroll = rememberChangesTreeScroll();
      const gravatar = state.prefs.gravatar !== false;
      const who = data.email ? `${data.author} <${data.email}>` : (data.author || '');
      const whoTitle = [who, data.kind && data.kind !== 'human' ? data.tool : ''].filter(Boolean).join(' · ');
      const isMerge = (state.board?.commits || []).find((c) => c.id === data.sha)?.isMerge;
      el.changes.innerHTML = `
        <div class="changes-head commit-head">
          <span class="commit-who" title="${esc(whoTitle)}">${whoMarkHTML(data, { gravatar, size: 32 })}</span>
          <div class="title"><span class="subject" title="${esc(data.subject || '')}">${esc(data.subject || 'Commit')}</span><small>${esc(data.author || '')}${data.when ? ` · <span title="${esc(data.authoredAtUtc || '')}">${esc(data.when)}</span>` : ''} · <span class="mono">${esc(data.short)}</span></small></div>
          <button class="iconbtn" type="button" data-close-changes title="Close" aria-label="Close">${iconHTML('x')}</button>
        </div>
        <div class="changes-filebar"${isMerge ? ' title="Changes against the first parent"' : ''}>
          ${files.length ? `<span>${fileLabel}</span>${formatStat(totals)}${changesViewSegHTML()}` : '<span>No file changes</span>'}
        </div>
        <div class="changes-tree" role="tree">
          ${files.length ? renderFileList(files) : ''}
        </div>
        <div class="changes-statusbar" data-commit-facts aria-live="polite"></div>`;
      dropBrokenAvatars(el.changes.querySelector('.commit-head'));
      bindChangesTree(rootPath, {
        onFile: (filePath) => {
          state.filePane = { sha: token, path: filePath, mode: 'diff' };
          paintChanges();
        },
      });
      layout.remountChanges();
      restoreChangesTreeScroll(scroll);
      state.commitFacts = null;
      refreshCommitFacts(token);
    };
    const rootKey = state.board?.root || '';
    const lruKey = `${rootKey}:${token}`;
    const cached = state.changesCache?.sha === token
      ? state.changesCache.data
      : (state.prefetchChangesCache?.sha === token
        ? state.prefetchChangesCache.data
        : lruGet(commitChangesLru, lruKey));
    if (cached) {
      state.changesCache = { sha: token, data: cached };
      lruSet(commitChangesLru, lruKey, cached);
      renderCommit(cached);
      const pane = activeFilePane();
      if (pane) await paintFilePane(pane);
      else clearFileStage();
      prefetchNeighborCommitChanges(token);
      return;
    }
    el.changes.innerHTML = `
      <div class="changes-head">
        <div class="title">Commit<small>Loading…</small></div>
        <button class="iconbtn" type="button" data-close-changes title="Close" aria-label="Close">${iconHTML('x')}</button>
      </div>
      <div class="changes-tree" aria-busy="true"><div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w40"></div></div></div>`;
    el.changes.querySelector('[data-close-changes]')?.addEventListener('click', () => { closeChanges(); paint(); });
    layout.remountChanges();
    const tabId = state.store.activeId;
    try {
      const data = await invoke('commit.changes', ...pin(token));
      if (data) lruSet(commitChangesLru, lruKey, data);
      if (state.store.activeId !== tabId) return;
      if (state.changes?.kind !== 'commit' || state.changes.sha !== token) return;
      state.changesCache = { sha: token, data };
      // Key may match before render finished; force tree paint after load.
      state.changesPaintKey = '';
      state.changesTreePaintKey = '';
      renderCommit(data);
      state.changesPaintKey = changesKey(state.changes);
      state.changesTreePaintKey = changesTreeKey(state.changes);
      const pane = activeFilePane();
      if (pane) await paintFilePane(pane);
      else clearFileStage();
      prefetchNeighborCommitChanges(token);
    } catch {
      if (state.changes?.kind === 'commit' && state.changes.sha !== token) return;
      if (state.changes?.kind === 'commit' && state.changes.sha === token) {
        el.changes.querySelector('.changes-tree').innerHTML = '<div class="fx-empty">Could not load changes</div>';
        layout.remountChanges();
      }
    }
  }
}

/** Background prefetch for the next graph neighbor (one at a time; selection supersedes). */
let prefetchGen = 0;
function prefetchNeighborCommitChanges(sha) {
  const commits = state.board?.commits;
  const rootKey = state.board?.root || '';
  if (!commits?.length || !sha) return;
  const i = commits.findIndex((c) => c.id === sha);
  if (i < 0) return;
  const neighbor = commits[i + 1] || commits[i - 1];
  if (!neighbor || neighbor.isWIP || String(neighbor.id).startsWith('wip-')) return;
  if (state.changesCache?.sha === neighbor.id) return;
  const lruKey = `${rootKey}:${neighbor.id}`;
  if (commitChangesLru.has(lruKey)) return;
  const tabId = state.store.activeId;
  const token = neighbor.id;
  const gen = ++prefetchGen;
  invoke('commit.changes', ...pin(token)).then((data) => {
    if (!data?.sha) return;
    lruSet(commitChangesLru, lruKey, data);
    if (gen !== prefetchGen) return;
    if (state.store.activeId !== tabId) return;
    if (state.changes?.kind === 'commit' && state.changes.sha === token) return;
    state.prefetchChangesCache = { sha: token, data };
  }).catch(() => {});
}

function openCommitSheet(lane, draft = '') {
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="commit-title">
      <div class="eyebrow">${iconHTML('git-commit', 'sm')}Commit</div>
      <h1 id="commit-title">Commit on ${esc(lane.name)}</h1>
      <p>${lane.dirty} uncommitted file${lane.dirty === 1 ? '' : 's'} get staged and committed${lane.isPrimary ? '' : ' in this lane'}.</p>
      <label class="field">Message<textarea name="message" rows="3" required autofocus placeholder="What changed?">${esc(draft)}</textarea></label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${iconHTML('git-commit', 'sm')}Commit <kbd>${MOD}↩</kbd></button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const ta = form.querySelector('textarea');
  const submitBtn = form.querySelector('[type=submit]');
  const submit = async () => {
    const tabId = beginOp('commit');
    if (!tabId) { toast('Wait for the current operation to finish'); return; }
    if (submitBtn) { submitBtn.classList.add('busy'); submitBtn.disabled = true; }
    ta.disabled = true;
    try {
      const text = ta.value;
      if (await commitLaneMessage(lane, text, undefined, { reopen: () => openCommitSheet(lane, text) })) closeSheet();
    } catch { /* toasted */ }
    finally {
      endOp(tabId, 'commit');
      if (submitBtn?.isConnected) { submitBtn.classList.remove('busy'); submitBtn.disabled = false; }
      if (ta.isConnected) ta.disabled = false;
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  bindCommitChord(ta, submit);
  ta.focus();
}

function laneHasRemoteBranch(board, branch) {
  if (!board || !branch || branch === board.teamBranch) return false;
  const branches = board.branches || [];
  return branches.some((b) =>
    (b.remote && b.short === branch) || (!b.remote && b.name === branch && b.hasRemote));
}

function settleFinishedBoard(tabId, root, res, info) {
  if (!res) return false;
  const warnings = Array.isArray(res.finishWarnings) ? res.finishWarnings : [];
  if ('finishWarnings' in res) delete res.finishWarnings;
  if (info.remove && state.changes?.kind === 'wip' && state.changes.laneIndex === info.laneIndex) {
    state.changes = null;
  }
  const target = (res.lanes || []).find((l) => l.branch === info.into || l.name === info.into)
    || (info.into === res.teamBranch ? res.lanes?.[0] : null);
  const selectLane = target ? target.index : 0;
  const settled = settleBoard(tabId, root, res, { selectLane });
  if (!settled) return false;
  const label = info.branch || info.laneName || 'lane';
  const staged = !info.committedAfterConflict && (info.mode === 'squash' || info.mode === 'no-commit');
  const base = `Finished ${label} → ${info.into} (${info.how})`;
  const stagedNote = staged ? ` Commit staged changes on ${info.into}.` : '';
  if (warnings.length) {
    toast(`${base}, but ${warnings[0]}${stagedNote}`, 'warn', { duration: 6000 });
  } else {
    toast(`${base}${staged ? '.' : ''}${stagedNote}`, 'ok');
  }
  return true;
}

function openFinishSheet(lane) {
  const board = state.board;
  const branch = lane.branch || null;
  const isTeam = Boolean(branch && branch === board.teamBranch);
  const hasRemote = laneHasRemoteBranch(board, branch);
  const targetLanes = board.lanes.filter((l) => l.index !== lane.index);
  let defaultIdx = targetLanes.findIndex((l) => l.branch === board.teamBranch);
  if (defaultIdx < 0) defaultIdx = targetLanes.findIndex((l) => l.isPrimary);
  if (defaultIdx < 0) defaultIdx = 0;
  const targets = targetLanes
    .map((l, idx) => {
      const label = l.isPrimary
        ? (l.branch && l.branch !== board.teamBranch ? `${l.name} (Protected · ${l.branch})` : `${l.name} (Protected)`)
        : l.name;
      const sel = idx === defaultIdx ? ' selected' : '';
      return `<option value="${esc(l.branch || l.name)}"${sel}>${esc(label)}</option>`;
    })
    .join('');
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="finish-title">
      <div class="eyebrow">${iconHTML('git-merge', 'sm')}Finish lane</div>
      <h1 id="finish-title">Finish ${esc(lane.name)}</h1>
      <p>Merge into an open checkout and clean up this lane. Target does not have to be Protected.</p>
      <label class="field">Merge into<select name="into" class="select mono" required>${targets}</select></label>
      <div class="finish-target-warn" data-finish-target-warn aria-live="polite" hidden></div>
      <div class="modal-label">Merge mode</div>
      <div class="list">
        <label class="list-row compact choice"><input type="radio" name="mode" value="merge" /><div class="name">Merge commit<small>Always writes a merge commit.</small></div></label>
        <label class="list-row compact choice"><input type="radio" name="mode" value="ff" /><div class="name">Fast-forward<small>Only when history is linear.</small></div></label>
        <label class="list-row compact choice"><input type="radio" name="mode" value="squash" /><div class="name">Squash<small>Stages a single commit on the target; you commit next.</small></div></label>
        <label class="list-row compact choice"><input type="radio" name="mode" value="no-commit" /><div class="name">Merge, no commit<small>Leaves the merge staged for review.</small></div></label>
      </div>
      <div class="modal-label">Cleanup</div>
      <div class="list">
        <label class="list-row compact choice"><input type="checkbox" name="remove" checked /><div class="name">Remove worktree<small>Stop services and delete the lane folder from disk.</small></div></label>
        <label class="list-row compact choice"><input type="checkbox" name="deleteBranch" ${branch && !isTeam ? 'checked' : 'disabled'} /><div class="name">Delete local branch<small data-finish-local-note></small></div></label>
        ${hasRemote ? `<label class="list-row compact choice"><input type="checkbox" name="deleteRemote" /><div class="name">Delete remote branch<small data-finish-remote-note></small></div></label>` : ''}
      </div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${iconHTML('git-merge', 'sm')}Finish</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const defaultMode = accountConventions()?.mergeMode || 'merge';
  (form.querySelector(`[name=mode][value="${defaultMode}"]`) || form.querySelector('[name=mode][value=merge]')).checked = true;
  const intoSelect = form.querySelector('[name=into]');
  const targetWarn = form.querySelector('[data-finish-target-warn]');
  const submitBtn = form.querySelector('[type=submit]');
  const removeInput = form.querySelector('[name=remove]');
  const deleteBranchInput = form.querySelector('[name=deleteBranch]');
  const localNote = form.querySelector('[data-finish-local-note]');
  const deleteRemoteInput = form.querySelector('[name=deleteRemote]');
  const remoteNote = form.querySelector('[data-finish-remote-note]');
  let wantDeleteBranch = Boolean(branch && !isTeam);

  const syncTargetWarn = () => {
    const val = intoSelect?.value;
    const t = targetLanes.find((l) => (l.branch || l.name) === val);
    const blocked = Boolean(t?.dirty) || Boolean(t?.detached || !t?.branch);
    if (submitBtn) submitBtn.disabled = blocked;
    if (t?.dirty) {
      targetWarn.textContent = `${t.name} has ${t.dirty} uncommitted file${t.dirty === 1 ? '' : 's'}. Clean it before merging.`;
      targetWarn.hidden = false;
    } else if (t && (t.detached || !t.branch)) {
      targetWarn.textContent = `${t.name} is on a detached HEAD. Check out a branch there before merging.`;
      targetWarn.hidden = false;
    } else if (t?.isPrimary && board.teamBranch && t.branch !== board.teamBranch) {
      targetWarn.textContent = `Protected is on ${t.branch}, not ${board.teamBranch}.`;
      targetWarn.hidden = false;
    } else {
      targetWarn.hidden = true;
      targetWarn.textContent = '';
    }
  };

  const syncCleanup = () => {
    const removeOn = Boolean(removeInput?.checked);
    const mode = form.querySelector('input[name=mode]:checked')?.value || 'merge';
    const stagedMode = mode === 'squash' || mode === 'no-commit';
    if (!branch || isTeam) {
      deleteBranchInput.checked = false;
      deleteBranchInput.disabled = true;
      localNote.textContent = !branch ? 'No branch on detached HEAD.' : 'Team branch stays protected.';
    } else if (!removeOn) {
      deleteBranchInput.checked = false;
      deleteBranchInput.disabled = true;
      localNote.textContent = 'Requires removing the worktree first.';
    } else {
      deleteBranchInput.disabled = false;
      deleteBranchInput.checked = wantDeleteBranch;
      localNote.innerHTML = stagedMode
        ? `Force-deletes <span class="mono">${esc(branch)}</span> (merge stays staged until committed).`
        : `Deletes <span class="mono">${esc(branch)}</span> after removing the worktree.`;
    }
    if (deleteRemoteInput && remoteNote) {
      const remoteOn = Boolean(deleteRemoteInput.checked);
      remoteNote.innerHTML = `Deletes <span class="mono">origin/${esc(branch)}</span> from the remote. <span class="${remoteOn ? 'warn' : ''}">Cannot be undone.</span>`;
    }
  };

  deleteBranchInput?.addEventListener('change', () => {
    if (!deleteBranchInput.disabled) wantDeleteBranch = deleteBranchInput.checked;
  });
  removeInput?.addEventListener('change', syncCleanup);
  deleteRemoteInput?.addEventListener('change', syncCleanup);
  form.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', syncCleanup));
  intoSelect?.addEventListener('change', syncTargetWarn);
  syncTargetWarn();
  syncCleanup();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitBtn?.disabled) return;
    if (state.busy) {
      toast('Wait for the current operation to finish');
      return;
    }
    const mode = form.querySelector('input[name=mode]:checked')?.value || 'merge';
    const into = intoSelect.value;
    const remove = removeInput?.checked !== false;
    const deleteBranch = Boolean(remove && !deleteBranchInput?.disabled && deleteBranchInput?.checked);
    const deleteRemote = Boolean(deleteRemoteInput?.checked);
    const tabId = state.store.activeId;
    const root = state.board?.root;
    closeSheet();
    const how = mode === 'ff'
      ? 'fast-forward'
      : mode === 'squash'
        ? 'squash'
        : mode === 'no-commit'
          ? 'merge (no commit)'
          : 'merge commit';
    if (tabId) {
      state.pendingFinishByTab.set(tabId, {
        tabId,
        root,
        laneIndex: lane.index,
        lanePath: lane.path,
        laneName: lane.name,
        branch: lane.branch,
        into,
        mode,
        remove,
        deleteBranch,
        deleteRemote,
        how,
      });
    }
    try {
      const ok = await runConflictable(
        'lane.finish',
        lane,
        { mode, into, remove, deleteBranch, deleteRemote },
        'finish',
        `Finished ${lane.name} → ${into} (${how})`,
      );
      if (ok && tabId) state.pendingFinishByTab.delete(tabId);
    } catch {
      if (tabId) state.pendingFinishByTab.delete(tabId);
    }
  });
}

async function finalizePendingFinish(tabId, root, { committedAfterConflict = false } = {}) {
  const pending = state.pendingFinishByTab.get(tabId);
  state.pendingFinishByTab.delete(tabId);
  if (!pending || (root && pending.root && pending.root !== root)) return false;
  const opTab = beginOp('finish', pending.branch || pending.laneName);
  if (!opTab) {
    toast('Wait for the current operation to finish');
    return true;
  }
  paintOpBusy();
  try {
    const payload = {
      lanePath: pending.lanePath,
      branch: pending.branch,
      into: pending.into,
      mode: pending.mode,
      remove: pending.remove,
      deleteBranch: pending.deleteBranch,
      deleteRemote: pending.deleteRemote,
    };
    const args = root ? [payload, { __root: root }] : [payload];
    const res = await api.invoke('lane.finishCleanup', ...args);
    settleFinishedBoard(opTab, root, res, { ...pending, committedAfterConflict });
  } catch (e) {
    toast(cleanIpcError(e, 'Finish cleanup failed'), 'bad');
  } finally {
    endOp(opTab, 'finish');
  }
  return true;
}

function pathResolveEq(a, b) {
  if (!a || !b) return false;
  const norm = (p) => String(p).replace(/\/+$/, '');
  return norm(a) === norm(b);
}

/** Kept for callers that still say Merge; Finish is the end-of-life path. */
function openMergeSheet(lane) {
  return openFinishSheet(lane);
}

function openAsLaneSheet(lane) {
  const hasManifest = Boolean(state.board?.hasManifest);
  if (!hasManifest) {
    toast('Lane setup first — write .plenum/lane.yaml', 'warn');
    return openLaneSetup();
  }
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="open-lane-title">
      <div class="eyebrow">${iconHTML('play', 'sm')}Open as lane</div>
      <h1 id="open-lane-title">${esc(lane.name)}</h1>
      <p>Applies the repo recipe (env copy + setup) so this worktree can Start on its own ports. Shared data is the default: one local throwaway database across lanes — not staging or production. Isolation needs a snapshot seed in lane.yaml.</p>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${iconHTML('play', 'sm')}Open as lane</button>
      </div>
    </form>`);
  el.sheetLayer.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    closeSheet();
    await repairSelectedLane(lane, { opened: true });
  });
}

async function repairSelectedLane(lane, { opened = false } = {}) {
  const tabId = beginOp('repair', lane.name);
  if (!tabId) { toast('Wait for the current operation to finish'); return; }
  const root = state.board?.root;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    const board = await invoke('lane.repair', ...pin(lane.index));
    if (settleBoard(tabId, root, board, { selectLane: lane.index })) {
      if (state.runLog) {
        state.runLog.setupActive = false;
        state.runLog.setupFailed = false;
        state.runLog.setupLabel = '';
        paintRunLog().catch(() => {});
      }
      toast(opened ? `Opened ${lane.name} as a lane` : `Repaired ${lane.name}`, 'ok');
    }
  } catch {
    if (state.runLog?.setupActive) {
      state.runLog.setupActive = false;
      state.runLog.setupFailed = true;
      paintRunLog().catch(() => {});
    }
  }
  finally { endOp(tabId, 'repair'); }
}

async function openConflictSheet(lane, snapshot) {
  const rootArg = snapshot?.conflictRoot || snapshot?.path || state.conflictRoot || null;
  const tabId = state.store.activeId;
  const root = state.board?.root;
  const renderModal = (status) => {
    if (status?.path || status?.conflictRoot) state.conflictRoot = status.conflictRoot || status.path;
    const files = status?.conflicts || [];
    const op = status?.operation || 'conflict';
    const work = status?.path || state.conflictRoot || lane.path;
    const editPause = op === 'rebase-edit' || (op === 'rebase' && !files.length);
    const stashOp = op === 'stash';
    const eyebrow = stashOp ? 'Stash apply' : editPause ? 'Edit history' : op;
    const title = editPause ? 'Paused for edit' : stashOp ? 'Stash conflicts' : 'Resolve conflicts';
    const lede = editPause
      ? 'Amend the tip if you need, then Continue to resume the rebase.'
      : stashOp
        ? 'Continue keeps the stash entry. Abort restores your pre-apply WIP.'
        : 'Open each file, fix it, stage it. Continue when they’re all staged.';
    openSheet(`
      <form class="modal" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
        <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}${esc(eyebrow)}</div>
        <h1 id="conflict-title">${esc(title)}</h1>
        <p>${esc(lede)}</p>
        <div class="list conflict-list">
          ${editPause ? `<div class="list-row compact"><div class="name">No file conflicts — tip is stopped for edit</div>
            <button class="btn" type="button" data-amend-tip>Amend…</button></div>`
            : files.length ? files.map((f) => `
            <div class="list-row compact conflict-row" data-file="${esc(f)}">
              ${iconHTML('files')}
              <div class="name"><span class="mono" title="${esc(f)}">${esc(f)}</span></div>
              <button class="btn" type="button" data-open-file>Open</button>
              <button class="btn" type="button" data-stage-file>Stage</button>
            </div>`).join('') : `<div class="list-row compact"><div class="name">All conflicts staged</div></div>`}
        </div>
        <div class="row-end">
          <button class="btn" type="button" data-abort>Abort</button>
          ${status?.canSkip && !editPause ? '<button class="btn" type="button" data-skip>Skip</button>' : ''}
          <button class="btn" type="button" data-close>Close</button>
          <button class="btn primary" type="button" data-continue ${files.length && !editPause ? 'disabled' : ''}>${iconHTML('check-circle', 'sm')}Continue</button>
        </div>
      </form>`);
    const mySeq = sheetSeq;
    const modal = el.sheetLayer.querySelector('.modal');
    const croot = state.conflictRoot;
    const setBusy = (activeBtn) => {
      modal.dataset.sending = '1';
      modal.querySelectorAll('[data-stage-file], [data-continue], [data-abort], [data-skip]').forEach((b) => {
        b.disabled = true;
        if (b === activeBtn) b.classList.add('busy');
      });
    };
    const clearBusy = () => {
      if (!modal.isConnected || mySeq !== sheetSeq) return;
      modal.dataset.sending = '';
      modal.querySelectorAll('[data-stage-file], [data-abort], [data-skip]').forEach((b) => {
        b.disabled = false;
        b.classList.remove('busy');
      });
      const cont = modal.querySelector('[data-continue]');
      if (cont) {
        cont.classList.remove('busy');
        cont.disabled = files.length > 0 && !editPause;
      }
    };
    modal.querySelector('[data-amend-tip]')?.addEventListener('click', () => {
      closeSheet();
      amendTip();
    });
    modal.querySelectorAll('[data-open-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const file = btn.closest('[data-file]').dataset.file;
        invoke('os.openEditor', `${work}/${file}`);
      });
    });
    modal.querySelectorAll('[data-stage-file]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const file = btn.closest('[data-file]').dataset.file;
        setBusy(btn);
        try {
          const next = await invoke('lane.conflictStage', ...pin(lane.index, file, croot));
          if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
          openConflictSheet(lane, next);
        } catch { clearBusy(); /* toasted */ }
      });
    });
    modal.querySelector('[data-continue]')?.addEventListener('click', async (e) => {
      setBusy(e.currentTarget);
      try {
        const res = await invoke('lane.conflictContinue', ...pin(lane.index, croot));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        if (res?.conflict) {
          openConflictSheet(lane, res);
          return;
        }
        state.conflictRoot = null;
        modal.dataset.sending = '';
        closeSheet();
        if (settleBoard(tabId, root, res)) {
          const committedAfterConflict = op === 'merge' || op === 'squash';
          const handled = await finalizePendingFinish(tabId, root, { committedAfterConflict });
          if (!handled) toast(editPause ? 'Rebase continued.' : 'Conflicts resolved. Continued.', 'ok');
        }
      } catch { clearBusy(); /* toasted */ }
    });
    modal.querySelector('[data-abort]')?.addEventListener('click', async (e) => {
      setBusy(e.currentTarget);
      try {
        const board = await invoke('lane.conflictAbort', ...pin(lane.index, croot));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        state.conflictRoot = null;
        state.pendingFinishByTab.delete(tabId);
        modal.dataset.sending = '';
        closeSheet();
        if (settleBoard(tabId, root, board)) {
          toast(stashOp ? 'Restored pre-stash WIP. Stash entry kept.' : 'Aborted. Branch restored.', 'ok');
        }
      } catch { clearBusy(); /* toasted */ }
    });
    modal.querySelector('[data-skip]')?.addEventListener('click', async (e) => {
      setBusy(e.currentTarget);
      try {
        const res = await invoke('lane.conflictSkip', ...pin(lane.index, croot));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        if (res?.conflict) {
          openConflictSheet(lane, res);
          return;
        }
        state.conflictRoot = null;
        modal.dataset.sending = '';
        closeSheet();
        if (settleBoard(tabId, root, res)) toast('Skipped. Continued.', 'ok');
      } catch { clearBusy(); /* toasted */ }
    });
  };
  if (snapshot?.conflicts || snapshot?.operation != null) {
    renderModal(snapshot);
    return;
  }
  openSheet(`
    <form class="modal" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
      <div class="eyebrow"><span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Checking conflicts…</span></div>
      <h1 id="conflict-title">Resolve conflicts</h1>
      <p>Inspecting working tree state…</p>
      <div class="list conflict-list" aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div></div>
      </div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Close</button>
        <button class="btn primary" type="button" disabled>${iconHTML('check-circle', 'sm')}Continue</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const modal = el.sheetLayer.querySelector('.modal');
  try {
    const status = await invoke('lane.conflicts', ...pin(lane.index, rootArg));
    if (mySeq !== sheetSeq || !modal?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
    renderModal(status);
  } catch {
    if (mySeq !== sheetSeq || !modal?.isConnected) return;
    closeSheet();
  }
}

/* Settings: a page in the same window, not a sheet */
/** Settings sidebar, grouped by what a setting belongs to: this app, the open project, your account. */
const SETTINGS_GROUPS = [
  { id: 'preferences', label: 'Preferences', items: [
    ['general', 'list', 'General'],
    ['appearance', 'sun', 'Appearance'],
    ['accounts', 'key', 'Git &amp; hosts'],
    ['agents', 'robot', 'Agents'],
    ['privacy', 'shield-check', 'Privacy'],
  ] },
  { id: 'project', label: 'Project', items: [
    ['repositories', 'folder-simple', 'Branches &amp; folders'],
    ['lane', 'stack', 'Lane recipe'],
    ['secrets', 'lock-key', 'Secrets'],
    ['resources', 'gauge', 'Resources'],
    ['statistics', 'git-commit', 'Statistics'],
  ] },
  // Shown once signed in; Vault and Skills only once they have loaded for the account.
  { id: 'personal', label: 'Personal', items: [
    ['conventions', 'sliders-horizontal', 'Conventions'],
    ['vault', 'lock-key', 'Vault'],
    ['skills', 'sparkle', 'Skills'],
  ] },
];
const PROJECT_PAGES = new Set(['repositories', 'lane', 'secrets', 'resources', 'statistics', 'setup']);
const TEAM_PAGES = new Set(['vault', 'skills']);

const optionGroup = (key, options, cur, { num = false, label = key } = {}) =>
  `<div class="option-row" role="group" aria-label="${esc(label)}" data-pref="${key}"${num ? ' data-num' : ''}>${options.map(([v, text]) =>
    `<button class="option${String(v) === String(cur) ? ' on' : ''}" type="button" aria-pressed="${String(v) === String(cur)}" data-v="${esc(v)}">${text}</button>`).join('')}</div>`;

// #108 looks on the chroma axis. Inspired by familiar styles, named as our own.
const LOOKS = [
  ['muted', 'Muted'], ['vibrant', 'Vibrant'], ['arcade', 'Arcade'], ['fairytale', 'Fairytale'],
  ['studio', 'Studio'], ['retro', 'Retro'], ['bricks', 'Bricks'],
];
const themeGridHTML = (cur) => {
  const mode = document.documentElement.dataset.theme || 'dark';
  return `<div class="option-row theme-grid" role="group" aria-label="Look" data-pref="chroma">${LOOKS.map(([v, name]) =>
    `<button class="option theme-card${v === cur ? ' on' : ''}" type="button" aria-pressed="${v === cur}" data-v="${v}" data-theme="${mode}"${v === 'muted' ? '' : ` data-chroma="${v}"`}>
      <span class="dots"><i style="background:var(--primary)"></i><i style="background:var(--lane-2)"></i><i style="background:var(--lane-3)"></i><i style="background:var(--surface-3)"></i></span>
      ${name}</button>`).join('')}</div>`;
};

const selectHTML = (key, options, cur, label) =>
  `<select class="select" data-pref="${key}" aria-label="${esc(label)}">${options.map(([v, t]) =>
    `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;

const switchHTML = (key, on, label) =>
  `<button class="switch${on ? ' on' : ''}" type="button" role="switch" aria-checked="${!!on}" aria-label="${esc(label)}" data-pref="${key}"></button>`;

const settingsRow = (ic, name, small, detail, control = '', tip = '') =>
  `<div class="list-row"${tip ? ` title="${esc(tip)}"` : ''}>${iconHTML(ic)}<div class="name">${name}${small ? `<small>${small}</small>` : ''}</div><div class="detail">${detail || ''}</div>${control}<span></span></div>`;

const settingsPlaceholder = (title, lede) => `<h1>${title}</h1><p class="lede">${lede}</p>`;

// Sample data for the Appearance preview (rendered by the real graph/diff code).
const PREVIEW_COMMITS = [
  { id: 'a1b2c3d', parents: ['b2c3d4e'], lane: 1, subject: 'Tint row hover from lane color', author: 'Ada', email: 'ada@example.com', kind: 'assisted', tool: 'Claude', when: '2m', refs: [{ name: 'feat/hover', worktree: true }], isTip: true, unpushed: true },
  { id: 'b2c3d4e', parents: ['c3d4e5f'], lane: 1, subject: 'Split graph row renderer', author: 'Ada', email: 'ada@example.com', kind: 'human', when: '1h', refs: [] },
  { id: 'e5f6a7b', parents: ['c3d4e5f'], lane: 0, subject: 'Fix lane color on merge', author: 'Lin', email: 'lin@example.com', kind: 'human', when: '3h', refs: [{ name: 'main', primary: true }], isTip: true },
  { id: 'c3d4e5f', parents: ['d4e5f6a'], lane: 0, subject: 'Add file history pane', author: 'Lin', email: 'lin@example.com', kind: 'human', when: '1d', refs: [] },
  { id: 'd4e5f6a', parents: [], lane: 0, subject: 'Initial commit', author: 'Lin', email: 'lin@example.com', kind: 'human', when: '2d', refs: [{ name: 'v0.1', tag: true }] },
];
const PREVIEW_HUNKS = [{
  header: '@@ -12,5 +12,6 @@ function paintRow(row)',
  lines: [
    { type: 'ctx', text: '  const lane = row.lane;' },
    { type: 'del', text: '  row.style.background = surface;' },
    { type: 'add', text: '  row.style.background = tint(lane, 12);' },
    { type: 'add', text: '  row.classList.toggle("dim", lane !== active);' },
    { type: 'ctx', text: '  return row;' },
  ],
}];

/** Graph columns and Branch / Tag priority, shown on Appearance next to the preview. */
function graphSettingsHTML() {
    const cols = graphColumnPrefs();
    const onCount = cols.filter((c) => c.on).length;
    const labels = {
      labels: 'Branch / Tag',
      graph: 'Graph',
      author: 'Author',
      commit: 'Commit',
      sha: 'SHA',
      when: 'When',
    };
    const tips = {
      labels: 'Ref pills for the tip commit.',
      graph: 'Lane edges and nodes.',
      author: 'Avatar (Gravatar is under Privacy).',
      commit: 'Subject line.',
      sha: 'Short hash.',
      when: 'Relative time.',
    };
    const rows = cols.map((c, i) => {
      const name = labels[c.id] || GRAPH_COLUMN_META[c.id]?.label || c.id;
      const up = i === 0 ? ' disabled' : '';
      const down = i === cols.length - 1 ? ' disabled' : '';
      const move = `<span class="col-order" role="group" aria-label="Order for ${esc(name)}">
          <button class="iconbtn" type="button" data-col-move="${c.id}" data-dir="-1" title="Move up" aria-label="Move ${esc(name)} up"${up}>${iconHTML('arrow-up', 'sm')}</button>
          <button class="iconbtn" type="button" data-col-move="${c.id}" data-dir="1" title="Move down" aria-label="Move ${esc(name)} down"${down}>${iconHTML('caret-down', 'sm')}</button>
        </span>`;
      const sole = c.on && onCount === 1;
      // Switches use data-graph-col (not data-pref) so we keep order + ≥1-on rules.
      const sw = `<button class="switch${c.on ? ' on' : ''}" type="button" role="switch" aria-checked="${c.on}" aria-label="Show ${esc(name)}" data-graph-col="${c.id}"${sole ? ' aria-disabled="true" title="Keep at least one column on"' : ''}></button>`;
      return settingsRow('list', name, '', `${i + 1} of ${cols.length}`, `${move}${sw}`, tips[c.id] || '');
    }).join('');
    const pri = normalizeGraphRefPriority(state.prefs.graphRefPriority);
    const priTips = {
      tag: 'Release tags on the tip.',
      current: 'Always kept visible — checked out here.',
      driftedRemote: 'Tracking remote on its own tip when ahead or behind. Hidden when tips match.',
      primary: 'Protected or team primary tip.',
      worktree: 'Other prepared lane tips.',
      local: 'Sibling local branches.',
      remote: 'Other remotes (not the tracking tip).',
    };
    const priRows = pri.map((id, i) => {
      const name = GRAPH_REF_PRIORITY_LABELS[id] || id;
      const up = i === 0 ? ' disabled' : '';
      const down = i === pri.length - 1 ? ' disabled' : '';
      const move = `<span class="col-order" role="group" aria-label="Order for ${esc(name)}">
          <button class="iconbtn" type="button" data-ref-pri-move="${id}" data-dir="-1" title="Move up" aria-label="Move ${esc(name)} up"${up}>${iconHTML('arrow-up', 'sm')}</button>
          <button class="iconbtn" type="button" data-ref-pri-move="${id}" data-dir="1" title="Move down" aria-label="Move ${esc(name)} down"${down}>${iconHTML('caret-down', 'sm')}</button>
        </span>`;
      return settingsRow('git-branch', name, '', `${i + 1} of ${pri.length}`, move, priTips[id] || '');
    }).join('');
    return `<div class="group-head" data-graph-columns>Graph columns<small>At least one stays on. Hidden columns keep their place when you show them again.</small></div>
      <div class="list col-pref-list">${rows}</div>
      <div class="group-head">Branch / Tag priority<small>How many names fit the column width. Current always stays visible. Tracking remote only when ahead or behind.</small></div>
      <div class="list col-pref-list">${priRows}</div>
      <div class="group-head">Reset graph</div>
      <div class="list">
        ${settingsRow('arrow-counter-clockwise', 'Default columns', '', 'Branch / Tag, Graph, Author, Commit, When — SHA off', '<button class="btn" type="button" data-graph-cols-reset>Reset</button>', 'Restores the shipping column order and visibility.')}
        ${settingsRow('arrow-counter-clockwise', 'Default Branch / Tag priority', '', 'Current, protected, lane tips, drifted remote, then the rest', '<button class="btn" type="button" data-graph-ref-pri-reset>Reset</button>', 'Restores the shipping pill priority. Current still force-pins.')}
      </div>`;
}

const SETTINGS_PAGES = {
  general: () => {
    const p = state.prefs;
    const shellName = (f) => String(f).split(/[\\/]/).pop();
    const shellOptions = (cur) => {
      const sys = state.shells?.default;
      const opts = [['system', sys ? `System default (${shellName(sys)})` : 'System default']];
      for (const f of state.shells?.shells || []) opts.push([f, f]);
      if (cur && !opts.some(([v]) => v === cur)) opts.push([cur, cur]);
      return opts;
    };
    const custom = (key, ph) => `<input class="input mono" data-pref="${key}" value="${esc(p[key])}" placeholder="${ph}" aria-label="${ph}" />`;
    const editorOpts = (state.editors.length ? state.editors : [
      { id: 'cursor', label: 'Cursor', available: true },
      { id: 'vscode', label: 'VS Code', available: true },
      { id: 'zed', label: 'Zed', available: true },
      { id: 'windsurf', label: 'Windsurf', available: true },
      { id: 'custom', label: 'Other app…', available: true },
    ]).filter((e) => e.available || e.id === p.editor)
      .map((e) => [e.id, e.label]);
    // Bind the select to the *saved* pref — never effectiveEditor(). Using the fallback
    // as the selected value made VS Code snap back to Cursor in the UI after save when
    // detection disagreed, while prefs still held vscode (or the glyph stayed Cursor).
    const eff = effectiveEditor();
    const editorDetail = p.editor !== 'custom' && p.editor !== eff
      ? `Saved ${editorLabelOf(p.editor)} isn’t available — Open uses ${editorLabelOf(eff)}`
      : `Only apps found on ${MACHINE}`;

    const tools = state.diffMergeTools.length ? state.diffMergeTools : [
      { id: 'internal', label: 'Built-in', available: true },
      { id: 'opendiff', label: 'FileMerge', available: true },
      { id: 'vscode', label: 'VS Code', available: true },
      { id: 'cursor', label: 'Cursor', available: true },
      { id: 'windsurf', label: 'Windsurf', available: true },
    ];
    const diffOpts = tools.filter((t) => t.available || t.id === p.diffTool).map((t) => [t.id, t.label]);
    const mergeOpts = tools.filter((t) => t.available || t.id === p.mergeTool).map((t) => [t.id, t.label]);
    return `<h1>General</h1><p class="lede">Where Plenum opens editors, terminals, and folders on ${MACHINE}.</p>
      <div class="group-head">About</div>
      <div class="list">
        ${settingsRow(
          'plenum',
          'Version',
          '',
          versionDetailHTML(),
          updateControlHTML(),
          'Check, download, then Close & update. Plenum quits and reopens on the new version.',
        )}
        ${updateNotesHTML()}
      </div>
      <div class="group-head">Open with</div>
      <div class="list">
        ${settingsRow(savedEditorIcon(), 'Editor', '', editorDetail, selectHTML('editor', editorOpts, p.editor, 'Editor'), 'Used for Open in editor and “Also open in …” when creating a lane. Missing installs stay hidden; Open falls back to another installed editor.')}
        ${p.editor === 'custom' ? settingsRow('folder-simple', 'Editor path', '', 'Path to an .app or binary', custom('editorPath', '/Applications/Zed.app'), 'Full path Plenum launches when Editor is Other app.') : ''}
        ${settingsRow('terminal-window', 'External terminal', '', 'Palette → Open in terminal', selectHTML('terminal', isWindows ? [['windows-terminal', 'Windows Terminal'], ['cmd', 'Command Prompt'], ['custom', 'Other app…']] : [['terminal', 'Terminal'], ['iterm', 'iTerm'], ['custom', 'Other app…']], isWindows && (p.terminal === 'terminal' || p.terminal === 'iterm') ? 'windows-terminal' : p.terminal, 'Terminal'), 'Which terminal opens a lane folder from the palette.')}
        ${p.terminal === 'custom' ? settingsRow('folder-simple', 'Terminal path', '', isWindows ? 'Path to an .exe' : 'Path to an .app or binary', custom('terminalPath', isWindows ? 'C:\\Windows\\System32\\cmd.exe' : '/Applications/Ghostty.app'), 'Full path Plenum launches when Terminal is Other app.') : ''}
        ${settingsRow('terminal-window', 'Lane shell', '', 'Built-in terminal · applies on next Start', selectHTML('shellPath', shellOptions(p.shellPath), p.shellPath || 'system', 'Lane shell'), 'The shell the built-in lane terminal opens. System default is your login shell.')}
      </div>
      <div class="group-head">Diff and merge<span class="soon-tag">Coming soon</span><small>Compare changes and resolve conflicts in the tool you pick.</small></div>
      <div class="list">
        ${settingsRow('files', 'Diff tool', '', 'Compares file changes in a lane', selectHTML('diffTool', diffOpts, p.diffTool, 'Diff tool'), `Installed tools on ${MACHINE}.`)}
        ${settingsRow('git-merge', 'Merge tool', '', 'Resolves conflicts when merging lanes', selectHTML('mergeTool', mergeOpts, p.mergeTool, 'Merge tool'), `Installed tools on ${MACHINE}.`)}
      </div>
      <div class="group-head">Folders</div>
      <div class="list">
        ${settingsRow('folder-simple', 'Clone path', 'Open Repository starts here', '', custom('cloneDefaultPath', '~/Dev'), 'Folder the Open Repository picker jumps to first. ~/… or an absolute path.')}
        ${settingsRow('tree-structure', 'Lanes folder', 'Default for new repos', 'Override per project under Branches &amp; folders', custom('defaultLanesFolder', '.worktrees'), 'Where Create lane puts worktrees when a repo has no override. Relative paths sit inside the checkout; use an external folder (e.g. ../myrepo-lanes) if monorepo globs scan subfolders.')}
      </div>
      <div class="group-head">Git</div>
      <div class="list">
        ${settingsRow('warning-circle', 'Force push', '', 'Used after a rejected push and from Force push', optionGroup('forcePushMode', [['lease', 'With lease'], ['force', 'Force']], p.forcePushMode === 'force' ? 'force' : 'lease', { label: 'Force push' }), 'With lease rewrites origin but refuses if someone else moved it. Force overwrites origin even if it moved.')}
      </div>
      <div class="group-head">Lane run strip<small>Start stays on the strip. Off moves an action into the ⋯ menu. Frontend links and Data mode only hide.</small></div>
      <div class="list col-pref-list">
        ${settingsRow('play', 'Start / Stop', '', 'Always on the strip', '<span class="hint">Always</span>', 'Primary run control — not hideable.')}
        ${normalizeLaneRunStrip(p.laneRunStrip).map((c) => {
          const meta = LANE_RUN_STRIP_META[c.id] || { label: c.id, icon: 'list', tip: '' };
          const offDetail = (c.id === 'dataMode' || c.id === 'frontendLinks') ? 'Hidden' : 'In the ⋯ menu';
          const sw = `<button class="switch${c.on ? ' on' : ''}" type="button" role="switch" aria-checked="${c.on}" aria-label="Show ${esc(meta.label)} on the run strip" data-lane-run-strip="${c.id}"></button>`;
          return settingsRow(meta.icon, meta.label, '', c.on ? 'On the strip' : offDetail, sw, meta.tip);
        }).join('')}
        ${settingsRow('arrow-counter-clockwise', 'Default strip', '', 'Start, Test, Services; the rest in the ⋯ menu', '<button class="btn" type="button" data-lane-run-strip-reset>Reset</button>', 'Restores Test and Services on the strip; Terminal, Resources, and Finish in ⋯.')}
      </div>
      <div class="group-head">Tabs</div>
      <div class="list">
        ${settingsRow('arrows-clockwise', 'Reopen tabs', '', 'Restore open repos on launch', switchHTML('reopenTabs', p.reopenTabs, 'Reopen tabs'), 'Off clears the saved tab list on launch so you start empty.')}
        ${settingsRow('globe-simple', 'Repo favicons', '', 'Auto-detect, or right-click a tab → Set Icon…', switchHTML('tabFavicons', p.tabFavicons !== false, 'Repo favicons'), 'Looks for root favicons or square logo, icon, glyph, and brand images in the repo. Double-click a tab to rename, or right-click to edit name or icon. Off always uses the presets.')}
        ${settingsRow('clock', 'Tab warm time', '', 'How long a left tab stays hot', optionGroup('warmTabTtlMs', WARM_PRESETS.map(([ms, t]) => [ms, t.replace('seconds', 's').replace('minutes', 'min')]), p.warmTabTtlMs, { num: true, label: 'Tab warm time' }), 'Inside this window, switching back paints the last board instantly while git refreshes. After it freezes you still get one instant paint, then a full reload.')}
      </div>
      <div class="group-head">Reminders</div>
      <div class="list">
        ${settingsRow('clock', 'Remind me about old lanes', '', 'A notification, and a note above Lanes', switchHTML('laneReminders', p.laneReminders !== false, 'Remind me about old lanes'), 'Old lanes get a notification and a note at the top of Lanes, with Finish, Clean up or Snooze. In a project the note covers every repo. Off turns both off.')}
        ${p.laneReminders !== false ? settingsRow('calendar-check', 'Remind after', '', 'How long a lane can be open first', `<select class="select" data-pref="laneReminderAfterH" data-num aria-label="Remind after">${[[4, '4 hours'], [12, '12 hours'], [24, '1 day'], [72, '3 days'], [168, '1 week']].map(([v, t]) => `<option value="${v}"${v === (p.laneReminderAfterH ?? 12) ? ' selected' : ''}>${t}</option>`).join('')}</select>`, 'Counted from when the lane was created. Lanes you keep open on purpose (demo, staging) never get reminders: right-click one and Mark as long-lived.') : ''}
      </div>
`;
  },
  appearance: () => {
    const p = state.prefs;
    const chroma = p.chroma || 'muted';
    return `<h1>Appearance</h1><p class="lede">Theme, surfaces, size, type and graph columns. Stays on ${MACHINE}.</p>
      <div class="group-head">Theme</div>
      <div class="list">
        ${settingsRow('sun', 'Mode', '', isMac ? 'System follows macOS' : 'System follows OS theme', optionGroup('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], p.theme, { label: 'Mode' }), isMac ? 'System tracks light/dark from macOS. Light and Dark stay put.' : 'System tracks light/dark from the OS. Light and Dark stay put.')}
      </div>
      <div class="group-head">Look<small>Every look has a light and a dark side; Mode picks which.</small></div>
      ${themeGridHTML(chroma)}
      <div class="group-head">Preview<small>Sample data. Follows theme, look and the columns below.</small></div>
      <div class="theme-preview" inert aria-hidden="true">
        <div class="graph"><div class="graph-cols" aria-hidden="true"></div><div class="rows"></div></div>
        <div class="file-pane-diff">${renderDiffBody(PREVIEW_HUNKS)}</div>
      </div>
      ${graphSettingsHTML()}
      <div class="group-head">Display</div>
      <div class="list">
        ${settingsRow('magnifying-glass', 'Zoom', '', '', optionGroup('zoom', [[0.8, '80%'], [0.9, '90%'], [1, '100%'], [1.1, '110%'], [1.25, '125%']], p.zoom, { num: true, label: 'Zoom' }), 'Scales the whole window. 100% is the design size.')}
        ${settingsRow('list', 'Font', '', 'Bundled packs; System is SF / UI fonts', optionGroup('fontPack', [['system', 'System'], ['inter-jetbrains', 'Inter + JetBrains Mono'], ['ibm-plex', 'IBM Plex']], p.fontPack, { label: 'Font' }), 'UI text and mono (SHAs, paths). Inter / Plex ship inside Plenum. Switch and it should change right away.')}
      </div>
      <div class="group-head">Authorship<small>Read from the commit: Co-authored-by, Made-with, Generated-with, Assisted-by.</small></div>
      <p class="lede ab-lede">When a trailer names a known tool, the graph avatar gets a corner mark. Humans stay plain. The lane tip pill uses the same mark.</p>
      ${authorshipBadgeLegendHTML(iconHTML)}`;
  },
  accounts: () => {
    const a = state.accounts;
    const id = state.identity;
    const local = state.identityScope === 'local' && id?.local;
    const shown = (local ? id.local : id?.global) || { name: '', email: '' };
    const fallback = local ? id.global : { name: '', email: '' };
    const helper = a?.helper?.length ? a.helper.join(', ') : '';
    const where = /osxkeychain/.test(helper) ? 'Keychain' : helper ? `credential helper (${esc(helper)})` : '';
    const saved = (a?.hosts || []).map((h) => `<div class="list-row" title="Host + username Plenum remembers. The token stays in ${where || 'your git credential helper'}.">${iconHTML(h.kind === 'github' ? 'github-logo' : 'key')}<div class="name">${esc(h.host)}<small>${esc(h.username)}</small></div><div class="detail">Token in ${where || 'git credential helper'}</div><span class="status on"><i></i>Saved</span><button class="btn" type="button" data-remove-host="${esc(h.host)}" data-user="${esc(h.username)}">Remove</button></div>`).join('')
      || `<div class="list-row" title="Tokens you save on this page are listed here.">${iconHTML('key')}<div class="name">None saved</div><div class="detail">${a?.gh?.state === 'wired' ? 'Not needed for github.com. gh handles it.' : 'Without gh or a token, https remotes keep asking.'}</div><span></span><span></span></div>`;
    const field = (name, ph, type = 'text') => `<input class="input" name="${name}" type="${type}" placeholder="${ph}" aria-label="${ph}" autocomplete="off" required />`;
    const ssh = !a ? '' : a.ssh.state === 'keys' ? `${a.ssh.count} key${a.ssh.count === 1 ? '' : 's'} in ssh-agent` : a.ssh.state === 'none' ? 'ssh-agent has no keys' : 'No ssh-agent running';
    const gh = a?.gh;
    const ghCmd = (c) => `<code>${c}</code>`;
    const ghRow = !gh ? settingsRow('github-logo', 'GitHub CLI', '', '', '<span class="status"><i></i>Checking…</span>')
      : gh.state === 'wired' ? settingsRow('github-logo', 'GitHub CLI', `@${esc(gh.login)}`, 'Git uses gh for github.com. Nothing to set up.', '<span class="status on"><i></i>Connected</span>', 'gh is git’s credential helper for github.com, so https push and pull use your gh login.')
      : gh.state === 'signed-in' ? settingsRow('github-logo', 'GitHub CLI', `@${esc(gh.login)}`, 'Signed in, but git doesn’t use it yet.', '<button class="btn primary" type="button" data-gh-setup>Use for git</button>', 'Runs gh auth setup-git: makes gh git’s credential helper for github.com.')
      : gh.state === 'signed-out' ? settingsRow('github-logo', 'GitHub CLI', 'Not signed in', `Run ${ghCmd('gh auth login')} in a terminal, then come back.`, '<span class="status warn"><i></i>Signed out</span>')
      : settingsRow('github-logo', 'GitHub CLI', 'Not installed', `Easiest: install gh (${ghCmd('brew install gh')}) and run ${ghCmd('gh auth login')}.`, '<span class="status warn"><i></i>Missing</span>');
    const ghToken = gh && gh.state !== 'wired' && gh.state !== 'signed-in'
      ? `<form class="list-row acct" data-acct="github" title="Saves github.com via git credential approve.">${iconHTML('key')}<div class="name">Or use a token<small>Personal access token, repo scope</small></div><div class="acct-fields">${field('token', 'Personal access token', 'password')}</div><button class="btn primary" type="submit">Save</button><span></span></form>`
      : '';
    const tab = activeTab();
    const scopeDetail = state.board
      ? (tab ? esc(tab.title) : '')
      : 'Open a repo to set a local identity';
    return `<h1>Git &amp; hosts</h1><p class="lede">Commit author, and how https remotes log in. Tokens go to git’s helper${where ? ` (${where})` : ''}. Plenum only remembers host + username.</p>
      <div class="group-head">Git identity<small>Writes user.name / user.email in git config, not app prefs.</small></div>
      <div class="list">
        ${settingsRow('user', 'Applies to', '', scopeDetail, optionGroup('identityScope', [['global', 'All repositories'], ...(state.board ? [['local', 'Current repository']] : [])], state.identityScope, { label: 'Identity scope' }), 'All repositories → ~/.gitconfig. Current repository → only the open tab’s local config.')}
        ${settingsRow('user', 'Name', '', '', `<input class="input" data-identity="name" value="${esc(shown.name)}" placeholder="${esc(fallback.name || 'Your name')}" aria-label="Git name" />`, 'Author name on new commits.')}
        ${settingsRow('user', 'Email', '', '', `<input class="input" data-identity="email" value="${esc(shown.email)}" placeholder="${esc(fallback.email || 'you@example.com')}" aria-label="Git email" />`, 'Author email. Same one remotes and hosting expect.')}
      </div>
      <div class="group-head">GitHub<small>GitHub CLI handles login. A token is the fallback.</small></div>
      <div class="list">${ghRow}${ghToken}</div>
      <div class="group-head">Saved tokens</div>
      <div class="list">${saved}</div>
      <div class="group-head">Other hosts<small>Access token with repo scope, not your password.</small></div>
      <div class="list">
        <form class="list-row acct" data-acct="https" title="Any https git host. Hostname only, no https://.">${iconHTML('link-simple')}<div class="name">Other host<small>Any https remote</small></div><div class="acct-fields">${field('host', 'git.example.com')}${field('username', 'Username')}${field('token', 'Token', 'password')}</div><button class="btn primary" type="submit">Save</button><span></span></form>
      </div>
      <div class="group-head">SSH<small>Plenum doesn’t manage keys. Git uses ssh-agent and ~/.ssh/config.</small></div>
      <div class="list">${settingsRow('terminal-window', 'ssh-agent', '', '', `<span class="status${a?.ssh.state === 'keys' ? ' on' : ' warn'}"><i></i>${ssh || 'Checking…'}</span>`, 'Status only. Add or unlock keys outside Plenum.')}</div>`;
  },
  repositories: () => {
    const tabs = state.store.tabs;
    if (!tabs.length) {
      return `<h1>Branches &amp; folders</h1><p class="lede">Team branch and lanes folder for the open project.</p>
      <div class="list">${settingsRow('folder-simple', 'No repository open', '', 'Open one from the empty screen or ⌘P.', '', 'These settings follow the open tab.')}</div>`;
    }
    const head = `<h1>Branches &amp; folders</h1><p class="lede">Team branch and lanes folder for this project. Pick another project at the top of the sidebar. Start / Test commands live under Lane recipe.</p>`;
    const t = tabs.find((x) => x.id === state.store.activeId) || tabs[0];
    const b = state.repoBoards.get(t.path);
    const bErr = !b ? state.repoBoardErrors.get(t.path) : '';
    const loadingBadge = bErr
      ? `<span class="status warn" title="${esc(bErr)}"><i></i>Unavailable</span>`
      : '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Loading…</span>';
    const root = b?.root || t.path;
    const folder = state.prefs.repoOverrides?.[root]?.lanesFolder || '';
    const laneDetail = !b ? loadingBadge
      : b.hasManifest
        ? `<span class="mono">.plenum/lane.yaml</span>${b.manifestSummary?.run ? ` · run <span class="mono">${esc(b.manifestSummary.run)}</span>` : ''}`
        : 'No lane.yaml yet — open Lane to run setup.';
    return `${head}
      <div class="group-head">${esc(t.title)}<small class="mono">${esc(b?.displayRoot || t.path)}</small></div>
      <div class="list">
        ${settingsRow('shield-check', 'Team tip', b?.teamBranchSource === 'override' ? 'Override (local git config)' : 'Behind counts against this', b ? `<span class="mono">${esc(b.teamRef)}</span>` : loadingBadge, b ? teamBranchControlHTML(b, root, t.title) : '', 'Integration tip Protected and lanes count ↓↑ against. Not a lock — Protected is the main checkout. Auto re-reads origin/HEAD. Stored as local git config plenum.teamBranch.')}
        ${settingsRow('git-fork', 'Comparison baselines', 'Extra tips to count ↓↑ against', b ? baselinesControlHTML(b, root, t.title) : loadingBadge, '', 'Long-lived tips like demo or staging. Comparison only: they are not protected. Pick one in the Local header. Stored as local git config plenum.baseline.')}
        ${settingsRow('tree-structure', 'Lanes folder', 'Where Create lane puts worktrees', `Blank → <span class="mono">${esc(state.prefs.defaultLanesFolder || '.worktrees')}</span> from General`, `<input class="input" data-lanes-root="${esc(root)}" value="${esc(folder)}" placeholder="${esc(state.prefs.defaultLanesFolder || '.worktrees')}" aria-label="Lanes folder for ${esc(t.title)}" />`, 'This repo only. Relative paths sit under the checkout; absolute paths are fine.')}
        ${settingsRow('stack', 'Lane recipe', 'Start, Test, ports, services', laneDetail, '<button class="btn" type="button" data-open-lane>Open Lane recipe</button>', 'Opens Settings → Lane recipe to edit .plenum/lane.yaml as a form, or run Lane setup when the file is missing.')}
      </div>`;
  },
  privacy: () => {
    const p = state.prefs;
    return `<h1>Privacy</h1><p class="lede">What Plenum asks you, and what it looks up outside ${MACHINE}.</p>
      <div class="list">
        ${settingsRow('pencil-simple', 'Feedback prompts', '', 'A rare check-in, and Report on errors', switchHTML('feedbackPrompts', p.feedbackPrompts !== false, 'Feedback prompts'), 'After about a week, then roughly monthly, a sticky notification asks how Plenum is going when you have been idle. After an update it waits about half an hour, then asks on your next click or key — not out of the blue. Your answer is not sent anywhere. Good may ask for a GitHub star once. Not great opens Feedback, which becomes a GitHub issue only if you file it. Stays until you answer or dismiss. Off also hides the Report link on errors. Feedback in the palette always works.')}
        ${settingsRow('user', 'Gravatar avatars', '', 'From commit and account email', switchHTML('gravatar', p.gravatar !== false, 'Gravatar avatars'), 'Face from a hash of the commit email, and of your Plenum account email in the sidebar. Off keeps letter marks only.')}
      </div>`;
  },
  lane: () => lanePageHTML(),
  secrets: () => secretsPageHTML(),
  account: () => accountPageHTML(),
  conventions: () => conventionsPageHTML(),
  vault: () => vaultPageHTML(),
  skills: () => skillsPageHTML(),
  resources: () => resourcesPageHTML(),
  setup: () => setupWizardHTML(),
  statistics: () => statsPageHTML(),
  agents: () => {
    const a = state.agents;
    const head = `<h1>Agents</h1><p class="lede">Let Cursor, Claude Code and Codex create, start and test lanes through Plenum.</p>`;
    if (!a) {
      return `${head}<div class="list" aria-busy="true">${settingsRow('plugs-connected', 'Checking agent tools…', '', '', '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Loading…</span>')}</div>`;
    }
    const status = (kind, text) => `<span class="status${kind ? ` ${kind}` : ''}"><i></i>${text}</span>`;
    const btn = (label, attr, primary = false) => `<button class="btn${primary ? ' primary' : ''}" type="button" ${attr}>${label}</button>`;
    const note = (body) => `<div class="agents-note">${body}</div>`;
    const { launcher } = a;
    const cmd = settingsRow('terminal-window', 'plenum', `${esc(state.appInfo.version || '…')} ${betaMarkHTML(true)}`, `<span class="mono">${esc(launcher.shown || launcher.path)}</span>`,
      launcher.onPath ? status('on', 'On your PATH') : btn('Add to PATH', 'data-agent-link'),
      "Lets you type plenum in your own terminal. Agents don't need this.")
      + (!launcher.onPath && agentsView.linkCmd
        ? note(isWindows
          ? `${esc(agentsView.linkCmd)}<div class="row-end">${btn('Copy', 'data-link-copy')}${btn('Check again', 'data-link-recheck', true)}</div>`
          : `Plenum can't write to ${esc(launcher.linkPath)} itself. Paste this in Terminal, then check again:<pre>${esc(agentsView.linkCmd)}</pre><div class="row-end">${btn('Copy', 'data-link-copy')}${btn('Check again', 'data-link-recheck', true)}</div>`)
        : '');
    const clientRow = (c) => {
      const id = `data-client="${esc(c.id)}"`;
      const file = esc(c.shown || c.file);
      const row = {
        'not-installed': [`Not installed on ${MACHINE}.`, ''],
        missing: ["Doesn't know about Plenum yet.", status('warn', 'Missing') + btn('Show lines', `data-agent-lines ${id}`) + btn('Add', `data-agent-add ${id}`, true)],
        ok: [`<span class="mono">${file}</span>`, status('on', 'Set up') + btn('Remove', `data-agent-remove ${id}`)],
        stale: ['Points at an old Plenum.', status('warn', 'Out of date') + btn('Show lines', `data-agent-lines ${id}`) + btn('Fix', `data-agent-add ${id}`, true)],
        unreadable: [`<span class="mono">${file}</span>: ${esc(c.reason)}`, status('warn', "Can't edit")],
      }[c.state] || ['', ''];
      const html = settingsRow('plugs-connected', esc(c.label), '', row[0], row[1] && `<span class="row-actions">${row[1]}</span>`);
      const lines = agentsView.lines[c.id];
      return (c.state === 'not-installed' ? html.replace('class="list-row"', 'class="list-row off"') : html)
        + ((c.state === 'missing' || c.state === 'stale') && lines ? note(`Adds to <span class="mono">${esc(c.shown || lines.file)}</span>:<pre>${esc(lines.lines)}</pre>`) : '')
        + (c.state === 'ok' && agentsView.restart[c.id] ? note(`Restart ${esc(c.label)} to pick it up.`) : '');
    };
    const tabs = state.store.tabs;
    const repos = !tabs.length
      ? `<p class="lede">Open a repository to see whether agents can run it.</p>`
      : `<div class="list">${tabs.map((t) => {
        const b = state.repoBoards.get(t.path);
        const bErr = !b ? state.repoBoardErrors.get(t.path) : '';
        const root = b?.root || t.path;
        return settingsRow('folder-simple', esc(t.title), '',
          bErr ? esc(bErr) : (b && !b.hasManifest ? 'No lane setup yet. Agents can create lanes but not start them.' : ''),
          !b ? (bErr ? status('warn', 'Unavailable') : '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Loading…</span>')
            : b.hasManifest ? status('on', 'Ready for agents') : btn('Lane setup…', `data-setup-root="${esc(root)}"`));
      }).join('')}</div>`;
    const s = a.settings;
    const sw = (key, label) => `<button class="switch${s[key] ? ' on' : ''}" type="button" role="switch" aria-checked="${!!s[key]}" aria-label="${label}" data-agent-set="${key}"></button>`;
    const sel = (key, label) => `<select class="select" aria-label="${label}" data-agent-set="${key}">${[['allow', 'Allow'], ['never', 'Never']].map(([v, t]) => `<option value="${v}"${s[key] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
    return `${head}
      <div class="group-head">Command</div>
      <div class="list">${cmd}</div>
      <div class="group-head">Clients<small>What each tool needs to reach Plenum.</small></div>
      <div class="list">${a.clients.map(clientRow).join('')}</div>
      <div class="group-head">Repositories<small>Agents can only start lanes where the repo has lane setup.</small></div>
      ${repos}
      <div class="group-head">What agents may do<small>Applies to Plenum's agent tools, not the <span class="mono">plenum</span> command in a shell. Push stays with whoever is in the lane.</small></div>
      <div class="list">
        ${settingsRow('play', 'Start, stop and test lanes', '<span class="mono">lane.up, lane.down, lane.test, lane.exec</span>', '', sw('run', 'Start, stop and test lanes'), "Lets agents run the repo's start, stop and test commands on lane ports, and one-off commands with the lane's secrets injected. Starting past the migration check stays with you.")}
        ${settingsRow('tree-structure', 'Create lanes', '<span class="mono">lane.create</span>', '', sw('create', 'Create lanes'), 'Lets agents create worktrees from the team branch.')}
        ${settingsRow('warning-circle', 'Remove lanes', '<span class="mono">lane.remove</span>', '', sel('remove', 'Remove lanes'), 'Agents can remove lanes that are safe to remove. Unsafe ones stay with you on the board.')}
        ${settingsRow('git-merge', 'Merge lanes into the team branch', '<span class="mono">lane.finish</span>', '', sel('merge', 'Merge lanes into the team branch'), 'Lets an agent merge a lane into the team branch, then remove it. Needs Remove lanes on too. Agents never push.')}
        ${settingsRow('git-commit', 'Let agents keep lane history (merge commits)', '<span class="mono">lane.finish mode: merge</span>', '', sel('mergeCommits', 'Let agents keep lane history (merge commits)'), 'By default agents squash a lane into one commit. Allow lets them make a merge commit instead, which brings every lane commit into the team branch history. The secret check scans each commit and the net change, but a value split across commits and later removed can slip through, so a secret may end up in history.')}
        ${settingsRow('files', 'Write lane setup', '<span class="mono">repo.doctor</span>', '', sel('writeSetup', 'Write lane setup'), 'Lets an agent create .plenum/lane.yaml in a repo that has none. It never replaces one.')}
        ${settingsRow('lock-key', 'Expose secret values to agents', '<span class="mono">secrets.get</span>', 'Start/Test still inject without exposing values. Allow puts values into MCP.', sel('readSecrets', 'Expose secret values to agents'), 'Lets an agent read env.from values for interactive testing (sign-in, curl), one key at a time: turn on Agents can read per key in Settings → Secrets. Prefer leaving this off.')}
      </div>`;
  },
};

function openLaneSetup(root = state.board?.root) {
  state.settings.setupRoot = root;
  state.settings.setupTabId = state.store.activeId;
  openSettings('setup');
}

function parseReadyInput(text) {
  const raw = String(text || '').trim();
  if (!raw) return undefined;
  const parts = raw.includes(',') && !/[;&|]/.test(raw)
    ? raw.split(',').map((s) => s.trim()).filter(Boolean)
    : [raw];
  const out = parts.map((s) => (/^\d{1,5}$/.test(s) ? Number(s) : s));
  return out.length ? out : undefined;
}

function manifestToDraft(m) {
  const services = m?.services && typeof m.services === 'object' ? m.services : {};
  const shRaw = m?.shared;
  const shared = typeof shRaw === 'string'
    ? { run: shRaw, readyText: '', stop: '', env: {}, timeout: null }
    : (shRaw && typeof shRaw === 'object')
      ? {
        run: shRaw.run || '',
        readyText: Array.isArray(shRaw.ready) ? shRaw.ready.join(', ') : (shRaw.ready != null ? String(shRaw.ready) : ''),
        stop: shRaw.stop || '',
        env: { ...(shRaw.env || {}) },
        timeout: shRaw.timeout ?? null,
      }
      : { run: '', readyText: '', stop: '', env: {}, timeout: null };
  const expose = {};
  for (const [k, v] of Object.entries(m?.ports?.expose || {})) {
    if (v != null && typeof v === 'object') {
      // link:false wins: scheme only shapes the link, so an unlinked https port is the same as 'none'.
      // kind: hidden already means "no link", so it keeps its own scheme.
      const kind = v.kind || '';
      const scheme = (v.scheme === 'none' || (v.link === false && kind !== 'hidden')) ? 'none' : (v.scheme === 'https' ? 'https' : 'http');
      expose[k] = { port: Number(v.port), scheme, host: v.host || '', kind };
    } else if (v != null && v !== '') {
      expose[k] = { port: Number(v), scheme: 'http', host: '', kind: 'hidden' }; // bare number = hidden
    }
  }
  const readyText = Array.isArray(m?.ready) ? m.ready.join(', ') : (m?.ready != null ? String(m.ready) : '');
  return {
    prereq: m?.prereq || '',
    setup: m?.setup || '',
    shared,
    run: m?.run || '',
    readyText,
    test: m?.test || '',
    resources: resourcesToDraft(m?.resources),
    protectedMode: m?.protected === 'shared' ? 'shared' : 'isolated',
    env: {
      from: [...(m?.env?.from || [])],
      copy: [...(m?.env?.copy || [])],
      set: { ...(m?.env?.set || {}) },
    },
    ports: {
      offset: m?.ports?.offset ?? 100,
      host: m?.ports?.host || '',
      slots: m?.ports?.slots != null ? String(m.ports.slots) : '',
      expose,
    },
    services: Object.entries(services).map(([name, svc]) => ({
      name,
      mode: svc?.mode || 'shared',
      snapshot: svc?.snapshot || '',
      teardown: svc?.teardown || '',
    })),
    data: {
      migrations: m?.data?.migrations || '',
      pending: m?.data?.pending || '',
      apply: m?.data?.apply || '',
      snapshot: m?.data?.snapshot || '',
    },
  };
}

function draftToWritePayload(d) {
  const services = {};
  for (const svc of d.services || []) {
    const name = String(svc.name || '').trim();
    if (!name) continue;
    services[name] = {
      mode: svc.mode || 'shared',
      snapshot: svc.snapshot || undefined,
      teardown: svc.teardown || undefined,
    };
  }
  const shRun = String(d.shared?.run || '').trim();
  const shReady = parseReadyInput(d.shared?.readyText);
  const shEnv = Object.fromEntries(
    Object.entries(d.shared?.env || {}).filter(([k]) => String(k || '').trim()),
  );
  const shTimeout = d.shared?.timeout ? Number(d.shared.timeout) : undefined;
  const shStop = String(d.shared?.stop || '').trim();
  let shared;
  if (shRun || shReady?.length || Object.keys(shEnv).length) {
    if (!shReady?.length && !Object.keys(shEnv).length && !shTimeout && !shStop) {
      shared = shRun;
    } else {
      shared = {
        ...(shRun ? { run: shRun } : {}),
        ...(shReady?.length ? { ready: shReady } : {}),
        ...(shStop ? { stop: shStop } : {}),
        ...(Object.keys(shEnv).length ? { env: shEnv } : {}),
        ...(shTimeout ? { timeout: shTimeout } : {}),
      };
    }
  }
  const defaultHost = String(d.ports?.host || '').trim().toLowerCase() || 'localhost';
  const expose = {};
  for (const [k, v] of Object.entries(d.ports?.expose || {})) {
    const name = String(k || '').trim();
    if (!name || v == null) continue;
    const port = Number(typeof v === 'object' ? v.port : v);
    if (!Number.isFinite(port) || port <= 0) continue;
    const scheme = typeof v === 'object' ? (v.scheme || 'http') : 'http';
    let host = typeof v === 'object' ? String(v.host || '').trim() : '';
    if (host.toLowerCase() === defaultHost) host = '';
    const kind = typeof v === 'object' ? (v.kind || '') : '';
    if (scheme === 'http' && !host && kind === 'hidden') expose[name] = port;
    else expose[name] = { port, scheme, link: scheme !== 'none' && kind !== 'hidden', ...(host ? { host } : {}), ...(kind ? { kind } : {}) };
  }
  const rawSlots = d.ports?.slots;
  const slots = rawSlots !== '' && rawSlots != null && Number.isInteger(Number(rawSlots)) && Number(rawSlots) >= 1
    ? Number(rawSlots)
    : undefined;
  const recipeHost = String(d.ports?.host || '').trim();
  return {
    version: 1,
    prereq: d.prereq || undefined,
    setup: d.setup || undefined,
    shared,
    run: d.run || undefined,
    ready: parseReadyInput(d.readyText),
    test: d.test || undefined,
    resources: draftToResources(d.resources),
    protected: d.protectedMode === 'shared' ? 'shared' : undefined,
    env: {
      from: [...(d.env?.from || [])].map((x) => String(x || '').trim()).filter(Boolean),
      copy: [...(d.env?.copy || [])].map(String).filter(Boolean),
      set: { ...(d.env?.set || {}) },
    },
    ports: {
      offset: Number(d.ports?.offset ?? 100),
      ...(recipeHost && recipeHost.toLowerCase() !== 'localhost' ? { host: recipeHost } : {}),
      ...(slots != null ? { slots } : {}),
      expose,
    },
    services,
    data: {
      migrations: d.data?.migrations || undefined,
      pending: d.data?.pending || undefined,
      apply: d.data?.apply || undefined,
      snapshot: d.data?.snapshot || undefined,
    },
  };
}

function normalizeDraftForDirty(d) {
  if (!d) return d;
  return {
    ...d,
    env: {
      ...d.env,
      from: (d.env?.from || []).map((x) => String(x || '').trim()).filter(Boolean),
    },
  };
}

function laneDraftDirty(lane = state.lane) {
  if (!lane?.draft || !lane.lastLoadedDraft) return false;
  return JSON.stringify(normalizeDraftForDirty(lane.draft)) !== JSON.stringify(normalizeDraftForDirty(lane.lastLoadedDraft));
}

function rememberLaneDraft(lane = state.lane) {
  if (!lane?.root) return;
  state.laneByRoot.set(lane.root, {
    draft: lane.draft ? structuredClone(lane.draft) : null,
    lastLoadedText: lane.lastLoadedText,
    lastLoadedDraft: lane.lastLoadedDraft ? structuredClone(lane.lastLoadedDraft) : null,
  });
}

function activeLaneRoot() {
  const t = activeTab();
  if (!t) return null;
  const b = state.repoBoards.get(t.path);
  if (b?.root) return b.root;
  if (state.board?.root) return state.board.root;
  return t.path;
}

async function loadLane({ force = false } = {}) {
  seedActiveRepoBoard();
  const t = activeTab();
  if (!t) {
    state.lane = null;
    if (state.settings.open && state.settings.page === 'lane') renderSettings();
    return;
  }
  const root = activeLaneRoot();
  const cached = state.laneByRoot.get(root);
  const keepDirty = !force && cached?.draft && cached.lastLoadedDraft
    && JSON.stringify(cached.draft) !== JSON.stringify(cached.lastLoadedDraft);
  state.lane = {
    root,
    loading: true,
    path: null,
    text: null,
    error: null,
    diskChanged: false,
    draft: keepDirty ? structuredClone(cached.draft) : null,
    lastLoadedText: cached?.lastLoadedText ?? null,
    lastLoadedDraft: keepDirty ? structuredClone(cached.lastLoadedDraft) : null,
  };
  if (state.settings.open && state.settings.page === 'lane') renderSettings();
  const seq = state.switchSeq;
  try {
    const res = await invoke('repo.getManifest', root);
    if (seq !== state.switchSeq || activeLaneRoot() !== root) return;
    const nextDraft = res.manifest ? manifestToDraft(res.manifest) : null;
    if (keepDirty && state.lane.draft) {
      state.lane = {
        ...state.lane,
        loading: false,
        path: res.path,
        text: res.text,
        error: res.error,
        problems: res.problems || [],
        diskChanged: !!(res.text != null && state.lane.lastLoadedText != null && res.text !== state.lane.lastLoadedText),
      };
    } else {
      state.lane = {
        root,
        loading: false,
        path: res.path,
        text: res.text,
        error: res.error,
        problems: res.problems || [],
        diskChanged: false,
        draft: nextDraft,
        lastLoadedText: res.text,
        lastLoadedDraft: nextDraft ? structuredClone(nextDraft) : null,
      };
      rememberLaneDraft(state.lane);
    }
  } catch {
    if (seq !== state.switchSeq || activeLaneRoot() !== root) return;
    state.lane = { ...state.lane, loading: false, error: 'Could not read lane.yaml' };
  }
  if (state.settings.open && state.settings.page === 'lane' && activeLaneRoot() === root) renderSettings();
}

function lanePageHTML() {
  const tabs = state.store.tabs;
  if (!tabs.length) {
    return `<h1>Lane</h1><p class="lede">Edit <span class="mono">.plenum/lane.yaml</span> for the open repository — Start, Test, ports, env, and services.</p>
      <div class="list">${settingsRow('folder-simple', 'No repository open', '', 'Open one from the empty screen or ⌘P.', '', 'Lane settings follow the open tab’s primary checkout.')}</div>`;
  }
  const t = tabs.find((x) => x.id === state.store.activeId) || tabs[0];
  const b = state.repoBoards.get(t.path);
  const lane = state.lane;
  const head = `<h1>Lane</h1><p class="lede">Recipe for Start / Stop / Test on this repo (<span class="mono">.plenum/lane.yaml</span>). Edits apply to every worktree.</p>
    <div class="group-head">${esc(t.title)}<small class="mono">${esc(b?.displayRoot || lane?.root || t.path)}</small></div>`;
  if (!lane || lane.loading) {
    return `${head}<div class="list">${settingsRow('stack', 'Lane recipe', '', '', '<span class="status"><i></i>Loading…</span>', 'Reads the live manifest from the primary checkout.')}</div>`;
  }
  if (!lane.text && !lane.error) {
    return `${head}<div class="list">${settingsRow('stethoscope', 'Lane recipe', 'No .plenum/lane.yaml yet', 'Lanes still show; they just can’t start until you write a recipe.', `<span class="row-actions"><span class="status warn"><i></i>Not runnable</span><button class="btn primary" type="button" data-setup-root="${esc(lane.root)}" title="Doctor the repo and review a proposed lane.yaml">${iconHTML('stethoscope', 'sm')}Lane setup…</button></span>`, 'Doctor reads the repo and proposes a manifest. Write from the setup page.')}</div>`;
  }
  if (lane.error || !lane.draft) {
    return `${head}
      <div class="list">${settingsRow('warning-circle', 'Can’t parse lane.yaml', '', esc(lane.error || 'Invalid manifest'), `<span class="row-actions"><span class="status warn"><i></i>Not runnable</span><button class="btn" type="button" data-edit-manifest="${esc(lane.root)}" title="Open .plenum/lane.yaml in your editor">${iconHTML('pencil-simple', 'sm')}Edit file</button><button class="btn" type="button" data-lane-reload>Reload</button></span>`, 'Fix the file in your editor, then Reload. This page only form-edits a parseable v1 manifest.')}</div>
      <div class="group-head">Raw file</div>
      <pre class="setup-yaml mono" tabindex="0">${esc(lane.text || '')}</pre>`;
  }
  const d = lane.draft;
  const dirty = laneDraftDirty(lane);
  const status = `<span class="status on"><i></i>Runnable</span>`;
  const disk = lane.diskChanged
    ? settingsRow('arrows-clockwise', 'File changed on disk', '', 'Your form has unsaved edits. Reload drops them and takes the file.', '<button class="btn" type="button" data-lane-reload>Reload</button>', 'Someone (or Edit file) changed .plenum/lane.yaml while this form was open.')
    : '';
  const exposeEntries = Object.entries(d.ports.expose || {});
  const exposeRows = (exposeEntries.length ? exposeEntries : [['', { port: '', scheme: 'http', host: '', kind: '' }]]).map(([name, spec], i, all) => {
    const obj = spec != null && typeof spec === 'object';
    const port = obj ? (spec.port ?? '') : (spec ?? '');
    const scheme = obj ? (spec.scheme || 'http') : 'http';
    const host = obj ? (spec.host || '') : '';
    const kind = obj ? (spec.kind || '') : '';
    const opts = (list, cur) => list.map(([v, t]) => `<option value="${v}"${cur === v ? ' selected' : ''}>${t}</option>`).join('');
    const schemeSel = `<select class="select" data-lane-expose-scheme="${i}" aria-label="Scheme ${i + 1}">${opts([['http', 'http'], ['https', 'https'], ['none', 'no link']], scheme)}</select>`;
    const kindSel = `<select class="select" data-lane-expose-kind="${i}" aria-label="Kind ${i + 1}">${opts([['', 'No kind'], ['frontend', 'Frontend'], ['backend', 'Backend'], ['hidden', 'Hidden']], kind)}</select>`;
    const label = name || `row ${i + 1}`;
    const move = (dir, icon, off) => `<button class="iconbtn" type="button" data-lane-expose-move="${dir}" data-lane-expose-at="${i}" title="Move ${dir}" aria-label="Move ${esc(label)} ${dir}"${off ? ' disabled' : ''}>${iconHTML(icon, 'sm')}</button>`;
    return `<div class="setup-port-row port"><input class="input mono" data-lane-expose-name="${i}" value="${esc(name)}" placeholder="web" aria-label="Port name ${i + 1}" /><input class="input mono" data-lane-expose-port="${i}" value="${esc(port)}" placeholder="5173" aria-label="Base port ${i + 1}" />${schemeSel}<span class="row-actions">${move('up', 'arrow-up', i === 0)}${move('down', 'arrow-down', i === all.length - 1)}<button class="iconbtn" type="button" data-lane-row-remove title="Remove" aria-label="Remove ${i + 1}">${iconHTML('x', 'sm')}</button></span><input class="input mono" data-lane-expose-host="${i}" value="${esc(host)}" placeholder="${esc(d.ports?.host || 'localhost')}" aria-label="Host ${i + 1}" />${kindSel}</div>`;
  }).join('');
  const copyList = (d.env.copy || []).length
    ? (d.env.copy || []).map((p, i) =>
      `<div class="setup-port-row"><input class="input mono" data-lane-copy="${i}" value="${esc(p)}" placeholder=".env" aria-label="Env copy ${i + 1}" /><button class="iconbtn" type="button" data-lane-copy-remove="${i}" title="Remove" aria-label="Remove env copy">${iconHTML('x', 'sm')}</button></div>`).join('')
    : `<div class="lane-empty">None yet — copy untracked env files into each lane on prepare.</div>`;
  const setEntries = Object.entries(d.env.set || {});
  const setRows = (setEntries.length ? setEntries : [['', '']]).map(([k, v], i) =>
    `<div class="setup-port-row pair"><input class="input mono" data-lane-set-key="${i}" value="${esc(k)}" placeholder="API_URL" aria-label="Env key ${i + 1}" /><input class="input mono" data-lane-set-val="${i}" value="${esc(v)}" placeholder="http://localhost:{port.api}" aria-label="Env value ${i + 1}" /><button class="iconbtn" type="button" data-lane-row-remove title="Remove" aria-label="Remove ${i + 1}">${iconHTML('x', 'sm')}</button></div>`).join('');
  const shEnvEntries = Object.entries(d.shared?.env || {});
  const shEnvRows = shEnvEntries.length
    ? shEnvEntries.map(([k, v], i) =>
      `<div class="setup-port-row pair"><input class="input mono" data-lane-sh-env-key="${i}" value="${esc(k)}" placeholder="DB_PORT" aria-label="Infrastructure env key ${i + 1}" /><input class="input mono" data-lane-sh-env-val="${i}" value="${esc(v)}" placeholder="5432" aria-label="Infrastructure env value ${i + 1}" /><button class="iconbtn" type="button" data-lane-sh-env-remove title="Remove" aria-label="Remove infrastructure env ${i + 1}">${iconHTML('x', 'sm')}</button></div>`).join('')
    : `<div class="lane-empty">None — shared runs with a clean environment (env.from secrets still apply, never lane env.set).</div>`;
  const fromList = (d.env.from || []).length
    ? (d.env.from || []).map((k, i) =>
      `<div class="setup-port-row"><input class="input mono" data-lane-from="${i}" value="${esc(k)}" placeholder="DATABASE_URL" aria-label="Secret env key ${i + 1}" /><button class="iconbtn" type="button" data-lane-from-remove="${i}" title="Remove" aria-label="Remove secret key">${iconHTML('x', 'sm')}</button></div>`).join('')
    : `<div class="lane-empty">None yet — declare secret key names here, then set their values in Secrets.</div>`;
  const svcRows = (d.services || []).map((svc, i) => {
    const mode = svc.mode || 'shared';
    const modeSel = `<select class="select" data-lane-svc-mode="${i}" aria-label="Mode for ${esc(svc.name || `service ${i + 1}`)}">${[['shared', 'shared'], ['snapshot', 'snapshot'], ['isolated', 'isolated']].map(([v, t]) => `<option value="${v}"${mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
    return `${settingsRow('database', esc(svc.name || `Service ${i + 1}`), 'Name + mode', '', `<span class="row-actions"><input class="input mono" data-lane-svc-name="${i}" value="${esc(svc.name || '')}" placeholder="db" aria-label="Service name" />${modeSel}<button class="iconbtn" type="button" data-lane-svc-remove="${i}" title="Remove service" aria-label="Remove service">${iconHTML('x', 'sm')}</button></span>`, 'shared = one instance for every lane; snapshot seeds a copy before Start; isolated is reserved for future per-lane data.')}
      ${settingsRow('database', 'Snapshot', 'Command before Start', '', `<input class="input mono" data-lane-svc-snap="${i}" value="${esc(svc.snapshot || '')}" placeholder="pg_dump …" aria-label="Snapshot command" />`, 'Required when mode is snapshot (or set data.snapshot below).')}
      ${settingsRow('arrow-counter-clockwise', 'Teardown', 'Optional', '', `<input class="input mono" data-lane-svc-tear="${i}" value="${esc(svc.teardown || '')}" placeholder="dropdb …" aria-label="Teardown command" />`, 'Parsed today; not run automatically yet.')}`;
  }).join('');
  const resources = d.resources || [];
  // Same rule as doctor's legacyResourcesMigration; only offered on a saved draft, since it rewrites the file.
  const canSplit = !dirty && !resources.length && !!d.shared?.run?.trim() && !!d.run?.trim();
  const exposeNames = Object.keys(d.ports.expose || {});
  const chipField = (kind, i, chosen, label, options) => {
    const chips = chosen.map((n) => `<span class="chip"><span>${esc(n)}</span><button class="chip-x" type="button" data-chip-remove="${esc(n)}" title="Remove" aria-label="Remove ${esc(n)} from ${label}">${iconHTML('x', 'sm')}</button></span>`).join('');
    const free = options.filter((n) => !chosen.includes(n));
    return `<div class="chips" data-lane-res-chips="${kind}" data-lane-res-at="${i}"><span class="chips-label">${label}</span>${chips || '<span class="chips-none">none</span>'}<button class="iconbtn chip-add" type="button" data-chip-add title="Add to ${label}" aria-label="Add to ${label}"${free.length ? '' : ' disabled'}>${iconHTML('plus', 'sm')}</button></div>`;
  };
  const resRows = resources.map((r, i) => {
    const label = esc(r.name.trim() || `resource ${i + 1}`);
    const names = [...new Set(resources.map((o) => o.name.trim()).filter((n) => n && n !== r.name.trim()))];
    const iconSel = `<select class="select" data-lane-res-icon="${i}" aria-label="Icon for ${label}"><option value=""${r.icon ? '' : ' selected'}>Default icon</option>${RESOURCE_ICONS.map((id) => `<option value="${id}"${r.icon === id ? ' selected' : ''}>${id}</option>`).join('')}</select>`;
    return `<div class="list-row res-row">${iconHTML(resourceIcon(r.icon))}
      <div class="name"><input class="input mono" data-lane-res-name="${i}" value="${esc(r.name)}" placeholder="web" aria-label="Resource name ${i + 1}" />${iconSel}</div>
      <div class="detail res-fields">
        <input class="input mono res-run" data-lane-res-run="${i}" value="${esc(r.run)}" placeholder="npm run dev -- --port {port.web}" aria-label="Run command for ${label}" />
        <input class="input mono res-paths" data-lane-res-paths="${i}" value="${esc(r.pathsText || '')}" placeholder="optional paths: apps/web (empty matches the name)" aria-label="Paths for ${label}" />
        <input class="input mono" data-lane-res-ready="${i}" value="${esc(r.readyText)}" placeholder="ready (optional)" aria-label="Ready checks for ${label}" />
        <input class="input mono" data-lane-res-stop="${i}" value="${esc(r.stop)}" placeholder="stop (optional)" aria-label="Stop command for ${label}" />
        ${chipField('needs', i, r.needs, 'needs', names)}
        ${chipField('exposes', i, r.exposes, 'exposes', exposeNames)}
      </div>
      <span class="row-actions"><label class="res-shared" title="One instance per repo, started from the primary checkout and borrowed by every lane."><button class="switch${r.shared ? ' on' : ''}" type="button" role="switch" aria-checked="${r.shared}" aria-label="${label} is shared" data-lane-res-shared="${i}"></button>Shared</label><button class="iconbtn" type="button" data-lane-res-remove="${i}" title="Remove resource" aria-label="Remove ${label}">${iconHTML('x', 'sm')}</button></span><span></span></div>`;
  }).join('');
  const problemRows = (lane.problems || []).map((p) => settingsRow('warning-circle', 'Problem', 'In the file on disk', esc(p), '', 'Start falls back to run until the resources block is fixed.')).join('');
  const protectedSel = `<select class="select" data-lane-field="protectedMode" aria-label="Protected resources">${[['isolated', 'Isolated'], ['shared', 'Shares']].map(([v, t]) => `<option value="${v}"${d.protectedMode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const foot = `<div class="foot lane-foot"${dirty ? '' : ' hidden'}><div class="row-end"><button class="btn" type="button" data-lane-revert>Revert</button><button class="btn primary" type="button" data-lane-save>${iconHTML('files', 'sm')}Save</button></div></div>`;
  return `${head}
    <div class="list">
      ${settingsRow('stack', 'Lane recipe', '<span class="mono">.plenum/lane.yaml</span>', `<span data-lane-state>${dirty ? 'Unsaved changes' : 'Saved'}</span>`, `<span class="row-actions">${status}<button class="btn" type="button" data-edit-manifest="${esc(lane.root)}" title="Open .plenum/lane.yaml in your editor">${iconHTML('pencil-simple', 'sm')}Edit file</button><button class="btn" type="button" data-setup-root="${esc(lane.root)}" title="Doctor the repo and review a proposed lane.yaml">${iconHTML('stethoscope', 'sm')}Re-run setup</button></span>`, 'Save patches .plenum/lane.yaml in place and preserves comments. Re-run setup replaces the file from a doctor proposal.')}
      ${disk}
    </div>
    <div class="group-head">Commands</div>
    <div class="list">
      ${settingsRow('play', 'run', 'Required — Start', '', `<input class="input mono" data-lane-field="run" value="${esc(d.run || '')}" placeholder="npm run dev -- --port {port.web}" aria-label="run" />`, 'What Plenum runs when you press Start. Auto-exports PLENUM_PORT_* and PLENUM_URL_*; use {port.web} or {url.web} when needed.')}
      ${settingsRow('check-circle', 'ready', 'Optional — Ports, URLs, or probe', '', `<input class="input mono" data-lane-field="readyText" value="${esc(d.readyText || '')}" placeholder="http://localhost:{port.web}/health" aria-label="Lane ready probes" />`, 'Comma-separated ports/URLs or a shell probe. Marks lane Starting… until ready.')}
      ${settingsRow('check-circle', 'test', 'Optional', '', `<input class="input mono" data-lane-field="test" value="${esc(d.test || '')}" placeholder="npm test" aria-label="test" />`, 'Lane Test button / lane.test.')}
      ${settingsRow('gear-six', 'setup', 'On create / Open as lane', '', `<input class="input mono" data-lane-field="setup" value="${esc(d.setup || '')}" placeholder="npm install" aria-label="setup" />`, 'Runs each time a worktree is prepared.')}
      ${settingsRow('gear-six', 'prereq', 'Once per machine (non-interactive)', '', `<input class="input mono" data-lane-field="prereq" value="${esc(d.prereq || '')}" placeholder="pnpm --version" aria-label="prereq" />`, 'Runs once per machine before setup on lane create/repair (non-interactive; avoid login prompts).')}
    </div>
    <div class="group-head">Resources<small>When resources are declared, Start runs them instead of <span class="mono">run</span>. Lanes pick which ones they run themselves; the rest are borrowed.</small></div>
    ${problemRows ? `<div class="list res-problems">${problemRows}</div>` : ''}
    <div class="rg-box" data-lane-graph>${resourceGraphSvg(resources)}</div>
    ${resRows ? `<div class="list res-list">${resRows}</div>` : `<div class="lane-empty">None yet — Start runs <span class="mono">run</span>. Add resources to let lanes borrow what they don’t change.${canSplit ? ' Split into resources turns Infrastructure and <span class="mono">run</span> into <span class="mono">infra</span> → <span class="mono">apps</span>.' : ''}</div>`}
    <button class="btn" type="button" data-lane-add-res>${iconHTML('plus', 'sm')}Add resource</button>${canSplit ? ` <button class="btn" type="button" data-lane-split-res title="Move shared.* into a shared infra resource and run into apps, which needs infra">${iconHTML('sliders-horizontal', 'sm')}Split into resources</button>` : ''}
    <div class="list res-protected">
      ${settingsRow('shield-check', 'Protected', 'Lends its resources?', '', protectedSel, 'Isolated: Protected runs its own stack and never lends; lanes borrow a copy Plenum runs from the last commit on the base branch. Shares: its running resources, uncommitted edits included, can serve lanes.')}
    </div>
    <div class="group-head">Infrastructure<small><span class="mono">shared:</span> in lane.yaml · supervised once in Protected; survives lane Stop and skips when ready externally.</small></div>
    <div class="list">
      ${settingsRow('plugs-connected', 'shared.run', 'Optional — Supervised daemon or setup', '', `<input class="input mono" data-lane-field="sharedRun" value="${esc(d.shared?.run || '')}" placeholder="docker compose up db redis" aria-label="Infrastructure run command" />`, 'Runs in Protected with its own clean environment and log. Survives stopping individual lanes.')}
      ${settingsRow('check-circle', 'shared.ready', 'Ports, URLs, or probe', '', `<input class="input mono" data-lane-field="sharedReady" value="${esc(d.shared?.readyText || '')}" placeholder="5432, 6379" aria-label="Infrastructure ready checks" />`, 'Comma-separated ports/URLs (or command). Skips starting infrastructure when already answering.')}
      ${settingsRow('stop', 'shared.stop', 'Optional — Teardown on Stop', '', `<input class="input mono" data-lane-field="sharedStop" value="${esc(d.shared?.stop || '')}" placeholder="docker compose down" aria-label="Infrastructure stop command" />`, 'Runs after Plenum stops the infrastructure process. Needed when the service outlives it (detached containers) or was started outside Plenum.')}
    </div>
    <div class="col-head">shared.env</div>
    <div class="setup-ports">${shEnvRows}</div>
    <button class="btn" type="button" data-lane-add-sh-env>${iconHTML('plus', 'sm')}Add infrastructure variable</button>
    <div class="group-head">Ports<small>Base + offset × stored slot. Protected is always slot 0.</small></div>
    <div class="list">
      ${settingsRow('plugs-connected', 'Offset', '', '', `<input class="input mono" data-lane-field="offset" type="number" min="0" value="${esc(d.ports.offset ?? 100)}" aria-label="Port offset" />`, 'Each prepared lane gets a stored slot so adding or removing worktrees never shifts ports.')}
      ${settingsRow('globe-simple', 'Host', 'Default for exposed links', '', `<input class="input mono" data-lane-field="portsHost" value="${esc(d.ports.host || '')}" placeholder="localhost" aria-label="Default port host" />`, 'Hostname used for all exposed ports unless overridden per port.')}
      ${settingsRow('stack', 'Slots', 'Total cap including Protected (slot 0)', '', `<input class="input mono" data-lane-field="portsSlots" type="number" min="1" value="${esc(d.ports.slots ?? '')}" placeholder="Unlimited" aria-label="Max port slots" />`, 'Total slots including Protected (slot 0). e.g. 4 allows slots 0–3 (Protected + 3 lanes).')}
    </div>
    <div class="col-head">Expose</div>
    <div class="setup-ports" data-lane-expose-list>${exposeRows}</div>
    <button class="btn" type="button" data-lane-add-port>${iconHTML('plus', 'sm')}Add port</button>
    <div class="group-head lane-env-head"><div>Environment<small>Secrets live in Settings → Secrets. Don’t put them in env.set.</small></div><button class="btn" type="button" data-lane-open-secrets>${dirty ? 'Save &amp; Open Secrets' : 'Open Secrets'}</button></div>
    <div class="col-head">env.from</div>
    <div class="setup-ports">${fromList}</div>
    <button class="btn" type="button" data-lane-add-from>${iconHTML('plus', 'sm')}Add key</button>
    <div class="col-head">env.copy</div>
    <div class="setup-ports">${copyList}</div>
    <button class="btn" type="button" data-lane-add-copy>${iconHTML('plus', 'sm')}Add path</button>
    <div class="col-head">env.set</div>
    <div class="setup-ports">${setRows}</div>
    <button class="btn" type="button" data-lane-add-set>${iconHTML('plus', 'sm')}Add variable</button>
    <div class="group-head">Services<small>shared by default; snapshot seeds before Start.</small></div>
    <div class="list">${svcRows || settingsRow('database', 'No named services', '', 'Add one if you need snapshot isolation.', '', 'Without services, data is shared across lanes.')}</div>
    <button class="btn" type="button" data-lane-add-svc>${iconHTML('plus', 'sm')}Add service</button>
    <div class="group-head">Data</div>
    <div class="list">
      ${settingsRow('files', 'Pending check', 'Command hook (optional)', '', `<input class="input mono" data-lane-field="pending" value="${esc(d.data.pending || '')}" placeholder="dotnet ef migrations list --pending --no-build" aria-label="Pending migrations command" />`, 'Stdout lines list pending migrations (overrides Migrations path when set).')}
      ${settingsRow('play', 'Apply command', 'Optional — Drift action', '', `<input class="input mono" data-lane-field="apply" value="${esc(d.data.apply || '')}" placeholder="dotnet ef database update" aria-label="Apply migrations command" />`, 'Offered in the Drift sheet to apply pending migrations before Start.')}
      ${settingsRow('files', 'Migrations', 'Relative path', '', `<input class="input mono" data-lane-field="migrations" value="${esc(d.data.migrations || '')}" placeholder="db/migrations" aria-label="Migrations path" />`, 'Fallback filename comparison against .plenum/applied-migrations when Pending check is empty.')}
      ${settingsRow('database', 'Default snapshot', 'Fallback seed', '', `<input class="input mono" data-lane-field="dataSnapshot" value="${esc(d.data.snapshot || '')}" placeholder="echo seed" aria-label="Data snapshot command" />`, 'Used when a snapshot service has no per-service snapshot command.')}
    </div>
    ${foot}`;
}

function syncLaneDraftFromDom(root) {
  const lane = state.lane;
  if (!lane?.draft) return;
  const d = lane.draft;
  const field = (key) => root.querySelector(`[data-lane-field="${key}"]`);
  if (field('run')) d.run = field('run').value;
  if (field('readyText')) d.readyText = field('readyText').value;
  if (field('sharedRun')) d.shared.run = field('sharedRun').value;
  if (field('sharedReady')) d.shared.readyText = field('sharedReady').value;
  if (field('sharedStop')) d.shared.stop = field('sharedStop').value;
  if (field('test')) d.test = field('test').value;
  if (field('prereq')) d.prereq = field('prereq').value;
  if (field('setup')) d.setup = field('setup').value;
  if (field('offset')) d.ports.offset = Number(field('offset').value) || 0;
  if (field('portsHost')) d.ports.host = field('portsHost').value.trim();
  if (field('portsSlots')) d.ports.slots = field('portsSlots').value.trim();
  if (field('pending')) d.data.pending = field('pending').value;
  if (field('apply')) d.data.apply = field('apply').value;
  if (field('migrations')) d.data.migrations = field('migrations').value;
  if (field('dataSnapshot')) d.data.snapshot = field('dataSnapshot').value;
  if (field('protectedMode')) d.protectedMode = field('protectedMode').value === 'shared' ? 'shared' : 'isolated';
  root.querySelectorAll('[data-lane-res-name]').forEach((n) => {
    const i = Number(n.dataset.laneResName);
    const r = d.resources?.[i];
    if (!r) return;
    r.name = n.value;
    r.run = root.querySelector(`[data-lane-res-run="${i}"]`)?.value ?? r.run;
    r.readyText = root.querySelector(`[data-lane-res-ready="${i}"]`)?.value ?? r.readyText;
    r.stop = root.querySelector(`[data-lane-res-stop="${i}"]`)?.value ?? r.stop;
    r.icon = root.querySelector(`[data-lane-res-icon="${i}"]`)?.value ?? r.icon;
    r.pathsText = root.querySelector(`[data-lane-res-paths="${i}"]`)?.value ?? r.pathsText;
  });
  const shEnv = {};
  root.querySelectorAll('[data-lane-sh-env-key]').forEach((n) => {
    const i = n.dataset.laneShEnvKey;
    const key = n.value.trim();
    const val = root.querySelector(`[data-lane-sh-env-val="${i}"]`)?.value ?? '';
    if (key) shEnv[key] = val;
  });
  d.shared.env = shEnv;
  const expose = {};
  root.querySelectorAll('[data-lane-expose-name]').forEach((n) => {
    const i = n.dataset.laneExposeName;
    const port = root.querySelector(`[data-lane-expose-port="${i}"]`)?.value;
    const scheme = root.querySelector(`[data-lane-expose-scheme="${i}"]`)?.value || 'http';
    const host = root.querySelector(`[data-lane-expose-host="${i}"]`)?.value.trim() || '';
    const kind = root.querySelector(`[data-lane-expose-kind="${i}"]`)?.value || '';
    const name = n.value.trim();
    if (name && port !== '' && port != null) expose[name] = { port: Number(port), scheme, host, kind };
  });
  d.ports.expose = expose;
  const from = [];
  root.querySelectorAll('[data-lane-from]').forEach((n) => {
    from.push(n.value.trim());
  });
  d.env.from = from;
  const copy = [];
  root.querySelectorAll('[data-lane-copy]').forEach((n) => {
    const v = n.value.trim();
    if (v) copy.push(v);
  });
  d.env.copy = copy;
  const set = {};
  root.querySelectorAll('[data-lane-set-key]').forEach((n) => {
    const i = n.dataset.laneSetKey;
    const key = n.value.trim();
    const val = root.querySelector(`[data-lane-set-val="${i}"]`)?.value ?? '';
    if (key) set[key] = val;
  });
  d.env.set = set;
  root.querySelectorAll('[data-lane-svc-name]').forEach((n) => {
    const i = Number(n.dataset.laneSvcName);
    if (!d.services[i]) return;
    d.services[i].name = n.value;
    d.services[i].mode = root.querySelector(`[data-lane-svc-mode="${i}"]`)?.value || 'shared';
    d.services[i].snapshot = root.querySelector(`[data-lane-svc-snap="${i}"]`)?.value || '';
    d.services[i].teardown = root.querySelector(`[data-lane-svc-tear="${i}"]`)?.value || '';
  });
  rememberLaneDraft(lane);
}

function bindLane(root) {
  const rerender = () => {
    rememberLaneDraft();
    renderSettings();
  };
  const bump = () => {
    syncLaneDraftFromDom(root);
    rememberLaneDraft();
    // Toggle in place: a remount here would steal focus from the field being typed in.
    const dirty = laneDraftDirty();
    const foot = root.querySelector('.lane-foot');
    if (foot) foot.hidden = !dirty;
    const label = root.querySelector('[data-lane-state]');
    if (label) label.textContent = dirty ? 'Unsaved changes' : 'Saved';
    const secBtn = root.querySelector('[data-lane-open-secrets]');
    if (secBtn) secBtn.textContent = dirty ? 'Save & Open Secrets' : 'Open Secrets';
    const graph = root.querySelector('[data-lane-graph]');
    // Mid-rename, draw the links as they will be once the edit is done.
    const list = state.lane?.draft?.resources;
    if (graph) graph.innerHTML = resourceGraphSvg(renaming ? renameResource(list, renaming.i, renaming.from) : list);
  };
  // Name edits relink needs once, when the field is left, from the name it had on focus.
  let renaming = null;
  root.querySelectorAll('[data-lane-res-name]').forEach((n) => {
    n.addEventListener('focus', () => {
      renaming = { i: Number(n.dataset.laneResName), from: state.lane?.draft?.resources?.[Number(n.dataset.laneResName)]?.name.trim() || '' };
    });
    n.addEventListener('change', () => {
      const cur = renaming;
      if (!cur || cur.i !== Number(n.dataset.laneResName)) return;
      syncLaneDraftFromDom(root);
      const d = state.lane.draft;
      d.resources = renameResource(d.resources, cur.i, cur.from);
      const to = d.resources[cur.i].name.trim();
      renaming = { i: cur.i, from: to };
      // Relabel chips in place: a remount here would swallow the click that moved focus away.
      if (cur.from && to && cur.from !== to) {
        root.querySelectorAll('[data-lane-res-chips="needs"]').forEach((box) => {
          const r = d.resources[Number(box.dataset.laneResAt)];
          box.querySelectorAll('[data-chip-remove]').forEach((b) => {
            if (b.dataset.chipRemove !== cur.from || !r?.needs.includes(to)) return;
            b.dataset.chipRemove = to;
            b.setAttribute('aria-label', `Remove ${to} from needs`);
            b.previousElementSibling.textContent = to;
          });
        });
      }
      rememberLaneDraft();
    });
    n.addEventListener('blur', () => { renaming = null; });
  });
  root.querySelectorAll('[data-open-lane]').forEach((b) => b.addEventListener('click', () => openSettings('lane')));
  root.querySelectorAll('[data-setup-root]').forEach((b) => b.addEventListener('click', () => openLaneSetup(b.dataset.setupRoot)));
  root.querySelectorAll('[data-edit-manifest]').forEach((b) => b.addEventListener('click', () => {
    const file = `${b.dataset.editManifest}/.plenum/lane.yaml`;
    invoke('os.openEditor', file).catch(() => {});
  }));
  root.querySelector('[data-lane-reload]')?.addEventListener('click', () => {
    state.laneByRoot.delete(state.lane?.root);
    loadLane({ force: true });
  });
  root.querySelector('[data-lane-revert]')?.addEventListener('click', () => {
    if (!state.lane?.lastLoadedDraft) return;
    state.lane.draft = structuredClone(state.lane.lastLoadedDraft);
    state.lane.diskChanged = false;
    rememberLaneDraft();
    renderSettings();
    toast('Reverted', 'ok');
  });
  const saveLaneManifest = async ({ rerenderAfter = true } = {}) => {
    syncLaneDraftFromDom(root);
    const d = state.lane?.draft;
    if (!d?.run?.trim()) {
      toast('Needs a run command', 'warn');
      return false;
    }
    const hostRe = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
    if (d.ports.host && (d.ports.host.includes('..') || !hostRe.test(d.ports.host))) {
      toast('Ports host must be a hostname like localhost, no scheme or port', 'warn');
      return false;
    }
    if (d.ports.slots !== '' && d.ports.slots != null) {
      const n = Number(d.ports.slots);
      if (!Number.isInteger(n) || n < 1) {
        toast('Slots must be a whole number >= 1 (or blank for unlimited)', 'warn');
        return false;
      }
    }
    const badHost = Object.entries(d.ports.expose).find(([, v]) => v.host && (v.host.includes('..') || !hostRe.test(v.host)));
    if (badHost) {
      toast(`Host for ${badHost[0]} must be a hostname like localhost, no scheme or port`, 'warn');
      return false;
    }
    const digitName = Object.keys(d.ports.expose).find((k) => /^\d+$/.test(k));
    if (digitName) {
      toast(`Port name ${digitName} can't be all digits, it would lose its place in the order`, 'warn');
      return false;
    }
    const badSecretKey = (d.env?.from || []).map((k) => k.trim()).filter(Boolean).find((k) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
    if (badSecretKey) {
      toast(`Invalid secret key "${badSecretKey}" — use letters, digits, and underscores (cannot start with a digit)`, 'warn');
      return false;
    }
    const resProblems = draftResourceProblems(d.resources);
    if (resProblems.length) {
      toast(resProblems[0], 'warn');
      return false;
    }
    const saveBtn = root.querySelector('[data-lane-save]');
    if (saveBtn?.classList.contains('busy')) return false;
    const setSaveBusy = (on) => {
      if (!saveBtn) return;
      saveBtn.classList.toggle('busy', on);
      saveBtn.disabled = on;
      saveBtn.setAttribute('aria-busy', on ? 'true' : 'false');
    };
    setSaveBusy(true);
    try {
      const board = await invoke('repo.writeManifest', draftToWritePayload(d), state.lane.root);
      state.repoBoards.delete(state.lane.root);
      if (board.root === state.board?.root) applyBoard(board);
      else {
        board.displayRoot = await prettyPath(board.root);
        state.repoBoards.set(activeTab()?.path || state.lane.root, board);
      }
      const next = manifestToDraft(draftToWritePayload(d));
      state.lane = {
        ...state.lane,
        draft: next,
        lastLoadedDraft: structuredClone(next),
        lastLoadedText: null,
        diskChanged: false,
        error: null,
      };
      // Refresh text from disk for future disk-change detection.
      try {
        const res = await invoke('repo.getManifest', state.lane.root);
        state.lane.lastLoadedText = res.text;
        state.lane.text = res.text;
        state.lane.path = res.path;
        state.lane.problems = res.problems || [];
      } catch { /* keep form */ }
      rememberLaneDraft();
      toast('Saved .plenum/lane.yaml', 'ok');
      if (rerenderAfter) renderSettings();
      return true;
    } catch {
      return false;
    } finally {
      setSaveBusy(false);
    }
  };
  root.querySelector('[data-lane-save]')?.addEventListener('click', () => { saveLaneManifest(); });
  root.querySelector('[data-lane-open-secrets]')?.addEventListener('click', async () => {
    syncLaneDraftFromDom(root);
    if (laneDraftDirty()) {
      const ok = await saveLaneManifest({ rerenderAfter: false });
      if (!ok) return;
    }
    openSettings('secrets', { focusMissing: true });
  });
  root.querySelector('[data-lane-add-port]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const expose = state.lane.draft.ports.expose;
    let n = 1;
    while (expose[`port${n}`]) n += 1;
    expose[`port${n}`] = { port: 3000, scheme: 'http', host: '', kind: '' };
    rerender();
  });
  root.querySelector('[data-lane-add-sh-env]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const shEnv = state.lane.draft.shared.env;
    let k = 'VAR';
    let n = 1;
    while (k in shEnv) { k = `VAR${n}`; n += 1; }
    shEnv[k] = '';
    rerender();
  });
  root.querySelectorAll('[data-lane-sh-env-remove]').forEach((b) => b.addEventListener('click', () => {
    b.closest('.setup-port-row').remove();
    syncLaneDraftFromDom(root);
    rerender();
  }));
  root.querySelector('[data-lane-add-from]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.env.from.push('');
    rerender();
    const inputs = el.settingsBody.querySelectorAll('[data-lane-from]');
    inputs[inputs.length - 1]?.focus();
  });
  root.querySelectorAll('[data-lane-from-remove]').forEach((b) => b.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.env.from.splice(Number(b.dataset.laneFromRemove), 1);
    rerender();
  }));
  root.querySelector('[data-lane-add-copy]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.env.copy.push('.env');
    rerender();
  });
  root.querySelectorAll('[data-lane-copy-remove]').forEach((b) => b.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.env.copy.splice(Number(b.dataset.laneCopyRemove), 1);
    rerender();
  }));
  root.querySelectorAll('[data-lane-expose-move]').forEach((b) => b.addEventListener('click', () => {
    // Swap the rows in the DOM, then let sync rebuild the draft: same as remove, and blank rows can't skew the index.
    const dir = b.dataset.laneExposeMove;
    const row = b.closest('.setup-port-row');
    const other = dir === 'up' ? row.previousElementSibling : row.nextElementSibling;
    if (!other) return;
    if (dir === 'up') other.before(row); else other.after(row);
    const name = row.querySelector('[data-lane-expose-name]')?.value.trim();
    syncLaneDraftFromDom(root);
    rerender();
    // Keep the keyboard on the row that moved; at either end the disabled button hands focus to its twin.
    const moved = [...el.settingsBody.querySelectorAll('[data-lane-expose-name]')].find((n) => n.value.trim() === name)?.closest('.setup-port-row');
    (moved?.querySelector(`[data-lane-expose-move="${dir}"]:not(:disabled)`) || moved?.querySelector('[data-lane-expose-move]:not(:disabled)'))?.focus();
  }));
  root.querySelectorAll('[data-lane-row-remove]').forEach((b) => b.addEventListener('click', () => {
    b.closest('.setup-port-row').remove(); // sync rebuilds expose / env.set from the rows left in the DOM
    syncLaneDraftFromDom(root);
    rerender();
  }));
  root.querySelector('[data-lane-add-set]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const set = state.lane.draft.env.set;
    let k = 'VAR';
    let n = 1;
    while (k in set) { k = `VAR${n}`; n += 1; }
    set[k] = '';
    rerender();
  });
  root.querySelector('[data-lane-add-svc]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.services.push({ name: 'db', mode: 'shared', snapshot: '', teardown: '' });
    rerender();
  });
  root.querySelectorAll('[data-lane-svc-remove]').forEach((b) => b.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    state.lane.draft.services.splice(Number(b.dataset.laneSvcRemove), 1);
    rerender();
  }));
  root.querySelector('[data-lane-split-res]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    if (laneDraftDirty()) {
      toast('Save or revert your changes first', 'warn');
      return;
    }
    btn.disabled = true;
    try {
      const board = await invoke('repo.migrateResources', state.lane.root);
      state.repoBoards.delete(state.lane.root);
      if (board.root === state.board?.root) applyBoard(board);
      state.laneByRoot.delete(state.lane.root);
      await loadLane({ force: true });
      toast('Split into infra → apps', 'ok');
    } catch {
      btn.disabled = false;
    }
  });
  root.querySelector('[data-lane-add-res]')?.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const list = state.lane.draft.resources;
    let n = 1;
    while (list.some((r) => r.name.trim() === `resource${n}`)) n += 1;
    list.push({ name: `resource${n}`, run: '', stop: '', readyText: '', needs: [], exposes: [], pathsText: '', shared: false, icon: '' });
    rerender();
    const names = el.settingsBody.querySelectorAll('[data-lane-res-name]');
    const added = names[names.length - 1];
    added?.focus();
    added?.select();
  });
  root.querySelectorAll('[data-lane-res-remove]').forEach((b) => b.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const list = state.lane.draft.resources;
    const [gone] = list.splice(Number(b.dataset.laneResRemove), 1);
    const name = gone?.name.trim();
    if (name && !list.some((r) => r.name.trim() === name)) for (const r of list) r.needs = r.needs.filter((x) => x !== name);
    rerender();
  }));
  root.querySelectorAll('[data-lane-res-shared]').forEach((b) => b.addEventListener('click', () => {
    syncLaneDraftFromDom(root);
    const r = state.lane.draft.resources[Number(b.dataset.laneResShared)];
    if (r) r.shared = !r.shared;
    rerender();
  }));
  root.querySelectorAll('[data-lane-res-chips]').forEach((box) => {
    const kind = box.dataset.laneResChips === 'needs' ? 'needs' : 'exposes';
    const at = Number(box.dataset.laneResAt);
    box.querySelectorAll('[data-chip-remove]').forEach((b) => b.addEventListener('click', () => {
      syncLaneDraftFromDom(root);
      const r = state.lane.draft.resources[at];
      if (r) r[kind] = r[kind].filter((x) => x !== b.dataset.chipRemove);
      rerender();
    }));
    box.querySelector('[data-chip-add]')?.addEventListener('click', (ev) => {
      syncLaneDraftFromDom(root);
      const d = state.lane.draft;
      const r = d.resources[at];
      if (!r) return;
      const options = kind === 'needs'
        ? [...new Set(d.resources.map((o) => o.name.trim()).filter((n) => n && n !== r.name.trim()))]
        : Object.keys(d.ports.expose || {});
      const rect = ev.currentTarget.getBoundingClientRect();
      const { menu, add } = ctxMenuAt(Math.max(8, rect.left), rect.bottom + 4);
      for (const n of options.filter((x) => !r[kind].includes(x))) {
        const icon = kind === 'needs' ? resourceIcon(d.resources.find((o) => o.name.trim() === n)?.icon) : 'globe-simple';
        add(n, () => {
          r[kind] = [...r[kind], n];
          rerender();
        }, { icon });
      }
      attachCtxMenu(menu);
    });
  });
  // The leading mark follows the icon pick.
  root.querySelectorAll('[data-lane-res-icon]').forEach((n) => n.addEventListener('change', () => {
    syncLaneDraftFromDom(root);
    rerender();
  }));
  root.querySelectorAll('input, select').forEach((n) => {
    n.addEventListener('input', bump);
    n.addEventListener('change', bump);
  });
}

/** Seed Repository settings from the live board so controls never stay on the previous tab. */
function seedActiveRepoBoard() {
  const t = activeTab();
  if (!t || !state.board) return;
  state.repoBoards.set(t.path, state.board);
}

async function loadSetup(root) {
  state.setup = {
    root,
    loading: true,
    step: state.setup?.root === root ? (state.setup.step || 0) : 0,
    findings: [],
    proposedYaml: '',
    proposed: null,
    hits: [],
    wiring: null,
    agentPrompt: '',
    canAccept: false,
    draft: state.setup?.root === root ? state.setup.draft : null,
    features: state.setup?.root === root ? state.setup.features : null,
    detectedFeatures: [],
    promptFeatures: [],
    showPrompt: false,
    sharedAck: false,
  };
  renderSettings();
  try {
    const res = await invoke('repo.doctor', root);
    if (state.setup?.root !== root) return;
    const proposed = res.proposed || {};
    state.setup = {
      ...state.setup,
      loading: false,
      findings: res.findings || [],
      proposedYaml: res.proposedYaml || '',
      proposed,
      hits: res.hits || [],
      origins: res.origins || [],
      scanStats: res.scanStats || null,
      wiring: res.wiring || null,
      agentPrompt: res.agentPrompt || '',
      canAccept: !!res.canAccept,
      detectedFeatures: res.detectedFeatures || ['ports'],
      promptFeatures: res.features || [],
      features: state.setup.features || res.detectedFeatures || ['ports'],
      draft: state.setup.draft || {
        run: proposed.run || '',
        shared: typeof proposed.shared === 'string' ? proposed.shared : (proposed.shared?.run || ''),
        test: proposed.test || '',
        setup: proposed.setup || '',
        offset: proposed.ports?.offset ?? 100,
        expose: Object.fromEntries(
          Object.entries(proposed.ports?.expose || {}).map(([k, v]) => [
            k,
            v != null && typeof v === 'object'
              ? {
                port: Number(v.port),
                scheme: v.scheme || 'http',
                ...(v.host ? { host: v.host } : {}),
                ...(v.kind ? { kind: v.kind } : {}),
              }
              : { port: Number(v), scheme: 'http', kind: 'hidden' },
          ]),
        ),
        envCopy: [...(proposed.env?.copy || [])],
        envSet: { ...(proposed.env?.set || {}) },
      },
    };
  } catch {
    state.setup = { ...state.setup, loading: false };
  }
  if (state.settings.open && state.settings.page === 'setup') renderSettings();
}

function setupYamlHasRun(text) {
  return /^run:\s*\S+/m.test(String(text || ''));
}

function draftToYaml(d) {
  const lines = ['version: 1'];
  if (d.setup) lines.push(`setup: ${JSON.stringify(d.setup)}`);
  if (d.shared) lines.push(`shared: ${JSON.stringify(d.shared)}`);
  if (d.run) lines.push(`run: ${JSON.stringify(d.run)}`);
  if (d.test) lines.push(`test: ${JSON.stringify(d.test)}`);
  lines.push('env:', '  copy:');
  for (const p of d.envCopy || []) lines.push(`    - ${JSON.stringify(p)}`);
  const set = d.envSet || {};
  if (Object.keys(set).length) {
    lines.push('  set:');
    for (const [k, v] of Object.entries(set)) lines.push(`    ${k}: ${JSON.stringify(v)}`);
  }
  lines.push('ports:', `  offset: ${d.offset ?? 100}`, '  expose:');
  for (const [k, v] of Object.entries(d.expose || {})) {
    if (!k || v == null || v === '') continue;
    const obj = typeof v === 'object';
    const port = Number(obj ? v.port : v);
    if (!Number.isFinite(port) || port <= 0) continue;
    const kind = obj ? (v.kind || '') : '';
    const scheme = obj ? (v.scheme || 'http') : 'http';
    const host = obj ? (v.host || '') : '';
    if (kind === 'hidden' && scheme === 'http' && !host) {
      lines.push(`    ${k}: ${port}`);
    } else {
      lines.push(`    ${k}:`);
      lines.push(`      port: ${port}`);
      if (host && host !== 'localhost') lines.push(`      host: ${JSON.stringify(host)}`);
      if (kind) lines.push(`      kind: ${kind}`);
      if (scheme && scheme !== 'http') lines.push(`      scheme: ${scheme}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

const SETUP_STEPS = [
  'What setup does',
  'Start command',
  'Named ports',
  'Port hits & wires',
  'Prepare',
  'Review & write',
];

/** Setup features in brief order; `ports` is the core and can't be unticked. Mirrors SETUP_FEATURES in electron/lane/agent-prompt.mjs. */
const SETUP_FEATURES = [
  { id: 'ports', label: 'Ports', hint: 'Lane ports and hard-coded port hits. Always on.' },
  { id: 'shared', label: 'Shared infra', hint: 'One DB or infra stack every lane uses.' },
  { id: 'resources', label: 'Resources', hint: 'Multi-app stack; a lane runs only what it changes.' },
  { id: 'secrets', label: 'Secrets', hint: 'Keys from Settings → Secrets, copied .env files.' },
  { id: 'data', label: 'Migrations', hint: 'Schema changes that can drift between lanes.' },
  { id: 'origins', label: 'OAuth origins', hint: 'CORS and redirect URIs that name a port.' },
];

function setupFeatureList(s) {
  const on = new Set(['ports', ...(s?.features || [])]);
  return SETUP_FEATURES.filter((f) => on.has(f.id)).map((f) => f.id);
}

/** The one line Copy puts on the clipboard: the agent fetches the full brief over MCP. */
function setupCopyLine(s) {
  return `Use the Plenum MCP: call repo.doctor with features ${setupFeatureList(s).join(', ')} and follow agentPrompt.`;
}

function setupPromptFresh(s) {
  return setupFeatureList(s).join(',') === (s?.promptFeatures || []).join(',');
}

function setupAgentPromptHTML(s) {
  const ticked = new Set(setupFeatureList(s));
  const detected = new Set(s?.detectedFeatures || []);
  const boxes = SETUP_FEATURES.map((f) => `<label class="setup-feature">
      <input type="checkbox" data-setup-feature="${f.id}"${ticked.has(f.id) ? ' checked' : ''}${f.id === 'ports' ? ' disabled' : ''} />
      <span><span class="setup-feature-name">${esc(f.label)}${detected.has(f.id) && f.id !== 'ports' ? ' <em>found</em>' : ''}</span><small>${esc(f.hint)}</small></span>
    </label>`).join('');
  const prompt = setupPromptFresh(s) ? s.agentPrompt : '';
  return `<section class="setup-agent-alt" aria-label="Agent setup"><div class="col-head">Or ask your agent to set it up</div>
      <p class="muted">Copy one line for an agent that has the Plenum MCP. It reads the full brief, writes <span class="mono">.plenum/lane.yaml</span>, and wires the app to the lane ports. Items marked <em>found</em> came from the scan.</p>
      <div class="setup-features" role="group" aria-label="Setup features">${boxes}</div>
      <div class="bo-prompt-top"><span class="bo-prompt-label mono" data-setup-copy-line>${esc(setupCopyLine(s))}</span>
        <button class="btn" type="button" data-copy-agent-prompt aria-label="Copy agent instruction">Copy</button>
      </div>
      <details class="setup-advanced" data-setup-prompt${s?.showPrompt ? ' open' : ''}><summary>No Plenum MCP? Show the full prompt</summary>
        <div class="row-end"><button class="btn" type="button" data-copy-full-prompt aria-label="Copy full agent prompt">Copy full prompt</button></div>
        <pre class="setup-agent-prompt mono" data-agent-prompt tabindex="0">${esc(prompt || 'Building prompt…')}</pre>
      </details></section>`;
}

/** Rebuild the full brief for the ticked features (a rescan, so only when someone looks at it). */
async function refreshSetupPrompt(s) {
  if (setupPromptFresh(s)) return s.agentPrompt;
  const features = setupFeatureList(s);
  const seq = (s.promptSeq = (s.promptSeq || 0) + 1);
  const pre = () => document.querySelector('[data-agent-prompt]');
  if (pre()) pre().textContent = 'Building prompt…';
  let res;
  try {
    res = await invoke('repo.doctor', s.root, { features });
  } catch {
    if (state.setup === s && seq === s.promptSeq && pre()) pre().textContent = 'Couldn’t build the prompt. Close and reopen to try again.';
    return '';
  }
  // Ticks moved on (or the page closed) while scanning: the newer call wins.
  if (state.setup !== s || seq !== s.promptSeq || setupFeatureList(s).join(',') !== features.join(',')) return '';
  s.agentPrompt = res.agentPrompt || '';
  s.promptFeatures = res.features || features;
  if (pre()) pre().textContent = s.agentPrompt;
  return s.agentPrompt;
}

function setupWizardHTML() {
  const s = state.setup;
  const tab = state.store.tabs.find((t) => t.path === s?.root);
  const step = Math.max(0, Math.min(SETUP_STEPS.length - 1, s?.step || 0));
  const crumbs = `<nav class="crumbs" aria-label="Breadcrumb"><a href="#" data-crumb>Lane</a>${iconHTML('caret-right', 'sm')}<span>${esc(tab?.title || s?.root || '')}</span></nav>`;
  if (!s || s.loading) {
    return `${crumbs}<h1>Lane setup</h1><p class="lede">Reading the repo…</p>`;
  }
  const bar = `<div class="setup-steps" role="tablist" aria-label="Setup steps">${SETUP_STEPS.map((label, i) =>
    `<button type="button" class="setup-step${i === step ? ' current' : ''}${i < step ? ' done' : ''}" data-goto-step="${i}" role="tab" aria-selected="${i === step}">${esc(label)}</button>`).join('')}</div>`;
  const d = s.draft || {};
  let body = '';
  if (step === 0) {
    body = `<h1>What setup does</h1>
      <p class="lede">Writes one recipe (<span class="mono">.plenum/lane.yaml</span>) and adds local lane markers (<span class="mono">.plenum/prepared</span>, <span class="mono">.plenum/applied-migrations</span>) to <span class="mono">.gitignore</span> so Plenum can Start, Stop, and Test each worktree on its own ports — without switching Protected’s checkout.</p>
      <p class="lede">Worktrees with the recipe applied show under Lanes; the rest stay under Worktrees until you Open as lane. Data is shared by default (local throwaway DBs only); isolation needs a snapshot seed.</p>`;
  } else if (step === 1) {
    body = `<h1>Start command</h1>
      <p class="lede">What Plenum runs when you press Start. Use <span class="mono">{port.web}</span> if the process should bind the lane’s port.</p>
      <label class="field">run<input class="input mono" data-draft="run" value="${esc(d.run || '')}" placeholder="npm run dev -- --port {port.web}" /></label>
      <label class="field"><span>shared <span class="muted">(optional — runs in Protected before first lane starts)</span></span><input class="input mono" data-draft="shared" value="${esc(d.shared || '')}" placeholder="docker compose up -d" /></label>
      <label class="field"><span>test <span class="muted">(optional)</span></span><input class="input mono" data-draft="test" value="${esc(d.test || '')}" placeholder="npm test" /></label>`;
  } else if (step === 2) {
    const exposeRows = Object.entries(d.expose || {}).map(([name, val], i) => {
      const port = val != null && typeof val === 'object' ? val.port : val;
      return `<div class="setup-port-row"><input class="input mono" data-expose-name="${i}" value="${esc(name)}" placeholder="web" /><input class="input mono" data-expose-port="${i}" value="${esc(port ?? '')}" placeholder="5173" /></div>`;
    }).join('')
      || `<div class="setup-port-row"><input class="input mono" data-expose-name="0" value="web" placeholder="web" /><input class="input mono" data-expose-port="0" value="5173" placeholder="5173" /></div>`;
    body = `<h1>Named ports</h1>
      <p class="lede">Base ports plus an offset × lane index so each worktree stays unique. Protected uses index 0 (base ports).</p>
      <label class="field">Offset<input class="input mono" data-draft="offset" type="number" min="0" value="${esc(d.offset ?? 100)}" /></label>
      <div class="col-head">Expose</div>
      <div class="setup-ports" data-expose-list>${exposeRows}</div>
      <button class="btn" type="button" data-add-port>${iconHTML('plus', 'sm')}Add port</button>`;
  } else if (step === 3) {
    const hits = s.hits || [];
    const hitRows = hits.length
      ? [
        ...hits.slice(0, 24).map((h) => `<div class="list-row compact" data-hit-hash="${esc(h.hash)}" data-hit-path="${esc(h.path)}" data-hit-line="${esc(h.line)}">
          ${iconHTML('warning-circle')}
          <div class="name"><span class="mono">${esc(h.path)}:${h.line}</span><small class="mono">${esc(h.snippet)}</small></div>
          <button class="btn" type="button" data-allow-hit>Allowlist</button>
        </div>`),
        ...(hits.length > 24 ? [`<div class="list-row compact"><div class="name muted">…and ${hits.length - 24} more (listed in the agent prompt below)</div></div>`] : []),
      ].join('')
      : `<div class="list-row compact">${iconHTML('check-circle')}<div class="name">No open port hits</div></div>`;
    const scanNotes = [
      ...(s.scanStats?.truncated ? [`Scan stopped early (${s.scanStats.scannedFiles}/${s.scanStats.totalFiles} files).`] : []),
      ...(s.origins?.length ? [`${s.origins.length} origin/OAuth allowlist hit${s.origins.length === 1 ? '' : 's'} found (see prompt).`] : []),
    ];
    const wires = Object.entries(d.envSet || {}).map(([k, v]) =>
      `<div class="setup-port-row"><input class="input mono" data-wire-key value="${esc(k)}" /><input class="input mono" data-wire-val value="${esc(v)}" /></div>`).join('');
    const proposed = s.wiring?.proposedWires || {};
    body = `<h1>Port hits & wires</h1>
      <p class="lede">Hard-coded localhost ports break per-lane listeners. Wire them with <span class="mono">env.set</span> and <span class="mono">{port.*}</span>, or allowlist intentional ones. Writing the recipe alone does not change how the app binds ports.</p>
      <div class="col-head">Open hits</div>
      <div class="list">${hitRows}</div>
      ${scanNotes.length ? `<p class="muted">${esc(scanNotes.join(' '))}</p>` : ''}
      <div class="col-head">env.set wires</div>
      <div class="setup-ports" data-wire-list>${wires || `<div class="setup-port-row"><input class="input mono" data-wire-key placeholder="API_URL" /><input class="input mono" data-wire-val placeholder="http://localhost:{port.api}" /></div>`}</div>
      <div class="row-end">
        ${Object.keys(proposed).length ? `<button class="btn" type="button" data-apply-wires>Apply proposed wires</button>` : ''}
        <button class="btn" type="button" data-add-wire>${iconHTML('plus', 'sm')}Add wire</button>
      </div>`;
  } else if (step === 4) {
    body = `<h1>Prepare</h1>
      <p class="lede">Runs once when a lane is created or repaired. Copy untracked config files from Protected (put secrets in Settings → Secrets + <span class="mono">env.from</span>).</p>
      <label class="field">setup<input class="input mono" data-draft="setup" value="${esc(d.setup || '')}" placeholder="npm install" /></label>
      <label class="field">env.copy <span class="muted">(one path per line)</span>
        <textarea class="setup-yaml mono" data-draft-copy rows="4" spellcheck="false">${esc((d.envCopy || []).join('\n'))}</textarea>
      </label>`;
  } else {
    const yaml = s.proposedYaml || draftToYaml(d);
    body = `<h1>Review & write</h1>
      <p class="lede">Shared data is the default. Confirm you understand, then write the recipe — Plenum also ensures <span class="mono">.plenum/prepared</span> and <span class="mono">.plenum/applied-migrations</span> are in <span class="mono">.gitignore</span>. The recipe does not wire the app — copy the agent prompt below if an agent still needs to teach the stack to read those ports.</p>
      <label class="check"><input type="checkbox" data-shared-ack${s.sharedAck ? ' checked' : ''} /> I understand lanes share one local throwaway database by default — not staging or production.</label>
      <details class="setup-advanced"${s.showYaml ? ' open' : ''}>
        <summary>Advanced YAML</summary>
        <textarea class="setup-yaml mono" data-setup-yaml spellcheck="false" aria-label="Proposed lane.yaml">${esc(yaml)}</textarea>
      </details>
      <div class="finding">${iconHTML('plugs-connected', 'sm')}<div>Same proposal from <span class="mono">plenum doctor</span> / MCP <span class="mono">repo.doctor</span>.</div></div>`;
  }
  const back = step > 0 ? `<button class="btn" type="button" data-setup-back>Back</button>` : `<button class="btn" type="button" data-crumb>Cancel</button>`;
  const next = step < SETUP_STEPS.length - 1
    ? `<button class="btn primary" type="button" data-setup-next>Continue</button>`
    : `<button class="btn primary" type="button" data-write${s.sharedAck && setupYamlHasRun(s.proposedYaml || draftToYaml(d)) ? '' : ' disabled'}>${iconHTML('files', 'sm')}Write <span class="mono">.plenum/lane.yaml</span></button>`;
  return `${crumbs}${bar}${body}<div class="foot"><div class="row-end">${back}${next}</div></div>${setupAgentPromptHTML(s)}`;
}

function syncSetupDraft(root) {
  const s = state.setup;
  if (!s?.draft) return;
  const d = s.draft;
  root.querySelectorAll('[data-draft]').forEach((inp) => {
    const key = inp.dataset.draft;
    d[key] = inp.type === 'number' ? Number(inp.value) : inp.value;
  });
  const copy = root.querySelector('[data-draft-copy]');
  if (copy) d.envCopy = copy.value.split(/\n/).map((x) => x.trim()).filter(Boolean);
  const prevExpose = d.expose || {};
  const expose = {};
  root.querySelectorAll('[data-expose-name]').forEach((inp) => {
    const i = inp.dataset.exposeName;
    const name = inp.value.trim();
    const port = root.querySelector(`[data-expose-port="${i}"]`)?.value;
    if (name && port) {
      const prev = prevExpose[name];
      const kind = (prev && typeof prev === 'object' ? prev.kind : '')
        || (name === 'web' || name === 'app' ? 'frontend' : (name === 'api' ? 'backend' : ''));
      const scheme = prev && typeof prev === 'object' ? (prev.scheme || 'http') : 'http';
      const host = prev && typeof prev === 'object' ? (prev.host || '') : '';
      expose[name] = { port: Number(port), scheme, ...(host ? { host } : {}), ...(kind ? { kind } : {}) };
    }
  });
  if (root.querySelector('[data-expose-list]')) d.expose = expose;
  const envSet = {};
  const keys = [...root.querySelectorAll('[data-wire-key]')];
  const vals = [...root.querySelectorAll('[data-wire-val]')];
  keys.forEach((inp, i) => {
    const k = inp.value.trim();
    const v = vals[i]?.value ?? '';
    if (k) envSet[k] = v;
  });
  if (keys.length) d.envSet = envSet;
  s.proposedYaml = draftToYaml(d);
  s.canAccept = setupYamlHasRun(s.proposedYaml);
}

function bindSetup(root) {
  const s = state.setup;
  root.querySelectorAll('[data-crumb]').forEach((n) => n.addEventListener('click', (e) => { e.preventDefault(); openSettings('lane'); }));
  root.querySelectorAll('[data-goto-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncSetupDraft(root);
      s.step = Number(btn.dataset.gotoStep);
      renderSettings();
    });
  });
  root.querySelector('[data-setup-back]')?.addEventListener('click', () => {
    syncSetupDraft(root);
    s.step = Math.max(0, (s.step || 0) - 1);
    renderSettings();
  });
  root.querySelector('[data-setup-next]')?.addEventListener('click', () => {
    syncSetupDraft(root);
    s.step = Math.min(SETUP_STEPS.length - 1, (s.step || 0) + 1);
    renderSettings();
  });
  root.querySelector('[data-add-port]')?.addEventListener('click', () => {
    syncSetupDraft(root);
    const keys = Object.keys(s.draft.expose || {});
    s.draft.expose = { ...s.draft.expose, [`port${keys.length + 1}`]: { port: 3000 + keys.length, scheme: 'http' } };
    renderSettings();
  });
  root.querySelector('[data-add-wire]')?.addEventListener('click', () => {
    syncSetupDraft(root);
    s.draft.envSet = { ...s.draft.envSet, '': '' };
    renderSettings();
  });
  root.querySelector('[data-apply-wires]')?.addEventListener('click', () => {
    syncSetupDraft(root);
    s.draft.envSet = { ...s.draft.envSet, ...(s.wiring?.proposedWires || {}) };
    renderSettings();
  });
  root.querySelectorAll('[data-allow-hit]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('[data-hit-hash]');
      if (!row) return;
      syncSetupDraft(root);
      try {
        const res = await invoke('repo.allowlistPort', {
          path: row.dataset.hitPath,
          line: Number(row.dataset.hitLine),
          snippetHash: row.dataset.hitHash,
          note: 'allowlisted from Lane setup',
        }, s.root, { features: setupFeatureList(s) });
        s.hits = res.hits || [];
        s.origins = res.origins || s.origins;
        s.scanStats = res.scanStats || s.scanStats;
        s.findings = res.findings || s.findings;
        s.agentPrompt = res.agentPrompt || s.agentPrompt;
        s.promptFeatures = res.features || s.promptFeatures;
        s.promptSeq = (s.promptSeq || 0) + 1; // a scan already in flight predates the allowlist
        s.wiring = res.wiring || s.wiring;
        toast('Allowlisted', 'ok');
        renderSettings();
      } catch { /* toasted */ }
    });
  });
  root.querySelector('[data-copy-agent-prompt]')?.addEventListener('click', () => {
    copyText(setupCopyLine(s), 'agent instruction — paste into your agent');
  });
  root.querySelectorAll('[data-setup-feature]').forEach((box) => {
    box.addEventListener('change', () => {
      const on = new Set(setupFeatureList(s));
      if (box.checked) on.add(box.dataset.setupFeature);
      else on.delete(box.dataset.setupFeature);
      s.features = [...on];
      const line = root.querySelector('[data-setup-copy-line]');
      if (line) line.textContent = setupCopyLine(s);
      if (s.showPrompt) refreshSetupPrompt(s);
    });
  });
  root.querySelector('[data-setup-prompt]')?.addEventListener('toggle', (e) => {
    s.showPrompt = e.target.open;
    if (s.showPrompt) refreshSetupPrompt(s);
  });
  root.querySelector('[data-copy-full-prompt]')?.addEventListener('click', async () => {
    const text = await refreshSetupPrompt(s);
    if (text) copyText(text, 'full prompt — paste into your agent');
  });
  root.querySelector('[data-shared-ack]')?.addEventListener('change', (e) => {
    s.sharedAck = e.target.checked;
    renderSettings();
  });
  const yaml = root.querySelector('[data-setup-yaml]');
  yaml?.addEventListener('input', () => {
    s.proposedYaml = yaml.value;
    s.canAccept = setupYamlHasRun(yaml.value);
    s.showYaml = true;
  });
  root.querySelector('[data-write]')?.addEventListener('click', async () => {
    syncSetupDraft(root);
    if (yaml) s.proposedYaml = yaml.value;
    else s.proposedYaml = draftToYaml(s.draft);
    if (!s.sharedAck) {
      toast('Confirm shared-data default first', 'warn');
      return;
    }
    if (!setupYamlHasRun(s.proposedYaml)) {
      toast('Needs a run: line', 'warn');
      return;
    }
    const writeBtn = root.querySelector('[data-write]');
    if (writeBtn?.classList.contains('busy')) return;
    const setWriteBusy = (on) => {
      if (!writeBtn) return;
      writeBtn.classList.toggle('busy', on);
      writeBtn.disabled = on;
      writeBtn.setAttribute('aria-busy', on ? 'true' : 'false');
    };
    setWriteBusy(true);
    try {
      const board = await invoke('repo.acceptManifest', s.proposedYaml, s.root);
      state.repoBoards.delete(s.root);
      if (board.root === state.board?.root) applyBoard(board);
      state.laneByRoot.delete(s.root);
      toast('Wrote .plenum/lane.yaml', 'ok');
      openSettings('lane');
    } catch { /* toasted */ }
    finally { setWriteBusy(false); }
  });
}

async function loadRepos() {
  const t = activeTab();
  if (!t) {
    if (state.settings.open && state.settings.page === 'repositories') renderSettings();
    return;
  }
  const seq = state.switchSeq;
  const path = t.path;
  try {
    const b = await api.invoke('board.get', path);
    if (seq !== state.switchSeq || activeTab()?.path !== path) return;
    b.displayRoot = await prettyPath(b.root);
    if (seq !== state.switchSeq || activeTab()?.path !== path) return;
    state.repoBoardErrors.delete(path);
    state.repoBoards.set(path, b);
  } catch (err) {
    if (seq !== state.switchSeq || activeTab()?.path !== path) return;
    if (!state.repoBoards.get(path)) {
      state.repoBoardErrors.set(path, cleanIpcError(err, 'Could not load repository settings.'));
    }
  }
  if (state.settings.open && state.settings.page === 'repositories' && activeTab()?.path === path) {
    renderSettings();
  }
}

/** Select of local short names + Auto (re-detect) for #43. */
function teamBranchControlHTML(board, root, title) {
  const cur = board.teamBranch || '';
  const names = new Set();
  for (const br of board.branches || []) {
    const short = br.short || String(br.name || '').replace(/^origin\//, '');
    if (short) names.add(short);
  }
  if (cur) names.add(cur);
  const opts = [`<option value="">Auto (detect)</option>`]
    .concat([...names].sort((a, b) => a.localeCompare(b)).map((n) => (
      `<option value="${esc(n)}"${n === cur && board.teamBranchSource === 'override' ? ' selected' : ''}>${esc(n)}</option>`
    )));
  // When detected (not override), show current as selected visual via Auto label - keep Auto selected.
  if (board.teamBranchSource !== 'override') {
    opts[0] = `<option value="" selected>Auto · ${esc(cur || 'detect')}</option>`;
  }
  return `<select class="select mono" data-team-root="${esc(root)}" aria-label="Team tip for ${esc(title)}">${opts.join('')}</select>`;
}

/** Removable baselines as a one-per-line list + Add select (#46, #101). */
function baselinesControlHTML(board, root, title) {
  const cur = (board.baselines || []).map((x) => x.name);
  const names = new Set();
  for (const br of board.branches || []) {
    const short = br.short || String(br.name || '').replace(/^origin\//, '');
    if (short && short !== board.teamBranch && !cur.includes(short)) names.add(short);
  }
  const rows = cur.length
    ? `<ul class="baseline-list">${cur.map((n) => (
      `<li class="baseline-row">
        <span class="mono">${esc(n)}</span>
        <button class="iconbtn" type="button" data-baseline-remove="${esc(n)}" data-baseline-root="${esc(root)}" title="Stop comparing against ${esc(n)}" aria-label="Remove baseline ${esc(n)}">${iconHTML('x', 'sm')}</button>
      </li>`
    )).join('')}</ul>`
    : `<div class="baseline-empty">No comparison tips yet. Add long-lived tips like demo or staging.</div>`;
  const opts = [...names].sort((a, b) => a.localeCompare(b)).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  return `<div class="baseline-control">
    ${rows}
    <select class="select mono" data-baseline-add="${esc(root)}" aria-label="Add comparison baseline for ${esc(title)}"${opts ? '' : ' disabled'}><option value="">Add comparable branch…</option>${opts}</select>
  </div>`;
}

function bindRepos(root) {
  root.querySelectorAll('[data-open-lane]').forEach((b) => b.addEventListener('click', () => openSettings('lane')));
  const saveBaselines = async (rootPath, change, msg) => {
    try {
      const cur = (state.repoBoards.get(rootPath)?.baselines || []).map((x) => x.name);
      const board = await invoke('repo.setBaselines', change(cur), rootPath);
      board.displayRoot = await prettyPath(board.root);
      state.repoBoards.set(rootPath, board);
      if (board.root === state.board?.root) applyBoard(board);
      toast(msg, 'ok');
      renderSettings();
    } catch { /* toasted */ }
  };
  root.querySelectorAll('[data-baseline-add]').forEach((n) => n.addEventListener('change', () => {
    if (n.value) saveBaselines(n.dataset.baselineAdd, (cur) => [...cur, n.value], `Comparing against ${n.value}`);
  }));
  root.querySelectorAll('[data-baseline-remove]').forEach((n) => n.addEventListener('click', () => {
    const name = n.dataset.baselineRemove;
    saveBaselines(n.dataset.baselineRoot, (cur) => cur.filter((x) => x !== name), `Baseline ${name} removed`);
  }));
  root.querySelectorAll('[data-setup-root]').forEach((b) => b.addEventListener('click', () => {
    openLaneSetup(b.dataset.setupRoot);
  }));
  root.querySelectorAll('[data-edit-manifest]').forEach((b) => b.addEventListener('click', () => {
    const file = `${b.dataset.editManifest}/.plenum/lane.yaml`;
    invoke('os.openEditor', file).catch(() => {});
  }));
  root.querySelectorAll('[data-lanes-root]').forEach((n) => n.addEventListener('change', () => {
    const ov = { ...state.prefs.repoOverrides };
    const key = n.dataset.lanesRoot;
    const v = n.value.trim();
    if (v) {
      ov[key] = { ...ov[key], lanesFolder: v };
    } else if (ov[key]) {
      const next = { ...ov[key] };
      delete next.lanesFolder;
      if (Object.keys(next).length) ov[key] = next;
      else delete ov[key];
    }
    setPref({ repoOverrides: ov }, false).catch(() => {});
  }));
  root.querySelectorAll('[data-team-root]').forEach((n) => n.addEventListener('change', async () => {
    const rootPath = n.dataset.teamRoot;
    try {
      const board = await invoke('repo.setTeamBranch', n.value.trim(), rootPath);
      board.displayRoot = await prettyPath(board.root);
      state.repoBoards.set(rootPath, board);
      if (board.root === state.board?.root) applyBoard(board);
      toast(n.value.trim() ? `Team tip → ${board.teamBranch}` : 'Team tip re-detected', 'ok');
      renderSettings();
    } catch { /* toasted */ }
  }));
}

/** Agents page view-only bits: preview lines and restart notes per client, and the PATH command. */
const agentsView = { lines: {}, restart: {}, linkCmd: '' };

/* Statistics: read-only numbers from git history (electron/git/stats.mjs), plus local identity grouping.
 * Needs a signed-in account. Everyone (the whole repo) and Just you are open to every account;
 * comparing contributors side by side comes with Pro. */
const STATS_RANGES = [['6M', 26], ['1Y', 52], ['All', Infinity]];
const statsView = {
  scope: 'protected',
  who: 'all',
  range: '6M',
  log: false,
  picked: new Set(),
  data: null,
  root: null,
  loading: false,
  saving: false,
  error: null,
  noIdentity: false,
  seq: 0,
  combining: false,
  selected: new Set(),
  combineName: '',
  combineNameEdited: false,
};

/** out (signed out) | free | pro | unknown (status not read yet). */
function statsPlan() {
  const st = state.team.status;
  if (!st) return 'unknown';
  if (!st.signedIn) return 'out';
  return st.active === true ? 'pro' : 'free';
}

/** Your git identity plus the Plenum account email, so "Just you" finds work and personal addresses. */
function statsMe() {
  const id = statsIdentity();
  const emails = [id.email, state.team.status?.email].map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
  return { emails: [...new Set(emails)], names: id.name ? [id.name] : [] };
}

function personIsMe(p, me) {
  const emails = new Set(me.emails);
  if ((p.emails || []).some((e) => emails.has(String(e).toLowerCase()))) return true;
  const names = new Set(me.names.map((x) => x.toLowerCase()));
  return (p.identities || []).some((i) => !i.email && names.has(String(i.name).toLowerCase()));
}

function resetStatsCombine() {
  statsView.combining = false;
  statsView.selected.clear();
  statsView.combineName = '';
  statsView.combineNameEdited = false;
}

function cancelStatsCombine() {
  if (!statsView.combining) return;
  resetStatsCombine();
  rerenderStats();
}

function statsOverrideRoot() {
  return statsView.data?.overrideRoot || state.repoBoards.get(activeTab()?.path)?.root || activeTab()?.path || '';
}

function defaultCombinedName(s, selected) {
  let best = null;
  for (const p of s?.people || []) {
    if (!selected.has(p.key)) continue;
    if (!best || p.commits > best.commits || (p.commits === best.commits && (p.added + p.deleted) > (best.added + best.deleted))) {
      best = p;
    }
  }
  return best?.name || '';
}

async function saveStatsGroups(nextGroups) {
  const rootKey = statsOverrideRoot();
  if (!rootKey) return;
  const ov = { ...state.prefs.repoOverrides };
  const cur = { ...(ov[rootKey] || {}) };
  if (nextGroups.length) cur.statsGroups = nextGroups;
  else delete cur.statsGroups;
  if (Object.keys(cur).length) ov[rootKey] = cur;
  else delete ov[rootKey];
  statsView.saving = true;
  rerenderStats();
  try {
    await setPref({ repoOverrides: ov }, false);
    resetStatsCombine();
    await loadStats();
  } catch (e) {
    toast(cleanIpcError(e, 'Couldn’t update combined identities.'), 'bad');
  } finally {
    if (statsView.saving) {
      statsView.saving = false;
      rerenderStats();
    }
  }
}

async function loadStats() {
  const tab = activeTab();
  if (!tab) return;
  const path = tab.path;
  const { scope, who } = statsView;
  const seq = ++statsView.seq;
  const switching = statsView.data?.root !== path || statsView.data?.scope !== scope || statsView.data?.who !== who;
  statsView.root = path;
  statsView.loading = true;
  statsView.noIdentity = false;
  if (switching) {
    if (statsView.data?.root !== path) statsView.picked.clear();
    statsView.data = null;
    statsView.error = null;
    resetStatsCombine();
  }
  if (!state.identity) {
    try { state.identity = await invoke('git.identity.get'); } catch { /* leave prior */ }
  }
  if (!state.team.status) {
    try { state.team.status = await invoke('team.status'); } catch { /* shown as still reading */ }
  }
  const me = who === 'me' ? statsMe() : null;
  if (statsPlan() === 'out' || (me && !me.emails.length && !me.names.length)) {
    if (statsView.seq !== seq) return;
    statsView.noIdentity = Boolean(me);
    statsView.data = null;
    statsView.loading = false;
    rerenderStats();
    return;
  }
  rerenderStats();
  try {
    const data = await invoke('stats.get', path, scope, me ? { me } : {});
    if (statsView.seq !== seq || statsView.root !== path) return;
    statsView.data = { ...data, who, overrideRoot: data.root, root: path };
    statsView.error = null;
  } catch (e) {
    if (statsView.seq !== seq || statsView.root !== path) return;
    statsView.error = cleanIpcError(e, 'Couldn’t load statistics.');
    if (switching) statsView.data = null;
  } finally {
    if (statsView.seq === seq) {
      statsView.loading = false;
      rerenderStats();
    }
  }
}

function rerenderStats() {
  if (!(state.settings.open && state.settings.page === 'statistics')) return;
  const top = el.settingsBody.scrollTop;
  // Every control re-renders the page; put focus back on the same control so the keyboard doesn't lose its place.
  const active = document.activeElement;
  const attr = active && el.settingsBody.contains(active) ? [...active.attributes].find((a) => a.name.startsWith('data-stats-')) : null;
  renderSettings();
  el.settingsBody.scrollTop = top;
  if (attr) el.settingsBody.querySelector(`[${attr.name}="${CSS.escape(attr.value)}"]`)?.focus();
}

function syncCombineBarState(root) {
  const applyBtn = root.querySelector('[data-stats-combine-apply]');
  if (!applyBtn) return;
  const count = statsView.selected.size;
  applyBtn.disabled = count < 2 || !statsView.combineName.trim() || statsView.saving || statsView.loading;
}

function toggleStatsPerson(root, key, restoreFocus = false) {
  if (!key || statsView.saving || statsView.loading) return;
  const keepNameFocus = document.activeElement?.matches?.('[data-stats-combine-name]');
  if (statsView.selected.has(key)) statsView.selected.delete(key);
  else statsView.selected.add(key);
  if (!statsView.combineNameEdited) {
    statsView.combineName = defaultCombinedName(statsView.data, statsView.selected);
  }
  rerenderStats();
  if (keepNameFocus) {
    const input = el.settingsBody.querySelector('[data-stats-combine-name]');
    if (input) {
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
  } else if (restoreFocus) {
    el.settingsBody.querySelector(`[data-stats-person-check="${CSS.escape(key)}"]`)?.focus();
  }
}

function bindStats(root) {
  bindStatsLine(root);
  root.querySelector('[data-stats-retry]')?.addEventListener('click', () => {
    loadStats();
  });
  root.querySelectorAll('[data-stats-scope]').forEach((b) => b.addEventListener('click', () => {
    if (statsView.scope === b.dataset.statsScope) return;
    statsView.scope = b.dataset.statsScope;
    resetStatsCombine();
    loadStats();
  }));
  root.querySelectorAll('[data-stats-who]').forEach((b) => b.addEventListener('click', () => {
    if (statsView.who === b.dataset.statsWho) return;
    statsView.who = b.dataset.statsWho;
    resetStatsCombine();
    loadStats();
  }));
  root.querySelectorAll('[data-stats-range]').forEach((b) => b.addEventListener('click', () => {
    statsView.range = b.dataset.statsRange;
    rerenderStats();
  }));
  root.querySelectorAll('[data-stats-scale]').forEach((b) => b.addEventListener('click', () => {
    statsView.log = b.dataset.statsScale === 'log';
    rerenderStats();
  }));
  const pick = root.querySelector('select[data-stats-pick]');
  if (pick) {
    pick.plHint = (opt) => (opt.dataset.hint ? { text: opt.dataset.hint } : null);
    // The menu stays open while you toggle, so read from the select that changed, even after the page redraws.
    pick.addEventListener('change', () => {
      statsView.picked = new Set([...pick.selectedOptions].map((o) => o.value));
      rerenderStats();
    });
  }
  root.querySelectorAll('[data-stats-upgrade]').forEach((b) => b.addEventListener('click', () => {
    invoke('team.openUpgrade').catch(() => toast('Could not open the browser', 'error'));
  }));
  root.querySelector('[data-stats-signin]')?.addEventListener('click', () => openTeamSignIn());
  root.querySelector('[data-stats-identity]')?.addEventListener('click', () => openSettings('accounts'));
  root.querySelector('[data-stats-combine-start]')?.addEventListener('click', () => {
    if ((statsView.data?.people?.length || 0) < 2) return;
    resetStatsCombine();
    statsView.combining = true;
    rerenderStats();
    el.settingsBody.querySelector('[data-stats-person-check]')?.focus();
  });
  root.querySelector('[data-stats-combine-cancel]')?.addEventListener('click', () => {
    cancelStatsCombine();
  });
  const nameInput = root.querySelector('[data-stats-combine-name]');
  if (nameInput) {
    nameInput.addEventListener('input', () => {
      statsView.combineName = nameInput.value;
      statsView.combineNameEdited = true;
      syncCombineBarState(root);
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        root.querySelector('[data-stats-combine-apply]')?.click();
      }
    });
  }
  root.querySelector('[data-stats-combine-apply]')?.addEventListener('click', async () => {
    const s = statsView.data;
    const name = statsView.combineName.trim();
    if (!s || statsView.selected.size < 2 || !name || statsView.saving || statsView.loading) return;
    const mergedKeys = [];
    const seen = new Set();
    for (const p of s.people) {
      if (!statsView.selected.has(p.key)) continue;
      for (const k of (p.groupKeys?.length ? p.groupKeys : p.keys || [p.key])) {
        if (!seen.has(k)) { seen.add(k); mergedKeys.push(k); }
      }
    }
    if (mergedKeys.length < 2) return;
    const existing = state.prefs.repoOverrides?.[statsOverrideRoot()]?.statsGroups || [];
    const nextGroups = existing.filter((g) => !g.keys.some((k) => seen.has(k)));
    nextGroups.push({ name, keys: mergedKeys });
    await saveStatsGroups(nextGroups).catch(() => {});
  });
  root.querySelectorAll('[data-stats-person-check]').forEach((chk) => {
    chk.addEventListener('click', (e) => e.stopPropagation());
    chk.addEventListener('change', () => {
      toggleStatsPerson(root, chk.dataset.statsPersonCheck, true);
    });
  });
  root.querySelectorAll('[data-stats-person-row]').forEach((row) => {
    if (!statsView.combining) return;
    row.addEventListener('click', () => {
      toggleStatsPerson(root, row.dataset.statsPersonRow, false);
    });
  });
  root.querySelectorAll('[data-stats-split]').forEach((b) => {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const s = statsView.data;
      if (!s || statsView.saving || statsView.loading) return;
      const person = s.people.find((p) => p.key === b.dataset.statsSplit);
      if (!person) return;
      const keySet = new Set(person.groupKeys?.length ? person.groupKeys : person.keys || [person.key]);
      const existing = state.prefs.repoOverrides?.[statsOverrideRoot()]?.statsGroups || [];
      const nextGroups = existing.filter((g) => !g.keys.some((k) => keySet.has(k)));
      await saveStatsGroups(nextGroups).catch(() => {});
    });
  });
}

// Human is the app's human blue, agents follow in order, so a tool keeps its colour on every chart.
const STAT_COLORS = ['var(--human)', 'var(--agent)', 'var(--lane-2)', 'var(--lane-3)', 'var(--lane-4)', 'var(--ink-tertiary)', 'var(--ink-subtle)'];
// Contributor lines on the growth chart; the repo total is ink.
const PICK_COLORS = ['var(--human)', 'var(--lane-2)', 'var(--lane-3)', 'var(--lane-4)', 'var(--agent)', 'var(--ink-tertiary)'];

function statsIdentity() {
  const id = state.identity;
  if (!id) return { name: '', email: '' };
  const local = id.local?.email || id.local?.name ? id.local : null;
  const pick = local || id.global || {};
  return { name: String(pick.name || '').trim(), email: String(pick.email || '').trim().toLowerCase() };
}

const statNum = (x) => Number(x).toLocaleString();
const statShort = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(x >= 1e4 ? 0 : 1)}k` : String(Math.round(x)));
const statWeekLabel = (k) => {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
};

/** Date label for day i counted from day0 ("2026-01-05"). */
const statDayLabel = (day0, i) => {
  const [y, m, d] = day0.split('-').map(Number);
  return new Date(y, m - 1, d + i).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });
};

/** Sparse [[day, net]] -> running total for every day. */
function statsRunning(sparse, days) {
  const out = new Array(days).fill(0);
  for (const [i, v] of sparse || []) out[i] += v;
  for (let i = 1; i < days; i++) out[i] += out[i - 1];
  return out;
}

/** Least-squares line through log(size), points `daysPer` days apart: monthly growth and months to double, or null when it isn't growing. */
function statsGrowthFit(vals, daysPer = 1) {
  const pts = vals.map((v, i) => [i, v]).filter(([, v]) => v > 0);
  if (pts.length < 8) return null;
  const mx = pts.reduce((a, [x]) => a + x, 0) / pts.length;
  const my = pts.reduce((a, [, v]) => a + Math.log(v), 0) / pts.length;
  const b = pts.reduce((a, [x, v]) => a + (x - mx) * (Math.log(v) - my), 0) / pts.reduce((a, [x]) => a + (x - mx) ** 2, 0);
  const perDay = b / daysPer;
  if (!(perDay > 0.00007)) return null;
  return { curve: vals.map((_, i) => Math.exp(my + b * (i - mx))), months: Math.log(2) / perDay / 30.44, perMonth: Math.exp(perDay * 30.44) - 1 };
}

// What the line chart's pointer tooltip reads: set each time the chart is drawn.
let statsChartHover = null;

/** Lines over time: one line per series, linear or log. The pointer shows that day's numbers; extra(i) adds rows without a line. */
function statsLineChartHTML(labels, series, { log, label, extra = () => [] }) {
  const W = 1000;
  const H = 200;
  const all = series.flatMap((s) => s.vals).filter((v) => v > 0);
  statsChartHover = null;
  if (!all.length) return '';
  let lo = 0;
  let hi = Math.max(...all);
  let ticks;
  if (log) {
    lo = 10 ** Math.floor(Math.log10(Math.min(...all)));
    hi *= 1.3;
    ticks = [];
    for (let e = Math.log10(lo); e <= Math.ceil(Math.log10(hi)); e++) for (const m of [1, 3]) if (m * 10 ** e <= hi) ticks.push(m * 10 ** e);
  } else {
    const step0 = 10 ** Math.floor(Math.log10(Math.max(1, hi) / 4));
    const step = [1, 2, 5, 10].find((x) => hi / (x * step0) <= 4) * step0;
    hi = Math.ceil((hi * 1.05) / step) * step;
    ticks = Array.from({ length: Math.round(hi / step) + 1 }, (_, i) => i * step);
  }
  const n = labels.length;
  const x = (i) => (n < 2 ? W / 2 : (i / (n - 1)) * W);
  const y = (v) => (log
    ? H - ((Math.log10(Math.max(v, lo)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) * H
    : H - (Math.max(v, 0) / hi) * H);
  const pct = (v) => `${((y(v) / H) * 100).toFixed(2)}%`;
  const grid = ticks.map((v) => `<line x1="0" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"/>`).join('');
  const lines = series.map((s) => {
    const first = Math.max(0, s.vals.findIndex((v) => v > 0));
    const d = s.vals.slice(first).map((v, i) => `${i ? 'L' : 'M'}${x(first + i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const area = s.area ? `<path d="${d}L${x(n - 1)},${H}L${x(first)},${H}Z" style="fill:${s.color}" class="area"/>` : '';
    return `${area}<path d="${d}" style="stroke:${s.color}" class="line${s.dash ? ' dash' : ''}"/>`;
  }).join('');
  const shown = series.filter((s) => !s.dash);
  statsChartHover = {
    n,
    x: (i) => x(i) / W,
    at: (i) => ({
      dots: shown.map((s) => ({ top: pct(s.vals[i]), color: s.color })),
      html: `<b>${esc(labels[i])}</b>${[
        ...shown.map((s) => [s.name, (s.raw || s.vals)[i], s.color]), // raw: a net that went negative, drawn at 0
        ...extra(i),
      ].map(([name, v, color]) => `<span><i${color ? ` style="background:${color}"` : ''}></i>${esc(name)}<b>${v < 0 ? '−' : ''}${statNum(Math.abs(Math.round(v)))}</b></span>`).join('')}`,
    }),
  };
  const yLabels = ticks.map((v) => `<span style="top:${pct(v)}">${statShort(v)}</span>`).join('');
  return `<div class="stat-line" data-stats-line><div class="ylab" aria-hidden="true">${yLabels}</div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">${grid}${lines}<line class="guide" x1="0" x2="0" y1="0" y2="${H}"/></svg>
    <div class="stat-dots" aria-hidden="true"></div><div class="stat-tip" aria-hidden="true" hidden></div></div>
    <div class="axis stat-line-axis"><span>${esc(labels[0])}</span><span>${esc(labels[Math.floor((n - 1) / 2)])}</span><span>today</span></div>`;
}

function bindStatsLine(root) {
  const box = root.querySelector('[data-stats-line]');
  if (!box || !statsChartHover) return;
  const svg = box.querySelector('svg');
  const guide = box.querySelector('.guide');
  const tip = box.querySelector('.stat-tip');
  const dots = box.querySelector('.stat-dots');
  const hide = () => { box.classList.remove('hovering'); tip.hidden = true; dots.innerHTML = ''; };
  svg.addEventListener('pointermove', (e) => {
    const h = statsChartHover;
    if (!h) return;
    const r = svg.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const i = Math.round(f * (h.n - 1));
    const left = `${r.left - box.getBoundingClientRect().left + h.x(i) * r.width}px`;
    const { html, dots: ds } = h.at(i);
    guide.setAttribute('x1', h.x(i) * 1000);
    guide.setAttribute('x2', h.x(i) * 1000);
    box.classList.add('hovering');
    tip.innerHTML = html;
    tip.hidden = false;
    tip.style.left = left;
    tip.classList.toggle('flip', f > 0.55);
    dots.innerHTML = ds.map((d) => `<i style="left:${left};top:${d.top};background:${d.color}"></i>`).join('');
  });
  svg.addEventListener('pointerleave', hide);
}

function statsSegHTML(attr, opts, cur, label) {
  return `<div class="option-row" role="group" aria-label="${label}">${opts.map(([v, t]) =>
    `<button class="option${cur === v ? ' on' : ''}" type="button" aria-pressed="${cur === v}" data-${attr}="${v}">${t}</button>`).join('')}</div>`;
}

function statsPageHTML() {
  const s = statsView.data;
  const plan = statsPlan();
  if (plan === 'out') {
    return `<h1>Statistics</h1><p class="lede">How this repository grows, who and what writes it, and when. Read from git history on this Mac.</p>
      <div class="list">${settingsRow('user-circle-dashed', 'Sign in to see statistics', '', 'A free Plenum account is enough.', '<button class="btn primary" type="button" data-stats-signin>Sign in</button>')}</div>`;
  }
  const pro = plan === 'pro';
  const tab = activeTab();
  const stripped = (state.team.status?.conventions?.agentTrailers || 'keep') !== 'keep';
  const lede = s
    ? `${s.scope === 'all' ? 'Every local and remote branch' : `Commits on <span class="mono">${esc(s.teamRef)}</span>, the team tip`} in ${esc(tab?.title || 'this repository')}${s.who === 'me' ? ', yours only' : ''}.${s.truncated ? ` Newest ${statNum(s.limit)} commits only.` : ''}`
    : (statsView.loading || plan === 'unknown' ? 'Reading history…' : (statsView.error ? 'Couldn’t read this history.' : 'No statistics yet.'));
  const controls = `<div class="stat-controls">${statsSegHTML('stats-scope', [['protected', 'Team tip'], ['all', 'All branches']], statsView.scope, 'Scope')}${statsSegHTML('stats-who', [['all', 'Everyone'], ['me', 'Just you']], statsView.who, 'Whose commits')}${statsSegHTML('stats-range', STATS_RANGES.map(([k]) => [k, k]), statsView.range, 'Range')}</div>`;
  const head = `<h1>Statistics</h1><p class="lede">${lede}</p>${controls}`;
  if (statsView.noIdentity) {
    return `${head}<div class="list">${settingsRow('user', 'Who are you in git?', '', 'Set your git name and email to see only your commits.', '<button class="btn" type="button" data-stats-identity>Open Accounts</button>')}</div>`;
  }
  if (!s) {
    if (statsView.loading || plan === 'unknown') return head;
    if (statsView.error) {
      return `${head}<div class="list">${settingsRow('warning-circle', 'Couldn’t load statistics', '', esc(statsView.error), `<button class="btn" type="button" data-stats-retry>Retry</button>`)}</div>`;
    }
    return `${head}<p class="lede stat-empty">Open a repository with commits to see statistics.</p>`;
  }
  if (!s.commits) {
    return `${head}<p class="lede stat-empty">${s.who === 'me' ? `No commits from you here. Plenum looked for ${esc(statsMe().emails.join(', ') || statsMe().names.join(', '))}.` : 'No commits here yet.'}</p>`;
  }
  const softError = statsView.error && !statsView.loading
    ? `<div class="list">${settingsRow('warning-circle', 'Couldn’t refresh statistics', '', esc(statsView.error), `<button class="btn" type="button" data-stats-retry>Retry</button>`)}</div>`
    : '';

  const n = statNum;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const date = (unix) => new Date(unix * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const me = statsMe();
  const mine = s.who === 'me';
  const span = STATS_RANGES.find(([k]) => k === statsView.range)?.[1] ?? 26;
  const weeks = s.weeks.slice(-Math.min(span, s.weeks.length));
  const rangeName = { '6M': 'in 6 months', '1Y': 'in a year', All: 'since the first commit' }[statsView.range];
  const scaleCtl = statsSegHTML('stats-scale', [['linear', 'Linear'], ['log', 'Log']], statsView.log ? 'log' : 'linear', 'Scale');

  // Day range on screen (day 0 is the first commit) and who committed in it.
  const start = statsView.range === 'All' ? 0 : Math.max(0, s.days - span * 7);
  const startAt = (() => { const [y, m, d] = s.day0.split('-').map(Number); return new Date(y, m - 1, d + start).getTime() / 1000; })();
  const activeInRange = (p) => !start || p.last >= startAt;

  // Lines of code over time, one point per day. Exact only on the team tip, where today's count anchors the history.
  let growth;
  let chartUpsell = false; // one Upgrade button per page
  if (!s.anchored && !mine) {
    growth = `<div class="group-head">Lines of code<small>Measured on the team tip, because branches overlap. Switch Scope to Team tip to see it.</small></div>`;
  } else if (s.days < 2) {
    growth = `<div class="group-head">Lines of code<small>Shows once there are two days of history.</small></div>`;
  } else {
    const days = s.days;
    const repoRun = statsRunning(s.dayNet, days);
    const base = s.anchored ? s.size - repoRun[days - 1] : 0; // lines no loaded commit accounts for
    const totalAll = repoRun.map((v) => v + base);
    // Long ranges are sampled (the running total itself, so nothing is averaged away) to about 400 points.
    const step = Math.max(1, Math.ceil((days - start) / 400));
    const idx = [];
    for (let i = days - 1; i >= start; i -= step) idx.unshift(i);
    const total = idx.map((i) => totalAll[i]);
    const change = totalAll[days - 1] - (start > 0 ? totalAll[start - 1] : base);
    const fit = mine ? null : statsGrowthFit(total, step);
    // Everyone who committed in this range, busiest first.
    const pickable = !mine && pro ? s.people.filter(activeInRange) : [];
    const picked = pickable.filter((p) => statsView.picked.has(p.key));
    const pickedRuns = picked.map((p) => statsRunning(p.dayNet, days));
    const agentRun = mine ? null : statsRunning(s.agentDayNet, days);
    const series = [
      { name: mine ? 'Your net lines' : 'Repository', vals: total.map((v) => Math.max(0, v)), color: 'var(--ink-muted)', area: true },
      ...picked.map((p, k) => {
        const raw = idx.map((i) => pickedRuns[k][i]);
        return { name: p.name, raw, vals: raw.map((v) => Math.max(0, v)), color: PICK_COLORS[k % PICK_COLORS.length] };
      }),
      ...(fit ? [{ name: 'Trend', vals: fit.curve, color: 'var(--ink-tertiary)', dash: true }] : []),
    ];
    // With people picked, the tooltip splits the rest of the repository so the lines add up.
    const extra = (j) => {
      if (!picked.length) return [];
      const i = idx[j];
      const agents = agentRun[i];
      const rest = totalAll[i] - agents - pickedRuns.reduce((a, r) => a + r[i], 0);
      return [...(agents ? [['Agents and bots', agents]] : []), ['Everyone else', rest]];
    };
    const kpis = `<div class="stat-kpis">
      <span><b>${total.at(-1) < 0 ? '−' : ''}${n(Math.abs(total.at(-1)))}</b> ${mine ? 'net lines from you' : 'lines'}</span>
      <span><b class="${change >= 0 ? 'up' : ''}">${change >= 0 ? '+' : '−'}${n(Math.abs(change))}</b> ${rangeName}</span>
      ${fit ? `<span><b>${fit.months < 10 ? fit.months.toFixed(1) : Math.round(fit.months)}</b> months to double · +${Math.round(fit.perMonth * 100)}% a month</span>` : ''}
    </div>`;
    const legend = series.length > 1
      ? `<div class="legend">${series.map((x) => `<span><i style="background:${x.color}${x.dash ? ';height:2px' : ''}"></i>${esc(x.dash && fit ? `Trend · doubles every ${fit.months < 10 ? fit.months.toFixed(1) : Math.round(fit.months)} months` : x.name)}</span>`).join('')}</div>`
      : '';
    // An email only where two people share a name (the same person under two addresses, until combined).
    const nameCount = new Map();
    for (const p of pickable) nameCount.set(p.name, (nameCount.get(p.name) || 0) + 1);
    const picker = pickable.length > 1
      ? `<select class="select" multiple data-stats-pick data-menu-class="stat-pick-menu" aria-label="Compare contributors" data-placeholder="Compare contributors">${pickable.map((p) =>
        `<option value="${esc(p.key)}" data-hint="${esc(nameCount.get(p.name) > 1 ? p.emails?.[0] || '' : '')}"${statsView.picked.has(p.key) ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`
      : '';
    const upsell = !picker && !mine && !pro && s.people.length > 1 && (chartUpsell = true)
      ? `<p class="stat-upsell">Compare contributors on this chart with Pro. <button class="btn" type="button" data-stats-upgrade>Upgrade</button></p>`
      : '';
    const note = statsView.log
      ? 'On a log scale steady growth is a straight line; steeper means faster.'
      : 'Switch to Log to see whether growth is speeding up or slowing down.';
    growth = `<div class="group-head stat-head"><div>Lines of code<small>Lines added minus lines removed. Lockfiles and generated files left out.${s.truncated ? ' Counted from the oldest loaded commit.' : ''}</small></div>
      <div class="stat-head-ctl">${picker}${scaleCtl}</div></div>
      ${upsell}
      <div class="stat-chart">${kpis}${statsLineChartHTML(idx.map((i) => statDayLabel(s.day0, i)), series, { log: statsView.log, label: `Lines of code, ${statsView.log ? 'log' : 'linear'} scale`, extra })}${legend}<p class="stat-note">${note}</p></div>`;
  }

  const facts = `<div class="list stat-facts">${[
    settingsRow('git-commit', 'Commits', '', `${n(s.activeDays)} active day${s.activeDays === 1 ? '' : 's'} · since ${date(s.first)}${s.merges ? ` · ${n(s.merges)} merge${s.merges === 1 ? '' : 's'}` : ''}`, `<span class="stat-num"><b>${n(s.commits)}</b></span>`),
    settingsRow('plus', 'Net lines', '', `+${n(s.added)} −${n(s.deleted)} · lockfiles and generated files left out`, `<span class="stat-num"><b>${s.added - s.deleted < 0 ? '−' : ''}${n(Math.abs(s.added - s.deleted))}</b></span>`),
    ...(mine ? [] : [settingsRow('users-three', 'Contributors', '', s.agentCommits ? `${n(s.agentCommits)} commits by agents and bots aren’t counted as people` : '', `<span class="stat-num"><b>${n(s.people.length)}</b></span>`)]),
  ].join('')}</div>`;

  // Commits per week by tool. AI credit is a floor: tools that leave no trace, and stripped credit lines, don't show.
  const color = (tool) => STAT_COLORS[Math.max(0, s.tools.indexOf(tool))] || STAT_COLORS.at(-1);
  const wmax = Math.max(1, ...weeks.map((w) => Object.values(w.counts).reduce((a, b) => a + b, 0)));
  const ww = 10;
  const bars = weeks.map((w, i) => {
    let y = 70;
    return s.tools.map((t) => {
      const v = w.counts[t] || 0;
      if (!v) return '';
      const h = (v / wmax) * 68;
      y -= h;
      return `<rect x="${i * ww}" y="${y.toFixed(1)}" width="${ww - 2}" height="${h.toFixed(1)}" style="fill:${color(t)}"><title>Week of ${esc(statWeekLabel(w.week))}: ${esc(t === 'Human' ? 'No AI credit' : t)} ${v}</title></rect>`;
    }).join('');
  }).join('');
  const aiLine = s.aiCommits
    ? `At least ${pct(s.aiCommits, s.commits)}% of commits credit an AI tool.`
    : 'No AI credit found in these commits.';
  const floorNote = stripped && s.scope === 'protected'
    ? ' Your AI co-author lines setting removes credit from commits made in Plenum, so the real share is higher.'
    : ' Tools that leave no credit line aren’t counted.';
  const perWeek = `<div class="group-head">Commits per week<small>${aiLine}${floorNote}</small></div>
    <div class="stat-chart"><svg viewBox="0 0 ${weeks.length * ww} 70" preserveAspectRatio="none" role="img" aria-label="Commits per week by tool, ${esc(rangeName)}">${bars}</svg>
    <div class="axis"><span>${esc(statWeekLabel(weeks[0].week))}</span><span>busiest week ${wmax}</span><span>this week</span></div>
    ${s.tools.length > 1 ? `<div class="legend">${s.tools.map((t) => `<span><i style="background:${color(t)}"></i>${t === 'Human' ? '' : aiToolPillIconHTML(t)}${esc(t === 'Human' ? 'No AI credit' : t)} <b>${n(s.totals[t] || 0)}</b></span>`).join('')}</div>` : ''}</div>`;

  const bar = (v, of) => `<span class="bar"><i style="width:${of ? Math.max(1, Math.round((v / of) * 100)) : 0}%"></i></span>`;
  const topFile = Math.max(1, ...s.files.map((f) => f.commits));
  const files = s.files.length
    ? `<div class="group-head">Most-changed files<small>Files touched by the most commits. Often where bugs and design pressure collect.</small></div>
      <div class="list">${s.files.map((f) => settingsRow('files', `<span class="mono stat-path" title="${esc(f.path)}">${esc(f.path.length > 44 ? `…${f.path.slice(-43)}` : f.path)}</span>`, `+${n(f.added)} −${n(f.deleted)}`, bar(f.commits, topFile), `<span class="stat-num"><b>${n(f.commits)}</b> commits</span>`)).join('')}</div>`
    : '';

  // Contributors: Pro lists everyone and can combine identities; other accounts see their own row.
  let people = '';
  if (!mine && s.people.length) {
    const canCombine = pro && s.people.length > 1;
    const combining = statsView.combining && canCombine;
    const busy = statsView.loading || statsView.saving;
    const rows = (pro ? s.people : s.people.filter((p) => personIsMe(p, me))).filter(activeInRange);
    const hasMerged = rows.some((p) => p.groupKeys?.length >= 2);
    const selCount = combining ? statsView.selected.size : 0;
    const peopleHead = `<div class="group-head stat-people-head">
      <div>Contributors<small>${start ? `People who committed ${{ '6M': 'in the last 6 months', '1Y': 'in the last year' }[statsView.range]}; totals cover all time. ` : ''}${pro ? 'Combined identities stay in Plenum and never change <span class="mono">.mailmap</span>.' : 'Your own row. Pro lists every contributor.'}</small></div>
      ${canCombine && !combining ? `<button class="btn" type="button" data-stats-combine-start${busy ? ' disabled' : ''}>Combine</button>` : ''}
    </div>`;
    const combineBar = combining ? `<div class="stat-combine-bar" role="region" aria-label="Combine contributors">
      <div class="stat-combine-summary">
        <span class="stat-combine-count">${selCount ? `${selCount} selected` : 'Pick 2 or more contributors'}</span>
        <input class="input stat-combine-name" type="text" data-stats-combine-name value="${esc(statsView.combineName)}" placeholder="Combined display name" aria-label="Combined display name"${busy ? ' disabled' : ''} />
      </div>
      <div class="stat-combine-actions">
        <button class="btn" type="button" data-stats-combine-cancel>Cancel</button>
        <button class="btn primary" type="button" data-stats-combine-apply${selCount < 2 || !statsView.combineName.trim() || busy ? ' disabled' : ''}>${statsView.saving ? 'Combining…' : selCount >= 2 ? `Combine (${selCount})` : 'Combine'}</button>
      </div>
    </div>` : '';
    const topNet = Math.max(1, ...rows.map((p) => Math.abs(p.added - p.deleted)));
    const personRow = (p) => {
      const isMerged = Boolean(p.groupKeys?.length >= 2);
      const isSelected = combining && statsView.selected.has(p.key);
      const emails = Array.isArray(p.emails) ? p.emails : (p.email ? [p.email] : []);
      const identities = Array.isArray(p.identities) ? p.identities : [];
      const seenIdKeys = new Set(identities.map((id) => id.key));
      const tooltipLines = identities.map((id) => `${id.name || 'Unknown'} ${id.email ? `<${id.email}>` : '(no email)'} · ${n(id.commits)}`);
      for (const k of (p.groupKeys || [])) if (!seenIdKeys.has(k)) tooltipLines.push(`${k} · not in this scope`);
      const emailTooltip = tooltipLines.length ? tooltipLines.join('\n') : (emails.length ? emails.join(', ') : 'No commit email');
      const lead = combining
        ? `<input type="checkbox" class="stat-person-check" data-stats-person-check="${esc(p.key)}"${isSelected ? ' checked' : ''}${busy ? ' disabled' : ''} aria-label="Select ${esc(p.name)}" />`
        : iconHTML('user');
      const meta = `${n(p.commits)} commit${p.commits === 1 ? '' : 's'} · ${pct(p.withAgent, p.commits)}% with AI credit`;
      const tail = !combining && isMerged && pro
        ? `<button class="btn stat-split-btn" type="button" data-stats-split="${esc(p.key)}"${busy ? ' disabled' : ''}>Split</button>`
        : (hasMerged && !combining ? '<span class="stat-split-slot" aria-hidden="true"></span>' : '<span></span>');
      const netLines = p.added - p.deleted;
      return `<div class="list-row stat-person${combining ? ' combining' : ''}${isSelected ? ' selected' : ''}" data-stats-person-row="${esc(p.key)}">
        ${lead}
        <div class="name">
          <div class="stat-person-title">
            <span class="stat-person-name" title="${esc(p.name)}">${esc(p.name)}</span>
            <span class="stat-person-email${emails.length ? ' mono' : ' empty'}" title="${esc(emailTooltip)}">${esc(emails.length ? emails.join(', ') : 'No email')}</span>
            ${isMerged ? `<span class="stat-person-badge" title="${esc(emailTooltip)}">${p.groupKeys.length} merged</span>` : ''}
          </div>
          <small>${meta}</small>
        </div>
        <div class="detail">${bar(Math.abs(netLines), topNet)}</div>
        <span class="stat-num" title="+${n(p.added)} −${n(p.deleted)}"><b>${netLines < 0 ? '−' : ''}${n(Math.abs(netLines))}</b> net</span>
        ${tail}
      </div>`;
    };
    const list = rows.map(personRow).join('')
      || (pro
        ? settingsRow('user', 'Nobody committed in this range', '', 'Pick a longer range to see earlier contributors.')
        : settingsRow('user', start ? 'No commits from you in this range' : 'No commits from you here', '', `Plenum looked for ${esc(me.emails.join(', ') || me.names.join(', ') || 'your git identity')}.`));
    const upsell = !pro && s.people.length > 1
      ? settingsRow('users-three', 'Compare every contributor', '', `${n(s.people.length)} people committed here. Pro lists them side by side and can combine their identities.`, chartUpsell ? '' : '<button class="btn" type="button" data-stats-upgrade>Upgrade</button>')
      : '';
    people = `${peopleHead}${combineBar}<div class="list">${list}${upsell}</div>`;
  }

  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hot = Math.max(1, ...s.heat.flat());
  const peak = s.heatPeak;
  const peakLabel = peak ? `${days[peak.day]} ${String(peak.hour).padStart(2, '0')}:00` : '';
  const heatRead = peak
    ? `<p class="stat-heat-read">Peak slot <b>${peakLabel}</b> · ${n(peak.n)} commit${peak.n === 1 ? '' : 's'}. Darker cells are busier; outlined cell is the peak.</p>`
    : '';
  const heatGrid = `<div class="stat-heat" role="img" aria-label="Commits by weekday and hour${peak ? `, peak ${peakLabel}` : ''}">${s.heat.map((row, d) =>
    `<span class="d">${days[d]}</span>${row.map((v, h) => {
      const isPeak = peak && peak.day === d && peak.hour === h;
      return `<i class="${isPeak ? 'peak' : ''}" style="--a:${(v / hot).toFixed(2)}" title="${days[d]} ${String(h).padStart(2, '0')}:00, ${v} commit${v === 1 ? '' : 's'}${isPeak ? ' · peak' : ''}"></i>`;
    }).join('')}`).join('')}
    <span></span>${Array.from({ length: 24 }, (_, h) => `<span class="h">${h % 6 === 0 ? String(h).padStart(2, '0') : ''}</span>`).join('')}</div>`;
  const heatLegend = `<div class="stat-heat-legend" aria-hidden="true"><span>Quiet</span><span class="scale">${[0.05, 0.25, 0.5, 0.75, 1].map((a) => `<i style="--a:${a}"></i>`).join('')}</span><span>Busy</span></div>`;

  return `${head}
    ${softError}
    ${growth}
    ${facts}
    ${perWeek}
    ${files}
    ${people}
    <div class="group-head">When it happens<small>Weekday × hour in each author’s own time zone.</small></div>
    <div class="stat-heat-wrap">${heatRead}${heatGrid}${heatLegend}</div>`;
}

const RESOURCES_POLL_MS = 5000;
const GB_BYTES = 1024 ** 3;
const RESOURCES_BUDGET_PRESETS = [
  ['auto', 'Auto (70% RAM)'],
  [4 * GB_BYTES, '4 GB'],
  [8 * GB_BYTES, '8 GB'],
  [16 * GB_BYTES, '16 GB'],
  [24 * GB_BYTES, '24 GB'],
  [32 * GB_BYTES, '32 GB'],
];
const resourcesView = {
  data: null,
  root: null,
  loading: false,
  error: null,
  timer: null,
  seq: 0,
};

function isResourcesPageVisible() {
  return Boolean(
    state.settings.open
    && state.settings.page === 'resources'
    && !state.newTabActive
    && !state.branchOverview.open
    && !state.cleanup.open
    && activeTab()?.path
    && (typeof document === 'undefined' || !document.hidden),
  );
}

function stopResourcesPolling() {
  if (resourcesView.timer != null) {
    clearInterval(resourcesView.timer);
    resourcesView.timer = null;
  }
}

function syncResourcesPolling({ refresh = false } = {}) {
  if (!isResourcesPageVisible()) {
    stopResourcesPolling();
    return;
  }
  if (resourcesView.timer == null) {
    if (refresh) loadResourcesUsage({ quiet: true });
    resourcesView.timer = setInterval(() => {
      if (!isResourcesPageVisible()) {
        stopResourcesPolling();
        return;
      }
      loadResourcesUsage({ quiet: true });
    }, RESOURCES_POLL_MS);
  }
}

if (typeof document !== 'undefined') {
  const syncHiddenChrome = () => {
    document.documentElement.classList.toggle('is-hidden', document.hidden);
    syncResourcesPolling({ refresh: true });
    laneTerm?.syncCursorBlink?.();
    if (!document.hidden && state.board?.root) {
      refresh().catch(() => {});
    }
  };
  document.addEventListener('visibilitychange', syncHiddenChrome);
  syncHiddenChrome();
}

function patchPanelUsage(root, data) {
  if (!el.panel || state.board?.root !== root || state.settings.open || state.branchOverview.open || state.cleanup.open) {
    return false;
  }
  const b = state.board;
  if (!b) return false;
  let touched = false;
  for (const row of el.panel.querySelectorAll('.lane-row[data-lane]')) {
    const idx = Number(row.getAttribute('data-lane'));
    if (!Number.isFinite(idx)) continue;
    const lane = b.lanes?.find((l) => l.index === idx);
    if (!lane) continue;
    const html = laneMemBadgeHTML(laneUsageFor(data, lane));
    const existing = row.querySelector('[data-lane-mem]');
    const host = row.querySelector('.lane-main');
    if (!host) continue;
    if (html) {
      if (existing) {
        if (existing.outerHTML !== html) {
          existing.outerHTML = html;
          touched = true;
        }
      } else {
        host.insertAdjacentHTML('beforeend', html);
        touched = true;
      }
    } else if (existing) {
      existing.remove();
      touched = true;
    }
  }
  const patchExtraMem = (sel, html) => {
    const row = el.panel.querySelector(sel);
    const host = row?.querySelector('.lane-main');
    if (!host) return;
    const existing = host.querySelector('[data-lane-mem]');
    if (html) {
      if (existing) {
        if (existing.outerHTML !== html) {
          existing.outerHTML = html;
          touched = true;
        }
      } else {
        host.insertAdjacentHTML('beforeend', html);
        touched = true;
      }
    } else if (existing) {
      existing.remove();
      touched = true;
    }
  };
  patchExtraMem('[data-shared-row], [data-res-infra]', sharedMemHTML(data));
  patchExtraMem('[data-baseline-row]', baselineMemHTML(data));
  const footWant = panelUsageFootHTML(b);
  const footHave = el.panel.querySelector('[data-panel-usage-total]');
  if (footWant) {
    if (footHave) {
      if (footHave.outerHTML !== footWant.trim()) {
        footHave.outerHTML = footWant;
        touched = true;
      }
    } else {
      // First time showing the foot — need a full panel paint for placement.
      return false;
    }
  } else if (footHave) {
    footHave.remove();
    touched = true;
  }
  return touched || Boolean(el.panel.querySelector('[data-lane-mem], [data-panel-usage-total]'));
}

const BOARD_USAGE_COOLDOWN_MS = 3000;
const boardUsageInFlight = new Set();
const boardUsageLastAt = new Map();

async function loadBoardUsage(root, { force = false } = {}) {
  if (!api || !root || !state.prefs.showLaneResources) return;
  if (boardUsageInFlight.has(root)) return;
  const lastAt = boardUsageLastAt.get(root) || 0;
  if (!force && Date.now() - lastAt < BOARD_USAGE_COOLDOWN_MS) return;
  boardUsageInFlight.add(root);
  try {
    const data = await api.invoke('resources.usage', { __root: root });
    boardUsageLastAt.set(root, Date.now());
    if (!data) return;
    state.laneUsageByRoot.set(root, data);
    if (state.board?.root === root && !state.settings.open && !state.branchOverview.open && !state.cleanup.open) {
      if (!patchPanelUsage(root, data)) paintPanel();
    }
  } catch { /* quiet */ }
  finally {
    boardUsageInFlight.delete(root);
  }
}

async function loadResourcesUsage({ quiet = false } = {}) {
  const tab = activeTab();
  const root = tab?.path || state.board?.root;
  if (!root || !api) {
    resourcesView.data = null;
    resourcesView.root = null;
    resourcesView.loading = false;
    rerenderResources();
    return;
  }
  const seq = ++resourcesView.seq;
  const switchingRoot = resourcesView.root !== root;
  resourcesView.root = root;
  if (switchingRoot) {
    resourcesView.data = null;
    resourcesView.error = null;
  }
  if (!quiet || !resourcesView.data) {
    resourcesView.loading = true;
    if (switchingRoot) rerenderResources();
  }
  try {
    if (!quiet) {
      const freshPrefs = await api.invoke('prefs.get').catch(() => null);
      if (freshPrefs) state.prefs = freshPrefs;
    }
    const data = await api.invoke('resources.usage', { __root: root });
    if (resourcesView.seq !== seq || resourcesView.root !== root) return;
    resourcesView.data = data || null;
    resourcesView.error = null;
    if (data && state.prefs.showLaneResources) {
      state.laneUsageByRoot.set(root, data);
    }
  } catch (e) {
    if (resourcesView.seq !== seq || resourcesView.root !== root) return;
    resourcesView.error = cleanIpcError(e, 'Could not measure resource usage.');
  } finally {
    if (resourcesView.seq === seq) {
      resourcesView.loading = false;
      rerenderResources({ contentOnly: quiet && !switchingRoot });
    }
  }
}

function rerenderResources({ contentOnly = false } = {}) {
  if (!(state.settings.open && state.settings.page === 'resources')) return;
  const openSelect = el.settingsBody.querySelector('.pl-select.open');
  if (contentOnly && !openSelect) {
    const slot = el.settingsBody.querySelector('[data-resources-content]');
    if (slot) {
      slot.innerHTML = resourcesContentHTML();
      enhanceSelects(slot);
      bindResourcesContent(slot);
      return;
    }
  }
  if (openSelect) return;
  const top = el.settingsBody.scrollTop;
  renderSettings();
  el.settingsBody.scrollTop = top;
}

function resourcesBudgetOptionsHTML() {
  const cur = state.prefs.resourcesBudgetBytes;
  const opts = [...RESOURCES_BUDGET_PRESETS];
  if (Number.isFinite(cur) && cur > 0 && !opts.some(([v]) => v === cur)) {
    opts.push([cur, formatBytes(cur)]);
  }
  const selected = Number.isFinite(cur) && cur > 0 ? String(cur) : 'auto';
  return opts.map(([v, label]) =>
    `<option value="${esc(v)}"${String(v) === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

function resourcesContentHTML() {
  const tab = activeTab();
  if (!tab) {
    return `<div class="list">${settingsRow('folder-simple', 'No repository open', '', 'Open a repository to measure memory, CPU, and uptime across its lanes.', '')}</div>`;
  }
  if (resourcesView.error && !resourcesView.data) {
    return `<div class="list">${settingsRow('warning-circle', 'Could not measure resources', '', esc(resourcesView.error), '')}</div>`;
  }
  if (!resourcesView.data) {
    return '<p class="lede">Measuring process trees…</p>';
  }
  const vm = buildUsageViewModel(resourcesView.data);
  if (vm.unsupported) {
    return `<div class="list">${settingsRow('warning-circle', 'Resource usage is not available on Windows yet', '', 'macOS and Linux measure process-tree RSS and CPU from ps.', '')}</div>`;
  }
  const icons = state.board?.manifestSummary?.resourceIcons || state.repoBoards.get(tab.path)?.manifestSummary?.resourceIcons || {};
  const budgetBox = `<div class="res-budget-box${vm.overBudget ? ' over' : ''}" data-resources-budget-box>
    <div class="res-budget-top">
      <span class="res-budget-total">
        ${iconHTML('gauge')}
        <strong class="mono" data-resources-total>${esc(vm.totalFormatted)}</strong>
        <span>of <span class="mono" data-resources-budget>${esc(vm.budgetFormatted)}</span> memory budget${vm.overBudget ? '<span class="res-over" data-resources-over>Over budget</span>' : ''}</span>
      </span>
      <span class="res-budget-right">
        <span class="res-budget-cpu mono" data-resources-cpu title="Sum of CPU% across measured process trees">${iconHTML('cpu', 'sm')}${esc(vm.totalCpuFormatted)} CPU</span>
        <select class="select res-budget-select" data-resources-budget-select aria-label="Memory budget">${resourcesBudgetOptionsHTML()}</select>
      </span>
    </div>
    <div class="usage-bar" role="img" aria-label="Memory usage ${esc(vm.totalFormatted)} of ${esc(vm.budgetFormatted)}">
      ${vm.segments.map((s) => `<i${s.heavy ? ' class="heavy"' : ''} style="width:${s.widthPercent.toFixed(2)}%;background:${s.color}" title="${esc(`${s.resource} (${s.ownerLabel}): ${s.memoryFormatted}${s.heavy ? ' · Heavy' : ''}`)}"></i>`).join('')}
    </div>
  </div>`;

  if (vm.empty) {
    return `${budgetBox}
      <div class="list usage-empty" data-resources-empty>
        ${settingsRow('gauge', 'No services running', '', 'No services running. Start a lane to measure memory and CPU.', '')}
      </div>`;
  }

  const protName = (state.repoBoards.get(tab.path) || state.board)?.lanes?.find((l) => l.isPrimary)?.name;
  const rows = vm.instances.map((inst) => {
    // Legacy shared / run have no palette entry; keep their board icons here.
    const ic = inst.kind === 'containers'
      ? 'package'
      : inst.kind === 'outside'
        ? 'folder-simple'
        : inst.resource === 'Infrastructure'
          ? 'plugs-connected'
          : inst.resource === 'run'
            ? 'terminal-window'
            : resourceIcon(icons[inst.resource]);
    // A heavy lane-owned service gets a next step; Protected's, shared ones and the shared backend only the share.
    const heavyTip = `Uses ${Math.round(inst.budgetPercent)}% of the budget.${inst.lane && !inst.shared && !inst.kind && inst.lane !== protName ? ' Does it need its own backend? Use Resources… on this lane.' : ''}`;
    const heavyBadge = inst.heavy
      ? `<span class="usage-heavy-badge" data-heavy-badge title="${esc(heavyTip)}">Heavy</span>`
      : '';
    const unmeasuredTip = !inst.measured ? (inst.kind === 'containers' ? 'Docker did not report stats for these containers' : 'Running outside Plenum’s process tree; memory and CPU could not be measured') : '';
    return `<div class="usage-row${inst.heavy ? ' hot' : ''}" data-usage-row data-resource="${esc(inst.resource)}" data-owner-label="${esc(inst.ownerLabel)}">
      <div class="usage-inst">
        <span class="usage-inst-icon">${iconHTML(ic)}</span>
        <div class="usage-inst-text">
          <span class="usage-res-line"><span class="usage-res-name">${esc(inst.resource)}</span>${heavyBadge}</span>
          <small title="${esc(inst.subtitle)}">${esc(inst.subtitle)}</small>
        </div>
      </div>
      <div class="usage-row-bar" aria-hidden="true">${inst.measured ? `<div class="usage-bar sm"><i style="width:${inst.barPercent}%;background:${inst.color}"></i></div>` : ''}</div>
      <span class="mono usage-num${inst.measured ? '' : ' muted'}" data-usage-mem${unmeasuredTip ? ` title="${esc(unmeasuredTip)}"` : ''}>${esc(inst.memoryFormatted)}</span>
      <span class="mono usage-num${inst.measured ? '' : ' muted'}" data-usage-cpu>${esc(inst.cpuFormatted)}</span>
      <span class="mono usage-num${inst.uptimeMs == null ? ' muted' : ''}" data-usage-up>${esc(inst.uptimeFormatted)}</span>
      <span class="usage-by" data-usage-by>${esc(inst.startedByLabel)}</span>
    </div>`;
  }).join('');

  return `${budgetBox}
    <div class="list usage-table" data-resources-table>
      <div class="usage-thead">
        <span>Service</span>
        <span></span>
        <span class="usage-th-num">${iconHTML('memory', 'sm')}<span>Memory</span></span>
        <span class="usage-th-num">${iconHTML('cpu', 'sm')}<span>CPU</span></span>
        <span class="usage-th-num">${iconHTML('timer', 'sm')}<span>Up</span></span>
        <span class="usage-th-by">By</span>
      </div>
      ${rows}
    </div>`;
}

function resourcesPageHTML() {
  const show = Boolean(state.prefs.showLaneResources);
  return `<div class="res-head">
      <div>
        <h1>Resources</h1>
        <p class="lede">Measured from each process tree, plus anything else working in a lane’s folder and Docker containers tied to a lane. A shared service counts once.</p>
      </div>
      <div class="res-toggle" data-resources-list-toggle-wrap>
        <button id="res-show-lane-resources" class="switch${show ? ' on' : ''}" type="button" role="switch" aria-checked="${show}" aria-label="Show numbers in the lane list" data-pref="showLaneResources"></button>
        <label class="res-toggle-label" for="res-show-lane-resources">Show numbers in the lane list</label>
      </div>
    </div>
    <div data-resources-content>${resourcesContentHTML()}</div>`;
}

function bindResourcesContent(root) {
  root.querySelector('[data-resources-budget-select]')?.addEventListener('change', (e) => {
    const v = e.target.value;
    setPref({ resourcesBudgetBytes: v === 'auto' ? null : Number(v) }).catch(() => {});
  });
}

function bindResources(root) {
  bindResourcesContent(root);
}

function rerenderAgents() {
  if (!(state.settings.open && state.settings.page === 'agents')) return;
  const top = el.settingsBody.scrollTop;
  renderSettings();
  el.settingsBody.scrollTop = top;
}

// Configs change outside Plenum, so refetch on every open; the old data stays up meanwhile.
async function loadAgents() {
  seedActiveRepoBoard();
  // Vite-only: enough stub to render the Command row (version + BETA).
  if (!api) {
    if (!state.agents) {
      state.agents = {
        settings: { version: 1, run: true, create: true, remove: 'allow', writeSetup: 'never', readSecrets: 'never', merge: 'never', mergeCommits: 'never' },
        launcher: { path: isWindows ? '~/.plenum/bin/plenum.cmd' : '~/.plenum/bin/plenum', shown: isWindows ? '~/.plenum/bin/plenum.cmd' : '~/.plenum/bin/plenum', onPath: true, linkPath: isWindows ? '~/.plenum/bin' : '/usr/local/bin/plenum' },
        clients: [],
      };
    }
    rerenderAgents();
    return;
  }
  for (const t of state.store.tabs) {
    api.invoke('board.get', t.path).then(
      (b) => { state.repoBoardErrors.delete(t.path); state.repoBoards.set(t.path, b); rerenderAgents(); },
      (err) => {
        if (!state.repoBoards.get(t.path)) {
          state.repoBoardErrors.set(t.path, cleanIpcError(err, 'Unavailable'));
          rerenderAgents();
        }
      },
    );
  }
  try {
    const a = await invoke('agents.get');
    a.launcher.shown = await prettyPath(a.launcher.path);
    for (const c of a.clients) c.shown = await prettyPath(c.file);
    state.agents = a;
  } catch { /* toasted; keep what was there */ }
  rerenderAgents();
}

function bindAgents(root) {
  root.querySelector('[data-agent-link]')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const res = await invoke('agents.linkOnPath');
      if (res.ok) {
        agentsView.linkCmd = '';
        state.agents.launcher.onPath = true;
        toast('Added plenum to your PATH', 'ok');
      } else agentsView.linkCmd = res.command;
    } catch { /* toasted */ }
    rerenderAgents();
  });
  root.querySelector('[data-link-copy]')?.addEventListener('click', () => {
    navigator.clipboard.writeText(agentsView.linkCmd).then(() => toast('Copied', 'ok'), () => {});
  });
  root.querySelector('[data-link-recheck]')?.addEventListener('click', async () => {
    await loadAgents();
    if (state.agents?.launcher.onPath) { agentsView.linkCmd = ''; toast('plenum is on your PATH', 'ok'); rerenderAgents(); }
    else toast("Still not on your PATH. Run the command above, then check again.", 'bad');
  });
  root.querySelectorAll('[data-agent-lines]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.client;
    if (agentsView.lines[id]) delete agentsView.lines[id];
    else try { agentsView.lines[id] = await invoke('agents.preview', id); } catch { return; }
    rerenderAgents();
  }));
  const change = (channel) => async (e) => {
    const id = e.currentTarget.dataset.client;
    const was = state.agents.clients.find((x) => x.id === id)?.state;
    e.currentTarget.closest('.list-row').querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try {
      const c = await invoke(channel, id);
      c.shown = await prettyPath(c.file);
      state.agents.clients = state.agents.clients.map((x) => (x.id === id ? c : x));
      delete agentsView.lines[id];
      agentsView.restart[id] = channel === 'agents.add';
      const l = c.label;
      toast(channel === 'agents.remove' ? `Removed Plenum from ${l}` : was === 'stale' ? `Updated ${l}` : `Added Plenum to ${l}`, 'ok');
    } catch { /* toasted; re-render puts the row back as it was */ }
    rerenderAgents();
  };
  root.querySelectorAll('[data-agent-add]').forEach((b) => b.addEventListener('click', change('agents.add')));
  root.querySelectorAll('[data-agent-remove]').forEach((b) => b.addEventListener('click', change('agents.remove')));
  root.querySelectorAll('[data-setup-root]').forEach((b) => b.addEventListener('click', () => openLaneSetup(b.dataset.setupRoot)));
  const save = async (key, v) => {
    try {
      state.agents.settings = await invoke('agents.setSettings', { [key]: v });
      toast('Saved', 'ok');
    } catch { /* toasted */ }
    rerenderAgents();
  };
  root.querySelectorAll('.switch[data-agent-set]').forEach((n) => n.addEventListener('click', () =>
    save(n.dataset.agentSet, n.getAttribute('aria-checked') !== 'true')));
  root.querySelectorAll('select[data-agent-set]').forEach((n) => n.addEventListener('change', () => save(n.dataset.agentSet, n.value)));
}

async function loadAccounts() {
  try { state.accounts = await invoke('accounts.list'); } catch { return; }
  if (state.settings.open && state.settings.page === 'accounts') renderSettings();
}

function bindAccounts(root) {
  const apply = (a) => { state.accounts = a; renderSettings(); };
  root.querySelectorAll('form[data-acct]').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (n) => f.elements[n]?.value ?? '';
    const kind = f.dataset.acct;
    try {
      apply(await invoke('accounts.setHttps', { kind, host: v('host'), username: v('username'), token: v('token') }));
      toast('Saved. The token is in your credential helper.', 'ok');
    } catch { /* toasted */ }
  }));
  root.querySelector('[data-gh-setup]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      apply(await invoke('accounts.ghSetup'));
      toast('Git now uses gh for github.com.', 'ok');
    } catch { b.disabled = false; /* toasted */ }
  });
  root.querySelectorAll('[data-remove-host]').forEach((b) => b.addEventListener('click', async () => {
    try { apply(await invoke('accounts.removeHttps', { host: b.dataset.removeHost, username: b.dataset.user })); } catch { /* toasted */ }
  }));
}

/* Settings → Plenum Team. Only sign-in lives in the app; the rest is the signed, downloaded module. */
let teamRendererMod = null;
let teamPanelListener = null;
let teamPanelEl = null;
let teamMountedKey = null;
let teamResendTimer = null;

function clearTeamPanelState() {
  teamRendererMod = null;
  teamPanelListener = null;
  teamPanelEl = null;
  teamMountedKey = null;
}

function stopTeamResendTimer() {
  if (teamResendTimer) {
    clearInterval(teamResendTimer);
    teamResendTimer = null;
  }
}

async function loadTeam() {
  const before = teamNavSig(state.team.status);
  const planBefore = statsPlan();
  try { state.team.status = await invoke('team.status'); } catch { return; }
  if (!teamLoaded()) clearTeamPanelState();
  paintAccountBtn();
  if (!state.settings.open) return;
  const { page } = state.settings;
  // Signing in or out, or a plan change, changes what Statistics may show.
  if (page === 'statistics' && statsPlan() !== planBefore) loadStats();
  // Account pages show the status itself; elsewhere only the sidebar changes, so typing isn't interrupted.
  if (teamNavSig(state.team.status) === before) return;
  if (TEAM_PAGES.has(page) || page === 'account') renderSettings();
  else renderSettingsNav();
}

/** Conventions apply outside Settings too, so the account state stays current everywhere. */
async function refreshAccountState(event) {
  if (state.settings.open) {
    await loadTeam();
    if (event !== 'free') return;
    const { page } = state.settings;
    if (page === 'account') loadDevices();
    // Don't redraw under someone typing a pattern.
    else if (page === 'conventions' && !el.settingsBody.contains(document.activeElement)) renderSettings();
    return;
  }
  try { state.team.status = await api.invoke('team.status'); } catch { /* keep the last state */ }
  paintAccountBtn();
}

const teamLoaded = () => Boolean(state.team.status?.signedIn && state.team.status.phase === 'loaded');
/** What the sidebar's account row needs; the nav redraws only when this changes. */
const teamNavSig = (st) => `${!!st?.signedIn}|${st?.phase || ''}|${st?.email || ''}|${!!st?.offline}`;

/** The signed-in account's git conventions, or null when signed out (Plenum then uses its defaults). */
const accountConventions = () => (state.team.status?.signedIn ? state.team.status.conventions || null : null);

const seenAgo = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s) || s < 90) return 'now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const lanesRunning = (n) => `${n} lane${n === 1 ? '' : 's'} running`;

function devicesHTML() {
  const d = state.team.devices;
  const head = '<div class="group-head">Devices<small>Running lane counts only. Repo and branch names stay on each Mac.</small></div>';
  if (!d) return `${head}<div class="list">${settingsRow('desktop', 'This Mac', '', '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Checking…</span>')}</div>`;
  const fresh = (x) => x.current || Date.now() - Date.parse(x.lastSeenAt) < 15 * 60_000;
  const order = [...d.devices].sort((a, b) => (b.current - a.current)
    || ((fresh(b) && b.runningLanes > 0) - (fresh(a) && a.runningLanes > 0))
    || (Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt)));
  const rows = order.map((x) => {
    const running = x.runningLanes > 0 && fresh(x);
    const detail = running
      ? `<span class="status on"><i></i>${lanesRunning(x.runningLanes)}</span>`
      : `<span class="status"><i></i>Idle · ${x.current ? 'now' : `seen ${seenAgo(x.lastSeenAt)}`}</span>`;
    const name = `${esc(x.name)}${x.current ? ' <span class="pill">This Mac</span>' : ''}`;
    const act = x.current ? '' : `<button class="btn" type="button" data-device-remove="${esc(x.id)}" data-device-name="${esc(x.name)}">Remove</button>`;
    return settingsRow('desktop', name, '', detail, act);
  }).join('');
  const note = d.offline ? `<p class="team-note">Offline. ${d.loaded ? 'Showing your Macs as last seen.' : 'Other Macs show when you’re back online.'}</p>` : '';
  return `${head}<div class="list">${rows}</div>${note}`;
}

const MERGE_LABELS = { merge: 'Merge commit', squash: 'Squash', ff: 'Fast-forward', 'no-commit': 'Merge, no commit' };
const conventionsSummary = (c) => [c.branchPattern, c.commitStyle === 'conventional' ? 'Conventional commits' : 'Any message', MERGE_LABELS[c.mergeMode]].map(esc).join(' · ');

/** Settings → Account: who is signed in, their Macs, and what the account has. */
function accountPageHTML() {
  const st = state.team.status;
  const head = `<h1>Account</h1><p class="lede">Your Plenum account. Your git name and email are under <button class="linkbtn" type="button" data-page-link="accounts">Git &amp; hosts</button>.</p>`;
  if (!st) return `${head}<div class="list">${settingsRow('user', 'Account', '', '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Checking…</span>')}</div>`;
  if (!st.signedIn) {
    return `${head}<div class="list">${settingsRow('user', 'Not signed in', '', 'Sign in to see your Macs and keep your git conventions in sync. New accounts need an invite.', '<button class="btn primary" type="button" data-team-signin>Sign in…</button>')}</div>`;
  }
  const signOut = '<button class="btn" type="button" data-team-signout>Sign out</button>';
  const badge = st.offline ? '<span class="status warn"><i></i>Offline</span>' : '<span class="status on"><i></i>Signed in</span>';
  const who = settingsRow('user', 'Account', '', esc(st.email || ''), `<span class="row-actions">${badge}${signOut}</span>`);
  const inviteRow = settingsRow('users-three', 'Invite someone', '', 'Copy a one-time link. It works once and expires in 14 days.', '<button class="btn" type="button" data-team-invite>Copy invite link</button>');
  const c = accountConventions();
  const convRow = c ? settingsRow('sliders-horizontal', 'Conventions', '', conventionsSummary(c), '<button class="btn" type="button" data-page-link="conventions">Open</button>') : '';
  const note = st.offline && st.phase === 'loaded' && st.version ? `Offline. Using version ${st.version}. Sync resumes when you’re back online.` : '';
  let extra = '';
  if (st.phase === 'loading') {
    extra = settingsRow('users-three', 'Vault &amp; skills', '', '<span class="sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Downloading and checking signature…</span>');
  } else if (st.phase === 'loaded') {
    extra = `${settingsRow('lock-key', 'Vault', '', 'Secrets on every Mac, end-to-end encrypted.', '<button class="btn" type="button" data-page-link="vault">Open</button>')}${settingsRow('sparkle', 'Skills', '', 'Your agent skills on every Mac.', '<button class="btn" type="button" data-page-link="skills">Open</button>')}`;
  } else if (teamNeedsAttention(st)) {
    const msg = st.error?.message || (st.offline ? 'Vault & skills load when you’re back online.' : 'Vault & skills aren’t available right now.');
    extra = settingsRow('warning-circle', 'Vault &amp; skills not loaded', '', esc(msg), '<button class="btn" type="button" data-team-retry>Retry</button>');
  }
  return `${head}<div class="list">${who}${inviteRow}${convRow}${extra}</div>
    ${note ? `<p class="team-note">${esc(note)}</p>` : ''}
    ${devicesHTML()}
    ${st.phase === 'loaded' ? `<p class="team-foot">Version ${esc(String(st.version))} · signature checked</p>` : ''}`;
}

/** When agents make a new lane: [value, label, hint]. Mirrors NEW_LANE in electron/agents/lane-policy.mjs. */
const NEW_LANE_CHOICES = [
  ['ask', 'Ask', 'Ask you before making a lane.'],
  ['branch', 'Per branch', 'One lane per branch. Reuse the branch’s lane if it has one.'],
  ['task', 'Per task', 'A fresh lane for every task.'],
  ['never', 'Never', 'Work where they are. You make lanes.'],
  ['auto', 'Auto', 'Follow your instruction below.'],
];

const policyTextHTML = (text) => (text ? `<p class="team-note">What agents see:</p><pre class="lane-policy-text" tabindex="0">${esc(text)}</pre>` : '');

function lanePolicyHTML(c) {
  const st = state.team.status;
  const unset = c.newLane ? '' : ' Not set yet, so agents decide for themselves.';
  const radios = NEW_LANE_CHOICES.map(([v, t, d]) =>
    `<label class="list-row compact choice"><input type="radio" name="newLane" value="${v}" data-conv-lane${v === c.newLane ? ' checked' : ''} /><div class="name">${t}<small>${d}</small></div></label>`).join('');
  const instr = c.newLane === 'auto'
    ? `<div class="list conv-lane-instr">${settingsRow('pencil-simple', 'Instruction', 'What agents follow on Auto', `<textarea class="input conv-trailers conv-lane-text" data-conv="laneInstruction" rows="3" maxlength="1000" placeholder="New lane for features and multi-file fixes. Small fixes stay on the current lane." aria-label="Instruction for agents" spellcheck="true">${esc(c.laneInstruction)}</textarea>`, '', 'Up to 1,000 characters.')}</div>`
    : '';
  const text = st?.lanePolicyText || '';
  return `<div class="group-head">Lanes<small>When agents make a new lane. Agents pick this up when they next connect. To block lanes on this Mac, turn off Create lanes in Settings → Agents.${unset}</small></div>
    <div class="list" role="radiogroup" aria-label="When agents make a new lane">${radios}</div>
    ${instr}
    <div data-lane-policy-text>${policyTextHTML(text)}</div>`;
}

/** Settings → Personal → Conventions: git rules synced to the account. */
function conventionsPageHTML() {
  const c = accountConventions();
  if (!c) return accountPageHTML();
  const sel = (key, opts, label, disabled = false) =>
    `<select class="select" data-conv="${key}" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}>${opts.map(([v, t]) =>
      `<option value="${esc(v)}"${v === c[key] ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const text = (key, ph, label) => `<input class="input mono" data-conv="${key}" value="${esc(c[key])}" placeholder="${esc(ph)}" aria-label="${esc(label)}" spellcheck="false" />`;
  const offline = state.team.status?.offline ? '<p class="team-note">Offline. Edits save on this Mac and sync when you’re back online.</p>' : '';
  return `<h1>Conventions</h1><p class="lede">How you name, commit, merge and make lanes. Synced to your account and used on every Mac you sign in on.</p>${offline}
    <div class="group-head">Git</div>
    <div class="list">
      ${settingsRow('git-branch', 'Branch names', 'New lanes suggest names in this shape', '', text('branchPattern', '<type>/<topic>', 'Branch name pattern'), '<topic> becomes the lane name and <type> the kind of work, e.g. fix/invoice-pdf.')}
      ${settingsRow('list-bullets', 'Branch types', 'What &lt;type&gt; can be, for you and agents', '', text('branchTypes', 'feat, fix, chore', 'Branch types'), 'Separate with commas. The first is the default.')}
      ${settingsRow('git-commit', 'Commit style', 'Checked when you commit', '', sel('commitStyle', [['any', 'Any message'], ['conventional', 'Conventional commits']], 'Commit style'), 'Conventional commits start with a type, like feat: or fix:.')}
      ${settingsRow('git-merge', 'Merge lanes by', 'Default in the Finish sheet', '', sel('mergeMode', Object.entries(MERGE_LABELS), 'Merge lanes by'))}
      ${settingsRow('cloud-arrow-down', 'Diverged pulls', 'Branch and remote both have new commits', '', sel('pullDiverged', [['ask', 'Ask each time'], ['rebase', 'Rebase'], ['merge', 'Merge']], 'Pull diverged branches by'))}
      ${settingsRow('list', 'Trailers', 'Added to commits when missing', '', `<textarea class="input mono conv-trailers" data-conv="trailers" rows="2" placeholder="Signed-off-by: Ada &lt;ada@example.com&gt;" aria-label="Trailers" spellcheck="false">${esc(c.trailers)}</textarea>`, 'One “Token: value” per line.')}
      ${settingsRow('robot', 'AI co-author lines', 'Co-Authored-By, Made-with, Assisted-by, and “Generated with” lines agents add', '', sel('agentTrailers', [['keep', 'Keep'], ['remove', 'Remove'], ['some', 'Keep some']], 'AI co-author lines'), 'Remove takes them out of commits and squash merges you make in Plenum. Commits an agent already made keep theirs.')}
      ${c.agentTrailers === 'keep' ? '' : stripCreditAgentsHTML(c.agentTrailers === 'some' ? c.agentTrailersKeep || [] : [])}
    </div>
    <div class="group-head">Checks<small>Hold ⌥ while you commit to skip a check.</small></div>
    <div class="list">
      ${settingsRow('warning-circle', 'Style mismatch', c.commitStyle === 'conventional' ? 'Message doesn’t match the commit style' : 'Set Commit style to Conventional commits first', '', sel('styleCheck', [['warn', 'Warn'], ['block', 'Block'], ['off', 'Off']], 'Commit style check', c.commitStyle !== 'conventional'))}
      ${settingsRow('lock-key', 'Secret values', 'Changes contain a value from this project’s Secrets', '', sel('secretCheck', [['block', 'Block'], ['warn', 'Warn'], ['off', 'Off']], 'Secret value check'), 'Values from Settings → Secrets, 6 characters or longer. Checked on this Mac; values never leave it.')}
    </div>
    ${lanePolicyHTML(c)}`;
}

async function loadDevices() {
  try { state.team.devices = await api.invoke('team.devices'); } catch { /* keep the last list */ }
  if (state.settings.open && state.settings.page === 'account') renderSettings();
}

/** The agent text comes from the main process (same words the MCP server sends). */
async function refreshLanePolicy(redraw) {
  try { state.team.status = await api.invoke('team.status'); } catch { /* keep the last text */ }
  if (redraw) { renderSettings(); return; } // shows or hides the instruction row
  const box = el.settingsBody.querySelector('[data-lane-policy-text]');
  const text = state.team.status?.lanePolicyText || '';
  if (box) box.innerHTML = policyTextHTML(text);
}

function bindConventions(root) {
  const save = async (patch, input) => {
    try {
      const conventions = await api.invoke('team.setConventions', patch);
      if (state.team.status) state.team.status = { ...state.team.status, conventions };
      if (input && input.dataset.conv in conventions) input.value = conventions[input.dataset.conv]; // show the cleaned-up value
      if ('commitStyle' in patch || 'agentTrailers' in patch || 'agentTrailersKeep' in patch) renderSettings(); // enables dependent rows
      if ('newLane' in patch || 'laneInstruction' in patch) await refreshLanePolicy('newLane' in patch);
    } catch (err) {
      toast(cleanIpcError(err, 'Couldn’t save'), 'bad');
      if (input) input.value = accountConventions()?.[input.dataset.conv] ?? '';
    }
  };
  root.querySelectorAll('select[data-conv]').forEach((n) => n.addEventListener('change', () => save({ [n.dataset.conv]: n.value })));
  root.querySelectorAll('input[data-conv-lane]').forEach((n) => n.addEventListener('change', () => save({ newLane: n.value })));
  const strip = [...root.querySelectorAll('input[data-conv-strip]')];
  // Every agent checked is Remove, none is Keep, anything between is Keep some.
  strip.forEach((n) => n.addEventListener('change', () => {
    const keep = strip.filter((x) => !x.checked).map((x) => x.dataset.convStrip);
    const mode = !keep.length ? 'remove' : keep.length === strip.length ? 'keep' : 'some';
    save({ agentTrailers: mode, agentTrailersKeep: mode === 'some' ? keep : [] });
  }));
  root.querySelectorAll('input[data-conv], textarea[data-conv]').forEach((n) => n.addEventListener('change', () => save({ [n.dataset.conv]: n.value.trim() }, n)));
}

/** Settings → Vault / Skills: the signed, downloaded module's panels. Fall back to Account when not loaded. */
function vaultPageHTML() {
  if (!teamLoaded()) return accountPageHTML();
  const st = state.team.status;
  const note = st.offline
    ? (st.version ? `Offline. Using version ${st.version}. Sync resumes when you’re back online.` : '')
    : '';
  return `<h1>Vault</h1><p class="lede">Your secrets on every Mac, end-to-end encrypted.</p>
    ${note || st.error ? `<p class="team-note">${esc(st.error?.message || note)}</p>` : ''}
    <div class="team-panel" data-team-panel="vault"></div>
    <p class="team-foot">Version ${esc(String(st.version))} · signature checked</p>`;
}

function skillsPageHTML() {
  if (!teamLoaded()) return accountPageHTML();
  const st = state.team.status;
  const note = st.offline
    ? (st.version ? `Offline. Using version ${st.version}. Sync resumes when you’re back online.` : '')
    : '';
  return `<div class="team-panel" data-team-panel="skills"></div>
    ${note || st.error ? `<p class="team-note">${esc(st.error?.message || note)}</p>` : ''}
    <p class="team-foot">Version ${esc(String(st.version))} · signature checked</p>`;
}

/** Account button: sign in when signed out, otherwise Settings → Account. */
async function openTeam() {
  try { state.team.status = await invoke('team.status'); } catch { /* sign-in still works */ }
  if (state.team.status?.signedIn) openSettings('account');
  else openTeamSignIn();
}

function teamSignInBodyHTML() {
  const t = state.team;
  const err = t.error ? `<p class="team-error" role="alert">${esc(t.error)}</p>` : '';
  const top = `<button class="iconbtn team-signin-close" type="button" data-team-close title="Close" aria-label="Close">${iconHTML('x')}</button>
    <svg class="team-signin-glyph" aria-hidden="true"><use href="#i-plenum"></use></svg>`;
  if (!t.codeSent && t.creating && !t.inviteReady) {
    return `${top}
      <h1 id="team-signin-title">Create an account</h1>
      <p>New accounts need an invite from someone already signed in.</p>
      <form data-team-invite>
        <input class="input" name="invite" value="${esc(t.invite || '')}" placeholder="XXXX-XXXX" aria-label="Invite code" autocomplete="off" spellcheck="false" />
        <button class="btn primary team-signin-go" type="submit"${t.busy ? ' disabled' : ''}>Continue</button>
      </form>${err}
      <p class="team-signin-links"><button class="linkbtn" type="button" data-team-signin>Sign in</button> · <button class="linkbtn" type="button" data-team-close>Cancel</button></p>`;
  }
  if (!t.codeSent && t.creating) {
    return `${top}
      <h1 id="team-signin-title">Create an account</h1>
      <p>Enter the email for invite <strong>${esc(t.invite)}</strong>. We email you an 8-digit code.</p>
      <form data-team-email>
        <input class="input" name="email" type="email" value="${esc(t.email)}" placeholder="you@example.com" aria-label="Email" autocomplete="email" required />
        <button class="btn primary team-signin-go" type="submit"${t.busy ? ' disabled' : ''}>${t.busy ? 'Sending…' : 'Send code'}</button>
      </form>${err}
      <p class="team-signin-links"><button class="linkbtn" type="button" data-team-other-invite>Use a different invite</button> · <button class="linkbtn" type="button" data-team-close>Cancel</button></p>`;
  }
  if (!t.codeSent) {
    return `${top}
      <h1 id="team-signin-title">Sign in to Plenum</h1>
      <p>See your Macs and keep your git conventions in sync. We email you an 8-digit code.</p>
      <form data-team-email>
        <input class="input" name="email" type="email" value="${esc(t.email)}" placeholder="you@example.com" aria-label="Email" autocomplete="email" required />
        <button class="btn primary team-signin-go" type="submit"${t.busy ? ' disabled' : ''}>${t.busy ? 'Sending…' : 'Send code'}</button>
      </form>${err}
      <p class="team-signin-links"><button class="linkbtn" type="button" data-team-create>Create account</button> · <button class="linkbtn" type="button" data-team-close>Cancel</button></p>`;
  }
  const wait = Math.max(0, Math.ceil((t.resendAt - Date.now()) / 1000));
  const left = Math.max(0, Math.ceil((t.codeExpiresAt - Date.now()) / 1000));
  const expired = t.codeSent && left <= 0;
  return `${top}
    <h1 id="team-signin-title">Check your email</h1>
    <p>Enter the code sent to <strong>${esc(t.email)}</strong></p>
    <p class="team-otp-timer" data-team-otp-timer>${expired ? 'Code expired' : `Expires in ${left}s`}</p>
    <form data-team-code>
      <label class="team-otp">${otpCells(t.code)}<input name="code" value="${esc(t.code || '')}" inputmode="numeric" autocomplete="one-time-code" aria-label="8-digit code" spellcheck="false" required${expired ? ' disabled' : ''} /></label>
      <button class="btn primary team-signin-go" type="submit"${t.busy || expired ? ' disabled' : ''}>${t.busy ? 'Signing in…' : 'Sign in'}</button>
    </form>${err}
    <p class="team-signin-links"><button class="linkbtn" type="button" data-team-other>Use another email</button> · <button class="linkbtn" type="button" data-team-resend${wait ? ' disabled' : ''}>${wait ? `Resend in ${wait}s` : 'Resend code'}</button> · <button class="linkbtn" type="button" data-team-close>Cancel</button></p>`;
}

/** Code from an "Open in Plenum" email link. Ignored unless sign-in is waiting for one. */
function fillTeamCode(code) {
  const t = state.team;
  if (!/^\d{6}(\d{2})?$/.test(String(code)) || t.status?.signedIn || !t.codeSent || t.busy) {
    if (!t.status?.signedIn) toast('Request a code in Plenum first, then open the link.');
    return;
  }
  if (t.codeExpiresAt && Date.now() >= t.codeExpiresAt) {
    toast('That code has expired. Ask for a new one.');
    return;
  }
  if (!el.sheetLayer.querySelector('.team-signin')) openTeamSignIn();
  t.code = String(code);
  renderTeamSignIn();
  el.sheetLayer.querySelector('[data-team-code]')?.requestSubmit();
}

function openTeamSignIn() {
  const t = state.team;
  t.error = '';
  if (!t.codeSent) {
    t.creating = false;
    t.inviteReady = false;
    t.invite = '';
    t.code = '';
  }
  openSheet('<div class="modal team-signin" role="dialog" aria-modal="true" aria-labelledby="team-signin-title"></div>');
  renderTeamSignIn();
}

function renderTeamSignIn() {
  stopTeamResendTimer();
  const box = el.sheetLayer.querySelector('.team-signin');
  if (!box) return;
  const t = state.team;
  box.innerHTML = teamSignInBodyHTML();
  const run = async (fn) => {
    t.busy = true; t.error = ''; renderTeamSignIn();
    try { await fn(); } catch (err) {
      const msg = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      if (t.creating && /invite/i.test(msg) && !t.codeSent) {
        t.inviteReady = false;
        t.error = /not valid/i.test(msg) ? 'That invite is not valid.' : msg;
      } else {
        t.error = !t.creating && /invite/i.test(msg)
          ? 'No account for this email. Create an account with an invite.'
          : msg;
      }
    }
    t.busy = false; renderTeamSignIn();
  };
  box.querySelectorAll('[data-team-close]').forEach((b) => b.addEventListener('click', closeSheet));
  box.querySelector('[data-team-create]')?.addEventListener('click', () => {
    t.creating = true; t.inviteReady = false; t.error = ''; renderTeamSignIn();
  });
  box.querySelector('[data-team-signin]')?.addEventListener('click', () => {
    t.creating = false; t.inviteReady = false; t.invite = ''; t.error = ''; renderTeamSignIn();
  });
  box.querySelector('[data-team-other-invite]')?.addEventListener('click', () => {
    t.inviteReady = false; t.error = ''; renderTeamSignIn();
  });
  const inviteForm = box.querySelector('[data-team-invite]');
  if (inviteForm) {
    inviteForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const typed = inviteForm.elements.invite.value;
      t.invite = typed;
      const c = String(typed ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!c) { t.error = 'Enter the invite code.'; renderTeamSignIn(); return; }
      if (c.length !== 8) { t.error = 'Enter the 8-character invite code.'; renderTeamSignIn(); return; }
      t.invite = `${c.slice(0, 4)}-${c.slice(4)}`;
      t.inviteReady = true;
      t.error = '';
      renderTeamSignIn();
    });
    if (!t.busy) inviteForm.elements.invite.focus();
  }
  const emailForm = box.querySelector('[data-team-email]');
  if (emailForm) {
    emailForm.addEventListener('submit', (e) => {
      e.preventDefault();
      t.email = emailForm.elements.email.value.trim();
      if (!t.creating) t.invite = '';
      t.codeExpiresAt = Date.now() + 60_000;
      run(async () => {
        await invoke('team.sendCode', { email: t.email, invite: t.creating ? t.invite : '', create: t.creating });
        t.code = '';
        t.codeSent = true;
        t.resendAt = Date.now() + 30_000;
      });
    });
    if (!t.busy) emailForm.elements.email.focus();
  }
  const codeForm = box.querySelector('[data-team-code]');
  if (codeForm) {
    const input = codeForm.elements.code;
    const submit = () => run(async () => {
      if (Date.now() >= t.codeExpiresAt) throw new Error('That code has expired. Ask for a new one.');
      t.status = await invoke('team.verifyCode', { email: t.email, code: input.value });
      t.codeSent = false;
      t.code = '';
      closeSheet();
      paintAccountBtn();
      if (state.settings.open) loadTeam();
      toast(`Signed in as ${t.email}`, 'ok');
    });
    codeForm.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    const takeDigits = (text) => {
      const digits = String(text ?? '').replace(/\D/g, '').slice(0, 8);
      input.value = digits;
      t.code = digits;
      paintOtp(input);
      if (digits.length === 8 && !t.busy && Date.now() < t.codeExpiresAt) submit();
    };
    input.addEventListener('input', () => takeDigits(input.value));
    input.addEventListener('paste', (e) => {
      e.preventDefault();
      takeDigits(e.clipboardData?.getData('text') || '');
    });
    input.addEventListener('focus', () => paintOtp(input));
    input.addEventListener('blur', () => paintOtp(input));
    if (!t.busy) {
      input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }
    }
  }
  box.querySelector('[data-team-other]')?.addEventListener('click', () => {
    t.codeSent = false; t.code = ''; t.error = ''; t.codeExpiresAt = 0;
    renderTeamSignIn();
  });
  const resendBtn = box.querySelector('[data-team-resend]');
  if (resendBtn) {
    resendBtn.addEventListener('click', () => {
      const prevExpiry = t.codeExpiresAt;
      t.codeExpiresAt = Date.now() + 60_000;
      run(async () => {
        try {
          await invoke('team.sendCode', { email: t.email, invite: t.creating ? t.invite : '', create: t.creating });
        } catch (err) {
          t.codeExpiresAt = prevExpiry;
          throw err;
        }
        t.resendAt = Date.now() + 30_000;
        toast('New code sent.', 'ok');
      });
    });
    const tick = () => {
      if (!resendBtn.isConnected) { stopTeamResendTimer(); return; }
      const wait = Math.max(0, Math.ceil((t.resendAt - Date.now()) / 1000));
      const left = Math.max(0, Math.ceil((t.codeExpiresAt - Date.now()) / 1000));
      const expired = left <= 0;
      resendBtn.disabled = (wait > 0 && !expired) || t.busy;
      resendBtn.textContent = wait > 0 && !expired ? `Resend in ${wait}s` : 'Resend code';
      const timer = box.querySelector('[data-team-otp-timer]');
      if (timer) timer.textContent = expired ? 'Code expired' : `Expires in ${left}s`;
      const codeInput = box.querySelector('[data-team-code] input');
      const go = box.querySelector('.team-signin-go');
      if (codeInput) codeInput.disabled = expired || t.busy;
      if (go) go.disabled = expired || t.busy;
      if (expired && wait <= 0) stopTeamResendTimer();
    };
    tick();
    if (t.codeExpiresAt > Date.now() || t.resendAt > Date.now()) teamResendTimer = setInterval(tick, 1000);
  }
}

function bindTeam(root) {
  const t = state.team;
  stopTeamResendTimer();
  const run = async (fn) => {
    t.busy = true; t.error = ''; renderSettings();
    try { await fn(); } catch (err) { t.error = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    t.busy = false; renderSettings();
  };
  root.querySelector('[data-team-signin]')?.addEventListener('click', openTeamSignIn);
  root.querySelector('[data-team-invite]')?.addEventListener('click', () => copyAccountInvite());
  root.querySelector('[data-team-retry]')?.addEventListener('click', () => run(async () => { t.status = await invoke('team.start'); }));
  root.querySelectorAll('[data-device-remove]').forEach((b) => b.addEventListener('click', async () => {
    const name = b.dataset.deviceName || 'this Mac';
    const ok = await confirmSheet({
      title: `Remove ${name}?`,
      body: 'Signs that Mac out the next time it connects. Nothing on its disk is deleted.',
      confirm: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try { t.devices = await invoke('team.removeDevice', b.dataset.deviceRemove); } catch { return; }
    toast(`Removed ${name}`, 'ok');
    renderSettings();
  }));
  root.querySelector('[data-team-signout]')?.addEventListener('click', async () => {
    if (!(await confirmTeamSignOut())) return;
    run(async () => { t.status = await invoke('team.signOut'); });
  });
  const slot = root.querySelector('[data-team-panel]');
  if (slot) {
    const section = slot.dataset.teamPanel || 'vault';
    const key = `${t.status?.userId || t.status?.email || ''}:${t.status?.version || ''}`;
    if (teamPanelEl && teamMountedKey === key) {
      teamPanelEl.dataset.teamSection = section;
      slot.replaceWith(teamPanelEl);
    } else {
      if (teamMountedKey && teamMountedKey !== key) teamRendererMod = null;
      const panel = document.createElement('div');
      panel.className = 'team-panel';
      panel.dataset.teamPanel = section;
      panel.dataset.teamSection = section;
      slot.replaceWith(panel);
      teamPanelEl = panel;
      teamMountedKey = key;
      mountTeamPanel(panel, t.status?.version);
    }
  } else if (!teamLoaded()) {
    clearTeamPanelState();
  }
}

async function mountTeamPanel(panel, version) {
  const v = version ? String(version) : '';
  const q = v ? `?v=${encodeURIComponent(v)}` : '';
  try {
    const existingCss = document.querySelector('link[data-team-css]');
    if (existingCss && existingCss.dataset.teamCss !== v) existingCss.remove();
    if (!document.querySelector('link[data-team-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `plenum-mod://module/panel.css${q}`;
      link.dataset.teamCss = v;
      link.addEventListener('error', () => link.remove());
      document.head.appendChild(link);
    }
    const url = `plenum-mod://module/renderer.js${q}`;
    teamRendererMod ??= await import(/* @vite-ignore */ url);
    await teamRendererMod.mount(panel, {
      get section() { return panel.dataset.teamSection || null; },
      call: (method, args) => invoke('team.call', { method, args }),
      iconHTML, esc, toast, confirmSheet,
      saveFile: (name, text) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      },
      pickFolder: () => invoke('os.pickFolder', { title: 'Add a skill folder', buttonLabel: 'Add skill' }),
      onEvent: (fn) => { teamPanelListener = fn; },
    });
  } catch (err) {
    console.error('Plenum Team panel:', err);
    if (teamPanelEl === panel) { teamPanelEl = null; teamMountedKey = null; }
    const isSkills = panel.dataset.teamSection === 'skills';
    const label = isSkills ? 'Skills' : 'Vault';
    panel.innerHTML = `${isSkills ? '<h1>Skills</h1>' : ''}<div class="list">${settingsRow('warning-circle', 'Panel failed to open', '', `${label} is loaded but its settings couldn’t be shown.`, '')}</div>`;
  }
}

async function loadSecrets({ focusMissing = false } = {}) {
  const t = activeTab();
  if (!t) {
    state.secrets = { root: null, loading: false, data: null, error: null, editingKey: null };
    if (state.settings.open && state.settings.page === 'secrets') renderSettings();
    return;
  }
  const root = activeLaneRoot();
  const sameRoot = state.secrets.root === root;
  state.secrets = {
    root,
    loading: true,
    data: sameRoot ? state.secrets.data : null,
    error: null,
    editingKey: sameRoot ? state.secrets.editingKey : null,
  };
  if (state.settings.open && state.settings.page === 'secrets') renderSettings();
  if (!api) {
    state.secrets = {
      root,
      loading: false,
      data: { root, envFrom: [], storedKeys: [], storeError: null, manifestError: null },
      error: null,
      editingKey: null,
    };
    if (state.settings.open && state.settings.page === 'secrets') renderSettings();
    return;
  }
  const seq = state.switchSeq;
  try {
    const res = await api.invoke('secrets.list', root);
    if (seq !== state.switchSeq || activeLaneRoot() !== root) return;
    const stored = new Set(res?.storedKeys || []);
    const firstMissing = (res?.envFrom || []).find((k) => !stored.has(k)) || null;
    const editingKey = focusMissing ? firstMissing : (state.secrets.editingKey ?? null);
    state.secrets = { root, loading: false, data: res, error: null, editingKey };
    loadProjectGaps();
    if (state.settings.open && state.settings.page === 'secrets') {
      renderSettings();
      if (editingKey) el.settingsBody.querySelector('[data-secret-edit-val]')?.focus();
    }
  } catch (e) {
    if (seq !== state.switchSeq || activeLaneRoot() !== root) return;
    state.secrets = {
      root,
      loading: false,
      data: null,
      error: cleanIpcError(e, 'Could not load secrets'),
      editingKey: null,
    };
    if (state.settings.open && state.settings.page === 'secrets') renderSettings();
  }
}

function secretsPageHTML() {
  const tabs = state.store.tabs;
  if (!tabs.length) {
    return `<h1>Secrets</h1><p class="lede">Per-repo env values injected when a lane Starts or Tests.</p>
      <div class="list">${settingsRow('folder-simple', 'No repository open', '', 'Open one from the empty screen or ⌘P.', '', 'Secrets follow the open tab.')}</div>`;
  }
  const t = tabs.find((x) => x.id === state.store.activeId) || tabs[0];
  const b = state.repoBoards.get(t.path);
  const s = state.secrets;
  const activeRoot = activeLaneRoot();
  const head = `<h1>Secrets</h1><p class="lede">Env values for this project’s lanes, injected when a lane Starts, Tests or runs a command for an agent. <span class="mono">.plenum/lane.yaml</span> lists names only under <span class="mono">env.from</span> — ${(s.data?.syncedKeys || []).length ? 'values stay encrypted on this Mac and in your vault' : 'values stay encrypted on this machine'}.${teamLoaded() ? ' Your other Macs get them through <button class="linkbtn" type="button" data-page-link="vault">Vault</button>.' : ''} Agents use them by name and see <span class="mono">[secret:NAME]</span> in what Plenum returns.</p>`;
  const repoHead = (summary = '') =>
    `<div class="group-head lane-env-head"><div>${esc(t.title)}<small class="mono">${esc(b?.displayRoot || activeRoot || t.path)}</small></div>${summary}</div>`;
  if ((s.loading && !s.data) || (activeRoot && s.root !== activeRoot)) {
    return `${head}${repoHead()}<div class="list">${settingsRow('lock-key', 'Secrets', '', '', '<span class="status"><i></i>Loading…</span>')}</div>`;
  }
  if (s.error) {
    return `${head}${repoHead()}<div class="list">${settingsRow('warning-circle', 'Could not load secrets', '', esc(s.error), '<button class="btn" type="button" data-secrets-reload>Retry</button>')}</div>`;
  }
  const data = s.data || { envFrom: [], storedKeys: [], agentKeys: [], storeError: null, manifestError: null };
  const envFrom = data.envFrom || [];
  const stored = new Set(data.storedKeys || []);
  const agentKeys = new Set(data.agentKeys || []);
  const agentSwitch = (key) => {
    const on = agentKeys.has(key);
    const tip = data.agentsMayRead
      ? 'Lets an agent read this value with secrets.get.'
      : 'Expose secret values to agents is Never in Settings → Agents, so this has no effect until that is Allow.';
    return `<label class="res-shared" title="${esc(tip)}"><button class="switch${on ? ' on' : ''}" type="button" role="switch" aria-checked="${on}" aria-label="Agents can read ${esc(key)}" data-secret-agent="${esc(key)}"></button>Agents can read</label>`;
  };
  const extras = (data.storedKeys || []).filter((k) => !envFrom.includes(k));
  const missingCount = envFrom.filter((k) => !stored.has(k)).length;
  const summaryPill = data.storeError
    ? `<span class="status warn"><i></i>Secrets store unreadable</span>`
    : envFrom.length
      ? (missingCount
        ? `<span class="status warn"><i></i>${missingCount} missing — Start / Test blocked</span>`
        : `<span class="status on"><i></i>All env.from secrets set</span>`)
      : '';
  const items = [
    ...envFrom.map((k) => ({ key: k, inRecipe: true, hasValue: stored.has(k) })),
    ...extras.map((k) => ({ key: k, inRecipe: false, hasValue: true })),
  ];
  const storeErrRow = data.storeError
    ? settingsRow('warning-circle', 'Secrets store is unreadable', '', esc(data.storeError), '<button class="btn" type="button" data-secrets-reload>Retry</button>')
    : '';
  const manifestErrRow = data.manifestError
    ? settingsRow('warning-circle', 'Can’t parse lane.yaml', '', esc(data.manifestError), '<button class="btn" type="button" data-open-lane>Open Lane</button>')
    : '';
  const rowHTML = (item) => {
    const status = item.hasValue
      ? (item.inRecipe ? `<span class="status on"><i></i>Set</span>` : `<span class="status"><i></i>Unused</span>`)
      : `<span class="status warn"><i></i>Missing</span>`;
    const sub = item.inRecipe
      ? (item.hasValue ? 'Listed in env.from' : 'Listed in env.from · missing value')
      : 'Not in env.from';
    if (s.renamingKey === item.key) {
      return `<form class="list-row secrets secrets-edit" data-secret-rename-form="${esc(item.key)}">${iconHTML('lock-key')}<div class="name"><span class="mono">${esc(item.key)}</span><small>${item.inRecipe ? 'Rename updates env.from too' : 'Rename'}</small></div><div class="acct-fields"><input class="input mono" name="key" value="${esc(item.key)}" aria-label="New name for ${esc(item.key)}" data-secret-rename-val autocomplete="off" spellcheck="false" required /></div>${status}<span class="row-actions"><button class="btn" type="button" data-secret-cancel>Cancel</button><button class="btn primary" type="submit">Rename</button></span></form>`;
    }
    if (s.editingKey === item.key) {
      return `<form class="list-row secrets secrets-edit" data-secret-edit-form="${esc(item.key)}">${iconHTML('lock-key')}<div class="name"><span class="mono">${esc(item.key)}</span><small>${sub}</small></div><div class="acct-fields"><input class="input mono" name="value" type="password" placeholder="Enter value" aria-label="Value for ${esc(item.key)}" data-secret-edit-val autocomplete="off" required /></div>${status}<span class="row-actions"><button class="btn" type="button" data-secret-cancel>Cancel</button><button class="btn primary" type="submit">Save</button></span></form>`;
    }
    const detail = item.hasValue
      ? (item.inRecipe ? ((data.syncedKeys || []).includes(item.key) ? 'Encrypted · synced to your vault' : 'Encrypted on this machine') : 'Won’t inject until listed in env.from')
      : 'Start / Test will refuse until set';
    const actions = item.hasValue
      ? (item.inRecipe
        ? `<span class="row-actions">${agentSwitch(item.key)}<button class="btn" type="button" data-secret-edit="${esc(item.key)}">Update…</button><button class="btn" type="button" data-secret-rename="${esc(item.key)}">Rename…</button><button class="btn" type="button" data-secret-remove="${esc(item.key)}">Remove</button></span>`
        : `<span class="row-actions"><button class="btn primary" type="button" data-secret-declare="${esc(item.key)}">Use on Start / Test</button><button class="btn" type="button" data-secret-edit="${esc(item.key)}">Update…</button><button class="btn" type="button" data-secret-rename="${esc(item.key)}">Rename…</button><button class="btn" type="button" data-secret-remove="${esc(item.key)}">Remove</button></span>`)
      : `<span class="row-actions"><button class="btn" type="button" data-secret-edit="${esc(item.key)}">Set…</button></span>`;
    return `<div class="list-row secrets">${iconHTML('lock-key')}<div class="name"><span class="mono">${esc(item.key)}</span><small>${sub}</small></div><div class="detail">${detail}</div>${status}${actions}</div>`;
  };
  const listBody = items.length
    ? items.map(rowHTML).join('')
    : (!storeErrRow && !manifestErrRow
      ? settingsRow('lock-key', 'No secrets for this repo yet', '', 'Add a secret below — Save lists it in env.from and injects it on Start and Test.', '')
      : '');
  return `${head}${repoHead(summaryPill)}
    <div class="list">${storeErrRow}${manifestErrRow}${listBody}</div>
    <div class="group-head">Add secret<small>Saved keys are listed in <span class="mono">env.from</span> and injected on Start and Test.</small></div>
    <div class="list">
      <form class="list-row acct secrets-add" data-secret-add-form>${iconHTML('plus')}<div class="name">New secret<small>Stored with OS encryption</small></div><div class="acct-fields"><input class="input mono" name="key" placeholder="KEY_NAME" aria-label="Secret key name" autocomplete="off" required /><input class="input mono" name="value" type="password" placeholder="Value" aria-label="Secret value" autocomplete="off" required /></div><button class="btn primary" type="submit">Save</button><span></span></form>
    </div>
    ${items.length && !data.storeError ? secretsExposureHTML(data) : ''}`;
}

/** Plain facts: where an agent can still get at a value, given this repo's recipe and settings. */
function secretsExposureHTML(data) {
  const pill = (cls, text) => `<span class="status${cls ? ` ${cls}` : ''}"><i></i>${text}</span>`;
  const names = (keys) => keys.map((k) => `<span class="mono">${esc(k)}</span>`).join(', ');
  const notHidden = data.notHidden || [];
  const readable = data.agentsMayRead ? (data.agentKeys || []) : [];
  const rows = [
    settingsRow('lock-key', 'Plenum output', 'Logs, test output, lane.exec, MCP',
      notHidden.length
        ? `Values show as <span class="mono">[secret:NAME]</span>, except ${names(notHidden)}: under 8 characters or only digits, so hiding ${notHidden.length === 1 ? 'it' : 'them'} would also hide port numbers and the like.`
        : 'Values show as <span class="mono">[secret:NAME]</span>.',
      notHidden.length ? pill('warn', 'Partly hidden') : pill('on', 'Hidden')),
    readable.length
      ? settingsRow('robot', 'Raw values over MCP', '<span class="mono">secrets.get</span>', `Agents can read ${names(readable)}.`, pill('warn', 'Readable'))
      : '',
    (data.envCopy || []).length
      ? settingsRow('files', 'Copied files', names(data.envCopy), 'Plain files in every lane and in the baseline’s checkout. Any agent working there can open them.', pill('warn', 'Readable'))
      : '',
    (data.envFrom || []).length
      ? settingsRow('terminal-window', 'Running lanes', 'Process environment', 'While a lane runs, its processes hold the values. Any program you run can read them.', pill('warn', 'Readable'))
      : '',
    data.hasResources
      ? settingsRow('stack', 'Resource logs', 'Log files on disk', 'Resource logs keep values as printed. Agents reading them through Plenum see <span class="mono">[secret:NAME]</span>; opening the file shows the value.', pill('warn', 'Readable'))
      : '',
    settingsRow('robot', 'Code agents write', '', 'An agent can write code that prints a value in disguise or sends it somewhere. Use test accounts here, not your own.', pill('', 'Not covered')),
  ];
  return `<div class="group-head">What agents can still see<small>Plenum hides values in what it shows and returns. These are the ways around that.</small></div>
    <div class="list">${rows.join('')}</div>`;
}

function mergeEnvFromIntoLaneDraft(key) {
  const lane = state.lane;
  if (!lane?.draft?.env || !key) return;
  const push = (arr) => {
    if (!Array.isArray(arr)) return;
    if (!arr.includes(key)) arr.push(key);
  };
  push(lane.draft.env.from);
  if (lane.lastLoadedDraft?.env) push(lane.lastLoadedDraft.env.from);
  rememberLaneDraft(lane);
}

function renameEnvFromInLaneDraft(from, to) {
  const lane = state.lane;
  if (!lane?.draft?.env) return;
  const swap = (env) => {
    if (Array.isArray(env?.from)) env.from = [...new Set(env.from.map((k) => (k === from ? to : k)))];
  };
  swap(lane.draft.env);
  swap(lane.lastLoadedDraft?.env);
  rememberLaneDraft(lane);
}

function bindSecrets(root) {
  root.querySelectorAll('[data-secrets-reload]').forEach((b) => b.addEventListener('click', () => loadSecrets()));
  root.querySelectorAll('[data-open-lane]').forEach((b) => b.addEventListener('click', () => openSettings('lane')));
  root.querySelectorAll('[data-secret-edit]').forEach((b) => b.addEventListener('click', () => {
    state.secrets.editingKey = b.dataset.secretEdit;
    renderSettings();
    el.settingsBody.querySelector('[data-secret-edit-val]')?.focus();
  }));
  root.querySelectorAll('[data-secret-rename]').forEach((b) => b.addEventListener('click', () => {
    state.secrets.editingKey = null;
    state.secrets.renamingKey = b.dataset.secretRename;
    renderSettings();
    const input = el.settingsBody.querySelector('[data-secret-rename-val]');
    input?.focus();
    input?.select();
  }));
  root.querySelector('[data-secret-rename-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const from = f.dataset.secretRenameForm;
    const to = (f.elements.key?.value ?? '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(to)) {
      toast('Secret key must use letters, digits, and underscores (cannot start with a digit).', 'warn');
      f.elements.key?.focus();
      return;
    }
    const repoRoot = activeLaneRoot();
    if (!repoRoot) return;
    const btn = f.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const next = await invoke('secrets.rename', { from, to, root: repoRoot });
      if (next?.declared) renameEnvFromInLaneDraft(from, to);
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: null };
      toast(next?.declared ? `Renamed ${from} → ${to} · env.from updated` : `Renamed ${from} → ${to}`, 'ok');
      renderSettings();
    } catch {
      if (btn) btn.disabled = false;
    }
  });
  root.querySelectorAll('[data-secret-cancel]').forEach((b) => b.addEventListener('click', () => {
    const prevKey = state.secrets.editingKey ?? state.secrets.renamingKey;
    const attr = state.secrets.editingKey != null ? 'data-secret-edit' : 'data-secret-rename';
    state.secrets.editingKey = null;
    state.secrets.renamingKey = null;
    renderSettings();
    if (prevKey) el.settingsBody.querySelector(`[${attr}="${CSS.escape(prevKey)}"]`)?.focus();
  }));
  root.querySelectorAll('[data-secret-edit-form]').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = f.dataset.secretEditForm;
    const value = f.elements.value?.value ?? '';
    const repoRoot = activeLaneRoot();
    if (!repoRoot) return;
    const btn = f.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const next = await invoke('secrets.set', { key, value, root: repoRoot });
      const stored = new Set(next?.storedKeys || []);
      const nextMissing = (next?.envFrom || []).find((k) => k !== key && !stored.has(k)) || null;
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: nextMissing };
      const allSet = Boolean(next?.envFrom?.length) && !nextMissing && (next.envFrom || []).every((k) => stored.has(k));
      toast(allSet ? `Saved ${key} · all env.from secrets set` : `Saved ${key}`, 'ok');
      renderSettings();
      if (nextMissing) el.settingsBody.querySelector('[data-secret-edit-val]')?.focus();
    } catch {
      if (btn) btn.disabled = false;
    }
  }));
  root.querySelector('[data-secret-add-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const key = (f.elements.key?.value ?? '').trim();
    const value = f.elements.value?.value ?? '';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      toast('Secret key must use letters, digits, and underscores (cannot start with a digit).', 'warn');
      f.elements.key?.focus();
      return;
    }
    const repoRoot = activeLaneRoot();
    if (!repoRoot) return;
    const btn = f.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const next = await invoke('secrets.set', { key, value, root: repoRoot, declare: true });
      mergeEnvFromIntoLaneDraft(key);
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: null };
      toast(`Saved ${key} · will inject on Start / Test`, 'ok');
      renderSettings();
    } catch {
      await loadSecrets();
      if (btn) btn.disabled = false;
    }
  });
  root.querySelectorAll('[data-secret-declare]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.secretDeclare;
    const repoRoot = activeLaneRoot();
    if (!repoRoot || !key) return;
    b.disabled = true;
    try {
      const next = await invoke('secrets.declare', { key, root: repoRoot });
      mergeEnvFromIntoLaneDraft(key);
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: null };
      toast(`${key} will inject on Start / Test`, 'ok');
      renderSettings();
    } catch {
      b.disabled = false;
    }
  }));
  root.querySelectorAll('[data-secret-agent]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.secretAgent;
    const repoRoot = activeLaneRoot();
    if (!repoRoot || !key) return;
    const allow = b.getAttribute('aria-checked') !== 'true';
    b.disabled = true;
    try {
      const next = await invoke('secrets.agentAccess', { key, allow, root: repoRoot });
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: null };
      renderSettings();
      el.settingsBody.querySelector(`[data-secret-agent="${CSS.escape(key)}"]`)?.focus();
      if (allow && !next?.agentsMayRead) toast(`${key} is marked, but agents still can't read secrets until Settings → Agents → Expose secret values is Allow`, 'warn');
    } catch {
      b.disabled = false;
    }
  }));
  root.querySelectorAll('[data-secret-remove]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.secretRemove;
    const repoRoot = activeLaneRoot();
    if (!repoRoot) return;
    if ((state.secrets.data?.syncedKeys || []).includes(key) && !(await confirmSheet({ title: `Remove ${key} from all Macs?`, body: 'It’s synced to your vault. Removing it here removes it on every Mac that syncs this repo.', confirm: 'Remove from all Macs', danger: true }))) return;
    b.disabled = true;
    try {
      const next = await invoke('secrets.remove', { key, root: repoRoot });
      state.secrets = { root: repoRoot, loading: false, data: next, error: null, editingKey: null };
      toast(`Removed ${key}`, 'ok');
      renderSettings();
    } catch {
      b.disabled = false;
    }
  }));
}

async function loadIdentity() {
  const seq = state.switchSeq;
  const path = activeTab()?.path || null;
  try {
    const identity = await invoke('git.identity.get');
    if (seq !== state.switchSeq) return;
    if ((activeTab()?.path || null) !== path) return;
    if (!(state.settings.open && state.settings.page === 'accounts')) return;
    state.identity = identity;
    renderSettings();
  } catch { /* toasted / leave prior */ }
}

function bindIdentity(root) {
  root.querySelectorAll('.option-row[data-pref=identityScope] .option').forEach((b) => b.addEventListener('click', () => {
    state.identityScope = b.dataset.v;
    renderSettings();
  }));
  root.querySelectorAll('[data-identity]').forEach((n) => n.addEventListener('change', async () => {
    const v = (k) => root.querySelector(`[data-identity=${k}]`).value;
    try {
      state.identity = await invoke('git.identity.set', { scope: state.identityScope, name: v('name'), email: v('email') });
      toast('Saved git identity', 'ok');
    } catch { /* toasted */ }
    renderSettings();
  }));
}

function bindPrefs(root) {
  const set = (key, v, render) => setPref({ [key]: v }, render).catch(() => {});
  root.querySelectorAll('.option-row[data-pref]:not([data-pref=identityScope])').forEach((g) =>
    g.querySelectorAll('.option').forEach((b) => b.addEventListener('click', () =>
      set(g.dataset.pref, 'num' in g.dataset ? Number(b.dataset.v) : b.dataset.v))));
  root.querySelectorAll('select[data-pref]').forEach((n) =>
    n.addEventListener('change', () => set(n.dataset.pref, 'num' in n.dataset ? Number(n.value) : n.value)));
  // Text fields save without re-rendering, so Tab to the next field keeps focus.
  root.querySelectorAll('input[data-pref]:not([type=checkbox])').forEach((n) =>
    n.addEventListener('change', () => set(n.dataset.pref, n.value.trim(), false)));
  root.querySelectorAll('.switch[data-pref]').forEach((n) =>
    n.addEventListener('click', () => set(n.dataset.pref, n.getAttribute('aria-checked') !== 'true')));
}

/** Default compare ref: sidebar branch-vs when set; else this tip's upstream; else team. */
function defaultOverviewVs(board, br = null) {
  if (!board) return '';
  const vsName = branchVs(board);
  if (vsName) {
    if (vsName === board.teamBranch) return board.teamRef || board.teamBranch;
    const base = board.baselines?.find((x) => x.name === vsName);
    if (base?.ref) return base.ref;
  }
  if (br?.upstream) return br.upstream;
  return board.teamRef || board.teamBranch || 'main';
}

function overviewCompareOptions(board, br) {
  const opts = [];
  const seen = new Set();
  const add = (value, label) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    opts.push({ value, label: label || value });
  };
  if (board?.teamRef || board?.teamBranch) {
    add(board.teamRef || board.teamBranch, board.teamBranch || board.teamRef);
  }
  if (br?.upstream) add(br.upstream, `upstream (${br.upstream})`);
  for (const b of board?.baselines || []) add(b.ref || b.name, b.name);
  for (const x of board?.branches || []) {
    if (x.name === br?.name) continue;
    add(x.name, x.short || x.name);
  }
  return opts;
}

function buildOverviewPrompt(o, br) {
  if (!o) return '';
  const lines = [
    `Branch ${o.branch} vs ${o.vs} (${o.ahead} ahead, ${o.behind} behind).`,
  ];
  if (o.mergeBase) lines.push(`Merge-base ${o.mergeBase.slice(0, 7)}.`);
  const commits = o.commits || [];
  if (commits.length) {
    lines.push('Unique commits:');
    const show = commits.slice(0, 15);
    for (const c of show) lines.push(`- ${String(c.id).slice(0, 7)} ${c.subject}`);
    if (commits.length > show.length) lines.push(`- … and ${commits.length - show.length} more`);
  } else {
    lines.push('No unique commits vs the compare base.');
  }
  const t = o.totals || { files: 0, added: 0, deleted: 0 };
  lines.push(`Files: ${t.files} changed, +${t.added} −${t.deleted}.`);
  if (o.truncatedCommits || o.truncatedFiles) {
    lines.push(`Note: list capped${o.truncatedCommits ? ' (commits)' : ''}${o.truncatedFiles ? ' (files)' : ''}; ask for more SHAs if needed.`);
  }
  const topFiles = (o.files || []).slice(0, 10);
  if (topFiles.length) {
    lines.push('Top changed paths:');
    for (const f of topFiles) lines.push(`- ${f.path} (+${f.added}/−${f.deleted})`);
  }
  if (o.dirty?.dirty) lines.push(`Working tree dirty (${o.dirty.dirty} path${o.dirty.dirty === 1 ? '' : 's'}) on a worktree for this branch.`);
  else if (br?.hasLane) lines.push('Working tree clean on the lane for this branch.');
  lines.push(`Summarize what this branch does and risk vs ${o.vs}.`);
  return lines.join('\n');
}

async function loadBranchOverviewData() {
  const ov = state.branchOverview;
  const board = state.board;
  if (!ov.open || !ov.branch || !board) return;
  const br = branchByName(ov.branch);
  const vs = ov.vs || defaultOverviewVs(board, br);
  ov.vs = vs;
  const seq = (ov.loadSeq = (ov.loadSeq || 0) + 1);
  const branch = ov.branch;
  ov.loading = true;
  ov.error = null;
  paint();
  try {
    const data = await invoke('branch.overview', ...pin({
      branch,
      vs,
      team: board.teamBranch,
      primaryBranch: board.lanes?.[0]?.branch || board.teamBranch,
      laneBranches: (board.lanes || []).map((l) => l.branch).filter(Boolean),
    }));
    if (!state.branchOverview.open
      || state.branchOverview.branch !== branch
      || state.branchOverview.vs !== vs
      || state.branchOverview.loadSeq !== seq) return;
    state.branchOverview.data = data;
    state.branchOverview.vs = data.vs || vs;
    state.branchOverview.loading = false;
    state.branchOverview.error = null;
    paint();
  } catch (e) {
    if (!state.branchOverview.open
      || state.branchOverview.branch !== branch
      || state.branchOverview.vs !== vs
      || state.branchOverview.loadSeq !== seq) return;
    state.branchOverview.loading = false;
    state.branchOverview.error = (e?.message || String(e)).replace(/^Error invoking remote method [^:]+:\s*/, '');
    paint();
  }
}

function openBranchOverview(branchName) {
  const br = branchByName(branchName);
  if (!br || !state.board) return;
  if (state.settings.open) {
    state.settings.open = false;
  }
  if (state.cleanup.open) closeCleanup({ repaint: false });
  state.branchOverview = {
    open: true,
    branch: br.name,
    vs: defaultOverviewVs(state.board, br),
    tab: 'commits',
    query: '',
    data: null,
    loading: true,
    error: null,
    selectedSha: null,
    loadSeq: 0,
  };
  paint();
  loadBranchOverviewData();
}

function closeBranchOverview({ repaint = true } = {}) {
  state.branchOverview.open = false;
  state.branchOverview.data = null;
  state.branchOverview.error = null;
  state.branchOverview.loading = false;
  state.branchOverview.selectedSha = null;
  if (repaint) paint();
}

function renderBranchOverview() {
  const root = el.branchOverviewBody;
  if (!root) return;
  const ov = state.branchOverview;
  const board = state.board;
  const br = branchByName(ov.branch);
  const short = br?.short || String(ov.branch || '').replace(/^origin\//, '');
  const o = ov.data;
  const vs = ov.vs || defaultOverviewVs(board, br);
  const opts = overviewCompareOptions(board, br);
  const compare = `<label class="bo-compare">Compare to
    <select class="mono is-select" data-overview-vs aria-label="Compare branch against">
      ${opts.map((x) => `<option value="${esc(x.value)}"${x.value === vs ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}
    </select>
  </label>`;

  const where = br?.remote ? 'Remote tip' : br?.hasLane ? `Lane · ${esc(board.lanes.find((l) => l.index === br.laneIndex)?.name || '')}` : 'Local tip';
  const up = br?.upstream ? ` · tracks <span class="mono">${esc(br.upstream)}</span>` : '';
  const vsLabel = opts.find((x) => x.value === vs)?.label || vs;
  const pills = o
    ? `<div class="bo-pills">
        <span class="bo-pill"><strong>${o.ahead}</strong> ahead of <span class="mono">${esc(vsLabel)}</span></span>
        <span class="bo-pill"><strong>${o.behind}</strong> behind</span>
        ${o.mergeBase ? `<span class="bo-pill">merge-base <span class="mono">${esc(o.mergeBase.slice(0, 7))}</span></span>` : ''}
      </div>`
    : '';

  let body = '';
  if (ov.loading && !o) {
    body = `<p class="lede">Reading ${esc(short)} vs ${esc(vsLabel)}…</p>`;
  } else if (ov.error) {
    body = `<p class="lede bad">${esc(ov.error)}</p>
      <p class="row-end"><button class="btn" type="button" data-overview-retry>Try again</button></p>`;
  } else if (o) {
    const q = (ov.query || '').trim().toLowerCase();
    const commits = (o.commits || []).filter((c) => {
      if (!q) return true;
      return [c.subject, c.author, c.email, c.id, ...(c.refs || []).map((r) => r.name)]
        .join(' ').toLowerCase().includes(q);
    });
    const files = (o.files || []).filter((f) => !q || f.path.toLowerCase().includes(q));
    const prompt = buildOverviewPrompt(o, br);
    const tabs = `<div class="bo-tabs" role="tablist">
      <button class="bo-tab${ov.tab === 'commits' ? ' on' : ''}" type="button" role="tab" aria-selected="${ov.tab === 'commits'}" data-overview-tab="commits">Commits · ${(o.commits || []).length}</button>
      <button class="bo-tab${ov.tab === 'files' ? ' on' : ''}" type="button" role="tab" aria-selected="${ov.tab === 'files'}" data-overview-tab="files">Files · ${(o.files || []).length}</button>
    </div>`;
    const search = `<div class="bo-toolbar">
      <label class="bo-search">${iconHTML('magnifying-glass', 'sm')}<input type="search" data-overview-query placeholder="${ov.tab === 'files' ? 'Filter paths…' : 'Search commits, authors, SHAs…'}" value="${esc(ov.query || '')}" /></label>
      <span class="bo-count">${ov.tab === 'files' ? `${files.length} path${files.length === 1 ? '' : 's'}` : `Showing ${commits.length} of ${(o.commits || []).length}`}</span>
    </div>`;
    const promptBox = `<section class="bo-prompt">
      <div class="bo-prompt-top"><span class="bo-prompt-label">Agent prompt</span>
        <button class="btn primary" type="button" data-overview-copy>Copy</button>
      </div>
      <pre data-overview-prompt>${esc(prompt)}</pre>
    </section>`;
    let list = '';
    if (ov.tab === 'files') {
      list = files.length
        ? `<div class="bo-files list">${files.map((f) =>
          `<button class="list-row bo-file" type="button" data-overview-file="${esc(f.path)}" title="Open at tip commit (range list is vs compare base)">
            <span class="mono path">${esc(f.path)}</span>
            <span class="stat mono"><span class="add">+${f.added}</span><span class="del">−${f.deleted}</span></span>
          </button>`).join('')}</div>`
        : `<p class="lede">${q ? 'No paths match.' : 'No file changes in this range.'}</p>`;
    } else if (!commits.length) {
      list = `<p class="lede">${q ? 'No commits match.' : (o.ahead === 0 && o.behind === 0 ? 'Tip matches the compare ref — pick another base.' : 'No unique commits vs the compare base.')}</p>`;
    } else {
      list = `<div class="graph bo-graph" data-overview-graph>
        <div class="graph-cols" aria-hidden="true"></div>
        <div class="rows" role="table" aria-label="Commits on this branch vs compare base"></div>
      </div>`;
    }
    const trunc = o.truncated ? `<p class="lede">Showing a capped slice of this range.</p>` : '';
    body = `${promptBox}${tabs}${search}${trunc}${list}`;
  }

  root.innerHTML = `
    <div class="bo-head">
      <div class="bo-title-row">
        <div>
          <h1>${esc(short)}</h1>
          <p class="lede">${where}${up} · compared to <span class="mono">${esc(vsLabel)}</span></p>
          ${pills}
        </div>
        ${compare}
      </div>
    </div>
    ${body}`;

  root.querySelector('[data-overview-vs]')?.addEventListener('change', (e) => {
    state.branchOverview.vs = e.target.value;
    state.branchOverview.data = null;
    loadBranchOverviewData();
  });
  root.querySelector('[data-overview-retry]')?.addEventListener('click', () => loadBranchOverviewData());
  root.querySelectorAll('[data-overview-tab]').forEach((b) => b.addEventListener('click', () => {
    state.branchOverview.tab = b.dataset.overviewTab;
    state.branchOverview.query = '';
    paint();
  }));
  const qInput = root.querySelector('[data-overview-query]');
  qInput?.addEventListener('input', () => {
    state.branchOverview.query = qInput.value;
    refreshOverviewList();
  });
  root.querySelector('[data-overview-copy]')?.addEventListener('click', () => {
    const text = root.querySelector('[data-overview-prompt]')?.textContent || '';
    copyText(text, 'prompt');
  });

  bindOverviewList(root);
  enhanceSelects(root);
}

function overviewFilteredCommits() {
  const o = state.branchOverview.data;
  if (!o) return [];
  const q = (state.branchOverview.query || '').trim().toLowerCase();
  return (o.commits || []).filter((c) => {
    if (!q) return true;
    return [c.subject, c.author, c.email, c.id, ...(c.refs || []).map((r) => r.name)]
      .join(' ').toLowerCase().includes(q);
  });
}

function overviewFilteredFiles() {
  const o = state.branchOverview.data;
  if (!o) return [];
  const q = (state.branchOverview.query || '').trim().toLowerCase();
  return (o.files || []).filter((f) => !q || f.path.toLowerCase().includes(q));
}

function bindOverviewList(root = el.branchOverviewBody) {
  if (!root) return;
  const ov = state.branchOverview;
  const o = ov.data;
  const board = state.board;
  const graph = root.querySelector('[data-overview-graph]');
  if (graph && o && ov.tab === 'commits') {
    const commits = overviewFilteredCommits();
    syncGraphColumnChrome(graph, { remount: false, headers: true, measure: false });
    const labelsCol = graph.querySelector('.graph-cols [data-col="labels"], .graph-cols .labels');
    const labelsWidth = labelsCol?.getBoundingClientRect?.().width
      || parseFloat(getComputedStyle(graph).getPropertyValue('--graph-labels-w'))
      || 148;
    const activeLane = laneByIndex(state.selectedLane);
    renderLinearHistory(graph, {
      commits,
      selectedCommit: ov.selectedSha,
      currentBranch: activeLane?.branch || null,
      currentHead: activeLane?.head || null,
      refPriority: state.prefs.graphRefPriority,
      labelsWidth,
      gravatar: state.prefs.gravatar !== false,
      columns: graphColumnPrefs(),
    });
    syncGraphColumnChrome(graph, { remount: false, headers: false, measure: true });
    graph.querySelectorAll('[data-overview-commit]').forEach((row) => {
      row.addEventListener('click', () => {
        const sha = row.dataset.overviewCommit;
        closeBranchOverview({ repaint: false });
        jumpToCommitOnGraph(sha);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          row.click();
        }
      });
    });
  }

  root.querySelectorAll('[data-overview-file]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filePath = btn.dataset.overviewFile;
      const tip = o?.tipSha || o?.commits?.find((c) => c.isTip)?.id || o?.commits?.[0]?.id;
      closeBranchOverview({ repaint: false });
      if (tip) {
        state.changes = { kind: 'commit', sha: tip };
        state.filePane = { sha: tip, path: filePath, mode: 'diff' };
        state.changesPaintKey = '';
        state.changesTreePaintKey = '';
        toast('Opened at tip commit (file list is the full range vs compare)', '');
      }
      paint();
    });
  });
}

/** Re-filter commits/files without rebuilding the whole overview shell. */
function refreshOverviewList() {
  const root = el.branchOverviewBody;
  if (!root || !state.branchOverview.data) return;
  const ov = state.branchOverview;
  const o = ov.data;
  const q = (ov.query || '').trim().toLowerCase();
  const count = root.querySelector('.bo-count');
  if (ov.tab === 'files') {
    const files = overviewFilteredFiles();
    if (count) count.textContent = `${files.length} path${files.length === 1 ? '' : 's'}`;
    const host = root.querySelector('.bo-files') || root.querySelector('[data-overview-list]');
    const html = files.length
      ? files.map((f) =>
        `<button class="list-row bo-file" type="button" data-overview-file="${esc(f.path)}" title="Open at tip commit (range list is vs compare base)">
            <span class="mono path">${esc(f.path)}</span>
            <span class="stat mono"><span class="add">+${f.added}</span><span class="del">−${f.deleted}</span></span>
          </button>`).join('')
      : '';
    if (host && host.classList.contains('bo-files')) {
      host.innerHTML = html || `<p class="lede" style="padding:12px">${q ? 'No paths match.' : 'No file changes in this range.'}</p>`;
      bindOverviewList(root);
    } else {
      paint();
    }
    return;
  }
  const commits = overviewFilteredCommits();
  if (count) count.textContent = `Showing ${commits.length} of ${(o.commits || []).length}`;
  const graph = root.querySelector('[data-overview-graph]');
  if (!graph) {
    paint();
    return;
  }
  bindOverviewList(root);
}

function paintSettingsGraphPreview(root = el.settingsBody) {
  const preview = root?.querySelector('.theme-preview');
  const graph = preview?.querySelector('.graph');
  if (!graph) return;
  // Sample commits use example emails, so the preview never looks up avatars.
  const cols = graphColumnPrefs();
  const gravatar = false;
  applyGraphColumnLayout(graph, cols, { widths: layout.widths, measure: false, headers: true });
  const labelsCol = graph.querySelector('.graph-cols [data-col="labels"], .graph-cols .labels');
  const labelsWidth = labelsCol?.getBoundingClientRect?.().width
    || parseFloat(getComputedStyle(graph).getPropertyValue('--graph-labels-w'))
    || 148;
  renderGraph(preview, {
    commits: PREVIEW_COMMITS,
    selectedLane: 1,
    selectedCommit: 'a1b2c3d',
    currentBranch: 'feat/hover',
    refPriority: state.prefs.graphRefPriority,
    labelsWidth,
    gravatar,
    columns: cols,
  });
  applyGraphColumnLayout(graph, cols, { widths: layout.widths, measure: true, headers: false });
}

function bindLaneRunStrip(root) {
  const save = async (next) => {
    const normalized = normalizeLaneRunStrip(next);
    const cur = normalizeLaneRunStrip(state.prefs.laneRunStrip);
    if (JSON.stringify(normalized) === JSON.stringify(cur)) return;
    const top = el.settingsBody.scrollTop;
    await setPref({ laneRunStrip: normalized }, false);
    if (state.settings.open && state.settings.page === 'general') {
      renderSettings();
      el.settingsBody.scrollTop = top;
    }
  };
  root.querySelectorAll('[data-lane-run-strip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.laneRunStrip;
      const on = btn.getAttribute('aria-checked') !== 'true';
      save(setLaneRunStripOn(state.prefs.laneRunStrip, id, on)).catch(() => {});
    });
  });
  root.querySelector('[data-lane-run-strip-reset]')?.addEventListener('click', () => {
    save(defaultLaneRunStrip()).catch(() => {});
  });
}

function bindGraphColumns(root) {
  const save = async (next) => {
    const normalized = normalizeGraphColumns(next);
    if (graphColumnsSig(normalized) === graphColumnsSig()) return;
    lastGraphColsSig = ''; // force board header rebuild on next paint
    const top = el.settingsBody.scrollTop;
    await setPref({ graphColumns: normalized }, false);
    if (state.settings.open && state.settings.page === 'appearance') {
      renderSettings();
      el.settingsBody.scrollTop = top;
    }
  };
  root.querySelectorAll('[data-graph-col]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.getAttribute('aria-disabled') === 'true') {
        toast('Keep at least one column on', 'warn');
        return;
      }
      const id = btn.dataset.graphCol;
      const on = btn.getAttribute('aria-checked') !== 'true';
      const cur = graphColumnPrefs();
      const next = setColumnOn(cur, id, on);
      if (graphColumnsSig(next) === graphColumnsSig(cur)) {
        toast('Keep at least one column on', 'warn');
        return;
      }
      save(next).catch(() => {});
    });
  });
  root.querySelectorAll('[data-col-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const id = btn.dataset.colMove;
      const dir = Number(btn.dataset.dir) || 0;
      const cur = graphColumnPrefs();
      const next = moveColumn(cur, id, dir);
      if (graphColumnsSig(next) === graphColumnsSig(cur)) return;
      save(next).catch(() => {});
    });
  });
  root.querySelector('[data-graph-cols-reset]')?.addEventListener('click', () => {
    save(defaultGraphColumns()).catch(() => {});
  });
}

function bindGraphRefPriority(root) {
  const save = async (next) => {
    const normalized = normalizeGraphRefPriority(next);
    if (normalized.join(',') === normalizeGraphRefPriority(state.prefs.graphRefPriority).join(',')) return;
    const top = el.settingsBody.scrollTop;
    await setPref({ graphRefPriority: normalized }, false);
    if (state.settings.open && state.settings.page === 'appearance') {
      renderSettings();
      el.settingsBody.scrollTop = top;
    }
  };
  root.querySelectorAll('[data-ref-pri-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const id = btn.dataset.refPriMove;
      const dir = Number(btn.dataset.dir) || 0;
      const cur = normalizeGraphRefPriority(state.prefs.graphRefPriority);
      const next = moveGraphRefPriority(cur, id, dir);
      if (next.join(',') === cur.join(',')) return;
      save(next).catch(() => {});
    });
  });
  root.querySelector('[data-graph-ref-pri-reset]')?.addEventListener('click', () => {
    save(defaultGraphRefPriority()).catch(() => {});
  });
}

/* ---- Cleanup (docs/cleanup.md) ---- */

function cleanupKindIcon(kind) {
  if (kind === 'worktree') return 'tree-structure';
  if (kind === 'branch') return 'git-branch';
  if (kind === 'protected') return 'shield-check';
  return 'stack';
}

function cleanupKindLabel(kind) {
  if (kind === 'worktree') return 'Worktree';
  if (kind === 'branch') return 'Local tip';
  if (kind === 'protected') return 'Protected';
  return 'Lane';
}

function cleanupPlan() {
  return planCleanup(state.board);
}

async function openCleanup() {
  if (!state.board) {
    toast('Open a repository first', 'bad');
    return;
  }
  if (state.settings.open) state.settings.open = false;
  if (state.branchOverview.open) closeBranchOverview({ repaint: false });
  // Safe-tier classification needs local cherry readiness — open immediately with a loading state while checking.
  const openTab = state.store.activeId;
  const openRoot = state.board.root;
  const openSeq = boardSeq.current(openTab);
  const loadSeq = (state.cleanup.loadSeq = (state.cleanup.loadSeq || 0) + 1);
  state.cleanup = {
    open: true,
    loading: true,
    selected: new Set(),
    deleteBranchAfter: false,
    applying: false,
    progress: null,
    focusId: null,
    loadSeq,
  };
  paint();
  try {
    const board = await invoke('board.get', openRoot, {
      historyLimit: state.historyLimit || 120,
      tier: 'local',
    });
    if (!state.cleanup.open || state.cleanup.loadSeq !== loadSeq) return;
    if (state.store.activeId !== openTab || state.board?.root !== openRoot) return;
    if (board) settleBoard(openTab, openRoot, board, { expectedSeq: openSeq });
  } catch { /* toasted; fall through with current board */ }
  if (!state.cleanup.open || state.cleanup.loadSeq !== loadSeq) return;
  if (!state.board || state.store.activeId !== openTab || state.board.root !== openRoot) return;
  const plan = planCleanup(state.board);
  state.cleanup = {
    open: true,
    loading: false,
    selected: new Set(plan.safe.map((c) => c.id)),
    deleteBranchAfter: state.cleanup.deleteBranchAfter,
    applying: false,
    progress: null,
    focusId: plan.safe[0]?.id || plan.confirm[0]?.id || null,
    loadSeq,
  };
  paint();
}

function closeCleanup({ repaint = true } = {}) {
  if (state.cleanup.applying) return;
  state.cleanup.open = false;
  state.cleanup.loading = false;
  state.cleanup.progress = null;
  state.cleanup.applying = false;
  state.cleanup.loadSeq = (state.cleanup.loadSeq || 0) + 1;
  if (repaint) paint();
}

function cleanupSelectedCandidates(plan = cleanupPlan()) {
  const ids = state.cleanup.selected;
  return [...plan.safe, ...plan.confirm].filter((c) => ids.has(c.id));
}

function cleanupRowHTML(c, { selectable }) {
  const checked = state.cleanup.selected.has(c.id);
  const prog = (state.cleanup.progress || []).find((p) => p.id === c.id);
  const busy = state.cleanup.applying;
  const status = prog
    ? prog.status === 'running'
      ? '<span class="status is-run">Working…</span>'
      : prog.status === 'done'
        ? '<span class="status is-ok">Done</span>'
        : prog.status === 'failed'
          ? `<span class="status is-bad" title="${esc(prog.error || '')}">Failed</span>`
          : '<span class="status">Queued</span>'
    : c.tier === 'blocked'
      ? `<span class="status">${esc(c.reason || 'Blocked')}</span>`
      : `<span class="status">${esc(c.reason || '')}</span>`;
  const sub = c.kind === 'branch'
    ? `<small class="mono">${esc(c.branch || '')}${c.ahead ? ` · ↑${c.ahead}` : ''}${c.behind ? ` · ↓${c.behind}` : ''}</small>`
    : `<small class="mono">${esc(c.branch || c.path || '')}${c.dirty ? ` · ${c.dirty} dirty` : ''}${c.ahead ? ` · ↑${c.ahead}` : ''}</small>`;
  const box = selectable
    ? `<input type="checkbox" data-cleanup-id="${esc(c.id)}" ${checked ? 'checked' : ''} ${busy ? 'disabled' : ''} aria-label="Select ${esc(c.label)}" />`
    : '<span></span>';
  const focus = state.cleanup.focusId === c.id ? ' tabindex="0"' : ' tabindex="-1"';
  return `<div class="cleanup-row${c.tier === 'blocked' ? ' is-blocked' : ''}${busy ? ' is-busy' : ''}" role="row" data-cleanup-row="${esc(c.id)}"${focus}>
    ${box}
    <span class="kind-icon" title="${esc(cleanupKindLabel(c.kind))}">${iconHTML(cleanupKindIcon(c.kind), 'sm')}</span>
    <div class="name">${esc(c.label)}${sub}</div>
    ${status}
  </div>`;
}

function cleanupGroupHTML(title, rows, { selectable }) {
  if (!rows.length) return '';
  return `<div class="cleanup-group">
    <h2 class="cleanup-group-label">${esc(title)} · ${rows.length}</h2>
    <div class="cleanup-list" role="list">${rows.map((c) => cleanupRowHTML(c, { selectable })).join('')}</div>
  </div>`;
}

function renderCleanup() {
  const root = el.cleanupBody;
  if (!root) return;
  const board = state.board;
  if (!board) {
    root.innerHTML = `<div class="cleanup-title-row"><div><h1>Cleanup</h1><p class="lede">Open a repository first.</p></div></div>`;
    return;
  }
  if (state.cleanup.loading) {
    root.innerHTML = `
      <div class="cleanup-title-row">
        <div>
          <h1>Cleanup</h1>
          <p class="lede">Remove finished lanes and local tips. Remote delete stays out of this pass.</p>
        </div>
      </div>
      <div class="cleanup-actions">
        <button class="btn primary" type="button" disabled>Apply</button>
        <span class="hint sheet-checking"><i class="btn-spin" aria-hidden="true"></i>Checking branches and worktrees…</span>
      </div>
      <div class="cleanup-group" aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w80"></div></div>
      </div>`;
    return;
  }
  const plan = cleanupPlan();
  const selected = cleanupSelectedCandidates(plan);
  const confirmN = selected.filter((c) => c.tier === 'confirm').length;
  const empty = !plan.safe.length && !plan.confirm.length;
  const busy = state.cleanup.applying;
  const body = empty
    ? `<div class="cleanup-empty"><p>Nothing to clean up. Protected and current tips stay.</p></div>`
    : [
      cleanupGroupHTML('Safe to clear', plan.safe, { selectable: true }),
      cleanupGroupHTML('Needs confirm', plan.confirm, { selectable: true }),
      cleanupGroupHTML('Blocked', plan.blocked, { selectable: false }),
    ].join('');

  root.innerHTML = `
    <div class="cleanup-title-row">
      <div>
        <h1>Cleanup</h1>
        <p class="lede">Remove finished lanes and local tips. Remote delete stays out of this pass.</p>
      </div>
    </div>
    <div class="cleanup-opts">
      <label class="check"><input type="checkbox" data-cleanup-delete-branch ${state.cleanup.deleteBranchAfter ? 'checked' : ''} ${busy ? 'disabled' : ''} /> Also delete local branch after remove</label>
    </div>
    <div class="cleanup-actions">
      <button class="btn primary" type="button" data-cleanup-apply ${busy || !selected.length ? 'disabled' : ''}>${busy ? 'Applying…' : `Apply${selected.length ? ` · ${selected.length}` : ''}`}</button>
      <span class="hint">${confirmN ? `${confirmN} need confirmation` : selected.length ? 'Safe selection' : empty ? '' : 'Nothing selected'}</span>
    </div>
    ${body}`;

  root.querySelector('[data-cleanup-delete-branch]')?.addEventListener('change', (e) => {
    state.cleanup.deleteBranchAfter = Boolean(e.target.checked);
  });
  root.querySelectorAll('[data-cleanup-id]').forEach((input) => {
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('change', () => {
      if (busy) return;
      const id = input.dataset.cleanupId;
      if (input.checked) state.cleanup.selected.add(id);
      else state.cleanup.selected.delete(id);
      state.cleanup.focusId = id;
      renderCleanup();
    });
  });
  root.querySelectorAll('[data-cleanup-row]').forEach((row) => {
    const id = row.dataset.cleanupRow;
    row.addEventListener('click', (e) => {
      if (busy || e.target.closest('input')) return;
      const input = row.querySelector('[data-cleanup-id]');
      if (!input || input.disabled) {
        state.cleanup.focusId = id;
        return;
      }
      input.checked = !input.checked;
      if (input.checked) state.cleanup.selected.add(id);
      else state.cleanup.selected.delete(id);
      state.cleanup.focusId = id;
      renderCleanup();
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        row.click();
      }
    });
  });
  root.querySelector('[data-cleanup-apply]')?.addEventListener('click', () => startCleanupApply());
}

function openCleanupConfirm(selectedConfirm, onOk) {
  const risks = selectedConfirm.flatMap((c) => {
    if (c.kind === 'branch') {
      return [`Force-delete ${c.branch} (${c.ahead || 0} ahead of ${state.board?.teamBranch || 'team'})`];
    }
    return laneRemoveRisks({
      ...c,
      name: c.label || c.branch,
      dirty: c.dirty || 0,
      readiness: c.readiness,
      ahead: c.ahead || 0,
      running: c.running,
    });
  });
  const unique = [...new Set(risks)];
  const riskList = unique.map((r) => `
    <div class="list-row compact">
      ${iconHTML('warning-circle')}
      <div class="name">${esc(r)}</div>
    </div>`).join('');
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="cleanup-confirm-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Needs confirm</div>
      <h1 id="cleanup-confirm-title">Clear ${selectedConfirm.length} item${selectedConfirm.length === 1 ? '' : 's'}?</h1>
      <p>Force path uses the same risk as Remove anyway. Dirty worktrees get a private snapshot so ⌘Z can restore them.</p>
      <div class="list">${riskList}</div>
      <label class="check"><input type="checkbox" name="confirm" /> I get it. Continue</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit" disabled>Apply selection</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const confirm = form.querySelector('[name=confirm]');
  confirm?.addEventListener('change', () => { submit.disabled = !confirm.checked; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!confirm?.checked) return;
    closeSheet();
    onOk();
  });
}

async function startCleanupApply() {
  if (state.cleanup.applying || !state.board) return;
  const plan = cleanupPlan();
  const selected = cleanupSelectedCandidates(plan);
  if (!selected.length) return;
  const needsConfirm = selected.filter((c) => c.tier === 'confirm');
  const run = () => applyCleanupSelection(selected);
  if (needsConfirm.length) openCleanupConfirm(needsConfirm, run);
  else run();
}

async function applyCleanupSelection(selected, { deleteBranchAfter = state.cleanup.deleteBranchAfter } = {}) {
  const tabId = beginOp('cleanup');
  if (!tabId) { toast('Wait for the current operation to finish'); return; }
  const root = state.board?.root;
  const steps = orderCleanupActions(selected, { deleteBranchAfter });
  const byId = new Map(selected.map((c) => [c.id, c]));
  state.cleanup.applying = true;
  state.cleanup.progress = selected.map((c) => ({ id: c.id, label: c.label, status: 'pending' }));
  paint();

  try {
    await drainWipBeforeOp(tabId);
    let removed = 0;
    let deleted = 0;
    const failures = [];
    let board = state.board;

    const setProg = (id, status, error) => {
      const row = state.cleanup.progress?.find((p) => p.id === id);
      if (!row) return;
      row.status = status;
      if (error) row.error = error;
      renderCleanup();
    };

    for (const step of steps) {
      const cand = byId.get(step.candidateId);
      if (!cand) continue;
      setProg(step.candidateId, 'running');
      try {
        if (step.type === 'remove') {
          const live = resolveCleanupCandidate(board, cand);
          if (!live) {
            setProg(step.candidateId, 'done');
            continue;
          }
          if (live.running) {
            await invoke('lane.down', ...pin(live.laneIndex)).catch(() => {});
          }
          const snap = live.dirty ? await api.invoke('undo.snapshot', ...pin(live.laneIndex)).catch(() => null) : null;
          board = await invoke('lane.remove', ...pin(live.laneIndex, step.force ? { force: true } : {}));
          settleBoard(tabId, root, board, { selectLane: 0 });
          const undoable = Boolean(live.branch || live.path) && (!live.dirty || Boolean(snap));
          if (undoable && live.path) {
            pushUndo(`remove lane ${live.label || live.branch}`, tabId, () => invoke('undo.restoreLane', ...pin({
              path: live.path, sha: snap?.sha,
            })), { selectLane: live.laneIndex });
          }
          removed += 1;
          setProg(step.candidateId, 'done');
        } else if (step.type === 'deleteBranch') {
          // Re-resolve by branch name after removes (indexes / hasLane shift).
          const tip = (board.branches || []).find((b) => !b.remote && b.name === step.branch);
          if (!tip) {
            if (step.afterRemove) setProg(step.candidateId, 'done');
            else {
              failures.push(`${step.branch}: already gone`);
              setProg(step.candidateId, 'failed', 'Already gone');
            }
            continue;
          }
          if (tip.hasLane) {
            failures.push(`${step.branch}: still checked out`);
            setProg(step.candidateId, 'failed', 'Still checked out');
            continue;
          }
          const head = tip.head;
          board = await invoke('branch.delete', ...pin(step.branch, { force: Boolean(step.force) }));
          settleBoard(tabId, root, board);
          if (head) {
            pushUndo(`delete ${step.branch}`, tabId, () => invoke('undo.restoreBranch', ...pin(step.branch, head)));
          }
          deleted += 1;
          setProg(step.candidateId, 'done');
        }
      } catch (e) {
        const msg = (e?.message || String(e)).replace(/^Error invoking remote method [^:]+:\s*/, '');
        failures.push(`${cand.label || step.branch || step.path}: ${msg}`);
        setProg(step.candidateId, 'failed', msg);
      }
    }

    state.cleanup.applying = false;
    // Clear progress so Failed rows do not stay checked with Apply re-armed.
    state.cleanup.progress = null;
    const next = planCleanup(state.board);
    // Re-select remaining safe only when nothing failed; otherwise leave selection empty.
    state.cleanup.selected = failures.length
      ? new Set()
      : new Set(next.safe.map((c) => c.id));
    paint();

    const bits = [];
    if (removed) bits.push(`${removed} removed`);
    if (deleted) bits.push(`${deleted} branch${deleted === 1 ? '' : 'es'} deleted`);
    if (failures.length) bits.push(`${failures.length} failed`);
    const summary = bits.length ? bits.join(' · ') : 'Nothing changed';
    toast(failures.length ? `${summary}. ${failures[0]}` : summary, failures.length ? 'bad' : 'ok');

    if (!next.safe.length && !next.confirm.length && !failures.length) {
      closeCleanup();
    }
  } finally {
    state.cleanup.applying = false;
    endOp(tabId, 'cleanup');
  }
}

function openSettings(page = state.settings.page, opts = {}) {
  // Graph columns live on Appearance now; keep old ids working for links and the palette.
  const scrollTo = page === 'graph' ? '[data-graph-columns]' : null;
  if (page === 'graph') page = 'appearance';
  if (page === 'team') page = 'vault';
  activeTabEditCancel?.();
  if (state.branchOverview.open) closeBranchOverview({ repaint: false });
  if (state.cleanup.open) closeCleanup({ repaint: false });
  if (page !== 'statistics') resetStatsCombine();
  state.settings.open = true;
  state.settings.page = page;
  if (page === 'repositories' || page === 'lane' || page === 'resources' || page === 'secrets') seedActiveRepoBoard();
  paint();
  renderSettings();
  if (scrollTo) el.settingsBody.querySelector(scrollTo)?.scrollIntoView({ block: 'start' });
  loadTeam(); // the sidebar's account row and Personal group follow the account
  loadProjectGaps();
  if (page === 'accounts') { loadIdentity(); loadAccounts(); }
  if (page === 'account') loadDevices();
  if (page === 'secrets') loadSecrets({ focusMissing: Boolean(opts?.focusMissing) });
  if (page === 'repositories') loadRepos();
  if (page === 'lane') loadLane();
  if (page === 'resources') {
    loadResourcesUsage();
    syncResourcesPolling();
  } else {
    stopResourcesPolling();
  }
  if (page === 'agents') loadAgents();
  if (page === 'statistics') loadStats();
  if (page === 'setup') loadSetup(state.settings.setupRoot || state.board?.root);
}

function closeSettings() {
  state.settings.open = false;
  resetStatsCombine();
  stopResourcesPolling();
  paint();
  if (state.prefs.showLaneResources && state.board?.root) {
    loadBoardUsage(state.board.root, { force: true });
  }
}

/** Eight boxes drawn over one real input, so paste and one-time-code autofill still work. */
function otpCells(code = '') {
  return `<span class="team-otp-cells" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => `<i>${esc(code[i] || '')}</i>`).join('')}</span>`;
}

function paintOtp(input) {
  const v = input.value;
  const focused = document.activeElement === input;
  input.parentElement.querySelectorAll('.team-otp-cells i').forEach((c, i) => {
    c.textContent = v[i] || '';
    c.classList.toggle('on', focused && i === Math.min(v.length, 7));
  });
}

/** Project picker heading the Project group: the open tab first, then the rest. */
function settingsProjectPickerHTML() {
  const tabs = state.store.tabs;
  if (!tabs.length) return '<div class="heading nav-group">Project</div><div class="settings-project empty">No project open</div>';
  const cur = state.store.activeId;
  const sorted = [...tabs].sort((a, b) => (b.id === cur) - (a.id === cur));
  return `<div class="settings-project nav-group"><select class="select" data-settings-project data-menu-class="project-menu" aria-label="Project">${sorted.map((t, i) =>
    `<option value="${esc(t.id)}"${t.id === cur ? ' selected' : ''}${i === 0 && sorted.length > 1 ? ' data-sep="after"' : ''}>${esc(t.title)}</option>`).join('')}</select></div>`;
}

/** What each open project still needs in its settings, shown in the project picker. */
const projectGaps = new Map();
function projectGapHint(tabId) {
  const g = projectGaps.get(tabId);
  if (!g) return null;
  if (g.missing) return { text: `${g.missing} secret${g.missing === 1 ? '' : 's'} missing`, tone: 'bad' };
  if (!g.hasRecipe) return { text: 'No lane recipe', tone: 'warn' };
  return null;
}
async function loadProjectGaps() {
  if (!api) return;
  const before = state.store.tabs.map((t) => JSON.stringify(projectGapHint(t.id))).join();
  await Promise.all(state.store.tabs.map(async (t) => {
    try { projectGaps.set(t.id, await api.invoke('secrets.gaps', t.repos?.length ? t.repos : [t.path])); } catch { projectGaps.delete(t.id); }
  }));
  const after = state.store.tabs.map((t) => JSON.stringify(projectGapHint(t.id))).join();
  // Skip while the picker is open so the menu doesn't close under the pointer.
  if (before !== after && state.settings.open && !document.querySelector('.pl-select-menu')) renderSettingsNav();
}

/** The Plenum account, pinned under the sidebar list. */
function settingsAccountRowHTML(page) {
  const st = state.team.status;
  const on = page === 'account' ? ' active' : '';
  const cur = page === 'account' ? ' aria-current="page"' : '';
  if (!st) return `<button class="navitem account-row${on}" type="button" data-account-row${cur}>${iconHTML('user')}<span class="account-who">Account<small>Checking…</small></span></button>`;
  if (!st.signedIn) {
    return `<button class="navitem account-row${on}" type="button" data-account-row${cur}>${iconHTML('user')}<span class="account-who">Sign in<small>Your Macs and git conventions</small></span></button>`;
  }
  // Same face, name and plan as the footer account button and its menu.
  const sub = st.offline ? 'Offline'
    : st.phase === 'loading' ? 'Checking…'
      : teamNeedsAttention(st) ? 'Vault &amp; skills not loaded'
        : st.active ? 'Pro' : 'Free';
  return `<button class="navitem account-row${on}" type="button" data-account-row${cur} title="${esc(st.email || '')}">${accountAvatarHTML(st, 20)}<span class="account-who">${esc(accountDisplayName(st.email || ''))}<small>${sub}</small></span></button>`;
}

async function pickSettingsProject(id) {
  if (id && id !== state.store.activeId) await selectTab(id); // selecting the active tab would close Settings
  if (state.settings.open && !PROJECT_PAGES.has(state.settings.page)) openSettings('repositories');
}

function renderSettingsNav() {
  closeSelectMenus();
  const { page } = state.settings;
  const lit = page === 'setup' ? 'lane' : page; // Lane setup wizard lives under Lane recipe
  const navItem = ([id, ic, label]) =>
    `<button class="navitem${id === lit ? ' active' : ''}" type="button" data-page="${id}"${id === lit ? ' aria-current="page"' : ''}>${iconHTML(ic)}${label}</button>`;
  const groups = SETTINGS_GROUPS
    .filter((g) => g.id !== 'personal' || state.team.status?.signedIn)
    .map((g) => (g.id === 'personal' && !teamLoaded() ? { ...g, items: g.items.filter(([id]) => !TEAM_PAGES.has(id)) } : g));
  el.settingsNav.innerHTML = `<div class="settings-nav-list"><button class="navitem back" type="button" data-board>${iconHTML('caret-right')}Board<kbd>esc</kbd></button>
    ${groups.map((g, i) => `${g.id === 'project' ? settingsProjectPickerHTML() : `<div class="heading${i ? ' nav-group' : ''}">${g.label}</div>`}${g.items.map(navItem).join('')}`).join('')}</div>
    <div class="settings-account">${settingsAccountRowHTML(page)}</div>${panelFootHTML('settings', { account: false })}`;
  const picker = el.settingsNav.querySelector('[data-settings-project]');
  if (picker) {
    // Same icon as the tab: repo favicon, or the preset picked with Set Icon…
    picker.plGlyph = (opt) => {
      const t = state.store.tabs.find((x) => x.id === opt.value);
      return t ? tabGlyph(t) : null;
    };
    picker.plHint = (opt) => projectGapHint(opt.value);
  }
  dropBrokenAvatars(el.settingsNav);
  enhanceSelects(el.settingsNav);
  bindUpdateAct(el.settingsNav);
  el.settingsNav.querySelector('[data-board]').addEventListener('click', closeSettings);
  el.settingsNav.querySelector('[data-feedback]')?.addEventListener('click', () => openFeedbackSheet());
  el.settingsNav.querySelector('[data-settings]')?.addEventListener('click', closeSettings);
  el.settingsNav.querySelector('[data-account-row]')?.addEventListener('click', () => {
    if (state.team.status?.signedIn) openSettings('account');
    else openTeam();
  });
  el.settingsNav.querySelector('[data-settings-project]')?.addEventListener('change', (e) => pickSettingsProject(e.target.value));
  el.settingsNav.querySelectorAll('[data-page]').forEach((b) =>
    b.addEventListener('click', () => openSettings(b.dataset.page)));
  layout.remountRails();
}

function renderSettings() {
  // Vault and Skills are only in the sidebar while loaded; after sign-out, land on Account instead.
  if (TEAM_PAGES.has(state.settings.page) && state.team.status && !teamLoaded()) state.settings.page = 'account';
  if (state.settings.page === 'conventions' && state.team.status && !state.team.status.signedIn) state.settings.page = 'account';
  const { page } = state.settings;
  closeSelectMenus();
  el.settingsBody.className = `settings-body${page === 'setup' ? ' setup' : page === 'lane' ? ' setup lane' : page === 'resources' ? ' resources' : ''}`;
  el.settingsBody.innerHTML = (SETTINGS_PAGES[page] || SETTINGS_PAGES.general)();
  enhanceSelects(el.settingsBody);
  if (page === 'appearance') {
    paintSettingsGraphPreview(el.settingsBody);
    bindGraphColumns(el.settingsBody);
    bindGraphRefPriority(el.settingsBody);
  }
  if (page === 'accounts') { bindIdentity(el.settingsBody); bindAccounts(el.settingsBody); }
  if (page === 'secrets') bindSecrets(el.settingsBody);
  if (TEAM_PAGES.has(page) || page === 'account') bindTeam(el.settingsBody);
  if (page === 'conventions') bindConventions(el.settingsBody);
  if (page === 'repositories') bindRepos(el.settingsBody);
  if (page === 'lane') bindLane(el.settingsBody);
  if (page === 'resources') bindResources(el.settingsBody);
  if (page === 'agents' && state.agents) bindAgents(el.settingsBody);
  if (page === 'statistics') bindStats(el.settingsBody);
  if (page === 'setup') bindSetup(el.settingsBody);
  if (page === 'general') {
    bindLaneRunStrip(el.settingsBody);
  }
  bindPrefs(el.settingsBody);
  bindUpdateAct(el.settingsBody);
  el.settingsBody.querySelectorAll('[data-page-link]').forEach((b) =>
    b.addEventListener('click', () => openSettings(b.dataset.pageLink)));
  renderSettingsNav();
}

/**
 * After a tab switch while Settings is open, keep the page in sync with the active tab.
 * Call optimistically as soon as activeId (and warm board) update; pass afterSelect:true
 * once main’s active path is updated so identity/repo fetches hit the right checkout.
 */
function syncSettingsAfterTabSwitch({ afterSelect = true } = {}) {
  if (!state.settings.open) return;
  const { page } = state.settings;
  if (page === 'setup') {
    const setupTabId = state.settings.setupTabId;
    if (!activeTab() || (setupTabId && state.store.activeId !== setupTabId)) {
      state.settings.setupRoot = null;
      state.settings.setupTabId = null;
      openSettings('lane');
      toast('Lane setup closed. Switched repository.');
      return;
    }
  }
  if (page === 'accounts') {
    renderSettings();
    if (afterSelect) { loadIdentity(); loadAccounts(); }
    return;
  }
  if (page === 'secrets') {
    seedActiveRepoBoard();
    renderSettings();
    if (afterSelect) loadSecrets();
    return;
  }
  if (page === 'repositories') {
    seedActiveRepoBoard();
    renderSettings();
    if (afterSelect) loadRepos();
    return;
  }
  if (page === 'lane') {
    seedActiveRepoBoard();
    renderSettings();
    if (afterSelect) loadLane();
    return;
  }
  if (page === 'resources') {
    seedActiveRepoBoard();
    renderSettings();
    if (afterSelect) {
      loadResourcesUsage();
      syncResourcesPolling();
    }
    return;
  }
  if (page === 'statistics') { renderSettings(); if (afterSelect) loadStats(); return; }
  renderSettings(); // other pages don't follow the tab, but the sidebar's project picker does
}

/* Palette */
function paletteCommands() {
  const lane = laneByIndex(state.selectedLane);
  const cmds = [
    { id: 'new-tab', label: 'New Tab', run: openNewTab, match: ['recent', 'clone'] },
    { id: 'open', label: 'Open Repository…', run: openRepo },
    { id: 'quickstart', label: 'Quick start: set up a lane', run: openQuickStart },
    { id: 'share', label: 'Share Plenum: copy a link for a friend', run: shareLink, match: ['friend', 'colleague', 'recommend'] },
    { id: 'invite', label: 'Invite someone to Plenum', run: copyAccountInvite, when: !!state.team.status?.signedIn, match: ['invite', 'invitation'] },
    { id: 'feedback', label: 'Feedback…', run: () => { closePalette(); openFeedbackSheet(); }, match: ['tell me', 'report', 'feedback'] },
    { id: 'settings', label: 'Settings…', run: () => openSettings() },
    { id: 'lane-settings', label: 'Lane: edit lane.yaml…', run: () => openSettings('lane'), when: !!state.board, match: ['manifest', 'lane.yaml', 'run command', 'ports'] },
    { id: 'secrets-settings', label: 'Secrets: manage repo env secrets…', run: () => openSettings('secrets'), when: !!state.board, match: ['secrets', 'env', 'env.from', 'keys', 'credentials'] },
    { id: 'resources', label: 'Resources: memory, CPU, uptime', run: () => openSettings('resources'), when: !!state.board, match: ['usage', 'memory', 'cpu', 'uptime', 'budget'] },
    { id: 'graph-cols', label: 'Graph columns…', run: () => openSettings('graph'), match: ['columns', 'sha', 'author', 'hide', 'reorder'] },
    { id: 'account', label: state.team.status?.signedIn ? 'Account…' : 'Sign in…', run: openTeam, match: ['account', 'login', 'sign in', 'sign out', 'vault', 'skills'] },
    { id: 'conventions', label: 'Conventions…', run: () => openSettings('conventions'), when: Boolean(state.team.status?.signedIn), match: ['conventions', 'branch names', 'commit style', 'trailers', 'co-authored-by', 'ai co-author', 'merge mode', 'new lane', 'lanes', 'worktree'] },
    { id: 'vault', label: 'Vault…', run: () => openSettings('vault'), when: teamLoaded(), match: ['vault', 'synced secrets', 'recovery key'] },
    { id: 'skills', label: 'Skills…', run: () => openSettings('skills'), when: teamLoaded(), match: ['skills', 'agent skills'] },
    { id: 'privacy', label: 'Privacy…', run: () => openSettings('privacy'), match: ['gravatar', 'feedback', 'avatars'] },
    { id: 'stats', label: 'Statistics: commits, authors, agents', run: () => openSettings('statistics'), when: !!state.board, match: ['stats', 'insights', 'contributors', 'activity'] },
    {
      id: 'overview',
      label: lane?.branch ? `Branch overview: ${lane.branch}` : 'Branch overview…',
      run: () => {
        closePalette();
        if (lane?.branch) openBranchOverview(lane.branch);
        else toast('Select a lane or right-click a branch → Overview…', 'bad');
      },
      when: !!state.board && !!lane?.branch,
      match: ['overview', 'investigate', 'compare branch', 'branch overview'],
    },
    {
      id: 'cleanup',
      label: 'Cleanup…',
      run: () => { closePalette(); openCleanup().catch(() => {}); },
      when: !!state.board,
      match: ['cleanup', 'clear', 'prune', 'delete branches', 'remove lanes'],
    },
    { id: 'new', label: 'New lane…', run: openCreateLane, when: !!state.board },
    { id: 'doctor', label: 'Lane setup…', run: () => openLaneSetup(), when: !!state.board, match: ['set up lane runner', 'runner', 'lane.yaml'] },
    { id: 'commit', label: 'Commit…', run: () => openCommitSheet(lane), when: lane && lane.dirty },
    { id: 'stash', label: 'Stash uncommitted', run: () => handleAction('stash', lane), when: lane && lane.dirty },
    { id: 'stashSheet', label: 'Pop stash…', run: () => openStashPopSheet(lane), when: !!lane, match: ['stash pop', 'apply stash', 'drop stash'] },
    { id: 'amend', label: 'Amend…', run: () => amendTip(), when: lane && !laneDetached(lane) && !boardBisecting(), match: ['amend tip'] },
    { id: 'resetTo', label: 'Reset to…', run: () => {
      const tip = lane?.head;
      if (!tip) { toast('No tip to reset to', 'bad'); return; }
      openResetSheet(tip, 'current tip');
    }, when: lane && !laneDetached(lane) && !boardBisecting(), match: ['reset soft', 'reset mixed', 'reset hard'] },
    { id: 'revertCommit', label: 'Revert commit…', run: () => {
      const tip = lane?.head;
      if (!tip) { toast('No tip to revert', 'bad'); return; }
      openRevertCommitSheet(tip, state.board?.commits?.find((c) => c.id === tip)?.subject);
    }, when: !!lane && !boardBisecting(), match: ['revert'] },
    { id: 'discardAll', label: 'Discard all…', run: () => {
      const files = lane?.dirtyFiles || [];
      if (!files.length) { toast('Nothing to discard', 'bad'); return; }
      openDiscardAllSheet(lane, files.map((f) => f.path));
    }, when: lane && lane.dirty, match: ['discard'] },
    { id: 'push', label: (() => {
      const tip = lane ? laneBranchTip(lane) : null;
      return `Push ${lane?.name || ''} to ${pushRemoteName(tip)}`.trim();
    })(), run: () => handleAction('push', lane), when: (() => {
      if (!lane || laneDivergedFromUpstream(lane) || laneDetached(lane) || boardBisecting()) return false;
      const tip = laneBranchTip(lane);
      return tip?.upstream ? (tip.upstreamAhead || 0) > 0 : Boolean(lane.unpushed);
    })() },
    { id: 'forcePush', label: `Force push ${lane?.name || ''}`.trim(), run: () => handleAction('forcePush', lane), when: lane && !lane.isPrimary && laneDivergedFromUpstream(lane), match: ['force', 'lease'] },
    { id: 'pull', label: `Pull ${lane?.name || ''}`.trim(), run: () => handleAction('pull', lane), when: !!lane && !laneDetached(lane) && !boardBisecting() },
    { id: 'editHistory', label: 'Edit history…', run: () => openEditHistorySheet(), when: lane && !lane.isPrimary && !laneDetached(lane) && !boardBisecting() },
    { id: 'clean', label: 'Clean untracked…', run: () => openCleanSheet(lane), when: !!lane },
    { id: 'pushTags', label: 'Push tags…', run: () => runGit('lane.pushTags', lane.index, 'Pushed tags', 'pushTags'), when: !!lane && !laneDetached(lane) && !boardBisecting() },
    { id: 'deleteTag', label: 'Delete tag…', run: () => {
      const tip = lane?.head;
      const tags = (state.board?.commits || [])
        .flatMap((c) => (c.refs || []).filter((r) => r.tag).map((r) => r.name));
      const uniq = [...new Set(tags)];
      if (!uniq.length) { toast('No tags on the visible graph', 'bad'); return; }
      if (uniq.length === 1) return openDeleteTagSheet(uniq[0]);
      const tipTags = (state.board?.commits?.find((c) => c.id === tip)?.refs || [])
        .filter((r) => r.tag)
        .map((r) => r.name);
      if (tipTags.length === 1) return openDeleteTagSheet(tipTags[0]);
      openDeleteTagSheet(uniq[0]);
    }, when: !!lane, match: ['delete tag', 'remove tag'] },
    { id: 'pushAll', label: 'Push all branches…', run: () => openPushAllSheet(lane), when: !!lane && !laneDetached(lane) && !boardBisecting() },
    { id: 'remotes', label: 'Remotes…', run: () => openRemotesSheet(), when: !!state.board },
    { id: 'reflog', label: 'Reflog…', run: () => openReflogSheet(lane), when: !!lane },
    { id: 'bisect', label: 'Bisect…', run: () => openBisectSheet(lane), when: lane && !lane.isPrimary },
    { id: 'submodules', label: 'Submodules…', run: () => openSubmodulesSheet(lane), when: !!lane },
    { id: 'rebase', label: 'Rebase on main', run: () => handleAction('rebase', lane), when: lane && !lane.isPrimary && lane.behind && !laneDetached(lane) && !boardBisecting() },
    { id: 'finish', label: 'Finish lane…', run: () => handleAction('finish', lane), when: lane && !lane.isPrimary && lane.ahead && !lane.dirty && !laneDetached(lane) && !boardBisecting() },
    { id: 'conflicts', label: 'Resolve conflicts…', run: () => handleAction('conflicts', lane), when: !!lane },
    { id: 'up', label: 'Start lane', run: () => handleAction('up', lane), when: lane && lane.runnable && !lane.running && (lane.prepared !== false || lane.isPrimary) && !laneDetached(lane) && !boardBisecting() },
    { id: 'down', label: 'Stop lane', run: () => handleAction('down', lane), when: lane && lane.running },
    { id: 'logs', label: 'Show terminal', run: () => handleAction('logs', lane), when: lane && lane.runnable && (lane.prepared !== false || lane.isPrimary) },
    { id: 'shared-up', label: 'Infrastructure: Start', run: () => { closePalette(); handleSharedAction('up'); }, when: Boolean(state.board?.shared?.configured && !state.board.shared.running && !state.board.shared.external) },
    { id: 'shared-down', label: 'Infrastructure: Stop', run: () => { closePalette(); handleSharedAction('down'); }, when: Boolean(state.board?.shared?.configured && state.board.shared.running && !state.board.shared.external) },
    { id: 'shared-restart', label: 'Infrastructure: Restart', run: () => { closePalette(); handleSharedAction('restart'); }, when: Boolean(state.board?.shared?.configured && !state.board.shared.external) },
    { id: 'shared-go', label: 'Go to Infrastructure', run: () => { closePalette(); targetInfra(); }, when: Boolean(state.board?.shared?.configured) },
    { id: 'shared-logs', label: 'Infrastructure: Show terminal', run: () => { closePalette(); openRunLog('shared'); paint(); }, when: Boolean(state.board?.shared?.configured) },
    { id: 'test', label: 'Test lane', run: () => handleAction('test', lane), when: lane && lane.runnable && (lane.prepared !== false || lane.isPrimary) },
    { id: 'openAsLane', label: 'Open as lane…', run: () => handleAction('openAsLane', lane), when: lane && !lane.isPrimary && (lane.runnable || state.board?.hasManifest) && lane.prepared === false },
    { id: 'repair', label: 'Repair lane', run: () => handleAction('repair', lane), when: lane && !lane.isPrimary && (lane.runnable || state.board?.hasManifest) && lane.prepared === false },
    { id: 'reveal', label: REVEAL_LABEL, run: () => handleAction('reveal', lane), when: !!lane },
    { id: 'editor', label: `Open in ${editorName()}`, run: () => handleAction('editor', lane), when: !!lane },
    { id: 'terminal', label: 'Open in terminal', run: () => invoke('os.openTerminal', lane.path).catch(() => {}), when: !!lane },
    { id: 'warm', label: 'Tab warm time…', run: openWarmSheet },
    { id: 'refresh', label: 'Refresh board', run: () => refresh({ loud: true }), when: !!state.board },
  ];
  if (state.board) {
    for (const l of state.board.lanes) {
      cmds.push({ id: `lane-${l.index}`, label: `Go to ${l.name}`, run: () => { setSelectedLane(l.index, { reveal: true }); paint(); closePalette(); } });
    }
  }
  // On the New Tab only app-level commands; the rest would act on the hidden repo.
  if (state.newTabActive) return cmds.filter((c) => NEW_TAB_CMDS.has(c.id));
  return cmds.filter((c) => c.when !== false);
}

const NEW_TAB_CMDS = new Set(['new-tab', 'open', 'quickstart', 'share', 'feedback', 'settings']);

let paletteActive = 0;

function openPalette() {
  activeTabEditCancel?.();
  el.paletteLayer.hidden = false;
  el.paletteLayer.classList.add('open');
  el.paletteInput.value = '';
  paletteActive = 0;
  renderPalette('');
  el.paletteInput.focus();
}

function closePalette() {
  el.paletteLayer.hidden = true;
  el.paletteLayer.classList.remove('open');
}

function renderPalette(q) {
  const needle = q.trim().toLowerCase();
  const items = paletteCommands().filter((c) => {
    if (!needle) return true;
    if (c.label.toLowerCase().includes(needle)) return true;
    return (c.match || []).some((m) => m.toLowerCase().includes(needle) || needle.includes(m.toLowerCase()));
  });
  if (paletteActive >= items.length) paletteActive = Math.max(0, items.length - 1);
  el.paletteResults.innerHTML = items.map((c, i) =>
    `<button class="item${i === paletteActive ? ' active' : ''}" type="button" data-i="${i}">${iconHTML('command', 'sm')}<span>${esc(c.label)}</span></button>`).join('') || '<div class="empty">No matches</div>';
  el.paletteResults._items = items;
  el.paletteResults.querySelectorAll('[data-i]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = items[Number(btn.dataset.i)];
      closePalette();
      item?.run();
    });
  });
}

el.paletteInput.addEventListener('input', () => { paletteActive = 0; renderPalette(el.paletteInput.value); });
el.paletteInput.addEventListener('keydown', (e) => {
  const items = el.paletteResults._items || [];
  if (e.key === 'Escape') { closePalette(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); paletteActive = Math.min(items.length - 1, paletteActive + 1); renderPalette(el.paletteInput.value); }
  if (e.key === 'ArrowUp') { e.preventDefault(); paletteActive = Math.max(0, paletteActive - 1); renderPalette(el.paletteInput.value); }
  if (e.key === 'Enter') {
    // Swallow the key: a sheet opened by the command autofocuses before the default action runs (#78).
    e.preventDefault();
    closePalette();
    items[paletteActive]?.run();
  }
});
el.paletteLayer.addEventListener('click', (e) => {
  if (e.target === el.paletteLayer) closePalette();
});
document.querySelectorAll('[data-palette-open]').forEach((b) => b.addEventListener('click', openPalette));

// Truncated ref pill → overlay a full-width copy at once (native title waits ~1s).
// pointer-events:none, so clicks and right-clicks still land on the real pill.
let refPeek = null;
const dropRefPeek = () => { refPeek?.remove(); refPeek = null; };
document.addEventListener('mouseover', (e) => {
  const pill = e.target.closest?.('.ref:not(.overflow)');
  if (refPeek?._src === pill) return;
  dropRefPeek();
  const name = pill?.querySelector('.ref-name');
  if (!name || name.scrollWidth <= name.clientWidth) return;
  const r = pill.getBoundingClientRect();
  refPeek = pill.cloneNode(true);
  refPeek._src = pill;
  refPeek.removeAttribute('title');
  refPeek.classList.add('ref-peek');
  refPeek.style.top = `${r.top}px`;
  refPeek.style.height = `${r.height}px`;
  document.body.append(refPeek);
  refPeek.style.left = `${Math.max(4, Math.min(r.left, innerWidth - refPeek.offsetWidth - 4))}px`;
});
addEventListener('scroll', dropRefPeek, true);
addEventListener('blur', dropRefPeek);
document.documentElement.addEventListener('mouseleave', dropRefPeek);

document.addEventListener('keydown', (e) => {
  // The lane terminal owns plain and Ctrl keys (Ctrl-C, Ctrl-K, Esc…); ⌘ shortcuts stay with the app.
  if (!e.metaKey && e.target?.closest?.('.run-term')) return;
  if ((e.metaKey || e.ctrlKey) && (e.key === 'p' || e.key === 'k')) {
    e.preventDefault();
    if (el.paletteLayer.hidden) openPalette();
    else closePalette();
  }
  if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault();
    openSettings();
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
    e.preventDefault();
    openNewTab();
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w' && state.newTabActive) {
    e.preventDefault();
    closeNewTab();
  }
  if (e.key === 'Escape') {
    if (document.getElementById('feedback-pick-layer')) {
      stopFeedbackPick();
      openFeedbackSheet({
        comment: feedbackDraft.comment,
        target: feedbackDraft.target,
        includeScreenshot: feedbackDraft.includeScreenshot !== false,
      });
      return;
    }
    if (activeTabEditCancel) {
      activeTabEditCancel();
      return;
    }
    if (document.getElementById('push-choice')) {
      closePushChoice();
      return;
    }
    if (!el.paletteLayer.hidden) closePalette();
    else if (el.sheetLayer.classList.contains('open')) {
      if (el.sheetLayer.querySelector('form[data-sending="1"]')) return;
      closeSheet();
    }
    else if (state.cleanup.open) closeCleanup();
    else if (state.branchOverview.open) closeBranchOverview();
    else if (state.settings.open) {
      if (state.settings.page === 'statistics' && statsView.combining) cancelStatsCombine();
      else if (state.settings.page === 'secrets' && (state.secrets.editingKey != null || state.secrets.renamingKey != null)) {
        el.settingsBody.querySelector('[data-secret-cancel]')?.click();
      }
      else if (state.settings.page === 'setup') openSettings('lane');
      else closeSettings();
    }
    else if (state.filePane) {
      clearFileStage();
      state.changesPaintKey = '';
      state.changesTreePaintKey = '';
      paintChanges();
    }
    else if (state.changes) { closeChanges(); paint(); }
    else if (state.runLog) { closeRunLog(); paint(); }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 's' && state.settings.open && state.settings.page === 'lane') {
    e.preventDefault();
    el.settingsBody.querySelector('[data-lane-save]')?.click();
  }
});

async function openRepo() {
  if (!api) { toast('Open a repository in the Plenum desktop app.'); return; }
  const path = await invoke('os.pickFolder');
  if (path) return openRepoPath(path);
}

const GH_HINTS = {
  missing: 'Install the GitHub CLI (gh) to pick from your GitHub repositories here.',
  auth: 'Run gh auth login to pick from your GitHub repositories here.',
  failed: 'Couldn’t reach GitHub. Paste a URL instead.',
};

function openCloneSheet() {
  if (!api) { toast('Clone a repository in the Plenum desktop app.'); return; }
  let proto = state.prefs.cloneProtocol === 'ssh' ? 'ssh' : 'https';
  const skeleton = '<div class="gh-row sk-row" aria-hidden="true"><span></span></div>'.repeat(5);
  openSheet(`
    <form class="modal clone-modal" role="dialog" aria-labelledby="clone-title">
      <h1 id="clone-title">Clone a repository</h1>
      <div class="gh-pick" data-gh>
        <div class="gh-pick-head">
          ${iconHTML('github-logo', 'sm')}
          <input type="search" name="q" placeholder="Filter your GitHub repositories" aria-label="Filter your GitHub repositories" autocomplete="off" spellcheck="false" autofocus />
          <div class="file-pane-modes gh-proto" role="group" aria-label="Clone over">
            ${['https', 'ssh'].map((p) => `<button type="button" class="file-mode-btn${proto === p ? ' on' : ''}" data-proto="${p}" aria-pressed="${proto === p}">${p.toUpperCase()}</button>`).join('')}
          </div>
        </div>
        <div class="list gh-list" data-gh-list aria-busy="true">${skeleton}</div>
      </div>
      <p class="gh-hint" data-gh-hint hidden></p>
      <label class="field">URL<input name="url" required placeholder="https://github.com/org/repo.git" spellcheck="false" /></label>
      <div class="field">
        <label for="clone-dir">Clone to</label>
        <div class="clone-dir-row">
          <input id="clone-dir" name="dir" required placeholder="~/Dev/repo" spellcheck="false" />
          <button class="btn" type="button" data-pick-dir>Choose…</button>
        </div>
      </div>
      <details class="clone-options">
        <summary>Options</summary>
        <label class="field">Branch<input name="branch" placeholder="Remote default" /></label>
        <label class="field">Depth<input name="depth" type="number" min="0" placeholder="0 = full history" /></label>
        <label class="field">Remote name<input name="origin" placeholder="origin" /></label>
      </details>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Clone</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const $ = (sel) => form.querySelector(sel);
  const urlIn = $('[name=url]');
  const dirIn = $('[name=dir]');
  const qIn = $('[name=q]');
  const listEl = $('[data-gh-list]');
  // Settings path, then where the last clone went, then next to the repos already open.
  let parent = state.prefs.cloneDefaultPath || state.prefs.lastCloneDir || parentDir(state.store.tabs[0]?.path) || '';
  let dirTouched = false;
  let repos = null;
  let picked = null;
  qIn.focus();

  const fillDir = () => {
    if (dirTouched) return;
    dirIn.value = cloneTarget(parent, urlIn.value);
  };
  const paintRepos = () => {
    if (!repos) return;
    const q = qIn.value.trim().toLowerCase();
    const shown = repos.filter((r) => !q || r.name.toLowerCase().includes(q));
    listEl.removeAttribute('aria-busy');
    listEl.innerHTML = shown.map((r) => `
      <button type="button" class="gh-row${picked === r ? ' on' : ''}" data-repo="${esc(r.name)}" aria-pressed="${picked === r}">
        <span class="gh-row-name">${esc(r.name)}${r.private ? '<span class="gh-row-tag">Private</span>' : ''}</span>
        ${r.description ? `<span class="gh-row-desc">${esc(r.description)}</span>` : ''}
      </button>`).join('') || `<div class="gh-empty">${repos.length ? 'No repositories match.' : 'No repositories on this account yet.'}</div>`;
  };
  const submitBtn = $('[type=submit]');
  const syncSubmit = () => {
    const name = repoNameFromUrl(urlIn.value);
    submitBtn.textContent = name ? `Clone ${name}` : 'Clone';
  };
  // Ask where the repo goes: the native picker, titled for this repo.
  const chooseParent = async () => {
    const name = repoNameFromUrl(urlIn.value);
    const dir = await invoke('os.pickFolder', {
      title: name ? `Where should ${name} be cloned?` : 'Where should the repository be cloned?',
      buttonLabel: 'Clone here',
    });
    if (!form.isConnected) return false;
    if (!dir) return false;
    // The chosen folder is the parent; the repo folder is created under it.
    parent = dir;
    dirTouched = false;
    fillDir();
    if (!dirIn.value) dirIn.value = dir;
    return true;
  };
  const pick = async (r) => {
    picked = r;
    urlIn.value = r[proto] || r.https;
    fillDir();
    syncSubmit();
    paintRepos();
    // Known parent: show the destination and let them confirm or edit it. Unknown: ask.
    if (!dirIn.value) await chooseParent();
    dirIn.focus();
    dirIn.select();
  };

  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-repo]');
    const r = row && repos?.find((x) => x.name === row.dataset.repo);
    if (r) pick(r);
  });
  qIn.addEventListener('input', paintRepos);
  qIn.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    // Enter in the filter picks the top match instead of submitting the form.
    e.preventDefault();
    const first = listEl.querySelector('[data-repo]');
    const r = first && repos?.find((x) => x.name === first.dataset.repo);
    if (r) pick(r);
  });
  form.querySelectorAll('[data-proto]').forEach((btn) => btn.addEventListener('click', () => {
    proto = btn.dataset.proto;
    form.querySelectorAll('[data-proto]').forEach((b) => {
      b.classList.toggle('on', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));
    });
    if (picked) urlIn.value = picked[proto] || picked.https;
    api.invoke('prefs.set', { cloneProtocol: proto }).then((p) => { state.prefs = p; }).catch(() => {});
  }));
  urlIn.addEventListener('input', () => {
    picked = null;
    fillDir();
    syncSubmit();
    paintRepos();
  });
  dirIn.addEventListener('input', () => { dirTouched = true; });
  $('[data-pick-dir]').addEventListener('click', chooseParent);

  api.invoke('gh.repos').then((res) => {
    if (!form.isConnected) return;
    if (res?.ok) {
      repos = res.repos;
      qIn.placeholder = `Filter ${repos.length} GitHub repositories`;
      paintRepos();
      return;
    }
    $('[data-gh]').hidden = true;
    const hint = $('[data-gh-hint]');
    hint.textContent = GH_HINTS[res?.reason] || GH_HINTS.failed;
    hint.hidden = false;
    if (document.activeElement === qIn || !form.contains(document.activeElement)) urlIn.focus();
  }).catch(() => {});

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const url = urlIn.value.trim();
    const dir = dirIn.value.trim();
    const branch = String($('[name=branch]')?.value || '').trim();
    const depth = Number($('[name=depth]')?.value || 0);
    const origin = String($('[name=origin]')?.value || '').trim() || 'origin';
    const submit = $('[type=submit]');
    submit.classList.add('busy');
    submit.disabled = true;
    form.dataset.sending = '1';
    try {
      const res = await invoke('repo.clone', { url, dir, branch, depth, origin });
      const lastCloneDir = parentDir(dir);
      if (lastCloneDir) api.invoke('prefs.set', { lastCloneDir }).then((p) => { state.prefs = p; }).catch(() => {});
      delete form.dataset.sending;
      closeSheet();
      await openRepoPath(res.path);
    } catch {
      delete form.dataset.sending;
      submit.classList.remove('busy');
      submit.disabled = false;
    }
  });
}

async function openInitSheet() {
  if (!api) { toast('Initialize a repository in the Plenum desktop app.'); return; }
  const dir = await invoke('os.pickFolder');
  if (!dir) return;
  try {
    const res = await invoke('repo.init', { dir });
    toast(`Initialized ${res.path}`, 'ok');
    await openRepoPath(res.path);
  } catch { /* toasted */ }
}

async function openReflogSheet(lane) {
  if (!lane) return;
  const tabId = state.store.activeId;
  const root = state.board?.root;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="reflog-title">
      <div class="eyebrow">${iconHTML('clock', 'sm')}Reflog</div>
      <h1 id="reflog-title">${esc(lane.name)}</h1>
      <div class="list" data-reflog-list aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w80"></div></div>
      </div>
      <div class="row-end"><button class="btn" type="button" data-close>Close</button></div>
    </form>`);
  const mySeq = sheetSeq;
  const modal = el.sheetLayer.querySelector('.modal');
  const listEl = modal.querySelector('[data-reflog-list]');
  let entries = [];
  try {
    entries = await invoke('reflog.list', ...pin(lane.index, { limit: 40 }));
  } catch (e) {
    if (mySeq !== sheetSeq || !modal?.isConnected) return;
    listEl.removeAttribute('aria-busy');
    listEl.innerHTML = `<div class="list-row compact"><div class="name">${esc(cleanIpcError(e, 'Couldn’t read reflog'))}</div></div>`;
    return;
  }
  if (mySeq !== sheetSeq || !modal?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
  listEl.removeAttribute('aria-busy');
  listEl.innerHTML = entries.map((e) => `
    <div class="list-row compact">
      <div class="name"><span class="mono">${esc(e.sha.slice(0, 7))}</span> ${esc(e.selector || '')}<small>${esc(e.subject || '')}</small></div>
      <button class="btn" type="button" data-recover="${esc(e.sha)}">Recover…</button>
      <button class="btn" type="button" data-reset-to="${esc(e.sha)}" data-subject="${esc(e.subject || '')}">Reset to…</button>
    </div>`).join('') || '<div class="list-row compact"><div class="name">Empty reflog</div></div>';
  modal.querySelectorAll('[data-recover]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = window.prompt('Recover as branch', `recover/${btn.dataset.recover.slice(0, 7)}`);
      if (!name?.trim()) return;
      modal.dataset.sending = '1';
      btn.classList.add('busy');
      btn.disabled = true;
      try {
        const board = await invoke('reflog.recover', ...pin(lane.index, { sha: btn.dataset.recover, branch: name.trim() }));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        modal.dataset.sending = '';
        closeSheet();
        if (settleBoard(tabId, root, board)) toast(`Recovered ${name.trim()}`, 'ok');
      } catch {
        if (modal.isConnected && mySeq === sheetSeq) {
          modal.dataset.sending = '';
          if (btn.isConnected) { btn.classList.remove('busy'); btn.disabled = false; }
        }
      }
    });
  });
  modal.querySelectorAll('[data-reset-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeSheet();
      openResetSheet(btn.dataset.resetTo, btn.dataset.subject || 'reflog');
    });
  });
}

function openBisectCulpritSheet(lane, out) {
  const text = String(out || '');
  const m = text.match(/\b([0-9a-f]{7,40})\b/i);
  const sha = m?.[1] || '';
  const subject = text.split('\n').find((l) => l.trim() && !/^Bisecting/i.test(l)) || text.split('\n')[0] || '';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="bisect-found-title">
      <div class="eyebrow">${iconHTML('magnifying-glass', 'sm')}Bisect</div>
      <h1 id="bisect-found-title">Bisect found a commit</h1>
      <p>${sha ? `<span class="mono">${esc(sha.slice(0, 7))}</span> · ` : ''}${esc(subject.slice(0, 160))}</p>
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Close</button>
        ${sha ? `<button class="btn" type="button" data-bisect-checkout>Check out</button>
        <button class="btn" type="button" data-bisect-branch>Create branch…</button>
        <button class="btn" type="button" data-bisect-revert>Revert commit…</button>` : ''}
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  modal.querySelector('[data-bisect-checkout]')?.addEventListener('click', () => {
    closeSheet();
    checkoutCommit(sha);
  });
  modal.querySelector('[data-bisect-branch]')?.addEventListener('click', () => {
    closeSheet();
    createBranchAtCommit(sha);
  });
  modal.querySelector('[data-bisect-revert]')?.addEventListener('click', () => {
    closeSheet();
    openRevertCommitSheet(sha, subject);
  });
}

async function openBisectSheet(lane) {
  if (!lane || lane.isPrimary) return;
  const active = boardBisecting();
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="bisect-title">
      <div class="eyebrow">${iconHTML('magnifying-glass', 'sm')}Bisect</div>
      <h1 id="bisect-title">${active ? 'Bisect in progress' : 'Find a bad commit'}</h1>
      <p>${active
        ? 'Mark the current tip Good / Bad / Skip. End bisect restores the branch tip.'
        : 'Start marks the current tip. Use Good / Bad / Skip while bisecting. End bisect restores the branch tip.'}</p>
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Close</button>
        ${active ? '' : '<button class="btn primary" type="button" data-bisect="start">Start</button>'}
        <button class="btn" type="button" data-bisect="good" ${active ? '' : 'disabled'}>Good</button>
        <button class="btn" type="button" data-bisect="bad" ${active ? '' : 'disabled'}>Bad</button>
        <button class="btn" type="button" data-bisect="skip" ${active ? '' : 'disabled'}>Skip</button>
        <button class="btn danger" type="button" data-bisect="end" ${active ? '' : 'disabled'}>End bisect</button>
      </div>
    </form>`);
  const tabId = state.store.activeId;
  const root = state.board?.root;
  const mySeq = sheetSeq;
  const modal = el.sheetLayer.querySelector('.modal');
  modal.querySelectorAll('[data-bisect]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const which = btn.dataset.bisect;
      const btns = [...modal.querySelectorAll('[data-bisect]')];
      modal.dataset.sending = '1';
      btns.forEach((b) => {
        if (b.dataset.busyDisable == null) b.dataset.busyDisable = b.disabled ? '1' : '0';
        b.disabled = true;
        if (b === btn) b.classList.add('busy');
      });
      try {
        let board;
        if (which === 'start') board = await invoke('bisect.start', ...pin(lane.index, {}));
        else if (which === 'end') board = await invoke('bisect.end', ...pin(lane.index));
        else board = await invoke('bisect.mark', ...pin(lane.index, which));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        modal.dataset.sending = '';
        settleBoard(tabId, root, board);
        const out = board?.bisectOut || '';
        if (/first '?bad'? commit/i.test(out)) {
          closeSheet();
          openBisectCulpritSheet(lane, out);
          return;
        }
        if (which === 'end') {
          closeSheet();
          toast('Ended bisect', 'ok');
          return;
        }
        if (out) toast(out.split('\n')[0], 'ok');
        else toast(`Bisect ${which}`, 'ok');
        closeSheet();
        openBisectSheet(laneByIndex(lane.index) || lane);
      } catch {
        if (modal.isConnected && mySeq === sheetSeq) modal.dataset.sending = '';
        btns.forEach((b) => {
          if (!b.isConnected) return;
          b.classList.remove('busy');
          if (b.dataset.busyDisable != null) {
            b.disabled = b.dataset.busyDisable === '1';
            delete b.dataset.busyDisable;
          }
        });
      }
    });
  });
}

async function openSubmodulesSheet(lane) {
  if (!lane) return;
  const tabId = state.store.activeId;
  const root = state.board?.root;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="sub-title">
      <div class="eyebrow">${iconHTML('tree-structure', 'sm')}Submodules</div>
      <h1 id="sub-title">${esc(lane.name)}</h1>
      <div class="list" data-sub-list aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div></div>
      </div>
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Close</button>
        <button class="btn" type="button" data-sub="init" disabled>Init</button>
        <button class="btn primary" type="button" data-sub="update" disabled>Update</button>
        <button class="btn" type="button" data-sub="sync" disabled>Sync</button>
        <button class="btn danger" type="button" data-sub="deinit" disabled>Deinit…</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const modal = el.sheetLayer.querySelector('.modal');
  const listEl = modal.querySelector('[data-sub-list]');
  const subBtns = [...modal.querySelectorAll('[data-sub]')];
  let rows = [];
  let loadErr = '';
  try {
    rows = await invoke('submodule.status', ...pin(lane.index));
  } catch (e) {
    loadErr = cleanIpcError(e, 'Couldn’t read submodules');
    rows = [];
  }
  if (mySeq !== sheetSeq || !modal?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
  listEl.removeAttribute('aria-busy');
  listEl.innerHTML = loadErr
    ? `<div class="list-row compact"><div class="name">${esc(loadErr)}</div></div>`
    : rows.length ? rows.map((r) => `
    <div class="list-row compact">
      <div class="name">${esc(r.path || r.raw || '')}<small>${r.uninitialized ? 'uninitialized' : r.dirty ? 'dirty' : esc(r.sha?.slice(0, 7) || '')}</small></div>
    </div>`).join('') : '<div class="list-row compact"><div class="name">No submodules</div></div>';
  if (rows.length && !loadErr) subBtns.forEach((b) => { b.disabled = false; });
  subBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const which = btn.dataset.sub;
      if (which === 'deinit') {
        openSheet(`
          <form class="modal" role="dialog" aria-labelledby="deinit-title">
            <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Deinit submodules</div>
            <h1 id="deinit-title">Unregister all submodules?</h1>
            <p>Removes submodule working trees from this lane. Re-init later to restore.</p>
            <label class="check"><input type="checkbox" name="ack" /> I get it. Deinit all submodules.</label>
            <div class="row-end">
              <button class="btn" type="button" data-close>Cancel</button>
              <button class="btn danger" type="submit" disabled data-deinit-submit>Deinit</button>
            </div>
          </form>`);
        const dfSeq = sheetSeq;
        const df = el.sheetLayer.querySelector('form');
        const submit = df.querySelector('[data-deinit-submit]');
        df.querySelector('[name=ack]')?.addEventListener('change', (e) => { submit.disabled = !e.target.checked; });
        df.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (!df.querySelector('[name=ack]')?.checked) return;
          df.dataset.sending = '1';
          submit.classList.add('busy');
          submit.disabled = true;
          try {
            const board = await invoke('submodule.deinit', ...pin(lane.index, { force: true }));
            if (!df.isConnected || dfSeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
            df.dataset.sending = '';
            closeSheet();
            if (settleBoard(tabId, root, board)) toast('Submodule deinit', 'ok');
          } catch {
            if (df.isConnected && dfSeq === sheetSeq) {
              df.dataset.sending = '';
              if (submit.isConnected) { submit.classList.remove('busy'); submit.disabled = false; }
            }
          }
        });
        return;
      }
      modal.dataset.sending = '1';
      subBtns.forEach((b) => { b.disabled = true; if (b === btn) b.classList.add('busy'); });
      try {
        const board = await invoke(`submodule.${which}`, ...pin(lane.index));
        if (!modal.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
        modal.dataset.sending = '';
        closeSheet();
        if (settleBoard(tabId, root, board)) toast(`Submodule ${which}`, 'ok');
      } catch {
        if (modal.isConnected && mySeq === sheetSeq) {
          modal.dataset.sending = '';
          subBtns.forEach((b) => { b.disabled = false; b.classList.remove('busy'); });
        }
      }
    });
  });
}

async function openRemotesSheet() {
  const tabId = state.store.activeId;
  const root = state.board?.root;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="remotes-title">
      <div class="eyebrow">${iconHTML('cloud', 'sm')}Remotes</div>
      <h1 id="remotes-title">Remotes</h1>
      <div class="list" data-remotes-list aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div></div>
      </div>
      <label>Add name<input name="name" placeholder="upstream" /></label>
      <label>URL<input name="url" placeholder="https://github.com/org/repo.git" /></label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Close</button>
        <button class="btn primary" type="submit" data-remote-add>Add remote</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const form = el.sheetLayer.querySelector('form');
  const listEl = form.querySelector('[data-remotes-list]');
  const addBtn = form.querySelector('[data-remote-add]');
  let remotesList = [];

  const afterRemoteChange = (label, remoteName) => {
    openSheet(`
      <form class="modal" role="dialog" aria-labelledby="remote-next-title">
        <div class="eyebrow">${iconHTML('cloud', 'sm')}Remotes</div>
        <h1 id="remote-next-title">${esc(label)}</h1>
        <p>Fetch to probe <span class="mono">${esc(remoteName)}</span> and refresh Sync counts.</p>
        <div class="row-end">
          <button class="btn" type="button" data-close>Later</button>
          <button class="btn" type="button" data-remotes-again>Remotes…</button>
          <button class="btn primary" type="button" data-fetch-now>Fetch now</button>
        </div>
      </form>`);
    const next = el.sheetLayer.querySelector('.modal');
    next.querySelector('[data-remotes-again]')?.addEventListener('click', () => {
      closeSheet();
      openRemotesSheet();
    });
    next.querySelector('[data-fetch-now]')?.addEventListener('click', async () => {
      closeSheet();
      lastFetchAt.set(state.board?.root, 0);
      await refresh({ loud: true });
      toast(`Fetched after ${remoteName}`, 'ok');
    });
  };

  const renderRows = () => {
    listEl.removeAttribute('aria-busy');
    listEl.innerHTML = remotesList.length ? remotesList.map((r) => `
      <div class="list-row compact">
        <div class="name"><span class="mono">${esc(r.name)}</span><small>${esc(r.fetchUrl || r.pushUrl || '')}</small></div>
        <button class="btn" type="button" data-remote-rename="${esc(r.name)}">Rename…</button>
        <button class="btn" type="button" data-remote-url="${esc(r.name)}">Set URL…</button>
        <button class="btn danger" type="button" data-remote-remove="${esc(r.name)}" ${r.name === 'origin' ? 'data-origin="1"' : ''}>Remove…</button>
      </div>`).join('') : '<div class="list-row compact"><div class="name">No remotes</div></div>';
    listEl.querySelectorAll('[data-remote-rename]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const from = btn.dataset.remoteRename;
        const to = window.prompt(`Rename remote ${from}`, from);
        if (!to?.trim() || to.trim() === from) return;
        form.dataset.sending = '1';
        btn.classList.add('busy');
        btn.disabled = true;
        try {
          const board = await invoke('remote.rename', ...pin({ from, to: to.trim() }));
          if (!form.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
          form.dataset.sending = '';
          settleBoard(tabId, root, board);
          await loadRemotes();
        } catch {
          if (form.isConnected && mySeq === sheetSeq) {
            form.dataset.sending = '';
            if (btn.isConnected) { btn.classList.remove('busy'); btn.disabled = false; }
          }
        }
      });
    });
    listEl.querySelectorAll('[data-remote-url]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.dataset.remoteUrl;
        const url = window.prompt(`Set URL for ${name}`, remotesList.find((r) => r.name === name)?.fetchUrl || '');
        if (!url?.trim()) return;
        form.dataset.sending = '1';
        btn.classList.add('busy');
        btn.disabled = true;
        try {
          const board = await invoke('remote.setUrl', ...pin({ name, url: url.trim() }));
          if (!form.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
          form.dataset.sending = '';
          settleBoard(tabId, root, board);
          closeSheet();
          afterRemoteChange(`Updated ${name}`, name);
        } catch {
          if (form.isConnected && mySeq === sheetSeq) {
            form.dataset.sending = '';
            if (btn.isConnected) { btn.classList.remove('busy'); btn.disabled = false; }
          }
        }
      });
    });
    listEl.querySelectorAll('[data-remote-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.remoteRemove;
        openSheet(`
          <form class="modal" role="dialog" aria-labelledby="rm-remote-title">
            <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Remove remote</div>
            <h1 id="rm-remote-title">Remove ${esc(name)}?</h1>
            <p>${name === 'origin' ? 'Origin is usually required for Push/Pull. ' : ''}This only drops the remote config — local branches stay.</p>
            <label class="check"><input type="checkbox" name="ack" /> I get it. Remove remote ${esc(name)}.</label>
            <div class="row-end">
              <button class="btn" type="button" data-close>Cancel</button>
              <button class="btn danger" type="submit" disabled data-rm-submit>Remove</button>
            </div>
          </form>`);
        const rmSeq = sheetSeq;
        const rm = el.sheetLayer.querySelector('form');
        const submit = rm.querySelector('[data-rm-submit]');
        rm.querySelector('[name=ack]')?.addEventListener('change', (e) => { submit.disabled = !e.target.checked; });
        rm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          if (!rm.querySelector('[name=ack]')?.checked) return;
          rm.dataset.sending = '1';
          submit.classList.add('busy');
          submit.disabled = true;
          try {
            const board = await invoke('remote.remove', ...pin({ name, force: true }));
            if (!rm.isConnected || rmSeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
            rm.dataset.sending = '';
            settleBoard(tabId, root, board);
            closeSheet();
            toast(`Removed ${name}`, 'ok');
            openRemotesSheet();
          } catch {
            if (rm.isConnected && rmSeq === sheetSeq) {
              rm.dataset.sending = '';
              if (submit.isConnected) { submit.classList.remove('busy'); submit.disabled = false; }
            }
          }
        });
      });
    });
  };

  const loadRemotes = async () => {
    try {
      const next = await invoke('remote.list', ...pin());
      if (mySeq !== sheetSeq || !form?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
      remotesList = next || [];
      renderRows();
    } catch (e) {
      if (mySeq !== sheetSeq || !form?.isConnected) return;
      listEl.removeAttribute('aria-busy');
      listEl.innerHTML = `<div class="list-row compact"><div class="name">${esc(cleanIpcError(e, 'Couldn’t list remotes'))}</div></div>`;
    }
  };

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = String(form.querySelector('[name=name]')?.value || '').trim();
    const url = String(form.querySelector('[name=url]')?.value || '').trim();
    if (!name || !url) return;
    form.dataset.sending = '1';
    addBtn.classList.add('busy');
    addBtn.disabled = true;
    try {
      const board = await invoke('remote.add', ...pin({ name, url }));
      if (!form.isConnected || mySeq !== sheetSeq || state.store.activeId !== tabId || state.board?.root !== root) return;
      form.dataset.sending = '';
      settleBoard(tabId, root, board);
      closeSheet();
      afterRemoteChange(`Added ${name}`, name);
    } catch {
      if (form.isConnected && mySeq === sheetSeq) {
        form.dataset.sending = '';
        if (addBtn.isConnected) { addBtn.classList.remove('busy'); addBtn.disabled = false; }
      }
    }
  });

  loadRemotes();
}

/** Remembered answer for a folder that could open two ways. */
function openAsPref(dir) {
  return state.prefs?.repoOverrides?.[dir]?.openAs || null;
}

function rememberOpenAs(dir, openAs) {
  const all = { ...(state.prefs?.repoOverrides || {}) };
  all[dir] = { ...(all[dir] || {}), openAs };
  api.invoke('prefs.set', { repoOverrides: all }).then((p) => { state.prefs = p; }).catch(() => {});
}

const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

/**
 * Open a folder: a repo opens as before; a folder of repos asks to open them
 * together as one project. The answer is remembered per folder.
 */
async function openRepoPath(path) {
  if (!api || !path) return openRepoTab(path);
  let found = null;
  try { found = await api.invoke('project.detect', path); } catch { /* fall back to opening the repo */ }
  if (!found || found.kind === 'missing') return openRepoTab(path);
  if (found.kind === 'repo') {
    const pref = openAsPref(found.path);
    if (!found.parent || pref === 'repo') return openRepoTab(found.path);
    if (pref === 'project') return openRepoPath(found.parent);
    return openProjectSheet(found);
  }
  if (found.kind === 'project') {
    const pref = openAsPref(found.path);
    if (pref === 'project') return openProjectTab(found.path);
    if (pref === 'repo' && found.root) return openRepoTab(found.path);
  }
  return openProjectSheet(found);
}

function openProjectSheet(found) {
  const where = esc(found.path);
  const eyebrow = (ic) => `<div class="eyebrow" title="${where}">${iconHTML(ic, 'sm')}Open folder · ${esc(baseName(found.path))}</div>`;
  const foot = (body) => `<div class="row-end" style="flex-wrap:wrap">${body}</div>`;
  let html = '';
  if (found.kind === 'project') {
    const name = esc(baseName(found.path));
    const notIgnored = new Set(found.unignored || []);
    const rows = found.repos.map((r) => `
      <label class="list-row compact">
        <input type="checkbox" data-member="${esc(r)}" checked ${r === found.path ? 'disabled' : ''} />
        <div class="name">${esc(baseName(r))}${r === found.path ? ' <span class="pill bare">root</span>' : ''}
          ${notIgnored.has(r) ? `<small>Not in ${name}’s .gitignore: it shows as untracked in the root.</small>` : ''}</div>
      </label>`).join('');
    html = `
      ${eyebrow('stack')}
      <h1 id="project-title">${found.root ? `${name} is a repo with ${found.repos.length - 1} repos inside` : `This folder holds ${found.repos.length} repositories`}</h1>
      <p>Open them together as one project: one tab, with every repo in it.</p>
      <div class="list">${rows}</div>
      ${foot(`<button class="btn" type="button" data-close>Cancel</button>
        ${found.root ? `<button class="btn" type="button" data-open-repo="${where}">Open ${name} only</button>` : ''}
        <button class="btn primary" type="submit">${iconHTML('stack', 'sm')}Open project</button>`)}`;
  } else if (found.kind === 'repo') {
    const name = esc(baseName(found.path));
    const proj = esc(baseName(found.parent));
    html = `
      ${eyebrow('folder-simple')}
      <h1 id="project-title">${name} is part of the ${proj} project</h1>
      <p>Open the project to see its other repos in the same tab, or open ${name} on its own.</p>
      ${foot(`<button class="btn" type="button" data-open-repo="${where}">Open ${name} only</button>
        <button class="btn primary" type="button" data-open-parent>${iconHTML('stack', 'sm')}Open ${proj} project</button>`)}`;
  } else if (found.kind === 'single') {
    const only = found.repos[0];
    html = `
      ${eyebrow('folder-simple')}
      <h1 id="project-title">One repository inside</h1>
      <p>A project needs two or more. Open <span class="mono">${esc(baseName(only))}</span> on its own.</p>
      ${foot(`<button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="button" data-open-repo="${esc(only)}">${iconHTML('folder-simple', 'sm')}Open ${esc(baseName(only))}</button>`)}`;
  } else {
    html = `
      ${eyebrow('warning-circle')}
      <h1 id="project-title">No git repositories here</h1>
      <p>Plenum looked in this folder and one level down.</p>
      ${foot(`<button class="btn" type="button" data-pick-again>Pick another folder</button>
        <button class="btn primary" type="button" data-init-here>${iconHTML('plus', 'sm')}Init repository</button>`)}`;
  }
  openSheet(`<form class="modal" role="dialog" aria-labelledby="project-title">${html}</form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  const done = (fn) => { closeSheet(); fn(); };
  modal.addEventListener('submit', (e) => {
    e.preventDefault();
    const picked = [...modal.querySelectorAll('[data-member]')].filter((c) => c.checked).map((c) => c.dataset.member);
    if (picked.filter((r) => r !== found.path).length + (found.root ? 1 : 0) < 2) {
      toast('Pick at least two repositories.', 'bad');
      return;
    }
    rememberOpenAs(found.path, 'project');
    done(() => openProjectTab(found.path, picked));
  });
  modal.querySelector('[data-open-repo]')?.addEventListener('click', (e) => {
    const target = e.currentTarget.dataset.openRepo;
    if (found.kind !== 'single') rememberOpenAs(found.path, 'repo');
    done(() => openRepoTab(target));
  });
  modal.querySelector('[data-open-parent]')?.addEventListener('click', () => {
    rememberOpenAs(found.path, 'project');
    done(() => openRepoPath(found.parent));
  });
  modal.querySelector('[data-pick-again]')?.addEventListener('click', () => done(() => openRepo()));
  modal.querySelector('[data-init-here]')?.addEventListener('click', () => done(async () => {
    try {
      const res = await invoke('repo.init', { dir: found.path });
      toast(`Initialized ${res.path}`, 'ok');
      await openRepoTab(res.path);
    } catch { /* toasted */ }
  }));
}

function openProjectTab(folder, repos) {
  return openRepoTab(folder, () => invoke('tabs.openProject', folder, repos));
}

async function openRepoTab(path, open = () => invoke('tabs.open', path)) {
  // Opening from New Tab replaces it; a failed open puts it back.
  const fromNewTab = state.newTabActive;
  state.newTab = state.newTabActive = false;
  setLoading(true, 'Opening repository…', path);
  try {
    state.settings.open = false;
    if (state.cleanup.open) closeCleanup({ repaint: false });
    if (state.branchOverview.open) closeBranchOverview({ repaint: false });
    if (state.store.activeId && state.board) snapshotWarm(state.store.activeId);
    const res = await open();
    applyStore(res.store);
    // Re-selecting an already-open tab should restore its warm chrome.
    const warm = state.warmTabs.get(res.store.activeId);
    if (warm?.board && warm.path === res.board?.root) {
      restoreViewChrome(warm);
      applyBoard(res.board || warm.board, { selectLane: warm.selectedLane });
    } else {
      resetViewChrome();
      applyBoard(res.board, { selectLane: res.board.lanes[1]?.index ?? 0 });
    }
    if (res.board?.root) {
      const id = res.store.activeId;
      triggerBackgroundFetch(id, res.board.root, nonWipSeqByTab.get(id) || 0, { checkOrigin: true, force: true });
    }
  } catch (e) {
    if (fromNewTab) state.newTab = state.newTabActive = true;
    else if (!state.board && activeTab()) {
      state.loadError = {
        message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
        path: path || activeTab()?.path || '',
      };
    }
    setLoading(false);
    paint();
  }
}

async function selectTab(id) {
  if (state.newTabActive) {
    // The New Tab stays in the strip; the repo underneath it never stopped being active.
    state.newTabActive = false;
    if (id === state.store.activeId) {
      paint();
      return;
    }
  }
  if (id === state.store.activeId) {
    if (state.cleanup.open) closeCleanup();
    else if (state.branchOverview.open) closeBranchOverview();
    else if (state.settings.open) closeSettings();
    return;
  }
  closePushChoice();
  const prevId = state.store.activeId;
  if (state.cleanup.open) closeCleanup({ repaint: false });
  if (state.branchOverview.open) closeBranchOverview({ repaint: false });
  const keepSettings = state.settings.open;
  // Cancel any prior cold-load chrome so a late timer cannot cover the new tab.
  setLoading(false);
  snapshotWarm(prevId);
  const seq = ++state.switchSeq;
  state.store = { ...state.store, activeId: id };
  state.busy = state.opsByTab.has(id);
  const warm = state.warmTabs.get(id);
  const tab = state.store.tabs.find((t) => t.id === id);
  let usedWarm = false;
  if (warm?.board) {
    usedWarm = true;
    restoreViewChrome(warm);
    if (warm.timerId) { clearInterval(warm.timerId); warm.timerId = null; }
    applyBoard(warm.board, { selectLane: warm.selectedLane, tabSwitch: true });
  } else {
    // Cold tab: soft load state keeps previous DOM gently dimmed for the grace window
    // so fast local loads swap in cleanly without flashing the fullscreen canvas.
    resetViewChrome({ preserveDom: el.loading.hidden });
    state.board = null;
    setLoading(true, 'Opening repository…', tab?.path || '', { soft: true });
    paintTabs();
  }
  // Optimistic: Settings body follows the tab strip immediately (don’t wait on cold board.get).
  if (keepSettings) syncSettingsAfterTabSwitch({ afterSelect: false });
  try {
    const selectPromise = invoke('tabs.select', id);
    let res = null;
    if (!usedWarm) {
      const knownRoot = tab?.path;
      const boardPromise = knownRoot
        ? api.invoke('board.get', knownRoot, { historyLimit: state.historyLimit || 120, tier: 'local' })
            .then((board) => ({ board, err: null }))
            .catch((err) => ({ board: null, err }))
        : Promise.resolve(null);
      const [selectRes, boardRes] = await Promise.all([selectPromise, boardPromise]);
      res = selectRes;
      if (seq !== state.switchSeq || state.store.activeId !== id) return;
      applyStore(res.store);
      const root = knownRoot || res.store.tabs.find((t) => t.id === id)?.path;
      let board = boardRes?.board ?? null;
      let loadErr = boardRes?.err ?? null;
      if (!knownRoot && root) {
        try {
          board = await api.invoke('board.get', root, { historyLimit: state.historyLimit || 120, tier: 'local' });
        } catch (e) { loadErr = e; }
        if (seq !== state.switchSeq || state.store.activeId !== id) return;
      }
      if (board) {
        setLoading(false);
        applyBoard(board, { selectLane: board.lanes[1]?.index ?? 0, tabSwitch: true });
        triggerBackgroundFetch(id, board.root, nonWipSeqByTab.get(id) || 0, { checkOrigin: true, force: true });
      } else {
        state.board = null;
        state.loadError = {
          message: cleanIpcError(loadErr, 'Check that the folder exists and is a git repository.'),
          path: root || '',
        };
        setLoading(false);
        paint();
      }
    } else {
      res = await selectPromise;
      if (seq !== state.switchSeq || state.store.activeId !== id) return;
      applyStore(res.store);
      if (warm.frozen) {
        warm.frozen = false;
        warm.leftAt = Date.now();
        await refresh();
        if (seq !== state.switchSeq || state.store.activeId !== id) return;
        const e = state.warmTabs.get(id);
        if (e) {
          applyChromeToEntry(e, captureViewChrome(state, graphScrollTop()));
          e.board = state.board;
          e.path = state.board?.root || e.path;
          e.leftAt = Date.now();
          e.frozen = false;
          if (e.timerId) clearInterval(e.timerId);
          e.timerId = setInterval(() => warmRefresh(id), WARM_REFRESH_MS);
        }
      } else {
        refresh().catch(() => {});
      }
    }
  } catch (e) {
    if (seq === state.switchSeq && !usedWarm) {
      state.board = null;
      state.loadError = activeTab()
        ? {
            message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
            path: tab?.path || '',
          }
        : null;
      setLoading(false);
      paint();
    }
  }
  // After main active path is updated: identity/repo fetches + seed from the loaded board.
  if (seq === state.switchSeq && keepSettings) syncSettingsAfterTabSwitch({ afterSelect: true });
}

const lastFetchAt = new Map(); // root → ms
const fetchingByRoot = new Set();

function triggerBackgroundFetch(tabId, root, fetchEpoch, { checkOrigin = false, force = false } = {}) {
  // A repo shown in a project tab: fetch its sibling repos too.
  if (checkOrigin) fetchProjectRepos();
  if (!api || !root || fetchingByRoot.has(root)) return;
  if (!force && Date.now() - (lastFetchAt.get(root) || 0) <= 20000) return;
  lastFetchAt.set(root, Date.now());
  fetchingByRoot.add(root);
  paintPullSync();
  const historyLimit = state.historyLimit || 120;
  api.invoke('repo.fetch', root, { historyLimit, checkOrigin })
    .then((res) => {
      if (!res) return;
      if (res.follow?.length && state.store.activeId === tabId) toastFollowEvents(res.follow);
      if ((nonWipSeqByTab.get(tabId) || 0) !== fetchEpoch || state.opsByTab.has(tabId)) return;
      if (res.changed && res.board) {
        settleBoard(tabId, root, res.board);
      } else if (res.origin && state.board?.root === root && state.store.activeId === tabId) {
        const prevStatus = state.board.origin?.status;
        if (res.origin.status !== prevStatus) {
          state.board.origin = res.origin;
          if (res.origin.status === 'missing' || res.origin.status === 'renamed' || res.origin.status === 'none'
            || prevStatus === 'missing' || prevStatus === 'renamed' || prevStatus === 'none') {
            paintPanel();
          }
        }
      }
    })
    .catch(() => { /* background fetch fails silently */ })
    .finally(() => {
      fetchingByRoot.delete(root);
      paintPullSync();
    });
}

// Auto-pull runs after each fetch; without this, a repo left in the background never fetches.
setInterval(() => {
  const b = state.board;
  if (b?.root && b.lanes?.some((l) => l.autoPull)) {
    triggerBackgroundFetch(state.store.activeId, b.root, nonWipSeqByTab.get(state.store.activeId) || 0, { force: true });
  }
}, 60_000);

/** #116 background by default (focus, .git watch, tab switch): no spinners, rows stay usable. */
async function refresh({ loud = false } = {}) {
  const tabId = state.store.activeId;
  const root = state.board?.root;
  if (!root || !tabId) return;
  const isBlocked = (passLoud) => {
    const opAct = state.opsByTab.get(tabId)?.act;
    const opBlocks = opAct && opAct !== 'up' && !opAct.startsWith('shared.');
    return !passLoud && (opBlocks || wipQueue.hasPendingTab(tabId));
  };
  if (!refreshCoalescer.isInFlight(tabId) && isBlocked(loud)) return;
  return refreshCoalescer.run(tabId, async ({ loud: passLoud }) => {
    if (isBlocked(passLoud)) return;
    const limit = state.historyLimit || 120;
    const expectedSeq = boardSeq.current(tabId);
    state.refreshingByTab.add(tabId);
    if (passLoud) {
      state.loudRefreshByTab.add(tabId);
      if (state.store.activeId === tabId) paintPanel();
    }
    let board = null;
    try {
      // Decouple remote fetch from blocking local status; loud refreshes still fetch synchronously.
      if (passLoud) lastFetchAt.set(root, Date.now());
      const tier = passLoud ? 'full' : 'local';
      board = await api.invoke('board.get', root, { historyLimit: limit, fetch: passLoud, tier });
    } catch (e) {
      if (isMissingFolderError(e)) {
        if (state.store.activeId === tabId) {
          state.board = null;
          state.loadError = {
            message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
            path: root,
          };
          paint();
        }
      } else {
        toastIpcError(e, 'board.get');
      }
    }
    finally {
      state.refreshingByTab.delete(tabId);
      state.loudRefreshByTab.delete(tabId);
    }
    const seqOk = boardSeq.accept(tabId, expectedSeq);
    if (board && seqOk && (!(!passLoud && (state.opsByTab.has(tabId) || wipQueue.hasPendingTab(tabId))))) {
      settleBoard(tabId, root, board, { expectedSeq });
    } else if (passLoud && state.store.activeId === tabId) paintPanel();
    if (!passLoud && seqOk && !state.opsByTab.has(tabId) && !wipQueue.hasPendingTab(tabId)) {
      triggerBackgroundFetch(tabId, root, nonWipSeqByTab.get(tabId) || 0);
    }
  }, {
    loud,
    canContinue: () => state.store.activeId === tabId && state.board?.root === root,
  });
}

async function loadOlderHistory({ force = false } = {}) {
  if (!state.board?.historyHasMore || state.loadingOlder) return;
  if (!force && !canAutoLoadOlder(olderGateOpts())) return;
  const tabId = beginOp('history');
  if (!tabId) {
    // Tab busy with another op — IO won't re-fire while the foot stays on screen.
    scheduleOlderRetry(250, { force });
    return;
  }
  const root = state.board.root;
  const next = nextHistoryLimit(state.historyLimit || HISTORY_PAGE, { hardCap: HISTORY_HARD_CAP });
  state.historyLimit = next;
  // Disarm before loadingOlder so a mid-flight graph paint keeps a real button.
  if (!force) olderAutoArmed = false;
  state.loadingOlder = true;
  if (olderRetryTimer) {
    clearTimeout(olderRetryTimer);
    olderRetryTimer = null;
  }
  const foot = el.graph.querySelector('[data-load-older]');
  if (foot) {
    foot.setAttribute('aria-busy', 'true');
    if (foot.tagName === 'BUTTON') foot.disabled = true;
    foot.innerHTML = `<i class="spinner btn-spin" aria-hidden="true"></i><span>Loading older…</span>`;
  }
  let board = null;
  try {
    board = await invoke('board.get', root, { historyLimit: next });
  } catch { /* toasted */ }
  finally {
    state.loadingOlder = false;
    endOp(tabId, 'history');
  }
  if (state.store.activeId !== tabId) {
    if (board) settleBoard(tabId, root, board);
    return;
  }
  if (board) {
    olderFailStreak = 0;
    // Explicit clicks stay paused so unbounded auto never resumes after a button press.
    if (force) olderAutoArmed = false;
    settleBoard(tabId, root, board);
  } else {
    olderFailStreak += 1;
    // Revert optimistic bump so the next attempt asks for the same window.
    state.historyLimit = Math.max(HISTORY_PAGE, next - HISTORY_PAGE);
    if (!force) olderAutoArmed = true;
    // Rebuild the foot so a demoted/div spinner cannot leave a dead click target.
    const rowsEl = el.graph?.querySelector('.rows');
    if (rowsEl) attachOlderSentinel(rowsEl);
    if (!force) scheduleOlderRetry(600, { afterFail: true });
  }
}

window.addEventListener('focus', () => { refresh(); });

// ── Feedback / PATH prompts (sticky toasts) ─────────────────────────────────
// Timing rules live in lib/nudge.js. UI is the bottom-right toast stack (sticky + actions).
const nudgeBootAt = Date.now();
let nudgeLastInputAt = Date.now();
let nudgePathMissing = false;
let nudgeReady = false;
for (const t of ['keydown', 'pointerdown', 'wheel']) {
  window.addEventListener(t, () => {
    nudgeLastInputAt = Date.now();
    // Post-update ask is action-triggered; check-in / PATH still need idle via the interval.
    if (nudgeReady) nudgeTick({ fromAction: true });
  }, { capture: true, passive: true });
}

/** Write prefs without the "Saved" toast that setPref raises. */
async function saveQuietPrefs(partial) {
  try { state.prefs = await invoke('prefs.set', partial); } catch { /* best effort */ }
}

function nudgeBusy() {
  const a = document.activeElement;
  return !document.hasFocus() || document.hidden || !state.board || state.loading || state.settings.open
    || state.branchOverview.open || state.cleanup.open
    || el.sheetLayer.classList.contains('open') || !el.paletteLayer.hidden || toastStackBusy()
    || !!document.querySelector('.tour-layer, #push-choice')
    || !!a?.matches?.('input, textarea, select, [contenteditable]');
}

async function markStarAsked() {
  const now = Date.now();
  await saveQuietPrefs({ nudge: { ...(state.prefs.nudge || {}), starAskedAt: now } });
}

function showPathNudge() {
  toast('Use plenum from your terminal?', '', {
    id: 'prompt-path',
    sticky: true,
    prompt: true,
    detail: 'Adds the command to your PATH — Settings → Agents any time',
    actions: [
      { label: 'Set up', primary: true, run: () => openSettings('agents') },
      { label: 'Not now' },
    ],
  });
}

function morphToStarAsk(note) {
  if (!note?.isConnected) return;
  const done = () => { markStarAsked().catch(() => {}); };
  note._onDismiss = () => { done(); };
  note.querySelectorAll('.toast-x').forEach((b) => { b.disabled = false; });
  setToastCopy(note, 'Glad it’s working.', 'A star on GitHub helps a lot');
  clearToastActs(note);
  appendToastActions(note, [
    {
      label: 'Star',
      className: 'btn gh-star',
      html: `${iconHTML('star', 'sm')} Star`,
      title: 'Star Plenum on GitHub',
      ariaLabel: 'Star Plenum on GitHub',
      keep: true,
      run: async (_n, btn) => {
        if (btn.classList.contains('busy')) return;
        btn.classList.add('busy');
        btn.disabled = true;
        try {
          const res = await invoke('github.star');
          await markStarAsked();
          note._onDismiss = null;
          dismissToastNote(note, 'action');
          toast(
            res?.via === 'gh' ? 'Starred. Thanks.' : 'Opened GitHub. Thanks if you star it.',
            'ok',
          );
        } catch {
          btn.classList.remove('busy');
          btn.disabled = false;
        }
      },
    },
    {
      label: 'Not now',
      ghost: true,
      keep: true,
      run: (n) => {
        n._onDismiss = null;
        done();
        dismissToastNote(n, 'action');
      },
    },
  ]);
}

async function onFeedbackGood(note) {
  if (!note?.isConnected) return;
  // Leave × usable while we check star status (can take a few seconds).
  note.querySelectorAll('.toast-acts .btn').forEach((b) => { b.disabled = true; });
  setToastCopy(note, note.querySelector('.toast-title')?.textContent || 'How’s Plenum treating you?', 'One moment…');
  if (state.prefs.nudge?.starAskedAt) {
    dismissToastNote(note, 'action');
    toast('Thanks.', 'ok', { detail: 'Glad it’s working' });
    return;
  }
  let starred = null;
  try {
    const res = await invoke('github.hasStarred');
    starred = res?.starred;
  } catch { starred = null; }
  if (!note.isConnected) return;
  if (starred === true) {
    await markStarAsked();
    dismissToastNote(note, 'action');
    toast('Thanks.', 'ok', { detail: 'Glad it’s working' });
    return;
  }
  // false or unknown → ask (fail open)
  morphToStarAsk(note);
}

function showFeedbackPrompt(kind) {
  const v = state.appInfo?.version;
  const title = kind === 'update' && v ? `You’re on ${v}. How is it so far?` : 'How’s Plenum treating you?';
  toast(title, '', {
    id: 'prompt-feedback',
    sticky: true,
    prompt: true,
    detail: 'Stays until you answer or dismiss',
    actions: [
      {
        label: 'Good',
        primary: true,
        keep: true,
        run: (note) => { onFeedbackGood(note); },
      },
      {
        label: 'Not great',
        run: () => { openFeedbackSheet(); },
      },
      {
        label: 'Stop asking',
        ghost: true,
        run: async () => {
          await saveQuietPrefs({ feedbackPrompts: false });
          toast('Prompts off. Settings → Privacy turns them back on.');
        },
      },
    ],
  });
}

function showNudge(kind) {
  if (kind === 'path') return showPathNudge();
  return showFeedbackPrompt(kind);
}

function nudgeTick({ fromAction = false } = {}) {
  const now = Date.now();
  const kind = pickNudge({
    prefs: state.prefs, now, sessionMs: now - nudgeBootAt, idleMs: now - nudgeLastInputAt, busy: nudgeBusy(), pathMissing: nudgePathMissing, fromAction,
  });
  if (!kind) return;
  saveQuietPrefs({ nudge: markShown(state.prefs.nudge, kind, now) });
  showNudge(kind);
}

/** Post-update feat toast: consume pending on show so it never replays every launch. */
async function showPendingWhatsNew() {
  const pending = state.prefs?.pendingWhatsNew;
  const version = state.appInfo?.version;
  if (!api || !pending) return;
  await saveQuietPrefs({ pendingWhatsNew: null });
  if (!version || pending.version !== version) return;
  const all = Array.isArray(pending.items) ? pending.items.map((s) => String(s || '').trim()).filter(Boolean) : [];
  if (!all.length) return;
  toast(`New features in ${version}`, '', {
    id: 'whats-new',
    sticky: true,
    items: all.slice(0, 5),
  });
}

async function startNudges() {
  const version = state.appInfo?.version;
  if (!version || !api) return; // Electron-only; Vite preview has no nudge bridge
  const next = noteLaunch(state.prefs.nudge, version, Date.now());
  if (next !== state.prefs.nudge) await saveQuietPrefs({ nudge: next });
  if (!state.prefs.nudge?.pathAskedAt) {
    api.invoke('agents.get').then((a) => { nudgePathMissing = !a.launcher.onPath; }, () => {});
  }
  nudgeReady = true;
  setInterval(nudgeTick, 30_000);
}

async function boot() {
  applyRunLogHeight();
  if (typeof api?.onUpdate === 'function') {
    api.onUpdate((u) => applyUpdateState(u));
  }
  // #99 refresh as soon as .git changes under the open repo
  if (typeof api?.onRepoChanged === 'function') {
    api.onRepoChanged((payload) => {
      if (!payload?.root) return;
      // Reminders for a repo in the background are asked for again when it is next shown.
      if (payload.reason === 'reminders' && payload.root !== state.board?.root) {
        reminderSigByRoot.delete(payload.root);
        // Another repo in this project: its old lanes are part of this repo's note too.
        if (state.board && activeTab()?.repos?.includes(payload.root)) loadReminders(state.board.root);
      }
      if (payload.root !== state.board?.root) return;
      if (payload.reason === 'reconcile') {
        handleReconcileChanged(payload.root);
        return;
      }
      if (payload.reason === 'reminders') {
        loadReminders(payload.root);
        return;
      }
      if (payload.reason === 'agent-requests') {
        loadAgentRequests(payload.root);
        return;
      }
      refresh().catch(() => {});
    });
  }
  if (typeof api?.onRemoveRequest === 'function') {
    api.onRemoveRequest((payload) => { showAgentRemoveRequest(payload).catch(() => {}); });
  }
  if (typeof api?.onLaneRemind === 'function') {
    api.onLaneRemind((payload) => { showLaneReminder(payload).catch(() => {}); });
  }
  refreshAccountState();
  if (typeof api?.onTeam === 'function') {
    api.onTeam((payload) => {
      if (payload?.event === 'code') { fillTeamCode(payload.code); return; }
      if (payload?.event === 'removed') toast('This Mac was removed from your Plenum account, so it signed out.', 'warn');
      if (['team', 'free', 'removed'].includes(payload?.event)) refreshAccountState(payload.event);
      if (!state.settings.open) return;
      if (TEAM_PAGES.has(state.settings.page) && payload?.event === 'team-panel') teamPanelListener?.(payload.event);
      if (state.settings.page === 'secrets' && payload?.event === 'secrets') loadSecrets();
    });
  }
  if (typeof api?.onOpProgress === 'function') {
    api.onOpProgress((payload) => {
      if (payload?.root && payload.root !== state.board?.root) return;
      if (payload?.act && payload.phase) setOpProgress(payload.act, payload.phase);
      if ((payload?.act === 'create' || payload?.act === 'repair')
          && payload.laneIndex != null
          && /setup/i.test(String(payload.phase || ''))) {
        openRunLog(payload.laneIndex, {
          setupLabel: payload.label ? `Setup · ${payload.label}` : `Setup · lane ${payload.laneIndex}`,
          setupActive: true,
        });
      }
    });
  }
  if (typeof ResizeObserver !== 'undefined' && el.titlebar) {
    const ro = new ResizeObserver(() => {
      syncSearchCollapse();
      scheduleTabSilhouetteSync();
    });
    ro.observe(el.titlebar);
    ro.observe(el.tabstrip);
  } else {
    window.addEventListener('resize', () => {
      syncSearchCollapse();
      scheduleTabSilhouetteSync();
    });
  }
  el.tabstripScroll?.addEventListener('scroll', () => {
    syncTabScrollFades();
    scheduleTabSilhouetteSync();
  }, { passive: true });
  el.tabstripScroll?.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (tabStripScrollMax(el.tabstripScroll) <= 2) return;
    e.preventDefault();
    el.tabstripScroll.scrollLeft += e.deltaY;
  }, { passive: false });
  el.tabScrollPrev?.addEventListener('click', () => scrollTabsBy(-1));
  el.tabScrollNext?.addEventListener('click', () => scrollTabsBy(1));
  if (el.tabAdd) el.tabAdd.title = `New tab (${MOD}T)`;
  el.tabAdd?.addEventListener('click', openNewTab);

  // Fetch critical startup state (prefs + tabs) first, and let version/update/editors load concurrently.
  const prefsPromise = api
    ? invoke('prefs.get').then((p) => { state.prefs = p; applyPrefs(); }).catch(() => {})
    : Promise.resolve();
  const versionPromise = api
    ? invoke('app.version').then((v) => {
      state.appInfo = (v && typeof v === 'object')
        ? {
            version: String(v.version || ''),
            commit: String(v.commit || ''),
            committedAt: String(v.committedAt || ''),
          }
        : { version: String(v || ''), commit: '', committedAt: '' };
    }).catch(() => {
      state.appInfo = { version: '', commit: '', committedAt: '' };
    })
    : Promise.resolve().then(() => {
      state.appInfo = { version: '0.2.14', commit: '', committedAt: '' };
    });
  versionPromise.then(() => { paintVersion(); });
  Promise.all([prefsPromise, versionPromise]).then(async () => {
    await showPendingWhatsNew();
    await startNudges();
  }).catch(() => {});

  if (api) {
    invoke('app.update.state').then((u) => { if (u) applyUpdateState(u); }).catch(() => {});
    invoke('os.editors').then((r) => {
      state.editors = r || [];
      if (state.board) paintHeader();
    }).catch(() => { state.editors = []; });
    invoke('os.diffMergeTools').then((r) => { state.diffMergeTools = r || []; }).catch(() => { state.diffMergeTools = []; });
    invoke('os.shells').then((r) => { state.shells = r; }).catch(() => {});
  }

  const [, store] = await Promise.all([
    prefsPromise,
    api ? invoke('tabs.list') : Promise.resolve({ tabs: [], activeId: null }),
  ]);
  applyStore(store);
  if (store.activeId) {
    const tab = store.tabs.find((t) => t.id === store.activeId);
    // Like any other open: the loading screen only shows if the board takes a moment.
    setLoading(true, 'Opening repository…', tab?.path || '');
    paintTabs();
    try {
      const board = await api.invoke('board.get', tab.path, { tier: 'local' });
      if (state.switchSeq !== 0 || state.store.activeId !== store.activeId) return;
      applyBoard(board, { selectLane: board.lanes[1]?.index ?? 0 });
      if (board?.root) {
        triggerBackgroundFetch(store.activeId, board.root, nonWipSeqByTab.get(store.activeId) || 0, { checkOrigin: true, force: true });
      }
    } catch (e) {
      if (state.switchSeq !== 0 || state.store.activeId !== store.activeId) return;
      state.loadError = {
        message: cleanIpcError(e, 'Check that the folder exists and is a git repository.'),
        path: tab?.path || '',
      };
      setLoading(false);
      paint();
    }
  } else {
    paint();
  }
}

el.graph.addEventListener('click', (e) => {
  if (e.target.closest('[data-wip-msg]')) return;
  // Branch pills (incl. overflow menu): checkout / switch is right-click only.
  if (e.target.closest('[data-branch-name]')) return;
  // Tag pills: Delete is right-click only.
  if (e.target.closest('[data-tag-name]')) return;
  // Clicking the +N chrome itself shouldn’t open the commit.
  if (e.target.closest('.ref-more')) return;
  const wip = e.target.closest('[data-wip-lane]');
  if (wip && el.graph.contains(wip)) {
    const lane = laneByIndex(Number(wip.dataset.wipLane));
    if (!lane) return;
    const closing = state.changes?.kind === 'wip' && state.changes.laneIndex === lane.index;
    setSelectedLane(lane.index);
    clearFileStage();
    if (closing) {
      closeChanges();
      applyGraphCommitSelection(null);
      paint();
      return;
    }
    state.changes = { kind: 'wip', laneIndex: lane.index };
    state.changesPaintKey = '';
    state.changesTreePaintKey = '';
    parkCurrentLaneView();
    applyGraphCommitSelection(`wip-${lane.index}`);
    paint();
    return;
  }
  const commit = e.target.closest('[data-commit]');
  if (commit?.dataset.repo && el.graph.contains(commit)) {
    const lanePath = laneGraphCommits([], laneByIndex(state.selectedLane))
      .find((c) => c.id === commit.dataset.commit)?.repoTag?.lanePath;
    openProjectLane(commit.dataset.repo, lanePath, { sha: commit.dataset.commit });
    return;
  }
  if (commit && el.graph.contains(commit)) {
    const sha = commit.dataset.commit;
    const closing = state.changes?.kind === 'commit' && state.changes.sha === sha;
    clearFileStage();
    if (closing) {
      closeChanges();
      applyGraphCommitSelection(null);
      paint();
      return;
    }
    state.changes = { kind: 'commit', sha };
    state.changesPaintKey = '';
    state.changesTreePaintKey = '';
    parkCurrentLaneView();
    applyGraphCommitSelection(sha);
    paintChanges();
  }
});
el.graph.addEventListener('contextmenu', (e) => {
  // Branch and commit menus act on the repo the tab shows; rows from other repos open on click.
  if (e.target.closest('[data-repo]')) { e.preventDefault(); return; }
  const tag = e.target.closest('[data-tag-name]');
  if (tag && el.graph.contains(tag)) {
    e.preventDefault();
    e.stopPropagation();
    openTagCtxMenu(e.clientX, e.clientY, tag.dataset.tagName);
    return;
  }
  const ref = e.target.closest('[data-branch-name]');
  if (ref && el.graph.contains(ref)) {
    e.preventDefault();
    e.stopPropagation();
    const row = ref.closest('[data-commit]');
    openBranchCtxMenu(e.clientX, e.clientY, ref.dataset.branchName, {
      fromGraph: true,
      tipSha: row?.dataset.commit || '',
    });
    return;
  }
  // Right-click on +N chrome (not a branch pill) — ignore.
  if (e.target.closest('.ref-more')) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const row = e.target.closest('[data-commit]');
  if (!row || !el.graph.contains(row)) return;
  e.preventDefault();
  const sha = row.dataset.commit;
  openCommitCtxMenu(e.clientX, e.clientY, sha);
});

async function pullWithMode(lane, mode) {
  const tabId = beginOp('pull');
  if (!tabId) return;
  const root = state.board?.root;
  try {
    await drainWipBeforeOp(tabId, lane.index);
    if (lane.dirty > 0) setOpProgress('pull', 'stash');
    const res = await invoke('lane.pull', ...pin(lane.index, { mode }));
    if (res?.conflict) {
      state.conflictRoot = res.conflictRoot || null;
      openConflictSheet(lane, res);
      return;
    }
    if (settleBoard(tabId, root, res)) {
      state.flashMarks.add(lane.index);
      toast(`Pulled ${lane.name} (${mode})`, 'ok');
    }
  } finally {
    endOp(tabId, 'pull');
  }
}

function openPullChoiceSheet(lane) {
  const preferred = accountConventions()?.pullDiverged;
  if (preferred === 'rebase' || preferred === 'merge') return pullWithMode(lane, preferred);
  const ffBlocked = Number(lane.ahead) > 0;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="pull-choice-title">
      <div class="eyebrow">${iconHTML('cloud-arrow-down', 'sm')}Pull</div>
      <h1 id="pull-choice-title">${esc(lane.name)} has diverged</h1>
      <p>Ahead ${esc(String(lane.ahead || 0))} · behind ${esc(String(lane.behind || 0))} vs ${esc(state.board?.teamBranch || 'main')}. Fast-forward only works when you’re strictly behind.</p>
      ${ffBlocked ? '<p class="lede">Fast-forward isn’t available — you’re ahead and behind. <strong>Rebase</strong> restacks your local commits onto the latest team tip.</p>' : ''}
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn" type="button" data-pull-mode="ff-only" ${ffBlocked ? 'disabled title="Not a fast-forward"' : ''}>Fast-forward</button>
        <button class="btn" type="button" data-pull-mode="merge">Merge</button>
        <button class="btn primary" type="button" data-pull-mode="rebase">Rebase</button>
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  modal.querySelectorAll('[data-pull-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.pullMode;
      closeSheet();
      await pullWithMode(lane, mode);
    });
  });
}

/** Remote tip for the team branch (`origin/main`, etc.). */
function teamOriginBranch() {
  const team = state.board?.teamBranch || 'main';
  const label = `origin/${team}`;
  const branches = state.board?.branches || [];
  // Prefer a real remote-only row when listBranches kept it (no local of the same name).
  const listed = branches.find((b) => b.name === label || (b.remote && b.short === team));
  if (listed?.head) return { team, remote: listed, label };
  // Local team branch exists → origin/<team> is folded away; remoteHead is the origin tip.
  const local = branches.find((b) => !b.remote && (b.short === team || b.name === team));
  const head = String(local?.remoteHead || '').trim();
  if (head) {
    return {
      team,
      remote: {
        name: label,
        short: team,
        remote: true,
        head,
        hasRemote: true,
        isTeam: true,
      },
      label,
    };
  }
  // Last resort: graph ref pill on a commit (present when tips diverge).
  const fromGraph = (state.board?.commits || []).find((c) =>
    (c.refs || []).some((r) => r.name === label));
  if (fromGraph?.id) {
    return {
      team,
      remote: { name: label, short: team, remote: true, head: fromGraph.id, hasRemote: true, isTeam: true },
      label,
    };
  }
  return { team, remote: null, label };
}

/**
 * #199 Soft-reset Protected onto origin/<team> so local commits become staged WIP
 * on an up-to-date tip, then open the changes pane for recommit.
 */
async function restackProtectedOntoOrigin(lane) {
  const { remote, label } = teamOriginBranch();
  if (!remote?.head) {
    toast('Fetch origin first, then restack', 'bad');
    return;
  }
  const tabId = beginOp('reset');
  if (!tabId) return;
  const root = state.board?.root;
  const short = remote.head.slice(0, 7);
  try {
    await drainWipBeforeOp(tabId, lane.index);
    const board = await invoke('lane.reset', ...pin(lane.index, {
      sha: remote.head,
      mode: 'soft',
    }));
    pushUndo(`restack onto ${label}`, tabId, () => invoke('undo.restoreReset', ...pin(lane.index)));
    if (settleBoard(tabId, root, board, { selectLane: lane.index })) {
      state.flashMarks.add(lane.index);
      const fresh = laneByIndex(lane.index) || lane;
      if (fresh.dirty) {
        clearFileStage();
        state.changes = { kind: 'wip', laneIndex: fresh.index };
        state.changesPaintKey = '';
        state.changesTreePaintKey = '';
        paint();
      }
      toast(`Restacked onto ${label} (${short}) — recommit from the changes pane`, 'ok', { undo: true });
    }
  } catch (e) {
    const msg = cleanGitMessage(e);
    if (/already on a remote|published/i.test(msg)) {
      toast('Protected tip is already on a remote — create a lane from here instead', 'bad');
    } else {
      toast(msg || 'Couldn’t restack', 'bad');
    }
  } finally {
    endOp(tabId, 'reset');
  }
}

function openProtectedDivergeSheet(lane) {
  const { team, label } = teamOriginBranch();
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="prot-div-title">
      <div class="eyebrow warn">${iconHTML('shield-check', 'sm')}Protected</div>
      <h1 id="prot-div-title">Local commits on a stale ${esc(team)}</h1>
      <p>Ahead ${esc(String(lane.ahead || 0))} · behind ${esc(String(lane.behind || 0))}. Protected only fast-forwards — it can’t rebase-pull.</p>
      <p class="lede"><strong>Restack onto latest</strong> soft-resets onto <span class="mono">${esc(label)}</span>, keeps your changes staged, then you recommit on an up-to-date tip.</p>
      <div class="row-end" style="flex-wrap:wrap">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn" type="button" data-create-lane>Create lane from here…</button>
        <button class="btn danger" type="button" data-reset-origin>Discard tip…</button>
        <button class="btn primary" type="button" data-restack>Restack onto latest</button>
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  modal.querySelector('[data-create-lane]')?.addEventListener('click', () => {
    closeSheet();
    openCreateLane({ fromHead: lane.head, lede: 'Keeps these Protected commits on a new lane so Protected can fast-forward.' });
  });
  modal.querySelector('[data-reset-origin]')?.addEventListener('click', () => {
    closeSheet();
    const { remote, label: originLabel } = teamOriginBranch();
    if (!remote?.head) {
      toast('Fetch origin first, then reset from the graph', 'bad');
      return;
    }
    openResetSheet(remote.head, originLabel, { allowHardOnPrimary: true });
  });
  modal.querySelector('[data-restack]')?.addEventListener('click', async () => {
    closeSheet();
    await restackProtectedOntoOrigin(lane);
  });
}

async function openEditHistorySheet(sha) {
  const lane = requireSelectedLane();
  if (!lane || lane.isPrimary) return;
  const tabId = state.store.activeId;
  const root = state.board?.root;
  const team = state.board?.teamRef || 'main';
  const dirty = Number(lane.dirty || 0) > 0;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="edit-hist-title" style="max-width:560px">
      <div class="eyebrow">${iconHTML('list', 'sm')}Edit history</div>
      <h1 id="edit-hist-title">Oldest at top (todo order)</h1>
      <p data-edit-hist-lede>Loading commits ahead of <span class="mono">${esc(team)}</span>…</p>
      <div class="list todo-list" data-todo aria-busy="true">
        <div class="pane-skeleton" aria-hidden="true"><div class="sk h14 w80"></div><div class="sk h14 w60"></div><div class="sk h14 w80"></div></div>
      </div>
      <div class="row-end todo-actions">
        <button class="btn" type="button" data-close>Cancel</button>
        ${dirty ? `<button class="btn" type="button" data-edit-commit hidden>Commit…</button>
        <button class="btn" type="button" data-edit-stash hidden>Stash</button>` : ''}
        <button class="btn primary" type="submit" data-edit-run disabled>Run</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const modal = el.sheetLayer.querySelector('.modal');
  const listEl = modal.querySelector('[data-todo]');
  const ledeEl = modal.querySelector('[data-edit-hist-lede]');
  const runBtn = modal.querySelector('[data-edit-run]');
  const closeBtn = modal.querySelector('[data-close]');
  const commitBtn = modal.querySelector('[data-edit-commit]');
  const stashBtn = modal.querySelector('[data-edit-stash]');
  commitBtn?.addEventListener('click', () => {
    closeSheet();
    openCommitSheet(lane);
  });
  stashBtn?.addEventListener('click', () => {
    closeSheet();
    handleAction('stash', lane);
  });

  let entries = [];
  try {
    entries = await invoke('lane.rebaseRange', ...pin(lane.index, { onto: team, limit: 40 }));
  } catch (e) {
    if (mySeq !== sheetSeq || !modal?.isConnected) return;
    listEl.removeAttribute('aria-busy');
    ledeEl.textContent = cleanIpcError(e, 'Couldn’t load history range');
    listEl.innerHTML = '';
    if (runBtn) runBtn.hidden = true;
    if (closeBtn) closeBtn.textContent = 'Close';
    return;
  }
  if (mySeq !== sheetSeq || !modal?.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
  listEl.removeAttribute('aria-busy');
  if (!entries.length) {
    ledeEl.textContent = 'Nothing to edit — already on the base.';
    listEl.innerHTML = '<div class="list-row compact"><div class="name">No unique commits ahead of base</div></div>';
    if (runBtn) runBtn.hidden = true;
    if (closeBtn) closeBtn.textContent = 'Close';
    return;
  }
  if (closeBtn) closeBtn.textContent = 'Abort';
  if (commitBtn) commitBtn.hidden = false;
  if (stashBtn) stashBtn.hidden = false;
  // If opened from a mid commit, keep from that commit through tip (still oldest-first list).
  if (sha) {
    const idx = entries.findIndex((e) => e.sha === sha || e.sha.startsWith(sha) || sha.startsWith(e.sha));
    if (idx >= 0) entries = entries.slice(idx);
  }
  const ops = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];
  ledeEl.innerHTML = dirty
    ? 'Working tree is dirty. Commit or Stash before Run — no silent auto-stash.'
    : `Preview only until Run. Onto <span class="mono">${esc(team)}</span>.`;
  listEl.innerHTML = entries.map((e, i) => `
    <div class="list-row todo-row" data-todo-idx="${i}" draggable="false">
      <div class="todo-move">
        <button class="iconbtn framed" type="button" data-todo-up title="Move up" aria-label="Move up">${iconHTML('arrow-up', 'sm')}</button>
        <button class="iconbtn framed" type="button" data-todo-down title="Move down" aria-label="Move down">${iconHTML('caret-down', 'sm')}</button>
      </div>
      <select class="todo-op" name="op-${i}">${ops.map((o) => `<option value="${o}"${o === 'pick' ? ' selected' : ''}>${o}</option>`).join('')}</select>
      <div class="name"><span class="mono">${esc(e.sha.slice(0, 7))}</span><small>${esc(e.subject)}</small></div>
    </div>`).join('');
  if (runBtn) {
    runBtn.disabled = dirty;
    if (dirty) runBtn.title = 'Commit or Stash first';
  }
  const moveRow = (from, to) => {
    if (to < 0 || to >= entries.length) return;
    const [row] = entries.splice(from, 1);
    entries.splice(to, 0, row);
    const rows = [...listEl.children];
    listEl.insertBefore(rows[from], rows[to < from ? rows[to] : rows[to].nextSibling]);
    [...listEl.children].forEach((elRow, i) => { elRow.dataset.todoIdx = String(i); });
  };
  listEl.querySelectorAll('[data-todo-up]').forEach((btn) => {
    btn.addEventListener('click', () => moveRow(Number(btn.closest('[data-todo-idx]').dataset.todoIdx), Number(btn.closest('[data-todo-idx]').dataset.todoIdx) - 1));
  });
  listEl.querySelectorAll('[data-todo-down]').forEach((btn) => {
    btn.addEventListener('click', () => moveRow(Number(btn.closest('[data-todo-idx]').dataset.todoIdx), Number(btn.closest('[data-todo-idx]').dataset.todoIdx) + 1));
  });
  modal.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const todo = [...listEl.querySelectorAll('[data-todo-idx]')].map((row, i) => {
      const op = row.querySelector('select')?.value || 'pick';
      const e = entries[Number(row.dataset.todoIdx)] || entries[i];
      return { op, sha: e.sha, subject: e.subject };
    });
    closeSheet();
    await runConflictable('lane.rebaseInteractive', lane, { onto: team, entries: todo }, 'rebaseInteractive', `Edited history on ${lane.name}`);
  });
}

function openCommitCtxMenu(x, y, sha) {
  const lane = laneByIndex(state.selectedLane) || state.board?.lanes?.[0];
  const subject = state.board?.commits?.find((c) => c.id === sha)?.subject;
  const head = String(lane?.head || '');
  const onTip = Boolean(head && sha && (head === sha || head.startsWith(sha) || sha.startsWith(head)));
  const primary = Boolean(lane?.isPrimary);
  const bisecting = boardBisecting();
  const detached = laneDetached(lane);
  const targetLabel = lane?.branch || lane?.name || 'current';
  const commitWebUrl = remoteCommitUrl(state.board?.origin?.url || '', sha);
  const openFilePath = state.filePane?.path || state.changes?.path || '';
  const { menu, add, addSep } = ctxMenuAt(x, y);
  add('Copy SHA', () => copyText(sha, 'SHA'), { icon: 'git-commit' });
  if (subject) add('Copy message', () => copyText(subject, 'message'), { icon: 'files' });
  if (commitWebUrl) add('Copy remote link', () => copyText(commitWebUrl, 'remote link'), { icon: 'link-simple' });
  addSep();
  if (!primary && !bisecting) {
    add('Check out commit', () => checkoutCommit(sha), { icon: 'git-branch' });
  }
  if (!bisecting) {
    add('Create branch here…', () => createBranchAtCommit(sha), { icon: 'git-branch' });
  }
  if (!detached && !bisecting) {
    add('Create branch copy…', () => copyBranchAtCommit(sha), { icon: 'git-fork' });
  }
  if (!bisecting) {
    add('New lane from commit…', () => openCreateLane({ fromHead: sha }), { icon: 'plus' });
  }
  addSep();
  if (!onTip && !detached && !bisecting) {
    add(`Cherry-pick onto ${targetLabel}`, () => cherryPickCommit(sha), { icon: 'git-commit' });
  }
  if (!bisecting) {
    add('Revert commit…', () => openRevertCommitSheet(sha, subject), { icon: 'git-commit' });
  }
  addSep();
  if (onTip && !detached && !bisecting) {
    add('Amend…', () => amendTip(), { icon: 'pencil-simple' });
  }
  if (!bisecting && !detached) {
    add(`Reset ${targetLabel} to here…`, () => openResetSheet(sha, subject), { icon: 'arrow-counter-clockwise' });
  }
  if (!primary && !onTip && !bisecting && !detached) {
    add(`Rebase ${targetLabel} onto this commit`, () => runConflictable('lane.rebase', lane, sha, 'rebase',
      `Rebased ${targetLabel} onto ${sha.slice(0, 7)}`), { icon: 'arrow-counter-clockwise' });
  }
  if (!primary && !bisecting && !detached) {
    add('Edit history from here…', () => openEditHistorySheet(sha), { icon: 'list' });
  }
  if (!primary && !bisecting) {
    add('Bisect from here…', () => openCommitBisectSheet(lane, sha), { icon: 'magnifying-glass' });
  }
  if (bisecting) {
    const biLane = laneByIndex(state.board?.bisectLaneIndex)
      || (lane && !lane.isPrimary ? lane : state.board?.lanes?.find((l) => !l.isPrimary))
      || lane;
    add('Mark Good', () => markBisectCommit(biLane, 'good', sha), { icon: 'check-circle' });
    add('Mark Bad', () => markBisectCommit(biLane, 'bad', sha), { icon: 'warning-circle' });
    add('Skip commit', () => markBisectCommit(biLane, 'skip', sha), { icon: 'arrows-clockwise' });
    add('Bisect…', () => openBisectSheet(biLane), { icon: 'magnifying-glass' });
  }
  addSep();
  add('Create tag…', () => openCreateTagSheet(sha), { icon: 'star' });
  add('Create patch…', () => openCreatePatchSheet(sha, subject), { icon: 'files' });
  if (openFilePath && !bisecting) {
    const base = openFilePath.split('/').pop() || openFilePath;
    add(`Restore ${base}`, () => restoreFileAtCommit(sha, openFilePath), { icon: 'files' });
  }
  const tagNames = (state.board?.commits?.find((c) => c.id === sha)?.refs || [])
    .filter((r) => r.tag)
    .map((r) => r.name);
  if (tagNames.length) {
    addSep();
    for (const name of tagNames) {
      add(`Delete tag ${name}…`, () => openDeleteTagSheet(name), { icon: 'x', danger: true });
    }
  }
  attachCtxMenu(menu);
}

async function restoreFileAtCommit(sha, filePath) {
  const lane = requireSelectedLane();
  if (!lane) return;
  await runGit('lane.restoreFile', lane.index, `Restored ${filePath}`, 'restoreFile', null, { sha, path: filePath });
}

function openPushAllSheet(lane) {
  if (!lane) return;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="push-all-title">
      <div class="eyebrow">${iconHTML('arrow-up', 'sm')}Push all</div>
      <h1 id="push-all-title">Push every local branch</h1>
      <p>Runs <span class="mono">git push --all</span> from ${esc(lane.name)}. Tags stay on Push tags…</p>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Push all branches</button>
      </div>
    </form>`);
  el.sheetLayer.querySelector('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    closeSheet();
    await runGit('lane.pushAll', lane.index, 'Pushed all branches', 'pushAll');
  });
}

function openCleanSheet(lane) {
  const selectedPath = state.filePane?.path || state.changes?.path || '';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="clean-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Clean untracked</div>
      <h1 id="clean-title">Remove untracked files</h1>
      <p>Tracked WIP is untouched — use Discard for that.</p>
      <div class="list">
        <label class="list-row compact choice"><input type="radio" name="scope" value="tree" checked /><div class="name">Entire worktree<small>git clean -fd in ${esc(lane.name)}</small></div></label>
        <label class="list-row compact choice"><input type="radio" name="scope" value="path" ${selectedPath ? '' : 'disabled'} /><div class="name">Selected path<small>${selectedPath ? esc(selectedPath) : 'Open a file first'}</small></div></label>
      </div>
      <label class="check"><input type="checkbox" name="ack" /> I get it. Delete untracked files.</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit" disabled data-clean-submit>Clean</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const submit = form.querySelector('[data-clean-submit]');
  form.querySelector('[name=ack]')?.addEventListener('change', (e) => { submit.disabled = !e.target.checked; });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!form.querySelector('[name=ack]')?.checked) return;
    const scope = form.querySelector('[name=scope]:checked')?.value || 'tree';
    const paths = scope === 'path' && selectedPath ? [selectedPath] : null;
    closeSheet();
    await runGit('lane.clean', lane.index, paths ? `Cleaned ${selectedPath}` : 'Cleaned untracked files', 'clean', null, { force: true, paths });
  });
}

function requireSelectedLane() {
  const lane = laneByIndex(state.selectedLane);
  if (!lane) {
    toast('Select a lane first', 'bad');
    return null;
  }
  return lane;
}

async function checkoutCommit(sha) {
  const lane = requireSelectedLane();
  if (!lane || lane.isPrimary) return;
  await runGit('lane.checkoutCommit', lane.index, `Checked out ${sha.slice(0, 7)} (detached)`, 'checkoutCommit', null, sha);
}

function openBranchNameSheet({
  mode = 'branch',
  sha = '',
  title = 'Create branch',
  eyebrow = 'Create branch',
  iconName = 'git-branch',
  defaultName = '',
  submitLabel = 'Create branch',
} = {}) {
  const lane = requireSelectedLane();
  if (!lane) return;
  const tip = String(sha || lane.head || '').trim();
  if (!tip) {
    toast('No commit to branch from', 'bad');
    return;
  }
  const canCheckout = mode === 'branch' && !lane.isPrimary && !lane.dirty && !boardBisecting();
  const shortTip = /^[0-9a-f]{7,40}$/i.test(tip) ? tip.slice(0, 7) : tip;
  const noCheckoutNote = mode === 'branch' && !canCheckout
    ? (lane.isPrimary
      ? 'Creates the branch without switching Protected.'
      : lane.dirty
        ? 'Creates the branch without checking out (working tree has local changes).'
        : 'Creates the branch without checking out while bisecting.')
    : '';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="branch-name-title">
      <div class="eyebrow">${iconHTML(iconName, 'sm')}${esc(eyebrow)}</div>
      <h1 id="branch-name-title">${esc(title)}</h1>
      <p>Starts at <span class="mono">${esc(shortTip)}</span>.</p>
      <label class="field">Branch name<input name="name" class="input mono" value="${esc(defaultName)}" required autofocus /></label>
      ${canCheckout ? '<label class="check"><input type="checkbox" name="checkout" checked /> Check out in this lane</label>' : ''}
      ${noCheckoutNote ? `<p class="lede">${esc(noCheckoutNote)}</p>` : ''}
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">${esc(submitLabel)}</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const input = form.querySelector('[name=name]');
  const submitBtn = form.querySelector('[type=submit]');
  input.focus();
  input.select();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name || submitBtn.disabled) return;
    const checkout = canCheckout && Boolean(form.querySelector('[name=checkout]')?.checked);
    submitBtn.disabled = true;
    try {
      const channel = mode === 'copy' ? 'lane.copyBranch' : 'lane.branchAtCommit';
      const payload = mode === 'copy' ? { name, sha: tip } : { sha: tip, name, checkout };
      const board = await invoke(channel, ...pin(lane.index, payload));
      closeSheet();
      if (settleBoard(state.store.activeId, state.board?.root, board)) {
        toast(mode === 'copy' ? `Copied to ${name}` : `Created ${name}`, 'ok');
      }
    } catch {
      submitBtn.disabled = false;
      input.focus();
    }
  });
}

async function createBranchAtCommit(sha) {
  const lane = requireSelectedLane();
  if (!lane) return;
  const tip = String(sha || lane.head || '').trim();
  if (!tip) {
    toast('No commit to branch from', 'bad');
    return;
  }
  openBranchNameSheet({
    mode: 'branch',
    sha: tip,
    title: `Branch at ${tip.slice(0, 7)}`,
    eyebrow: 'Create branch',
    iconName: 'git-branch',
    defaultName: `feat/from-${tip.slice(0, 7)}`,
    submitLabel: 'Create branch',
  });
}

async function copyBranchAtCommit(sha) {
  const lane = requireSelectedLane();
  if (!lane?.branch) {
    toast('No branch to copy', 'bad');
    return;
  }
  openBranchNameSheet({
    mode: 'copy',
    sha,
    title: `Copy ${lane.branch}`,
    eyebrow: 'Create branch copy',
    iconName: 'git-fork',
    defaultName: `${lane.branch}-copy`,
    submitLabel: 'Create copy',
  });
}

async function markBisectCommit(lane, which, sha) {
  if (!lane || lane.isPrimary) return;
  try {
    const board = await invoke('bisect.mark', ...pin(lane.index, which, sha));
    settleBoard(state.store.activeId, state.board?.root, board);
    const out = board?.bisectOut || '';
    if (/first '?bad'? commit/i.test(out)) {
      openBisectCulpritSheet(lane, out);
      return;
    }
    toast(out ? out.split('\n')[0] : `Marked ${sha.slice(0, 7)} ${which}`, 'ok');
  } catch { /* toasted */ }
}

function openCommitBisectSheet(lane, sha) {
  if (!lane || lane.isPrimary) return;
  const short = sha.slice(0, 7);
  const dirtyNote = lane.dirty
    ? `<p class="lede bad">Commit or stash local changes on ${esc(lane.name)} before bisecting — git needs a clean tree to check out the midpoint.</p>`
    : '';
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="commit-bisect-title">
      <div class="eyebrow">${iconHTML('magnifying-glass', 'sm')}Bisect from commit</div>
      <h1 id="commit-bisect-title">Mark ${esc(short)}</h1>
      <p>Start bisecting on <span class="mono">${esc(lane.name)}</span> by marking this commit Bad or Good, then right-click a second commit to mark the opposite bound.</p>
      ${dirtyNote}
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn" type="button" data-start-bisect="good">Mark Good &amp; start</button>
        <button class="btn primary" type="button" data-start-bisect="bad">Mark Bad &amp; start</button>
      </div>
    </form>`);
  el.sheetLayer.querySelectorAll('[data-start-bisect]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.startBisect;
      closeSheet();
      try {
        const opts = kind === 'good' ? { good: sha } : { bad: sha };
        const board = await invoke('bisect.start', ...pin(lane.index, opts));
        settleBoard(state.store.activeId, state.board?.root, board);
        toast(`Marked ${short} ${kind} — right-click a ${kind === 'good' ? 'bad' : 'good'} commit next`, 'ok');
      } catch { /* toasted */ }
    });
  });
}

async function openCreatePatchSheet(sha, subject) {
  const short = sha.slice(0, 7);
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="patch-title">
      <div class="eyebrow">${iconHTML('files', 'sm')}Create patch</div>
      <h1 id="patch-title">${esc(short)}${subject ? ` · ${esc(subject)}` : ''}</h1>
      <p data-patch-status>Formatting patch…</p>
      <pre class="patch-preview" data-patch-preview hidden></pre>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn" type="button" data-patch-copy disabled>Copy patch</button>
        <button class="btn primary" type="button" data-patch-save disabled>Save .patch…</button>
      </div>
    </form>`);
  const modal = el.sheetLayer.querySelector('.modal');
  const statusEl = modal?.querySelector('[data-patch-status]');
  const preEl = modal?.querySelector('[data-patch-preview]');
  const copyBtn = modal?.querySelector('[data-patch-copy]');
  const saveBtn = modal?.querySelector('[data-patch-save]');
  try {
    const res = await invoke('commit.formatPatch', ...pin(sha));
    if (!modal?.isConnected) return;
    if (res?.empty) {
      if (statusEl) {
        statusEl.className = 'lede';
        statusEl.textContent = 'This commit has no diff (empty or merge commit).';
      }
      return;
    }
    const patchText = String(res?.patch || '');
    const filename = String(res?.filename || `${short}.patch`);
    if (statusEl) {
      statusEl.className = 'mono';
      statusEl.textContent = filename;
    }
    if (preEl) {
      preEl.textContent = patchText.length > 16000 ? `${patchText.slice(0, 16000)}\n…` : patchText;
      preEl.hidden = false;
    }
    if (copyBtn) {
      copyBtn.disabled = false;
      copyBtn.addEventListener('click', () => {
        copyText(patchText, 'patch');
        closeSheet();
      });
    }
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.addEventListener('click', async () => {
        try {
          const saved = await invoke('os.savePatch', { filename, content: patchText });
          if (saved?.saved) {
            closeSheet();
            toast(`Saved ${filename}`, 'ok');
          }
        } catch { /* toasted by invoke */ }
      });
    }
  } catch (err) {
    if (statusEl) {
      statusEl.className = 'lede bad';
      statusEl.textContent = err?.message || 'Could not format patch.';
    }
  }
}

async function cherryPickCommit(sha) {
  const lane = requireSelectedLane();
  if (!lane) return;
  await runConflictable('lane.cherryPick', lane, sha, 'cherryPick', `Cherry-picked ${sha.slice(0, 7)}`);
}

function openRevertCommitSheet(sha, subject) {
  const lane = requireSelectedLane();
  if (!lane) return;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="revert-commit-title">
      <div class="eyebrow">${iconHTML('git-commit', 'sm')}Revert commit</div>
      <h1 id="revert-commit-title">Creates a new commit</h1>
      <p>Undoes <span class="mono">${esc(sha.slice(0, 7))}</span>${subject ? ` · ${esc(subject)}` : ''} without rewriting history. Conflicts use the Conflict sheet.</p>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Revert commit</button>
      </div>
    </form>`);
  el.sheetLayer.querySelector('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    closeSheet();
    await runConflictable('lane.revertCommit', lane, sha, 'revertCommit', `Reverted ${sha.slice(0, 7)}`);
  });
}

async function amendTip() {
  const lane = requireSelectedLane();
  if (!lane) return;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="amend-title">
      <div class="eyebrow">${iconHTML('pencil-simple', 'sm')}Amend</div>
      <h1 id="amend-title">Amend tip on ${esc(lane.name)}</h1>
      <p>Rewrites this tip. If it is already on a remote, the next Push will need force-with-lease.</p>
      <label>Message<textarea name="msg" rows="3" required></textarea></label>
      <label class="check"><input type="checkbox" name="noEdit" /> Keep the current message</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Amend</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const tip = state.board?.commits?.find((c) => c.id === lane.head);
  if (tip?.subject) form.querySelector('[name=msg]').value = tip.subject;
  form.querySelector('[name=noEdit]')?.addEventListener('change', (e) => {
    form.querySelector('[name=msg]').disabled = e.target.checked;
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const noEdit = Boolean(form.querySelector('[name=noEdit]')?.checked);
    const message = String(form.querySelector('[name=msg]')?.value || '').trim();
    closeSheet();
    // Amend folds staged changes into the tip: same checks as a commit. A kept message isn't restyled.
    const tabId = state.store.activeId;
    const root = state.board?.root;
    await drainWipBeforeOp(tabId, lane.index);
    const checked = await commitPreflight(lane, noEdit ? (tip?.subject || '') : message, [], { secretsOnly: noEdit });
    if (checked == null) return;
    if (state.store.activeId !== tabId || state.board?.root !== root) {
      toast('Switched projects, so nothing was amended.', 'warn');
      return;
    }
    await runGit('lane.amend', lane.index, 'Amended tip', 'amend', null, { message: noEdit ? '' : checked, noEdit });
  });
}

function openResetSheet(sha, subject, opts = {}) {
  const lane = requireSelectedLane();
  if (!lane) return;
  const short = sha.slice(0, 7);
  const allowHard = !lane.isPrimary || opts.allowHardOnPrimary;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="reset-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Reset to commit</div>
      <h1 id="reset-title">${esc(short)}${subject ? ` · ${esc(subject)}` : ''}</h1>
      <p>Moves the tip of <span class="mono">${esc(lane.branch || lane.name)}</span>. Soft keeps index; Mixed unstages; Hard discards WIP${opts.allowHardOnPrimary ? ' on Protected' : ''}.</p>
      <div class="mode" data-reset-modes>
        <label class="check"><input type="radio" name="mode" value="soft" /> <span><strong>Soft</strong> — keep staged + working tree</span></label>
        <label class="check"><input type="radio" name="mode" value="mixed" checked /> <span><strong>Mixed</strong> — keep files, unstage</span></label>
        ${allowHard ? '<label class="check"><input type="radio" name="mode" value="hard" /> <span><strong>Hard</strong> — discard all local changes</span></label>' : ''}
        <details>
          <summary>More…</summary>
          <label class="check"><input type="radio" name="mode" value="merge" /> <span><strong>Merge</strong> — keep non-overlapping WIP</span></label>
          <label class="check"><input type="radio" name="mode" value="keep" /> <span><strong>Keep</strong> — abort if WIP overlaps</span></label>
        </details>
      </div>
      <div class="reset-risks" data-reset-risks></div>
      <label class="check" data-hard-unlock hidden><input type="checkbox" name="ack" /> I get it. Hard-reset and discard WIP.</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit" data-reset-submit>Reset mixed</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const submit = form.querySelector('[data-reset-submit]');
  const unlock = form.querySelector('[data-hard-unlock]');
  const risks = form.querySelector('[data-reset-risks]');
  const dirty = Number(lane.dirty || 0);
  const sync = () => {
    const mode = form.querySelector('[name=mode]:checked')?.value || 'mixed';
    const hard = mode === 'hard';
    unlock.hidden = !hard;
    submit.textContent = hard ? 'Hard reset' : `Reset ${mode}`;
    submit.classList.toggle('danger', hard);
    submit.classList.toggle('primary', !hard);
    submit.disabled = hard && !form.querySelector('[name=ack]')?.checked;
    const rows = [];
    if (hard && dirty) rows.push(`WIP dirty · ${dirty} path${dirty === 1 ? '' : 's'} will be discarded on Hard`);
    if (lane.ahead > 0 || lane.unpushed > 0) rows.push('Tip may be on a remote · Push may need force-with-lease');
    if (lane.isPrimary && (mode === 'soft' || mode === 'mixed' || mode === 'hard')) {
      rows.push('Protected · published soft/mixed/hard may be refused');
    }
    risks.innerHTML = rows.map((r) => `<p class="reset-risk">${iconHTML('warning-circle', 'sm')}<span>${esc(r)}</span></p>`).join('');
  };
  form.querySelectorAll('[name=mode], [name=ack]').forEach((n) => n.addEventListener('change', sync));
  sync();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const mode = form.querySelector('[name=mode]:checked')?.value || 'mixed';
    if (mode === 'hard' && !form.querySelector('[name=ack]')?.checked) return;
    closeSheet();
    await runGit('lane.reset', lane.index, `Reset ${mode} to ${short}`, 'reset', {
      label: `reset ${mode}`,
      run: () => invoke('undo.restoreReset', ...pin(lane.index)),
    }, {
      sha,
      mode,
      ackHard: mode === 'hard',
    });
  });
}

async function openCreateTagSheet(sha) {
  const lane = requireSelectedLane();
  if (!lane) return;
  const tabId = state.store.activeId;
  const root = state.board?.root;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="tag-title">
      <div class="eyebrow">${iconHTML('star', 'sm')}Create tag</div>
      <h1 id="tag-title">Tag ${esc(sha.slice(0, 7))}</h1>
      <label>Name<input name="name" required autofocus placeholder="v1.2.3" /></label>
      <label>Annotation (optional)<textarea name="message" rows="2" placeholder="Leave empty for a lightweight tag"></textarea></label>
      <div data-tag-sign-slot></div>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn primary" type="submit">Create tag</button>
      </div>
    </form>`);
  const mySeq = sheetSeq;
  const form = el.sheetLayer.querySelector('form');
  form.querySelector('[name=name]')?.focus();
  invoke('tag.signingAvailable', ...pin()).then((canSign) => {
    if (!canSign || mySeq !== sheetSeq || !form.isConnected || state.store.activeId !== tabId || state.board?.root !== root) return;
    const slot = form.querySelector('[data-tag-sign-slot]');
    if (slot && !slot.childElementCount) {
      slot.innerHTML = '<label class="check"><input type="checkbox" name="signed" /> Sign this tag (uses your configured signing key)</label>';
    }
  }).catch(() => {});
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = String(form.querySelector('[name=name]')?.value || '').trim();
    const message = String(form.querySelector('[name=message]')?.value || '').trim();
    const signed = Boolean(form.querySelector('[name=signed]')?.checked);
    if (!name) return;
    closeSheet();
    await runGit('tag.create', lane.index, signed ? `Signed tag ${name}` : `Tagged ${name}`, 'tagCreate', null, { sha, name, message, signed });
  });
}

function openDeleteTagSheet(name, { remoteHint = false } = {}) {
  const lane = requireSelectedLane();
  if (!lane) return;
  const tag = String(name || '').trim();
  if (!tag) return;
  openSheet(`
    <form class="modal" role="dialog" aria-labelledby="deltag-title">
      <div class="eyebrow warn">${iconHTML('warning-circle', 'sm')}Delete tag</div>
      <h1 id="deltag-title">${esc(tag)}</h1>
      <p>Removes the local tag. Optionally delete it from <span class="mono">origin</span> too.</p>
      <label class="check"><input type="checkbox" name="remote" ${remoteHint ? 'checked' : ''} /> Also delete from origin</label>
      <label class="check"><input type="checkbox" name="ack" /> I get it. Delete this tag.</label>
      <div class="row-end">
        <button class="btn" type="button" data-close>Cancel</button>
        <button class="btn danger" type="submit" data-del-tag-go disabled>Delete tag</button>
      </div>
    </form>`);
  const form = el.sheetLayer.querySelector('form');
  const go = form.querySelector('[data-del-tag-go]');
  const sync = () => {
    go.disabled = !form.querySelector('[name=ack]')?.checked;
  };
  form.querySelector('[name=ack]')?.addEventListener('change', sync);
  sync();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!form.querySelector('[name=ack]')?.checked) return;
    const remote = Boolean(form.querySelector('[name=remote]')?.checked);
    closeSheet();
    await runGit('tag.delete', lane.index, remote ? `Deleted ${tag} (local + origin)` : `Deleted ${tag}`, 'tagDelete', null, { name: tag, remote });
  });
}

function openTagCtxMenu(x, y, name) {
  const { menu, add } = ctxMenuAt(x, y);
  add('Copy name', () => copyText(name, 'tag name'), { icon: 'files' });
  add('Delete tag…', () => openDeleteTagSheet(name), { icon: 'x', danger: true });
  attachCtxMenu(menu);
}
el.graph.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (e.target.closest('[data-branch-name], [data-wip-msg], input, textarea')) return;
  const row = e.target.closest('[data-wip-lane], [data-commit]');
  if (!row || !el.graph.contains(row)) return;
  e.preventDefault();
  row.click();
});

el.openRepo.addEventListener('click', openRepo);
el.emptyRecents?.addEventListener('click', async (e) => {
  const remove = e.target.closest('[data-recent-remove]');
  if (remove) {
    await api.invoke('tabs.removeRecent', remove.dataset.recentRemove).catch(() => {});
    paintRecents();
    return;
  }
  const open = e.target.closest('[data-recent]');
  if (open) openRepoPath(open.dataset.recent);
});
// Drop a repo folder on the empty / New Tab screen to open it.
el.empty.addEventListener('dragover', (e) => {
  if (!api?.pathForFile || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  el.empty.classList.add('drop-over');
});
el.empty.addEventListener('dragleave', (e) => {
  if (!el.empty.contains(e.relatedTarget)) el.empty.classList.remove('drop-over');
});
el.empty.addEventListener('drop', (e) => {
  el.empty.classList.remove('drop-over');
  const file = e.dataTransfer?.files?.[0];
  if (!file || !api?.pathForFile) return;
  e.preventDefault();
  const path = api.pathForFile(file);
  if (path) openRepoPath(path);
});
el.cloneRepo?.addEventListener('click', openCloneSheet);
el.initRepo?.addEventListener('click', () => openInitSheet());
el.loadingRetry?.addEventListener('click', () => {
  const tab = activeTab();
  if (tab?.path) openRepoPath(tab.path);
});
el.loadingCloseTab?.addEventListener('click', () => {
  const tab = activeTab();
  if (tab) closeTab(tab);
});
el.branchOverview?.querySelector('[data-overview-back]')?.addEventListener('click', () => closeBranchOverview());
el.cleanup?.querySelector('[data-cleanup-back]')?.addEventListener('click', () => closeCleanup());
boot();
