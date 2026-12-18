# HEALTH-1 plan (build lane, 2026-12-18): a version whose app is broken must not take the traffic

Status: PLAN ONLY. No workflow or app code until "OVERWATCH: GO". Risk HIGH (production deploy path).
Supersedes the plan in draft #2802 (cloud lane, GO'd 2026-12-15, HOLD 2026-12-16 for usage). Its GO changes are carried in unchanged. Facts below are re-read at origin/main b5dcf2a8.

## Facts at main (OBSERVED, file:line at b5dcf2a8)
| # | Fact | Where |
|---|---|---|
| F1 | GOBACK-1 a, b, c (#2799, #2801, #2805) are merged. The four release waits already pass only on `Running 100 Healthy` | deploy-production.yml:1097-1100, deploy-staging.yml:665-668, release-one-approval.yml:492-495 |
| F2 | The deploy step is `az containerapp update --image ... --set-env-vars ...` and sends no probes | deploy-production.yml:1019, deploy-staging.yml:583, release-one-approval.yml:416 |
| F3 | `go-back-check` already reads the live app's `template.containers[0].probes` and refuses an httpGet probe whose route the older tree lacks; no probes = go on | docs/current/GOBACK1_PLAN.md point 8 |
| F4 | `/login` is a client page under a `force-dynamic` root layout that reads the gym profile each request (2.5 s give-up) | apps/web/app/login/page.tsx:1, app/layout.tsx:13,50 |
| F5 | No `middleware.ts` or `proxy.ts` in apps/web, so nothing redirects `/login` | file listing of origin/main |
| UNVERIFIED | Whether production or staging have probes set by hand; whether `az containerapp update --image` keeps or drops probes already in the template; what Azure reports as health for a version with no startup check | to be read from CLI source and a staging run |

## What changes (ruled in #2802's GO, restated)
1. Startup check: HTTP GET `/login`, port 3000, initial delay 10 s, period 10 s, timeout 5 s, 10 failures (about 110 s; slowest real start seen 37 s; release wait 5 min). Readiness stays on the port as today; no liveness on HTTP. Azure's defaults cited from Microsoft's page in the build.
2. The check lives in the repo and the deploy step sends it on every release (`az containerapp update --yaml`, or `az rest` PATCH of the whole container; chosen after reading the CLI source or a staging diff). Not set once by hand.
3. After the deploy, a new step reads the new revision's probes and fails the run if they are not exactly the repo's check. (Replaces the pre-deploy read of #2802's first plan.)
4. Same piece in all three workflows (copy rule): deploy-staging, deploy-production, release-one-approval. go-back-check (F3) must accept the repo's `/login` probe; it will, because `apps/web/app/login/page.tsx` exists in every tree.
5. `/login` contract test: a GET with no cookie answers 200 and never 3xx. Named in `docs/AI_DELIVERY_PIPELINE.md` (not at the top of login/page.tsx; the website session owns that file).
6. Staging proof through the workflow, run with App Overwatch: (a) template before and after identical except the probe and the run mark; (b) one deploy whose check points at a path that answers 404: that version must never take traffic and the serving one keeps serving; then the right path goes back.
7. Unchanged from #2802: a version that answers `/login` without the database still takes traffic; the smoke checks catch that.

## Split (each about 400 changed lines or fewer outside tests)
- PR 1: the probe definition in the repo, the three deploy steps sending it, the post-deploy check, test of the `/login` contract, pipeline doc line. Staging only until step 6 passes.
- PR 2 (only if PR 1 is too big): the post-deploy check and its shell tests.

## Risks I see
- A wrong probe makes every release fail or loop (mitigated by 110 s window, staging proof 6b, check read from the repo).
- `az containerapp update` may reset the template's other settings if sent as whole-container PATCH: proof 6a compares settings by name and hash.
- `/login` slow under a database that never answers: run (a database that never answers) before building any new route; if over 5 s, stop and come back.

## QUESTION FOR App Overwatch: GO, or change?
Official: approve this adapted plan (points 1-7, split above) as the build, or change it. Recommended: GO as written; PR 1 starts from a fresh origin/main and goes to both review lanes (two fresh reviewers for HIGH, per #2802's GO).
Plain English: the app would tell Azure "a new version only gets visitors once its login page answers". A bad version then sits idle and the good one keeps serving. The same rule goes in all three release workflows, tested on staging first. Needs your yes before I build, because it touches how production is released.
Checked, not answered in: #2802's three comments, GOBACK1_PLAN.md point 8, the three workflows at b5dcf2a8.
