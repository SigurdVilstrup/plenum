// First-run wizard overlay. Counted steps, real doctor scan, recipe write, and test lanes.

import {
  FIRST_RUN_LANE,
  FIRST_RUN_LANE_AGAIN,
  applyRecipeEdits,
  exposeEntries,
  firstRunDoneCount,
  firstRunSteps,
  firstRunSubId,
  firstRunSubs,
  hitsLookWired,
  laneBranchName,
  parsePort,
} from './first-run.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Mount the first-run dialog and return open / maybeStart helpers.
 * `api` supplies invoke, board access, and the existing open-folder flow.
 */
export function mountFirstRun(api) {
  const dialog = document.getElementById('first-run');
  if (!dialog) return { open: () => {}, maybeStart: () => {}, isOpen: () => false };

  const askEl = dialog.querySelector('#first-run-ask');
  const state = blankState();
  let offered = false;
  let busy = false;
  let watchTimer = 0;
  let watching = false;
  let guideTarget = null;
  let guideSelector = '';
  let guideTimer = 0;
  let guideMotion = Promise.resolve();
  const copyTimers = new WeakMap();
  let lastCopyMessage = '';
  let askSeq = 0;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function blankState() {
    return {
      path: null,
      step: 'repo',
      done: { download: true },
      copied: false,
      selfEdit: false,
      scan: null,
      run: '',
      expose: {},
      exposeKinds: {},
      recipeYaml: '',
      firstLane: null,
      secondLane: null,
      error: '',
    };
  }

  function isOpen() {
    return dialog.open;
  }

  function currentId() {
    if (!state.path || state.step === 'repo' || state.step === 'open') return 'repo';
    if (['recipe', 'ports', 'hits', 'wait', 'wired', 'write'].includes(state.step)) return 'recipe';
    return 'lane';
  }

  function railMark(id, index) {
    if (state.done[id]) return api.iconHTML('check-circle');
    return id === 'lane' ? api.iconHTML('power') : String(index + 1);
  }

  function subListHTML(subs, subNow) {
    const subAt = subs.findIndex(([sid]) => sid === subNow);
    return `<ol class="fr-subs" role="list">${subs.map(([sid, subLabel], si) => {
      const subCls = subAt >= 0 && si < subAt ? 'done' : (sid === subNow ? 'now' : '');
      const subMark = subCls === 'done' ? api.iconHTML('check') : '';
      const current = sid === subNow ? ' aria-current="step"' : '';
      return `<li class="${subCls}" data-sub="${api.esc(sid)}"${current} style="--i:${si}"><span class="fr-submark" aria-hidden="true">${subMark}</span><span>${api.esc(subLabel)}</span></li>`;
    }).join('')}</ol>`;
  }

  function paintSubState(list, subNow) {
    const rows = [...list.querySelectorAll(':scope > li')];
    const subAt = rows.findIndex((row) => row.dataset.sub === subNow);
    rows.forEach((row, si) => {
      const sid = row.dataset.sub;
      const subCls = sid === subNow ? 'now' : (subAt >= 0 && si < subAt ? 'done' : '');
      row.className = subCls;
      if (sid === subNow) row.setAttribute('aria-current', 'step');
      else row.removeAttribute('aria-current');
      const mark = row.querySelector('.fr-submark');
      if (mark) mark.innerHTML = subCls === 'done' ? api.iconHTML('check') : '';
    });
  }

  function waitMotion(el, ms, property) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        el.removeEventListener('transitionend', done);
        el.removeEventListener('animationend', done);
        resolve();
      };
      const done = (event) => {
        if (event.target !== el) return;
        if (property && event.type === 'transitionend' && event.propertyName !== property) return;
        finish();
      };
      el.addEventListener('transitionend', done);
      el.addEventListener('animationend', done);
      setTimeout(finish, ms);
    });
  }

  async function openSubs(list) {
    if (!list || reduceMotion()) return;
    list.style.blockSize = '0px';
    list.style.opacity = '0';
    list.getBoundingClientRect();
    list.style.blockSize = 'auto';
    list.style.opacity = '1';
    await waitMotion(list, 340, 'block-size');
    if (!list.isConnected) return;
    list.style.blockSize = '';
    list.style.opacity = '';
  }

  async function closeSubs(list) {
    if (!list) return;
    if (reduceMotion()) {
      list.remove();
      return;
    }
    list.style.blockSize = `${list.getBoundingClientRect().height}px`;
    list.getBoundingClientRect();
    list.classList.add('fr-subs-leave');
    list.style.blockSize = '0px';
    await waitMotion(list, 320, 'block-size');
    list.remove();
  }

  async function paintRail() {
    const items = firstRunSteps(state.path);
    const done = firstRunDoneCount(state.path, state.done);
    const current = currentId();
    const subNow = firstRunSubId(state.step);
    dialog.querySelector('#first-run-count').textContent = `${done}/${items.length}`;
    const meter = dialog.querySelector('#first-run-meter');
    meter.max = items.length;
    meter.value = done;
    const list = dialog.querySelector('#first-run-steps');
    const rows = [...list.querySelectorAll(':scope > li')];
    const same = rows.length === items.length && rows.every((row, i) => row.dataset.step === items[i][0]);
    if (!same) {
      list.innerHTML = items.map(([id, label], i) => {
        const cls = state.done[id] ? 'done' : (current === id ? 'now' : '');
        const subs = current === id && !state.done[id] ? firstRunSubs(state.path, id) : [];
        return `<li class="${cls}" data-step="${api.esc(id)}"><span class="fr-mark">${railMark(id, i)}</span><span>${api.esc(label)}</span>${subs.length ? subListHTML(subs, subNow) : ''}</li>`;
      }).join('');
      list.querySelectorAll('.fr-subs > li').forEach((row, i) => {
        row.dataset.sub = firstRunSubs(state.path, current)[i]?.[0] || '';
      });
      await openSubs(list.querySelector('.fr-subs'));
      return;
    }
    for (let i = 0; i < items.length; i++) {
      const [id, label] = items[i];
      const row = rows[i];
      const wasDone = row.classList.contains('done');
      row.className = state.done[id] ? 'done' : (current === id ? 'now' : '');
      if (!wasDone && state.done[id]) row.classList.add('fr-just-done');
      row.querySelector('.fr-mark').innerHTML = railMark(id, i);
      row.querySelector(':scope > span:nth-child(2)').textContent = label;
      const subs = current === id && !state.done[id] ? firstRunSubs(state.path, id) : [];
      const open = row.querySelector('.fr-subs');
      if (subs.length && !open) {
        row.insertAdjacentHTML('beforeend', subListHTML(subs, subNow));
        row.querySelectorAll('.fr-subs > li').forEach((sub, si) => {
          sub.dataset.sub = subs[si][0];
        });
        await openSubs(row.querySelector('.fr-subs'));
      } else if (subs.length && open) {
        open.querySelectorAll(':scope > li').forEach((sub, si) => {
          sub.dataset.sub = subs[si]?.[0] || sub.dataset.sub;
        });
        paintSubState(open, subNow);
      } else if (!subs.length && open) {
        await closeSubs(open);
      }
    }
  }

  function swapAsk(html) {
    askEl.innerHTML = html;
  }

  async function ask(html, { stay = false, keepGuide = false } = {}) {
    const seq = ++askSeq;
    stopWatch();
    if (stay && dialog.classList.contains('fr-pointing')) {
      if (!keepGuide) hideGuide();
    } else await clearGuide();
    if (seq !== askSeq) return;
    swapAsk(html);
    if (seq !== askSeq) return;
    await paintRail();
    if (seq !== askSeq) return;
    const focus = askEl.querySelector('[autofocus], button, input');
    focus?.focus();
  }

  function errorLine() {
    return state.error ? `<p class="fr-error" role="alert">${api.esc(state.error)}</p>` : '';
  }

  function copyControl(label, primary) {
    return `<span class="fr-copy">
      <button class="btn${primary ? ' primary' : ''}" type="button" command="--copy" commandfor="first-run-prompt"${primary ? ' autofocus' : ''}>${api.iconHTML('files', 'sm')}${api.esc(label)}</button>
      <span class="fr-tip" role="status"></span>
    </span>`;
  }

  function hitRows(hits) {
    const list = Array.isArray(hits) ? hits : [];
    if (!list.length) return '<div class="fr-hit"><code>No port lines found</code><code></code></div>';
    return list.slice(0, 12).map((hit) => {
      const loc = `${hit.path}:${hit.line || ''}`.replace(/:$/, '');
      const line = hit.lineText || hit.snippet || '';
      return `<div class="fr-hit"><code>${api.esc(loc)}</code><code>${api.esc(line)}</code></div>`;
    }).join('');
  }

  function showRepo() {
    state.step = 'repo';
    state.error = '';
    ask(`
      <h2 id="first-run-title">Open the repo you work in</h2>
      <p>The first lane should run your app. Setup writes <code>.plenum/lane.yaml</code>, then you start.</p>
      ${errorLine()}
      <div class="fr-choices">
        <button class="fr-choice lead" type="button" data-go="own" autofocus>
          <strong>Open my own repo</strong>
          <span>Four steps. Setup reads the start command and the ports, then the lane can start.</span>
        </button>
        <button class="fr-choice quiet" type="button" data-go="sample">
          <strong>Try the sample</strong>
          <span>A store, a backend, and a page. Use this when you want a lane running before you open your own folder.</span>
        </button>
      </div>
      <div class="fr-foot"><button class="btn" type="button" data-go="close">Close</button></div>
    `);
  }

  function openRoot() {
    return String(api.getBoard()?.root || '');
  }

  function sampleOpen() {
    return /plenum sample/i.test(openRoot());
  }

  function canUseOpen() {
    const sample = state.path === 'sample';
    if (!openRoot()) return false;
    if (sample) return sampleOpen();
    return !sampleOpen();
  }

  function showOpen() {
    const sample = state.path === 'sample';
    const useOpen = canUseOpen();
    state.step = 'open';
    state.done.repo = false;
    if (!sample) state.done.recipe = false;
    ask(`
      <h2 id="first-run-title">${sample ? 'Open the sample' : 'Open your repo'}</h2>
      <p>${sample
        ? (sampleOpen()
          ? 'This window already has the sample open. Continue with that folder, or open a different copy.'
          : 'Download the sample from plenum.sh/guides/try, unzip it, and keep origin.git next to Plenum Sample. Then open that folder.')
        : (useOpen
          ? `This window already has <code>${api.esc(openRoot().split(/[/\\\\]/).pop())}</code> open. Continue with that folder, or open a different one.`
          : 'Open the folder you already work in. Git is enough.')}</p>
      ${errorLine()}
      <div class="fr-foot">
        <button class="btn" type="button" data-go="repo">Back</button>
        ${sample ? '<button class="btn" type="button" data-go="download-sample">Download the sample</button>' : ''}
        ${useOpen ? '' : `<button class="btn primary" type="button" data-go="opened" autofocus>${sample ? 'Open the sample folder' : 'Open folder…'}</button>`}
        ${useOpen ? '<button class="btn" type="button" data-go="opened">Open a different folder…</button>' : ''}
        ${useOpen ? '<button class="btn primary" type="button" data-go="use-open" autofocus>Use this repo</button>' : ''}
      </div>
    `);
  }

  function showCommand() {
    state.step = 'recipe';
    ask(`
      <h2 id="first-run-title">How does the app start?</h2>
      <p>Lane setup reads the repo and proposes a command. Use <code>{port.web}</code> if the process should bind the lane port.</p>
      ${errorLine()}
      <label class="fr-field">Start command
        <input id="first-run-run" type="text" value="${api.esc(state.run)}" autofocus>
      </label>
      <div class="fr-foot">
        <button class="btn" type="button" data-go="open">Back</button>
        <button class="btn primary" type="button" data-go="ports">Continue</button>
      </div>
    `);
  }

  function showPorts() {
    state.step = 'ports';
    const rows = Object.entries(state.expose);
    const fields = rows.length
      ? `<div class="fr-ports">${rows.map(([name, port], i) => `
          <div>
            <label for="first-run-port-${api.esc(name)}">${api.esc(name)}</label>
            <input id="first-run-port-${api.esc(name)}" name="${api.esc(name)}" type="text" inputmode="numeric" value="${api.esc(String(port))}"${i === 0 ? ' autofocus' : ''}>
          </div>`).join('')}</div>`
      : '<p>The scan did not name a port. Continue, and Plenum will still look for hardcoded ports.</p>';
    ask(`
      <h2 id="first-run-title">Which ports do the services use today?</h2>
      <p>${rows.length
        ? `The scan found ${rows.length} named port${rows.length === 1 ? '' : 's'}. Protected keeps these ports. Each new lane moves every named port up by the recipe offset.`
        : 'No listener showed up in the start command. You can still continue.'}</p>
      ${errorLine()}
      ${fields}
      <div class="fr-foot">
        <button class="btn" type="button" data-go="command">Back</button>
        <button class="btn primary" type="button" data-go="hits"${rows.length ? '' : ' autofocus'}>Continue</button>
      </div>
    `);
  }

  function showHits(lookedAgain) {
    state.step = 'hits';
    const hits = state.scan?.hits || [];
    const n = hits.length;
    ask(`
      <h2 id="first-run-title">${n ? 'These lines hardcode a port' : 'No hardcoded ports found'}</h2>
      <p>${lookedAgain
        ? `Plenum looked again. ${n} line${n === 1 ? '' : 's'} still hardcode a port.`
        : (n
          ? 'Writing <code>.plenum/lane.yaml</code> does not change them. Each lane needs the app to read the ports Plenum injects.'
          : 'The scan found no hardcoded ports. Write the recipe next.')}</p>
      ${n ? `<div class="fr-hits">${hitRows(hits)}</div>
      <p class="fr-note">Plenum does not edit your code. This pass can stay uncommitted until the lanes have run.</p>
      <pre class="fr-prompt" id="first-run-prompt" tabindex="0">${api.esc(state.scan?.agentPrompt || '')}</pre>` : ''}
      ${errorLine()}
      <div class="fr-foot">
        <button class="btn" type="button" data-go="ports-back">Back</button>
        ${n ? `<button class="btn" type="button" data-go="self">I'll change the lines</button>
        <button class="btn" type="button" data-go="check">Check again</button>
        ${copyControl('Copy prompt', true)}` : '<button class="btn primary" type="button" data-go="write" autofocus>Continue</button>'}
      </div>
    `);
  }

  function watchStatus(hits) {
    const n = Array.isArray(hits) ? hits.length : 0;
    if (!n) return 'Watching the files. No hardcoded ports right now.';
    return `Watching the files. ${n} line${n === 1 ? '' : 's'} still hardcode a port.`;
  }

  function showWait() {
    state.step = 'wait';
    const hits = state.scan?.hits || [];
    ask(`
      <h2 id="first-run-title">${state.copied ? 'Paste the prompt' : 'Change the lines'}</h2>
      <p>${state.copied
        ? 'The prompt is copied. Paste it into your agent. Plenum keeps checking the files. This pass can stay uncommitted until the lanes have run.'
        : 'Change the lines so they read the lane ports, and keep today’s numbers as the fallback. Plenum keeps checking the files.'}</p>
      <div class="fr-watch">
        <i class="spinner" aria-hidden="true"></i>
        <span id="first-run-watch" role="status">${api.esc(watchStatus(hits))}</span>
        <button class="iconbtn fr-check" type="button" data-go="check" title="Check again" aria-label="Check again">${api.iconHTML('arrows-clockwise', 'sm')}</button>
      </div>
      <div class="fr-hits" id="first-run-hits">${hitRows(hits)}</div>
      <pre class="fr-prompt" id="first-run-prompt" tabindex="0">${api.esc(state.scan?.agentPrompt || '')}</pre>
      ${errorLine()}
      <div class="fr-foot">
        <button class="btn" type="button" data-go="hits">Back</button>
        ${copyControl('Copy again', false)}
      </div>
    `);
    startWatch();
  }

  function showWired() {
    state.step = 'wired';
    const hits = state.scan?.hits || [];
    ask(`
      <h2 id="first-run-title">${hits.length ? 'The lines read the lane ports' : 'The hardcoded ports are gone'}</h2>
      <p>${hits.length
        ? 'Plenum looked again. The old numbers are still in the files as fallbacks, so the scan still sees them. A lane start is the next check.'
        : 'Plenum looked again and found no hardcoded ports. Write the recipe next.'}</p>
      ${hits.length ? `<div class="fr-hits">${hitRows(hits)}</div>` : ''}
      ${errorLine()}
      <div class="fr-foot"><button class="btn primary" type="button" data-go="write" autofocus>Write the recipe</button></div>
    `);
  }

  function showWrite() {
    state.step = 'write';
    const exists = Boolean(api.getBoard()?.hasManifest);
    ask(`
      <h2 id="first-run-title">${exists ? 'The recipe is already here' : 'Write the recipe'}</h2>
      <p>${exists
        ? 'This checkout already has <code>.plenum/lane.yaml</code>. The test lane uses the files on this checkout, including wiring that is still uncommitted.'
        : 'This writes <code>.plenum/lane.yaml</code>. Leave it uncommitted until both lanes have run. The test lane uses the files on this checkout.'}</p>
      ${errorLine()}
      <div class="fr-foot"><button class="btn primary" type="button" data-go="wrote" autofocus>${exists ? 'Continue' : 'Write .plenum/lane.yaml'}</button></div>
    `);
  }

  function showName() {
    state.step = 'name';
    ask(`
      <h2 id="first-run-title">Name the new lane</h2>
      <p>${state.path === 'sample'
        ? 'Plenum makes a worktree on a new branch. The sample already has a recipe.'
        : 'Plenum makes a worktree on a new branch from this checkout, including wiring that is still uncommitted.'}</p>
      ${errorLine()}
      <label class="fr-field">Name
        <input id="first-run-lane" type="text" value="${api.esc(FIRST_RUN_LANE)}" autofocus>
      </label>
      <div class="fr-foot"><button class="btn primary" type="button" data-go="created">Create</button></div>
    `);
  }

  function showStart() {
    const sample = state.path === 'sample';
    state.step = 'start';
    const stay = dialog.classList.contains('fr-pointing');
    return ask(`
      <h2 id="first-run-title">Start the lane</h2>
      <p>${sample
        ? 'Start this lane. Plenum starts one shared store, one shared backend, and this page.'
        : 'Start runs this checkout, including the wiring, on this lane’s ports. The protected checkout stays as it is.'}</p>
      ${sample && api.getBoard()?.manifestSummary?.resourcesValid ? `
        <div class="fr-hits">
          <div class="fr-hit"><span>infra</span><span>shared by every lane</span></div>
          <div class="fr-hit"><span>backend</span><span>borrowed</span></div>
          <div class="fr-hit"><span>web</span><span>runs in this lane</span></div>
        </div>` : ''}
      ${errorLine()}
      <div class="fr-foot"><button class="btn primary" type="button" data-go="started" autofocus>${api.iconHTML('power', 'sm')}Start</button></div>
    `, { stay, keepGuide: stay });
  }

  function liveLane(lane) {
    if (!lane) return null;
    return (api.getBoard()?.lanes || []).find((row) => row.index === lane.index) || lane;
  }

  function laneLinks(lane) {
    const live = liveLane(lane);
    const urls = live?.urls || {};
    const kinds = live?.urlKinds || {};
    return Object.entries(urls).map(([name, url]) => {
      let port = '';
      let host = '';
      try {
        const parsed = new URL(url);
        port = parsed.port;
        host = parsed.hostname;
      } catch { /* The URL still opens. */ }
      const kind = kinds[name] === 'frontend' ? 'Frontend' : kinds[name] === 'backend' ? 'Backend' : '';
      const icon = kinds[name] === 'frontend' ? 'browser' : kinds[name] === 'backend' ? 'hard-drives' : '';
      const hostLabel = host && host !== 'localhost' ? host : '';
      return { name, url, port, kind, icon, hostLabel };
    });
  }

  function linkRows(lane) {
    const rows = laneLinks(lane);
    if (!rows.length) return '<p class="fr-note">This lane has no browsable URL.</p>';
    return `<div class="fr-links">${rows.map((row) => `
      <button class="fr-link" type="button" data-open-url="${api.esc(row.url)}" aria-label="Open ${api.esc(row.kind || row.name)} at ${api.esc(row.url)}">
        <span class="fr-link-kind">${row.icon ? api.iconHTML(row.icon, 'sm') : ''}</span>
        <span class="fr-link-name">${api.esc(row.name)}</span>
        <span class="fr-link-role">${api.esc(row.kind)}</span>
        <span class="mono">${api.esc(row.hostLabel)}${row.port ? `:${api.esc(row.port)}` : ''}</span>
        ${api.iconHTML('arrow-square-out', 'sm')}
      </button>`).join('')}</div>`;
  }

  function loadHTML(title, steps) {
    const done = steps.filter((step) => step.state === 'done').length;
    const mark = (stateName) => {
      if (stateName === 'running') return '<i class="spinner btn-spin fr-load-spin" aria-hidden="true"></i>';
      if (stateName === 'done') return api.iconHTML('check-circle', 'sm');
      return api.iconHTML('circle-dashed', 'sm');
    };
    return `<div class="fr-load" role="status" aria-live="polite">
      <div class="fr-load-head"><span>${api.esc(title)}</span><span class="mono">${done}/${steps.length}</span></div>
      <ol class="fr-load-steps">${steps.map((step) => `
        <li class="fr-load-step is-${api.esc(step.state)}">
          <span class="fr-load-mark" aria-hidden="true">${mark(step.state)}</span>
          <span>${api.esc(step.label)}</span>
        </li>`).join('')}</ol>
    </div>`;
  }

  function paintLoad(title, steps) {
    const host = askEl.querySelector('.fr-load');
    if (!host) return;
    host.outerHTML = loadHTML(title, steps);
  }

  function startSteps(lane, ready) {
    const live = liveLane(lane) || lane || {};
    const ports = Object.values(live.ports || {}).filter(Boolean);
    const waiting = ports.length ? `Waiting for ${ports.map((port) => `:${port}`).join(', ')}` : 'Waiting for the lane ports';
    const started = live.running || live.state === 'starting' || live.state === 'ready' || live.ready || ready;
    return [
      { label: 'Starting processes', state: started ? 'done' : 'running' },
      { label: waiting, state: ready ? 'done' : started ? 'running' : 'pending' },
      { label: 'Lane is ready', state: ready ? 'done' : 'pending' },
    ];
  }

  function createSteps(done) {
    return [
      { label: 'Copying this checkout', state: done ? 'done' : 'running' },
      { label: 'Lane is on the board', state: done ? 'done' : 'pending' },
    ];
  }

  function setBoardStartBusy(on) {
    const btn = document.querySelector('.lane-block.selected .lane-run [data-act="up"]');
    if (!btn) return;
    btn.classList.toggle('busy', on);
    btn.disabled = on;
  }

  function showProof() {
    state.step = 'proof';
    const name = state.firstLane?.name || 'the first lane';
    return ask(`
      <h2 id="first-run-title">One lane is running</h2>
      <p>${api.esc(name)} is up. Open the frontend and the backend. Then start a second lane. Both lanes have to stay up together.</p>
      ${linkRows(state.firstLane)}
      ${errorLine()}
      <div class="fr-foot"><button class="btn primary" type="button" data-go="second" autofocus>${api.iconHTML('power', 'sm')}Start a second lane</button></div>
    `, { stay: true });
  }

  function showDone() {
    state.step = 'done';
    const sample = state.path === 'sample';
    const first = liveLane(state.firstLane);
    const second = liveLane(state.secondLane);
    const cleanup = sample ? 'Stop and remove the lane' : 'Stop and remove the lanes';
    return ask(`
      <h2 id="first-run-title">${sample ? 'The lane is running' : 'Both lanes are running'}</h2>
      <p>${sample
        ? 'The page is on this lane. The store and the backend stayed shared. Open your own repo next, or stop and remove this lane.'
        : `${api.esc(first?.name || 'The first lane')} and ${api.esc(second?.name || 'the second lane')} are up on their own ports. Open a frontend and a backend, then stop and remove these lanes, or finish and remove them later.`}</p>
      ${sample ? linkRows(first) : `
        <div class="fr-lane-links">
          <p class="fr-note">${api.esc(first?.name || 'First lane')}</p>
          ${linkRows(first)}
          <p class="fr-note">${api.esc(second?.name || 'Second lane')}</p>
          ${linkRows(second)}
        </div>`}
      ${errorLine()}
      <div class="fr-foot">
        ${sample
          ? `<button class="btn" type="button" data-go="close">Finish</button><button class="btn" type="button" data-go="cleanup">${cleanup}</button><button class="btn primary" type="button" data-go="own-next" autofocus>Open my own repo</button>`
          : `<button class="btn" type="button" data-go="close">Finish</button><button class="btn primary" type="button" data-go="cleanup" autofocus>${cleanup}</button>`}
      </div>
    `);
  }

  /** Stop and remove the lanes this wizard created. Recipe and wiring stay. */
  async function cleanupLanes() {
    const paths = [state.secondLane?.path, state.firstLane?.path].filter(Boolean);
    await showBusy('Removing the lanes', paths.length > 1 ? 'Stopping and removing the setup lanes.' : 'Stopping and removing the setup lane.');
    for (const lanePath of paths) {
      const lane = (api.getBoard()?.lanes || []).find((row) => row.path === lanePath);
      if (!lane || lane.isPrimary) continue;
      if (lane.running) {
        const stopped = await api.invoke('lane.down', ...api.pin(lane.index));
        if (stopped?.needsConfirm) throw new Error('Stop the lane from the board first.');
        if (stopped) api.settleBoard(stopped);
      }
      const next = await api.invoke('lane.remove', ...api.pin(lane.index, { force: true, expectPath: lane.path }));
      api.settleBoard(next, { selectLane: 0 });
    }
    dialog.close();
  }

  function showBusy(title, detail, { stay = false, steps = null } = {}) {
    return ask(`
      <h2 id="first-run-title">${api.esc(title)}</h2>
      ${steps
        ? loadHTML(detail, steps)
        : `<p class="fr-busy"><i class="spinner" aria-hidden="true"></i>${api.esc(detail)}</p>`}
    `, { stay, keepGuide: stay });
  }

  async function waitForBoard(timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const board = api.getBoard();
      if (board?.root) return board;
      await sleep(120);
    }
    throw new Error('The repo did not open.');
  }

  async function scanRepo() {
    const board = api.getBoard();
    if (!board?.root) throw new Error('Open a repo first.');
    const scan = await api.invoke('repo.doctor', board.root, { features: ['ports'] });
    state.scan = scan;
    if (!state.run) state.run = scan?.proposed?.run || '';
    const rows = exposeEntries(scan?.proposed);
    // A later scan can clear hits and drop the proposed ports. Keep the ports the first scan named.
    if (rows.length) {
      for (const row of rows) {
        if (state.expose[row.name] == null) state.expose[row.name] = row.port;
        if (row.kind && !state.exposeKinds[row.name]) state.exposeKinds[row.name] = row.kind;
      }
      if (scan?.proposedYaml) state.recipeYaml = scan.proposedYaml;
    }
    return scan;
  }

  async function afterRepoOpen() {
    await showBusy('Opening the repo', 'Plenum is reading the checkout.');
    const board = await waitForBoard();
    state.done.repo = true;
    state.error = '';
    if (state.path === 'sample') {
      if (!board.hasManifest) throw new Error('That folder is not the sample. Open the Plenum Sample folder.');
      showName();
      return;
    }
    await showBusy('Reading the repo', 'Plenum is scanning for hardcoded ports.');
    await scanRepo();
    if (board.hasManifest && hitsLookWired(state.scan?.hits)) {
      state.done.recipe = true;
      showName();
      return;
    }
    if (board.hasManifest) {
      if (hitsLookWired(state.scan?.hits)) {
        state.done.recipe = true;
        showName();
      } else showHits(false);
      return;
    }
    showCommand();
  }

  function readCommand() {
    const input = dialog.querySelector('#first-run-run');
    const run = String(input?.value || '').trim();
    if (!run) throw new Error('Enter the command that starts the app.');
    state.run = run;
  }

  function readPorts() {
    const next = {};
    for (const name of Object.keys(state.expose)) {
      const input = dialog.querySelector(`#first-run-port-${CSS.escape(name)}`);
      const port = parsePort(input?.value);
      if (port == null) throw new Error(`Enter a port for ${name}.`);
      next[name] = port;
    }
    state.expose = next;
  }

  async function checkAgain() {
    await scanRepo();
    if (hitsLookWired(state.scan?.hits)) showWired();
    else if (state.copied || state.selfEdit) {
      if (state.step === 'wait') {
        paintWaitHits();
        startWatch();
      } else showWait();
    } else showHits(true);
  }

  async function writeRecipe() {
    const board = api.getBoard();
    if (!board?.root) throw new Error('Open a repo first.');
    if (!board.hasManifest) {
      const scan = state.scan || await scanRepo();
      if (!scan?.proposedYaml && !state.run) throw new Error('Lane setup could not propose a start command.');
      const yaml = applyRecipeEdits(state.recipeYaml || scan.proposedYaml || `version: 1\nrun: ${state.run}\n`, {
        run: state.run,
        expose: state.expose,
        kinds: state.exposeKinds,
      });
      const next = await api.invoke('repo.acceptManifest', yaml, board.root);
      api.settleBoard(next);
      refreshGuide();
    }
    state.done.recipe = true;
    showName();
  }

  async function createFromCheckout(name) {
    const parsed = laneBranchName(name);
    if (!parsed) throw new Error('Use a short lane name with letters, numbers, dots, or dashes.');
    const board = await api.invoke('lane.create', ...api.pin({
      name: parsed.feature,
      branch: parsed.branch,
      fromWorkingTree: true,
    }));
    api.settleBoard(board, { selectLane: board.lanes.find((l) => l.branch === parsed.branch)?.index });
    refreshGuide();
    const created = board.lanes.find((l) => l.branch === parsed.branch) || board.lanes[board.lanes.length - 1];
    if (!created || created.isPrimary) throw new Error('The lane was not created.');
    return created;
  }

  function stopWatch() {
    watching = false;
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = 0;
  }

  function startWatch() {
    stopWatch();
    watching = true;
    watchTimer = setInterval(() => { quietCheck(); }, 1600);
  }

  function paintWaitHits() {
    const hits = state.scan?.hits || [];
    const status = dialog.querySelector('#first-run-watch');
    const list = dialog.querySelector('#first-run-hits');
    if (status) status.textContent = watchStatus(hits);
    if (list) list.innerHTML = hitRows(hits);
  }

  async function quietCheck() {
    if (!watching || busy || state.step !== 'wait') return;
    const root = api.getBoard()?.root;
    if (!root) return;
    try {
      const scan = await api.invoke('repo.doctor', root, { features: ['ports'] });
      if (!watching || state.step !== 'wait') return;
      state.scan = scan;
      if (hitsLookWired(scan?.hits)) {
        stopWatch();
        showWired();
        return;
      }
      paintWaitHits();
    } catch {
      /* The next tick tries again. */
    }
  }

  function hideGuide() {
    const guide = dialog.querySelector('#first-run-guide');
    if (guide) {
      guide.hidden = true;
      guide.classList.remove('below', 'under');
    }
    guideTarget?.classList.remove('fr-guide-hit');
    guideTarget = null;
    guideSelector = '';
    if (guideTimer) clearInterval(guideTimer);
    guideTimer = 0;
  }

  /** Board paints replace the pointed control, so look it up again. */
  function refreshGuide() {
    if (!guideSelector || dialog.querySelector('#first-run-guide')?.hidden) return;
    const target = document.querySelector(guideSelector);
    if (!target) return;
    if (guideTarget && guideTarget !== target) guideTarget.classList.remove('fr-guide-hit');
    guideTarget = target;
    target.classList.add('fr-guide-hit');
    placeGuide(target);
  }

  function queueGuide(task) {
    const run = guideMotion.then(task, task);
    guideMotion = run.catch(() => {});
    return run;
  }

  function waitForSlide(ms) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        dialog.removeEventListener('transitionend', onEnd);
        resolve();
      };
      const onEnd = (event) => {
        if (event.target === dialog && event.propertyName === 'transform') finish();
      };
      dialog.addEventListener('transitionend', onEnd);
      setTimeout(finish, ms + 80);
    });
  }

  /** Move the sheet between center and the pointing rest. Margin auto cannot interpolate. */
  async function slideDialog(pointing) {
    const already = dialog.classList.contains('fr-pointing');
    dialog.style.transition = 'none';
    dialog.style.transform = 'none';
    const clearSlide = () => {
      dialog.style.transition = '';
      dialog.style.transform = '';
    };
    if (already === pointing) {
      clearSlide();
      return;
    }
    const from = dialog.getBoundingClientRect().left;
    dialog.classList.toggle('fr-pointing', pointing);
    if (reduceMotion() || !dialog.open) {
      clearSlide();
      return;
    }
    const to = dialog.getBoundingClientRect().left;
    const dx = Math.round(from - to);
    if (!dx) {
      clearSlide();
      return;
    }
    dialog.style.transform = `translateX(${dx}px)`;
    dialog.getBoundingClientRect();
    const ms = pointing ? 320 : 280;
    const ease = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
    dialog.style.transition = `transform ${ms}ms ${ease}`;
    dialog.style.transform = 'translateX(0px)';
    await waitForSlide(ms);
    dialog.style.transition = '';
    dialog.style.transform = '';
  }

  function clearGuide() {
    return queueGuide(async () => {
      hideGuide();
      if (dialog.classList.contains('fr-pointing')) await slideDialog(false);
      else {
        dialog.style.transition = '';
        dialog.style.transform = '';
      }
    });
  }

  function placeGuide(target) {
    const guide = dialog.querySelector('#first-run-guide');
    if (!guide || !target) return;
    // The open dialog is the containing block, so viewport points are shifted into it.
    const origin = dialog.getBoundingClientRect();
    const strip = target.closest('.lane-run');
    guide.classList.remove('below', 'under');
    if (strip) {
      const hit = target.getBoundingClientRect();
      // Sit under the Start button itself. The label stays beside the arrow so it does not cover the next section.
      guide.classList.add('under');
      guide.style.left = `${Math.round(hit.left + hit.width / 2 - 7 - origin.left)}px`;
      guide.style.top = `${Math.round(hit.bottom + 6 - origin.top)}px`;
      return;
    }
    const box = target.getBoundingClientRect();
    guide.style.left = `${Math.round(box.right + 10 - origin.left)}px`;
    guide.style.top = `${Math.round(box.top + box.height / 2 - 12 - origin.top)}px`;
  }

  /** Shift the wizard aside and point at a board control. */
  async function showGuide(selector, label) {
    const aside = dialog.classList.contains('fr-pointing');
    if (aside) hideGuide();
    else {
      await clearGuide();
      await sleep(40);
    }
    const target = document.querySelector(selector);
    if (!target) return;
    if (!aside) await queueGuide(() => slideDialog(true));
    guideSelector = selector;
    guideTarget = target;
    target.classList.add('fr-guide-hit');
    const guide = dialog.querySelector('#first-run-guide');
    const caption = guide?.querySelector('.fr-guide-label');
    if (caption) caption.textContent = label;
    if (guide) {
      guide.hidden = false;
      placeGuide(target);
    }
    // Board paints replace the lane buttons, so keep the outline on the live control.
    if (!guideTimer) guideTimer = setInterval(refreshGuide, 250);
  }

  async function waitRunning(index, timeout = 90000, onTick) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const root = api.getBoard()?.root;
      if (!root) throw new Error('The repo closed.');
      const board = await api.invoke('board.get', root, { tier: 'local' });
      api.settleBoard(board, { selectLane: index });
      refreshGuide();
      const lane = board.lanes.find((l) => l.index === index);
      if (lane?.state === 'failed') throw new Error(lane.error || 'The lane failed to start.');
      onTick?.(lane);
      if (lane?.ready || lane?.state === 'ready') return lane;
      await sleep(400);
    }
    throw new Error('The lane did not start.');
  }

  async function startLane(lane, title) {
    const board = api.getBoard();
    const opts = state.path === 'sample' && board?.manifestSummary?.resourcesValid
      ? { resources: ['web'] }
      : undefined;
    paintLoad(title, startSteps(lane, false));
    setBoardStartBusy(true);
    try {
      const res = await api.invoke('lane.up', ...api.pin(lane.index, opts || undefined));
      if (res?.unprepared) throw new Error(res.message || 'The worktree is not a lane yet.');
      if (res?.portInUse) throw new Error(res.message || 'A port is already in use.');
      if (res?.sharedError) throw new Error(res.message || 'Infrastructure failed.');
      if (res?.slotsExhausted) throw new Error(res.message || 'No free port slot.');
      if (res?.missingSecrets) throw new Error('This recipe needs secrets before Start.');
      if (res?.driftError) throw new Error(res.message || 'Migration check failed.');
      if (res?.drift) throw new Error('Shared database migrations need a decision before Start.');
      if (res?.resourcesInvalid) throw new Error(res.message || 'The resources in lane.yaml are invalid.');
      if (!res?.lanes) throw new Error('The lane did not start.');
      api.settleBoard(res, { selectLane: lane.index });
      refreshGuide();
      const live = (res?.lanes || []).find((row) => row.index === lane.index) || lane;
      paintLoad(title, startSteps(live, Boolean(live?.ready || live?.state === 'ready')));
      return await waitRunning(lane.index, 90000, (row) => {
        paintLoad(title, startSteps(row || lane, Boolean(row?.ready || row?.state === 'ready')));
      });
    } finally {
      setBoardStartBusy(false);
    }
  }

  async function run(go) {
    state.error = '';
    if (go === 'sample' || go === 'own') {
      state.path = go;
      showOpen();
      return;
    }
    if (go === 'use-open') {
      await afterRepoOpen();
      return;
    }
    if (go === 'download-sample') {
      await api.invoke('os.openExternal', 'https://plenum.sh/guides/try/plenum-sample.zip');
      showOpen();
      return;
    }
    if (go === 'open') {
      showOpen();
      return;
    }
    if (go === 'command') {
      showCommand();
      return;
    }
    if (go === 'repo') {
      showRepo();
      return;
    }
    if (go === 'opened') {
      const before = api.getBoard()?.root || '';
      await showBusy('Opening a folder', 'Choose the folder in the dialog.');
      await api.openRepo();
      const board = api.getBoard();
      if (!board?.root || (before && board.root === before)) {
        showOpen();
        return;
      }
      if (state.path === 'sample' && !/plenum sample/i.test(board.root)) {
        throw new Error('That folder is not the sample. Open the Plenum Sample folder.');
      }
      if (state.path === 'own' && /plenum sample/i.test(board.root)) {
        throw new Error('That folder is the sample. Open the repo you work in.');
      }
      await afterRepoOpen();
      return;
    }
    if (go === 'ports') {
      readCommand();
      showPorts();
      return;
    }
    if (go === 'hits') {
      readPorts();
      if (!(state.scan?.hits || []).length) showWrite();
      else if (hitsLookWired(state.scan.hits)) showWired();
      else showHits(false);
      return;
    }
    if (go === 'ports-back') {
      showPorts();
      return;
    }
    if (go === 'self') {
      state.selfEdit = true;
      showWait();
      return;
    }
    if (go === 'check') {
      if (state.step === 'wait') {
        const status = dialog.querySelector('#first-run-watch');
        if (status) status.textContent = 'Checking the files…';
        await checkAgain();
        return;
      }
      await showBusy('Checking the files', 'Plenum is scanning for hardcoded ports.');
      await checkAgain();
      return;
    }
    if (go === 'write') {
      showWrite();
      return;
    }
    if (go === 'wrote') {
      await showBusy('Writing the recipe', 'Saving .plenum/lane.yaml on this checkout.');
      await writeRecipe();
      return;
    }
    if (go === 'created') {
      const name = dialog.querySelector('#first-run-lane')?.value;
      if (!laneBranchName(name)) throw new Error('Use a lane name with letters, numbers, spaces, dots, or dashes.');
      state.step = 'create';
      await showGuide('[data-new-lane]', 'New lane');
      await showBusy('Creating the lane', 'Create', { stay: true, steps: createSteps(false) });
      state.firstLane = await createFromCheckout(name);
      paintLoad('Create', createSteps(true));
      await showGuide('.lane-block.selected .lane-run [data-act="up"]', 'Start');
      await showStart();
      return;
    }
    if (go === 'started') {
      state.step = 'start';
      await showGuide('.lane-block.selected .lane-run [data-act="up"]', 'Start');
      await showBusy('Starting the lane', 'Start', { stay: true, steps: startSteps(state.firstLane, false) });
      state.firstLane = await startLane(state.firstLane, 'Start');
      if (state.path === 'sample') {
        state.done.lane = true;
        await showDone();
      } else await showProof();
      return;
    }
    if (go === 'second') {
      state.step = 'second';
      await showGuide('[data-new-lane]', 'New lane');
      await showBusy('Starting a second lane', 'Create', { stay: true, steps: createSteps(false) });
      const existing = state.secondLane?.path
        ? (api.getBoard()?.lanes || []).find((lane) => lane.path === state.secondLane.path)
        : null;
      if (existing) state.secondLane = existing;
      else {
        const taken = new Set((api.getBoard()?.lanes || []).flatMap((l) => [l.name, l.branch]));
        let second = FIRST_RUN_LANE_AGAIN;
        for (let n = 2; ; n++) {
          const parsed = laneBranchName(second);
          if (parsed && !taken.has(parsed.feature) && !taken.has(parsed.branch)) break;
          second = `${FIRST_RUN_LANE_AGAIN} ${n}`;
        }
        state.secondLane = await createFromCheckout(second);
      }
      paintLoad('Create', createSteps(true));
      await showGuide('.lane-block.selected .lane-run [data-act="up"]', 'Start');
      await showBusy('Starting a second lane', 'Start', { stay: true, steps: startSteps(state.secondLane, false) });
      const liveSecond = (api.getBoard()?.lanes || []).find((lane) => lane.path === state.secondLane.path) || state.secondLane;
      if (!(liveSecond.ready || liveSecond.state === 'ready')) {
        state.secondLane = await startLane(liveSecond, 'Start');
      } else state.secondLane = liveSecond;
      const first = (api.getBoard()?.lanes || []).find((l) => l.index === state.firstLane.index);
      if (!first?.ready && first?.state !== 'ready') {
        throw new Error('The first lane stopped when the second lane started.');
      }
      state.done.lane = true;
      await showDone();
      return;
    }
    if (go === 'own-next') {
      state.path = 'own';
      state.done = { download: true };
      state.copied = false;
      state.selfEdit = false;
      state.scan = null;
      state.run = '';
      state.expose = {};
      state.exposeKinds = {};
      state.recipeYaml = '';
      state.firstLane = null;
      state.secondLane = null;
      showOpen();
      return;
    }
    if (go === 'cleanup') {
      await cleanupLanes();
      return;
    }
    if (go === 'close') dialog.close();
  }

  askEl.addEventListener('click', async (event) => {
    const link = event.target.closest('[data-open-url]');
    if (link) {
      api.invoke('os.openExternal', link.dataset.openUrl).catch(() => {});
      return;
    }
    const button = event.target.closest('[data-go]');
    if (!button || busy) return;
    busy = true;
    try {
      await run(button.dataset.go);
    } catch (err) {
      state.error = api.cleanError(err, 'Something went wrong.');
      if (state.step === 'open' || state.step === 'repo') showOpen();
      else if (state.step === 'recipe') showCommand();
      else if (state.step === 'ports') showPorts();
      else if (state.step === 'hits') showHits(false);
      else if (state.step === 'wait') showWait();
      else if (state.step === 'wired') showWired();
      else if (state.step === 'write') showWrite();
      else if (state.step === 'name' || state.step === 'create') showName();
      else if (state.step === 'start') showStart();
      else if (state.step === 'second') showProof();
      else if (state.step === 'proof') showProof();
      else if (state.step === 'done') showDone();
      else showRepo();
    } finally {
      busy = false;
    }
  });

  function reportCopy(button, ok) {
    const tip = button.nextElementSibling;
    clearTimeout(copyTimers.get(button));
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    let message = ok ? 'Copied' : 'Copy failed';
    if (message === lastCopyMessage) message += '\u00A0';
    lastCopyMessage = message;
    if (tip) {
      tip.textContent = '';
      button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
      requestAnimationFrame(() => { tip.textContent = message; });
    }
    copyTimers.set(button, setTimeout(() => {
      button.removeAttribute('data-copied');
      button.removeAttribute('data-failed');
      if (tip) tip.textContent = '';
    }, 2000));
  }

  async function copyPrompt(button, target) {
    const text = target?.innerText.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      reportCopy(button, true);
      state.copied = true;
      if (state.step === 'hits') showWait();
    } catch {
      reportCopy(button, false);
    }
  }

  dialog.addEventListener('command', (event) => {
    if (event.command === '--copy') copyPrompt(event.source, event.target);
  }, true);

  if (!('CommandEvent' in window)) {
    dialog.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command="--copy"]');
      if (!button) return;
      const target = document.getElementById(button.getAttribute('commandfor'));
      if (target) copyPrompt(button, target);
    });
  }

  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    const field = event.target.closest('input');
    if (!field) return;
    const primary = askEl.querySelector('.fr-foot .btn.primary, [data-go="ports"], [data-go="hits"], [data-go="created"]');
    if (!primary) return;
    event.preventDefault();
    primary.click();
  });

  window.addEventListener('resize', refreshGuide);

  dialog.addEventListener('close', () => {
    stopWatch();
    hideGuide();
    dialog.classList.remove('fr-pointing');
    dialog.style.transition = '';
    dialog.style.transform = '';
    api.finish();
  });

  function open() {
    Object.assign(state, blankState());
    offered = true;
    showRepo();
    if (!dialog.open) dialog.showModal();
  }

  function maybeStart() {
    if (api.isDone() || isOpen()) return;
    if (api.blocked()) return;
    if (offered) return;
    open();
  }

  return { open, maybeStart, isOpen };
}
