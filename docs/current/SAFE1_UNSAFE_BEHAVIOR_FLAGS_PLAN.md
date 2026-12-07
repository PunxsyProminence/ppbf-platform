# SAFE-1 plan: unsafe-behaviour flag types (CAP-K-007)

The plan as GO'd on PR #2481 (App Overwatch, 2026-12-07: "GO for SAFE-1 as
planned"; question 1 answered A; the four types accepted). Built in the same PR;
where the build differs from the plan text, section 8 says so.
Base: `origin/main` at `1537481c70d94cf053c0df03e1dbd420049f4ca7` (after #2478).
Paths are under `apps/web/` unless shown. Labels: OBSERVED = read in the file at
that line; INFERRED = my reading.

## 1. What exists (re-checked on the base above)

- `POST /api/pilot/safety-flags` (`app/api/pilot/safety-flags/route.ts:118-208`):
  roles `organization_admin`, `admin`, `coach` (:22, :121); a coach must name an
  athlete and reach them through `assertCoachReachesAthlete` (:160-171);
  `triggered_by` is always `human_entry`, never client-supplied (:177);
  `flag_code` is any non-empty string (:136-138). OBSERVED.
- `raiseSafetyFlag` (`src/server/pilot/safetyFlags.ts:122-163`) is the only
  writer of `pilot.safety_flags` in app code, and the route is its only caller
  (grep over `apps/web` for `raiseSafetyFlag` and `insert into pilot.safety_flags`,
  tests excluded). OBSERVED.
- `flag_class` is only `system_guidance | external_rule` (`safetyFlags.ts:34`);
  `flag_code` is free text in the table
  (`infra/azure/pilot_slice_postgres_safety_flags_migration.sql:57`). OBSERVED.
- The queue page `app/admin/safety-flags/page.tsx` (roles `coach`, `admin`, :139)
  lists open flags and resolves them (PATCH). It has **no form that raises a
  flag**; no page in `app/` POSTs to the route (grep for `api/pilot/safety-flags`).
  It renders `flag.flag_code` raw (:220). OBSERVED.

## 2. Where the type list comes from

Searched `docs/` (archive excluded), `docs/research/`, `docs/content-review/`,
`PRODUCT_CAPABILITIES.json`, `behaviorStandards.ts` and
`docs/current/OWNER_DECISIONS.md` for "unsafe behavio(u)r", "code of conduct",
"gym/safety/sparring rules", "conduct". **No document defines a list of unsafe
behaviours.** Module 083's file is an empty scaffold
(`docs/capabilities/modules/083-unsafe-behavior-flag-engine.md:1-21`);
`behaviorStandards.ts:20-28` is a recognition list (good conduct), not unsafe
conduct. OBSERVED.

So, per the brief, **a proposed list for Overwatch to check**. Each type is
worded from safety stop rules already in the drill library
(`seed-data/drill-library/seed_drill_stop_rules.csv`, `rule_kind = safety`) or
the Friday Sparring Coach Sheet's safety reminders as quoted in the repo:

| code | label | source (file:line) |
|---|---|---|
| `unsafe_behavior.contact_above_level` | Contact above the level set | `seed_drill_stop_rules.csv:319` "Stop the round when contact rises above the level the coach set for this drill." (63 safety rules carry it); `:441` "touches turn into pushes or strikes" |
| `unsafe_behavior.uncontrolled_punching` | Punches not controlled / emotion took over | `seed_drill_stop_rules.csv:454` "Stop the round when punches stop being controlled or emotion takes over the exchanges..." (8 rules); `:477` "exchange escalates on ego"; DOC-091 Safety reminders "controlled punches" (`docs/content-review/lane2-drills/doc-091.md:251`) |
| `unsafe_behavior.partner_role_broken` | Partner went past the pace or role set | `seed_drill_stop_rules.csv:533` "the partner's work rises above the pace and contact set for the round" (4); `:323` "the partner's pressure rises above the pace" (2) |
| `unsafe_behavior.ignored_coach_command` | Did not follow the coach's command | Friday sheet safety reminder "follow coach commands immediately" (`docs/content-review/typed-lines/TL-3a.md:48`) |

Four types, no "other": a type outside the list is still filed the way it is
today, with a free-text code through the same route. The codes are snake_case
under one `unsafe_behavior.` prefix so `pilot.v_flag_calibration` (which groups by
`flag_code`) counts each type separately. INFERRED.

## 3. What I will build (one PR)

1. **New `src/server/pilot/unsafeBehaviorFlags.ts`** (about 45 lines): the fixed
   list above (code, label, source note), `isUnsafeBehaviorFlagCode(code)`,
   `unsafeBehaviorLabel(code)`. Pure, no database, no import of anything that
   reads athlete data.
2. **`src/server/pilot/safetyFlags.ts`** (about 15 lines in `raiseSafetyFlag`):
   a code that starts with `unsafe_behavior.` must be one of the four, else a
   `ValidationError` (400, `SAFETY_FLAG_UNKNOWN_UNSAFE_BEHAVIOR_TYPE`); and such a
   code requires `triggeredBy = 'human_entry'`, else a `ValidationError`, the
   same pattern as `MEDICAL_HUMAN_ONLY_FLAG_CODES` (:129-134). This writes the
   brief's rule "flags are entered by people, not raised by AI" into the one
   writer. Codes without the prefix behave exactly as today.
3. **`app/admin/safety-flags/page.tsx`** (about 130 lines):
   - a "Raise an unsafe-behaviour flag" button; clicking it opens a form with
     athlete, type (the four labels), severity (the three existing values,
     default `advisory`, the table's default), and "What happened" (optional,
     sent as `trigger_detail`, as the route already accepts). It POSTs to the
     existing route with `flag_class: 'system_guidance'` and the chosen code.
     Server errors show in the existing `alert--warning` banner.
   - the athlete list is loaded only when the form opens, from the existing
     `GET /api/pilot/athletes/list` (see Q1). A coach gets their gym's roster,
     an organization admin the organization's: the same set the POST gate
     admits (`athletes/list/route.ts:79-82`, `safety-flags/route.ts:38-41`).
   - on the queue, a flag whose code is in the list shows
     "Unsafe behaviour: <label>" instead of the raw code. Other codes are shown
     as today.

Not changed: the route file, its roles, its gates, GET/PATCH, what GET returns,
the safety-review page, the escalation ladder, `behaviorStandards.ts`.

## 4. Allowlist

- `apps/web/src/server/pilot/unsafeBehaviorFlags.ts` (new)
- `apps/web/src/server/pilot/unsafeBehaviorFlags.test.ts` (new)
- `apps/web/src/server/pilot/safetyFlags.ts`
- `apps/web/app/admin/safety-flags/page.tsx`
- `apps/web/app/admin/safety-flags/page.test.tsx`
- `docs/current/SAFE1_UNSAFE_BEHAVIOR_FLAGS_PLAN.md` (this file)

No route, role, gate or migration change. No registration file.
`apps/web/e2e/support/adminNarrowFixtures.ts` only if an e2e suite for the page
needs the athletes-list fixture (I will say so before touching it).

## 5. Test (pass/fail)

`cd apps/web && npx jest src/server/pilot/unsafeBehaviorFlags.test.ts app/admin/safety-flags/page.test.tsx`

- unit: each listed code is accepted by `raiseSafetyFlag` (db mocked) with
  `human_entry`; an unknown `unsafe_behavior.*` code is refused 400; a listed
  code with `shadow_inference` or `rule_evaluation` is refused; a non-prefixed
  free-text code is accepted as before.
- page: the form sends `flag_class: 'system_guidance'`, the chosen code and
  athlete; the roster is not fetched until the form opens; a listed code on the
  queue shows its label.
- each guard watched red under a mutation (delete the prefix check; delete the
  human-entry check) before READY.
- also `npm run typecheck` and `npm run lint` locally; CI for the rest.

## 6. Size

About 190 changed lines outside tests (45 + 15 + 130), about 200 lines of tests.

## 7. Questions

See the PR body ("QUESTION FOR App Overwatch"). Answered A by Overwatch.

## 8. As built (differences from the text above)

- Raise errors show in an `alert--warning` inside the form, not in the
  queue's banner, so the banner's "Flags may exist that are not shown here"
  is never added to a form error. If the flag is raised but the queue cannot
  be read again, the banner says the flag was raised.
- Only `athlete_id` and `full_name` are kept from the roster response.
- Cancel is disabled while a raise is saving.
- The prefix check ignores letter case and leading spaces.
- The page change is about 165 lines, not 130.
