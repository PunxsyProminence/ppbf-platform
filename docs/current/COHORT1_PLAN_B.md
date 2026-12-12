# COHORT-1 PR b plan: the sign-off route and the cohorts screen (25F-F2, second half)

Read-only plan. No code changes until "OVERWATCH: GO". PR a (#2627) merged as 8382707e. It added the `pilot.cohort_signoffs` table, `recordCohortSignoff` / `withdrawCohortSignoff`, and `CohortFit.signoff` in the cohort report. This PR gives them a route and a screen, so the "Still needs a coach to sign off" line can clear. PR a's plan, `docs/current/COHORT1_PLAN_A.md`, already set out the screen half, and Overwatch's GO on #2627 named this PR as "the route and the screen".

## Finding, checked at origin/main 8382707e

- **25F-F2: half fixed, the screen half still open (OBSERVED).**
  - `apps/web/app/coach/cohorts/page.tsx:366-370` still shows "Still needs a coach to sign off before this room." on every eligible approval room. The page reads no `fit.signoff` and has no control to record one.
  - No route calls `recordCohortSignoff` or `withdrawCohortSignoff`; a repo search at 8382707e finds no caller outside the tests.
  - Since PR a, `getAthleteCohortReport` returns `fit.signoff` (`competenceCohorts.ts`, `CohortFit.signoff`).
  - The page and the competence-cohorts route are unchanged since 322eeff (`git log 322eeff..origin/main` on both is empty).

## The route: one new file

`apps/web/app/api/pilot/competence-cohorts/signoffs/route.ts`, with two handlers:

| Handler | Body | Calls | Returns |
|---|---|---|---|
| **POST** | `{ athlete_id, cohort_id }` | `recordCohortSignoff(principal, parseCohortSignoffBody(body))` | `{ result, report }` |
| **PATCH** | `{ athlete_id, cohort_id }` | `withdrawCohortSignoff(principal, …)` | `{ result, report }` |

- `report` is `getAthleteCohortReport(principal.organizationId, athlete_id)`, the shape the level POST already returns, so the screen shows the rooms as they now stand.
- **Gate on both handlers:** `requirePrincipal` + `requireRole(['coach','admin','organization_admin'])`, before the body is read. This is the existing route's `STAFF_ROLES` (`competence-cohorts/route.ts:17`). The writer then repeats its own role check and runs `assertActorCanAccessAthlete`.
- **Errors:** `jsonError`, as the existing route uses. The writer's typed errors carry their status:
  - 403: another gym, or a role that may not sign off;
  - 404 `COHORT_NOT_FOUND`;
  - 400 `COHORT_NEEDS_NO_SIGNOFF`;
  - 409 `COHORT_NOT_FIT`.
- The organization comes from the session only.
- The existing `competence-cohorts/route.ts` is not changed.
- **Inventory:** two entries, `#POST` and `#PATCH`, in `apiRouteInventory.json`. It is a shared add-a-line file; origin/main is merged in before READY. I will also run the route convention suites against them: `routeGateDeclaration`, `organizationScope`, `apiRouteInventory` and `routeGateWalk`.

## The screen: `app/coach/cohorts/page.tsx`, the Rooms list (`:350-383`) only

| A room that… | Shows | Button |
|---|---|---|
| fits, needs approval, no sign-off | "Still needs a coach to sign off before this room." (unchanged) | **"Sign off for this room"** / "Signing off…" |
| has a sign-off and fits | "Signed off by <name> on <gym day>." The "Still needs…" line is gone. | **"Withdraw sign-off"** / "Withdrawing…" |
| has a sign-off but no longer fits | "Not yet" and its reasons, as today, plus "Signed off by <name> on <gym day>, but the rules above no longer pass." | "Withdraw sign-off" |
| has a sign-off but no longer needs approval (review follow-up, PR a reviewer 1 finding 4) | "Signed off by <name> on <gym day>. This room no longer needs a sign-off." | "Withdraw sign-off" |

- **No signer name** (PR a reviewer 2 finding 4): `signed_off_by_name` is null, so the line reads "Signed off on <gym day>." Nothing is invented: no "a coach", which an admin signer would make untrue.
- **Gym day:** `formatGymDay(signed_off_at)` (`src/lib/gymTime.ts:52`), the gym's own day.
- **Errors:**
  - 403: "You can only sign off athletes in your gym."
  - 409: "The rules for this room no longer pass, so it was not signed off." The report is then reloaded.
  - Anything else: "That sign-off could not be saved."
- **Busy state:** one room at a time. While a sign-off saves, the athlete id field and Look up are locked, the same as for the level form (`page.tsx:224-226`), so a late answer cannot put one athlete's rooms under another's id. Changing the athlete clears any sign-off message, as `resetLevelForm` does.
- Each button is a real `<button>` at the `btn` size of the existing controls (desk page; the tap floor is kept). The status line is not colour-only: it is words.
- **Named actions:** this adds "Sign off for this room" and "Withdraw sign-off". Nothing is removed or renamed.

## What stays

- The page gate `RoleSessionGate allowedRoles={['coach','admin']}` (`page.tsx:465`) is unchanged.
- Who sees cohorts is unchanged; sign-offs appear only inside the staff-gated athlete report.
- The adult's view is unchanged.
- No new warning, no AI, no migration (`MIGRATIONS: NONE`).
- **Audit follow-up** (PR a reviewer 2 finding 2): sign-off and withdraw stay `create` / `update` rows, because still nothing gates on a sign-off after this PR. If a later lane makes any gate read sign-offs, it should give them their own event types; that is noted here, not built.

## Allowlist, size, tests

**Files:**
- `apps/web/app/api/pilot/competence-cohorts/signoffs/route.ts` (new)
- `apps/web/app/api/pilot/competence-cohorts/signoffs/route.test.ts` (new)
- `apps/web/app/coach/cohorts/page.tsx` (Rooms hunk and the sign-off state)
- `apps/web/app/coach/cohorts/page.test.tsx`
- `apps/web/src/server/pilot/apiRouteInventory.json` (shared)

**Size:** about 250 changed lines outside tests (route about 80, inventory about 60 JSON, page about 110).

**Collisions** (open PRs listed at 8382707e): only `apiRouteInventory.json` is shared (#2597, #2609, #2620, #2626). No open PR touches the page, its test or the competence-cohorts route folder.

**Named test:** `cd apps/web && npx jest app/api/pilot/competence-cohorts/signoffs/route.test.ts app/coach/cohorts/page.test.tsx`.

Route cases:
- coach, admin and organization_admin pass the role gate before the body is read;
- parent, athlete and other roles get 403 with the writer never called;
- the organization is the session's;
- POST and PATCH call the right writer and return `{ result, report }`;
- the writer's 403/404/400/409 map through.

Page cases:
- the sign-off button shows only on a fitting approval room without a sign-off;
- clicking it POSTs `{ athlete_id, cohort_id }`, and the room then shows "Signed off by … on …" with the "Still needs…" line gone;
- a null name reads "Signed off on …";
- a sign-off on a room that no longer fits, or no longer needs approval, shows its line and Withdraw;
- Withdraw sends PATCH and the line clears;
- the 403, 409 and other errors show their words;
- the athlete field is locked while saving.

**Negative control:** the page cases run against origin/main's `page.tsx` must fail (no button, the "Still needs…" line stays). The route test cannot load against origin/main, because the route file does not exist there. Both results go in the PR.

Also run: the existing competence-cohorts route test, the route convention suites, tsc and eslint. Two fresh-context reviewers as in PR a.

## Rulings

Checked, not answered in, beyond what PR a's plan cites:
- `docs/current/OWNER_DECISIONS.md`: no ruling on the sign-off screen's wording.
- OD-2026-10-02-004: the UI is not tied down; this PR names the actions it adds.
- `docs/current/CLOUD_LANE_RULES.md`, this lane's brief, and the GO and merge comments on #2627.

No CONFLICT and no question. The wording above is mine; Overwatch can change any of it at GO.
