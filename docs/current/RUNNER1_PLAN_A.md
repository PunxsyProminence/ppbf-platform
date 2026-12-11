# RUNNER-1 PR a plan: the release path runs its database jobs on the Azure runner

Lane RUNNER-1 (CI runners, plan first). Started by App Overwatch on 2026-12-10 on Jason's words "start the runner lane" (2026-12-10). Rulings applied: OD-2026-11-17-008 and OD-2026-11-17-012 (Azure single-use JIT runners for the jobs that reach the database; the public-repo risk and its mitigation are approved). The OD-2026-11-18-003 deferral is lifted for the runner's GitHub App key only (Jason's words above; the OWNER_DECISIONS entry is owed by App Overwatch, and this PR does not edit OWNER_DECISIONS.md).

Read on `main` at `458a0286cdd6b671658fab2ddf54aca9ab721ac3`. Labels: OBSERVED (read in the file, with file:line, or read from GitHub's API with the run id), INFERRED, UNVERIFIED.

## Why

GitHub-hosted runners can land on AWS, and the database firewall admits only Azure, so a job that reaches the database can die with PROBE_TIMEOUT. That happened twice in today's release (staging run 48617129119 attempt 1; production run 48618843772 at "Verify Production Schema Matches This Commit"). The Azure runner works: session-token-cleanup run 48637344341, job `sweep` (149477846062), ran on runner `ppbf-db-48637344341-1-…`, logged `Cloud: Azure` and `ppbf-runner-guard: allowed session-token-cleanup.yml:sweep (workflow_dispatch on refs/heads/main)`, and reached the staging database in 64 ms (OBSERVED, job log lines 10, 29 and 279).

## Current layout (OBSERVED, main `458a0286`)

### `.github/workflows/deploy-staging.yml`: one job, `build-and-deploy` (:71)
- `environment: staging` (:72), `runs-on: ubuntu-latest` (:73); job env `ACR_NAME`, `ACR_LOGIN_SERVER`, `RESOURCE_GROUP` (:74-77).
- Workflow concurrency: group `deploy-staging-app-ppbf-staging`, `queue: max` (:28-68). Unchanged.
- Steps: Checkout Source Code :79; **Verify Exact Tested SHA And Schema Gate** :82 (expected_sha and schema_migrations_complete); Authenticate via Azure OIDC :118; Set up Node For The Schema Check :129; Install Locked Dependencies :135; **Verify Staging Schema Matches This Commit** :138 (database); Set up Docker Buildx :153; Log in to Azure Container Registry :156; Build and Push Container Image to ACR :160 (`id: build-image`); Capture Staging Image Digest :171; **Upload Staging Digest Artifact** :182; Validate Staging AI Configuration :188; Deploy to Azure Container App :310 (uses `steps.build-image.outputs.digest`); Verify Staging AI Secret Reference :454; Wait For New Revision To Take Traffic :473; Resolve Staging API Base URL :492; Install Web Dependencies For Gate :498; **Resolve Staging Database Connection For Gate** :511 (database); Resolve Staging Default Organization For Gate :546; Mint Ephemeral Gate Athlete PIN :592 (`python3`); Provision Gate Fixture Accounts :630; Run SHADOW E2E Gate :676; Guardian Contact Runtime Probe :710; Runtime Verification Ledger :770; Deactivate Gate Athlete Fixture :818 (`always()`); Report Gate Athlete Fixture Still Live :856; Report Release Digest Last :887 (`always()`, uses `steps.build-image.outputs.digest`).

### `.github/workflows/deploy-production.yml`: two jobs
- `guard` (:80), `ubuntu-latest` (:81): Verify running from main :83; **Verify supplied SHA matches the checked-out commit** :90 (confirm_sha); Verify migration confirmation :112; **Verify supplied release digest format** :121.
- `build-and-deploy` (:130), `needs: guard` (:131), `runs-on: ubuntu-latest` (:132), **`environment: production` (:148)**. Steps: Checkout (fetch-depth 0) :164; Resolve Production Resource Group :175; Authenticate via Azure OIDC :183; Set up Node For The Schema Check :207; Install Locked Dependencies :213; Verify Production Schema Matches This Commit :216 (database); **Verify release digest exists in ACR and was built from this commit** :254 (`jq`); Refuse a Rollback Nobody Asked For :312; Validate Production AI Configuration :577; Refuse To Deploy While SHADOW Jobs Are Waiting :652 (database); Deploy Tested Digest to Azure Container App (Production) :666; Wait For Promoted Revision To Take Traffic :858; Resolve Production Base URL :890; Pilot API Smoke Checks :896 (`curl`).
- Already on `infra/gh-runner/allowed-jobs.txt` as `deploy-production.yml:build-and-deploy`.

### `.github/workflows/apply-migrations.yml`: one job, `apply` (:354)
- **`environment: ${{ inputs.target }}` (:355)**, `runs-on: ubuntu-latest` (:356), `timeout-minutes: 30` (:357). Steps: Confirm The Operator Named The Intended Target :368; Resolve Target Resource Group :383; Checkout :398; Set up Node :401; Install Locked Dependencies :407; Authenticate via Azure OIDC :410; Resolve Database Connection :435; Check The Database Is Reachable From This Runner :470; Apply Migration :473; Record What Ran :522.
- Already on the allowlist as `apply-migrations.yml:apply`.

## New layout

Every launch job is the `launch` job of `session-token-cleanup.yml` (:189-236), copied: `runs-on: ubuntu-latest`, `timeout-minutes: 12`, output `runs-on: ${{ steps.azure.outputs.runs-on || '"ubuntu-latest"' }}`, the route step (`PPBF_AZURE_DB_RUNNER` true AND `GITHUB_REF == refs/heads/main`), the three gated steps (checkout without credentials, Azure OIDC login, `./.github/actions/azure-runner-launch`), and "Check A Runner Was Named". **No launch job declares `environment:`.** Each launch job sits at the END of its file, below the work jobs: deployPromotionContract.test.ts and workflowResourceGroupContract.test.ts require the resource-group guard to come before the file's first `azure/login`, and session-token-cleanup.yml:179-182 does the same for the same reason.

### deploy-staging.yml: three work jobs and two launch jobs
1. **`schema-check`** — `needs: launch-schema-check`, `runs-on: ${{ fromJSON(needs.launch-schema-check.outputs.runs-on) }}`, `environment: staging`. Steps, unchanged text: Checkout Source Code; Verify Exact Tested SHA And Schema Gate; Authenticate via Azure OIDC; Set up Node For The Schema Check; Install Locked Dependencies; Verify Staging Schema Matches This Commit.
2. **`build`** — `needs: schema-check`, **`runs-on: ubuntu-latest`** (Container Apps cannot run Docker; Microsoft: "Container apps and jobs don't support running Docker in containers"; infra/gh-runner/Dockerfile:9-10 says the same), `environment: staging`, output `digest: ${{ steps.build-image.outputs.digest }}`. Steps: Checkout Source Code (new copy); Authenticate via Azure OIDC (new copy); then unchanged: Set up Docker Buildx; Log in to Azure Container Registry; Build and Push Container Image to ACR; Capture Staging Image Digest; Upload Staging Digest Artifact.
3. **`deploy-and-gate`** — `needs: [build, launch-deploy-and-gate]`, `runs-on: ${{ fromJSON(needs.launch-deploy-and-gate.outputs.runs-on) }}`, `environment: staging`. Steps: Checkout Source Code (new copy); Validate Staging AI Configuration; Authenticate via Azure OIDC (new copy); Deploy to Azure Container App; Verify Staging AI Secret Reference; Wait For New Revision To Take Traffic; Resolve Staging API Base URL; **Set up Node For The Gate** (new: `actions/setup-node@v7`, node 22, cache npm, because the Azure image has no node, infra/gh-runner/Dockerfile:29-30); Install Web Dependencies For Gate; the eight gate steps unchanged; Report Release Digest Last.
   - The two steps that read the digest change only the expression, `${{ steps.build-image.outputs.digest }}` to `${{ needs.build.outputs.digest }}`: Deploy to Azure Container App and Report Release Digest Last. Nothing else in either step changes.
4. **`launch-schema-check`** — no `needs`.
5. **`launch-deploy-and-gate`** — `needs: build`, so a runner is started only once there is an image to deploy. A failed build leaves no idle runner. Cost: about one launch (53 s in run 48637344341's `launch` job, 20:13:15 to 20:14:08) added to a staging deploy.

Job ids are new, so the allowlist gains `deploy-staging.yml:schema-check` and `deploy-staging.yml:deploy-and-gate` (26 to 28 lines). `build` reaches no database and builds an image, so it stays off the list. ghRunnerImage.test.ts:222-247 demands exactly that split: a job that runs `--secret-name azure-postgres-connection-string` and builds nothing must be on the list, and a job that builds must not be.

### deploy-production.yml
- `guard`: unchanged.
- `build-and-deploy`: `needs: [guard, launch]`, `runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}`, `environment: production` unchanged and still the only environment in the file. Steps unchanged.
- `launch` (new, end of file): `needs: guard`, so a dispatch whose SHA, ref, attestation or digest format is refused starts no runner.

### apply-migrations.yml
- `apply`: `needs: launch`, `runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}`, `environment: ${{ inputs.target }}` unchanged. Steps unchanged, so lanes' migration lines merge cleanly.
- `launch` (new, end of file): the route adds `inputs.target == inputs.confirm_target`, the one addition cleanup-test-logins.yml:451-459 already makes, so a mistyped target starts no runner.

### infra/gh-runner/README.md
A short "The release path" section: which jobs run where; staging re-runs use "Re-run all jobs"; what to do if a production approval waits longer than the runner lives (below); the allowlist count.

## Must stay exactly as it is (how each is held)
- **confirm_sha / expected_sha:** deploy-production `guard` job text and deploy-staging's "Verify Exact Tested SHA And Schema Gate" step are byte-unchanged; the named test pins both by SHA-256 of their main text. The two new checkouts in deploy-staging check out `github.sha`, the same commit the SHA gate already compared with expected_sha in `schema-check`. `build` and `deploy-and-gate` run only after `schema-check` succeeds (`needs`).
- **Staged digest artifact:** "Capture Staging Image Digest" and "Upload Staging Digest Artifact" are byte-unchanged: artifact `staging-image-digest`, file `staging-image-digest.txt`, one line, the digest. They move into job `build` of the same run, so App Overwatch's release script, which downloads it from the deploy-staging run, finds it in the same place. Artifacts belong to the run, not the job. Pinned by SHA-256.
- **Production environment gate:** `environment: production` stays on `build-and-deploy` alone; the launch job declares none and adds no approval. Pinned.
- **apply-migrations' `environment: ${{ inputs.target }}`:** unchanged on `apply`; launch declares none. Pinned.
- **Secret scope:** every work job keeps the environment it has now (all three staging jobs keep `environment: staging`), so each sees the same environment secrets it sees today. The launch jobs read only `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID` with no environment, exactly as session-token-cleanup's launch did in run 48637344341 (OBSERVED: success), plus the variables `PPBF_RUNNER_APP_ID` and `PPBF_RUNNER_INSTALLATION_ID`.
- **Variable unset:** every route step prints `azure=false` and outputs `"ubuntu-latest"`, so every work job runs on `ubuntu-latest`, as now. What still differs on GitHub's runners, stated so nobody is surprised:
  - a launch job of a few seconds per Azure job;
  - deploy-staging is three jobs, so it adds two checkouts, two Azure logins and one setup-node;
  - when `schema-check` or `build` fails, `deploy-and-gate` is skipped, so "Report Release Digest Last" does not print. Today it prints in that case, an empty digest if the build never ran, or the pushed digest if only a later step failed. Where the build succeeded, the digest is still in the `build` job's summary and its artifact.

## Checks the brief asked for, with what I found

1. **Federated credential subject for each launch job.** A job with no environment gets the OIDC subject `repo:<owner>/<repo>:ref:refs/heads/main`. deploy-production.yml:139-147 records that the identity carries a `github-main` (ref) credential and a `github-production-env` credential, and session-token-cleanup's launch job (no environment, from main) logged in today (run 48637344341, OBSERVED). The route sends a launch to Azure only from main, so every launch uses that same subject. The work jobs keep their environments and so their subjects (`environment:staging` for deploy-staging, which logs in today; `environment:production`; `environment:<target>`). **No new subject is needed** (INFERRED from the two facts above; the Azure side is App Overwatch's to confirm if it wants to).
2. **New job names during the gap before the image is rebuilt.** The image bakes in allowed-jobs.txt (Dockerfile:43, job-started-guard.sh). Until App Overwatch rebuilds and rolls the image (step O6), with `PPBF_AZURE_DB_RUNNER=true`:
   - deploy-staging: `launch-schema-check` starts a runner and the guard REFUSES `deploy-staging.yml:schema-check` (not on the baked list) and SIGKILLs the Worker before any step. `schema-check` fails, so `build`, `launch-deploy-and-gate` and `deploy-and-gate` are skipped: **nothing is built, pushed or deployed, no digest artifact is uploaded, staging is untouched.** It fails closed, and App Overwatch's release script then finds no artifact.
   - deploy-production and apply-migrations: their job ids are unchanged and already on the baked list, so they run on Azure in the gap.
   - Ways through the gap: roll the image before any release (App Overwatch's plan), or unset `PPBF_AZURE_DB_RUNNER` for a staging deploy, which puts every job back on GitHub's runners with today's AWS risk.
3. **Tools in the image for every moved step.**
   - `git`: present, 2.56.1 (run 48637344341 log, line 71). Used by the SHA gate (`git rev-parse`) and the rollback guard (`git merge-base`, `git cat-file`).
   - `az`, with `az containerapp` working (same log, line 222; Dockerfile:32-42).
   - `node` and `npm`: from actions/setup-node in every job that uses them. The new "Set up Node For The Gate" covers deploy-and-gate.
   - `curl`: installed (Dockerfile:33). Used by Pilot API Smoke Checks.
   - **`jq`** (deploy-production.yml:265-273, in "Verify release digest exists in ACR") and **`python3`** (deploy-staging.yml:595, in "Mint Ephemeral Gate Athlete PIN"): the Dockerfile does not install either. Whether the base `ghcr.io/actions/actions-runner` image has them is not in this repository: **UNVERIFIED**, QUESTION 1 below.
   - Failure direction if missing:
     - jq: the production digest check fails before anything deploys.
     - python3: the staging gate fails after the deploy, and the always() fixture teardown still runs.
   - Docker: stays on ubuntu-latest (`build`).
4. **Runner lifetime against waits.** The runner lives at most `REPLICA_TIMEOUT_SECONDS=3600` (azure-runner.conf:23), and each launch waits up to 480 s (README). Measured:
   - Production approval wait (guard end to build-and-deploy start), last 10 deploy-production runs (`gh api …/runs/<id>/attempts/<n>/jobs`): 1 m 11 s to 7 m 48 s. Gates are approved under the 60-second rule (OD-2026-11-24-004).
   - deploy-staging `build-and-deploy` length, last 10 runs: 6 m 48 s to 9 m 22 s, for all three jobs' work together.
   - So the waits fit. The failure mode, if a production approval waited past about 50 minutes: the runner is gone and `build-and-deploy` waits for a runner that will not come back, while holding the `deploy-production-main` group. The README will say: cancel that run and dispatch again. This needs no code: the launch job cannot wait for the approval, because it may not declare the environment.

## Questions

**QUESTION FOR App Overwatch: do `jq` and `python3` exist in the runner image now in azure-runner.conf?**
Options:
- **A (recommended):** check the image (for example run `command -v jq python3` in it). If both exist, nothing changes.
- **B:** if either is missing, add `jq python3` to the Dockerfile's apt line in the same O6 rebuild that adds the two new job names. The Dockerfile is off my allowlist, so this needs your yes; I would add it to PR a.
- **C:** install them per job in the workflows. Not recommended: the jq install would need `sudo apt-get`, and whether sudo works in Container Apps is UNVERIFIED in the README.

Plain English: two steps that will move to Azure call `jq` and `python3`. Our Dockerfile installs neither, and I cannot see whether the base image has them.
Checked, not answered in: OWNER_DECISIONS.md (OD-2026-11-17-008, -012), infra/gh-runner/README.md, infra/gh-runner/Dockerfile, the run 48637344341 job log, this brief.

**QUESTION FOR App Overwatch: does the GitHub `staging` environment have a protection rule (required reviewer or wait timer)?**
Options:
- **A (recommended):** none (what releaseOneApprovalContract.test.ts:40-42 assumes). All three staging jobs keep `environment: staging`, which keeps every secret's scope as it is.
- **B:** if a rule exists, each of the three jobs would meet it. Tell me, and I will propose putting the environment on the jobs that need its secrets only, as a separate decision.

Plain English: splitting one job into three means "staging" is entered three times per run. That costs nothing unless staging asks for an approval. GitHub's environments API is refused from this session (HTTP 403 through the proxy), and run history shows staging runs starting within seconds, which suggests no reviewer but does not prove it.
Checked, not answered in: OWNER_DECISIONS.md, releaseOneApprovalContract.test.ts header, the last 10 deploy-staging runs' timings, this brief.

## File allowlist (PR a)
- `.github/workflows/deploy-staging.yml`
- `.github/workflows/deploy-production.yml`
- `.github/workflows/apply-migrations.yml`: a shared add-a-line file. I touch only its `apply` job header and add `launch` at the end, and merge origin/main in before READY.
- `infra/gh-runner/allowed-jobs.txt`
- `infra/gh-runner/README.md`
- Contract tests that pin these files (found with `git grep -lE 'deploy-staging\.yml|deploy-production\.yml|apply-migrations\.yml|allowed-jobs\.txt'`):
  - **Changed:**
    - `ghRunnerImage.test.ts`: the count goes from 26 to 28.
    - `releaseOneApprovalContract.test.ts`: it reads deploy-staging's `build-and-deploy` step by step. Its source becomes the three staging jobs in order. A step repeated by the split must be byte-equal to its first copy. "Set up Node For The Gate" goes into OMITTED with its reason. A declared substitution `needs.build.outputs.digest` → `steps.build-image.outputs.digest` covers the two digest steps. release-one-approval.yml itself is not touched.
    - `azureRunnerLaunch.test.ts`: only if its "every launching workflow" list needs the three files named. Its existing assertions already cover them by discovery.
  - **Read, expected to pass unchanged (run before and after):** deployPromotionContract, workflowResourceGroupContract, releaseConcurrencyContract, runtimeLedgerGateContract, environmentInventory.workflow, shadowTokenBudget.workflow, shadowProviderTimeout.workflow, webPushSettings.workflow, publicInterestOrg.workflow, deploymentCommentParity, workflowCredentialHygiene, migrationDispatchCoverage.
  - **New, the named test:** `apps/web/src/server/pilot/releaseRunnerRouting.test.ts`.
- `docs/current/RUNNER1_PLAN_A.md`: this plan. Plan PRs here commit their plan as a file (for example `docs/current/WRONGREC1_PLAN_B.md`, the first commit of #2540). This file is **not** in the brief's allowlist: I added it only so the draft PR has a commit, and will delete it in the build if you say so.

Do not edit: `.github/actions/azure-runner-launch`, `scripts/azure-runner-launch.mjs`, `job-started-guard.sh`, the Dockerfile and `azure-runner.conf` (Dockerfile only on a yes to QUESTION 1 B).

Collisions: every open PR's file list, read with `gh api repos/…/pulls/<n>/files` on 2026-12-10, has none of the PR a files.

## Named test, negative control
`releaseRunnerRouting.test.ts` passes when all of these hold, and fails otherwise:
- `deploy-staging.yml:schema-check` and `:deploy-and-gate`, `deploy-production.yml:build-and-deploy` and `apply-migrations.yml:apply` each take `runs-on` from `fromJSON(needs.<their launch>.outputs.runs-on)` and `needs` that launch.
- Every launch job has the route, the `"ubuntu-latest"` fallback, the gated steps and the fail-closed check, and no `environment:`.
- `deploy-staging.yml:build` is `runs-on: ubuntu-latest` and holds the Docker steps and the artifact upload.
- The SHA, digest and environment lines are unchanged: SHA-256 of their main text; `environment: production` once in deploy-production and on `build-and-deploy`; `environment: ${{ inputs.target }}` once in apply-migrations and on `apply`; `environment: staging` on exactly the three staging work jobs.

Negative control: the same test run against main `458a0286`'s three workflow files must fail on the routing cases and pass the pinned-text cases. I will record both runs. The existing contract suites above pass on main today (380 tests in 7 suites, run in this session).

## Size (estimate)
About 260 changed lines outside tests:
- deploy-staging: about 150 (two launch jobs, two job headers, the repeated steps, comments).
- deploy-production and apply-migrations: about 50 each.
- allowlist: 2.
- README: about 15.

Tests: about 200 lines. One PR.

## Proof after merge (App Overwatch's)
- Roll the image first (O6), then run a staging deploy with the variable true. Expect "Cloud: Azure" on `schema-check` and `deploy-and-gate`, `build` on GitHub's runner, and the `staging-image-digest` artifact unchanged.
- Then the next production release.
