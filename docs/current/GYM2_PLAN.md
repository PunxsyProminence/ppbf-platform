# GYM-2: a second gym, built for wrestling

Authority: OD-2026-12-24-005 and OD-2026-12-28-001. First read on `main` `ac828530cde66d64b16e0916a0cfdf7b85eb6ee6`, 2026-12-24; step 1 re-read on `49e61a6e8ffa1f46f9daf6f0e1e9e81c4b322628`, 2026-12-28. Source inspection unless a line says otherwise.

One app, one schema, one set of safety rules. The wrestling gym is an ordinary organization row plus a sport setting, not a copy of the code.

## Step 1: a safe second gym

No real member's record goes into the second gym until step 1 is done, 1a's open routes included.

| PR | What | State |
|---|---|---|
| 1a | Read isolation: `gymIsolationSweep.pg.test.ts` asks every GET route from gym A with gym B's rows present, then gone | PR #3006. 267 of 315 proven, 1 public by design, 47 open (below) |
| 1b | Write isolation: `gymWriteIsolation.pg.test.ts` finds a request that works on each POST, PATCH, PUT and DELETE route, then sends it from gym A | This PR. 202 of 381 proven, 179 open (below) |
| 1c | One login for a person in both gyms, with a gym switch | Next. Jason's answer below. Touches sign-in: two reviewers |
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

### 1b: what the write sweep does, and what is open

Measured 2026-12-28. Every row a request touches is journaled with its gym, then put back. A route is proven when a request that works in gym B, and one that works in gym A, both leave the other gym's rows alone. Each working gym A request is also resent with gym B's ids in its links.

It found one gap, fixed in the same PR: `POST shadow/recommendations` stored any formula result id it was given, so a recommendation about one child could name another child's result, or another gym's. No reader follows that link, so nothing was shown. Thirty-five columns link to a gym's row by id alone (`linksByIdAlone` in the sweep's report); there only the code stops a wrong link.

179 routes are open: the sweep found no request that works, so it cannot tell. Every one was still asked from gym A, and none touched gym B.

**Young people's records, open:** `achievements/independent` (POST), `achievements/milestones` (POST), `admin/accounts/deactivate` (POST), `admin/coach-coverage` (POST), `admin/floor-hours` (POST), `admin/guardian-login` (POST), `admin/memberships` (POST), `admin/portrait-review` (POST), `admin/roster-import` (POST), `admin/staff` (POST), `admin/video-compliance` (POST), `athlete/check-in/body-mass` (POST), `athlete/intake-amounts` (POST), `athlete/intake-log` (POST), `athlete/media-consent` (POST), `athletes/update` (POST), `board/chat` (POST), `calibration/adjudication` (POST), `calibration/annotation-set/submit` (POST), `calibration/body-points/moments` (POST/PUT/DELETE), `calibration/body-points/points` (PUT/DELETE), `calibration/body-points/stance` (PUT/DELETE), `calibration/clips` (POST), `calibration/events` (POST/PUT/PATCH/DELETE), `calibration/gold` (POST), `calibration/held-out-boxers` (POST), `coach/adult-pathway` (POST), `coach/app-notes` (POST), `coach/assessments` (POST), `coach/athlete-body-mass` (POST), `coach/athlete-capacity-notes` (DELETE), `coach/athlete-dose-ranges` (POST), `coach/athlete-intake-amounts` (POST), `coach/athlete-intake-logs` (POST), `coach/athlete-physicals` (POST), `coach/athlete-supplements` (POST), `coach/behaviour-observations` (POST), `coach/behaviour-windows` (POST), `coach/cards` (POST), `coach/class-plans/progress` (DELETE/POST), `coach/class-plans/redate` (POST), `coach/class-plans/start` (POST), `coach/development-block-objectives` (POST), `coach/goal-overlap` (POST), `coach/intervention-review` (POST), `coach/knowledge-ladder` (POST), `coach/return-to-training` (PATCH), `coach/session-block-links` (DELETE), `coach/session-objective-links` (POST/DELETE), `coach/session-objective-outcomes` (POST), `coach/session-staff-notes` (PATCH), `coach/sparring-exposure` (POST), `coach/usab-membership` (POST), `data-collection-requests` (DELETE), `email-alerts/me/address` (POST/PUT), `individual/chat` (POST), `intake/document-link` (POST), `intake/review-action` (POST), `operations/external-competition/entries` (POST), `operations/wrestling-league/roster` (POST), `parent/family-thread-reads` (POST), `parent/message-reads` (POST), `profile/photo` (POST/DELETE), `profile/photo/review` (POST), `progression/gaps/start-day` (POST), `publications/create` (POST), `publications/publish` (POST), `push/subscription` (POST/PUT/DELETE), `scheduler` (POST), `session-scripts/runs/[runId]` (PATCH), `session-scripts/runs/[runId]/athletes` (POST), `shadow/chat` (POST), `shadow/evidence/review` (PATCH), `shadow/family-reply-draft` (POST), `shadow/film-study/proposals` (PATCH/POST), `shadow/formulas/results` (POST), `shadow/library/chunks` (POST), `shadow/library/documents` (POST), `shadow/library/search` (POST), `shadow/recommendations/draft` (POST), `shadow/research-projection` (POST), `shadow/upload` (POST), `shadow/video-analysis` (POST), `stopped-coming` (PUT), `teach-shadow/training-exports` (POST), `video/[videoId]/release` (POST), `video/[videoId]/tags` (POST/PATCH/DELETE), `video/review-link` (POST), `video/scan-review` (POST), `video/upload` (POST), `workout-templates/issue` (POST).

**Gym settings, library and tools, open:** `admin/accounts/microsoft-unbind` (POST), `admin/accounts/repair-auth-provider` (POST), `admin/accounts/revoke` (POST), `admin/content-import` (POST), `admin/gear` (POST), `admin/gear-vendors` (POST), `admin/gym-photos` (POST/DELETE), `admin/learning-policies` (POST), `admin/local-findings` (PATCH), `admin/organization-profile` (POST), `admin/program-phases` (POST), `coach/behaviour-keys` (PATCH), `coach/credentials` (POST), `coach/development` (PATCH), `coach/doctrine` (PATCH), `coach/parent-resources` (PATCH), `coach/regression-library/easier-links` (POST), `drill-library` (PATCH), `drills/promote` (POST), `drills/proposals` (POST), `drills/proposals/review` (POST), `email-alerts/gym` (PUT), `gym-tablet/idle` (PUT), `gym-tvs/[tvId]/session` (POST), `rabbit-holes/post` (POST), `rabbit-holes/update` (POST), `room-names` (PUT), `session-scripts` (PATCH/POST), `session-scripts/runs/[runId]/timer` (POST), `shadow/feedback` (POST/PATCH), `shadow/film-study/diagnostic` (POST), `shadow/library/archive-original` (POST), `shadow/library/pdf-text` (POST), `shadow/library/review-flags` (PATCH), `shadow/library/sources` (POST), `shadow/research-submissions` (POST), `shadow/unlocks` (POST), `teach-shadow/labeller-pin` (PUT/DELETE), `teach-shadow/labelling-mode` (POST/PUT/DELETE).

**Sign-in, platform owner or signed out, open:** `admin/bootstrap` (POST), `admin/bootstrap/platform-owner-microsoft` (POST), `auth/activate` (POST), `auth/change-pin` (POST), `auth/dev-sign-in` (POST), `auth/login` (POST), `auth/logout` (POST), `auth/logout-all` (POST), `auth/magic-link/consume` (POST), `auth/magic-link/request` (POST), `auth/password/login` (POST), `auth/password/set` (POST), `auth/session` (POST), `payments/webhook` (POST), `platform/organizations` (POST), `platform/organizations/assign-admin` (POST), `platform/organizations/memberships` (POST), `platform/organizations/status` (POST), `platform/organizations/transfer-admin` (POST), `platform/staff` (POST), `platform/users/create` (POST), `platform/users/master-shadow-access` (POST), `platform/users/microsoft-unbind` (POST), `platform/users/status` (POST), `public-interest` (POST), `shadow/jobs/process` (POST), `tv/pair` (POST).

### 1c: one login, a gym switch

Jason, 2026-12-28 (OD-2026-12-28-001): a person in both gyms has one login. This replaces App Overwatch's reading in PR #3006 (comment 8036853595) for two gyms only.

What is there: `pilot.organization_memberships` holds one role per person per gym, and a session carries its gym and takes its role from that gym's membership (`auth.ts` `resolvePrincipal`; `sessionRoleFromMembership.pg.test.ts`). Both sweeps run on such people.

What is missing:

- A switch. Every sign-in mints the session in the account's home gym, and no route changes it.
- A safe way to add a second membership. `/api/pilot/platform/organizations/memberships` moves the login's home gym instead, `/api/pilot/platform/staff` refuses a login that exists in another gym, and an athlete's login is refused a second gym.
- Code that treats the home gym as the only one. By a text count, 43 statements in 28 files match on `accounts.organization_id`. Seen in the sweep: a coach whose home is gym A is not an active coach in gym B for `admin/coach-coverage`. Each needs reading before the switch ships.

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
