# RETURN-1 PR a plan: a return plan can be finished; the coach sees every plan answer

Read-only plan. No code in this PR until "OVERWATCH: GO". Checked at origin/main
`322eeff421728e44a5daeb414bbd05c1e0986165` (2026-12-11). Paths under `apps/web`.

## Findings at origin/main

| Finding | At origin/main 322eeff | PR |
|---|---|---|
| 25E-F2 a plan can never be completed | CONFIRMED (OBSERVED). `src/server/pilot/safetyFlags.ts:309` types `'completed'`; the table allows it (`infra/azure/pilot_slice_postgres_safety_flags_migration.sql:168`); no function writes `status` (`safetyFlags.ts:372-515` has insert plan, insert step, advance step only); the route offers `create_plan`, `add_step` (`route.ts:288`) and advance (`route.ts:300-354`); `PATCH` refuses an inactive plan (`:315`) but nothing makes one. `ReturnPlanBlock.tsx:474-476` then says "Every step of this plan has been advanced." on a plan that stays active. A grep of `apps/web` for `update pilot.return_to_training_plans` finds no match. | a |
| 25E-F3 plan-level answers not shown back | CONFIRMED (OBSERVED). `ReturnPlanBlock.tsx:54-59` `Plan` keeps only `plan_id`, `status`, `steps`, `current_step_id`; the form sends event, clearance, authority, rest days, earliest date, note (`:304-306`); the route stores and returns them all (`route.ts:196-208`, GET `:152-159` spreads `PLAN_FIELDS`, `safetyFlags.ts:344-347`); nothing renders them. | a |
| 25E-F1 adult cannot see their return stages | CONFIRMED (OBSERVED). `app/api/pilot/athlete/injuries/route.ts:36-47` sends no plan or step; the steps render only in the coach block (`ReturnPlanBlock.tsx:443-450`). | b |
| 25E-F5 adult cannot see past holds | CONFIRMED (OBSERVED), at a different path: the brief's `app/api/pilot/athlete/training-holds/route.ts` is not in the repo at 322eeff (`ls` and `find` over `app/api`); the athlete branch is in `app/api/pilot/training-holds/route.ts:132-141`, and `:139-140` are the cited lines (active hold only). The past-hold list is coach-only (`components/PastTrainingHolds.tsx:112-115`, mounted at `app/coach/sports-medicine/page.tsx:1284`). | b |

None already fixed.

## PR a fix

### 25E-F2: the coach finishes the plan (chosen over automatic)

Why the coach and not automatic:
1. `safetyFlags.ts:28-33`: advancing a step "is always a named human decision with a reason, never an automated clearance". Finishing a return plan reads as "back to full training"; it stays a person's act.
2. The route lets a coach add a week after the last advanced one (`route.ts:250-262`). Closing the plan the moment the last listed week is advanced would shut that door before the coach decides the athlete needs one more week.

Built:
- `safetyFlags.ts` (return plans only): `completeReturnToTrainingPlan({ organizationId, planId })`. One transaction (`withTransaction`, `db.ts:173`): lock the plan row `for update`; refuse unless `status = 'active'` (409 `RTT_PLAN_NOT_ACTIVE`), unless it has at least one step (409 `RTT_PLAN_NO_STEPS`), and unless every step is advanced (409 `RTT_PLAN_STEPS_REMAIN`); then set `status = 'completed'`. `addReturnToTrainingStep`'s insert gains a guard that the plan is active, taking `for share` on the plan row, so a step added at the same moment as a finish either lands first (and the finish is refused) or is refused (409 `RTT_PLAN_NOT_ACTIVE`). No migration: no new column. Who and when are in the audit row.
- Route: a third POST action, `complete_plan` (`athlete_id`, `plan_id`). Same gate as `add_step`: `requireRole(SHADOW_PHI_ROLES)`, `assertStanding` on the athlete, `planOfAthlete` (a plan of another athlete or gym is the same 404 as none). Audit row like the plan's other writes: `event_type 'update'`, `entity_type 'return_to_training_plan'`, `entity_id` the plan, details ids and enums only (`{ status: 'completed' }`), as `route.ts:219-221` keeps free text out. The action list error text names the three actions.
- `ReturnPlanBlock.tsx`: on an active plan whose steps are all advanced, a "Finish this plan" button, then a confirm in words ("Finish this plan? Steps can no longer be added or advanced.", "Yes, finish" / "Keep it open"). Saved, refused and unknown answers use the block's existing `send` path and words. The finished plan shows the existing "This plan is finished." line (`:76-81`).
- Not changed: an unfinished plan can still not be ended early or cancelled (the finding did not ask; no ruling covers it); a finished plan is not reopened; finishing does not set the injury's returned date, lift a hold, or touch any gate. The only other reader of plan status, the coach injury page's "plans not linked to an injury" list (`app/coach/athlete-safety/page.tsx:174-177`), lists active plans only, so a finished unlinked plan leaves that list (OBSERVED; intended).

### 25E-F3: the coach's plan view shows every plan answer

`ReturnPlanBlock.tsx` only: `Plan` gains `triggering_event`, `event_date`, `authority_source`, `rest_period_days`, `earliest_return_date`, `medical_clearance_on_file`, `note`, `entered_at` (all already in the GET reply). `isPlan` checks their types, so a reply missing one reads "could not be loaded", never as a blank answer. Shown above the steps in words: event and its date; who set the rest period; rest period in days or "Not set"; earliest return date or "Not set"; medical clearance on file Yes or No; plan note (only when written); started on. `entered_by_account_id` is not rendered (an id). Route unchanged for F3.

## File allowlist (PR a)

- `apps/web/src/server/pilot/safetyFlags.ts` (return-plan section only)
- `apps/web/app/api/pilot/coach/return-to-training/route.ts`
- `apps/web/components/ReturnPlanBlock.tsx`
- `apps/web/src/server/pilot/apiRouteInventory.json` (shared file: the existing POST entry's `notes` names `complete_plan`; gates, roles and mechanical fields unchanged; origin/main merged in before READY)
- tests: `route.test.ts` (same folder), `components/ReturnPlanBlock.test.tsx`, `src/server/pilot/safetyFlags.pg.test.ts` (its `./db` mock gains `withTransaction`), and the plan fixture in `app/coach/athlete-safety/page.test.tsx` (gains the plan fields the stricter `isPlan` needs; no assertion changes)
- this plan file

Open PRs at 2026-12-11 (31 listed with `gh api`): none touches these files except the shared inventory file.

## Named test, negative control, size

- Named pass/fail test: `npx jest app/api/pilot/coach/return-to-training/route.test.ts components/ReturnPlanBlock.test.tsx`. New cases: `complete_plan` finishes an all-advanced plan and writes the audit row; refused for another athlete's plan (404), a non-active plan, a plan with a step left, a plan with no steps (409s, no audit row); athlete and parent refused by the role gate; the block shows each plan answer and "Not set" for an empty one; Finish shows only when every step is advanced, confirms, sends `complete_plan`, and is gone on a finished plan; a reply missing a plan answer reads "could not be loaded".
- `safetyFlags.pg.test.ts` gains: finish refused with a step left / no steps / twice; finish then add step refused. It cannot run in this container (no Postgres, AGENT_KERNEL.md "Running the tests"); CI's migration suites run it.
- Negative control: the new cases run against origin/main's `route.ts`, `safetyFlags.ts` and `ReturnPlanBlock.tsx` and fail; output recorded in the build PR.
- Size: about 50 lines in `safetyFlags.ts`, 45 in the route, 90 in the block, 1 in the inventory: about 190 changed lines outside tests.

## Rules that stay

No role, gate, reader, consent rule or audit meaning changes; holds stay warn-only (OD-2026-10-06-024 as applied at OWNER_DECISIONS.md:2441, OD-2026-11-29-001); the USA Boxing restriction gate is untouched (OD-2026-11-10-002); who writes plans is unchanged; no new warnings; no AI; no migration.

## PR b (after PR a merges; its own plan and GO)

25E-F1 and 25E-F5 under the Overwatch ruling in the brief (adult by stored date of birth, unknown is a minor, OD-2026-10-04-010; read-only own; minors and parents unchanged). Its plan will name the adult's place to show them, re-check OWNER_DECISIONS for a staff-only ruling on these records (searched now: OD-2026-10-04-001 gave athletes read-own injury records over the offered "No, staff only"; no entry found on return-plan steps or past holds for families), and use `app/api/pilot/training-holds/route.ts` as the holds route (see 25E-F5 above).
