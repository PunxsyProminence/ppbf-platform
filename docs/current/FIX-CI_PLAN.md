# FIX-CI plan (read-only; nothing built until "OVERWATCH: GO")

Base: main e340b5f. Labels: OBSERVED (file:line / run id), INFERRED, UNVERIFIED.

## 1. @types/node "^22" in apps/research-bridge: NOT REAL on main (drop)
- OBSERVED apps/research-bridge/package.json:26 is `"@types/node": "^24"` (landed in #2403, 6192f4b). Lockfile resolves `apps/research-bridge/node_modules/@types/node` 24.13.3 (package-lock.json:54-57).
- OBSERVED `node scripts/verify-package-integrity.mjs` on main: Research Bridge Node 24, types -> 24.13.3, passes.
- The remaining `^22` is the root package.json:26 and apps/web/package.json:831, which are the web app (not the bridge) and are not in the item. Not touched.
- Fix: none. Tests: none. MIGRATIONS: NONE.

## 2. #2384 web-push 3.6.7 -> 4.0.0: RECOMMEND STAY ON 3.x (no PR)
- OBSERVED head 4c68d7f, run 47530675276: unit failed (pushTransport.test.ts, pushAlertSender.test.ts), pg shard 3 failed (pushAlertSender.pg.test.ts), validate failed as a result.
- OBSERVED cause in the pg log: `Must use import to load ES Module: node_modules/web-push/src/index.js` ("Use Node v24.9+ ... require(esm)"). 4.0.0 is ESM-only; the web app's Jest runs CommonJS, so every suite that imports it cannot load (OBSERVED failing: pushTransport.test.ts, pushAlertSender.test.ts, pushAlertSender.pg.test.ts via pushAlertSender.ts:52).
- Upgrading needs a Jest ESM/transformIgnorePatterns change across apps/web (shared by every suite), a re-check of apps/web/types/webPush.d.ts (hand-written for 3.6.7, ruling "exact pin" QD (a) on #2228, apps/web/package.json:822 `"web-push": "3.6.7"`), and a re-read of the 3.6.7-specific behaviour pinned in pushSubscriptions.ts:17-22,84 and pushTransport.test.ts:163. Large blast radius for no feature we use.
- UNVERIFIED: whether 4.0.0 changes encryption/VAPID behaviour (not read; I will not guess).
- Recommendation: stay on 3.6.7; App Overwatch closes #2384. Option B if you want the upgrade: own PR, Jest ESM config first, then bump. Say which.
- MIGRATIONS: NONE.

## 3. pre-release-migrations 90-minute timeout: REAL
- OBSERVED .github/workflows/pre-release-migrations.yml:106 `timeout-minutes: 90`; the comment above it budgets for "105 suites" (11m52s).
- OBSERVED run 47493690011 (success, 2026-12-05): 483 suites ran serially, summed group time 83.6 min of a 83.5-min step (07:22:58 to 08:46:29); mean 10 s, median 4.1 s, slowest content-import-drills 139 s. Install step is under 70 s in every run read, so npm ci is not the cause.
- OBSERVED last 8 runs (gh run list, created to updated): 3 success (84 min, 67 min, 67 min), 5 cancelled at 89-90 min (12-04 18:47, 12-04 15:43, 12-04 04:51, 12-02, 12-01). So 5 of the last 8 hit the cap, not 3 of 4; the REPORTED figure understated it. Step durations read for 12-05, 12-04 07:24, 12-04 18:47, 12-02: install under 70 s each.
- Cause (OBSERVED + INFERRED): suite count grew about 4.6x (105 to 483) while the job stayed serial with a fixed 90-minute cap; a slow runner day crosses 90.
- Fix: shard the job over a matrix with `--shard=N/M` (the flag already exists, ci.yml:703, run-migration-suites.mjs), `fail-fast: false`, plus a small final job that fails if any shard failed, so the full failure list stays whole per shard. The port race the old comment cites is within one machine; separate matrix runners do not share ports. Set each shard timeout to 45 min. Keep the schedule and workflow_dispatch triggers.
- Files (1 PR, about 60 changed lines, no tests dir change): .github/workflows/pre-release-migrations.yml; the test that pins this workflow (migrationRunnerCoverage.test.ts, which the workflow comment says pins the discovery import) updated so it still pins the import.
- Fails first: a workflow contract test asserting the job uses a shard matrix and the `--shard` flag and that no single job sets a cap above 60 min (fails on main).
- QUESTION to settle at GO: shards 4 vs 8 (recommended 6, about 14 min each at 83 min total).
- MIGRATIONS: NONE.

## 4. pg teardown ENOTEMPTY (athleteSignInSwitch.pg.test.ts, shard 6): REAL in code, cause UNVERIFIED
- OBSERVED apps/web/src/server/pilot/athleteSignInSwitch.pg.test.ts:320-335: afterAll sends SIGTERM, waits for helper exit (15 s safety timer), then `fs.rm(DATA_DIR, { recursive: true, force: true })` with no retry. 333 pg tests use the same `fs.rm(DATA_DIR` pattern.
- OBSERVED the helper (scripts/test-embedded-pg-server.mjs:116-131) also removes the same dir on SIGTERM, and a detached janitor (lines 64-80) removes it again when the helper dies, so three removers can run on one directory. A recursive rm that meets entries created or removed by another remover can end in ENOTEMPTY. INFERRED, not reproduced.
- OBSERVED scripts/lib/embedded-pg-cleanup.mjs:416 `removeDirWithRetries` already exists for this (its doc names ENOTEMPTY).
- Fix: in the one named test, rm with `maxRetries`/`retryDelay` and swallow a lingering-dir error the way the helper does (a leftover temp dir is not a correctness issue, helper comment line 129); then, if Overwatch agrees, the same one-line change in the other 332 files as a separate mechanical PR (tests only). The 15 s safety timer path (rm while postgres still stopping) is the second suspect; I will make rm wait on helper exit before removing.
- Fails first: a test that holds a file open/creates an entry under a temp dir while the teardown removes it, asserting teardown does not throw (fails on main).
- Files: PR 4a athleteSignInSwitch.pg.test.ts (about 10 lines). PR 4b optional, 332 test files, one line each.
- UNVERIFIED: I could not fetch the failing log (REDACT-2 #2398 shard 6) in this session; I will try before building.
- MIGRATIONS: NONE.

## 5. #2150 research bridge liveness probe Host header: REAL on main
- OBSERVED infra/modules/container-app.bicep:134-146 real-image Liveness probe has no httpHeaders (grep httpHeaders finds none in infra/modules).
- OBSERVED apps/research-bridge/src/server.ts:112 `createMcpExpressApp({ host: '0.0.0.0', allowedHosts })`, `/health` at :115 sits behind the SDK host-header check; MCP_ALLOWED_HOSTS (container-app.bicep:113) includes `localhost`, not the pod IP. #2150's own evidence cites the 403 and the ARM schema note.
- Fix (redo in my own PR, 9 lines): add `httpHeaders: [{ name: 'Host', value: 'localhost' }]` to the non-placeholder probe. Host check stays as strict as before.
- Fails first: a bicep text contract test (the research bridge CI job, research-bridge-ci.yml, or an infra test if one exists; I will find it) asserting the real-image probe sends Host and the value is in the default allowed hosts. Fails on main.
- Not done by me: rolling out to the dfbc app (deployment is App Overwatch's).
- MIGRATIONS: NONE.

## PR split
| PR | Items | Files | Size |
| --- | --- | --- | --- |
| A | 5 | infra/modules/container-app.bicep (+ one contract test) | about 10 + test |
| B | 3 | .github/workflows/pre-release-migrations.yml (+ pinning tests) | about 60 + test |
| C | 4a | athleteSignInSwitch.pg.test.ts (and shared teardown if 4b agreed) | about 10 |
| 4b | 4 (optional) | 332 pg tests, mechanical | tests only |
Items 1 and 2: no PR.

## Collision check (every open PR: 2453, 2454, 2408, 2390, 2384, 2364, 2150)
OBSERVED: none edits pre-release-migrations.yml, container-app.bicep, athleteSignInSwitch.pg.test.ts or the embedded-pg files. The only shared file is apps/web/package.json (2453, 2454, 2384), a registration file, and I do not edit it. #2150 touches container-app.bicep, which PR A replaces (App Overwatch closes #2150).
No PUNCH-1 file is touched. No permission, role or gate change. No migration, no database.

## Questions for App Overwatch
1. Item 2: stay on 3.6.7 (recommended) or upgrade in my own PR?
2. Item 3: shard count 6 (recommended) or 4 or 8?
3. Item 4: also do the 332-file mechanical change (4b), or only the named test plus a shared helper?
Checked, not answered in: docs/current/OWNER_DECISIONS.md (web-push, ENOTEMPTY, pre-release), CLOUD_LANE_RULES.md, this brief.
