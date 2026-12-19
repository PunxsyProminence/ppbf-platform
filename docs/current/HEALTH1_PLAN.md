# HEALTH-1 plan: a version whose app is broken must not take the traffic

Plan only. No code until "OVERWATCH: GO" and until GOBACK-1 (PRs 2799, 2801) is merged.
Facts confirmed at origin/main `470ea387` (OBSERVED = read in code with file:line; INFERRED; UNVERIFIED = to be run in the build).

## Facts confirmed

| # | Fact | Label |
|---|---|---|
| F1 | Root layout is `force-dynamic` and reads the gym profile on every request | OBSERVED `apps/web/app/layout.tsx:50`, `:13` |
| F2 | The profile read gives up after 2.5 s | OBSERVED `apps/web/src/server/pilot/organizationProfileStore.ts:43`, `:218` |
| F3 | `/login` is a plain page, no redirect of its own, no session read in the page | OBSERVED `apps/web/app/login/page.tsx:10` |
| F4 | No `middleware.ts` / `proxy.ts` in `apps/web`, so nothing redirects `/login` before the page | OBSERVED (file absent) |
| F5 | Release waits accept `Running 100` with no health: production `deploy-production.yml:886`, staging `deploy-staging.yml:641`, one-approval `release-one-approval.yml:462` and `:1301` | OBSERVED |
| F6 | GOBACK-1 PR a (2799, open) changes all four waits to read `healthState` and accept only `Running 100 Healthy` | OBSERVED in its diff, not on main |
| F7 | Deploy is `az containerapp update --image --set-env-vars`, no probes sent | OBSERVED `deploy-production.yml:820`, `deploy-staging.yml:574`, `release-one-approval.yml:401` |
| F8 | Background worker runs inside the same Node process (instrumentation hook); ffmpeg runs as a child process with a timeout | OBSERVED `apps/web/instrumentation.ts:26-39`, `apps/web/src/server/pilot/shadowFilmStudy.ts:99` |
| F9 | Request limits exist for API routes (`rateLimit`), not for pages | INFERRED from file names; to confirm in build |

Nothing found speaks against the ruling. The plan follows it.

## The plan, per point of the brief

1. **Address: `/login`, GET, port 3000, HTTP.** Timeout 5 s (twice the 2.5 s read). Cost of one request: one server render of the login page plus at most one profile read (cached row reused when present). UNVERIFIED until the two runs below. If the run with a database that never answers does not answer within 5 s, I stop and come back before building a new route.
2. **Startup check on HTTP; readiness on the port as today (TCP 3000); no liveness on HTTP.** A startup check alone keeps a broken version from taking traffic (Microsoft: traffic moves when copies pass startup and readiness). Readiness on HTTP would add a cut-off for a version that breaks after start, but with one copy it can take the whole site down when the database is slow or the worker holds the event loop; so it stays on the port. With no liveness set, Azure keeps its default TCP liveness on the port, which is what runs today (to cite the Microsoft page in the build).
3. **Numbers (startup):** initial delay 10 s, period 5 s, timeout 5 s, failures 10: the window is about 10 + 10x5 = 60 s, above the slowest start seen (37 s, plus first-render slowness on 0.5 CPU) and far below the release's 5-minute wait. All inside the API's ranges (delay 1-60, period 1-240, timeout 1-240, failures 1-10).
   **Release wait:** GOBACK-1 PR a already asks for `Healthy` in all four waits (F6). After it merges, I show with the stand-in `az` that a version reading `Running 100 Unhealthy` (or `None`) never passes, and add only what is missing.
4. **Set once by App Overwatch, checked by the workflows.** I read the `az containerapp` source to answer whether `update --image --set-env-vars` keeps probes already set (expected: yes, it patches only what is sent; to be shown from the CLI source, not assumed). The docs give exact `az containerapp update --yaml` steps to set the startup check, and one step to take it off (the same with `probes` empty), staging first. Each release workflow gets a short read before deploy: the live app's `template.containers[0].probes`; missing or unreadable startup check on `/login` port 3000 refuses the run with a plain message.
5. **Going back.** GOBACK-1 puts the old image on today's settings, checks included. Every version since `/login` existed answers it; the go-back guard refuses a target whose tree has no `app/login/page.tsx`. Because the workflow does not set the checks (point 4), GOBACK-1's read of the checks "this deploy will send" stays as it is. A go-back by hand copies the old version's settings without a check; the next release's pre-deploy read (point 4) then refuses and says why.
6. **What the check sees.** Plain HTTP to the container on 3000. `/login` has no redirect of its own and no middleware (F3, F4); a test pins that a GET to `/login` with no cookie answers 200, not 3xx. It writes no audit row and is not under the API request limits (F9, to confirm); log lines it adds are named in the build.
7. **What it does not see.** A version that answers `/login` but cannot reach the database still takes the traffic; the smoke checks after the release catch that. Said in `docs/AI_DELIVERY_PIPELINE.md`.

## Tests (named)

- `releaseHealthCheckContract.test.ts`: each workflow's new pre-deploy step runs as its real shell with a stand-in `az` (checks there, missing, unreadable); break-it proof each.
- `releaseOneApprovalContract.test.ts` kept equal (copied steps, hashes updated).
- Built server started twice (no database; a database address that accepts and never answers), timing `/login` on the first and later requests.
- A test that fails when a page under the root layout waits on the database longer than 5 s.
- Negative control: each fails against origin/main's source.

## Files and size

`.github/workflows/deploy-production.yml`, `deploy-staging.yml`, `release-one-approval.yml`, the contract tests under `apps/web/src/server/pilot/`, `docs/AI_DELIVERY_PIPELINE.md`. No new route. About 120-200 changed lines outside tests. MIGRATIONS: NONE. Contested: the three workflows are held by GOBACK-1 PR a (2799); I start only after it merges.
