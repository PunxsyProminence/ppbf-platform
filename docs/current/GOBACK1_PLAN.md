# GOBACK-1 plan: allow_rollback=YES must be able to go back (48-F1)

STATUS: PR a BUILT under "OVERWATCH: GO for PR a" (#2799, 2026-12-14). The
rest has its GO ("OVERWATCH: GO for the rest", #2799, 2026-12-14), in two
more PRs: PR b, the comparison of the two database trees, alone; PR c, the
workflow. The rulings of the first GO are in section 7, those of the second
in section 8. Section 8 overrides section 7 and everything above it where
they differ; section 7 overrides everything above it. PR a and PR b are
merged (PR b by method A); section 9 is PR c's plan after that, and
overrides section 8 where they differ. Its GO ("OVERWATCH:" on #2805,
2026-12-15) took answer A to questions 6 to 9: PR c is split in two. PR c1
(guard, release-one-approval refusing YES, go-back-check.yml, the tests) is
built on #2805; YES is still refused at the start of build-and-deploy until
PR c2.

Brief: section "GOBACK-1" of `docs/lane-briefs/WAVE9_2026-12-14.md` on branch
`overwatch/lane-briefs`, with "Every lane" (WAVE3), "Every lane, added"
(WAVE5) and the house rules of WAVE6. Read at origin/main `470ea387`.

This lane never starts a workflow, never signs in to Azure and never touches
staging or production. Every Azure fact below is either quoted from the brief
(App Overwatch's observation) or marked UNVERIFIED.

Labels: OBSERVED (read in code or measured, with the command), INFERRED,
UNVERIFIED.

---

## 1. The fault, confirmed at origin/main 470ea387

| Brief says | Found | Label |
|---|---|---|
| `deploy-production.yml:107` refuses a `confirm_sha` that is not `github.sha` | `:107` `if [ "$CONFIRM_SHA" != "${{ github.sha }}" ]` | OBSERVED |
| `:85` allows only main | `:85` `if [ "${{ github.ref }}" != "refs/heads/main" ]` | OBSERVED |
| The digest check needs the image to carry the commit's tag | `:277` `jq -e --arg sha "$CONFIRM_SHA" '(.tags // []) \| index($sha)'`. It compares with the INPUT, not with `github.sha`. So with YES and confirm_sha = an older commit Y, it already demands Y's tag. Once `:107` lets Y through, this step needs no change. | OBSERVED |
| `docs/AI_DELIVERY_PIPELINE.md:362` tells the operator to use the option | `:362` "Dispatch with `allow_rollback: YES` only when the rollback is deliberate." | OBSERVED |
| The rollback guard reads image and label from the app's own settings | `:326-329` and `:349-352`: `az containerapp show ... properties.template.containers[0]`. That the app's template is the newest version's is INFERRED (Azure's model), not checked here. | OBSERVED / INFERRED |
| The wait accepts Running with traffic 100 | `deploy-production.yml:886-889`, `deploy-staging.yml:641-644`, `release-one-approval.yml:462-465` and `:1301-1304`: `"Running 100"*) exit 0` | OBSERVED |
| `release-one-approval.yml` has the same rollback step and the YES input | input `:65`, step `:874`, held equal to deploy-production's by `releaseOneApprovalContract.test.ts:249` (`fromProduction('Refuse a Rollback Nobody Asked For', ...)`) | OBSERVED |

Also found:
- `deploy-production.yml` and `release-one-approval.yml` have no `run-name`
  (grep). Every successful deploy-production run's `display_title` is
  `deploy-production` (GitHub run list, read 2026-12-14).
- `release-one-approval.yml` has never succeeded: `total_count` 0 for
  `status=success` (GitHub run list, read 2026-12-14).
- `PPBF_RELEASE_SHA` is named only in the three release workflows,
  `run-checks.yml:383` (a comment), three tests and the delivery doc (grep over
  the whole tree, `node_modules` and `.git` left out). No app code reads it. So
  a staging label is read by nothing.

## 2. The split: two PRs, in this order

The brief sizes this at about 400 lines without tests and says to say so if it
needs more. My estimate for all of it is about 520, so two PRs. Each opens as
its own draft, from a fresh origin/main, after the one before merges.

**PR a, the serving version (about 170 lines outside tests).** Points 7 and 9,
and the staging label. It protects the go-back by hand that is App Overwatch's
way today, so it is worth having before PR b.
- One helper reads the version list and finds the version that is serving.
  Today's rollback guard uses it in place of the app's own settings.
- After a go-back, a normal release that still holds the commit gone back from
  is refused until a new input names that commit.
- `release-one-approval` refuses after a go-back, before it migrates, and
  points to `deploy-production`.
- `healthState Healthy` in the four waits.
- `PPBF_RELEASE_SHA` on staging.

**PR b, going back (about 350 lines outside tests).** Points 1 to 6 and 8, and
the docs.
- `allow_rollback=YES` takes an older commit that is on main, was released with
  success, and has its own image.
- `run-name` states the released commit.
- Before the approval, `guard` checks all it can and writes the summary.
- The schema check judges the older commit's migrations, with the reviewed
  file list.
- `release-one-approval` refuses YES.
- Five lines in the delivery doc, and the two header comments.

## 3. What each point of the brief gets

### Point 1: proof of "already ran in production"

**Source: GitHub's run history**, read in `guard`, before the approval. Azure's
version list proves a version was MADE, not that its run SUCCEEDED, and after a
replacement it cannot tell that a version failed (brief, point 7). So it cannot
prove "with success".

- The call: `gh api "repos/<repo>/actions/workflows/<file>/runs?status=success&event=workflow_dispatch&branch=main&per_page=100&page=N"`
  for `deploy-production.yml` and `release-one-approval.yml`. Pages are read
  one by one until `total_count` is reached, never with `--paginate` (it can
  stop after page 1).
- Measured here 2026-12-14: deploy-production has 226 successful runs, so 3
  pages; release-one-approval has 0.
- Which token: the job's own token, through `GH_TOKEN`. Whether a token
  without `actions: read` may read a public repository's run list is
  UNVERIFIED, and I cannot test it without starting a workflow. **Question 1.**
- "Could not ask" is a refusal: any non-2xx, a page that cannot be read, a
  count that does not match, or a page with no `workflow_runs` array stops the
  run. An empty answer is "not released", which is also a refusal.

### Point 2: the trap (a go-back run's head is not what it released)

**Ruled.** Take the commit the run put live, never the run's head.

- **Where it is read from now on:** a `run-name` on deploy-production that
  states it: `deploy-production: release <confirm_sha>`, with ` (go back)`
  added for YES. It is display text only, never shell, so a typed value cannot
  become a command. A run only succeeds when the guards have tied confirm_sha
  to the image tag, so the title of a successful run names a checked commit.
- **Runs from before this change** have the title `deploy-production`. For
  them the guard forced head = confirm_sha from commit `010b5975` (#15, merged
  2026-07-22) onward. It was moved into `env` by `f8391436` (#747) without a
  gap (`git log -S`, both strings). So such a run counts as releasing its
  `head_sha` only when `010b5975` is an ancestor of that `head_sha` (git, on
  the full history). Older runs, and any other title, are not counted.
- **release-one-approval runs** release their `head_sha`. Its guard forces
  confirm_sha = `github.sha` (`:134` and `:793`), and after PR b it refuses YES.
- Tests cover both: a new-form title whose head differs from the released
  commit counts the released commit and NOT the head; an old-form run counts
  its head only when it descends from `010b5975`.

### Point 3: the person approving sees what they approve

`guard` refuses everything it can without Azure, before the approval:
- the ref;
- the SHA shape (exactly 40 lowercase hex);
- YES with confirm_sha equal to main's newest (that is not a go-back);
- not on main (`git merge-base --is-ancestor Y github.sha`, with full history);
- never released (point 1);
- the schema file list (point 4);
- the shape of the new fault input (point 7).

`guard` then writes the run summary in plain words:
- "Going back from X to Y". X is the newest commit released according to
  GitHub's run history, and the summary says that is where it was read.
- "Y was last released by run N at <time>".
- The changes undone: `git log --first-parent --format='%h %s' Y..X`, with
  the count.
- The schema files listed as reviewed.
- Any fault commit named.

The serving version, the image and the go-back state come from Azure. Under
recommendation A of question 2 they are checked after the approval, before
anything is written, and they refuse if Azure differs from what the summary
said, for example after a go-back by hand. **Question 2** asks whether `guard`
may read Azure instead.

### Point 4: the schema check judges the older commit

**Ruled; the plan follows it.**
- `guard` compares `git diff --name-only Y <main's newest> -- infra/azure`
  with a new text input, `reviewed_schema_files`. The input reaches the shell
  through `env`. Names are separated by spaces or commas, and the comparison is
  of sorted sets.
  - Nothing differs and the input is empty: go on.
  - Something differs and the input lists exactly those files: go on, and the
    list is printed in the summary before the approval.
  - Every other case is a refusal that prints the differing names: an empty
    list, a wrong list, a list when nothing differs, or a list with YES off.
  - If either commit's file list cannot be read, the run stops.
- In `build-and-deploy`, a new step runs for YES only (`if:` on the input):
  - `git archive Y infra/azure .github/workflows/apply-migrations.yml` is
    unpacked into `$RUNNER_TEMP`.
  - It sets `PPBF_SCHEMA_SOURCE_DIR` for the next step, and
    `PPBF_SCHEMA_REVIEWED_FILES` only when the list is not empty.
  - It re-checks the list against the diff, because a step must not trust
    `guard` alone.
- `pilot-verify-schema.mjs` changes in two small ways:
  - With `PPBF_SCHEMA_SOURCE_DIR` set, it passes `{ infraDir, workflowPath }`
    from that tree to `migrationApplyOrder` (`migration-apply-order.mjs:198`
    already takes both). Unset, it behaves exactly as now.
  - With the reviewed list set, the objects those files touch are read with
    the existing `wholeStatementObjectsFrom` on main's newest copies of them:
    what they create, drop, redefine or comment. A difference is excused only
    for those objects, and only of the kinds the ruling covers.
- The text of the step "Verify Production Schema Matches This Commit" does not
  change, so a NO run runs the same lines.

**What still stops the run when the list is right (my recommendation; question
4).** A table, column, view, function or trigger that the older commit expects
and the database lacks always stops it. Covered by the list, and only for
objects a listed file touches:
- a missing constraint or index name. This repository widens a value list by
  dropping a constraint and adding it under a new name
  (`pilot-verify-schema.mjs:127-158`), so the older commit's name is gone. That
  is the brief's first example.
- a changed constraint definition, function body, comment, not-null or default.
- a "validated" flag.
- an object the older migrations dropped that is back.

No general switch: nothing turns the check off, and the list cannot reach
anything outside what the listed files touch.

**Measured: of the last 30 releases, 12 have no differing file.** Method: the
31 newest successful deploy-production runs (2026-10-23 to 2026-12-14). For
each run, going back from its commit to the release before it:
`git diff --name-only <before> <it> -- infra/azure`, on the full history
(unshallowed). 18 of 30 had 1 to 9 differing files. That measures going back
one release, when main's newest is the release gone back from.

### Point 5: which code runs

- The deploy step, its settings and the smoke checks stay main's newest, as
  ruled. Settings the older code does not read are ignored by it. Settings it
  needs that main has dropped stay on the app, because `--set-env-vars` cannot
  unset (`deploy-production.yml` comment above the deploy step).
- **No script of the older commit runs, with or without the production
  connection.** Only main's newest `pilot-verify-schema.mjs` and
  `pilot-check-shadow-job-queue.mjs` run. The older commit's SQL is read as
  text from a `git archive` extract. Nothing in it is executed.
- Smoke checks: they call `/api/pilot/auth/login` (400), `/api/pilot/auth/session`
  (200) and `/api/pilot/shadow/events` (401).
  - The three route files exist since 2026-07-13 and 07-15, and none of them
    changed between the oldest of the last 30 releases (`13a17485`) and main
    (`git log`, empty).
  - If an older version answers differently, the smoke step fails after the
    older image is live. The run is red with the older version serving, the
    same as the "deploy and gate are different things" note in the kernel.
    The summary says so.

### Point 6: release-one-approval

**Ruled.**
- Its first step, "Refuse A Re-Run, A Wrong Ref Or A Wrong Commit" in the
  staging job, also refuses `allow_rollback=YES` and points to
  `deploy-production`, before staging is touched. Its hash in
  `releaseOneApprovalContract.test.ts` changes, with the reason beside it.
- Its copy of "Refuse a Rollback Nobody Asked For" stays equal to
  deploy-production's. PR a adds one declared substitution: the fault input
  becomes an empty value, so a detected go-back always refuses there. It names
  `deploy-production`, before "Apply Production Migrations".
- Each new deploy-production step is either copied or listed in
  `OMITTED` / `REPLACED` with its reason:
  - the new guard steps go in `REPLACED`, because this workflow refuses YES
    and has no fault input;
  - the YES schema step goes in `OMITTED`, for the same reason.

### Point 7: after a go-back, the same fault must not go out by itself

**Ruled.** I take the **version list in Azure, with no stored mark**, as the
brief recommends:
- it sees a go-back by hand;
- it clears itself once a commit that contains Y is serving;
- nothing has to be cleared.

A mark written by the go-back run misses go-backs by hand and needs clearing.
GitHub's run list misses a Y that took traffic and then failed its smoke
checks.

**How it is read.** One `az containerapp revision list --all` (read only). A
new script reads it, pure and tested:
- **Serving** = the one version with a runningState that begins `Running`
  and healthState `Healthy`. More than one is a refusal: "read again in a few
  minutes". None is NOT a refusal (section 7, change 1): the newest version is
  compared with, as before.
- **Gone back** = a version made before the serving one whose label is a
  commit that strictly descends from the serving label (git, full history).
  Y = the newest such commit by creation time. Versions made after the serving
  one (failed newer attempts) are not a go-back.
- An unreadable list, unreadable JSON or an az error is a refusal.

**Today's guard is corrected here (the blind spot).** "Same image already
running" and the label compare use the serving version, not the app's
settings. For a normal release with one healthy serving version nothing else
changes.

**The new input `fixed_after_go_back`** (text, through `env`). With a go-back
detected and the incoming commit containing Y:
- refused unless the input is exactly Y's 40 characters;
- the input naming another commit, a short SHA, or anything when no go-back
  is detected, is refused;
- the input is printed in the summary before the approval (it is an input, so
  `guard` can).

The step and the summary say: "until the fault is fixed or taken out on main,
hold all releases."

**Answers to the cases the brief lists (each a test):**
- The newest version failed and an older one serves:
  - with Y as the failed one: no go-back, an ordinary release;
  - with the go-back copy of X as the failed one: Y serves, so the app did not
    go back;
  - with a first fix Z as the failed one after a go-back: X serves and Y is
    still before it, so Y must be named again.
- Y never started, and a clean copy of X was put over it by hand: it reads as
  gone back from Y. The message says "a version labelled Y was made before the
  one serving now; this list cannot tell whether Y ever served". It never says
  Y was live.
- Y released, never ready, nobody went back, and the next release is Y again
  or a fix on it: Y is newer than the serving X, so it is not a go-back. It is
  an ordinary retry.
- Back two releases at once (Y1, then Y2, both above the serving X): name the
  newest, Y2. It contains Y1.
- The list cannot be read: refused.
- Y's version was dropped (Azure keeps 100 inactive ones): the go-back is no
  longer seen and a release goes out as normal. The docs say so.
- A version with no label: ignored as a candidate. A serving version with no
  label keeps today's warning branch, unchanged.
- A go-back while already gone back: YES to W, an ancestor of X, cannot
  contain Y, so it is allowed. The same image applied again: the re-apply
  branch, as today.

**Tests:** the real step shell, with a stand-in `az` that prints recorded
version lists (the fields above, with labels), and a small real git repository
made in the test.

**Staging label:** `PPBF_RELEASE_SHA=<github.sha>` in deploy-staging's deploy
step, through `env`. The staging half of release-one-approval gets it by step
parity. That is the copy rule, not a second edit. Nothing reads it (section 1),
so App Overwatch can practise there, as agreed.

### Point 8: health checks come next (HEALTH-1)

PR b adds a read before the deploy, for YES only: the app's
`template.containers[0].probes`.
- No probes (what the workflows set today: grep finds none): go on.
- An httpGet probe whose path has a route file or a page in Y's tree
  (`git cat-file -e Y:apps/web/app<path>/route.ts`, or `page.tsx`; section 7,
  change 3), read from what this deploy will send as well as what the app has
  now: go on.
- An httpGet probe whose route file is not in Y's tree, or whose path the
  plan cannot map (a dynamic segment): refused. The message says the older
  version would never become ready.
- A tcp probe: go on.
- Unreadable: refused.

Whether production has probes set by hand is UNKNOWN from here.

### Point 9: the wait reads health

- All four waits query
  `[properties.runningState, properties.trafficWeight, properties.healthState]`
  and pass only on `Running 100 Healthy`. Any other answer, including an
  unreadable one, keeps waiting until the existing 5-minute limit.
- Real-shell test: Running and Healthy passes; Running and Unhealthy waits
  then fails; Running and None waits then fails; empty never passes.
- **What Azure gives for a version with no health check: UNVERIFIED.**
  Evidence that "Healthy" is what both apps read today:
  - production revision `--0000247` "100%, Healthy" (`OWNER_DECISIONS.md:973`);
  - staging, App Overwatch's observation in the brief.
  Whether either app has probes set is not known from here. **Question 5.**
- About 8 lines. It does not make PR a too big.

## 4. Done-when, mapped to tests

| Done when | Test (all run the real step shell with stand-ins for `az` and `gh`, and a small real git history) |
|---|---|
| 1 NO unchanged | For a matrix of inputs, each changed NO step gives the same exit code and messages as origin/main's text of that step. The schema step's text is byte-equal. |
| 2 YES refusals | never released; not on main; wrong image (the tag check); short, uppercase or 39-character SHA; run lookup failed (500, unreadable page, missing array, count mismatch); lookup empty. |
| 3 YES gets to the deploy | Every step from `guard` through "Refuse To Deploy While SHADOW Jobs Are Waiting" exits 0 for an earlier released commit with its own image. |
| 4 forward again | Main's newest after a go-back, NO, with the fault named: passes, and the guard prints no ROLLBACK (see question 3). |
| 5 docs | The five lines in `AI_DELIVERY_PIPELINE.md`, "Failure and rollback", replacing `:362`. |
| 6 fault named | The cases of point 7, by this workflow and by hand. |

Break-it proof for each refusal: remove the check and watch its test fail,
through `npm run mutation:prove`. Negative control: the new tests fail
against origin/main's workflow text.

## 5. Files

**PR a:**
- `.github/workflows/deploy-production.yml`
- `.github/workflows/release-one-approval.yml`
- `.github/workflows/deploy-staging.yml` (the label and the wait only)
- `scripts/release-serving-version.mjs` (new)
- `apps/web/src/server/pilot/releaseServingVersion.test.ts` (new)
- `deployPromotionContract.test.ts`, `releaseOneApprovalContract.test.ts`
  and `releaseRunnerRouting.test.ts` (hashes, each with its reason), under
  `apps/web/src/server/pilot/`

**PR b:**
- the two production workflows
- the same new script, extended
- `apps/web/scripts/pilot-verify-schema.mjs`
- its test `apps/web/src/server/pilot/schemaVerification*` (the non-pg one,
  or a new `pilotVerifySchemaSource.test.ts`)
- `releaseGoBack.test.ts` (new)
- the three contract tests above
- `docs/AI_DELIVERY_PIPELINE.md`
- this plan file

**Possibly, to be read when building:**
- `environmentInventory.workflow.test.ts` reads every deploy's variables.
  `PPBF_RELEASE_SHA` is already in its `DEPLOYMENT_ONLY` list, so I expect it
  to pass. If it needs a text change, I ask before touching it.
- `releaseConcurrencyContract`, `deploymentCommentParity` and
  `dbJobRunnerRouting` are run unchanged.

No other open PR touches any of these files (checked against every open PR's
file list, 2026-12-14).

No migration. No new secret. No new environment. No change to who approves.
The one possible new permission is question 1.

## 6. Questions

QUESTION FOR App Overwatch 1: may `guard` get `actions: read`, to read the run history with its own token?
- A (recommended): job-level `permissions: { contents: read, actions: read }` on `guard` only. Read only. No other job changes.
- B: no new permission; the job token as it is. Whether that token may read a public repository's run list is UNVERIFIED. A practice run on your side would settle it, and if it is refused, every YES run is refused (fail closed).
- C: calls with no sign-in. They are limited per address, and runners share addresses, so a YES run could be refused for no reason of its own.

QUESTION FOR App Overwatch 2: may `guard` read Azure, so the serving version and the image are checked before the approval?
- A (recommended): no. `guard` stays git and GitHub only. The Azure checks run in `build-and-deploy` after the approval and before anything is written. They refuse when Azure differs from the summary, for example after a go-back by hand. No Azure session is added to a job without the approval.
- B: `guard` logs in to Azure the way `launch` does: the ref credential, no environment, reads only. Everything is refused before the approval, but a job with no approval holds a session with the identity's full rights.

QUESTION FOR App Overwatch 3: done-when 4 and ruling 7, read together.
- A (recommended): if production went back to 794bd80b FROM c9b102a5, releasing c9b102a5 again (main's newest) is refused until `fixed_after_go_back` names c9b102a5. Done-when 4 is met with it named: the release is normal, and the guard does not call it a rollback.
- B: done-when 4 means a go-back where the fault commit is not in the new release. On main that cannot happen, because every later main commit contains it.

QUESTION FOR App Overwatch 4: which missing objects always stop a go-back when the reviewed list is right?
- A (recommended): table, column, view, function and trigger always stop. A missing constraint or index name, and every changed definition, are excused only when a listed file touches that object. The value-list widening renames a constraint, so without this the brief's own first example would always stop.
- B: your recommendation as written: table, column, view and function stop; everything else is covered by the list, touched or not.

QUESTION FOR App Overwatch 5: may the waits require `Healthy` on today's evidence?
- A (recommended): yes. Both apps read Healthy now (production `--0000247`, `OWNER_DECISIONS.md:973`; staging, your observation). Before you merge PR a, a read-only look at `properties.template.containers[0].probes` and at a no-probe version's `healthState` on staging would settle it.
- B: hold point 9 for HEALTH-1.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (rollback, allow_rollback, PPBF_RELEASE_SHA, healthState), `docs/current/CLOUD_LANE_RULES.md`, `AGENT_KERNEL.md`, the WAVE3, WAVE5, WAVE6 and WAVE9 briefs, `docs/AI_DELIVERY_PIPELINE.md`, and the comments of this PR (none yet).

## 7. Rulings and changes of "OVERWATCH: GO for PR a" (#2799, 2026-12-14)

App Overwatch read the live version list (read only, 2026-12-14): 101
versions, all labelled, each label the same as or later than the one before
it, exactly one Running and Healthy, 100 Stopped. So the go-back test raises no
false alarm today. A stopped version reads Healthy, so both fields are read.

**Answers to the questions:**
1. A: `actions: read`, on `guard` only (PR b).
2. A: `guard` stays out of Azure. "Refuse if Azure differs from the summary"
   is replaced by change 2.
3. A.
4. A, with one change: a missing unique constraint, primary key, exclusion
   constraint or unique index always stops, listed file or not, because the
   older code's `on conflict` fails without it. A missing check constraint or
   plain index may be covered by the list (PR b).
5. A: require Healthy. App Overwatch settled it on staging and production:
   `probes` is empty, and both read Running and Healthy.

**Changes:**
1. **No version Healthy.** A version reads unhealthy as soon as one copy fails
   its readiness check.
   - YES: not a refusal. The run says which states it read and goes on (PR b).
   - NO: compare with the newest version's label, as before, so a repair can
     go out. The go-back test still applies. **PR a: built.**
   - A state that begins `Running` (Azure's spelling of "running at its largest
     size" was not seen) with Healthy counts as serving. Degraded does not.
   - Two healthy at once, or an unreadable list: refused, showing the states
     read. **PR a: built.**
2. **The release before went live and then failed its smoke checks** (PR b).
   - `guard` also reads runs whose deploy step ran but did not succeed, and
     says "run N put Y in and then failed".
   - X is the commit of the last such run, not the newest commit.
   - After the approval, a difference in what was live before is a warning.
     The refusal there is only for a target not older than what serves.
3. **Point 8 accepts `page.tsx` too** (HEALTH-1's address is `/login`, a
   page), and it checks what this deploy will send (PR b).
4. **The same release again makes no new version** (App Overwatch on
   staging). **PR a: built.**
   - `PPBF_RELEASE_RUN=<run id>-<run attempt>` is set by all four deploy steps.
   - The four waits first check that the newest version carries this run's
     value, then read its state.
   - It is in `DEPLOYMENT_ONLY` of `environmentInventory.workflow.test.ts`.
5. Azure is asked only for name, time, state, health, image and the one label.
   The whole answer is never printed or saved. **PR a: built** (one list query,
   six fields; the waits read single fields).
6. YES is refused on a re-run, and when `github.sha` is no longer main's
   newest (PR b).
7. The SHADOW queue step stays for YES. The refusal and the docs say what
   comes next: wait for the worker; if the jobs are stuck, tell App Overwatch.
   The docs name `az containerapp revision copy` as the emergency way (PR b).
8. The summary says in one line what the run does NOT check: data loaded
   since the older release, protections the older version lacks, and
   recordings on tablets not sent yet (PR b).
9. The reviewed-files text says what to look for: a new required column
   without a default, a narrowed value list, a changed unique key, a new
   trigger, a withdrawn right, anything dropped or renamed (PR b).
10. The run title is read by one strict pattern: the whole line, 40 lowercase
    hex. Anything else counts as not released (PR b).

**Done-when 1 (NO unchanged) has these named exceptions in PR a:**
- the serving version;
- the refusal after a go-back;
- health in the wait;
- the run setting.

### PR a as built

- `scripts/release-serving-version.mjs` (new). It reads the six-field version
  list on stdin and prints the reference version and the commit gone back
  from. It runs git only, with argument lists.
- **"Refuse a Rollback Nobody Asked For"**, in both workflows, byte-equal but
  for the input:
  - One `az containerapp revision list --all` with a six-field `--query`, plus
    `latestRevisionName`.
  - The reference version's image and label replace the app settings.
  - The go-back refusal, and a new `deploy-production` input
    `fixed_after_go_back`.
  - The newest version still counts. When an older version serves, a release
    that is a strict ancestor of the newest version's commit is refused, as
    before, unless `allow_rollback=YES`. This keeps the old guard's refusal
    of a stale dispatch while a newer release is still starting.
  - A field in the version list that holds a line break is a refusal.
  - A newest version (`latestRevisionName`) that is not in the list is a
    refusal, whether or not a version serves. The list and the name are two
    reads, and a version made between them must not skip the check above
    without a word (App Overwatch's read of `c6e62d50`).
  - In `release-one-approval`, the input is the empty string, so a detected
    go-back always refuses there, before "Apply Production Migrations", and
    names `deploy-production`.
- **The four waits:** this run's `PPBF_RELEASE_RUN` first, then
  `Running 100 Healthy`.
- **The four deploy steps:** `PPBF_RELEASE_RUN`. Both staging deploy steps
  also get `PPBF_RELEASE_SHA` from `github.sha`.

**The test shell.** None of these workflows sets `shell:` or `defaults:`,
so GitHub runs each step with `bash -e`, without pipefail. The guard sets
pipefail itself; the waits do not, so a failed `az` inside a wait's loop is
an empty answer and the loop goes on. The tests run every step under
`bash -e`, and one case per wait has `az` fail once and then answer
`Running 100 Healthy` (App Overwatch's correction on `c6e62d50`).

### Limits found in review, left as they are

Two fresh-context reviewers read PR a. These are the findings not fixed in
code, each with its reason. None loosens what origin/main refuses.

- **A go-back made by re-activating an old version, not by a copy, is not
  seen.** The reader looks only at versions made before the serving one. If X
  is re-activated and Y deactivated, Y counts as made later, so no go-back is
  read and a NO release containing Y is compared with X only. Confirmed by
  running the reader. The old guard did not see this either. The newest
  version check above still refuses a release older than Y, but not one that
  contains Y. Way to go back: by copy (PR b's runbook), not by re-activation.
- **The reader counts any state that starts with "Running"; the waits want
  `Running 100 Healthy`.** If a "running at its largest size" state appears,
  the guard counts it as serving but the wait times out after the new image
  is live. That spelling was never seen (UNVERIFIED), and the old wait had
  the same gap. App Overwatch read the logs of the last four production and
  the last four staging releases: each read `Activating 100` two to four
  times, then `Running 100`, and no other spelling. So traffic 100 says
  nothing on its own, and the waits stay as they are.
- **Two versions Running and Healthy at once is a refusal.** Just after a
  release, the old version may still read so at 0% traffic, so a dispatch made
  then is refused with "read again". This fails safe and follows ruling 1.
  Not seen live.
- **None serving falls back to the newest version, as before.** That can
  raise a GONE BACK when it is not one (safe), and with scale to zero
  (`minReplicas: 0` in the template, `container-app.bicep:166`) it brings back the old blind spot. Overwatch's live read
  saw one version Running and Healthy.
- **A version made in the same millisecond as the serving one is skipped**
  in the go-back search. Confirmed by running the reader. Unlikely with Azure
  timestamps.
- **A go-back copy that is newest but not yet serving is not a go-back.**
  (Fresh review of `5b7d5328..34dd6903`.) With c5 serving and a copy of c3
  newest and still starting, a release of c5 or a later commit passes. main
  passes it too: it compares with the newest version's settings (the c3
  copy), and c5 is not an ancestor of c3. Production runs share one
  concurrency group (`deploy-production.yml:73`), so a copy still starting
  when another run reads the list is a go-back whose run has ended without
  it serving: the case "the newest version failed and an older one serves".
- **The same review's fourth point** (c3 serves, a newer c4 stopped) is the
  re-activation limit above.
- **Traffic weight is not read** in the serving test. The app is in single
  version mode in the template (`infra/modules/container-app.bicep:35`; the
  live setting was not read here), and Overwatch's read saw one serving
  version. Multiple-version mode is not handled.

## 8. "OVERWATCH: GO for the rest" (#2799, 2026-12-14)

The review lane checked the plan against outside sources; App Overwatch and
this lane checked their points in the code at `470ea387`. This section
replaces the plan and section 7 where they differ.

**PR a, in addition to section 7:** this section, and one sentence in
`docs/AI_DELIVERY_PIPELINE.md` (the rollback paragraph): `allow_rollback: YES`
cannot take an older commit yet, see GOBACK-1. Nothing more in that doc before
PR c.

**What was "PR b" in sections 2 and 7 is now two PRs, b and c.** YES stays
refused until PR c is in. Both are HIGH: two fresh reviewers each, every
refusal with its break-it proof, READY as usual. About 400 lines outside tests
each; a PR that needs more says so.

### PR b: the comparison of the two database trees, alone

A script with tests. No workflow changes. It opens from fresh main once PR a
has posted READY; it needs nothing from PR a and shares no file with it.

Why: today's reader cannot carry the rule "a missing unique or primary key
always stops" (answer 4 of section 7). From CREATE TABLE it takes only the
table's name (`pilot-verify-schema.mjs:103`, `:382`), indexes by name only
(`:386`), and keys by their quoted words (`:295-311`).

1. It reads Y's `infra/azure` and main's as text, each in its own apply
   order, and compares **where each tree ends up**, not single statements.
   A key written in a table and dropped by a later file of the same tree is
   gone in that tree. DO blocks are read too.
2. **These always stop, and no file list can excuse them:**
   - a column, primary key, unique key, exclusion constraint or unique index
     that Y ends with and main dropped, renamed, or changed under the same
     name (columns, expressions, the WHERE part);
   - a column main has and Y has not, on a table Y has, that ends required
     with no default, also when it was added empty and made required later.
3. Keys without a name get the name Postgres gives them. A statement in this
   area the script cannot read is a stop that prints it, never a skip.
4. Each stop says in words: the table, the rule, and the file that changed it.
5. **Tests:**
   - the real pair: `411333a2` writes
     `pilot_calibration_sets_one_per_annotator_uq` inside CREATE TABLE, and
     `1a6b2284` drops it;
   - the two index names that had two definitions:
     `pilot_drill_library_one_active_name` and `pilot_drills_one_name_per_org`;
   - one each for a renamed column, an unnamed key, a required column added in
     two steps, and two trees that are the same.
6. **Proof in the description:** a replay over the last 40 production
   releases, each going back one, with the command, listing every stop with
   its reason. The review lane saw none of these in that range. Any stop found
   is posted as "QUESTION FOR App Overwatch" before READY.
7. `pilot-verify-schema.mjs` stays as it is. NO releases read exactly as
   today.

### PR c: the workflow

After PR a and PR b are merged. Points 1 to 6 and 8 and section 7, with these
changes:

1. **Run titles (replaces change 10 of section 7).** Three whole-line forms
   count, with a test each:
   - `deploy-production`, and then the old-run rule: its head counts when it
     descends from `010b5975`;
   - `deploy-production: release <40 hex>`;
   - the same with ` (go back)`.
   All 178 successful runs on main carry the first form today (App Overwatch's
   count); change 10 as written would have refused every one of them.
   Anything else is not released.
2. **The image, not only the commit.** A second staging build moves the tag.
   For YES, when the version list has versions labelled Y:
   - the typed digest must be the image of one of them, and, where that
     version carries `PPBF_RELEASE_RUN`, of a run that succeeded; then the ACR
     tag is not asked. A copy made by hand carries Y's run number too; that is
     fine.
   - Two different images labelled Y and no run number to tell them apart:
     the digest is accepted only if it is one of the two, and both are printed
     in the summary.
   - No version labelled Y: the tag check as today, and the summary says so.
3. **X is the last run whose wait step passed.**
   - Wait passed, then a later step failed: "run N put X live and then failed
     its checks".
   - Deploy ran and the wait failed: "run N tried to put X in; whether it
     served is not known". That run's commit is not X.
4. **PR b's script runs for YES**, before the existing check on Y's tree.
   - What a person may sign for by naming the file: check constraints, plain
     indexes, function bodies, comments, defaults, not-null, "validated".
   - A missing table, column, view, function or trigger stops, as planned.
   - A stop names the way by hand, with a person reading the files.
5. **"Validate Production AI Configuration" for YES:**
   - An empty or wrong address still refuses. A new version picks the
     setting up, and people's chat would go to an address nobody approved.
   - An empty or wrong API version or name is a warning in the summary:
     "SHADOW may not answer after this".
   - NO as today.
6. **The summary also says:**
   - how many releases back Y is, and that only the release just before has
     already run on this database;
   - "main's settings stay: if a setting is the fault, going back does not
     help";
   - each new trigger, new unique rule and narrowed list, on a table Y has,
     from the differing files.
7. **No run found and Y older than 90 days:** "GitHub keeps runs for 90 days,
   so this cannot tell whether it was released", and the way by hand. Still a
   refusal.
8. The delivery doc changes here, and the sentence added in PR a goes.


## 9. PR c, after method A and the ruling on the read-only mode

PR b was rebuilt by method A ("OVERWATCH: GO for PR b again, by a new method:
A", 7722212429 on #2800) and merged as `0c55d9a0`
(`apps/web/scripts/schema-catalog-compare.mjs`). App Overwatch then ruled the
read-only mode in (7722609186 on #2801). This section says what that changes
in PR c and asks what is not yet ruled. Section 8's PR c list stands where
this section does not change it. Facts read at origin/main `0c55d9a0`.

### What PR c gains from the two rulings

**In `guard`, for YES only, before the approval** (`guard` runs on
`ubuntu-latest`, `deploy-production.yml:86`, and gets `actions: read`, answer 1
of section 7):
- A Postgres 16 service container. The engine comes from the caller (method
  A, condition 1). `guard` holds no secret and no Azure session, so a
  migration file of either tree runs with nothing to reach.
- `npm ci`, then `node apps/web/scripts/schema-catalog-compare.mjs --pg
  <the service> --older Y --newer <github.sha> --save-older <file> --json`.
  A stop refuses the run, names the table, the rule and the file, and names
  the way by hand with a person reading the files (section 8, PR c point 4).
  Exit 2 (refused) refuses the run too.
- The summary prints the compare's summary lines: each new trigger, new or
  changed check rule and foreign key, and narrowed enum on a table Y has
  (section 8, PR c point 6).
- Y's catalog file: its SHA-256 goes in the run summary the approver reads
  and in a job output, and the file is uploaded as an artifact with a
  one-day retention, named `go-back-catalog-<run id>-<run attempt>`
  (7722609186 point 3). `actions/upload-artifact@v7` is already used by three
  workflows (`deploy-staging.yml:265`); it needs no new permission.

**In `build-and-deploy`, for YES only, after the approval and before anything
is written:**
- Download the artifact by that exact name from this run, compute its
  SHA-256 and refuse if it is not `guard`'s output (7722609186 point 3).
- `node apps/web/scripts/schema-catalog-compare.mjs --check <file> --db
  "$CONN"`, with the connection string the schema step already reads
  (`deploy-production.yml:229-233`). Read only by construction (PR b). A stop
  says: "production differs from the migration files (drift); tell App
  Overwatch; the way by hand stays". No switch turns it off (7722609186
  point 4).
- The step "Verify Production Schema Matches This Commit" stays, text and
  script unchanged, for NO and YES (7722609186 point 6). With YES it checks
  that production holds what main's newest expects, which a go-back does not
  undo.

### What this replaces in section 3, point 4

The changes to `pilot-verify-schema.mjs` planned there (`PPBF_SCHEMA_SOURCE_DIR`
and the list excusing definitions) are dropped: the compare judges Y's tree,
and the script stays as it is. The reviewed list stays as ruled in the brief:
`guard` compares `git diff --name-only Y <github.sha> -- infra/azure` with
`reviewed_schema_files`, exactly, sorted; any other case refuses and prints
the names. What a person signs for by listing the files is what the compare
puts in its summary (section 8, PR c point 4).

### Questions

QUESTION FOR App Overwatch 6: the compare does not read functions, and reads triggers only for the summary. Section 8, PR c point 4 says a missing function or trigger stops.
- A (recommended): PR c adds to `schema-catalog-compare.mjs` a function Y has (schema, name and argument types) that main lacks, and a trigger Y has on a table Y has that main lacks, as stops; a changed body or definition stays in the summary. About 25 lines and their tests, with break-it proofs. `pilot-verify-schema.mjs` stays as it is.
- B: keep section 3, point 4: `pilot-verify-schema.mjs` reads Y's tree for YES, which sees functions and triggers by name. This changes that script, against 7722609186 point 6 as I read it.

QUESTION FOR App Overwatch 7: the service container's image.
- A (recommended): `postgres:16` pinned by digest, with a test that the workflow names major 16 and a digest. A minor version other than production's may print a definition differently; in `--check` that is a false stop, which fails safe and is listed by the staging dry run (7722609186 point 5).
- B: `postgres:16` by tag, which moves with each minor release.

QUESTION FOR App Overwatch 8: the staging dry run (7722609186 point 5) needs a workflow that runs the compare and the check against staging. `deploy-production.yml` reaches only production, and the brief lets PR c touch `deploy-staging.yml` for the label and the wait only.
- A (recommended): a new dispatch-only workflow, `go-back-check.yml`, for staging only: the `guard` half (service container, compare, catalog file) and the read-only `--check` against staging's database, reading the connection string as `apply-migrations.yml` does for staging. It deploys nothing. It is a new file, so it needs your word; no new secret or environment (the `staging` environment and its credential exist for `apply-migrations.yml`). You run it; this lane does not.
- B: an input on `deploy-staging.yml` that runs the same and stops before deploying.
- C: you name another way.

QUESTION FOR App Overwatch 9: size. Section 2 put the old "PR b" at about 350 lines outside tests. Section 8 added run titles, the image check by the version list, "X is the last wait that passed", the AI configuration rule, more summary and the 90 days. Method A adds the service container, the catalog file, its hash and the check. My estimate is about 650 lines outside tests, so:
- A (recommended): two PRs. PR c1: everything in `guard` (refusals, run titles, the summary, the compare, the catalog file and its hash), `release-one-approval` refusing YES, and the tests. YES is still refused at the start of `build-and-deploy`, so nothing a run can do changes. PR c2: `build-and-deploy` (the hash, `--check`, the image by the version list, the AI configuration, the probes, the go-back path of the rollback guard), the docs, and YES let through. Each about 300 to 350 lines, each with two fresh reviewers and the review lane.
- B: one PR c of about 650 lines, saying so.

Checked, not answered in: comments 7718041421 (#2799), 7722212429 (#2800), 7722592526 and 7722609186 (#2801); sections 1 to 8 of this file; the GOBACK-1 brief (WAVE9).
