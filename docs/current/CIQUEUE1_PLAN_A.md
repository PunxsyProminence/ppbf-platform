# CIQUEUE-1 PR a plan: skip the heavy jobs on a main commit already replaced

Lane CIQUEUE-1, started by App Overwatch on 2026-12-12. Plan only: nothing
below is built until a comment starting "OVERWATCH: GO" is on this PR.
Everything here was read at origin/main `97bbd49` on 2026-12-12.

## What is there now (OBSERVED at origin/main)

| # | Finding | Where | Confirmed? |
|---|---|---|---|
| F1 | Every push to main gets its own full run that nothing can evict. The concurrency group is keyed by `github.sha` on pushes and `cancel-in-progress` is false for them. That keeps the protection added after #716 and #718: their cancelled runs hid a red main. | `.github/workflows/ci.yml:13-35` | Confirmed |
| F2 | Nothing in a main push run asks whether a newer main commit already exists. `static`, `unit`, `pg` (8 shards) and `e2e` are gated only on classify's flags. | `ci.yml:578-581`, `:620-623`, `:674-683`, `:710-712` | Confirmed |
| F3 | A main push run is classified from its own diff only: `github.event.before`..`github.sha`. | `ci.yml:417-418`, `:461-463`, `:500` | Confirmed. This matters for the fix: if a skipped commit touched migrations and the newest commit is docs-only, the newest run would never run pg on that code. The fix has to widen the newest run's diff to cover every commit it carries. |
| F4 | `validate` is green only when every needed part passed. It does not know about superseded runs: a run where every heavy job was skipped and the flags say docs-only would read GREEN. | `scripts/ci-validate-gate.mjs:36-43`, `:86-98` | Confirmed |
| F5 | The gate ignores every classify output that is not `docs_only`, `migrations` or `*_e2e`. A new `superseded_by` output would be dropped silently unless the gate is taught about it. | `scripts/ci-validate-gate.mjs:65` | Confirmed |
| F6 | `classify` has only the workflow-level token permission, `contents: read`, so it cannot read other runs today. | `ci.yml:10-11` | Confirmed |

What a full run costs, measured with `gh api .../actions/runs/<id>/jobs` on
2026-12-12 for 12 recent push runs on main (48855050621 to 48929326353):

- A full run is 12 or 13 jobs and costs 138 to 169 runner-minutes. Each job is
  timed from start to completion.
- By job, as the mean job time with the setup part in brackets (checkout,
  setup-node and `npm ci`, up to the first real step):
  - `classify`: 0.2 min
  - `static`: 6.4 min (setup 1.1)
  - `unit`: 23.3 min (setup 1.1)
  - each `pg` shard: 15.7 min (setup 1.1, suite 14.5)
  - `e2e`: 3.1 min
  - `validate`: 0.2 min
- The jobs in these runs waited 59 to 77 min on average from creation to start.

At about 20 jobs at once (the brief's measurement), 22 full runs come to
about 22 × 155 ≈ 3,400 runner-minutes, which is about 170 min of the whole
pool. That matches PRs waiting hours. With this fix, a burst of 22 costs one
full run plus 21 runs of `classify` and `validate`, about 0.4 runner-minutes
each.

## The fix, per finding

**F1: kept as it is.** The `concurrency:` block, lines 13-35, is not
touched. Every main commit still gets its own run, nothing is cancelled, and
no step uses a cancel API. The token gets no `actions: write`.

**F2: the superseded check.** A new first step in `classify`, `id: supersede`,
runs only when `github.event_name == 'push' && github.ref == 'refs/heads/main'`.
Pull requests and `workflow_dispatch` never run it, so its outputs are empty
there and they behave exactly as today. It runs once, at the start of the
job. It calls `node scripts/ci-validate-gate.mjs supersede`, which:

1. Reads main's head live with `git ls-remote origin refs/heads/main`, up to
   3 tries.
2. If the head equals `github.sha`, this is the newest commit and gets a full
   run. Its range is set by the walk under F3.
3. If the head is a different commit, it fetches that commit and checks
   `git merge-base --is-ancestor github.sha head`. If this commit is an
   ancestor, it sets `superseded_by=<head sha>`, and `static`, `unit`, `pg`
   and `e2e` are skipped through their `if:` (each gains
   `&& needs.classify.outputs.superseded_by == ''`).
4. **If the head cannot be read**, or the fetch fails, or this commit is not
   an ancestor of the head: it runs everything. The step sets the diff base to
   the repository's root commit, so the classifier sees the whole tree.
   Checked: `node scripts/ci-classify-paths.mjs` over `git ls-files` turns on
   `migrations` and all seven `*_e2e` flags, with `docs_only=false`.

The cheap gates in `classify` all still run on a superseded commit: package
integrity, owner-decision ids and index, capability status, and the
classifier self-test.

**F3: the newest run covers every commit it carries.** For a full run on
main, the step walks the first-parent ancestors of `github.sha`, at most 100.
It stops at the first ancestor P whose own push run of ci.yml has a `static`
job that is queued, in progress, succeeded or failed: that commit's own run
tests its range. It reads this with `GET /repos/{repo}/actions/workflows/ci.yml/runs?head_sha=P&event=push`
and then that run's jobs. It outputs:

- `range_base=P`, which the classify step uses as `BASE_SHA` in place of
  `github.event.before`. The classify step's shell is not changed, so
  `ciClassifierScopeContract.test.ts` still lifts it unchanged.
- `carried=<the commits between P and github.sha>`: the commits this run
  tests that were not, or may not be, tested on their own.

Any API error, or no stopping ancestor within 100, sets the root as the base,
which runs everything. Every uncertain case widens the diff and never narrows
it:

- An ancestor whose run has not classified yet is walked past, so it is
  included.
- A docs-only or cancelled ancestor is walked past.
- An ancestor whose classify finished but whose `static` job does not exist
  yet is walked past.

PR runs cannot stop the walk, because only `event=push` runs of ci.yml are
read. The job header gets `permissions: { contents: read, actions: read }`.
This is a read-only token scope; no app role or gate changes.

**F4 and F5: a skipped run is never validated.** The gate learns a
`superseded_by` output, which is required in classify's outputs so that
missing wiring is red:

- **Empty** (every PR, dispatch, and newest main run): judged exactly as
  today.
- **A 40-hex sha**: the run is RED whatever the parts did. It prints
  `NOT VALIDATED: superseded; main head <sha> carries the test for this commit`
  and ends with `validate: RED`. A superseded commit therefore shows a red
  `validate`, never a green or skipped one.
- **Anything else**: RED, as a malformed output.

The reason for red: a cancelled run is not allowed, and a skipped required
check reads as passing (`ci-validate-gate.mjs:12-16`). Red is the one result
that cannot be mistaken for "tested". Classify's job summary says the same,
with the sha.

**A red newest run points back.** When `carried` is not empty, the gate
prints the line `CARRIED (not tested on their own): <sha> <sha> ...` on both
green and red runs, and classify's summary lists the same commits. If the
newest run is red, the commits in that list are the ones to suspect alongside
the newest commit.

## Every reader of a main run's result

Search scope: `.github/`, `scripts/`, `apps/web/scripts/`, and the docs
listed below. I grepped for `check-runs`, `/statuses`, `check-suites`,
`workflow_run`, `gh run`, `gh api` and `actions/runs`. Outside ci.yml the
only hits were `build-runner-image.yml:66` (runner release tag) and
`scripts/check-contested-overlap.mjs:200,209` (open PRs and their files).
Neither reads a CI result.

| Reader | What it reads | After this change |
|---|---|---|
| Branch protection: the required `validate` and `declaration` checks (`AGENT_KERNEL.md:150-151`) | PR checks | PR runs are unchanged: the supersede step never runs on `pull_request`. |
| Overwatch's merge, and lanes waiting on `validate` | PR checks | Unchanged, as above. |
| `docs/AI_DELIVERY_PIPELINE.md:30` (`CI_VERIFIED`: required checks passed for the exact SHA) and `:44` ("Confirm the required CI result is green") | the release operator reads `validate` on the candidate SHA | A superseded commit's `validate` is red, so it cannot be `CI_VERIFIED`. A release takes main's head (`release-one-approval.yml:58`, "SHA at main's head"), and the head always gets a full run. A real success on its own commit is still required. |
| `deploy-staging.yml`, `deploy-production.yml`, `release-one-approval.yml` | none: `workflow_dispatch` only. Their SHA gates compare the input to the checkout (for example `deploy-production.yml:90-108`) | No change. They never read ci.yml. The operator's check under `AI_DELIVERY_PIPELINE.md:44` is what does. |
| `merged-main-e2e.yml`, `pre-release-migrations.yml` | their own runs (dispatch and schedule) | No change. They do not read ci.yml. |
| `package-integrity.yml` | its own run on every push | No change. It still runs on every main commit. |

Docs: a search of `docs/` (outside `docs/archive/`) for `ci.yml` found no
document that describes CI. The hits are a passing mention in
`docs/capabilities/README.md:48`, `OWNER_DECISIONS.md` (history), and a
dated audit. `docs/AI_DELIVERY_PIPELINE.md` is the one doc whose rule reads a
main result, so I add one sentence under `CI_VERIFIED`: a commit whose
`validate` says superseded is not CI-verified; take the head, or wait for its
run.

## Would fewer pg shards finish the whole queue sooner? (answer only, not built)

**No, not by a useful amount.** Measured on 8 recent full runs (48855050621,
48865796498, 48867679495, 48871835912, 48928022962, 48928137196,
48928262348, 48928517081):

- The 8 pg shards spend 102 to 123 runner-minutes on suites per run, and 8.1
  to 9.7 runner-minutes on setup (1.1 min per job).
- The slowest shard ran 18.2 to 23.5 min.

With 4 shards, the suite minutes stay the same and setup falls by about
4.5 runner-minutes per run. That is about 3% of a 138 to 169 runner-minute
run, so a queue bounded by the job cap would finish at best about 3% sooner.

The cost: the slowest shard would be about 40 min against `timeout-minutes:
45` (`ci.yml:678`). The 2026-12-02 note at `ci.yml:660-668` records 4-shard
legs already reaching 28m48s and being cancelled at the then 30-min limit,
with fewer suites than now.

This lane's skip removes about 21 of 22 full runs after a burst, which is a
far larger lever.

## File allowlist (exact)

- `.github/workflows/ci.yml`
- `scripts/ci-validate-gate.mjs`
- `apps/web/src/server/pilot/ciValidateGate.test.ts` (its tests)
- `docs/AI_DELIVERY_PIPELINE.md` (the one sentence above)
- `docs/current/CIQUEUE1_PLAN_A.md` (this plan)

`scripts/ci-classify-paths.mjs` is not touched. The supersede logic lives in
`ci-validate-gate.mjs` as a second mode, so it stays inside the brief's
allowlist. A check over the files of all open PRs on 2026-12-12 found no
open PR holding any of these files.

## Named test

From `apps/web`:

```
npx jest --runInBand src/server/pilot/ciValidateGate.test.ts src/server/pilot/ciClassifierScopeContract.test.ts
```

New cases in `ciValidateGate.test.ts`:

- **Gate:** red with the NOT VALIDATED line when `superseded_by` is a sha,
  whatever the part results; red when it is malformed or missing; green and
  unchanged when it is empty; `CARRIED` is printed on a green run.
- **Supersede mode, run against a real scratch git repo** with a local bare
  "origin" and a stubbed API on a loopback HTTP server:
  - head equals this commit: full run, and the walk stops at the right
    ancestor;
  - head newer and contains this commit: superseded;
  - head unreadable: root base;
  - head does not contain this commit: root base;
  - API error: root base;
  - walk cap reached: root base;
  - a PR run on an ancestor does not stop the walk.
- **Wiring:**
  - the step runs only on push to main;
  - the four heavy jobs carry the `superseded_by == ''` condition;
  - `validate` is unchanged in shape;
  - `concurrency` keeps `github.sha` and `cancel-in-progress` false for
    pushes;
  - no other workflow has a job named `static`, the job the walk reads.

**Negative control:** the same new cases are run against origin/main's
`ci-validate-gate.mjs` and `ci.yml`, and must fail. The PR records the count.

## Size

About 60 changed lines in `ci.yml`, about 160 in `ci-validate-gate.mjs`
and 2 in the doc: about 220 outside tests. Tests add about 200.
`MIGRATIONS: NONE`.

## PR split

One build PR, this one (PR a), after the GO. No later PR is planned. The pg
shard answer above is not built.

## Questions

None. Checked, not answered in, and not needed: `docs/current/OWNER_DECISIONS.md`
(searched for supersede, main run, concurrency, queue and shard: no ruling on
skipping superseded main runs), `docs/current/CLOUD_LANE_RULES.md`, and the
brief.
