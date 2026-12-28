# GYM-2: a second gym, built for wrestling

Authority: OD-2026-12-24-005. First read on `main` `ac828530cde66d64b16e0916a0cfdf7b85eb6ee6`, 2026-12-24; step 1 re-read on `49e61a6e8ffa1f46f9daf6f0e1e9e81c4b322628`, 2026-12-28. Source inspection unless a line says otherwise.

One app, one schema, one set of safety rules. The wrestling gym is an ordinary organization row plus a sport setting, not a copy of the code.

## Step 1: a safe second gym

No real member's record goes into the second gym until step 1 is done, 1a's open routes included.

| PR | What | State |
|---|---|---|
| 1a | Read isolation: `gymIsolationSweep.pg.test.ts` asks every GET route from gym A with gym B's rows present, then gone | PR #3006. 267 of 315 proven, 1 public by design, 47 open (below) |
| 1b | Write isolation: the same two gyms, every POST, PATCH, PUT and DELETE route; gym B's rows must not change, and no answer may carry them | Next. `POST /api/pilot/intake/domain-get` reads medical intake and waivers, so it belongs here |
| 1c | A person in both gyms: a separate login per gym | Applied ruling below. Touches sign-in |
| 1d | Each gym's own name on its own screens | Next |

### 1a: the 47 GET routes the sweep does not prove

Measured 2026-12-28. Not proven is not leaking: gym A's answers held still on all of them. It means gym B's own answer never depended on its rows, so the sweep cannot tell. 1a is not done for a route until it is proven, or its queries are read by hand and noted here.

**Young people's records, read by hand 2026-12-28 (SOURCE-INSPECTED: the query that fetches the record takes the session's organization; not every helper around it was read):** `admin/portrait-review/photo/[accountId]`, `profile/photo/[accountId]`, `profile/card/coach-photo`, `athlete/assessments`, `coach/barrier-attendance`, `coach/cards`, `shadow/family-reply-draft`, `shadow/video-analysis`, `teach-shadow/footage/[videoId]/stream`, `video/refused-team-clips`.

**Young people's records, still open:** `admin/track-assignments`, `calibration/gold`, `coach/session-block-links`, `coach/session-objective-links`, `nutrition-information`, `progression/suggestions`, `tv/session`.

**Gym settings and staff, still open:** `admin/capabilities`, `admin/credentials`, `admin/gym-capabilities`, `admin/gym-photos`, `email-alerts/gym`, `email-alerts/me`, `gym-photos`, `gym-photos/[slot]`, `push/subscription`, `room-names`, `shadow/capabilities`, `shadow/library/archive-original`, `shadow/library/review-flags`, `shadow/research-bridge/export`, `shadow/research-bridge/session-export`, `teach-shadow/labelling-mode`.

**Always the operating gym, signed in or not (1d):** `announcements/public`, `floor-hours/public`, `wall`.

**No gym's records, or platform owner only:** `auth/magic-link/consume`, `auth/microsoft/callback`, `auth/microsoft/start`, `ops/readiness`, `payments/connect/callback`, `payments/connect/start`, `platform/gym-summary`, `platform/organizations`, `platform/overview`, `platform/staff`, `shadow/models`.

### 1a: athlete tables no GET answer showed

Of 118 tables that name an athlete, 94 changed an answer when gym B's rows were there. These 24 did not (`PPBF_ISOLATION_EVERY_TABLE=1`): `app_note_events`, `assessments`, `athlete_competence`, `athlete_earned_choices`, `athlete_earned_item_display`, `athlete_floor_plans`, `athlete_pathway_minor_allowances`, `athlete_reached_out_marks`, `athlete_release_restrictions`, `athlete_weight_cut_plans`, `behaviour_observations`, `behaviour_observations_drafts`, `capture_participants`, `knowledge_ladder_snapshots`, `medical_intake`, `nutrition_recovery_alerts`, `nutrition_recovery_rule_runs`, `progression_gap_start_day_attempts`, `retained_media_consent_restrictions`, `session_load`, `shadow_formula_baseline_snapshots`, `shadow_formula_observations`, `skill_rating_pair_reviews`, `waivers`. `shadow_message_citations` names no athlete and showed no text either; its join carries the organization (`shadowConversations.ts`).

### 1c: a separate login per gym

App Overwatch applied OD-2026-10-01-007 item 2 to this work (PR #3006, comment 8036853595): a person in both gyms uses two emails, one account each. No gym switch is built. Jason can override it.

What is there: the platform desk's `/api/pilot/platform/organizations/memberships` (`auth.ts` `upsertOrganizationMembership`) **moves** a login's home gym when it names another gym, and leaves the old membership active. `/api/pilot/platform/staff` refuses a login that exists in another gym. An athlete's login is refused a second gym. So 1c is: stop the memberships route moving a login by accident, and say plainly on the invite screen that the second gym needs a second email.

### 1d: each gym's name

`pilot.organization_profiles` holds one profile per gym, but `app/layout.tsx` always loads the operating gym's (`OPERATING_ORGANIZATION_ID`, `organizationProfileStore.ts`), signed in or not.

## Step 2: wrestling setup

A sport setting per gym that chooses its starting sport, contact levels, coach certifications, SHADOW wording and safeguarding words. Found so far:

- `disciplineSeeds.ts` registers wrestling for every new gym, inactive.
- `session_scripts`, `drill_library` and `cohort_definitions` default `discipline` to `boxing`.
- Contact levels stop at `controlled_sparring` and `open_sparring`; there is no live-wrestling level.
- `clearanceTypeSeeds.ts` gives every new gym a USA Boxing coach certification.
- The SHADOW chat and film-study prompts describe boxing.
- `shadowDisclosure.ts` tells sport talk from harm with boxing words. INFERRED: ordinary wrestling talk may file as harm. This is a safeguarding change and gets its own PR and review.

## Step 3: wrestling tools

Drills, practice plans, weigh-ins, matches and results. The wrestling league tables hold seasons, events and a roster only; their migration says the rest must come from a real league's requirements, so this step starts with those, not with a guess.
