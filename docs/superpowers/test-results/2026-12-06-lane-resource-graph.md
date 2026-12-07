# Lane resource graph: end-to-end results

Tested commit `f9c924eff75cf9998878da7747f819e18c9c63d5`, run 2026-12-07T18:14:27.237Z → 2026-12-07T18:17:34.672Z.

**21 passed, 0 failed, 1 not run (of 22 scenarios).**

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

## Failures

None.

## Scenarios

| Id | Scenario | Result | Checks |
|---|---|---|---|
| S0 | Legacy recipe (run only), lane up/down, shared up/down | PASS | 10/10 |
| S1 | Protected starts the full stack (isolated) | PASS | 6/6 |
| S2 | Lane A owns web only (Protected isolated) | PASS | 6/6 |
| S3 | Lane B owns web only (reuses the baseline backend) | PASS | 4/4 |
| S4 | Memory: web-only lanes vs full legacy stacks | PASS | 3/3 |
| S5 | Lane C owns backend + web | PASS | 5/5 |
| S6 | Edit A's selection while running | PASS | 8/8 |
| S7 | Protected may share ON / OFF | PASS | 7/7 |
| S8 | Stop Protected while lanes borrow its backend | PASS | 4/4 |
| S9 | Cleanup of idle baseline instances | PASS | 5/5 |
| S10 | Failure leaves the lane failed, no orphans | PASS | 6/6 |
| S11 | CLI and MCP | PASS | 11/11 |
| S12 | Hand-edited bad manifest (cycle) falls back to run | PASS | 4/4 |
| S13 | Races: concurrent starts share one baseline backend | PASS | 3/3 |
| S14 | Teardown leaves nothing running | NOT RUN (not implemented yet) |  |
| S15 | Metrics match ps | PASS | 4/4 |
| U1 | Settings → Lane: build the resource graph | PASS | 6/6 |
| U2 | First Start opens the Start guide | PASS | 9/9 |
| U3 | Board tree | PASS | 9/9 |
| U4 | Load state during reconcile | PASS | 8/8 |
| U5 | Resources page | PASS | 4/4 |
| U6 | Cleanup hint and notice | PASS | 5/5 |
| CLEANUP | End of run: nothing left running | PASS | 1/1 |

## S4 memory: resources layout vs full legacy stacks

Protected + 3 web-only lanes + shared infra: **800 MB** RSS in 7 processes. Control, Protected + 3 full legacy stacks: **1330 MB** in 18 processes. Saving: **39.9 %** (pass needs at least 25 %).

Split: resources {"services":800,"wrappers":0}, control {"services":1144,"wrappers":186} (wrappers = shell/npm parents in the process tree).

Resources layout, `ps` rows:

| pid | ppid | RSS MB | command |
|---|---|---|---|
| 13179 | 6769 | 66.8 | `node services/db.mjs` |
| 13203 | 6769 | 100 | `node services/backend.mjs` |
| 13223 | 6769 | 133.5 | `node services/web.mjs` |
| 13705 | 6769 | 99.6 | `node services/backend.mjs` |
| 13725 | 6769 | 133.4 | `node services/web.mjs` |
| 14264 | 6769 | 133.3 | `node services/web.mjs` |
| 14861 | 6769 | 133.2 | `node services/web.mjs` |

Control layout, `ps` rows:

| pid | ppid | RSS MB | command |
|---|---|---|---|
| 15601 | 6769 | 37.3 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-shared.log node services/db.mjs` |
| 15602 | 15601 | 66.9 | `node services/db.mjs` |
| 15643 | 6769 | 37.2 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-16c3b0b46c06a3be.log node services/all.mjs` |
| 15663 | 15643 | 36.1 | `node services/all.mjs` |
| 15664 | 15663 | 99.9 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/services/backend.mjs` |
| 15665 | 15663 | 133.4 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/services/web.mjs` |
| 16146 | 6769 | 37.1 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-3134357b59422023.log node services/all.mjs` |
| 16166 | 16146 | 36.2 | `node services/all.mjs` |
| 16167 | 16166 | 99.9 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha/services/backend.mjs` |
| 16168 | 16166 | 133.5 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha/services/web.mjs` |
| 16707 | 6769 | 37.2 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-6f18fba73f367b84.log node services/all.mjs` |
| 16728 | 16707 | 36 | `node services/all.mjs` |
| 16729 | 16728 | 99.8 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/beta/services/backend.mjs` |
| 16730 | 16728 | 133.2 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/beta/services/web.mjs` |
| 17327 | 6769 | 37 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-b7641bbbf781f2a0.log node services/all.mjs` |
| 17349 | 17327 | 36.1 | `node services/all.mjs` |
| 17350 | 17349 | 99.9 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma/services/backend.mjs` |
| 17351 | 17349 | 133.3 | `~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma/services/web.mjs` |

## S15 metrics vs `ps`

What the Resources page reads (sampleUsage) against an independent `ps` call for the same pid.

| resource | owner | started by | pid | Plenum MB | ps MB | diff | within 10 % |
|---|---|---|---|---|---|---|---|
| backend | baseline | plenum | 37726 | 119.9 | 119.9 | 0% | yes |
| web | feat/alpha | user | 37746 | 163.4 | 163.7 | 0.15% | yes |
| backend | feat/beta | user | 38285 | 119.8 | 119.8 | 0% | yes |
| web | feat/beta | user | 38305 | 163.2 | 163.2 | 0% | yes |
| backend | main | user | 37214 | 119.9 | 119.9 | 0% | yes |
| infra | shared | plenum | 37194 | 117.6 | 117.6 | 0% | yes |
| web | main | user | 37234 | 163.7 | 163.7 | 0.01% | yes |

## Per-lane process trees (S0)

- **S0** protected: one process tree, ports 4601/4602 = base + 10 × slot 0: `{"lane":"protected","treeRssMb":307}`
- **S0** alpha: one process tree, ports 4611/4612 = base + 10 × slot 1: `{"lane":"alpha","treeRssMb":306}`
- **S0** beta: one process tree, ports 4621/4622 = base + 10 × slot 2: `{"lane":"beta","treeRssMb":306}`

## Evidence

### S0: Legacy recipe (run only), lane up/down, shared up/down — PASS

- PASS shared up starts the db once on 4600

<details><summary>evidence</summary>

```json
{
  "sharedStatus": {
    "configured": true,
    "running": true,
    "ready": true,
    "external": false,
    "state": "ready",
    "pid": 7933,
    "startedAt": 1796667268068,
    "command": "node services/db.mjs",
    "readyProbes": [
      4600
    ],
    "stopCommand": ""
  },
  "sharedProc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": "shared",
    "pid": 7933,
    "startedAt": 1796667268068,
    "command": "node services/db.mjs",
    "running": true,
    "ready": true,
    "state": "ready"
  },
  "dbPing": "PONG",
  "ps": [
    {
      "pid": 7933,
      "ppid": 6769,
      "pgid": 7933,
      "rssKb": 37968,
      "cpu": 1.7,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-shared.log node services/db.mjs"
    },
    {
      "pid": 7934,
      "ppid": 7933,
      "pgid": 7933,
      "rssKb": 68288,
      "cpu": 3.8,
      "command": "node services/db.mjs"
    }
  ],
  "dbProcs": [
    {
      "pid": 7934,
      "ppid": 7933,
      "pgid": 7933,
      "rssKb": 68288,
      "cpu": 2.9,
      "command": "node services/db.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "log": [
    "19:14:28 db listening on 4600 (hog 30 MB, pid 7934)"
  ]
}
```

</details>

- PASS protected: one process tree, ports 4601/4602 = base + 10 × slot 0

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 8056,
    "startedAt": 1796667268658,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 8056,
    "startedAt": 1796667268658,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "ports": {
    "api": 4601,
    "web": 4602
  },
  "status": {
    "url": "http://127.0.0.1:4602/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "banner": "Stack demo: protected checkout",
      "hogMb": 50,
      "pid": 8078,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 8077
      }
    }
  },
  "health": {
    "url": "http://127.0.0.1:4601/health",
    "status": 200,
    "body": {
      "ok": true,
      "db": true,
      "dbPort": 4600
    }
  },
  "ps": [
    {
      "pid": 8056,
      "ppid": 6769,
      "pgid": 8056,
      "rssKb": 38080,
      "cpu": 0,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-16c3b0b46c06a3be.log node services/all.mjs"
    },
    {
      "pid": 8076,
      "ppid": 8056,
      "pgid": 8056,
      "rssKb": 36928,
      "cpu": 0,
      "command": "node services/all.mjs"
    },
    {
      "pid": 8077,
      "ppid": 8076,
      "pgid": 8056,
      "rssKb": 102416,
      "cpu": 0.3,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/services/backend.mjs"
    },
    {
      "pid": 8078,
      "ppid": 8076,
      "pgid": 8056,
      "rssKb": 136592,
      "cpu": 1,
      "command": "~/.nvm/versions/node/v20.20.2/bin/
… (306 more characters in results.json)
```

</details>

- PASS alpha: one process tree, ports 4611/4612 = base + 10 × slot 1

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 8157,
    "startedAt": 1796667269162,
    "urls": {
      "api": "http://localhost:4611",
      "web": "http://localhost:4612"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 8157,
    "startedAt": 1796667269162,
    "urls": {
      "api": "http://localhost:4611",
      "web": "http://localhost:4612"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "ports": {
    "api": 4611,
    "web": 4612
  },
  "status": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 8180,
      "apiUrl": "http://localhost:4611",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "branch": "feat/alpha",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 8179
      }
    }
  },
  "health": {
    "url": "http://127.0.0.1:4611/health",
    "status": 200,
    "body": {
      "ok": true,
      "db": true,
      "dbPort": 4600
    }
  },
  "ps": [
    {
      "pid": 8157,
      "ppid": 6769,
      "pgid": 8157,
      "rssKb": 38000,
      "cpu": 0.1,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-3134357b59422023.log node services/all.mjs"
    },
    {
      "pid": 8177,
      "ppid": 8157,
      "pgid": 8157,
      "rssKb": 36880,
      "cpu": 0.1,
      "command": "node services/all.mjs"
    },
    {
      "pid": 8179,
      "ppid": 8177,
      "pgid": 8157,
      "rssKb": 102448,
      "cpu": 1.3,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha/services/backend.mjs"
    },
    {
      "pid": 8180,
      "ppid": 8177,
      "pgid": 8157,
      "rs
… (401 more characters in results.json)
```

</details>

- PASS beta: one process tree, ports 4621/4622 = base + 10 × slot 2

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 8258,
    "startedAt": 1796667269664,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4622"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 8258,
    "startedAt": 1796667269664,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4622"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    }
  },
  "ports": {
    "api": 4621,
    "web": 4622
  },
  "status": {
    "url": "http://127.0.0.1:4622/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "slot": 2,
      "banner": "beta lane banner",
      "hogMb": 50,
      "pid": 8280,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 2,
        "branch": "feat/beta",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 8279
      }
    }
  },
  "health": {
    "url": "http://127.0.0.1:4621/health",
    "status": 200,
    "body": {
      "ok": true,
      "db": true,
      "dbPort": 4600
    }
  },
  "ps": [
    {
      "pid": 8258,
      "ppid": 6769,
      "pgid": 8258,
      "rssKb": 37904,
      "cpu": 1,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-6f18fba73f367b84.log node services/all.mjs"
    },
    {
      "pid": 8278,
      "ppid": 8258,
      "pgid": 8258,
      "rssKb": 36880,
      "cpu": 1.3,
      "command": "node services/all.mjs"
    },
    {
      "pid": 8279,
      "ppid": 8278,
      "pgid": 8258,
      "rssKb": 102416,
      "cpu": 6.3,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/.worktrees/beta/services/backend.mjs"
    },
    {
      "pid": 8280,
      "ppid": 8278,
      "pgid": 8258,
      "rssKb": 136
… (393 more characters in results.json)
```

</details>

- PASS every lane has its own process tree

<details><summary>evidence</summary>

```json
{
  "roots": [
    8056,
    8157,
    8258
  ]
}
```

</details>

- PASS still exactly one db process with three lanes up

<details><summary>evidence</summary>

```json
{
  "dbProcs": [
    {
      "pid": 7934,
      "ppid": 7933,
      "pgid": 7933,
      "rssKb": 68592,
      "cpu": 0.6,
      "command": "node services/db.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ]
}
```

</details>

- PASS registry has no instances key

<details><summary>evidence</summary>

```json
{
  "registry": {
    "version": 2,
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "lanes": {
      "<repo>/tmp/e2e-stack/stack-demo": {
        "pid": 8056,
        "startedAt": 1796667268658,
        "urls": {
          "api": "http://localhost:4601",
          "web": "http://localhost:4602"
        },
        "command": "node services/all.mjs",
        "portSlot": 0,
        "ready": true,
        "state": "ready",
        "readyEntries": [
          "http://localhost:4601/health",
          "http://localhost:4602/status"
        ]
      },
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha": {
        "pid": 8157,
        "startedAt": 1796667269162,
        "urls": {
          "api": "http://localhost:4611",
          "web": "http://localhost:4612"
        },
        "command": "node services/all.mjs",
        "portSlot": 1,
        "ready": true,
        "state": "ready",
        "readyEntries": [
          "http://localhost:4611/health",
          "http://localhost:4612/status"
        ]
      },
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta": {
        "pid": 8258,
        "startedAt": 1796667269664,
        "urls": {
          "api": "http://localhost:4621",
          "web": "http://localhost:4622"
        },
        "command": "node services/all.mjs",
        "portSlot": 2,
        "ready": true,
        "state": "ready",
        "readyEntries": [
          "http://localhost:4621/health",
          "http://localhost:4622/status"
        ]
      }
    },
    "slots": {
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha": 1,
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta": 2
    },
    "shared": {
      "pid": 7933,
      "startedAt": 1796667268068,
      "command": "node services/db.mjs",
      "ready": true,
      "state": "ready"
    }
  }
}
```

</details>

- PASS lane down stops each tree and frees its ports; shared keeps running

<details><summary>evidence</summary>

```json
{
  "leftover": [],
  "busyPorts": [],
  "dbPingAfterLaneDown": "PONG",
  "registry": {
    "version": 2,
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "lanes": {},
    "slots": {
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha": 1,
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta": 2
    },
    "shared": {
      "pid": 7933,
      "startedAt": 1796667268068,
      "command": "node services/db.mjs",
      "ready": true,
      "state": "ready"
    }
  }
}
```

</details>

- PASS shared down stops the db and frees 4600

<details><summary>evidence</summary>

```json
{
  "sharedPids": [
    7933,
    7934
  ],
  "leftover": [],
  "busyPorts": [],
  "registry": {
    "version": 2,
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "lanes": {},
    "slots": {
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha": 1,
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta": 2
    }
  }
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S1: Protected starts the full stack (isolated) — PASS

- PASS Protected up: infra, backend and web instances at slot 0, all ready

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 9002,
    "startedAt": 1796667271534,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667271098,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 8979,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667271534,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 9002,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "protected::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667271960,
      "command": "node services/web.mjs",
      "ports": {
  
… (1551 more characters in results.json)
```

</details>

- PASS GET web:4602/status chains to the slot-0 backend (api.slot == 0) and the db answers

<details><summary>evidence</summary>

```json
{
  "status": {
    "url": "http://127.0.0.1:4602/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "banner": "Stack demo: protected checkout",
      "hogMb": 50,
      "pid": 9022,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 9002
      }
    }
  },
  "health": {
    "url": "http://127.0.0.1:4601/health",
    "status": 200,
    "body": {
      "ok": true,
      "db": true,
      "dbPort": 4600
    }
  },
  "ps": {
    "db": [
      {
        "pid": 8979,
        "ppid": 6769,
        "pgid": 8979,
        "rssKb": 68256,
        "cpu": 0.3,
        "command": "node services/db.mjs",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo"
      }
    ],
    "backend": [
      {
        "pid": 9002,
        "ppid": 6769,
        "pgid": 9002,
        "rssKb": 102400,
        "cpu": 1.6,
        "command": "node services/backend.mjs",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo"
      }
    ],
    "web": [
      {
        "pid": 9022,
        "ppid": 6769,
        "pgid": 9022,
        "rssKb": 136464,
        "cpu": 25.9,
        "command": "node services/web.mjs",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo"
      }
    ]
  }
}
```

</details>

- PASS lane status lists every resource with its source

<details><summary>evidence</summary>

```json
{
  "resources": [
    {
      "name": "infra",
      "source": "shared",
      "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
      "state": "ready"
    },
    {
      "name": "backend",
      "source": "own",
      "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
      "state": "ready",
      "url": "http://localhost:4601"
    },
    {
      "name": "web",
      "source": "own",
      "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
      "state": "ready",
      "url": "http://localhost:4602"
    }
  ]
}
```

</details>

- PASS Protected down stops backend and web, leaves the shared infra

<details><summary>evidence</summary>

```json
{
  "busyPorts": [],
  "dbPing": "PONG",
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667271098,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 8979,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum",
      "idleSince": 1796667272995
    }
  },
  "active": null
}
```

</details>

- PASS Protected starts again while infra is already running (same db pid)

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 9502,
    "startedAt": 1796667273031,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "status": {
    "url": "http://127.0.0.1:4602/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "banner": "Stack demo: protected checkout",
      "hogMb": 50,
      "pid": 9522,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 9502
      }
    }
  },
  "dbPids": [
    8979
  ],
  "dbPidBefore": 8979,
  "log": [
    "19:14:33 [plenum] $ node services/backend.mjs",
    "backend listening on 4601 (db 4600, hog 60 MB, pid 9502)"
  ]
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S2: Lane A owns web only (Protected isolated) — PASS

- PASS Protected up with the full stack

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 10146,
    "startedAt": 1796667275112,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  }
}
```

</details>

- PASS A's web shows A's banner and talks to the baseline backend (primary checkout, reserved slot)

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 10669,
    "startedAt": 1796667276777,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "laneSlot": 1,
  "baselineSlot": 2,
  "status": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 10669,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 10649
      }
    }
  },
  "baselineWhoami": {
    "url": "http://127.0.0.1:4621/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 2,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 10649
    }
  },
  "log": [
    "19:14:36 [plenum] $ node services/web.mjs",
    "web listening on 4612 (api http://localhost:4621, hog 50 MB, pid 10669)"
  ]
}
```

</details>

- PASS the baseline backend is not Protected's; Protected's backend is untouched

<details><summary>evidence</summary>

```json
{
  "protectedBefore": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 0,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 10146
  },
  "protectedAfter": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 0,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 10146
  },
  "baseline": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 2,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 10649
  },
  "protectedWeb": {
    "service": "web",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 0,
    "banner": "Stack demo: protected checkout",
    "hogMb": 50,
    "pid": 10166,
    "apiUrl": "http://localhost:4601",
    "api": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 10146
    }
  }
}
```

</details>

- PASS two backend processes total; the baseline row is Plenum-started at the reserved slot

<details><summary>evidence</summary>

```json
{
  "backends": [
    {
      "pid": 10146,
      "ppid": 6769,
      "pgid": 10146,
      "rssKb": 102400,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 10649,
      "ppid": 6769,
      "pgid": 10649,
      "rssKb": 101840,
      "cpu": 1.8,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667274666,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 10126,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667275112,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 10146,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "protected::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667275543,
      "command": "node services/web.mjs",
      "ports": {
        "web": 4602
      },
      "urls": {
        "web": "http://localhost:4602"
      },
      "envSig": "a78cfa6cc3e41ad3",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4602/status"
      ],
      "needs": {
        "backend": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
          "slot": 0
        }
      },
      "pid": 10166,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    ".plenum/baseline::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "slo
… (1343 more characters in results.json)
```

</details>

- PASS A's status: web own, backend from the baseline, infra shared

<details><summary>evidence</summary>

```json
{
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 10669,
    "startedAt": 1796667276777,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  }
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S3: Lane B owns web only (reuses the baseline backend) — PASS

- PASS Protected + A (web only) running with a baseline backend

<details><summary>evidence</summary>

```json
{
  "a": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 11853,
    "startedAt": 1796667280128,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "baselineSlot": 2,
  "baseline": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 2,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 11833
  },
  "backends": [
    11330,
    11833
  ]
}
```

</details>

- PASS B's web shows B's banner and uses the same baseline backend pid as A

<details><summary>evidence</summary>

```json
{
  "b": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 3,
    "pid": 12438,
    "startedAt": 1796667280962,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4632"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
        "state": "ready",
        "url": "http://localhost:4632"
      }
    ]
  },
  "statusB": {
    "url": "http://127.0.0.1:4632/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "slot": 3,
      "banner": "beta lane banner",
      "hogMb": 50,
      "pid": 12438,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 11833
      }
    }
  },
  "statusA": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 11853,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 11833
      }
    }
  },
  "baselineAfter": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 2,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 11833
  }
}
```

</details>

- PASS no new backend process; still one baseline backend row

<details><summary>evidence</summary>

```json
{
  "backendsBefore": [
    11330,
    11833
  ],
  "backendsAfter": [
    11330,
    11833
  ],
  "ps": [
    {
      "pid": 11330,
      "ppid": 6769,
      "pgid": 11330,
      "rssKb": 102208,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 11833,
      "ppid": 6769,
      "pgid": 11833,
      "rssKb": 101984,
      "cpu": 0.5,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667278053,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 11310,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667278498,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 11330,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "protected::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667278930,
      "command": "node services/web.mjs",
      "ports": {
        "web": 4602
      },
      "urls": {
        "web": "http://localhost:4602"
      },
      "envSig": "a78cfa6cc3e41ad3",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4602/status"
      ],
      "needs": {
        "backend": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
          "slot": 0
        }
      },
      "pid": 11350,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    ".plenum/baseline::backend": {
      "resource":
… (2181 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S4: Memory: web-only lanes vs full legacy stacks — PASS

- PASS both layouts started and ready

<details><summary>evidence</summary>

```json
{
  "resources": true,
  "control": true
}
```

</details>

- PASS Protected + 3 web-only lanes + infra uses at least 25 % less RSS than Protected + 3 full stacks

<details><summary>evidence</summary>

```json
{
  "resourcesMb": 800,
  "controlMb": 1330,
  "savingPct": 39.9,
  "resourcesSplitMb": {
    "services": 800,
    "wrappers": 0
  },
  "controlSplitMb": {
    "services": 1144,
    "wrappers": 186
  },
  "resourcesProcesses": 7,
  "controlProcesses": 18,
  "resourcesRows": [
    {
      "pid": 13179,
      "ppid": 6769,
      "rssMb": 66.8,
      "command": "node services/db.mjs"
    },
    {
      "pid": 13203,
      "ppid": 6769,
      "rssMb": 100,
      "command": "node services/backend.mjs"
    },
    {
      "pid": 13223,
      "ppid": 6769,
      "rssMb": 133.5,
      "command": "node services/web.mjs"
    },
    {
      "pid": 13705,
      "ppid": 6769,
      "rssMb": 99.6,
      "command": "node services/backend.mjs"
    },
    {
      "pid": 13725,
      "ppid": 6769,
      "rssMb": 133.4,
      "command": "node services/web.mjs"
    },
    {
      "pid": 14264,
      "ppid": 6769,
      "rssMb": 133.3,
      "command": "node services/web.mjs"
    },
    {
      "pid": 14861,
      "ppid": 6769,
      "rssMb": 133.2,
      "command": "node services/web.mjs"
    }
  ],
  "controlRows": [
    {
      "pid": 15601,
      "ppid": 6769,
      "rssMb": 37.3,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-shared.log node services/db.mjs"
    },
    {
      "pid": 15602,
      "ppid": 15601,
      "rssMb": 66.9,
      "command": "node services/db.mjs"
    },
    {
      "pid": 15643,
      "ppid": 6769,
      "rssMb": 37.2,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-16c3b0b46c06a3be.log node services/all.mjs"
    },
    {
      "pid": 15663,
      "ppid": 15643,
      "rssMb": 36.1,
      "command": "node services/all.mjs"
    },
    {
      "pid": 15664,
      "ppid": 15663,
      "rssMb": 99.9,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/services/backend.mjs"
    },
    {
      "pid": 15665,
      "ppid": 15663,
      "rssMb": 133.4,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/tmp/e2e-stack/stack-demo/services/web.mjs"
    },
    {
      "pid": 16146,
      "ppid": 6769,
      "rssMb": 37.1,
      "command": "~/.nvm/versions/node/v20.20.2/bin/node <repo>/electron/lane/log-tee.mjs <repo>/tmp/e2e-stack~/run/16c3b0b46c06a3be-3134357b59422023.log node services/all.mjs"
    },
    {
      "pid": 16166,
      "ppid": 161
… (2014 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S5: Lane C owns backend + web — PASS

- PASS Protected, A and B running; A and B borrow the baseline backend

<details><summary>evidence</summary>

```json
{
  "before": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 18559,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 18539
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 3,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 19101,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 18539
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 18539
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 18035
      }
    }
  }
}
```

</details>

- PASS C's own backend runs from C's worktree at C's slot and serves C's web

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 3,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma",
    "portSlot": 4,
    "pid": 19699,
    "startedAt": 1796667298226,
    "urls": {
      "api": "http://localhost:4641",
      "web": "http://localhost:4642"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma::backend",
        "state": "ready",
        "url": "http://localhost:4641"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma::web",
        "state": "ready",
        "url": "http://localhost:4642"
      }
    ]
  },
  "statusC": {
    "url": "http://127.0.0.1:4642/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma",
      "slot": 4,
      "banner": "gamma lane banner",
      "hogMb": 50,
      "pid": 19719,
      "apiUrl": "http://localhost:4641",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma",
        "slot": 4,
        "branch": "feat/gamma",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 19699
      }
    }
  },
  "backendC": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma",
    "slot": 4,
    "branch": "feat/gamma",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 19699
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma",
    "portSlot": 4,
    "pid": 19699,
    "startedAt": 1796667298226,
    "urls": {
      "api": "http://localhost:4641",
      "web": "http://localhost:4642"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/
… (500 more characters in results.json)
```

</details>

- PASS A and B unchanged (same web and backend pids, still the baseline)

<details><summary>evidence</summary>

```json
{
  "before": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 18559,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 18539
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 3,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 19101,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 18539
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 18539
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 18035
      }
    }
  },
  "after": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 18559,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 18539
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
      
… (1067 more characters in results.json)
```

</details>

- PASS three backends: Protected, baseline and C

<details><summary>evidence</summary>

```json
{
  "ps": [
    {
      "pid": 18035,
      "ppid": 6769,
      "pgid": 18035,
      "rssKb": 102416,
      "cpu": 0.3,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 18539,
      "ppid": 6769,
      "pgid": 18539,
      "rssKb": 101936,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 19699,
      "ppid": 6769,
      "pgid": 19699,
      "rssKb": 101888,
      "cpu": 1.5,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667294588,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 18015,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667295020,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 18035,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "protected::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667295444,
      "command": "node services/web.mjs",
      "ports": {
        "web": 4602
      },
      "urls": {
        "web": "http://localhost:4602"
      },
      "envSig": "a78cfa6cc3e41ad3",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4602/status"
      ],
      "needs": {
        "backend": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
          "slot": 0
        }
      },
      "pid": 18055,

… (3806 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S6: Edit A's selection while running — PASS

- PASS start: Protected up, A owns web and borrows the baseline backend (S2)

<details><summary>evidence</summary>

```json
{
  "before": {
    "web": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 21107,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 21084
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 21084
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 20580
      }
    }
  },
  "laneSlot": 1,
  "baselineSlot": 2
}
```

</details>

- PASS plenum status during the change shows the load state (JSON reconcile steps and an "Applying changes" block)

<details><summary>evidence</summary>

```json
{
  "reconcile": {
    "id": "a2b32d0d-5555-4333-ba72-1306e283b537",
    "startedAt": 1796667303021,
    "updatedAt": 1796667303024,
    "reason": "up",
    "lockedBy": 21397,
    "steps": [
      {
        "key": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::backend",
        "op": "start",
        "resource": "backend",
        "lanes": [
          "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha"
        ],
        "state": "running",
        "message": "Starting backend for feat/alpha"
      },
      {
        "key": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "op": "restart",
        "resource": "web",
        "lanes": [
          "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha"
        ],
        "state": "pending",
        "message": "Restarting web on feat/alpha to use the new backend"
      }
    ]
  },
  "human": "stack-demo  team=main\n  [0] main  protected  protected  slot=0  ready pid=20580\n      infra shared · backend own · web own\n  [1] feat/alpha  unmerged  lane  slot=1  starting pid=21455\n      infra shared · backend own · web own\n  Applying changes:\n    [running] Starting backend for feat/alpha\n    [pending] Restarting web on feat/alpha to use the new backend\n"
}
```

</details>

- PASS load state in the registry: start A backend, then restart A web; applied by the CLI process, cleared when done

<details><summary>evidence</summary>

```json
{
  "code": 0,
  "stderr": "",
  "steps": [
    {
      "op": "start",
      "resource": "backend",
      "message": "Starting backend for feat/alpha",
      "seen": [
        "running",
        "done"
      ]
    },
    {
      "op": "restart",
      "resource": "web",
      "message": "Restarting web on feat/alpha to use the new backend",
      "seen": [
        "pending",
        "running"
      ]
    }
  ],
  "holders": [
    21397
  ],
  "harnessPid": 6769,
  "finalReconcile": null
}
```

</details>

- PASS A's web keeps answering from the baseline backend while A's own backend starts; it repoints only after that backend is ready

<details><summary>evidence</summary>

```json
{
  "samplesWhileStarting": 26,
  "whileStarting": [
    {
      "t": 105,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 209,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 313,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 418,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 523,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 628,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 735,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 847,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 957,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1066,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1178,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1291,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1403,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1516,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1629,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1740,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1853,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 1970,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2081,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2192,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2307,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2418,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2527,
      "web": 200,
      "apiSlot": 2,
      "own": 0,
      "baseline": 200
    },
    {
      "t": 2
… (400 more characters in results.json)
```

</details>

- PASS A's web restarted onto A's own backend (A's worktree, A's slot); baseline left running for cleanup; status says backend own

<details><summary>evidence</summary>

```json
{
  "before": {
    "service": "web",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "slot": 1,
    "banner": "alpha lane banner",
    "hogMb": 50,
    "pid": 21107,
    "apiUrl": "http://localhost:4621",
    "api": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 2,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 21084
    }
  },
  "after": {
    "web": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 22061,
        "apiUrl": "http://localhost:4611",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
          "slot": 1,
          "branch": "feat/alpha",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 21455
        }
      }
    },
    "own": {
      "url": "http://127.0.0.1:4611/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "branch": "feat/alpha",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 21455
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 21084
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 20580
      }
    }
  },
  "proc": {
    "state": "ready",
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::backend",
        "state": "ready",
        "url": "http://localhost:4611"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-s
… (680 more characters in results.json)
```

</details>

- PASS back to web only: A's web restarts onto the baseline, then A's own backend stops

<details><summary>evidence</summary>

```json
{
  "steps": [
    {
      "op": "restart",
      "resource": "web",
      "message": "Restarting web on feat/alpha to use the new backend",
      "seen": [
        "running",
        "done"
      ]
    },
    {
      "op": "stop",
      "resource": "backend",
      "message": "Stopping backend on feat/alpha: no longer selected",
      "seen": [
        "pending",
        "running"
      ]
    }
  ],
  "repointedAt": 204,
  "ownGoneAt": 576,
  "ownAliveWhenRepointed": 200
}
```

</details>

- PASS end state matches S2: A web → baseline backend (same pid as before), two backends, A backend row gone

<details><summary>evidence</summary>

```json
{
  "end": {
    "web": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 22160,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 21084
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 21084
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 20580
      }
    },
    "own": {
      "url": "http://127.0.0.1:4611/whoami",
      "status": 0,
      "error": "ECONNREFUSED"
    }
  },
  "backends": [
    {
      "pid": 20580,
      "ppid": 6769,
      "pgid": 20580,
      "rssKb": 102480,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 21084,
      "ppid": 6769,
      "pgid": 21084,
      "rssKb": 104960,
      "cpu": 0.6,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667300236,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 20560,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667300668,
      "command": "node services/backend.mjs",
      "ports
… (3246 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S7: Protected may share ON / OFF — PASS

- PASS start: Protected isolated; A and B borrow the baseline backend

<details><summary>evidence</summary>

```json
{
  "before": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 23364,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 23343
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 3,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 23902,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 23343
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 23343
      }
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 22840
      }
    }
  }
}
```

</details>

- PASS ON: no start; restart A web, restart B web, then stop the baseline backend (load state in the registry)

<details><summary>evidence</summary>

```json
{
  "result": [
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/alpha to use the new backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/beta to use the new backend"
    },
    {
      "op": "stop",
      "resource": "backend",
      "state": "done",
      "message": "Stopping the shared backend: lanes now use Protected's backend"
    }
  ],
  "seen": [
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/alpha to use the new backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "running",
      "message": "Restarting web on feat/beta to use the new backend"
    },
    {
      "op": "stop",
      "resource": "backend",
      "state": "pending",
      "message": "Stopping the shared backend: lanes now use Protected's backend"
    }
  ],
  "manifest": "shared"
}
```

</details>

- PASS ON: /status of A and B shows Protected's backend; the baseline stopped only after both moved; Protected untouched

<details><summary>evidence</summary>

```json
{
  "afterOn": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 23983,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 22840
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 3,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 24024,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 22840
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 0,
      "error": "ECONNREFUSED"
    },
    "protected": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 22840
      }
    }
  },
  "bothMovedAt": 667,
  "firstBaseGone": 1128,
  "samplesWhileStopping": 0,
  "backends": [
    {
      "pid": 22840,
      "ppid": 6769,
      "pgid": 22840,
      "rssKb": 102752,
      "cpu": 1.5,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667308006,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 22820,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner"
… (2797 more characters in results.json)
```

</details>

- PASS ON: status reports backend from Protected for A and B

<details><summary>evidence</summary>

```json
{
  "a": {
    "infra": "shared",
    "backend": "protected",
    "web": "own"
  },
  "b": {
    "infra": "shared",
    "backend": "protected",
    "web": "own"
  }
}
```

</details>

- PASS OFF: start the baseline backend first, then restart A and B webs onto it

<details><summary>evidence</summary>

```json
{
  "steps": [
    {
      "op": "start",
      "resource": "backend",
      "state": "done",
      "message": "Starting a shared backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/alpha to use the new backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/beta to use the new backend"
    }
  ],
  "seen": [
    {
      "op": "start",
      "resource": "backend",
      "state": "done",
      "message": "Starting a shared backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/alpha to use the new backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "running",
      "message": "Restarting web on feat/beta to use the new backend"
    }
  ],
  "baselineSlot": 2
}
```

</details>

- PASS OFF: A and B kept answering from Protected's backend while the baseline started; now /status shows the baseline; Protected's backend never stopped

<details><summary>evidence</summary>

```json
{
  "whileStarting": [
    {
      "t": 106,
      "a": 0,
      "b": 0
    },
    {
      "t": 212,
      "a": 0,
      "b": 0
    },
    {
      "t": 320,
      "a": 0,
      "b": 0
    },
    {
      "t": 435,
      "a": 0,
      "b": 0
    },
    {
      "t": 550,
      "a": 0,
      "b": 0
    },
    {
      "t": 668,
      "a": 0,
      "b": 0
    },
    {
      "t": 783,
      "a": 0,
      "b": 0
    },
    {
      "t": 895,
      "a": 0,
      "b": 0
    },
    {
      "t": 1012,
      "a": 0,
      "b": 0
    },
    {
      "t": 1121,
      "a": 0,
      "b": 0
    },
    {
      "t": 1229,
      "a": 0,
      "b": 0
    },
    {
      "t": 1340,
      "a": 0,
      "b": 0
    },
    {
      "t": 1461,
      "a": 0,
      "b": 0
    },
    {
      "t": 1578,
      "a": 0,
      "b": 0
    },
    {
      "t": 1693,
      "a": 0,
      "b": 0
    },
    {
      "t": 1806,
      "a": 0,
      "b": 0
    },
    {
      "t": 1921,
      "a": 0,
      "b": 0
    },
    {
      "t": 2035,
      "a": 0,
      "b": 0
    },
    {
      "t": 2149,
      "a": 0,
      "b": 0
    },
    {
      "t": 2272,
      "a": 0,
      "b": 0
    },
    {
      "t": 2385,
      "a": 0,
      "b": 0
    }
  ],
  "afterOff": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 24235,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 24171
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4632/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 3,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 24276,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 24171
        }
      }
    },
    "baseline": {
      "url": "http://127.0.0.1:4621/whoami",
      "status": 200,
      "body": {
        "service
… (937 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S8: Stop Protected while lanes borrow its backend — PASS

- PASS start: Protected shares its backend with A and B; single backend running

<details><summary>evidence</summary>

```json
{
  "before": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 25577,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4622/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 2,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 26136,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "protApi": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 25019
      }
    },
    "protWeb": {
      "url": "http://127.0.0.1:4602/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "banner": "Stack demo: protected checkout",
        "hogMb": 50,
        "pid": 25042,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "backends": [
      {
        "pid": 25019,
        "ppid": 6769,
        "pgid": 25019,
        "rssKb": 102480,
        "cpu": 0.1,
        "command": "node services/backend.mjs",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo"
      }
    ],
    "instances": {
      "protected::infra": {
        "resource": "infra",
        "owner": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "startedAt": 1796667317230,
        "comman
… (3470 more characters in results.json)
```

</details>

- PASS down(Protected) without confirm refuses with needsConfirm listing A and B; nothing stops

<details><summary>evidence</summary>

```json
{
  "refused": {
    "needsConfirm": true,
    "dependents": [
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta"
    ]
  },
  "afterRefusal": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 25577,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4622/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 2,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 26136,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "protApi": {
      "url": "http://127.0.0.1:4601/whoami",
      "status": 200,
      "body": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 25019
      }
    },
    "protWeb": {
      "url": "http://127.0.0.1:4602/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "banner": "Stack demo: protected checkout",
        "hogMb": 50,
        "pid": 25042,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 25019
        }
      }
    },
    "backends": [
      {
        "pid": 25019,
        "ppid": 6769,
        "pgid": 25019,
        "rssKb": 102528,
        "cpu": 0.1,
        "command": "node services/backend.mjs",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo"
      }
    ]
  }
}
```

</details>

- PASS down(Protected, { confirm: true }): starts baseline, moves A & B onto it while keeping them up, then stops Protected

<details><summary>evidence</summary>

```json
{
  "result": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": null,
    "startedAt": 1796667317662,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": false,
    "ready": false,
    "state": "stopped",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "steps": [
    {
      "op": "start",
      "resource": "backend",
      "state": "done",
      "message": "Starting a shared backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "done",
      "message": "Restarting web on feat/alpha to use the new backend"
    },
    {
      "op": "restart",
      "resource": "web",
      "state": "running",
      "message": "Restarting web on feat/beta to use the new backend"
    }
  ],
  "whileStartingCount": 14,
  "bothMovedAt": 2311,
  "firstProtGone": 2774,
  "afterConfirm": {
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 26360,
        "apiUrl": "http://localhost:4631",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 3,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 26299
        }
      }
    },
    "b": {
      "url": "http://127.0.0.1:4622/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
        "slot": 2,
        "banner": "beta lane banner",
        "hogMb": 50,
        "pid": 26405,
        "
… (4099 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S9: Cleanup of idle baseline instances — PASS

- PASS Protected (user-started) and A/B borrowing Plenum baseline backend are ready

<details><summary>evidence</summary>

```json
{
  "prot": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 27087,
    "startedAt": 1796667324485,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "a": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 27612,
    "startedAt": 1796667326112,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "b": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 3,
    "pid": 28150,
    "startedAt": 1796667326885,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4632"
    },
    "command": "node services/web.m
… (5350 more characters in results.json)
```

</details>

- PASS immediately after A and B stop, baseline backend stays alive during grace

<details><summary>evidence</summary>

```json
{
  "immediate": {
    "stopped": [],
    "notices": []
  },
  "baseImmediate": {
    "url": "http://127.0.0.1:4621/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 2,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 27592
    }
  },
  "backends": [
    {
      "pid": 27087,
      "ppid": 6769,
      "pgid": 27087,
      "rssKb": 102336,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 27592,
      "ppid": 6769,
      "pgid": 27592,
      "rssKb": 101872,
      "cpu": 0.3,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ]
}
```

</details>

- PASS after grace, Plenum-started baseline backend stops and a notice is recorded; Protected + infra stay

<details><summary>evidence</summary>

```json
{
  "afterGrace": {
    "stopped": [
      "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend"
    ],
    "notices": [
      {
        "id": "828db2e0-5653-4f86-a078-0ef00e1e9d4f",
        "at": 1796667331212,
        "kind": "auto-stop",
        "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "resource": "backend",
        "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
        "message": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it."
      }
    ]
  },
  "baseGone": {
    "url": "http://127.0.0.1:4621/whoami",
    "status": 0,
    "error": "ECONNREFUSED"
  },
  "basePortFree": true,
  "protAfterGrace": {
    "url": "http://127.0.0.1:4601/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 27087
    }
  },
  "notices": [
    {
      "id": "828db2e0-5653-4f86-a078-0ef00e1e9d4f",
      "at": 1796667331212,
      "kind": "auto-stop",
      "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "message": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it."
    }
  ],
  "backends": [
    {
      "pid": 27087,
      "ppid": 6769,
      "pgid": 27087,
      "rssKb": 102400,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667324054,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 27067,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667324485,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5
… (1058 more characters in results.json)
```

</details>

- PASS past long-running threshold: Protected is never auto-stopped and yields hints on board

<details><summary>evidence</summary>

```json
{
  "afterLong": {
    "stopped": [],
    "notices": []
  },
  "hints": [
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
      "kind": "long-running",
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "startedBy": "user",
      "external": false,
      "message": "Protected's backend has been running for 7s with no other lanes using it",
      "since": 1796667324485
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::web",
      "kind": "long-running",
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "startedBy": "user",
      "external": false,
      "message": "Protected's web has been running for 6s with no other lanes using it",
      "since": 1796667324916
    }
  ],
  "boardHints": [
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
      "kind": "long-running",
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "startedBy": "user",
      "external": false,
      "message": "Protected's backend has been running for 7s with no other lanes using it",
      "since": 1796667324485
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::web",
      "kind": "long-running",
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "startedBy": "user",
      "external": false,
      "message": "Protected's web has been running for 6s with no other lanes using it",
      "since": 1796667324916
    }
  ],
  "boardNotices": [
    {
      "id": "828db2e0-5653-4f86-a078-0ef00e1e9d4f",
      "at": 1796667331212,
      "kind": "auto-stop",
      "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "message": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it."
    }
  ],
  "protWebAfter": {
    "url": "http://127.0.0.1:4602/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "banner": "Stack demo: protected checkout",
      "hogMb": 50,
      "pid": 27107,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 27087
      }
    }
  },
  "instances": {
    "protected::infra": {
… (1885 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S10: Failure leaves the lane failed, no orphans — PASS

- PASS Protected and A (web only) running

<details><summary>evidence</summary>

```json
{
  "before": {
    "protected": {
      "url": "http://127.0.0.1:4602/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "banner": "Stack demo: protected checkout",
        "hogMb": 50,
        "pid": 29260,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29237
        }
      }
    },
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 29765,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29741
        }
      }
    }
  }
}
```

</details>

- PASS lane D is failed with the backend log tail

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta",
    "portSlot": 3,
    "pid": null,
    "startedAt": 1796667335906,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4632"
    },
    "command": "node services/backend.mjs",
    "running": false,
    "ready": false,
    "state": "failed",
    "error": "backend exited with code 7 before becoming ready\n19:15:35 [plenum] $ node services/backend.mjs\ndelta backend: cannot open config (exit 7)",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta::backend",
        "state": "failed",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta::web",
        "state": "stopped",
        "url": "http://localhost:4632"
      }
    ]
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta",
    "portSlot": 3,
    "pid": null,
    "startedAt": 1796667335906,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4632"
    },
    "command": "node services/backend.mjs",
    "running": false,
    "ready": false,
    "state": "failed",
    "error": "backend exited with code 7 before becoming ready\n19:15:35 [plenum] $ node services/backend.mjs\ndelta backend: cannot open config (exit 7)",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta::backend",
        "state": "failed",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/delta::web",
        "state": "stopped",
        "url": "http://localhost:4632"
      }
    ]

… (5 more characters in results.json)
```

</details>

- PASS no process of D is left and D's ports are free

<details><summary>evidence</summary>

```json
{
  "dProcs": [],
  "dBusy": [],
  "instances": {
    "<repo>/tmp/e2e-stack/stack-demo::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667331977,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 29217,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "<repo>/tmp/e2e-stack/stack-demo::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667332408,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 29237,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "<repo>/tmp/e2e-stack/stack-demo::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667332832,
      "command": "node services/web.mjs",
      "ports": {
        "web": 4602
      },
      "urls": {
        "web": "http://localhost:4602"
      },
      "envSig": "a78cfa6cc3e41ad3",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4602/status"
      ],
      "needs": {
        "backend": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
          "slot": 0
        }
      },
      "pid": 29260,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "slot": 2,
      "startedAt": 1796667333613,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4621
      },
      "urls": {
        "api": "http://localhost:4621"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [

… (2129 more characters in results.json)
```

</details>

- PASS other lanes unaffected (same pids, still answering)

<details><summary>evidence</summary>

```json
{
  "before": {
    "protected": {
      "url": "http://127.0.0.1:4602/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "banner": "Stack demo: protected checkout",
        "hogMb": 50,
        "pid": 29260,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29237
        }
      }
    },
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 29765,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29741
        }
      }
    }
  },
  "after": {
    "protected": {
      "url": "http://127.0.0.1:4602/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "banner": "Stack demo: protected checkout",
        "hogMb": 50,
        "pid": 29260,
        "apiUrl": "http://localhost:4601",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 0,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29237
        }
      }
    },
    "a": {
      "url": "http://127.0.0.1:4612/status",
      "status": 200,
      "body": {
        "service": "web",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "banner": "alpha lane banner",
        "hogMb": 50,
        "pid": 29765,
        "apiUrl": "http://localhost:4621",
        "api": {
          "service": "backend",
          "cwd": "<repo>/tmp/e2e-stack/stack-demo",
          "slot": 2,
          "branch": "main",
          "hogMb": 60,
          "dbPort": 4600,
          "pid": 29741
        }
      }
    }
  }
}
```

</details>

- PASS up --wait throws the failure; down clears it

<details><summary>evidence</summary>

```json
{
  "waited": {
    "thrown": "backend failed to start: backend exited with code 7 before becoming ready\n19:15:36 [plenum] $ node services/backend.mjs\ndelta backend: cannot open config (exit 7)"
  },
  "afterDown": null
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S11: CLI and MCP — PASS

- PASS Protected up with the full stack; two lanes exist

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 31223,
    "startedAt": 1796667337726,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "alpha": 1,
  "beta": 2
}
```

</details>

- PASS plenum up --with <unknown> fails and lists the valid names

<details><summary>evidence</summary>

```json
{
  "code": 1,
  "stderr": "unknown resource \"nope\" (known: infra, backend, web)\n"
}
```

</details>

- PASS plenum up --with web: web own, backend from the baseline, infra shared; web reaches the baseline backend over HTTP

<details><summary>evidence</summary>

```json
{
  "code": 0,
  "stderr": "",
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 32574,
    "startedAt": 1796667339895,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "webStatus": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 32574,
      "apiUrl": "http://localhost:4631",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 3,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 32553
      }
    }
  },
  "baselineWhoami": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo",
    "slot": 3,
    "branch": "main",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 32553
  },
  "baselineSlot": 3
}
```

</details>

- PASS plenum status shows where each of the lane's resources comes from

<details><summary>evidence</summary>

```json
{
  "stdout": "stack-demo  team=main\n  [0] main  protected  protected  slot=0  ready pid=31223\n      infra shared · backend own · web own\n  [1] feat/alpha  unmerged  lane  slot=1  ready pid=32574\n      infra shared · backend from baseline · web own\n  [2] feat/beta  unmerged  lane  slot=2  stopped\n",
  "line": "      infra shared · backend from baseline · web own"
}
```

</details>

- PASS MCP lane.up {resources:["web"]} starts only web; its web uses the same baseline backend

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 32993,
    "startedAt": 1796667340666,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4622"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
        "state": "ready",
        "url": "http://localhost:4622"
      }
    ]
  },
  "isError": false,
  "webStatus": {
    "url": "http://127.0.0.1:4622/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "slot": 2,
      "banner": "beta lane banner",
      "hogMb": 50,
      "pid": 32993,
      "apiUrl": "http://localhost:4631",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 3,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 32553
      }
    }
  },
  "backends": [
    {
      "pid": 31223,
      "ppid": 6769,
      "pgid": 31223,
      "rssKb": 102352,
      "cpu": 0,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    },
    {
      "pid": 32553,
      "ppid": 1,
      "pgid": 32553,
      "rssKb": 101968,
      "cpu": 0.3,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ]
}
```

</details>

- PASS MCP lane.status: per-lane resources {name, source, state} and top-level instances {resource, owner, startedBy, state}

<details><summary>evidence</summary>

```json
{
  "lanes": [
    {
      "name": "main",
      "resources": [
        {
          "name": "infra",
          "source": "shared",
          "state": "ready"
        },
        {
          "name": "backend",
          "source": "own",
          "state": "ready"
        },
        {
          "name": "web",
          "source": "own",
          "state": "ready"
        }
      ]
    },
    {
      "name": "feat/alpha",
      "resources": [
        {
          "name": "infra",
          "source": "shared",
          "state": "ready"
        },
        {
          "name": "backend",
          "source": "baseline",
          "state": "ready"
        },
        {
          "name": "web",
          "source": "own",
          "state": "ready"
        }
      ]
    },
    {
      "name": "feat/beta",
      "resources": [
        {
          "name": "infra",
          "source": "shared",
          "state": "ready"
        },
        {
          "name": "backend",
          "source": "baseline",
          "state": "ready"
        },
        {
          "name": "web",
          "source": "own",
          "state": "ready"
        }
      ]
    }
  ],
  "instances": [
    {
      "resource": "infra",
      "owner": "shared",
      "startedBy": "plenum",
      "state": "ready"
    },
    {
      "resource": "backend",
      "owner": "protected",
      "startedBy": "user",
      "state": "ready"
    },
    {
      "resource": "web",
      "owner": "protected",
      "startedBy": "user",
      "state": "ready"
    },
    {
      "resource": "backend",
      "owner": "baseline",
      "startedBy": "plenum",
      "state": "ready"
    },
    {
      "resource": "web",
      "owner": "feat/alpha",
      "startedBy": "user",
      "state": "ready"
    },
    {
      "resource": "web",
      "owner": "feat/beta",
      "startedBy": "user",
      "state": "ready"
    }
  ],
  "registry": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667337295,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 31203,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-st
… (3539 more characters in results.json)
```

</details>

- PASS MCP refuses force and rejects unknown or non-list resources

<details><summary>evidence</summary>

```json
{
  "forced": "Refused: agents can't start a lane with force, because that skips the migration check. Ask the user to start this lane from the Plenum board.",
  "unknown": "unknown resource \"nope\" (known: infra, backend, web)",
  "notList": "resources must be a list of resource names"
}
```

</details>

- PASS plenum down stops the lane's own web only

<details><summary>evidence</summary>

```json
{
  "code": 0,
  "down": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": null,
    "startedAt": 1796667339895,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": false,
    "ready": false,
    "state": "stopped",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "webAfter": {
    "url": "http://127.0.0.1:4612/status",
    "status": 0,
    "error": "ECONNREFUSED"
  },
  "webBStill": {
    "url": "http://127.0.0.1:4622/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "slot": 2,
      "banner": "beta lane banner",
      "hogMb": 50,
      "pid": 32993,
      "apiUrl": "http://localhost:4631",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 3,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 32553
      }
    }
  }
}
```

</details>

- PASS MCP lane.up updates a running lane's resource set without force

<details><summary>evidence</summary>

```json
{
  "expand": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 33608,
    "startedAt": 1796667341827,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4622"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
        "state": "ready",
        "url": "http://localhost:4622"
      }
    ]
  },
  "isError": false,
  "betaBackend": {
    "service": "backend",
    "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "slot": 2,
    "branch": "feat/beta",
    "hogMb": 60,
    "dbPort": 4600,
    "pid": 33608
  }
}
```

</details>

- PASS MCP lane.down stops the other lane

<details><summary>evidence</summary>

```json
{
  "down": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": null,
    "startedAt": 1796667341827,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4622"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": false,
    "ready": false,
    "state": "stopped",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
        "state": "ready",
        "url": "http://localhost:4622"
      }
    ]
  },
  "webAfter": {
    "url": "http://127.0.0.1:4622/status",
    "status": 0,
    "error": "ECONNREFUSED"
  },
  "apiAfter": {
    "url": "http://127.0.0.1:4621/whoami",
    "status": 0,
    "error": "ECONNREFUSED"
  }
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S12: Hand-edited bad manifest (cycle) falls back to run — PASS

- PASS Settings reads the cycle as a problem

<details><summary>evidence</summary>

```json
{
  "problems": [
    "resources: dependency cycle backend → web → backend"
  ]
}
```

</details>

- PASS Protected starts with `run` and warning resources-invalid

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 34350,
    "startedAt": 1796667343675,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "warnings": [
      {
        "code": "resources-invalid",
        "message": "The resources in .plenum/lane.yaml are invalid, so Start ran `run` instead.\nresources: dependency cycle backend → web → backend"
      }
    ]
  },
  "status": {
    "url": "http://127.0.0.1:4602/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "banner": "Stack demo: protected checkout",
      "hogMb": 50,
      "pid": 34373,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 34372
      }
    }
  },
  "instances": {}
}
```

</details>

- PASS a lane also runs through `run` with the warning

<details><summary>evidence</summary>

```json
{
  "up": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 1,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 34854,
    "startedAt": 1796667344225,
    "urls": {
      "api": "http://localhost:4611",
      "web": "http://localhost:4612"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "warnings": [
      {
        "code": "resources-invalid",
        "message": "The resources in .plenum/lane.yaml are invalid, so Start ran `run` instead.\nresources: dependency cycle backend → web → backend"
      }
    ]
  },
  "status": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 34881,
      "apiUrl": "http://localhost:4611",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "branch": "feat/alpha",
        "hogMb": 60,
        "dbPort": 4610,
        "pid": 34880
      }
    }
  },
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 34854,
    "startedAt": 1796667344225,
    "urls": {
      "api": "http://localhost:4611",
      "web": "http://localhost:4612"
    },
    "command": "node services/all.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "warnings": [
      {
        "code": "resources-invalid",
        "message": "The resources in .plenum/lane.yaml are invalid, so Start ran `run` instead.\nresources: dependency cycle backend → web → backend"
      }
    ]
  }
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S13: Races: concurrent starts share one baseline backend — PASS

- PASS both lanes ready (CLI and library started together)

<details><summary>evidence</summary>

```json
{
  "cli": {
    "code": 0,
    "json": null,
    "stderr": ""
  },
  "lib": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 2,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 36365,
    "startedAt": 1796667346540,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4622"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
        "state": "ready",
        "url": "http://localhost:4622"
      }
    ]
  },
  "a": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 36344,
    "startedAt": 1796667346047,
    "urls": {
      "api": "http://localhost:4631",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4631"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "b": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
    "portSlot": 2,
    "pid": 36365,
    "startedAt": 1796667346540,
    "urls": {
      "api": "http:/
… (836 more characters in results.json)
```

</details>

- PASS exactly one backend process and one baseline backend row; both lanes use it

<details><summary>evidence</summary>

```json
{
  "backends": [
    {
      "pid": 36305,
      "ppid": 1,
      "pgid": 36305,
      "rssKb": 102304,
      "cpu": 0.3,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "dbs": [
    {
      "pid": 36246,
      "ppid": 6769,
      "pgid": 36246,
      "rssKb": 68304,
      "cpu": 0,
      "command": "node services/db.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667345551,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 36246,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    ".plenum/baseline::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "slot": 3,
      "startedAt": 1796667345624,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4631
      },
      "urls": {
        "api": "http://localhost:4631"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4631/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 36305,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    ".worktrees/alpha::web": {
      "resource": "web",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "startedAt": 1796667346047,
      "command": "node services/web.mjs",
      "ports": {
        "web": 4612
      },
      "urls": {
        "web": "http://localhost:4612"
      },
      "envSig": "e917521b6f12b7bf",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "readyEntries": [
        "http://localhost:4612/status"
      ],
      "needs": {
        "backend": {
          "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
          "slot": 3
        }
      },
      "pid": 36344,
      "ready": true,
      "state": "ready",
      "startedBy": "user"
    },
    ".worktrees/beta::web": {
      "resource": "we
… (1799 more characters in results.json)
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### S15: Metrics match ps — PASS

- PASS Protected, shared infra, baseline, and lanes started

<details><summary>evidence</summary>

```json
{
  "ready": true,
  "instanceCount": 7,
  "laneCount": 3,
  "hasShared": true,
  "hasBaseline": true,
  "hasProtected": true,
  "hasAlpha": true,
  "hasBeta": true
}
```

</details>

- PASS sampleUsage RSS per PID matches independent ps within 10%

<details><summary>evidence</summary>

```json
{
  "comparisons": [
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
      "resource": "backend",
      "lane": null,
      "shared": false,
      "startedBy": "plenum",
      "pid": 37726,
      "reportedRssBytes": 125714432,
      "psRssBytes": 125714432,
      "diffPct": 0,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 3679
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
      "resource": "web",
      "lane": "feat/alpha",
      "shared": false,
      "startedBy": "user",
      "pid": 37746,
      "reportedRssBytes": 171376640,
      "psRssBytes": 171638784,
      "diffPct": 0.15,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 3243
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::backend",
      "resource": "backend",
      "lane": "feat/beta",
      "shared": false,
      "startedBy": "user",
      "pid": 38285,
      "reportedRssBytes": 125632512,
      "psRssBytes": 125632512,
      "diffPct": 0,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 2461
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
      "resource": "web",
      "lane": "feat/beta",
      "shared": false,
      "startedBy": "user",
      "pid": 38305,
      "reportedRssBytes": 171098112,
      "psRssBytes": 171098112,
      "diffPct": 0,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 2029
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::backend",
      "resource": "backend",
      "lane": "main",
      "shared": false,
      "startedBy": "user",
      "pid": 37214,
      "reportedRssBytes": 125681664,
      "psRssBytes": 125681664,
      "diffPct": 0,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 4864
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
      "resource": "infra",
      "lane": null,
      "shared": true,
      "startedBy": "plenum",
      "pid": 37194,
      "reportedRssBytes": 123355136,
      "psRssBytes": 123355136,
      "diffPct": 0,
      "within10Pct": true,
      "cpuPercent": 0,
      "uptimeMs": 5296
    },
    {
      "key": "<repo>/tmp/e2e-stack/stack-demo::web",
      "resource": "web",
      "lane": "main",
      "shared": false,
      "startedBy": "user",
      "pid": 37234,
      "reportedRssBytes": 171606016,
      "psRssBytes": 171622400,
      "diffPct": 0.01,
      "within10Pct": true,
      "cp
… (48 more characters in results.json)
```

</details>

- PASS cpuPercent is finite, uptimeMs > 0 and grows, totalRssBytes / budgetBytes matches

<details><summary>evidence</summary>

```json
{
  "cpuFinite": true,
  "uptimePositive": true,
  "uptimeGrew": true,
  "totalRssBytes": 1014464512,
  "sumInstances": 1014464512,
  "budgetBytes": 1073741824,
  "totalRatio": 0.9448,
  "lanes": [
    {
      "lane": "main",
      "path": "<repo>/tmp/e2e-stack/stack-demo",
      "isPrimary": true,
      "rssBytes": 297287680
    },
    {
      "lane": "feat/alpha",
      "path": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "isPrimary": false,
      "rssBytes": 171376640
    },
    {
      "lane": "feat/beta",
      "path": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "isPrimary": false,
      "rssBytes": 296730624
    }
  ]
}
```

</details>

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U1: Settings → Lane: build the resource graph — PASS

- PASS graph draws three nodes with their icons and two edges before Save

<details><summary>evidence</summary>

```json
{
  "emptyGraph": {
    "nodes": 0
  },
  "drawn": {
    "nodes": [
      {
        "name": "infra",
        "icon": "#i-database",
        "expose": null,
        "shared": true
      },
      {
        "name": "backend",
        "icon": "#i-hard-drives",
        "expose": "api",
        "shared": false
      },
      {
        "name": "web",
        "icon": "#i-browser",
        "expose": "web",
        "shared": false
      }
    ],
    "edges": 2
  },
  "unsaved": "Unsaved changes"
}
```

</details>

- PASS Save writes the resources block and keeps the file's comments

<details><summary>evidence</summary>

```json
{
  "file": "# stack-demo control recipe: no resources, the whole app stack per lane (today's behaviour).\nversion: 1\nrun: node services/all.mjs\nready: [\"http://localhost:{port.api}/health\", \"http://localhost:{port.web}/status\"]\nresources:\n  infra:\n    run: \"node services/db.mjs\"\n    ready: [4600]\n    shared: true\n    icon: database\n  backend:\n    run: \"node services/backend.mjs\"\n    ready: [\"http://localhost:{port.api}/health\"]\n    needs: [infra]\n    expose: [api]\n    icon: hard-drives\n  web:\n    run: \"node services/web.mjs\"\n    ready: [\"http://localhost:{port.web}/status\"]\n    needs: [backend]\n    expose: [web]\n    icon: browser\nprotected: shared\n# The db runs once for the repo; every lane talks to it on its fixed port.\n# It is not in ports.expose: Protected's port check would then collide with the running shared db.\nshared:\n  run: node services/db.mjs\n  ready: [4600]\n  env:\n    PLENUM_PORT_DB: 4600\nenv:\n  set:\n    PLENUM_PORT_DB: 4600\nports:\n  offset: 10\n  slots: 8\n  expose:\n    api:\n      port: 4601\n      kind: backend\n    web:\n      port: 4602\n      kind: frontend\n",
  "keptComments": [
    "# stack-demo control recipe: no resources, the whole app stack per lane (today's behaviour).",
    "# The db runs once for the repo; every lane talks to it on its fixed port.",
    "# It is not in ports.expose: Protected's port check would then collide with the running shared db."
  ],
  "lostComments": [],
  "resources": {
    "infra": {
      "run": "node services/db.mjs",
      "ready": [
        4600
      ],
      "shared": true,
      "icon": "database"
    },
    "backend": {
      "run": "node services/backend.mjs",
      "ready": [
        "http://localhost:{port.api}/health"
      ],
      "needs": [
        "infra"
      ],
      "expose": [
        "api"
      ],
      "icon": "hard-drives"
    },
    "web": {
      "run": "node services/web.mjs",
      "ready": [
        "http://localhost:{port.web}/status"
      ],
      "needs": [
        "backend"
      ],
      "expose": [
        "web"
      ],
      "icon": "browser"
    }
  },
  "protected": "shared",
  "problems": []
}
```

</details>

- PASS reopening the page shows the same graph and Protected mode from disk

<details><summary>evidence</summary>

```json
{
  "nodes": [
    {
      "name": "infra",
      "icon": "#i-database",
      "expose": null,
      "shared": true
    },
    {
      "name": "backend",
      "icon": "#i-hard-drives",
      "expose": "api",
      "shared": false
    },
    {
      "name": "web",
      "icon": "#i-browser",
      "expose": "web",
      "shared": false
    }
  ],
  "edges": 2,
  "protectedSel": "shared",
  "sameSvg": true
}
```

</details>

- PASS a hand-edited cycle shows the warning row

<details><summary>evidence</summary>

```json
{
  "edit": "backend:\n    run: \"node services/backend.mjs\"\n    ready: [\"http://localhost:{port.api}/health\"]\n    needs: [infra, web]",
  "problem": "ProblemIn the file on diskresources: dependency cycle backend → web → backend"
}
```

</details>

- PASS screenshots

<details><summary>evidence</summary>

```json
{
  "screenshots": [
    "U1-editor-unsaved.png",
    "U1-editor-saved.png",
    "U1-editor-reopened.png",
    "U1-editor-reopened-light.png",
    "U1-editor-narrow.png",
    "U1-editor-cycle.png"
  ]
}
```

</details>

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-unsaved.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-saved.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-reopened.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-reopened-light.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-narrow.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U1-editor-cycle.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U2: First Start opens the Start guide — PASS

- PASS guide opens on first Start: one checkbox per resource, infra fixed as shared, graph beside it, defaults checked

<details><summary>evidence</summary>

```json
{
  "heading": "What will you change in this lane?",
  "rows": [
    {
      "name": "infra",
      "checked": false,
      "disabled": true,
      "line": "shared by every lane",
      "port": ":4600"
    },
    {
      "name": "backend",
      "checked": true,
      "disabled": false,
      "line": "runs in this lane",
      "port": ":4611"
    },
    {
      "name": "web",
      "checked": true,
      "disabled": false,
      "line": "runs in this lane",
      "port": ":4612"
    }
  ],
  "graph": {
    "nodes": 3,
    "edges": 2
  },
  "layout": {
    "beside": true,
    "graphFits": true
  }
}
```

</details>

- PASS Space on a checkbox keeps focus on it after the plan answers; old lines are dimmed while it is pending

<details><summary>evidence</summary>

```json
{
  "focus": {
    "res": "backend",
    "inSheet": true
  },
  "whilePending": {
    "dimmed": true,
    "preview": "Checking what Start would run…"
  }
}
```

</details>

- PASS unchecking backend shows it borrowed from the shared backend with its port; preview and the shared-backend note update

<details><summary>evidence</summary>

```json
{
  "rows": {
    "infra": {
      "name": "infra",
      "checked": false,
      "disabled": true,
      "line": "shared by every lane",
      "port": ":4600"
    },
    "backend": {
      "name": "backend",
      "checked": false,
      "disabled": false,
      "line": "uses the shared backend",
      "port": ":4621"
    },
    "web": {
      "name": "web",
      "checked": true,
      "disabled": false,
      "line": "runs in this lane",
      "port": ":4612"
    }
  },
  "preview": "Starts shared infra, one shared backend for all lanes, and web.",
  "note": "A shared backend is one copy Plenum starts for every lane that doesn’t change it. Plenum will also start a shared backend. You can stop it from the lane list."
}
```

</details>

- PASS nothing checked: Start disabled with a hint

<details><summary>evidence</summary>

```json
{
  "disabled": true,
  "hint": "Pick at least one resource to run in this lane."
}
```

</details>

- PASS narrow window: the graph stacks under the list

<details><summary>evidence</summary>

```json
{
  "beside": false,
  "graphFits": true
}
```

</details>

- PASS Start with web only: web is the lane's own instance, a Plenum-started baseline backend serves it

<details><summary>evidence</summary>

```json
{
  "selection": [
    "web"
  ],
  "proc": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": null,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
    "portSlot": 1,
    "pid": 40466,
    "startedAt": 1796667369730,
    "urls": {
      "api": "http://localhost:4621",
      "web": "http://localhost:4612"
    },
    "command": "node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "baseline",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
        "state": "ready",
        "url": "http://localhost:4621"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
        "state": "ready",
        "url": "http://localhost:4612"
      }
    ]
  },
  "laneSlot": 1,
  "baselineSlot": 2,
  "status": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 40466,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 40435
      }
    }
  },
  "baselineWhoami": {
    "url": "http://127.0.0.1:4621/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 2,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 40435
    }
  },
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667368844,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 40401,
      "ready": true,
      "state": "ready",
      "startedBy":
… (1969 more characters in results.json)
```

</details>

- PASS the lane row shows the set (not repeated in the strip); Resources… stays available while running

<details><summary>evidence</summary>

```json
{
  "text": "web · shared backend",
  "stripSet": false,
  "resBtn": {
    "disabled": false,
    "tip": "Resources…"
  }
}
```

</details>

- PASS screenshots

<details><summary>evidence</summary>

```json
{
  "screenshots": [
    "U2-guide-default.png",
    "U2-guide-web-only.png",
    "U2-guide-empty.png",
    "U2-guide-light.png",
    "U2-guide-narrow.png",
    "U2-strip-running.png",
    "U2-strip-running-panel.png",
    "U2-strip-running-light.png"
  ]
}
```

</details>

![screenshots](2026-12-06-lane-resource-graph-shots/U2-guide-default.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-guide-web-only.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-guide-empty.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-guide-light.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-guide-narrow.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-strip-running.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-strip-running-panel.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U2-strip-running-light.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U3: Board tree — PASS

- PASS (a) board payload: Infrastructure root, Protected isolated, baseline backend with alpha + beta, gamma on its own

<details><summary>evidence</summary>

```json
{
  "tree": {
    "infra": {
      "resources": [
        "infra"
      ],
      "state": "running"
    },
    "protected": {
      "index": 0,
      "sharing": false,
      "lanes": []
    },
    "baseline": {
      "resources": [
        "backend"
      ],
      "state": "running",
      "startedBy": "plenum",
      "lanes": [
        1,
        2
      ]
    },
    "lanes": [
      3
    ]
  },
  "lanes": [
    {
      "index": 0,
      "name": "main",
      "resources": [
        "infra:shared",
        "backend:own",
        "web:own"
      ]
    },
    {
      "index": 1,
      "name": "feat/alpha",
      "resources": [
        "infra:shared",
        "backend:baseline",
        "web:own"
      ]
    },
    {
      "index": 2,
      "name": "feat/beta",
      "resources": [
        "infra:shared",
        "backend:baseline",
        "web:own"
      ]
    },
    {
      "index": 3,
      "name": "feat/gamma",
      "resources": [
        "infra:shared",
        "backend:own",
        "web:own"
      ]
    }
  ],
  "baselineSlot": 2,
  "instances": [
    "<repo>/tmp/e2e-stack/stack-demo::infra",
    "<repo>/tmp/e2e-stack/stack-demo::backend",
    "<repo>/tmp/e2e-stack/stack-demo::web",
    "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
    "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
    "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta::web",
    "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma::backend",
    "<repo>/tmp/e2e-stack/stack-demo/.worktrees/gamma::web"
  ]
}
```

</details>

- PASS (a) DOM: Infrastructure → Protected → backend (started by Plenum) → alpha, beta nested → gamma; plain lane rows

<details><summary>evidence</summary>

```json
{
  "rendered": "Infrastructure — infra\n  main — Protected · Running · Shared data\n  backend — shared · started by Plenum\n    feat/alpha — web · shared backend\n    feat/beta — web · shared backend\n  feat/gamma — web · own backend",
  "perResourceRows": 0
}
```

</details>

- PASS (a) resource lane terminal: one tab per instance (own web first, borrowed infra and backend), each showing that instance's log

<details><summary>evidence</summary>

```json
{
  "tabs": [
    {
      "text": "web",
      "on": true,
      "title": "web · runs in this lane"
    },
    {
      "text": "infra",
      "on": false,
      "title": "infra · shared by every lane, read only"
    },
    {
      "text": "backend",
      "on": false,
      "title": "backend · the shared one, read only"
    }
  ],
  "web": ")))))))))))))))))))))))))))))))).xterm-dom-renderer-owner-1 .xterm-rows span { display: inline-block; height: 100%; vertical-align: top;}.xterm-dom-renderer-owner-1 .xterm-rows { pointer-events: none; color: #d8dbe1; font-family: ui-monospace, \"SF Mono\", Menlo, monospace; font-size: 12px; font-kerni",
  "backend": "33333333333333333333333333333333.xterm-dom-renderer-owner-1 .xterm-rows span { display: inline-block; height: 100%; vertical-align: top;}.xterm-dom-renderer-owner-1 .xterm-rows { pointer-events: none; color: #d8dbe1; font-family: ui-monospace, \"SF Mono\", Menlo, monospace; font-size: 12px; font-kerni"
}
```

</details>

- PASS (a) stopping the baseline asks first and names both lanes; Cancel stops nothing

<details><summary>evidence</summary>

```json
{
  "sheet": {
    "title": "Stop the shared backend?",
    "body": "These 2 lanes use it. They stop first, so none keeps running without its backend. Their web stops; their code and logs stay. Protected and Infrastructure keep running.",
    "lanes": [
      "feat/alpha",
      "feat/beta"
    ],
    "submit": "Stop the shared backend and 2 lanes"
  },
  "afterCancel": {
    "baseline": true,
    "alphaWeb": true,
    "betaWeb": true,
    "sheetGone": true
  }
}
```

</details>

- PASS (a) confirming stops alpha and beta, then the baseline; Protected, gamma and infra keep running; stopped alpha's strip shows its saved selection

<details><summary>evidence</summary>

```json
{
  "alphaWeb": true,
  "betaWeb": true,
  "protectedApi": true,
  "gammaApi": true,
  "db": true,
  "instances": [
    "../stack-demo::infra",
    "../stack-demo::backend",
    "../stack-demo::web",
    ".worktrees/gamma::backend",
    ".worktrees/gamma::web"
  ],
  "backends": 2,
  "rendered": "Infrastructure — infra\n  main — Protected · Running · Shared data\n  feat/alpha\n  feat/beta\n  feat/gamma — web · own backend",
  "stoppedStrip": "web"
}
```

</details>

- PASS (b) board payload with protected: shared: alpha + beta under Protected, no baseline

<details><summary>evidence</summary>

```json
{
  "tree": {
    "infra": {
      "resources": [
        "infra"
      ],
      "state": "running"
    },
    "protected": {
      "index": 0,
      "sharing": true,
      "lanes": [
        1,
        2
      ]
    },
    "baseline": null,
    "lanes": [
      3
    ]
  },
  "alpha": [
    {
      "name": "infra",
      "source": "shared",
      "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
      "state": "ready"
    },
    {
      "name": "backend",
      "source": "protected",
      "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
      "state": "ready",
      "url": "http://localhost:4601"
    },
    {
      "name": "web",
      "source": "own",
      "instance": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha::web",
      "state": "ready",
      "url": "http://localhost:4612"
    }
  ],
  "instances": [
    "../stack-demo::infra",
    "../stack-demo::backend",
    "../stack-demo::web",
    ".worktrees/alpha::web",
    ".worktrees/beta::web"
  ]
}
```

</details>

- PASS (b) DOM: alpha and beta nest under Protected; gamma stays at the top level

<details><summary>evidence</summary>

```json
{
  "rendered": "Infrastructure — infra\n  main — Protected · Running · Shared data\n    feat/alpha — web · Protected’s backend\n    feat/beta — web · Protected’s backend\n  feat/gamma"
}
```

</details>

- PASS screenshots

<details><summary>evidence</summary>

```json
{
  "screenshots": [
    "U3-tree-isolated.png",
    "U3-tree-isolated-panel.png",
    "U3-tree-isolated-panel-light.png",
    "U3-tree-isolated-narrow.png",
    "U3-log-tabs-web.png",
    "U3-log-tabs-backend.png",
    "U3-stop-confirm.png",
    "U3-stop-confirm-light.png",
    "U3-after-stop.png",
    "U3-tree-sharing.png",
    "U3-tree-sharing-panel.png",
    "U3-tree-sharing-panel-light.png"
  ]
}
```

</details>

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-isolated.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-isolated-panel.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-isolated-panel-light.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-isolated-narrow.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-log-tabs-web.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-log-tabs-backend.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-stop-confirm.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-stop-confirm-light.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-after-stop.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-sharing.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-sharing-panel.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U3-tree-sharing-panel-light.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U4: Load state during reconcile — PASS

- PASS (a) live Resources… (web → backend+web): Apply label, guide closes immediately, inline steps shown mid-flight, then settled tree + notice

<details><summary>evidence</summary>

```json
{
  "submitLabel": "Apply",
  "expanded": [
    {
      "name": "infra",
      "checked": false,
      "line": "shared by every lane"
    },
    {
      "name": "backend",
      "checked": true,
      "line": "runs in this lane"
    },
    {
      "name": "web",
      "checked": true,
      "line": "runs in this lane"
    }
  ],
  "mid": {
    "title": "Applying changes",
    "count": "0/2",
    "steps": [
      {
        "state": "running",
        "text": "Starting backend for feat/alpha"
      },
      {
        "state": "pending",
        "text": "Restarting web on feat/alpha to use the new backend"
      }
    ]
  },
  "settledToast": "Updated resources for feat/alpha",
  "afterExpand": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 45548,
      "apiUrl": "http://localhost:4611",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
        "slot": 1,
        "branch": "feat/alpha",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 45367
      }
    }
  }
}
```

</details>

- PASS (a) narrow back (backend+web → web): alpha nests under baseline backend again

<details><summary>evidence</summary>

```json
{
  "afterNarrow": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 45726,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 45115
      }
    }
  },
  "backends": 2
}
```

</details>

- PASS (b) Settings → Lane Protected=Shares applies live and nests alpha under Protected

<details><summary>evidence</summary>

```json
{
  "protOnSteps": null,
  "afterProtOn": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 45953,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 44614
      }
    }
  },
  "baseline": null
}
```

</details>

- PASS (b) Protected=Isolated shows load state ("Starting a shared backend") then settles back to baseline

<details><summary>evidence</summary>

```json
{
  "midProt": {
    "title": "Applying changes",
    "count": "0/2",
    "steps": [
      {
        "state": "running",
        "text": "Starting a shared backend"
      },
      {
        "state": "pending",
        "text": "Restarting web on feat/alpha to use the new backend"
      }
    ]
  }
}
```

</details>

- PASS (c) failing switch keeps old binding running and shows inline switch-failed notice with log tail

<details><summary>evidence</summary>

```json
{
  "notice": {
    "title": "Couldn't switch to its own backend. Still using the shared backend.",
    "tail": "backend exited with code 1 before becoming ready\n19:16:51 [plenum] $ node services/backend.mjs\nboom-alpha-backend cannot start",
    "rowMeta": "notice"
  },
  "stillServing": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 46141,
      "apiUrl": "http://localhost:4621",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 2,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 46074
      }
    }
  }
}
```

</details>

- PASS (c) narrowing back to web clears the switch-failed notice

<details><summary>evidence</summary>

```json
{
  "cleared": true
}
```

</details>

- PASS screenshots

<details><summary>evidence</summary>

```json
{
  "screenshots": [
    "U4-guide-running.png",
    "U4-reconcile-selection.png",
    "U4-reconcile-selection-panel.png",
    "U4-reconcile-selection-panel-light.png",
    "U4-reconcile-protected.png",
    "U4-switch-failed-panel.png",
    "U4-switch-failed-panel-light.png"
  ]
}
```

</details>

![screenshots](2026-12-06-lane-resource-graph-shots/U4-guide-running.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-reconcile-selection.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-reconcile-selection-panel.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-reconcile-selection-panel-light.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-reconcile-protected.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-switch-failed-panel.jpg)

![screenshots](2026-12-06-lane-resource-graph-shots/U4-switch-failed-panel-light.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U5: Resources page — PASS

- PASS showLaneResources is OFF by default and polling runs strictly while Resources page is visible

<details><summary>evidence</summary>

```json
{
  "defaultHidden": {
    "laneMemCount": 0,
    "panelTotalCount": 0
  },
  "pollOnResources": {
    "created": 1,
    "cleared": 0,
    "activeCount": 1
  },
  "pollWhenHidden": {
    "created": 1,
    "cleared": 1,
    "activeCount": 0
  },
  "pollAfterRestore": {
    "created": 2,
    "cleared": 1,
    "activeCount": 1
  },
  "pollOnGeneral": {
    "created": 2,
    "cleared": 2,
    "activeCount": 0
  },
  "pollOnBoard": {
    "created": 3,
    "cleared": 3,
    "activeCount": 0
  },
  "prevUp": "2 s,2 s,3 s,4 s,5 s,5 s,4 s",
  "afterPollUp": "7 s,8 s,8 s,9 s,10 s,9 s,10 s"
}
```

</details>

- PASS Resources page shows budget bar, instance table (icon, resource, owner/Plenum, memory, CPU, uptime, startedBy), and heavy flag

<details><summary>evidence</summary>

```json
{
  "pageState": {
    "heading": "Resources",
    "toggleChecked": "false",
    "total": "869 MB",
    "budget": "384 MB",
    "cpuTotal": "0.4% CPU",
    "segmentCount": 7,
    "heavySegments": [
      {
        "bg": "var(--lane-2)",
        "shadow": "rgb(242, 201, 76) 0px 0px 0px 1px inset"
      },
      {
        "bg": "var(--lane-2)",
        "shadow": "rgb(242, 201, 76) 0px 0px 0px 1px inset"
      }
    ],
    "serviceHead": "Service",
    "rows": [
      {
        "resource": "web",
        "ownerLabel": "feat/beta",
        "iconHref": "#i-browser",
        "subtitle": "feat/beta",
        "memory": "383 MB",
        "cpu": "0.2%",
        "up": "2 s",
        "by": "you",
        "hot": true,
        "heavyBadge": "Heavy",
        "heavyTip": "Uses 100% of the budget. Does it need its own backend? Use Resources… on this lane."
      },
      {
        "resource": "backend",
        "ownerLabel": "feat/beta",
        "iconHref": "#i-hard-drives",
        "subtitle": "feat/beta",
        "memory": "262 MB",
        "cpu": "0%",
        "up": "2 s",
        "by": "you",
        "hot": true,
        "heavyBadge": "Heavy",
        "heavyTip": "Uses 68% of the budget. Does it need its own backend? Use Resources… on this lane."
      },
      {
        "resource": "web",
        "ownerLabel": "feat/alpha",
        "iconHref": "#i-browser",
        "subtitle": "feat/alpha",
        "memory": "69 MB",
        "cpu": "0.2%",
        "up": "3 s",
        "by": "you",
        "hot": false,
        "heavyBadge": "",
        "heavyTip": ""
      },
      {
        "resource": "web",
        "ownerLabel": "main",
        "iconHref": "#i-browser",
        "subtitle": "main",
        "memory": "49 MB",
        "cpu": "0%",
        "up": "4 s",
        "by": "you",
        "hot": false,
        "heavyBadge": "",
        "heavyTip": ""
      },
      {
        "resource": "backend",
        "ownerLabel": "main",
        "iconHref": "#i-hard-drives",
        "subtitle": "main",
        "memory": "37 MB",
        "cpu": "0%",
        "up": "5 s",
        "by": "you",
        "hot": false,
        "heavyBadge": "",
        "heavyTip": ""
      },
      {
        "resource": "infra",
        "ownerLabel": "Shared",
        "iconHref": "#i-database",
        "subtitle": "shared · started by Plenum",
        "memory": "35 MB",
        "cpu": "0%",
        "up": "5 s",
        "by": "Plenum",
        "hot": false,
        "heavyBadge": "",
        "heavyTip": ""
      
… (448 more characters in results.json)
```

</details>

- PASS Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off

<details><summary>evidence</summary>

```json
{
  "boardWithNumbers": {
    "lanes": [
      {
        "name": "Infrastructure",
        "mem": null,
        "heavy": false
      },
      {
        "name": "main",
        "mem": "86 MB",
        "heavy": false
      },
      {
        "name": "backend",
        "mem": "36 MB",
        "heavy": false
      },
      {
        "name": "feat/alpha",
        "mem": "67 MB",
        "heavy": false
      },
      {
        "name": "feat/beta",
        "mem": "555 MB",
        "heavy": true
      }
    ],
    "footerLabel": "Memory",
    "footerValue": "778 MB / 384 MB"
  },
  "screenshots": [
    "U5-resources-dark.png",
    "U5-resources-light.png",
    "U5-board-numbers-dark.png",
    "U5-board-numbers-panel-dark.png",
    "U5-board-numbers-light.png",
    "U5-board-numbers-panel-light.png"
  ]
}
```

</details>

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-resources-dark.jpg)

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-resources-light.jpg)

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-board-numbers-dark.jpg)

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-board-numbers-panel-dark.jpg)

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-board-numbers-light.jpg)

![Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off](2026-12-06-lane-resource-graph-shots/U5-board-numbers-panel-light.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### U6: Cleanup hint and notice — PASS

- PASS (a) Protected stop confirm names borrowing lanes and Cancel stops nothing

<details><summary>evidence</summary>

```json
{
  "confirmSheet": {
    "title": "Stop main?",
    "body": "feat/alpha and feat/beta use main’s backend. Plenum starts a shared backend, restarts their web, then stops main’s backend and web.",
    "lanes": [
      "feat/alpha",
      "feat/beta"
    ],
    "submit": "Move 2 lanes and stop main"
  },
  "protAfterCancel": {
    "url": "http://127.0.0.1:4601/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 49156
    }
  },
  "aAfterCancel": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 49676,
      "apiUrl": "http://localhost:4601",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 0,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 49156
      }
    }
  }
}
```

</details>

- PASS (a) Confirm moves lanes to baseline first, then stops Protected

<details><summary>evidence</summary>

```json
{
  "bslot1": 3,
  "aOnBase": {
    "url": "http://127.0.0.1:4612/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/alpha",
      "slot": 1,
      "banner": "alpha lane banner",
      "hogMb": 50,
      "pid": 50571,
      "apiUrl": "http://localhost:4631",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 3,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 50559
      }
    }
  },
  "bOnBase": {
    "url": "http://127.0.0.1:4622/status",
    "status": 200,
    "body": {
      "service": "web",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo/.worktrees/beta",
      "slot": 2,
      "banner": "beta lane banner",
      "hogMb": 50,
      "pid": 50580,
      "apiUrl": "http://localhost:4631",
      "api": {
        "service": "backend",
        "cwd": "<repo>/tmp/e2e-stack/stack-demo",
        "slot": 3,
        "branch": "main",
        "hogMb": 60,
        "dbPort": 4600,
        "pid": 50559
      }
    }
  },
  "backends": [
    {
      "pid": 50559,
      "ppid": 50361,
      "pgid": 50559,
      "rssKb": 102240,
      "cpu": 0.2,
      "command": "node services/backend.mjs",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo"
    }
  ]
}
```

</details>

- PASS (b) idle Plenum baseline shows broom hint with one-click Stop and stops cleanly

<details><summary>evidence</summary>

```json
{
  "idleHint": {
    "msg": "The shared backend is idle: no lane uses it",
    "broomHref": "#i-broom",
    "stopText": "Stop"
  },
  "protRestarted": {
    "root": "<repo>/tmp/e2e-stack/stack-demo",
    "laneIndex": 0,
    "worktreePath": "<repo>/tmp/e2e-stack/stack-demo",
    "portSlot": 0,
    "pid": 50886,
    "startedAt": 1796667443844,
    "urls": {
      "api": "http://localhost:4601",
      "web": "http://localhost:4602"
    },
    "command": "node services/backend.mjs · node services/web.mjs",
    "running": true,
    "ready": true,
    "state": "ready",
    "logs": {
      "stdout": [],
      "stderr": []
    },
    "resources": [
      {
        "name": "infra",
        "source": "shared",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::infra",
        "state": "ready"
      },
      {
        "name": "backend",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::backend",
        "state": "ready",
        "url": "http://localhost:4601"
      },
      {
        "name": "web",
        "source": "own",
        "instance": "<repo>/tmp/e2e-stack/stack-demo::web",
        "state": "ready",
        "url": "http://localhost:4602"
      }
    ]
  },
  "baseFree": true
}
```

</details>

- PASS (c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint

<details><summary>evidence</summary>

```json
{
  "noticeToast": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it.",
  "protHints": [
    {
      "kind": "notice",
      "broomHref": "#i-broom",
      "msg": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it.",
      "hasStopBtn": false,
      "hasDismiss": true
    },
    {
      "kind": "long-running",
      "broomHref": "#i-broom",
      "msg": "Protected’s backend and web have been running for 7s with no other lanes using them",
      "hasStopBtn": false,
      "hasDismiss": false
    }
  ],
  "protApiAfter": {
    "url": "http://127.0.0.1:4601/whoami",
    "status": 200,
    "body": {
      "service": "backend",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "branch": "main",
      "hogMb": 60,
      "dbPort": 4600,
      "pid": 50886
    }
  },
  "bslot2": 3,
  "base2Free": true,
  "notices": [
    {
      "id": "141c1a68-01fa-427f-9197-f229304a64f8",
      "at": 1796667450931,
      "kind": "auto-stop",
      "key": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline::backend",
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo/.plenum/baseline",
      "message": "Stopped the shared backend after 4s with no lanes using it. It starts again when a lane needs it."
    }
  ],
  "instances": {
    "protected::infra": {
      "resource": "infra",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667434433,
      "command": "node services/db.mjs",
      "ports": {
        "db": 4600
      },
      "urls": {},
      "envSig": "4f53cda18c2baa0c",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        4600
      ],
      "shared": true,
      "pid": 49135,
      "ready": true,
      "state": "ready",
      "startedBy": "plenum"
    },
    "protected::backend": {
      "resource": "backend",
      "owner": "<repo>/tmp/e2e-stack/stack-demo",
      "slot": 0,
      "startedAt": 1796667443844,
      "command": "node services/backend.mjs",
      "ports": {
        "api": 4601
      },
      "urls": {
        "api": "http://localhost:4601"
      },
      "envSig": "eda9cf35cb5ecf61",
      "cwd": "<repo>/tmp/e2e-stack/stack-demo",
      "readyEntries": [
        "http://localhost:4601/health"
      ],
      "needs": {
        "infra": {
          "key": "<repo>/tmp/e2e-stack/stack-demo::infra",
          "slot": 0
        }
      },
      "pid": 50886,
  
… (1087 more characters in results.json)
```

</details>

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-protected-stop-confirm.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-protected-stop-confirm-light.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-idle-baseline-hint.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-idle-baseline-hint-light.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-autostop-notice.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-protected-hints.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-protected-hints-panel.jpg)

![(c) auto-stop notice toast fires for the shared backend and stays in the hints; Protected stays alive and shows one long-running broom hint](2026-12-06-lane-resource-graph-shots/U6-protected-hints-panel-light.jpg)

- PASS teardown: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

### CLEANUP: End of run: nothing left running — PASS

- PASS end of run: no fixture process, fixture ports free

<details><summary>evidence</summary>

```json
{
  "ok": true,
  "procs": [],
  "busyPorts": []
}
```

</details>

## Commands run

```
npm run e2e:resources -- --ui
supervisor.sharedUp(repo)
supervisor.up(repo, protected, { wait: true })
supervisor.up(repo, alpha, { wait: true })
supervisor.up(repo, beta, { wait: true })
supervisor.down(repo, protected)
supervisor.down(repo, alpha)
supervisor.down(repo, beta)
supervisor.sharedDown(repo)
supervisor.up(repo, protected, {"wait":true})
supervisor.up(repo, .worktrees/alpha, {"resources":["web"],"wait":true})
supervisor.up(repo, .worktrees/beta, {"resources":["web"],"wait":true})
supervisor.up(repo, .worktrees/gamma, {"resources":["web"],"wait":true})
supervisor.up(repo, .worktrees/alpha, {"wait":true})
supervisor.up(repo, .worktrees/beta, {"wait":true})
supervisor.up(repo, .worktrees/gamma, {"wait":true})
supervisor.up(repo, .worktrees/gamma, {"resources":["backend","web"],"wait":true})
plenum status --json <repo>/tmp/e2e-stack/stack-demo
plenum up 1 --with backend,web --wait --json <repo>/tmp/e2e-stack/stack-demo
plenum status <repo>/tmp/e2e-stack/stack-demo
supervisor.up(repo, .worktrees/delta, {"resources":["web"],"wait":true})
supervisor.up(repo, .worktrees/delta, {"resources":["backend","web"]})
supervisor.up(repo, .worktrees/delta, {"resources":["backend","web"],"wait":true})
plenum up 1 --with web,nope <repo>/tmp/e2e-stack/stack-demo
plenum up 1 --with web --wait --json <repo>/tmp/e2e-stack/stack-demo
mcp lane.up {"lane":2,"resources":["web"],"wait":true}
mcp lane.status {}
mcp lane.up {"lane":2,"resources":["web"],"force":true}
mcp lane.up {"lane":2,"resources":["web","nope"]}
mcp lane.up {"lane":2,"resources":"web"}
plenum down 1 --json <repo>/tmp/e2e-stack/stack-demo
mcp lane.up {"lane":2,"resources":["backend","web"],"wait":true}
mcp lane.down {"lane":2}
supervisor.up(repo, protected, {})
supervisor.up(repo, .worktrees/alpha, {"wait":false})
plenum up 1 <repo>/tmp/e2e-stack/stack-demo --wait
supervisor.up(repo, .worktrees/beta, {"resources":["backend","web"],"wait":true})
npm run build
electron . --user-data-dir=tmp/e2e-stack/userdata --remote-debugging-port=9444 (HOME=tmp/e2e-stack/home)
```

Raw evidence: `tmp/e2e-stack/results/2026-12-07T18-14-27-237Z/results.json` (not committed; `tmp/` is ignored).
