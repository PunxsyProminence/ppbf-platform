# RETURN-1 PR b plan: an adult reads their own return-to-training stages and past training holds

Read-only plan. No code until "OVERWATCH: GO". Checked at origin/main
`1e1478a96f6ad0a131052f7f6d10d3a2d8114a55` (2026-12-12), after PR a
(#2626, merged `50475f0`). Paths under `apps/web`.

Overwatch ruling in the brief (technical, not Jason's): an adult athlete (18 or over by stored date of birth; unknown counts as a minor, OD-2026-10-04-010) may read their own return-plan stages and their own past holds, read-only, in plain words; minors and parents are unchanged.

## Findings at origin/main 1e1478a

| Finding | At origin/main (OBSERVED) |
|---|---|
| 25E-F1 adult cannot see their return stages | CONFIRMED. `app/api/pilot/athlete/injuries/route.ts:36-47` (`familyRow`) sends date, area, type, context, who reported, expected and actual return; no plan or step. The steps render only in the coach block (`components/ReturnPlanBlock.tsx`, coach route `app/api/pilot/coach/return-to-training/route.ts`, `SHADOW_PHI_ROLES`). |
| 25E-F5 adult cannot see past holds | CONFIRMED, at `app/api/pilot/training-holds/route.ts:132-141` (the brief's `app/api/pilot/athlete/training-holds/route.ts` is not in the repo; Overwatch agreed this path on #2626). The athlete branch returns the active hold only (`:139-140`); lifted and expired holds are read only by staff, shown by `components/PastTrainingHolds.tsx` on `/coach/sports-medicine` (`:112-115` fetch with `athlete_id`). |

Neither is fixed already.

## Rulings checked (no CONFLICT)

- OD-2026-10-04-001: athletes and linked guardians read their own injury records, read-only, staff notes hidden ("Yes, read-only own" over the offered "No, staff only"). OD-2026-10-04-008: the family field set. Neither names return-plan steps or past holds.
- `training-holds/route.ts:32-51` (owner decisions 2026-08-06, 2026-08-19): athletes and guardians read their OWN hold in the athlete-safe projection, never `reason_text`. The Sports Medicine board's 2026-08-15 rule (kept by OD-2026-10-04-001): holds "with athlete-safe explanations ONLY".
- Searched `docs/current/OWNER_DECISIONS.md` for a staff-only ruling on return-to-training plans, steps or past holds ("return-to-training", "return plan", "rtt", "past hold", "lifted hold", adult read/see/own patterns): none found.
- The brief's round-22 open question (adults reading other coach records): its text was not found in OWNER_DECISIONS.md, ACTIVE_WORK.md or a PR search (`"QUESTION FOR Jason" adult coach records`, `"22D-F5"`). Per the brief it does not block unless its words cover these records; if Overwatch has its words and they do, say so and that part stops.
- Precedent for the shape: ADULTTESTS-1 (#2548, `e25c9be`), `app/api/pilot/athlete/assessments/route.ts:144-152` `isAdultHere`: athlete role only, live athlete row, `isMinor(dob)` on the gym's day, an allowlisted answer, the date of birth never leaves the function.

## Fix

### 25E-F1: return stages, in the athlete injuries route (adult athlete only)

- Route `app/api/pilot/athlete/injuries/route.ts`: when `principal.role === 'athlete'` and the athlete is an adult (an `isAdultHere` read as in the assessments route: live row in this gym, `isMinor(to_char(dob))` false), the answer gains `return_plans`: the athlete's own plans (`listReturnToTrainingPlans(org, { athleteId })`, newest first) with their steps (`listReturnToTrainingSteps`), built field by field from an allowlist:
  - plan: `triggering_event`, `event_date`, `status` (active, completed, cancelled);
  - step: `week_number`, `intensity_label` (the coach's own words for the week's ceiling, the step itself), `permitted_contact`, `permitted_scale_level`, `done_on` (the advanced date, day only), `current` (the earliest not advanced, on an active plan only).
  - Not sent (Q1 below): the coach's step notes (`planned_note`, `advancement_note`), the plan note, `authority_source` (can name a physician), rest days, clearance on file, every account id, who advanced.
  - If the plans or steps read fails, the injuries answer still comes back, with `return_plans_unavailable: true` and no `return_plans` (the assessments route's mobility pattern), so a failed stage read never hides the injury list and never reads as "no plan".
  - A parent, a minor athlete and an athlete with an unknown date of birth get today's answer exactly (no new key). The adult check runs only for the athlete role. The parent path, the role gate and `assertActorCanAccessAthlete` are unchanged.
- `components/MyInjuries.tsx` (the adult's place; mounted for the athlete at `AthleteWorkspace.tsx:4515`, Bio / check-in tab, with no `athleteId`, and for a guardian on `/parent/safety` with the child's id): when the answer carries `return_plans`, a "Return to training" part after the injury list, in plain words, for example "Injury, 9/1/2026 · In progress", then "Week 2: Bag work only · Contact: Light technical · This week" / "Done 9/9/2026" / "Coming up". A plan with no steps: "No weeks written yet." When `return_plans_unavailable`: "Your return-to-training plan could not be read right now. Ask your coach." With neither key (a parent, a minor), nothing new renders. `AthleteWorkspace.tsx` is not touched (three open PRs hold hunks of it: #2631, #2639, #2652).

### 25E-F5: past holds, in the training-holds route (adult athlete only)

- Route `app/api/pilot/training-holds/route.ts`, athlete branch only: with `?past=1`, an adult (same `isAdultHere` check) gets `past_holds` beside today's `hold`: their lifted and expired holds (`listTrainingHolds(org, { athleteId })` minus active), newest first, each by allowlist: `scope`, `athlete_explanation`, `lift_condition_text`, `placed_at`, `status` (lifted or expired), `ended_at` (`lifted_at` for lifted, `expires_at` for expired). Never `reason_text`, `reason_category`, `lift_note`, who lifted, or any id (the same athlete-safe set the coach's past-holds list renders, `PastTrainingHolds.tsx:9-19`). A minor, an unknown date of birth, or no `past=1`: today's answer exactly. The parent and staff branches are unchanged.
- `components/PastTrainingHolds.tsx`: a self mode (no `athleteId`), used only by `MyInjuries` when its own answer showed an adult (`return_plans` or `return_plans_unavailable` present), so a minor never gets a new section or line. It reads `?past=1` on mount (no closed button: a button that opens to nothing for a minor would be a control that does nothing); words in second person: "Past training holds", "You have no lifted or expired holds.", each hold: "{what stopped} · placed {date} · Lifted {date}" / "Expired {date}", "What you were told: …", "The path back was: …"; a failed read: "Past holds could not be read just now. This is not a statement that there were none." with Check again (the coach mode's own words). Coach mode unchanged.

### Privacy registry (shared add-a-line file)

`src/server/pilot/privacyTiers.ts` gains entries for `return_to_training_steps.planned_note`, `return_to_training_steps.advancement_note` and `return_to_training_plans.authority_source` (tier `organization`, enforced by the athlete injuries route's allowlist), and `training_holds.lift_note` if not present, enforced by the training-holds route's past-hold allowlist; `privacyTiers.test.ts` if it pins the list. #2629 also touches both files: lines added on both sides, origin/main merged in before READY.

## Rules that stay

No role or gate change: `requireRole(['athlete','parent'])` and `assertActorCanAccessAthlete` on the injuries route, the training-holds role branches, and `SHADOW_PHI_ROLES` on the coach route are untouched; the adult check only narrows what an athlete receives. No write, no audit row (read-only, as the sibling athlete reads write none). Holds stay warn-only (OD-2026-10-06-024 as applied at OWNER_DECISIONS.md:2441); the USA Boxing restriction gate is unchanged (OD-2026-11-10-002); who writes plans and holds is unchanged; no new warning; no AI; no migration. Minors and parents: no change in any answer or screen.

## File allowlist (PR b)

- `apps/web/app/api/pilot/athlete/injuries/route.ts`
- `apps/web/app/api/pilot/training-holds/route.ts` (athlete branch only)
- `apps/web/components/MyInjuries.tsx` (the adult's place)
- `apps/web/components/PastTrainingHolds.tsx` (self mode)
- `apps/web/src/server/pilot/privacyTiers.ts` (+ `privacyTiers.test.ts` if needed), shared
- `apps/web/src/server/pilot/apiRouteInventory.json` (notes of the two GET entries), shared
- tests: `app/api/pilot/athlete/injuries/route.test.ts`, `app/api/pilot/training-holds/route.test.ts`, `components/MyInjuries.test.tsx`, `components/pastTrainingHolds.test.tsx`
- this plan file

`safetyFlags.ts` and `trainingHolds.ts` are read through their existing exports; no change planned.

## Named test, negative control, size

- Named pass/fail test: `npx jest app/api/pilot/athlete/injuries/route.test.ts app/api/pilot/training-holds/route.test.ts components/MyInjuries.test.tsx components/pastTrainingHolds.test.tsx`. New cases: adult athlete gets `return_plans` with only the allowlisted fields (a planted note, authority, rest days, clearance and ids absent from the body); a 17-year-old, an unknown date of birth, an unreadable date, a parent of an adult and a parent of a minor get today's body exactly; a failed step read gives `return_plans_unavailable` with the injuries intact; adult `?past=1` gets lifted and expired holds by allowlist (planted `reason_text`, `reason_category`, `lift_note`, lifter absent), never the active one twice; minor or unknown with `?past=1` gets today's body; parent and staff branches unchanged; `MyInjuries` renders stages and past holds only from an adult answer, nothing new for a parent or minor answer, the unavailable line, and the past-holds failure line.
- Negative control: the new cases against origin/main's source fail; output recorded in the build PR.
- Size: about 60 lines in the injuries route, 45 in the holds route, 70 in `MyInjuries`, 50 in `PastTrainingHolds`, 20 in the registry and inventory: about 245 changed lines outside tests.

## Questions

QUESTION FOR App Overwatch (Q1): which return-plan step fields reach the adult athlete? A (recommended): week, the coach's ceiling words, contact level, scale level when set, done date / this week / coming up, and the plan's event, date and state; no coach notes, no authority, no rest days or clearance, no names or ids. B: also the coach's step notes (planned and advancement notes). Plain English: should an adult see the coach's written notes on each week, or only the weeks themselves? A keeps staff-written notes on the staff side, as injury staff notes are (OD-2026-10-04-001).

QUESTION FOR App Overwatch (Q2): does an adult's past hold name who placed it? A (recommended): no; the same athlete-safe set the coach's past-holds list shows (what stopped, the sentence for the athlete, the path back, when it began and ended). B: yes, the family name reader as on the current hold (owner decision 2026-08-19, `familyHoldPlacerName`). Plain English: the current hold names a coach to ask; a finished hold has nothing left to ask about.

Checked, not answered in: OWNER_DECISIONS.md (searches above), CLOUD_LANE_RULES.md, the brief, #2626's OVERWATCH comments, the coach past-holds component's header.
