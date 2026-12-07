# GOAL-1 plan: goal overlap (CAP-C-012), found by fixed rules, linked by a coach's tap

Lane GOAL-1, started by App Overwatch 2026-12-07 under Jason's finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing"). This file is the plan only. Nothing is built before "OVERWATCH: GO".

Base: `origin/main` at `b84ad993` (after #2484). Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

## 1. What exists today (re-checked on `b84ad993`)

- **Two kinds of goal about one athlete, in two tables.**
  - *The athlete's goals*, `pilot.goals`: SMART rows (`title`, `metric`, `target_date`, `status`, `category` from a fixed list of nine, `progress_percent`) and own-words rows (`goal_kind = 'own_words'`, `title` = the athlete's words, `why_it_matters`, `reached_at`). OBSERVED `infra/azure/pilot_slice_postgres.sql:100-112`, `infra/azure/pilot_slice_postgres_goal_category_progress_migration.sql:109-133`, `infra/azure/pilot_slice_postgres_achievements_migration.sql:73-89`, `src/server/pilot/achievements.ts:142-145` (own-words title is the words), `:214` (reached sets `status = 'completed'`). Only the athlete writes them (`requireRole(principal, ['athlete'])`, `app/api/pilot/goals/route.ts:16`, `goals/update/route.ts:16`, `goals/personal/route.ts:41,71,126`).
  - *Family goals*, `pilot.family_goals`: `title`, `support_action`, `target_date`, `state` active/completed, `retired_at`, `created_by_role` (a guardian, `parent`, or staff). OBSERVED `infra/azure/pilot_slice_postgres_family_goals_migration.sql:66-88`. A guardian's goal is read-only to staff; staff change only staff goals (`src/server/pilot/familyGoals.ts:20-27`).
- **Who reads them today.** The coach reads the athlete's goals whole (`readsFullGoals`: athlete and coach only, `src/server/pilot/goalProjection.ts:61-64`; `goals/list/route.ts:32-40`). Staff (coach, organization admin, admin) read every live family goal of a child in their gym, a guardian's goal named only as "A guardian" (`familyGoals.ts:265-292`, `app/api/pilot/coach/family-goals/route.ts:48-58`). The coach's athlete gate is the whole gym (`assertCoachReachesAthlete`, `src/server/pilot/access.ts:400-403`).
- **Where the coach sees them.** The athlete's goals: Coach Workspace, read-only panel (`components/CoachWorkspace.tsx:4035-4049`, page `allowedRoles={['coach']}`, `app/coach/environment/intake-router/page.tsx:13`). Family goals: the decision-loop page (`app/coach/decision-loop/page.tsx:1765`).
- **Missing (CONFIRM-XW row CAP-C-012, `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:31`):** nothing relates one goal to another. No table or column links goals (OBSERVED: `grep goal_ids|linked_goal|lead_goal|goal_link` over `infra/azure`, `apps/web/src`, `apps/web/app`, `packages` found nothing). The athlete's plan (development blocks and their objectives) holds no goal reference (OBSERVED, `infra/azure/pilot_slice_postgres_athlete_development_block_objectives_migration.sql` has no goal column).

## 2. What "overlap" means here, and its source

**Source.** Domain C's owner requirements include "Goal overlap is desirable", "Goal priority" and "Multiple goals can run in parallel" (`PRODUCT_CAPABILITIES.json:209-218`); CAP-C-012's own text is "Goal overlap optimization", human authority "Responsible human retains final real-world authority; PPBF/SHADOW may provide evidence, options, recommendations" (`PRODUCT_CAPABILITIES.json:2772-2782`). The owner decision file it cites (`PPBF_OWNER_DECISION_GOALS_PLANNING_ROUTING_2026-08-22.md`) is not in this repository (`git ls-files` found no match), so no detail is taken from it. The rules below are the brief's "deterministic matching on fields the goals already hold; no AI", made exact.

**The pool.** For one athlete: every open goal the coach already reads. Athlete goals with `status <> 'completed'` (own-words rows that are not reached, SMART rows not marked completed); family goals that are live (`retired_at is null`) and `state = 'active'`. Done goals are left out: nothing is being worked on there.

**The fields matched.** `title` only, on both kinds, plus `category` where both are SMART athlete goals. Not `why_it_matters`, not `own_words` beyond the title, not `support_action`, not `metric`: the title is the one field every goal has, and the coach-facing answer carries no more than it needs (CAP-C-012 privacy boundary: "only necessary data should flow").

**Two goals overlap when any of these holds** (pure function, checkable by hand):

| Rule | Fires when | Reason shown to the coach |
|---|---|---|
| OV-1 same words | the two titles are equal after lower-casing, removing punctuation and collapsing spaces | "Same words" |
| OV-2 shared words | the titles share at least two *key words*, or share every key word of the shorter one (at least one) | "Both say: jab, footwork" |
| OV-3 same area | both are SMART athlete goals with the same non-null `category` | "Both filed under Fitness" |

A *key word* is a title word of three or more letters that is not on a fixed list of plain English function words (for example: the, and, for, with, more, my, our, get, be, to, on, at, in, of, a; the full list sits in the module, exported, and is in the test). No stemming, no synonyms, no weights, no scores.

**Groups.** Overlapping pairs join into groups (if A overlaps B and B overlaps C, one group of three). Each group lists its goals, who set each ("The athlete", "A guardian", or the staff member's display name, exactly as `familyGoals.ts` already names them for staff), and every pair's reasons. A group already linked by a coach is shown as linked, not suggested again.

## 3. What I will build (after GO), three PRs in order

**GOAL-1a: storage (migration).** `pilot.goal_links`, one row per goal in a link:
- `organization_id`, `link_id` (the group), `athlete_id` (FK over `(organization_id, athlete_id)` to `pilot.athletes`, cascade).
- Exactly one of `athlete_goal_id` (FK over `(organization_id, goal_id)` to `pilot.goals`, cascade) or `family_goal_id` (FK over `(organization_id, goal_id)` to `pilot.family_goals`, cascade); a check refuses both or neither.
- `is_lead`; at most one live lead per link, and a goal in at most one live link (partial unique indexes).
- `created_by_account_id`, `created_by_role` (must be `coach`), `created_at` (stamped by the database), `unlinked_at`, `unlinked_by_account_id`.
- A guard trigger: the goal named must be this row's athlete's goal in this gym; the writer must hold an active coach membership in the gym (the same seat check `pilot.family_goals` uses); no direct delete (unlinking stamps `unlinked_at`); an unlinked row never changes again; only `is_lead` and the unlink columns change after insert.
- Runner `scripts/pilot-apply-goal-links-migration.mjs` (the family-goals runner's pattern: one transaction, declared write target, readiness query), registered in `apps/web/package.json` and `.github/workflows/apply-migrations.yml` the way earlier migrations are. Store functions in `src/server/pilot/goalLinks.ts` (list live links for an athlete; link; set lead; unlink), every statement bound to the caller's gym. A pg suite `src/server/pilot/goalLinks.pg.test.ts`, wired into `test:migrations`, and the store registered in `scripts/ci-classify-paths.mjs` (PG_SUITE_DEPENDENCIES).

**GOAL-1b: the rules and the route.**
- `src/lib/goalOverlap.ts` (new, pure, no I/O): `findGoalOverlaps(goals, links)` returns `{ suggested: Group[], linked: LinkedGroup[] }`. Client-safe.
- New route `app/api/pilot/coach/goal-overlap/route.ts`:
  - `GET ?athlete_id=`: reads the pool with the existing readers (`getGoalsByAthlete`, `listFamilyGoalsForStaff`) and the live links, runs the rules on the server, and returns per goal only `source` (athlete or family), `goal_id`, `title`, `category` (athlete SMART only), `set_by`, plus each group's reasons, and each link's `link_id` and lead; a linked goal also says whether it is still open (GOAL-1b review), so the coach sees a link member that is done. No `why_it_matters`, no `own_words`, no `support_action`, no account ids.
  - `POST { athlete_id, action: 'link', goals: [{ source, goal_id }, ...] (two or more), lead? }`, `{ athlete_id, action: 'lead', link_id, goal }`, `{ athlete_id, action: 'unlink', link_id }`. Each goal is re-read on the server inside this gym and must be this athlete's open goal; any mismatch is the same 404 ("not one you can link"). Linking a set that touches one existing live link adds to it; touching two answers 409 and asks the coach to unlink one first. Unlinking ends the whole link; nothing is deleted.
  - Registered in `src/server/pilot/apiRouteInventory.json`.
- No goal row is ever written: not a title, a status, progress, a date or a family goal's text. The route reads `pilot.goals` and `pilot.family_goals` and writes only `pilot.goal_links`.

**GOAL-1c: the coach's panel.** `components/GoalOverlapPanel.tsx` (new), mounted in `components/CoachWorkspace.tsx` directly under the athlete's goals (`:4041`), keyed by athlete like its neighbour:
- "Goals that overlap": each suggested group with its goals (who set each) and the reasons; **Link these** (one tap, then optionally tap a goal to make it **Lead**).
- "Linked goals": each linked group with its lead first and marked "Lead goal", **Make lead** on the others, **Unlink**.
- No suggestion is acted on without a tap. A failed read says "Overlaps unavailable", never "no overlaps". Floor minimums kept (55px tap, 19.1px text, design-system classes). No `--locked`. No warning, gate, block or badge added anywhere else.

**Not built, and why.**
- **Merging goals into one, or editing titles:** the brief says nothing merges or changes a goal; only the athlete writes athlete goals (routes above) and a family's text is never rewritten.
- **Feeding links into the development block's objectives** ("the athlete's plan works on them together"): blocks and objectives hold no goal reference today (section 1), so that needs its own migration on a table this lane does not own. In this lane the coach plans from the Coach Workspace, where the linked group and its lead now sit beside the athlete's goals. A follow-up lane can connect objectives to a link; named here, not built.
- **Showing links to the athlete or guardian:** no new reader of goals or links. Links are coach-only.
- **Organization admins:** the brief names the coach; the gym admin is sent the family projection of athlete goals, which leaves own-words goals out (`goalProjection.ts:61-64`), so its pool would differ. Coach only.

## 4. Who can read and write what

| Route | Method | Roles admitted | Gate | Reads | Writes |
|---|---|---|---|---|---|
| `/api/pilot/coach/goal-overlap` (new) | GET | `coach` | `requirePrincipal` + `requireRole(['coach'])` + `assertActorCanAccessAthlete` | `pilot.goals`, `pilot.family_goals`, `pilot.goal_links` for that athlete in the caller's gym | nothing |
| `/api/pilot/coach/goal-overlap` (new) | POST | `coach` | same, plus each goal and link re-read in the caller's gym and checked against the athlete | the same | `pilot.goal_links` only |

- **No new reader.** The coach already reads every goal this route reads (section 1); the route sends less of each (title, not the reason line or the family's support action). Guardians, athletes, gym admins, board and platform owner get 403 from `requireRole`, and `assertActorCanAccessAthlete` refuses board and platform owner in any case (`access.ts:385-391`).
- **Across gyms.** The gym comes from the session, never the body; every statement is bound to it; the FKs are composite over `(organization_id, ...)`, so a link row cannot name another gym's goal or child.
- **Minors.** No new field about a child leaves the server; no warning, gate or disclaimer added (L1 rule). Unknown date of birth is not read or changed.
- No other role, gate or permission line changes. `CoachWorkspace`'s page gate is unchanged.

**Ruling check (OD-2026-10-12-011).** That ruling shows an athlete's goals to the coach read-only. Read as not blocked (INFERRED): no goal changes; the link is the coach's own record that names goals by id, like a note beside them. If Overwatch reads the ruling as covering a coach's link record, that is a CONFLICT and GOAL-1a/1b's write half stop; the read-only suggestions (1b GET and 1c without buttons) would still stand.

## 5. File allowlist

GOAL-1a:
- `infra/azure/pilot_slice_postgres_goal_links_migration.sql` (new)
- `apps/web/scripts/pilot-apply-goal-links-migration.mjs` (new)
- `apps/web/src/server/pilot/goalLinks.ts` (new)
- `apps/web/src/server/pilot/goalLinks.pg.test.ts` (new)
- `apps/web/package.json` (registration lines only)
- `.github/workflows/apply-migrations.yml` (registration lines only)
- `scripts/ci-classify-paths.mjs` (PG_SUITE_DEPENDENCIES line only)

GOAL-1b:
- `apps/web/src/lib/goalOverlap.ts` (new)
- `apps/web/src/lib/goalOverlap.test.ts` (new)
- `apps/web/app/api/pilot/coach/goal-overlap/route.ts` (new)
- `apps/web/app/api/pilot/coach/goal-overlap/route.test.ts` (new)
- `apps/web/src/server/pilot/apiRouteInventory.json` (registration lines only)

GOAL-1c:
- `apps/web/components/GoalOverlapPanel.tsx` (new)
- `apps/web/components/goalOverlapPanel.test.tsx` (new)
- `apps/web/components/CoachWorkspace.tsx` (the mount, a few lines)

And `docs/current/GOAL1_PLAN.md` (this file).

Open PRs' files read over REST 2026-12-07 (#2485 REC-1, #2479 PMD-1, #2408, #2364): none of these files is among them, except `apps/web/src/server/pilot/apiRouteInventory.json` (#2485), a registration file under the CLOUD_LANE_RULES exception (add my lines, merge main in, keep both sides). DOC-1b has no open PR yet; its subject (coach doctrine page) is not in this list.

## 6. The named pass/fail test

**`apps/web/app/api/pilot/coach/goal-overlap/route.test.ts`**, run as `cd apps/web && npx jest app/api/pilot/coach/goal-overlap/route.test.ts`. It runs the real rules module with the database readers mocked. Pass = every case green, including:
- each of OV-1, OV-2, OV-3 groups two goals and gives its reason; two goals sharing one key word of three each do not group; a completed, reached, retired or done goal is never in a group;
- athlete, parent, organization_admin, admin, board, platform_owner get 403 on GET and POST; a coach is refused for an athlete `assertActorCanAccessAthlete` refuses;
- the response carries no `why_it_matters`, `own_words`, `support_action` or account id;
- POST with a goal id from another athlete, another gym or a retired family goal is the same 404 and writes nothing; the gym used is the session's even when the body names another;
- no POST calls any goal writer (`upsertGoal`, `createPersonalGoal`, the family-goal writers).

Also run: `src/lib/goalOverlap.test.ts` (rules at their boundaries), `components/goalOverlapPanel.test.tsx` (nothing is sent without a tap; a failed read says unavailable). `goalLinks.pg.test.ts` (cross-gym FK refusals, the trigger's athlete and seat checks, no delete, one lead, one live link per goal) cannot run in this container (no Postgres, AGENT_KERNEL "Running the tests"); it runs in `pre-release-migrations.yml`, and I will say so in the PR. Mutation proof with `npm run mutation:prove` on the role list, the athlete re-check and OV-2's threshold.

## 7. Size (estimates, outside tests and this doc)

- GOAL-1a: about 330 (migration about 130 with the house's comments, runner about 130, store about 60, registrations about 10).
- GOAL-1b: about 260 (rules about 110, route about 140, inventory about 15).
- GOAL-1c: about 200 (panel about 190, mount about 10).

Total about 790, so three PRs of under 400 each. Time box: one week from GO; if it does not fit, 1c's "Make lead" is cut before the date moves.

## 8. Migration, routes, roles

- `MIGRATIONS: pilot_slice_postgres_goal_links_migration` (GOAL-1a), runner `pilot:apply-goal-links`. I never apply it.
- One new route, `/api/pilot/coach/goal-overlap` (GET, POST), roles `coach` only (section 4).
- No change to any existing role, gate or permission line.

## 9. Questions

None. Checked, not answered in and not needed: `docs/current/OWNER_DECISIONS.md` (searched: overlap, goal with link/lead/merge/priorit/dedup/duplicate/conflict, family goal, why it matters, F-100; found OD-2026-10-12-011, handled in section 4), `docs/research/`, `docs/content-review/` and `docs/capabilities/` (searched: goal overlap, overlapping goal, lead goal; only the CONFIRM-XW row), `docs/content-review/w4-sizing/W4_SIZING.md` (no goal item), the lane brief, this PR's comments (none yet). Overwatch may change any rule threshold, the split, or the coach-only choice in the GO.
