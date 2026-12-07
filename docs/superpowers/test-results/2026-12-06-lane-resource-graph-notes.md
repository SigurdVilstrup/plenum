## Read this first: run history, fixes, caveats

This page is the final full run (`npm run e2e:resources -- --ui`, every S and U scenario) on a throwaway git repo with real Node services on real ports, the real CLI, real stdio MCP and a real Electron window driven over CDP, after landing the final-review fix wave (`13fd109..f9c924e`). Nothing that failed was hidden; here is what happened across the runs.

### Failures found, and what was done

- **U1 failed on its first run (product bug, fixed).** Saving Settings → Lane on a lane.yaml whose `env.set` holds a number (`PLENUM_PORT_DB: 4600`) threw away every comment and reordered the file. The form sends `"4600"`, the file reloads as `4600`, the in-place patch saw a mismatch and fell back to a full rewrite. Env values are now strings when loaded and when saved (`0de0a4b`, unit test in `electron/lane/manifest.test.mjs`). U1 then passed, and it passes here.
- **U4 failed in early full run 1 (harness race, fixed in the harness).** Step (b) waited for the lane row to read "Protected’s backend" and then switched Protected back to Isolated. The row label changed as soon as web restarted, while the same change was still stopping the shared backend, so the Isolated check read the previous change's steps. Confirmed from evidence (`protOnSteps`). The scenario now waits for the shared backend to be gone and the change to settle (`f4c57c7`); its pass condition is unchanged.
- **U3 and U4 failed once after the copy-rename fix (`7dcab86`).** Full-stack lanes were renamed from `backend · web` to `web · own backend`, leaving two stale assertions in `U3.mjs` and `U4.mjs`; both scenarios were updated (`f9c924e`) to match the shipped label and pass here.
- No flaky failures: every failure above reproduced, and each was explained before it was fixed.

### Not scenarios of their own

- **U1** was written for the Task 24 real-services run (`da8e176`), not edited to pass.
- **S14 (teardown)** has no standalone scenario file. It is covered by the teardown check after every scenario (21 of them, all pass) and the end-of-run CLEANUP check (pass), plus a post-run `ps` / `lsof` check showing zero fixture processes and all ports 4600–4700 and 9444 free. That is why the table lists S14 as not run.

### Caveats

- Run timestamps come from the run log; the full `--ui` suite runs in ~3–4 minutes on this machine.
- S4 saving was 39.9 % in this final run (800 MB vs 1330 MB; threshold 25 %).

### Visual review (screenshots opened and compared with plenum-r3/r4 mocks and docs/design.md)

Fixed across Task 24 and the final-review fix wave:

- Settings → Lane in a narrow window (`U1-editor-narrow`): below 980 px the resource name and Shared switch share the first line and commands stack cleanly in one column (`4d709a7`, `075c3d0`).
- Lane tree (`U2-strip-running-panel`, `U3-stop-confirm`): Infrastructure elbow lines draw above row backgrounds (`4d709a7`).
- Load state (`U4-reconcile-selection`, `U4-reconcile-protected`): idle shared-backend hint waits until a change settles (`2ff8851`), and lane rows keep the last settled resource line while a change is applied (`7dcab86`).
- Resources page & light-theme warning contrast (`U5-resources-*`, `U4-switch-failed-*`): heavy lane segments keep their lane hue with a thin warning outline, light-theme warning text is darkened for contrast (`075c3d0`), and the column header reads `Service` (`7dcab86`).
- Unified UI copy (`7dcab86`): Plenum's shared copy is called "shared backend" across rows, Start guide, confirm sheets, and notices.

Seen and left as they are:

- Light theme: switches that are off show a dark knob (app-wide switch style from before this feature).
- The Lanes section has a fixed height: with the terminal open or several lanes, the selected lane's strip scrolls inside it (known and deferred).
- The load-state strip sits over the top of the tree while applying (`U4`).
- Settings graph in a narrow window scrolls sideways when three columns exceed the container (`U1-editor-narrow`).

### Screens, briefly

- **U1 Settings → Lane:** graph with three nodes, icons and two edges; chips for needs and exposes; Protected select; problem row for a hand-edited cycle. Good in dark and light.
- **U2 Start guide:** list and graph side by side, stacks under 820 px; "uses the shared backend" lines, legend/cost line, and ports; Start disabled with a warning line when nothing is checked.
- **U3 Board tree:** Infrastructure root, Protected, the Plenum-started backend (`shared · started by Plenum`) with web-only lanes nested (`web · shared backend`), full-stack lane at top level (`web · own backend`); with Protected sharing, lanes nest under Protected (`web · Protected’s backend`). Per-instance log tabs and confirm sheet read well.
- **U4 Load state:** step list with spinner, pending and done marks, then a toast; `switch-failed` notice shows its log tail cleanly in dark and light.
- **U5 Resources page:** budget box, stacked bar keeping lane colors, Service table with Heavy pills and tinted rows, lane list numbers and Memory total.
- **U6 Cleanup:** single merged long-running hint for Protected, idle hint with Stop for the shared backend, persistent auto-stop notice until dismissed, Protected stop confirmation naming borrowing lanes.
