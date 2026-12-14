# ADAPT-1 plan: each repeated physical test, beside the training recorded between (CAP-D-009)

Lane ADAPT-1, started by App Overwatch on 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A"; M3 = coaching depth) and OD-2026-12-03-011 ("i want to get
everything started that missing"). Core capability CAP-D-009 "Adaptation"
(domain D Physical development), PARTLY in
`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:35`: "No adaptation
determination (response to load or training over time); no code reads
training_attempts for adaptation".

Read on `origin/main` at `7a4c6e9`. Paths are under `apps/web/` unless shown.
Every file:line below was read there and is OBSERVED unless marked INFERRED.
This file is the plan; nothing is built until "OVERWATCH: GO".

## 1. What already exists

**Physical tests and their results.** All are rows of `pilot.assessments` against a
gym protocol row; none needs a new table.

| Test | Written by | Read back by (module) | Result fields |
|---|---|---|---|
| Countermovement jump height, standing broad jump distance | coach assessments page, `POST /api/pilot/coach/assessments` kind jump | `assessmentResults.listAthleteAssessmentHistory` (`src/server/pilot/assessmentResults.ts:555-575`), kind `jump`, `value` cm | one number, one date |
| 20-m shuttle | test-day form, `POST /api/pilot/coach/test-day` (`src/server/pilot/testDay.ts`) | same history read, kind `shuttle`: `value` = level, `shuttle` = shuttle in that level | level + shuttle, never converted (assessmentResults.ts:40-42) |
| 10-m sprint, 505 (each turning foot), 4 x 10 m shuttle (ATHL-1a, `8bd1e97`) | coach assessments route, POST kind `timed_test` | same history read, kind `timed`, `value` s, `timing.method`, `timing.side` | seconds; method; side |
| Mobility tests (PHYS-1a) | coach assessments route, mobility kinds | `mobilityTests.listMobilityReadings` (`src/server/pilot/mobilityTests.ts:377-395`) | value, unit (deg / cm), side, method |

Skill ratings are also in the history read; they are not physical tests and are
left out of this view.

**What may be claimed about a difference.** `assessmentResults.ts:29-34`: "this module
does not claim a reliability, a minimal detectable change or a retest interval the
gym has not established." ATHL-1a, `:47-51`: "A time is shown as recorded; nothing here
calls one better or worse, and no reliability or smallest real change is claimed."
ATHL-1b (#2531, open, not on main) words a timed difference as "0.06 s less than on
..." and does not compare two times taken different ways
(`src/lib/timedTestChange.ts` on its branch, `7fd95d8`). OD-2026-11-17-010: a club
test-retest study is research only, nothing built. This lane keeps all of that.

**The training records, and the staff gate each already uses.**

| Record | Existing reader | Staff route and gate |
|---|---|---|
| Attendance, `pilot.attendance_reconciled` (CT-13: the one attendance record a figure reads, `attendancePrecedence.ts:5-35`) | `attendancePrecedence.listAthleteAttendanceDays(org, athlete, {from, to})` (`:70-86`), one row per gym day, `status` present / absent / excused; **no caller on main** (grep of `app/`, `src/`, `components/`). The per-athlete staff read in use is `getAttendanceLast28Days` | `GET /api/pilot/coach/athlete-attendance`: roles coach, organization_admin, admin; `requireRole` + `assertActorCanAccessAthlete` (`route.ts:24-33`). Header: per-athlete attendance is for STAFF callers only (`attendancePrecedence.ts:31-35`) |
| Training attempts, `pilot.v_training_attempts_effective` | `trainingAttempts.listAttempts` (newest 200 max, no date filter, `trainingAttempts.ts:276-293`); plus the readers listed in `docs/current/FATIGUE1_PLAN.md` section 1, and since then `sessionStartEnd.ts` and `pressureContactSteps.ts` | `GET /api/pilot/training-attempts`: staff roles coach, organization_admin, admin (and the athlete for self); `requireRole` + `assertActorCanAccessAthlete` (`route.ts:24,31-47`). Module header: no leaderboard, ranking or cross-athlete comparison (`trainingAttempts.ts:17-20`) |
| Training holds, `pilot.training_holds` | `trainingHolds.listTrainingHolds` (`trainingHolds.ts:396-419`; it runs an expiry sweep, a write, before reading); `coachIntelligence.ts`, `athleteInjuries.ts` | `GET /api/pilot/training-holds` staff arm: coach (with `assertCoachReachesAthlete`, an athlete id required) or organization_admin / admin (`route.ts:154-175`). `reason_text`, `reason_category` and `athlete_explanation` are tiered in `privacyTiers.ts:421-490` |
| Rest and away marks, `pilot.athlete_rest_marks` | `restMarks.listRestMarks(actor, ids, from, to)` (`restMarks.ts:216-237`), which itself refuses unless the actor holds an ACTIVE REST_MARK_ROLES membership in the gym; `weeklySessionLoad.ts` | `GET /api/pilot/coach/rest-marks`: `REST_MARK_ROLES` = coach, organization_admin, admin (Jason 2026-11-19, "A: Coach + office", `restMarks.ts:27-41`); reads the last 5 weeks of the roster |

**Every reader of `pilot.assessments`** (grep of `src/server/pilot/` and `app/api/` for
`pilot.assessments`, then the routes that import each module): `assessmentResults`,
`mobilityTests`, `skillRatingWentBack` (route `coach/assessments`, roles coach,
organization_admin, admin, `route.ts:71,103-106`); `testDay` (`coach/test-day`,
`HEIGHT_ROLES` = the same three, `athleteHeights.ts:39`); `intake` and
`intake/domain-get` (the athlete record: organization_admin, coach, athlete, parent,
`domain-get/route.ts:29,37`; this is where an athlete or guardian sees a jump or time);
`blockReview` (`coach/block-review`, the same three); `interventionEvidence`
(`coach/intervention-review`); `assessmentProtocols` (`data-collection-requests`);
`wallDisplayDb`, `wallOfNamesDb` (wall surfaces; `pilot.assessments` is in
`PUBLIC_SURFACE_FORBIDDEN_TABLES`, `privacyTiers.ts:808`). This lane changes none of
them.

**Rulings checked.** OD-2026-11-17-010 (test-retest study: research only);
OD-2026-11-16-006 (fitness-fatigue and ACWR: research definitions, nothing computed);
OD-2026-11-17-004 (rest marks: no reason, no imputed numbers on screen);
OD-2026-10-17-026 (c) (per-athlete attendance: coaches only); OD-2026-12-02-001 (no
Codex). No ruling names adaptation, a responder or CAP-D-009 (grep of
`OWNER_DECISIONS.md` for `adaptation`, `retest`, `CAP-D-009`, `responder`, `improv`;
the only "Improved" labels, OD lines 8978-8985, are for lessons, not tests, and are
not used here).

## 2. What an entry holds, and its words

One **pair** = one athlete, one physical test, two results next to each other in date
order (`administered_on`, then `recorded_at`), of the same:

- test (protocol id);
- turning foot or side (505, mobility; `none` otherwise);
- unit (mobility; degrees and cm are never paired).

Every two neighbouring results of a group make a pair, newest first. A test done once
makes no pair and is listed as "Done once so far".

**The difference, as recorded.**

- Jumps: "2 cm more than on 3 Oct" / "2 cm less than on 3 Oct" / "The same as on 3 Oct".
- Timed tests: the ATHL-1b wording, "0.06 s less than on 3 Oct". Two times taken
  different ways (method) are not compared: "Timed another way on 3 Oct (stopwatch), so
  not compared."
- Mobility: "4 degrees more than on 3 Oct"; two readings taken different ways (method)
  are not compared, the same rule as timed (INFERRED extension of ATHL-1b's rule).
- 20-m shuttle: both results only, "Level 8, shuttle 1 · on 3 Oct level 7, shuttle 3".
  No difference is computed (no conversion to laps; the L60 GO).
- Never "better", "worse", "improved", "declined", "faster", a score, a responder
  label, a trend, a colour as the signal, `--locked`, or any claim that training
  caused a difference.

**The days between.** From the day after the earlier test to the day before the later
test, both inclusive, in gym days (the test days themselves are left out, because a
test result carries a date and no time, so training that day cannot be put before or
after it). For those days, from existing records only:

- **Register:** "Present on 14 days, absent on 2, excused on 1." One row per gym day
  from the reconciled view, so two classes on one day are one day. No marks: "No
  register marks in these days." (never "0 days", which would read as absence).
- **Attempts logged:** "46 attempts logged (reps 30, time 16)." Counted per gym day of
  `attempted_at` (gym time zone), every attempt as logged, any context, from the
  effective view; no made / missed counts, values, notes or reviews. None: "No attempts
  logged in these days."
- **Holds:** "Hold, contact only, 12 Oct to 19 Oct" / "... from 12 Oct, still on" for
  each hold whose days overlap the window: scope and dates only, never reason,
  category, explanation, lift condition, note or who placed it. None: "No holds in
  these days."
- **Rest and away marks:** "Rest, 20 Oct to 24 Oct" / "Away, ..." for each live mark
  overlapping the window. None: "No rest or away marks in these days."
- A read that failed says "Could not be read." and never shows a zero.
- Same-day pair: "Same day, no days between."

**Proposed panel words** (on the coach assessments page, for the chosen athlete):

- Heading: "Between two tests".
- Under it: "Each physical test this athlete has repeated: one result beside the next,
  and the training recorded in the days between, side by side as recorded."
- Always shown, under that: "No reliability, smallest real change or retest interval is
  established for these tests here, so a difference is shown as recorded and is not
  called an improvement or a drop. Nothing here says the training caused it."
- Nothing repeated yet: "No physical test repeated yet. A pair needs the same test done
  twice."
- History cut at its limit: "Older results exist and are not shown here."

## 3. Who reads and who writes

- **Reads:** staff only, `coach`, `organization_admin`, `admin`, who pass
  `assertActorCanAccessAthlete` for that athlete, gym = `principal.organizationId`:
  the gate of `coach/assessments`, `training-attempts` (staff) and
  `coach/athlete-attendance`. The rest-mark part goes through `listRestMarks`, so it
  also keeps that module's active-membership check; if it refuses, that part says
  "Could not be read." and nothing else changes. Athletes, parents, board, platform
  owner: refused (403). Athletes and families see nothing new.
- **Writes:** nothing. No table, no migration, no audit row. The holds part is a
  read-only select (not `listTrainingHolds`, whose expiry sweep writes).

## 4. What I will build

**A. Module `src/server/pilot/retestTraining.ts`** (new).
- Results: `listAthleteAssessmentHistory` (kinds jump, shuttle, timed) and
  `listMobilityReadings`, unchanged.
- A pure `buildRetestPairs(results)` makes the pairs and differences of section 2.
- One read per training record over the span from the earliest window's first day to
  the latest window's last day, then bucketed per window in code:
  `listAthleteAttendanceDays(org, athlete, {from, to})` (reused);
  attempts: `select gym day, metric_kind, count(*) from pilot.v_training_attempts_effective
  where organization_id = $1 and athlete_id = $2 and attempted_at in the span group by
  1, 2` (no other column); holds: `select scope, placed_at, lifted_at, expires_at from
  pilot.training_holds where organization_id = $1 and athlete_id = $2 and` overlapping
  the span; rest marks: `listRestMarks(actor, [athleteId], from, to)` (reused).
- Each training part is read independently; a failure marks that part unavailable.
- Selects and returns no note, reason, explanation, account id, name or id of a hold,
  mark or attempt.

**B. Route `GET /api/pilot/coach/retest-training?athlete_id=<id>`** (new). Roles
`['coach', 'organization_admin', 'admin']`; `requirePrincipal` + `requireRole` +
`assertActorCanAccessAthlete`, gym = `principal.organizationId`. Returns a whitelist
built field by field. `Cache-Control: private, no-store`.

**C. Panel `components/RetestTrainingPanel.tsx`** (new), on
`app/coach/assessments/page.tsx` beside the other panels for the chosen athlete
(import + one element). Draws nothing for an answer about another athlete.

**D. Registration:** `src/server/pilot/apiRouteInventory.json` (one entry) and
`package.json` (one `test:migrations:retest-training` line); shared add-a-line files,
origin/main merged in before READY.

**Not in this lane:** any verdict, responder profile, trend line or model; a session
id; skill ratings; changes to `assessmentResults.ts`, `mobilityTests.ts`,
`trainingAttempts.ts`, `trainingHolds.ts`, `restMarks.ts`, `attendancePrecedence.ts`
or any route that reads them; anything an athlete or family sees.

## 5. Split, file allowlist and size

Estimated ~520 changed lines outside tests and docs, over 400, so two PRs.

**ADAPT-1a (this PR):**

| File | Change | Est. lines |
|---|---|---|
| `src/server/pilot/retestTraining.ts` | new | ~240 |
| `src/server/pilot/retestTraining.test.ts` | new (pure pairs) | test |
| `src/server/pilot/retestTraining.pg.test.ts` | new (the three SQL reads) | test |
| `app/api/pilot/coach/retest-training/route.ts` | new | ~45 |
| `app/api/pilot/coach/retest-training/route.test.ts` | new (the named test) | test |
| `src/server/pilot/apiRouteInventory.json` | one entry | ~30 |
| `package.json` (apps/web) | one pg line | 1 |
| `docs/current/ADAPT1_PLAN.md` | this plan, then build state | docs |

About 316 lines outside tests and docs. No screen calls the route until 1b.

**ADAPT-1b (new draft PR after 1a merges and after ATHL-1b #2531 merges):**
`components/RetestTrainingPanel.tsx` (~200) and its test, `app/coach/assessments/page.tsx`
(import + one element, 2 lines), `app/coach/assessments/page.test.tsx` only if its
fetch mock needs the new path. `page.tsx` and `page.test.tsx` are held by #2531 now,
so 1b is not pushed until #2531 has merged.

**New route:** `GET /api/pilot/coach/retest-training`, roles coach,
organization_admin, admin. No other route, role, gate or `RoleSessionGate` change.
**Migrations:** none. **New table:** none.

**Open lanes:** #2531 holds the assessments page (handled by the split above); #2530,
#2479, #2408, #2364 touch none of these files (file lists read 2026-12-09, re-read
before each push). GAIN-1 and READY-1 have no PR yet.

## 6. The pass/fail test

`cd apps/web && npx jest app/api/pilot/coach/retest-training/route.test.ts` (database
`query` mocked; the real module, `requireRole`, `assertActorCanAccessAthlete` and
`jsonError` run). It passes only if all hold:

- athlete, parent, board and platform_owner get 403; coach, organization_admin, admin
  get 200;
- an athlete the caller cannot reach (other gym, deleted) is refused before any record
  read, and every record read is bound to `principal.organizationId` and the requested
  athlete;
- two jumps give one pair with "2 cm more"; a test done once gives no pair; three
  results give two pairs;
- a 505 left and right are never paired with each other; mobility deg and cm never;
  two timed results taken different ways are shown and not compared; a shuttle pair has
  no difference;
- the window is the days strictly between the two test days: an attempt, register day,
  hold or rest mark on a test day is not counted in it, one the day after is;
- a failed attendance read gives "unavailable", never 0; same for each other part;
- the response carries no note, reason, explanation, lift condition, account id, name,
  attempt id, hold id or mark id (deep key and value scan of a fixture that has them
  all), and no skill rating.

I will watch it go red under: drop `requireRole`; drop `assertActorCanAccessAthlete`;
make the window inclusive of a test day; pair across sides. Also run:
`retestTraining.test.ts`, `apiRouteInventory.convention.test.ts`,
`attendancePrecedence.test.ts`, `npm run typecheck`, eslint on changed files. Not run
locally: `.pg.test.ts` (no Postgres in this container) and the full `npm test` (OOM
here); CI runs them.

**Reviews:** two fresh-context reviewer subagents: (1) who can read what, across
organizations and roles, and that only this athlete's own records in the caller's gym
are read; (2) that every existing reader of assessments (assessments page, test day,
mobility, timed tests), training attempts, attendance and holds still means what it
meant.

## 7. Questions

None. The choices above (window excludes both test days; holds by scope and dates only;
mobility method rule as timed) are stated so Overwatch can change them in the GO.

Checked: `docs/current/OWNER_DECISIONS.md` (grep `adaptation`, `retest`, `CAP-D-009`,
`responder`, `improv`, `rest mark`, `attendance`); `docs/research/` (grep `adaptation`,
`test-retest`, `typical error`: only copyright uses of "adaptation"); `docs/content-review/w4-sizing/W4_SIZING.md` (grep `CAP-D-009`,
`adaptation`: no hit); this brief; `CORE_CAPABILITY_CONFIRM_2026-12.md:35,211`; this PR's
comments (none yet).

## 8. GO, split and build state

**GO.** OVERWATCH on #2534 (comment 7567422107, 2026-12-09): GO for the plan at
`500d577e`, checked against main `f7f9fcdf`. The three stated choices stand (test days
left out of the window; holds by scope and dates only; mobility's method rule follows
ATHL-1b's timed rule). Holds come from a read-only select, never `listTrainingHolds`.
ADAPT-1a as planned. ADAPT-1b starts only after #2535 (the ATHL-1 fix to the
assessments page) merges, gives `RetestTrainingPanel` its own key (for example
`retest-${athleteId}`), and extends #2535's athlete-switching test to the new panel.

**ADAPT-1a (#2534, this PR), as built:** `src/server/pilot/retestTraining.ts` (286
lines), `app/api/pilot/coach/retest-training/route.ts` (49), the
`apiRouteInventory.json` entry (30) and the `package.json` pg line (1); 389 changed
lines outside tests and docs after the review fixes, under 400 (the module came out
about 70 lines over its estimate). Tests: `route.test.ts` (the named test), `retestTraining.test.ts` (the
pairing), `retestTraining.pg.test.ts` (the attempt-count and hold SQL on the real
schema; CI only, no Postgres here). No screen calls the route until 1b.

**Review fixes (two fresh-context reviewers, nothing blocking):**

- *Rest marks reached further than the rest-marks list.* `GET /api/pilot/coach/rest-marks`
  shows a coach marks only for their assigned and covered athletes (`athleteIdsForCoach`);
  an admin sees the gym. This route now does the same: for a coach's other athletes the
  rest-mark part is `not_on_roster` and `listRestMarks` is not called; every other part
  is unchanged (the athlete gate is whole-gym for a coach, issue #1480). Days: the
  rest-marks list reads about 5 weeks around today; this reads marks inside each window
  between two tests, which can be older. Same audience, same kind and days only.
- *Method rule as ATHL-1b's.* A timed or mobility pair is compared only when both methods
  are equal, so a missing method is "not compared" too (strict comparison, as
  `timedTestChanges`).
- *A hold still on with a future expiry* returns no end day (it read as ended before);
  pg case added.
- *Ties within a day* are broken by the record id, as the mobility read does.
- Noted for 1b: a window with no register rows comes back read with all three counts 0;
  the panel says "No register marks in these days.", never "absent on 0".

**ADAPT-1a merged** as `0cbf623` (#2534). #2535 (the ATHL-1 key fix) merged as `e4ec2d8`.

**ADAPT-1b (new draft PR), as built:** `components/RetestTrainingPanel.tsx` (new) reads
`GET /api/pilot/coach/retest-training` for the chosen athlete and draws nothing for an answer
about another athlete. It is placed on `app/coach/assessments/page.tsx` under the mobility
panel with its own key `retest-${athleteId}` (import + one element, the GO's condition).
`app/coach/assessments/page.test.tsx` mocks it like its two siblings and extends #2535's
switching test and the keyed-mount test to the third panel. Words as section 2, with these
small changes the shape needed:
- A pair on neighbouring days reads "Next day, no days between." (section 2 named only the
  same-day case).
- A coach outside the athlete's assigned and covered roster reads "Rest and away marks are
  shown for your own and covered athletes only." (the 1a review fix).
- The shuttle pair says "No difference is worked out for this test; both results are shown as
  recorded."
- Hold types: "Hold on all training" and "Hold on contact work" (the athlete banner's
  meanings, `TrainingHoldBanner.tsx:48-50`); a conditioning-only hold reads "Hold, conditioning
  only (recorded; the app does not act on this hold type)", as the trainingHolds.ts note on
  operational scopes and `app/admin/waiver-status/page.tsx` say (1b review fix).
- Timed tests carry their turning foot in the heading ("turning off the left/right foot"), and a
  result taken another way names the method: "Taken another way on <date> (<method>), so not
  compared." (1b review fixes).
- Each answer is kept with the athlete it belongs to and drawn only while that athlete is still
  chosen; a late answer for an earlier athlete is dropped (1b review fix, two tests).
