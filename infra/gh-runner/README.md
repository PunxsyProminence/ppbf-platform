# PPBF self-hosted runner image (Azure Container Apps jobs)

**Why it exists.** GitHub runs some jobs on AWS machines, and the production Postgres firewall admits only Azure addresses. On 2026-11-17, lane DBT's count since 2026-11-03 was:
- 10 of 10 database jobs on AWS runners timed out;
- no job on an Azure runner did.

Jason chose short-lived self-hosted runners inside Azure for the database jobs (OD-2026-11-17-008). He approved this design and its security model on 2026-11-17, and added staging dispatches of the shared workflows.

This folder holds the runner image, its Azure settings and the script that creates the Azure resources. Each job's runner is started by `scripts/azure-runner-launch.mjs`, through `.github/actions/azure-runner-launch`.

| File | Role |
|---|---|
| `azure-runner.conf` | The one place for the resource names, the image **digest**, cpu and memory. Read by `resources.sh` and by every launch; neither runs it as code. |
| `resources.sh` | Creates the identity, vault and Container Apps job (`create`), then the vault role for the workflows' Azure login (`grant`); `check` is read-only. **Overwatch runs it.** A dry run by default. |

## What is in the image

| File | Role |
|---|---|
| `Dockerfile` | The official `ghcr.io/actions/actions-runner` image, pinned by version and digest, plus the Azure CLI and build tools. No secret, ever. Runner trace to stdout is off. |
| `entrypoint.sh` | Forces the guard hook on (and other hooks off), then runs the runner once with the single-use just-in-time (JIT) configuration in `JIT_CONFIG`. The container then ends. |
| `job-started-guard.sh` | `ACTIONS_RUNNER_HOOK_JOB_STARTED`. Refuses every job except those in `allowed-jobs.txt`, from `main`, started by `workflow_dispatch` or `schedule`, in this repository. **On every exit except an allow (refusal or unexpected error), it SIGKILLs the runner's Worker.** A failing hook alone does not stop the job: the runner queues the hook as an `always()` step, so the job's own `if: always()` steps would still run. |
| `allowed-jobs.txt` | The 31 jobs that reach Postgres and build no images. Baked in, so a workflow cannot widen it. |
| `write-setup-info.sh` | Writes the runner's `.setup_info`, so "Set up job" and the database preflight print `Cloud: Azure`, the region and the image tag. |

## Security model

Approved by Jason on 2026-11-17, card (a). The repository is public and owned by a user account, so there are no runner groups and no way to restrict runners by workflow. These layers stand in for them:

1. **Only trusted workflows launch a runner.** Launching needs the Azure OIDC login and a Key Vault read, which a fork never gets.
2. **No idle runner exists.** Each runner is JIT and does at most one job.
3. **Each launch has an unguessable label.** PR-2 must register the runner with that label only and read the labels back.
4. **The guard hook stops the runner** before any of a foreign job's steps.
5. **Fork-PR approval is required for all outside contributors.** Overwatch set this on 2026-11-17.
6. **Nothing persists.** There are no volumes, the container is fresh for each job, and its only credential is its consumed JIT configuration.

The GitHub App key that creates JIT configurations has "Administration: write", so it is repository-admin-equivalent. It lives only in the dedicated Key Vault, and only Jason enters or rotates it.

## Upkeep (Overwatch)

**Build:**
- Dispatch `build-runner-image` from `main`. It takes an optional actions/runner version; empty means the latest release.
- The summary prints the tag `ppbf-gh-runner:<version>-<commit>`, the image digest and the base digest.
- There is no schedule, because every `az` write is Overwatch's to run.
- Rebuild when actions/runner releases, about monthly. Self-hosted runners must stay current, and a JIT runner cannot update itself mid-job.

**Roll:**
- Change `IMAGE` in `azure-runner.conf` to the new **image digest**, `ppbf-gh-runner@sha256:…`, never a tag (a PR). A tag can be overwritten by anything that can push to the registry.
- Then re-run `resources.sh create --apply`, which re-applies the job definition; `resources.sh check` reports DIFFERS until then.
- Launches pass the image on every execution, so they use the new digest from the merge on. Dispatch `runner-guard-check` again after each roll.
- The job's own managed identity holds AcrPull only, and on the job its lifecycle is None: only the image pull can use it, never a job step.

## Azure resources (`resources.sh`, once)

1. **Overwatch:** `bash infra/gh-runner/resources.sh create --subscription <id> --secret-writer <account Jason names>`. Read the dry run, then add `--apply`.
   - It creates the identity (AcrPull on the registry only), the vault `kv-ppbf-gh-runner` (RBAC, purge protection) and the Manual job `caj-ppbf-gh-runner` (retry 0, image by digest, no secrets, volumes or ingress).
   - It gives the named account Key Vault Secrets Officer on that vault only, because an RBAC vault lets nobody write a secret without a data-plane role.
2. **Jason:** create the GitHub App under his account: repository permission Administration: write, Metadata: read, no webhook. Install it on `ppbf-platform` only. Generate a private key and paste it into vault `kv-ppbf-gh-runner` as secret `github-app-private-key`.
3. **Overwatch:** `resources.sh grant --subscription <id> --oidc-app-id <client id of the workflows' Azure login>`, dry run then `--apply`. It gives Key Vault Secrets User on that ONE secret, and refuses until the secret exists. Then set repository variables `PPBF_RUNNER_APP_ID` and `PPBF_RUNNER_INSTALLATION_ID`, and run `resources.sh check`.

**Safety:**
- `--apply` first checks that `--subscription` is the signed-in `az` subscription, and changes nothing otherwise.
- No ID or account is committed; each one is an argument.
- Writes need an MFA-backed `az` login. The tenant's policy "Multi Factor Authentication Enforcement - Write" refuses others with `RequestDisallowedByAzure`. After any failure, sign in again and re-run: every step is safe to repeat.

**Changing the allowlist:**
- A new database workflow needs a line in `allowed-jobs.txt` and a rebuild.
- `ghRunnerImage.test.ts` fails until the list and the workflows agree.
- Allowed jobs must not call reusable workflows: the guard sees the caller's file name.

**Never add Docker-in-Docker, privileged mode, a volume or a secret to this image.**

**First image build:** this is the first time `az acr build` (ACR Tasks) runs on this subscription in a while. Some subscription types refuse ACR Tasks, so whether it is allowed here is UNVERIFIED until this build runs.

**First real run (pilot):**
- Use more than 1 vCPU, for example 2 vCPU / 4 GiB. Container Apps gives 8 GiB of disk above 1 vCPU and 4 GiB at or below it, and `npm ci` needs about 1.2 GB plus caches.
- Check `sudo -n true` works in the container. backup.yml installs its PostgreSQL client with sudo, and whether Container Apps allows it is UNVERIFIED.
- In the GitHub job log, "Set up runner" shows `ppbf-runner-guard: allowed …`.
- "Set up job" shows the runner's provisioner info (`Cloud: Azure`).
- **Negative control:** dispatch `runner-guard-check` from main. It launches a runner and sends it a job, `refused`, that is not in `allowed-jobs.txt`.
  - A run of it from another branch cannot launch: the workflows' Azure login trusts `main` and the production environment only, and this workflow declares no environment. The guard's branch, event and repository checks share the refusal path and are unit-tested.
  - The control passes only if all three hold, so a job that never reached the runner cannot pass it:
    - the jobs API shows that job's `runner_name` is the launched PPBF runner;
    - its conclusion is failure;
    - the marker never prints.
  - The REFUSED line is in the **Container Apps execution log**, not the GitHub job log: the Worker is killed before it uploads the step log. This assumes PID 1 is `run.sh`; confirm it at the pilot.
  - The execution itself may show "Succeeded": the listener reports the job failed, exits 0, and run.sh exits with it.

## How a launch works

The `launch` job reaches only the GitHub API, Azure Resource Manager and Key Vault, never the database, so it runs on GitHub's `ubuntu-latest` wherever GitHub places it.

1. It logs in to Azure with OIDC and reads the GitHub App key from the vault.
2. It trades an App JWT for an installation token limited to this repository and `administration: write`.
3. It registers one just-in-time runner with one random label (`ppbf-db-<run>-<attempt>-<16 hex>`) and reads the labels back. Any other custom label fails the launch.
4. It starts one execution with the image digest, cpu, memory and the JIT configuration. Azure replaces the job's whole template when an execution overrides anything, so all of it is sent, in a 0600 file deleted at once, never on a command line.
5. It waits up to 480 s for the runner to come online and logs how long that took.

**On failure:**
- Any failure after step 3, a thrown error included, removes the runner registration and stops the execution if one started.
- The work job is then skipped rather than queued for 24 hours.
- The token is revoked on every path.
- A run cancelled mid-wait skips that cleanup. The execution then ends at the job's 3600 s replica timeout, and the token expires within the hour.

**Secrets:** the key, JWT, token and JIT configuration are add-masked as soon as they exist and are never printed. The JIT configuration stays readable on the execution by Azure readers of the resource group until the runner uses it; `resources.sh check` lists them.

**Re-runs:** use "Re-run all jobs", never "Re-run failed jobs". A work job re-run alone waits for its attempt's single-use runner, which is gone. For `deploy-production` and `release-one-approval`, that wait happens after the production approval and holds `deploy-production-main`, which blocks deploys and production migrations until it is cancelled. Never re-run `release-one-approval`: its jobs refuse any attempt after the first. Dispatch it again.

## Switching a workflow over

1. After `resources.sh create` and `grant`, the App and the repository variables (above), dispatch `runner-guard-check` from main. It must fail as described under "Negative control".
2. **Pilot:** set repository variable `PPBF_AZURE_DB_RUNNER` to `true` and dispatch `session-token-cleanup` from main. Unset the variable to put it back on GitHub's runners.

A workflow that launches a runner takes only `workflow_dispatch` and `schedule`, never `pull_request` or `pull_request_target`; `azureRunnerLaunch.test.ts` fails if one does. Route to the runner only when `github.ref == 'refs/heads/main'`, because the guard refuses anything else.

## The release path (lane RUNNER-1)

Switched to the launch pattern, with the same `PPBF_AZURE_DB_RUNNER` switch:

| Workflow | Job | Runner |
|---|---|---|
| `deploy-staging.yml` | `schema-check`: the SHA gate and the staging schema check | Azure, from `launch-schema-check` |
| `deploy-staging.yml` | `build`: the Docker build, the push and the `staging-image-digest` artifact | always `ubuntu-latest` (Container Apps cannot run Docker) |
| `deploy-staging.yml` | `deploy-and-gate`: the deploy and the gate | Azure, from `launch-deploy-and-gate`, which starts after `build` |
| `deploy-production.yml` | `build-and-deploy` (`environment: production`) | Azure, from `launch`, which starts after `guard` |
| `apply-migrations.yml` | `apply` (`environment: <target>`) | Azure, from `launch`; a mistyped `confirm_target` starts no runner |

- No launch job declares an environment, so none adds an approval; each work job keeps the environment it had.
- The two `deploy-staging` job ids are new. Until the image carrying their `allowed-jobs.txt` lines is built and rolled, a staging deploy with the switch on is refused at `schema-check`, so nothing is built, pushed or deployed. Roll the image first, or unset the switch for that deploy.
- A runner lives at most `REPLICA_TIMEOUT_SECONDS` (3600 s) and waits through a production approval. Measured from the last 10 deploy-production runs before the switch, that wait was 1 to 8 minutes. If an approval waits longer than about 50 minutes, the job waits for a runner that is gone while the run holds the release's concurrency group: cancel it and dispatch again.
- `releaseRunnerRouting.test.ts` holds the layout, the route and the unchanged SHA, digest and environment lines.

## The other database jobs (lane RUNNER-1, PR b)

Switched to the launch pattern, with the same switch.

**PR b1:** the six jobs below. Each has `target` and `confirm_target` inputs and `environment: <target>`. Each launch is a copy of `cleanup-audit-test-records.yml`'s, whose route also needs `confirm_target` to equal `target`. A mistyped dispatch starts no runner, and the job's own first step refuses it on GitHub's runner.

**PR b2:** five more jobs of the same shape, and `check-database.yml:check`. `check-database` has a `target` input but no `confirm_target`, so its launch is a copy of `session-token-cleanup.yml`'s: the switch and `main` only.

**PR b3:** the last five that can move.
- `retention-cleanup` and `session-autoclose`: scheduled sweeps with no environment. Their launch is `session-token-cleanup.yml`'s, itself a scheduled sweep; a scheduled run's ref is `main`.
- `run-checks`: as `check-database`, plus `check`'s own job-level `if:` on the launch, so a `list-check` dispatch starts no runner. A `contested-overlap` dispatch also runs `check`, which refuses it as an unknown check (already so on main). With the switch on, that dispatch now starts a runner first. Narrowing both `if:`s is a follow-up.
- `seed-reference-data`: the launch waits for `seed-validate`, so a refused target, phrase or package starts no runner, and `seed` waits for both. The file's top level grants no `id-token`, so the launch carries `seed`'s own `permissions:` block. Its route also checks `confirm_target`.
- `release-one-approval`: the launch waits for `staging`, as `deploy-production.yml`'s waits for `guard`, and `production` waits for both. `staging` stays on GitHub's runner: it needs the three-job split before it can move (App Overwatch, Q2 A on #2562).

**Lane ALGO-LADDER-CALLER, PR 2:** `knowledge-ladder-save`, a nightly sweep written with the launch from the start, a copy of `session-autoclose.yml`'s. The allow-list is baked into the runner image, so with the switch on, the job is refused until the image is rebuilt and rolled.

**Lane LESSON, the loader:** `load-made-up-lesson-history`, run by hand, the test site only, with the launch of `go-back-check.yml`. It too is refused until the image is rebuilt and rolled.

| Workflow | Job | Launch copied from |
|---|---|---|
| `apply-library-rights.yml` | `apply` | `cleanup-audit-test-records.yml` |
| `approve-library-baseline.yml` | `approve` | `cleanup-audit-test-records.yml` |
| `backfill-chunk-embeddings.yml` | `backfill` | `cleanup-audit-test-records.yml` |
| `cleanup-intake-research-requirements.yml` | `cleanup` | `cleanup-audit-test-records.yml` |
| `cleanup-membership-orphans.yml` | `cleanup` | `cleanup-audit-test-records.yml` |
| `import-shadow-research.yml` | `import` | `cleanup-audit-test-records.yml` |
| `load-licensed-excerpts.yml` | `load` | `cleanup-audit-test-records.yml` |
| `move-policy-shelf.yml` | `move` | `cleanup-audit-test-records.yml` |
| `redact-intake-upload-audit.yml` | `redact` | `cleanup-audit-test-records.yml` |
| `repair-research-baseline.yml` | `repair` | `cleanup-audit-test-records.yml` |
| `rescope-library-baseline.yml` | `rescope` | `cleanup-audit-test-records.yml` |
| `check-database.yml` | `check` | `session-token-cleanup.yml` |
| `retention-cleanup.yml` | `sweep` | `session-token-cleanup.yml` |
| `session-autoclose.yml` | `sweep` | `session-token-cleanup.yml` |
| `knowledge-ladder-save.yml` | `sweep` | `session-autoclose.yml` |
| `load-made-up-lesson-history.yml` | `load` | `go-back-check.yml` |
| `run-checks.yml` | `check` | `session-token-cleanup.yml`, plus `if:` |
| `seed-reference-data.yml` | `seed` | `cleanup-audit-test-records.yml`, plus `needs: seed-validate` and `permissions:` |
| `release-one-approval.yml` | `production` | `deploy-production.yml` (`needs: staging`) |

- **Still on GitHub's runner:** `dbJobRunnerRouting.test.ts` lists them in HELD, with why. Only `backup.yml:dump` is left: it stays until a run log shows `sudo -n true` and the PostgreSQL apt repository working on the Azure runner. `release-one-approval.yml:staging` is not on the allow-list and is a follow-up (`docs/current/RUNNER1_PLAN_B.md`, Q2).
- **Approval waits and timeouts:** a runner starts before its job's environment approval, so a dispatch with `target: production` waits for reviewers on a runner that lives at most 3600 s from the start of its execution. That 3600 s covers the wait for the runner to come online (up to 480 s), the approval wait and the job itself. For a job to keep its full `timeout-minutes`, approve within about 52 minutes minus that timeout:
  - 15-minute jobs (`approve-library-baseline`, `cleanup-intake-research-requirements`, `cleanup-membership-orphans`, `move-policy-shelf`, `redact-intake-upload-audit`, `repair-research-baseline`, `rescope-library-baseline`, `check-database`): about 37 minutes;
  - `run-checks` (20 minutes): about 32 minutes;
  - 30-minute jobs (`apply-library-rights`, `import-shadow-research`, `load-licensed-excerpts`, `seed-reference-data`): about 22 minutes. `load-licensed-excerpts`' apply writes document by document, so a run cut off part way leaves a partial load: dry-run again for a new fingerprint;
  - `backfill-chunk-embeddings` and `release-one-approval:production` (60 minutes): a run that uses its full timeout can outlast its runner even with no approval wait. `release-one-approval:production` also queues in the `deploy-production-main` concurrency group, and that wait counts too. It is not transactional (`release-one-approval.yml`, "WHAT THIS DOES NOT DO"): a runner lost after its production migrations leaves production's schema ahead of the running app. Approve it promptly;
  - the scheduled sweeps declare no environment and wait for no approval.
  - Past that, the job can lose its runner mid-run, or wait for a runner that is gone. Cancel the run (which frees its concurrency group, where it has one) and dispatch again.
- **The test:** `dbJobRunnerRouting.test.ts` holds every allowed job's routing and every launch job's shape, secrets and route.
