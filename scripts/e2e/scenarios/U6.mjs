// U6 — Protected-stop confirmation and cleanup UI (real window, real services):
// (a) Stopping Protected while lanes borrow its backend opens a confirm sheet naming the lanes;
//     Cancel stops nothing; Confirm moves lanes to a baseline first, then stops Protected.
// (b) Idle Plenum-started baseline shows a broom hint row with one-click Stop.
// (c) Protected (user-started) yields long-running broom hints and is never auto-stopped;
//     the idle baseline auto-stops after PLENUM_IDLE_GRACE_MS and surfaces a notice toast.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E, REPO, REPO_ROOT, buildRepo, instanceRows, isPortFree, manifest as man, portFor, record, registry, resultsDir, serviceProcs, sup, upLane, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';
import { baselineSlot, startLane, top, webStatus, whoami } from './stack.mjs';

export const title = 'Cleanup hint and notice';

const { writeManifest } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/lane/doctor.mjs')).href);

async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(450);
}

export default async function U6() {
  const prevGrace = process.env.PLENUM_IDLE_GRACE_MS;
  const prevLong = process.env.PLENUM_LONG_RUNNING_MS;
  process.env.PLENUM_IDLE_GRACE_MS = '3000';
  process.env.PLENUM_LONG_RUNNING_MS = '4500';

  buildRepo({ recipe: 'resources' });
  const m = await man.loadManifest(path.join(REPO, '.plenum/lane.yaml'));
  await writeManifest(REPO, { ...m, protected: 'shared' });

  await upLane(REPO, { wait: true });
  const alpha = await startLane({ name: 'alpha', resources: ['web'] });
  const beta = await startLane({ name: 'beta', resources: ['web'] });

  const ui = await launchUi();
  const shots = [];
  const shot = async (name) => { shots.push(await ui.screenshot(`U6-${name}.png`)); };
  const panelShot = async (name) => {
    const file = path.join(resultsDir() || E2E, `U6-${name}.png`);
    await ui.page.locator('.panel').first().screenshot({ path: file });
    shots.push(file);
  };

  try {
    await waitFor(() => ui.eval(() => document.querySelectorAll('[data-section="lanes"] .lane-row').length >= 4), {
      timeoutMs: 30_000,
      label: 'lanes tree',
    });

    // ---- (a) Protected stop confirm ----
    await ui.click('[data-lane="0"]');
    await ui.click('.panel .lane-run [data-act="down"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('form.protected-stop'))), {
      timeoutMs: 10_000,
      label: 'protected stop confirm sheet',
    });
    const confirmSheet = await ui.eval(() => ({
      title: document.querySelector('form.protected-stop h1')?.textContent.trim(),
      body: document.querySelector('form.protected-stop p')?.textContent.trim(),
      lanes: [...document.querySelectorAll('form.protected-stop [data-prot-lanes] .name')].map((n) => n.textContent.trim()),
      submit: document.querySelector('form.protected-stop [type=submit]')?.textContent.trim(),
    }));
    await ui.page.waitForTimeout(450);
    await shot('protected-stop-confirm');
    await theme(ui, 'light');
    await shot('protected-stop-confirm-light');
    await theme(ui, 'dark');

    // Cancel: nothing stops.
    await ui.click('form.protected-stop [data-close]');
    await waitFor(() => ui.eval(() => !document.querySelector('form.protected-stop')), { label: 'sheet closed' });
    await ui.page.waitForTimeout(300);
    const protAfterCancel = await whoami(0);
    const aAfterCancel = await webStatus(alpha.slot);
    let ok = record('U6', '(a) Protected stop confirm names borrowing lanes and Cancel stops nothing', {
      confirmSheet, protAfterCancel, aAfterCancel,
    }, confirmSheet.title === 'Stop main?'
      && confirmSheet.lanes.join(',') === 'feat/alpha,feat/beta'
      && confirmSheet.body === "feat/alpha and feat/beta use main’s backend. Plenum starts a shared backend, restarts their web, then stops main’s backend and web."
      && confirmSheet.submit === 'Move 2 lanes and stop main'
      && protAfterCancel.status === 200
      && aAfterCancel.status === 200 && aAfterCancel.body?.api?.slot === 0);

    // Confirm: moves alpha & beta to baseline, then stops Protected.
    await ui.click('.panel .lane-run [data-act="down"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('form.protected-stop'))), { label: 'confirm again' });
    await ui.click('form.protected-stop [type=submit]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-baseline]'))), { timeoutMs: 25_000, label: 'baseline row appears' });
    await waitFor(async () => await isPortFree(portFor('api', 0)), { timeoutMs: 15_000, label: 'protected stopped' });
    const bslot1 = baselineSlot();
    const aOnBase = await webStatus(alpha.slot);
    const bOnBase = await webStatus(beta.slot);
    ok = record('U6', '(a) Confirm moves lanes to baseline first, then stops Protected', {
      bslot1, aOnBase, bOnBase, backends: serviceProcs('backend'),
    }, aOnBase.status === 200 && aOnBase.body?.api?.slot === bslot1
      && bOnBase.status === 200 && bOnBase.body?.api?.slot === bslot1
      && serviceProcs('backend').length === 1);

    // ---- (b) Idle Plenum baseline hint + one-click Stop ----
    // Turn off protected: shared so restarting Protected doesn't pull alpha/beta off baseline;
    // stop alpha & beta so the baseline becomes idle with 0 dependents.
    await writeManifest(REPO, m);
    await sup.down(REPO, alpha.path);
    await sup.down(REPO, beta.path);
    // Start Protected (user-started) now so it starts aging toward PLENUM_LONG_RUNNING_MS.
    const protRestarted = await upLane(REPO, { wait: true });

    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-resource-hints] [data-hint-stop-baseline]'))), {
      timeoutMs: 10_000,
      label: 'idle baseline hint with one-click Stop',
    });
    const idleHint = await ui.eval(() => {
      const row = document.querySelector('[data-resource-hints] .resource-hint');
      return {
        msg: row?.querySelector('.resource-hint-msg')?.textContent.trim(),
        broomHref: row?.querySelector('svg.icon use')?.getAttribute('href'),
        stopText: row?.querySelector('[data-hint-stop-baseline]')?.textContent.trim(),
      };
    });
    await panelShot('idle-baseline-hint');
    await theme(ui, 'light');
    await panelShot('idle-baseline-hint-light');
    await theme(ui, 'dark');

    // One-click Stop on the idle baseline hint stops it immediately without a confirm dialog.
    await ui.click('[data-hint-stop-baseline]');
    await waitFor(async () => await isPortFree(portFor('api', bslot1)), { timeoutMs: 15_000, label: 'baseline stopped by hint button' });
    await waitFor(() => ui.eval(() => !document.querySelector('[data-baseline]')), { timeoutMs: 10_000, label: 'baseline row removed' });
    ok = record('U6', '(b) idle Plenum baseline shows broom hint with one-click Stop and stops cleanly', {
      idleHint, protRestarted, baseFree: await isPortFree(portFor('api', bslot1)),
    }, idleHint.broomHref === '#i-broom'
      && /backend/i.test(idleHint.msg || '') && /idle/i.test(idleHint.msg || '')
      && idleHint.stopText === 'Stop'
      && await isPortFree(portFor('api', bslot1))) && ok;

    // ---- (c) Auto-stop notice toast + Protected long-running broom hints ----
    // Start alpha (spawns a fresh Plenum baseline), then stop alpha so baseline ages out & auto-stops.
    await upLane(alpha.path, { resources: ['web'], wait: true });
    const bslot2 = baselineSlot();
    await sup.down(REPO, alpha.path);

    // Wait for Electron's cleanupTimer to auto-stop the baseline and show the notice toast.
    await waitFor(() => ui.eval(() => {
      const t = document.querySelector('#toast');
      return Boolean(t && !t.hidden && /backend/i.test(t.textContent || '') && /with no lanes using it/i.test(t.textContent || ''));
    }), { timeoutMs: 15_000, label: 'auto-stop notice toast' });
    const noticeToast = await ui.eval(() => document.querySelector('#toast')?.textContent.trim());
    await shot('autostop-notice');

    // Wait for Protected's long-running broom hint to appear (PLENUM_LONG_RUNNING_MS = 4500ms): one row for its backend and web.
    await waitFor(() => ui.eval(() => {
      const rows = [...document.querySelectorAll('[data-resource-hints] .resource-hint')];
      return rows.some((r) => r.dataset.hintKind === 'long-running');
    }), {
      timeoutMs: 15_000,
      label: 'Protected long-running broom hints',
    });
    const protHints = await ui.eval(() => [...document.querySelectorAll('[data-resource-hints] .resource-hint')].map((row) => ({
      kind: row.dataset.hintKind,
      broomHref: row.querySelector('svg.icon use')?.getAttribute('href'),
      msg: row.querySelector('.resource-hint-msg')?.textContent.trim(),
      hasStopBtn: Boolean(row.querySelector('[data-hint-stop-baseline], [data-hint-stop-lane]')),
      hasDismiss: Boolean(row.querySelector('[data-hint-dismiss]')),
    })));
    const longHints = protHints.filter((h) => h.kind === 'long-running');
    const noticeRows = protHints.filter((h) => h.kind === 'notice');
    await shot('protected-hints');
    await panelShot('protected-hints-panel');
    await theme(ui, 'light');
    await panelShot('protected-hints-panel-light');
    await theme(ui, 'dark');

    const protApiAfter = await whoami(0);
    const notices = registry()?.notices || [];
    ok = record('U6', '(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint', {
      noticeToast, protHints, protApiAfter, bslot2, base2Free: await isPortFree(portFor('api', bslot2)),
      notices, instances: instanceRows(), screenshots: shots,
    }, Boolean(noticeToast)
      && await isPortFree(portFor('api', bslot2))
      && protApiAfter.status === 200
      && longHints.length === 1
      && longHints.every((h) => h.broomHref === '#i-broom' && !h.hasStopBtn && /^Protected’s backend and web have been running for /.test(h.msg || ''))
      && noticeRows.length === 1 && noticeRows[0].hasDismiss && /^Stopped the shared backend after .* with no lanes using it\. It starts again when a lane needs it\.$/.test(noticeRows[0].msg || '')
      && notices.some((n) => n.kind === 'auto-stop' && /backend/i.test(n.message))) && ok;

    return ok;
  } finally {
    await ui.stop();
    if (prevGrace == null) delete process.env.PLENUM_IDLE_GRACE_MS;
    else process.env.PLENUM_IDLE_GRACE_MS = prevGrace;
    if (prevLong == null) delete process.env.PLENUM_LONG_RUNNING_MS;
    else process.env.PLENUM_LONG_RUNNING_MS = prevLong;
  }
}
