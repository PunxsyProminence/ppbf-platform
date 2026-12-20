# Release Procedure

This file governs staging and production release work only. Ordinary building follows `AGENT_KERNEL.md` and `docs/AI_COLLABORATION.md`.

## Who releases (OD-2026-08-29-006)

There is no permanent production bot, deploy coordinator, gatekeeper model, or model-specific release owner.

- Jason is the sole human production approval authority.
- **Staging:** a Claude session (the only builder, OD-2026-09-28-001) may
  dispatch `deploy-staging` and staging migrations through
  `.github/workflows/apply-migrations.yml`.
- **Production:** `deploy-production` and production migrations are prepared
  and verified by that session, then dispatched only on Jason's explicit word. That
  authority is task-scoped and ends when the release is completed, stopped, or
  handed back. `release-one-approval` (below) is a production dispatch from its
  first step, although it begins by deploying staging.
- **GitHub requires a separate approval for every run** of a protected
  workflow. Approving two runs does not carry to later dispatches.
- No AI may approve the protected GitHub `production` environment, invent a migration attestation, authorize a rollback, weaken a failed gate, or claim live verification from source reading.
- The one exception, from the owner's workspace rules (L2): when Jason has personally opened the authenticated production-approval page in Claude's in-app browser and explicitly instructs Claude to approve that specific run, Claude may perform the reviewer click. It is not standing approval and never covers a run without his instruction for that run.

The deployment workflows are the control plane. The AI is only a temporary operator of those controls.

## Release states

Keep these claims distinct:

1. `MERGED` — code is on `main`.
2. `CI_VERIFIED` — required GitHub checks passed for the exact SHA. A release needs a green `validate` on the exact commit being released. A main commit whose `validate` says `NOT VALIDATED: superseded` was replaced before its run started and is not CI-verified: release main's head, whose own run carries the test (`.github/workflows/ci.yml`, the supersede step).
3. `STAGED` — the exact SHA was deployed to staging and an immutable image digest was captured.
4. `PRODUCTION_DEPLOYED` — the protected production workflow completed for that SHA and digest.
5. `PRODUCTION_RUNTIME_VERIFIED` — the live environment was read back and the required probes passed.

A later state must not be inferred from an earlier one.

## Prepare a release

A request such as `Prepare current main for production; do not deploy yet` authorizes staging and evidence collection, not final production approval.

For the exact candidate SHA:

1. Confirm it is current on `main` and inspect open PRs and active deployment runs for collisions or stale releases.
2. Confirm the required CI result is green.
3. Diff the candidate against the SHA currently observed in production (live
   evidence, not `docs/current/PRODUCTION_STATE.json`). Determine whether the range includes schema, migration-runner, environment-variable, auth, organization-isolation, safeguarding, or SHADOW safety changes.
4. Apply required staging migrations through `.github/workflows/apply-migrations.yml`. Never apply them from a laptop or ad hoc AI shell.
5. Dispatch `.github/workflows/deploy-staging.yml` for the exact SHA and the applicable gates.
6. Capture the immutable `sha256:` image digest produced by staging, from that run's `staging-image-digest` artifact (`staging-image-digest.txt`) -- never by grepping a run log.
7. Verify the staging revision, traffic, smoke checks, and any release-specific acceptance probe.
8. Return one compact release packet:

```text
RELEASE READY
SHA: <40-character main SHA>
Image: sha256:<64 hex characters>
CI: PASS
Staging: PASS
Migrations required: yes/no
Staging migrations: PASS/not applicable
Release-specific probes: PASS/list
Open production runs: none/list
Rollback: NO
Owner action: authorize promotion
```

Stop instead of producing `RELEASE READY` when any item is unknown or failed.

## Promote to production

Production promotion requires a separate explicit instruction from Jason, such as `Promote that release`.

1. If migrations are required, dispatch the production migration workflow first and verify its result. Do not type `CONFIRMED` from assumption or from a merged SQL file alone.
2. If the release introduces or changes reference data the new code depends
   on, seed it **before** `deploy-production`, after the migrations. The seed
   account for gym content is an organization admin of `punxsy_prominence`
   (`ppbf@punxsyprominence.org`), never the platform-owner account (Admin@):
   gym work uses the organization-admin account (`ORGANIZATION_ROLE_MODEL.md`,
   Organization Admin; OD-2026-09-28-005; the owner's workspace rules). Read
   its exact `account_id` fresh from **production** (`check-database`,
   seed-identity, production), run `seed-reference-data` as a dry-run, then
   apply with that account. In both runs pass
   `organization_id=punxsy_prominence` -- the gym's organization
   (OD-2026-09-28-007); the workflow requires it. Never reuse an id from
   staging: `account_id` is case-sensitive, and staging's seed account was a
   different, lowercase admin address. Every dataset loads through the
   content-import core, which checks that account before reading anything
   else -- an active organization admin (or admin) with an active membership
   in the gym, never the platform owner
   (`apps/web/src/server/pilot/contentImport/actor.ts`) -- and records its own
   role as `created_by_role` on every row it writes. The dry-run prints the
   plan with the account and role it will record; `dataset: all` then applies
   every dataset in one transaction.
   Deploying first leaves
   production serving code whose catalogs are empty, which the archived
   2026-08-24/25 release record shows, and whose planned sequence was
   migrations, seed identity, seed dry-run and apply, then deploy.
3. Dispatch `.github/workflows/deploy-production.yml` from `main` using:

```text
confirm_sha: <exact prepared SHA>
release_digest: <exact staging-tested digest>
migrations_complete: CONFIRMED
allow_rollback: NO
```

4. GitHub must halt at the protected `production` environment for Jason's approval. No AI approves that checkpoint, except as stated once under *Who releases* above.
5. The workflow must verify the production schema, digest availability, rollback direction, deployment, and smoke checks.

A schema check is verified by running it, not by searching its source.
`pilot-verify-schema.mjs` derives its expected objects from the migration SQL at
deploy time, so a string search of the script says nothing about what it checks
(a 2026-08-24 claim built on such a search was wrong).

The SHA and digest must describe the same staged artifact. If `main` moves after staging, re-validate the release rather than pairing an old digest with a new SHA.

## One run, one approval: `release-one-approval`

A second valid path for the same release, added 2026-10-01 (OD-2026-09-30-007
section 2). `.github/workflows/release-one-approval.yml` does *Prepare a
release* and *Promote to production* in ONE run for ONE frozen commit, with one
production approval. It exists because the three-dispatch path takes `main`'s
head at each dispatch, and `main` moving during the roughly ten minutes a
release takes made `deploy-production` refuse the staged digest. Here both
halves use the run's own commit, so `main` moving after dispatch changes
nothing. The three workflows above are unchanged and remain valid.

**It has never been run** (as of 2026-10-01). What is established about it is
static: `releaseOneApprovalContract.test.ts` holds its shape and holds every
copied step equal to its source in `deploy-staging.yml` and
`deploy-production.yml`. Its first run needs overwatch and Jason, and follows
the steps under *The first use* below.

**Authority is the production rule, not the staging one.** Dispatching it is
dispatching a production release: only on Jason's explicit word, like
`deploy-production`. That a session may dispatch `deploy-staging` on its own
does not extend to this workflow, although its first job is a staging deploy.

### What it does

| Job | Environment | In order |
|---|---|---|
| `staging` | `staging` (no reviewer, so no pause) | refuse a re-run, a wrong ref or a wrong commit; apply staging migrations; verify staging schema; build the image once, tagged with the commit; deploy it to staging; wait for the revision; run the staging gates; deactivate the gate fixture |
| `production` | `production` (**the one approval**) | the same refusal; then read-only checks: the digest exists in the registry and carries the commit's tag, the rollback guard, production AI configuration, no SHADOW job waiting. Only then: apply production migrations; verify production schema; check the SHADOW queue again; deploy the staging digest; wait for that revision and digest; smoke checks; report |

The approval is asked only after the `staging` job has succeeded, with its
results on the same run page. The migration order in both jobs is the `all`
list of `apply-migrations.yml`, read through
`apps/web/scripts/migration-apply-order.mjs`; the workflow holds no list of its
own.

### When it may NOT be used

- **The release needs reference data seeded.** It does not seed. A release
  whose code depends on newly seeded reference content stays on the
  three-workflow path (step 2 of *Promote to production*).
- **A migration is not additive and idempotent.** It applies every routine
  migration to production in one go, behind the one approval.
- **Only one environment is wanted.** Use `deploy-staging` or the production
  pair.

A release that needs Jason's signed-in look at staging (sign-in, minors' data
or safety screens) CAN use it: the run waits at the approval while he looks,
with the new image live on staging (GitHub ends a pending approval after 30
days). Nothing in the workflow checks that he looked. That check stays a rule
the operator keeps.

`enable_shadow_gate: false` skips the SHADOW E2E gate, the guardian-contact
probe and the runtime ledger. What is left before the approval is the schema
check and the revision reaching 100% of traffic: no request is made to
staging. The run summary says so in a "Staging gate" section. Leave it on
unless Jason has said otherwise for that release.

### Dispatch

From `main` only:

```text
confirm_sha: <full 40-character SHA of main's head>
confirm_production: production
allow_rollback: NO
enable_shadow_gate: true
```

There is no `release_digest` input and no migration attestation. The digest is
the `staging` job's output; the migrations are applied and verified by the run.

### Reading the result

- **`staging` failed.** Production was never offered. Staging may still have
  been migrated and deployed (the deploy and its gates are different steps).
- **`staging` failed at "Refuse Promotion While The Gate Athlete Fixture May
  Be Live".** This run minted a gate PIN and could not deactivate the account,
  so the PIN may still work on staging's public login. Clear it before
  anything else. `deploy-staging` only reports this; here it stops the
  release. (A red "Deactivate Gate Athlete Fixture" WITHOUT this step means
  the run failed before any PIN was minted; read the earlier failure.)
- **`production` failed before "Apply Production Migrations".** Nothing was
  written to production.
- **`production` failed at "Apply Production Migrations", or after it and
  before the deploy step started.** This is NOT `PRODUCTION_DEPLOYED`.
  Production's schema may be AHEAD of the running app. Nothing is rolled back.
  Fix the cause and dispatch a fresh run; the migrations are idempotent.
- **The deploy step itself failed or was cancelled.** Whether production
  changed is NOT known from the run: if the update command was sent, Azure may
  still roll the revision out. Read back the running image digest and
  `PPBF_RELEASE_SHA` (*Verify production* below) before doing anything else.
- **The deploy step succeeded and a later step failed.** The image was
  updated. Read the failed step: the wait step failing means the new revision
  did not take traffic.
- **Green.** `PRODUCTION_DEPLOYED` for that commit and digest. *Verify
  production* below still applies before `PRODUCTION_RUNTIME_VERIFIED`.

The last step, "Report What Production Now Runs", writes which of these it was
into the run summary.

**Never use "Re-run failed jobs" or "Re-run all jobs".** Both jobs refuse any
attempt after the first before changing anything. A re-run of `production`
still asks for the approval first, because GitHub asks before the job's first
step; approving it changes nothing. Dispatch a fresh run.

### Concurrency: release and migration serialization only

- The whole workflow is one group, so a second `release-one-approval` run
  cannot start its staging half while the first waits for the approval.
- Its `staging` job shares the group of `deploy-staging` and of a staging
  `apply-migrations`; its `production` job shares the group of
  `deploy-production` and of a production `apply-migrations`.
- Every one of these groups carries `queue: max`: a later dispatch WAITS (up
  to 100 can) instead of cancelling the run already pending, which is GitHub's
  default. So a queued migration is not cancelled by the next deploy dispatch.
  The setting only holds while every workflow naming a group carries it; the
  contract tests hold all of them to it.
- `queue: max` does not stop one run blocking the rest. A run waiting at the
  production approval holds its workflow group (observed on
  `deploy-production` runs 30772571138 and 30786409061, 2026-08-03). So a
  release left waiting blocks the next release, and a production
  `apply-migrations` left unapproved blocks `deploy-production`.
- **Before an emergency rollback: cancel any production run that is waiting
  for an approval nobody is going to give** (an abandoned `apply-migrations`,
  `deploy-production` or `release-one-approval`). Otherwise the rollback queues
  behind it. Check first:
  ```text
  gh run list --repo PunxsyProminence/ppbf-platform --status waiting
  ```
- **NOT serialized** against any of the above: `seed-reference-data`,
  `approve-library-baseline`, `cleanup-membership-orphans`,
  `import-shadow-research`, `move-policy-shelf`, `repair-research-baseline`,
  `rescope-library-baseline`, `retention-cleanup` (which also runs on a
  schedule), `backup`, `check-database`, `run-checks`. Do not run one against
  an environment while a release of it is in flight.

### The first use (overwatch and Jason; in this order)

Steps 1 and 2 come before any dispatch of this workflow. Steps 3 to 9 are its
first run. Nothing here writes to production before Jason's click in step 9.

1. **Re-read both environments** and record the result with the date:
   `staging` has no required reviewer, and `production` has the intended
   required reviewer and no other. If `staging` has acquired a reviewer, this
   is no longer one click; stop and revisit.
   ```text
   gh api repos/PunxsyProminence/ppbf-platform/environments --jq '.environments[] | {name, rules: [.protection_rules[]? | {type, reviewers: [.reviewers[]?.reviewer.login]}]}'
   ```
2. **REQUIRED: run the whole `all` list against staging once, on its own, at
   current `main`.** This workflow applies every routine migration on every
   run, by ruling (2026-10-01: no per-release subset, which would be a second
   source of truth). Recent `apply-migrations` runs applied single migrations
   (their apply step took a second or less, read from run history
   2026-10-01), so the full list has not recently been re-applied in one pass,
   and its first pass against production should not be the first pass
   anywhere. Dispatch `apply-migrations` with `target: staging`,
   `migration: all`, and read every runner's output: every runner green. If
   the pass exposes a runner that is not idempotent, repair the runner; do not
   work around it here.
3. **Jason explicitly authorizes the first dispatch**, for that commit, in his
   own words. Dispatch with `enable_shadow_gate: true`. If GitHub rejects the
   run as invalid before any job starts, that is the one thing not yet
   observed about the file: `queue: max` is observed accepted at workflow
   level (`apply-migrations` run 36883139484, 2026-10-01); in a JOB's
   `concurrency` block, which this workflow uses twice, it is documented
   (ChatGPT's read of `jobs.<job_id>.concurrency`, 2026-10-01; the two pages
   Claude read that day showed it only at workflow level) and its runtime
   behaviour is unobserved until this run.
4. **Observe the staging half in detail**, step by step, not by the job's
   colour:
   - the frozen SHA is exactly the one Jason authorized;
   - every migration passed;
   - schema verification passed;
   - the staged revision carries the digest this run produced, at 100% of
     traffic;
   - the SHADOW E2E gate, the guardian-contact probe and the runtime ledger
     passed;
   - any gate-athlete credential the run minted was deactivated;
   - when the release changes sign-in, minors' data or safety screens: Jason's
     signed-in walk of staging, done now, while the run waits.
5. **Confirm production shows "Waiting for approval" and no production step
   has started.** The `production` job has no completed or running step.
6. **Prove a second run cannot start staging.** With run A waiting, dispatch
   run B (also on Jason's word). B must stay pending with no job started. If B
   starts its staging job, stop: the whole-run lock is not holding. Cancel B
   before going on, unless it is meant to follow A.
7. **Probe the production group, read-only.** Not known: whether the
   `production` job, while it waits for approval, already holds the
   `deploy-production` group (the observation under *Concurrency* is for a
   workflow-level group). With run A waiting, dispatch `apply-migrations` with
   `target: production`, `confirm_target: production`,
   `migration: list-check` (it touches no database). Note whether it is
   pending behind A or itself waiting for approval, then cancel it. Record the
   answer here.
8. **Before the click, confirm the run page still shows the SHA and the
   staging digest that were inspected in step 4.** Same commit, same
   `sha256:` digest. If either differs, do not approve.
9. **Jason approves** (the rule under *Who releases*). After the run: read
   back `PPBF_RELEASE_SHA`, the running image digest, the active revision, its
   traffic and the probes, as *Verify production* below says. A green run is
   not that read-back.
10. Record every step with its run ids in this section, replacing "It has
    never been run".

To stop after step 7 without touching production, reject the approval: the run
ends before the `production` job's first step.

Two differences from `apply-migrations` to know: the repository variables
`PPBF_EXPECTED_POSTGRES_HOSTNAME` / `_DATABASE`, which `apply-migrations`
prefers when set, are not read here (the expected target is always derived
from the target-named app's own connection string); and there is no
single-migration or base-schema choice.

The production approval is given by the `PunxsyProminence` account, the same
account sessions act through, and GitHub does not prevent self-review on that
environment (read 2026-10-01). That is unchanged by this workflow, but one
approval here covers the production migrations AND the deploy. The rule under
*Who releases* is what keeps it Jason's click.

## Verify production

After the workflow completes, read back the live environment rather than relying only on a green badge:

- `PPBF_RELEASE_SHA`
- running image digest
- active revision
- traffic assignment
- login empty-payload probe (`400`)
- session probe (`200`)
- unauthenticated SHADOW probe (`401`)
- release-specific acceptance probes

The three smoke probes are unauthenticated and would pass against the previous
image too. What ties the new image to the serving revision is the
revision-digest assertion inside the deploy workflow's wait step, so read that
step, not only the smoke results.

Only then report `PRODUCTION_RUNTIME_VERIFIED`.

## Failure and rollback

A release operator does not repair product code as part of the release.

- Before deployment: stop at the failed gate and return the exact run, step, input, and evidence.
- After deployment: read the actual running SHA/digest, preserve failure evidence, and prepare either a retry or rollback packet.
- A rollback requires Jason's explicit authorization and a known prior SHA/digest. Dispatch with `allow_rollback: YES` only when the rollback is deliberate. `allow_rollback: YES` cannot take an older commit yet, see GOBACK-1 (`docs/current/GOBACK1_PLAN.md`).

## Startup check (HEALTH-1)

`deploy/containerapp-probes.json` is the startup check a release puts on the app: an HTTP GET of `/login` on port 3000. What it guarantees, and no more: a version that cannot serve an anonymous `/login` with a status below 400 within the startup window (below) must not replace the serving version, in single-revision mode (Azure counts anything from 200 up to, not including, 400 as healthy, so this check alone would let a version that redirects take over; the contract below is what holds `/login` to an exact 200), and the version that served before keeps serving. A 200 from `/login` does not show that sign-in, the database or any other page works; this check says nothing about those. `deploy-staging`, `deploy-production` and `release-one-approval` (its staging half and its production job) all send it (`scripts/release-probes.mjs`; built as #2846 and #2852; the plan PRs #2845 and #2802 were closed as superseded and never merged, so there is no plan file; staging proof passed 2026-12-18). On production the step first refuses while SHADOW jobs are waiting (the PATCH restarts the app) and stops for a person if the serving version carries a health check the repo's file does not name. The first production release carrying it goes out on its own with the go-back path ready.

`/login` is the check's address, so it is a contract: a GET with no cookie answers 200 and never 3xx. No middleware or proxy in front of it, no redirect in `next.config.ts`, no redirect or cookie read in `app/login/page.tsx` or the root layout (`releaseProbes.test.ts` pins this by reading those files; no test yet makes a real request and asserts the 200). Azure does not enforce "never 3xx": it counts any answer from 200 up to, not including, 400 as healthy, and its pages do not mention redirects (Microsoft Learn, "Health probes in Azure Container Apps", read 2026-12-20). A `/login` that began to redirect would still pass the check, so this repo's rule and its tests are the guard, not Azure. A change to that page that needs one of these changes the check first.

### The startup window (HEALTH-1)

The check's numbers are initial delay 10 s, period 10 s, timeout 5 s and 10 failures. Microsoft's template reference describes `initialDelaySeconds` as seconds after the container has started (its text names liveness probes; it does not say this for startup probes, and what it excludes is not stated), so taking the delay from the start of the container, the first attempt is at 10 s and each next one 10 s after the last, so the tenth attempt starts at about 100 s (10 + 9 x 10), and about 105 s if that attempt times out. The earlier figure of about 110 s was a rounded budget, not what the numbers give, and it is not a deadline Azure documents. Azure's template reference caps `failureThreshold` at 10 ("Maximum value is 10"), `initialDelaySeconds` at 60 and `periodSeconds` at 240 (Microsoft Learn, container apps template reference, read 2026-12-20), so 10 failures is already the most the check can have: widen the window only through `periodSeconds` (or `initialDelaySeconds`), never through `failureThreshold`. Microsoft's pages disagree (the template reference's maximum is 10; the health-probes page lists a portal default of 240 startup failures); this file stays within the documented maximum of 10, and whether a larger value would be refused has not been tested. Only one probe of each type is allowed on a container (same page).

### Staging bad-version experiment (runbook, App Overwatch)

Purpose: show on STAGING, with a record, that a version whose startup check fails does not replace the serving version, and that the corrected check then promotes. Proof 6b (2026-12-18) was an earlier run of this; the recovery section below records what it left behind. Nothing here is run by the build lane. App Overwatch chooses how the failing check is put on the new version (a path that answers 404 is the usual one); this section lists what to record.

1. **Before:** record the revision mode (Single expected), the traffic rules, the probes on the serving version (the repo's file, and nothing else, expected), the container names, the serving revision's name and its replica count.
2. **The bad version:** record that it was created with the wrong check, that its app started and answered the wrong path with a 404 (replica log), and the state name Azure shows for it. Microsoft's pages do not say which state a failing startup check produces, so the name Azure actually shows is the record (the recovery section below reports `ActivationFailed` from proof 6b).
3. **Traffic:** record that the bad version received no requests and the old version kept answering, by what ANSWERS, not by the label: the recovery section below reports that Azure labels the failed latest version weight 100 although it has no replica, so the weight column alone proves nothing. Record the old version's name, its running replicas, and a series of requests answered by it during and after the attempt. The weight column is recorded too but is NOT the pass criterion: the pass is the old version answering and the bad version having no replica.
4. **The corrected check:** run the repo's own step with the real check; the new version must become Running, 100% and Healthy (its `healthState`), and `release-probes.mjs check` must accept it (the positive control: the failure above was the check, not the image or the platform).
5. **Cold start with the database unreachable:** start the built image with its database address unreachable and record two separate times. (a) From the start of the container to its first 200 on `GET /login`: this only has to fit the check's window above (about 100 s). (b) The time of each anonymous `GET /login` on the started app, the first (cold) request included: each must finish within the check's 5 s timeout, or that attempt fails on a healthy version. Record both figures.

## Startup check recovery (HEALTH-1)

`deploy-staging` puts the repo's startup check (`deploy/containerapp-probes.json`) on the serving version before a new image goes out, and waits for that version to become healthy. If the check can never pass (a wrong path, as in proof 6b), the new version never takes traffic and the version that served before keeps serving, but the app is left with its **latest version not ready**: the latest version is `ActivationFailed` (Azure labels it weight 100 although it has no replica) and the latest READY version is the one serving. The next deploy then stops at "Put The Startup Check On The Serving Version" with "The latest version (...) is not the latest ready one", changing nothing. That stop is deliberate: a copy of the latest template could carry a failed new image. A person recovers it with the steps below. Nothing is automatic, because the latest template and the ready revision are shown differently by Azure, so an automatic "only the probe differs" guard would need exceptions that could let a failed image through.

What the steps do: put the repo's GOOD check on a copy of the latest template (same image as the serving version; only the probe differs) and wait for that new version to become the ready one. Nothing else changes. The script stops (exit 1) before any write if the checkout, the image or the app's state is not what it expects.

Needs: `bash`, `node` and `az` on the PATH, `az` signed in to the subscription that holds the app, and (production only) read access to the app's database connection secret and `npm ci` run in the checkout (the SHADOW queue script imports `pg`). Run it **as a saved script** (`bash recover.sh`), never pasted line by line: the guards stop with `exit 1`, which only stops a script. Run it from a CLEAN checkout of main that contains the merge of #2846 (`7e0ab9148d9e6c3cfddd67223bad9daf1309b7ce`), on STAGING by default. Production sends the startup check too (HEALTH-1 PR 2), and a failed first release there leaves the same state; the same script recovers it with the production names, run by App Overwatch only, and before it writes it refuses while SHADOW jobs are waiting (the PATCH restarts the app). The deploy steps' production stop message points here.

```bash
set -euo pipefail
cd <checkout>                                           # the repo root of that checkout
RG="${RG:-rg-ppbf-enterprise-staging}"; APP="${APP:-app-ppbf-staging}"   # staging unless the caller names others
# Production (App Overwatch only): RG=<the production resource group> APP=app-ppbf-production bash recover.sh
case "$APP" in app-ppbf-staging|app-ppbf-production) ;; *) echo "unknown app $APP"; exit 1;; esac
# the resource group must belong to that app: staging's names go together, and production is never run with staging's group
if [ "$APP" = app-ppbf-staging ]; then [ "$RG" = rg-ppbf-enterprise-staging ] || { echo "RG $RG is not staging's group"; exit 1; }
else [ "$RG" != rg-ppbf-enterprise-staging ] || { echo "production app with staging's group"; exit 1; }; fi
W=$(mktemp -d); command -v cygpath >/dev/null && W=$(cygpath -m "$W")   # node on Windows needs a C:/ path, not /tmp/...
# 0. the checkout: right commit (or main with #2846), clean, and the good path
[ -z "$(git status --porcelain)" ] || { echo "dirty checkout"; exit 1; }
H=$(git rev-parse HEAD); echo "HEAD $H"
git merge-base --is-ancestor 7e0ab9148d9e6c3cfddd67223bad9daf1309b7ce "$H" || { echo "wrong commit: this checkout does not contain the merge of #2846"; exit 1; }
grep -q '"path": "/login"' deploy/containerapp-probes.json || { echo "check file is not /login"; exit 1; }
# 1. the app must be settled, and latest != ready is the state this recovers
STATE=$(az containerapp show -g $RG -n $APP --query "{latest:properties.latestRevisionName,ready:properties.latestReadyRevisionName,prov:properties.provisioningState}" -o json); echo "$STATE"
OLD=$(az containerapp show -g $RG -n $APP --query properties.latestRevisionName -o tsv)
READY=$(az containerapp show -g $RG -n $APP --query properties.latestReadyRevisionName -o tsv)
PROV=$(az containerapp show -g $RG -n $APP --query properties.provisioningState -o tsv)
case "$PROV" in Succeeded|Failed) ;; *) echo "app is $PROV, wait and run again"; exit 1;; esac
[ "$OLD" != "$READY" ] || { echo "latest == ready: nothing to recover, run the deploy"; exit 1; }
# 2. the copy must carry the serving image (HARD STOP)
A=$(az containerapp show -g $RG -n $APP --query "properties.template.containers[0].image" -o tsv)
B=$(az containerapp revision show -g $RG -n $APP --revision "$READY" --query "properties.template.containers[0].image" -o tsv)
[ -n "$A" ] && [ "$A" = "$B" ] || { echo "latest image ($A) != serving image ($B): a failed NEW image, not a probe failure; stop and ask"; exit 1; }
# 3. the PATCH body: the latest containers as read, with the repo's probes (only probes change)
az containerapp show -g $RG -n $APP --query properties.template.containers -o json > $W/live.json
# a health check on the app that the repo's file does not name would be dropped by the PATCH: stop for a person (same guard as the deploy steps).
# It reads the SERVING version's template ($READY), not the latest: the latest is the failed version, which carries the very wrong-path check this script repairs.
az containerapp revision show -g $RG -n $APP --revision "$READY" --query properties.template.containers -o json > $W/ready.json
node scripts/release-probes.mjs foreign $W/ready.json deploy/containerapp-probes.json || { echo "the app carries a health check this repo's file does not name (listed above): nothing was changed; a person decides first"; exit 1; }
node scripts/release-probes.mjs body $W/live.json deploy/containerapp-probes.json > $W/body.json
[ -s $W/body.json ] || { echo "empty body (wrong directory?)"; exit 1; }
# 4. nothing moved since step 1, then (production only) no SHADOW job may be waiting: the PATCH restarts the app
if [ "$APP" = app-ppbf-production ]; then
  CONN="$(az containerapp secret show --name "$APP" --resource-group "$RG" --secret-name azure-postgres-connection-string --query value -o tsv)"
  test -n "$CONN"
  AZURE_POSTGRES_CONNECTION_STRING="$CONN" node apps/web/scripts/pilot-check-shadow-job-queue.mjs || { echo "the SHADOW queue check did not pass (jobs are waiting, or the check could not run): nothing was changed; let the worker drain or fix the check, then run again"; exit 1; }
fi
# then send
[ "$(az containerapp show -g $RG -n $APP --query properties.latestRevisionName -o tsv)" = "$OLD" ] || { echo "latest changed since step 1"; exit 1; }
SUB=$(az account show --query id -o tsv)
az rest --method PATCH --url "https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.App/containerApps/$APP?api-version=2024-03-01" --body @$W/body.json --output none
echo "sent; OLD=$OLD READY=$READY W=$W"
```
Verify (all must hold; repeat A until B passes, at most 5 minutes):
- A. `az containerapp show ... --query "{latest:properties.latestRevisionName,ready:properties.latestReadyRevisionName,prov:properties.provisioningState}"`: latest is a NEW name (not `$OLD`), prov = Succeeded.
- WAKE. The app may have scaled to zero: `curl -s -o /dev/null -w "%{http_code}" https://<staging fqdn>/login` must say 200 (the fqdn: `az containerapp show ... --query properties.configuration.ingress.fqdn -o tsv`). Do this before B.
- B. `az containerapp show ... --query properties.configuration.activeRevisionsMode -o tsv` = Single (only then does latest == ready mean "serving"), latest == ready, and `az containerapp revision show --revision <latest> --query "[properties.runningState,properties.healthState]"` = Running Healthy.
- C. `az containerapp revision show --revision <latest> --query properties.template.containers -o json > $W/after.json; node scripts/release-probes.mjs check $W/after.json deploy/containerapp-probes.json` exits 0.
- D. Who serves: `az containerapp replica list -g $RG -n $APP --revision <latest>` shows a replica AND `--revision $READY` (the old serving version) shows none after it is retired (a short delay is normal; the old one may stay up for a while, then say so). Do not read trafficWeight alone: Azure labels a failed version 100 and the working one 0 (6b).
- E. Nothing else changed (like with like: both from `app show`, which carries `ephemeralStorage`; valid once latest == ready): `az containerapp show -g $RG -n $APP --query properties.template.containers -o json > $W/now.json`, then
  `node -e "const f=require('fs');const g=(p)=>JSON.parse(f.readFileSync(p,'utf8')).map(c=>{delete c.probes;return c});console.log(JSON.stringify(g(process.argv[1]))===JSON.stringify(g(process.argv[2]))?'ONLY PROBES CHANGED':'DIFFERS')" $W/live.json $W/now.json` must print ONLY PROBES CHANGED. (`$W/live.json` is the template read in step 3; the new revision's own probes are checked in C.)
If A never shows a new name, or B fails: stop, change nothing more, ask the build lane. The failed 404 version is left as is (whether and when Azure retires it: UNVERIFIED).

## Production-state records

Live Azure state and current GitHub workflow evidence outrank `docs/current/PRODUCTION_STATE.json`. That JSON file is an audit snapshot, not a controller and not bot-owned. It was last updated 2026-08-28 and did not record the September releases (checked 2026-09-21).

Any authorized release verifier may propose an update only after directly observing the relevant environment. Use `null` or `not_verified` when live evidence is unavailable. Historical references to a named gatekeeper or VS Code Claude session describe an old operating model and grant no current authority.

## Minimal release path

```text
Jason requests preparation
→ a Claude session validates and stages the exact SHA
→ AI returns RELEASE READY packet
→ Jason authorizes promotion
→ workflow queues protected production deployment
→ Jason approves GitHub environment
→ workflow deploys and probes
→ that session reads back live state
```
