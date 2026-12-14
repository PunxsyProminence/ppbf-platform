# RUNNER-1 PR b plan: the remaining allowed database jobs run on the Azure runner

Lane RUNNER-1 (CI runners, plan first). PR a (#2547) merged as `92d6afc8`. App Overwatch, 2026-12-11: "Start PR b (the remaining allowed jobs) from origin/main under a new branch name and open its plan as a new draft PR; it merges only after O6 is done." Rulings applied, read in `docs/current/OWNER_DECISIONS.md`:
- **OD-2026-11-17-008** (:177): production-database jobs move to short-lived self-hosted runners inside Azure, main branch only.
- **OD-2026-11-17-012** (:173): the runner design is approved, including "A: Staging too", so staging dispatches of the shared workflows use the runners as well.
- **OD-2026-11-18-003:** the deferral is lifted for the runner's GitHub App key only, as in PR a. The OWNER_DECISIONS entry is App Overwatch's, and this PR does not edit OWNER_DECISIONS.md.

Read on `main` at `92d6afc8826df695a8c8825118416cd92e08da5a`. Labels: OBSERVED (read in the file, with file:line, or read from GitHub's API), INFERRED, UNVERIFIED.

## Why

The database firewall admits Azure, and a GitHub-hosted job can land on AWS and die at the database preflight (PR a, "Why"). The runner guard already admits every job below, because each is in `infra/gh-runner/allowed-jobs.txt`. Yet each still runs on `ubuntu-latest`, so the image's allowlist covers jobs that never reach it.

## What is left (OBSERVED)

`allowed-jobs.txt` has 28 jobs. Ten already take their runner from a launch job:
- `apply-migrations:apply`
- `cleanup-audit-test-records:cleanup`
- `cleanup-test-logins:report` and `cleanup-test-logins:apply`
- `deploy-production:build-and-deploy`
- `deploy-staging:schema-check` and `deploy-staging:deploy-and-gate`
- `duplicate-reference-drills:duplicates`
- `redact-intake-file-name-copies:report`
- `session-token-cleanup:sweep`

**These 18 still say `runs-on: ubuntu-latest`.** Line numbers are the job header and its `runs-on` line.

| # | Job | Header:runs-on | Trigger | Environment | Timeout | Shape |
|---|---|---|---|---|---|---|
| 1 | `apply-library-rights.yml:apply` | 95:97 | dispatch | `inputs.target` | 30 | A |
| 2 | `approve-library-baseline.yml:approve` | 66:68 | dispatch | `inputs.target` | 15 | A |
| 3 | `backfill-chunk-embeddings.yml:backfill` | 57:59 | dispatch | `inputs.target` | 60 | A |
| 4 | `cleanup-intake-research-requirements.yml:cleanup` | 76:78 | dispatch | `inputs.target` | 15 | A |
| 5 | `cleanup-membership-orphans.yml:cleanup` | 57:59 | dispatch | `inputs.target` | 15 | A |
| 6 | `import-shadow-research.yml:import` | 76:78 | dispatch | `inputs.target` | 30 | A |
| 7 | `load-licensed-excerpts.yml:load` | 88:90 | dispatch | `inputs.target` | 30 | A |
| 8 | `move-policy-shelf.yml:move` | 102:107 | dispatch | `inputs.target` | 15 | A |
| 9 | `redact-intake-upload-audit.yml:redact` | 76:78 | dispatch | `inputs.target` | 15 | A |
| 10 | `repair-research-baseline.yml:repair` | 77:79 | dispatch | `inputs.target` | 15 | A |
| 11 | `rescope-library-baseline.yml:rescope` | 59:61 | dispatch | `inputs.target` | 15 | A |
| 12 | `check-database.yml:check` | 82:84 | dispatch | `inputs.target` | 15 | B |
| 13 | `retention-cleanup.yml:sweep` | 90:91 | schedule `40 7 * * *` + dispatch | none | 20 | C |
| 14 | `session-autoclose.yml:sweep` | 66:67 | schedule `30 6 * * *` + dispatch | none | 15 | C |
| 15 | `backup.yml:dump` | 79:80 | schedule `10 7 * * *` + dispatch | none | 45 | C, **Q1** |
| 16 | `run-checks.yml:check` | 274:277 | dispatch | `inputs.target` | 20 | D |
| 17 | `seed-reference-data.yml:seed` | 208:213 | dispatch | `inputs.target` | 30 | E |
| 18 | `release-one-approval.yml:production` | 752:754 | dispatch | `production` | 60 | F, **Q2** |

Every one of the 18 jobs:
- reaches the database after the repo's `db-preflight` probe (`./.github/actions/db-preflight`; release-one-approval uses the inline probe), and uses only `actions/checkout`, `actions/setup-node`, `azure/login` and `az`;
- has no `services:`, no `container:` job key and no Docker step. The one `container:` hit, `load-licensed-excerpts.yml:270`, is text in an `echo`.

Exceptions:
- `backup.yml:215-221` runs `sudo` and `apt-get` (Q1).
- `release-one-approval:production` uses `curl` and `jq`. `jq` is in the image (Overwatch's answer on #2547).

All 17 files other than seed-reference-data grant `id-token: write` at the top level. `seed-reference-data.yml` grants only `contents: read` there and gives `seed` its own `id-token: write` (:215-217).

## New layout

Each file gets the pattern the ten switched jobs already use:
- A `launch` job, last in the file. Being last keeps `workflowResourceGroupContract.test.ts` and `deployPromotionContract.test.ts` happy: each requires the resource-group guard before the file's first `azure/login`.
- The work job gets `needs: launch` (or adds `launch` to its `needs`) and `runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}`.

In the work job nothing else changes: no step, environment, env var, secret, concurrency group, permission or trigger. The launch job is a byte copy of an existing one:

- **Shape A** (11 jobs, `target` + `confirm_target`): `cleanup-audit-test-records.yml`'s launch. Its route also checks `TARGET == CONFIRM_TARGET`, so a mistyped target starts no runner.
- **Shape B** (`check-database`, which has no `confirm_target`): `session-token-cleanup.yml`'s launch. The route is the switch and `refs/heads/main` only.
- **Shape C** (the scheduled sweeps, no environment): `session-token-cleanup.yml`'s launch, which is itself a scheduled sweep. A scheduled run's ref is the default branch, so the route passes when the switch is on.
- **Shape D** (`run-checks:check`, which has `if: ${{ inputs.check != 'list-check' }}`): Shape B's launch plus the same job-level `if`, so a `list-check` dispatch starts no runner. `run-checks.yml:27` says why that file has no `confirm_target`.
- **Shape E** (`seed-reference-data:seed`, `needs: seed-validate`):
  - The launch gets `needs: seed-validate`, so a refused target, phrase or package starts no runner (the pattern of `deploy-production`'s `launch`, `needs: guard`).
  - `seed` becomes `needs: [seed-validate, launch]`.
  - The launch needs its own `permissions: { id-token: write, contents: read }`, the same block `seed` has (:215-217), because the file's top level grants no `id-token`. **This is the one permission line the plan adds**, and it is on a job that reaches no database and declares no environment.
  - The route also checks `TARGET == CONFIRM_TARGET`, though `seed-validate` has already refused a mismatch (:166).
- **Shape F** (`release-one-approval:production`): see Q2. If switched, the launch gets `needs: staging` and `production` becomes `needs: [staging, launch]`, the pattern of `deploy-production`.

No launch job declares an environment. None adds an approval, and no work job loses one. `allowed-jobs.txt` does not change: the work jobs keep their ids, and a launch job is never on the list. **So this PR needs no image rebuild.** It still merges after O6, as Overwatch said.

`infra/gh-runner/README.md` gets a short table: workflow, job, runner, launch shape.

## Must stay exactly as it is (how each is held)

| What | Held by |
|---|---|
| Every step of every work job, the job env, `timeout-minutes`, job `permissions`, `if` | Revert check in the PR evidence: each file, with its launch job and its work job's `needs:` line removed and `runs-on: ubuntu-latest` restored, is byte-identical to main `92d6afc8`'s. **Changed in the build:** the plan had SHA-256 pins in the test, but whole-file pins would fail every later edit by another lane, so the check runs once per PR and is recorded there. |
| Each file outside its jobs: `on:`, inputs, `permissions:`, `concurrency:`, env | The same revert check |
| `environment:` lines | Named test: each file's environment lines are the same set, on the same job, as on main. None is on a launch job |
| Behaviour with `PPBF_AZURE_DB_RUNNER` unset | Named test runs each launch's route step under bash: unset, `''` or `false` give `azure=false`, so the gated steps skip and `runs-on` falls back to `"ubuntu-latest"`. The work job then runs where it ran before, with the same steps |
| Secret scope | The work job's secret references are unchanged (revert check). Each launch job reads only `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID` for its Azure login, as every launch job on main does (named test). **Corrected in the build:** the plan first said no `secrets.` reference is added. |
| The guard refuses release-one-approval's `staging` job | Unchanged; `ghRunnerImage.test.ts:97` |

## Tests that change (OBSERVED: each asserts today's layout)

- `applyLibraryRightsWorkflowContract.test.ts:138-140` pins `runs-on: ubuntu-latest`, a single job and "no azure-runner-launch". It becomes the switched layout, as `cleanupAuditTestRecordsWorkflowContract.test.ts:311-317` did for its file. **Corrected in the build:** the plan first called this "a record of state, not a ruling". That is wrong. The pin records App Overwatch's answer Q-R8-1 B on #2285 (issuecomment-7269153747, 2026-11-30): "no Azure launch job; GitHub's runner with db-preflight, as load-licensed-excerpts.yml". The reason given was that an image rebuild must not be needed before any dispatch. `apply-library-rights.yml:29-30` cites it. `R8_LICENSED_EXCERPTS_PLAN.md:111` is the question's wording, not the answer. The b1 GO covers rows 1-6, this job included, and O6 bakes its line into the image, so that reason no longer holds. App Overwatch is asked on #2562 to confirm the GO supersedes Q-R8-1 B, for `apply-library-rights.yml` and, in b2, `load-licensed-excerpts.yml`.
- `cleanupIntakeResearchRequirementsWorkflowContract.test.ts:106` needs `environment:` right under the job header. It now allows the `needs: launch` line between them, and counts one `environment:` in the file. Found by review in the build.
- `seedWorkflowContract.test.ts:125` matches `needs: seed-validate` exactly; it becomes `needs: [seed-validate, launch]`.
- `releaseOneApprovalContract.test.ts:402` (exactly two jobs) and `:451` (production job header hash) change, only if Q2 is A.
- Any other suite the full unit run shows failing. I run the whole unit suite before READY, not a list (PR a's lesson: `dbReachabilityProbe.test.ts`).

## Named test, negative control

**New: `apps/web/src/server/pilot/dbJobRunnerRouting.test.ts`.** It covers every line of `allowed-jobs.txt`:
- **Allowed jobs:** each takes `runs-on: ${{ fromJSON(needs.<launch>.outputs.runs-on) }}` from a launch job in the same file, unless it is in a HELD list with a reason. A HELD job must still say `ubuntu-latest`, so the list cannot go stale.
- **Launch jobs:** each has the established shape:
  - last in the file, `ubuntu-latest`, `timeout-minutes: 12`, no environment;
  - the `"ubuntu-latest"` fallback;
  - four steps gated on the route: checkout with `persist-credentials: false`, `azure/login`, the launch action with the two variables, and fail-closed;
  - the right route for its shape;
  - `needs` and `if` as above.
- **Route under bash:** every launch's route step is executed (true or TRUE on main: Azure; unset, `''`, `false`, another ref, or a mistyped confirm: not Azure).
- **Pins:** the unchanged-text pins in the table above.

**Negative control:** run the test against main `92d6afc8`'s workflows. Every routing case for the switched jobs must fail, and the pins must pass. **Mutants** (`scripts/mutate.mjs`), each expected RED:
- a work job back on `ubuntu-latest`;
- a launch with `environment:`;
- the fallback removed;
- the main-ref check removed;
- the confirm check removed (shape A);
- the `list-check` `if` dropped (D);
- `seed`'s launch without `needs: seed-validate` (E);
- a step changed inside a work job;
- the seed launch's `id-token: write` widened to `contents: write`.

## PR split (`docs/current/CLOUD_LANE_RULES.md`:11, :17: "Split before building if bigger")

- **Size:** each launch job is 48 to 53 lines (OBSERVED in the five on main). With the header edits, all 18 workflows would come to about 950 changed lines outside tests. The workflows do not depend on each other, so the split goes by shape, and each PR repeats one pattern.
- **Order and process:** one workflow per commit, and each PR merges before the next opens. Each later PR opens from origin/main as a new branch and a new draft PR, cites this plan, and shrinks the named test's HELD list.

| PR | Rows | Jobs | Size outside tests (est.) |
|---|---|---|---|
| **b1** (this PR) | 1-6 | shape A | about 340 |
| **b2** | 7-12 | the rest of shape A, plus `check-database` | about 340 |
| **b3** | 13-18 | the sweeps, `run-checks`, `seed-reference-data`, plus `release-one-approval:production` and `backup` as Q1 and Q2 decide | about 330 |

## Questions

**Does this plan's GO cover b2 and b3?** I read `CLOUD_LANE_RULES.md`:11 (the plan carries "the PR split with an allowlist and size per PR") as yes. Each later PR then opens as a build and keeps the plan's files and tests. Say so in the GO if you read it otherwise.

**QUESTION FOR App Overwatch (Q1): may `backup.yml:dump` move before anyone has seen `sudo` and the PostgreSQL apt repository work on the Azure runner?**
- **What the job does:** `backup.yml:215-221` installs `postgresql-client-<server major>` with `sudo apt-get` from `apt.postgresql.org`, because pg_dump must match the server (:193-196).
- **What is unverified:** the runner image ends `USER runner` (`Dockerfile:58`), and `infra/gh-runner/README.md:77` lists "Check `sudo -n true` works in the container ... UNVERIFIED". Nothing I can read shows whether the Container Apps execution allows sudo or reaches that host.
- **Options:**
  - **A (recommended):** hold `backup:dump` on `ubuntu-latest`, in HELD with this reason. It moves in b3 or later, once you can point at a run log or image-layer check showing `sudo -n true` and an `apt-get update` from that repository on the runner. Until then a nightly backup with the switch on keeps today's AWS risk, and cannot newly fail on sudo.
  - **B:** switch it now. If sudo is refused, every nightly backup fails while the switch is on.

Checked, not answered in: `infra/gh-runner/README.md`, `Dockerfile`, `azure-runner.conf`, the run 48637344341 sweep log (no sudo step in that job), OWNER_DECISIONS (OD-2026-11-17-008, -012), your answers on #2547.

**QUESTION FOR App Overwatch (Q2): `release-one-approval.yml`, which has never run.**
- **The state:** the workflow has 0 runs (OBSERVED via the API, 2026-12-11).
  - Its `staging` job reaches the database: "Apply Staging Migrations" :171 and "Verify Staging Schema Matches This Commit" :220.
  - The same job builds with Docker (:234-265), so it cannot run on the Azure runner as one job.
  - It is not on the allowlist, and `ghRunnerImage.test.ts:97` expects the guard to refuse it.
- **The brief** covers only allowed jobs, so `production` is in scope and `staging` is not.
- **Options:**
  - **A (recommended):** switch `production` (shape F) in b3, with the same approval-wait note as `deploy-production` (README, "The release path"), and record `staging` as a follow-up. That follow-up would be a three-job split like PR a's, if the workflow is to be used.
  - **B:** leave release-one-approval out of RUNNER-1 until someone decides the workflow's future, and HOLD `production` with that reason.

Checked, not answered in: `RUNNER1_PLAN_A.md` (the reviewer's note deferred release-one-approval's jobs to PR b), `releaseOneApprovalContract.test.ts` header, OWNER_DECISIONS, `docs/current/ACTIVE_WORK.md`.

## Answers (App Overwatch, GO on b1, #2562 issuecomment-7605561273, 2026-12-11)

- **Q1: A.** "`backup.yml:dump` stays on `ubuntu-latest` and goes in HELD with the reason. It moves only after a run log shows `sudo -n true` and an `apt-get update` from apt.postgresql.org succeeding on the Azure runner. Overwatch will queue that probe."
- **Q2: A.** "Switch `release-one-approval.yml:production` in b3, with the same approval-wait note as deploy-production. Record its `staging` job as a follow-up: it needs the three-job split before it can move."
- **Timing:** "IMAGE bump PR #2563 merges first, then `resources.sh create --apply` and runner-guard-check. b1 may merge after that."
- **Not answered there:** whether this GO covers b2 and b3. The GO names b1, so b2 and b3 each wait for their own GO.
- **Answered later** (merge check on #2562, issuecomment-7607864911): "yes, this plan's GO covers b2 and b3. Each opens as its own draft build PR that repeats the same pattern, with its rows and size in the body. No separate plan PR is needed."
- **Q3: A** (issuecomment-7606721878): "The b1 GO supersedes my Q-R8-1 B on #2285 for both `apply-library-rights.yml:apply` and, in b2, `load-licensed-excerpts.yml:load`." The question was asked in the build (issuecomment-7606368519). The stale "WHERE IT RUNS" comment and the contract-test header now cite it.
- **O6:** done, per Overwatch: image `sha256:e7ef99f1...`, guard check run 48688583310 passed.

## Risks and notes

- **One switch for all.** `PPBF_AZURE_DB_RUNNER` is one repository variable. With it `true` after merge, each switched job goes to Azure at its next run, including the scheduled sweeps (`session-autoclose` 06:30 UTC, `retention-cleanup` 07:40 UTC). Unset it to put every job back.
- **Runner lifetime against approval waits and timeouts.** A runner lives at most 3600 s (`azure-runner.conf:23`) from its start, which comes before any environment approval.
  - Shape A, B and D jobs dispatched with `target: production` wait for the `production` environment's reviewers on a runner that is already running. Same caveat as `apply-migrations` in PR a.
  - `backfill-chunk-embeddings` (60 min) and `release-one-approval:production` (60 min) have timeouts that, added to the launch wait and any approval wait, can pass 3600 s. A job that runs to its full limit would lose its runner a few minutes before its own timeout. It fails either way, but with a less clear message (INFERRED).
- **Re-runs:** "Re-run all jobs", never "Re-run failed jobs" (README).
- **Disk and memory:** every job runs `npm ci`. `infra/gh-runner/README.md`:76 says why to use more than 1 vCPU (disk for `npm ci`).

## Files other open PRs hold

None. On 2026-12-11 I checked the changed files of every open PR against the 18 workflows, `infra/gh-runner/`, and the tests named here.

## File allowlist (b1; b2 and b3 name theirs the same way)

- `.github/workflows/` for rows 1-6: `apply-library-rights.yml`, `approve-library-baseline.yml`, `backfill-chunk-embeddings.yml`, `cleanup-intake-research-requirements.yml`, `cleanup-membership-orphans.yml`, `import-shadow-research.yml`.
- `infra/gh-runner/README.md`.
- `apps/web/src/server/pilot/dbJobRunnerRouting.test.ts` (new), and the contract tests that pin these files (`applyLibraryRightsWorkflowContract.test.ts` and any the full unit run names).
- `docs/current/RUNNER1_PLAN_B.md` (this plan).

Not edited: the launch action, `scripts/azure-runner-launch.mjs`, `job-started-guard.sh`, the Dockerfile, `azure-runner.conf`, `allowed-jobs.txt`, OWNER_DECISIONS.md.

## Size (estimate)

**b1:** 6 launch jobs at about 53 lines, plus 2 to 3 header lines each, plus about 12 README lines: about 340 lines outside tests. Then the plan file itself.

## Proof after merge (App Overwatch's)

- With the switch on, dispatch one switched workflow against staging (for b1, `cleanup-membership-orphans` with `apply` left blank, which is a dry run: `cleanup-membership-orphans.yml:38`). Expect "Cloud: Azure" and `ppbf-runner-guard: allowed <file>:<job>` in the job log.
- Dispatch the same workflow with `confirm_target` mistyped. Expect the launch's gated steps skipped, and the work job refusing on GitHub's runner as it does today.
