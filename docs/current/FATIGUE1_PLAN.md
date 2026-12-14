# FATIGUE-1 plan: start and end of a session, from the athlete's own attempts (CAP-D-021)

Lane FATIGUE-1, started by App Overwatch on 2026-12-09 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Core capability CAP-D-021 "Fatigue decay" (domain D Physical
development), PARTLY in `docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:41`.

Read on `origin/main` at `a448f67`. Paths are under `apps/web/` unless shown.
Every file:line below was read there and is OBSERVED unless marked INFERRED.
This file is the plan; nothing is built until "OVERWATCH: GO".

## 1. What already exists

**The record.** `pilot.training_attempts` (`infra/azure/pilot_slice_postgres_training_attempts_migration.sql:27-52`):
one row per attempt, `context_type`, `context_id` (free text, null allowed, :33),
`metric_kind`, `direction` (`at_least` / `at_most`), `target_value`,
`achieved_value`, `made` (computed, null when there is no target), `attempted_at`.
Times are `at_most`, everything else `at_least` by default
(`src/server/pilot/trainingAttempts.ts:81-88`); `made` is computed from the
stored direction (`:176-182`). Every reader reads the effective view
`pilot.v_training_attempts_effective`: a coach's correction replaces the values,
a current dispute makes target, achieved and made all null
(`infra/azure/pilot_slice_postgres_training_attempt_reviews_migration.sql:168-182`).
A partly-done mark sits beside an attempt in `pilot.training_attempt_partials`.
The module header forbids any leaderboard, ranking or cross-athlete comparison
(`trainingAttempts.ts:17-20`; migration :19-22).

**Finding that changes the brief's reading: no screen records a session id.**
The coach attempt log posts `athlete_id, metric_kind, context_type, target_value,
achieved_value, note` and no `context_id` (`app/coach/attempt-log/page.tsx:471-479`);
the athlete's own log posts `context_type: 'open_floor'` and no `context_id`
(`components/AthleteAttemptLog.tsx:38,197-200`). Only the API accepts one
(`app/api/pilot/training-attempts/route.ts:58,108`). So an attempt a coach logs
with context "session" carries no id to group by (grep of `app/` and
`components/` for `context_id` in the attempt screens: no hit). This is
Question 1 below.

**Every reader of training attempts and its gate** (grep of `src/server/pilot/`
for `training_attempts` / `v_training_attempts_effective`, then the routes that
import each module):

| Reader (module) | Route | Roles | Athlete gate | Reads |
|---|---|---|---|---|
| `trainingAttempts.listAttempts` | `GET /api/pilot/training-attempts` (`route.ts:23,31-47`) | coach, organization_admin, admin, athlete (own only) | `assertActorCanAccessAthlete` | rows |
| `trainingAttempts` review reads | `GET/POST /api/pilot/training-attempts/review` (`review/route.ts:27`) | coach | same | one attempt + reviews |
| `falseProgress.getTransferReadout` | `GET /api/pilot/coach/transfer-check` (`route.ts:22-35`) | coach, organization_admin, admin | same | counts per metric |
| `athleteIntelligence` (calls `listAttempts`) | `GET /api/pilot/coach/athlete-intelligence` (`route.ts:34-43`) | coach, organization_admin, admin | same | rows |
| `athleteDrillExposure` | `GET /api/pilot/coach/athlete-drill-exposure` (`route.ts:21-31`) | coach, organization_admin, admin | same | rounds counts |
| `blockReview` | `GET /api/pilot/coach/block-review` (`route.ts:60,70,77-94`) | coach, organization_admin, admin | the athlete comes from a block the caller can read (`getDevelopmentBlock(principal, …)`), never the request | day + context only |
| `progressionSuggestions` (via `getTransferReadout`) | `/api/pilot/progression/suggestions` (`route.ts:29-44`); `/gaps`, `/gap-justification` (`gap-justification/route.ts:29,38`) | suggestions: staff; gaps and gap-justification GET also athlete, parent | suggestions: the caller's roster; the others `assertActorCanAccessAthlete` | transfer counts only |
| `interventionEvidence` | `/api/pilot/coach/intervention-review` (`route.ts:50`) | coach, organization_admin, admin | same | existence check |
| `independentExecutions` | `/api/pilot/achievements/independent` (`route.ts:40`) | readers incl. athlete, parent | same | existence/join |
| `behaviourObservations` | `/api/pilot/coach/behaviour-observations` etc. (`route.ts:24`) | coach, organization_admin, admin | same | one attempt's time |
| `sessionAutoClose` | `GET /api/pilot/sessions/list` (`route.ts:14`) | organization_admin, coach, athlete | same | latest timestamp only |

The staff readers that hand a coach an athlete's attempt **values**
(transfer-check, athlete-intelligence, athlete-drill-exposure, training-attempts
for staff) all use `['coach', 'organization_admin', 'admin']` +
`requireRole` + `assertActorCanAccessAthlete`, with `principal.organizationId`
as the gym. Their pages use `RoleSessionGate allowedRoles={['coach', 'admin']}`
(`app/coach/transfer-check/page.tsx:118`, `attempt-log/page.tsx:500`,
`athlete-intelligence/page.tsx:289`). This lane uses exactly that gate. No new
reader module of another record type, no new role.

**Closest existing reading.** The transfer check (`src/server/pilot/falseProgress.ts`)
reads one athlete's effective attempts over a window (`TRANSFER_WINDOW_DAYS = 60`, :23),
drops disputed and partly-done attempts from makes and misses (:94-111), and
needs at least 3 attempts on a side before it says anything
(`MIN_ATTEMPTS_PER_SIDE = 3`, :27; "a thin record never produces a flag", :47-49).
This lane reuses that minimum and window, and does not change that module.

**The fatigue pieces the brief names.** SKILL-11 "Skill Under Fatigue" is a
coach's 1-5 rating (`src/server/pilot/skillFamilies.ts:64`). The
behaviour-observation POST accepts a fatigue context
(`app/api/pilot/coach/behaviour-observations/route.ts:102`) but no screen sends
one (CONFIRM-XW, `CORE_CAPABILITY_CONFIRM_2026-12.md:41`). **Not shown beside
the view, and the POST is not wired** (recommended): a rating beside a
start/end comparison reads as the reason for it, and this view says what
changed, never why; the fatigue context has no writer, so it would show empty.
Named as follow-ups, not built.

**Rulings checked.** OD-2026-11-16-006 (fitness-fatigue model and ACWR are
research definitions, nothing computed): this lane computes neither, no load
model, no score. No ruling names fatigue decay or session grouping (grep of
`OWNER_DECISIONS.md` for `fatigue`, `context_id`, `CAP-D-021`, `training.attempt`).

## 2. What an entry holds, and its words

One **comparison** = one athlete, one session (Question 1), one metric, one
direction, with **at least 6 attempts** that have a value:

- the **first 3** and the **last 3** attempts by `attempted_at`;
- for each of the six: time of day, effective achieved value, effective target
  (if any), made / missed / partly done / no target;
- the average achieved value of the first 3 and of the last 3, and the difference;
- how many of the first 3 and last 3 met their target, counting only targeted,
  unmarked attempts (the transfer check's rule).

**Why 6:** 3 at the start and 3 at the end, the transfer check's existing
`MIN_ATTEMPTS_PER_SIDE = 3` (`falseProgress.ts:27`). Fewer than 3 a side and one
off attempt decides the reading. Attempts in the middle of a longer session are
counted but not compared.

**Read the right way round.** The direction is each attempt's stored one. An
`at_least` metric (reps, distance, load, rounds, hold) is better higher; an
`at_most` metric (time) is better lower. Attempts with different directions are
never mixed in one comparison.

**Proposed words** (panel on the Transfer Check page):

- Heading: "Start and end of a session". Line under it: "The first 3 and last 3
  attempts of one measure in one session, side by side. What changed, not why."
- Period control: "Last 30 days / 60 days / 90 days" (default 60, the transfer
  check's window).
- Per comparison: "Reps · 3 Dec · 8 attempts" then "First 3: 12, 11, 12 (average
  11.7). Last 3: 9, 10, 9 (average 9.3)." then "The last 3 were 2.3 reps lower.
  For reps, higher is better, so the end was not as good as the start." Time:
  "The last 3 were 1.4 s higher. For time, lower is better, so the end was not
  as good as the start." Equal averages: "The end matched the start." No
  threshold is invented: any difference is stated as it is, with its size.
- "Targets met: first 3, 3 of 3; last 3, 1 of 3." Only when there are targets.
- When targets were not all the same: "Targets were not the same across these
  attempts."
- Left out: "1 attempt left out: under dispute." Partly done: "1 partly done,
  counted as neither met nor missed."
- None in the period: "Not enough attempts in one session yet. A comparison
  needs 6 attempts of one measure in one session." If some groups were too
  small: "N other sessions had fewer than 6 attempts of one measure."
- A failed read says the read failed; it never shows "not enough attempts".

Never: a score, grade, rank, label of the athlete, "fatigue" verdict, colour
as the only signal, `--locked`, a warning, or any change to a plan, flag or
message.

## 3. Who reads and who writes

- **Reads:** staff only, `coach`, `organization_admin`, `admin`, who pass
  `assertActorCanAccessAthlete` for that athlete, in their own organization.
  Athletes, parents, board, platform owner: refused (403). Families and athletes
  see nothing new.
- **Writes:** nothing. No table, no migration, no audit row (read only, as the
  transfer check).

## 4. What I will build (one PR, after GO)

**A. Module `src/server/pilot/sessionStartEnd.ts`** (new). One query on
`pilot.v_training_attempts_effective` scoped by `organization_id = $1 and
athlete_id = $2`, `context_type = 'session'`, `attempted_at` in the period,
newest 2000 rows; selects only attempt time, context_id, metric_kind,
direction, effective target / achieved / made, and whether a partials row
exists. Never selects note, review reason, partial text, recorder, names or
ids. A pure function `compareStartEnd(rows)` groups (Question 1), keeps groups
with 6 or more valued attempts, and builds the comparison above. Exported for
tests.

**B. Route `GET /api/pilot/coach/session-start-end?athlete_id=<id>&days=30|60|90`**
(new, `app/api/pilot/coach/session-start-end/route.ts`). Roles
`['coach', 'organization_admin', 'admin']`; `requirePrincipal` + `requireRole`
+ `assertActorCanAccessAthlete`, gym = `principal.organizationId`; the same
gate as `transfer-check`. Any other `days` is refused (400). Returns a whitelist
built field by field: comparisons, the count of too-small groups, whether the
2000-row read was full.

**C. Panel `components/SessionStartEndPanel.tsx`** (new), placed on
`app/coach/transfer-check/page.tsx` under the transfer list for the chosen
athlete: one import and one element. Draws nothing for an answer about another
athlete than the one chosen.

**D. Registration:** `src/server/pilot/apiRouteInventory.json`, one entry
(shared add-a-line file; origin/main merged in before READY).

**Not in this lane:** recording a session id on attempts (any screen change to
the attempt logs); SKILL-11 beside it; the behaviour-observation POST; any
change to `trainingAttempts.ts`, `falseProgress.ts` or any other reader;
pilot.sessions; any athlete or family surface.

## 5. File allowlist (under `apps/web/`)

| File | Change | Est. lines |
|---|---|---|
| `src/server/pilot/sessionStartEnd.ts` | new | ~150 |
| `app/api/pilot/coach/session-start-end/route.ts` | new | ~45 |
| `app/api/pilot/coach/session-start-end/route.test.ts` | new (test) | test |
| `components/SessionStartEndPanel.tsx` | new | ~170 |
| `components/SessionStartEndPanel.test.tsx` | new (test) | test |
| `app/coach/transfer-check/page.tsx` | import + one element | 2 |
| `app/coach/transfer-check/page.test.tsx` | only if its fetch mock needs the new path | test |
| `src/server/pilot/apiRouteInventory.json` | one entry | ~30 |
| `docs/current/FATIGUE1_PLAN.md` | this plan, then build state | docs |

**Size:** about 400 changed lines outside tests and docs. If the build passes
about 400, I stop and split: FATIGUE-1a module + route + inventory, then
FATIGUE-1b panel + page line (two PRs, within the cap of 3).

**New route:** `GET /api/pilot/coach/session-start-end`, roles coach,
organization_admin, admin. No other route, role, gate or `RoleSessionGate`
change. **Migrations:** none. **New table:** none.

**Open lanes:** none of the open PRs (#2479, #2408, #2364) touches these files
(file lists to be re-read before each push). RECOVER-1 and BARRIER-1 have no PR
yet; if RECOVER-1 also places a panel on `transfer-check/page.tsx`, the second
to READY merges origin/main in.

## 6. The pass/fail test

`cd apps/web && npx jest app/api/pilot/coach/session-start-end/route.test.ts`
(the database `query` mocked; the real module, `requireRole` and `jsonError` run).
It passes only if all hold:

- athlete, parent, board and platform_owner are refused; coach,
  organization_admin, admin get 200;
- an athlete the caller cannot reach is refused before any read, and the query
  is always bound to `principal.organizationId` and the requested athlete;
- 5 attempts of one metric in one session give "not enough"; 6 give a
  comparison of the first 3 and last 3 by time;
- `time_seconds` (`at_most`) with later attempts slower reads "not as good";
  `reps` (`at_least`) with later attempts higher reads "better";
  different directions are never mixed;
- a disputed attempt is left out and counted; a partly-done one is neither met
  nor missed;
- the response carries no note, review reason, partial text, recorder, name,
  attempt id or account id (deep key scan of a fixture that has them all);
- `days` other than 30, 60, 90 is refused.

I will watch it go red under: drop `requireRole`; drop
`assertActorCanAccessAthlete`; swap the direction reading; lower the minimum
to 5. Also run: `components/SessionStartEndPanel.test.tsx`,
`app/coach/transfer-check/page.test.tsx`,
`src/server/pilot/apiRouteInventory.convention.test.ts`, `npm run typecheck`,
eslint on changed files. Not run locally: `.pg.test.ts` (no Postgres here) and
the full `npm test` (OOM in this sandbox); CI runs them.

**Reviews:** two fresh-context reviewer subagents: (1) who can read what,
across organizations and roles, and that the view reads only this athlete's
own records; (2) that every existing reader of training attempts still means
what it meant, and that `at_most` metrics such as time read the right way round.

## 7. Questions

QUESTION FOR App Overwatch: What counts as "one session" for this view, given no screen records a session id on an attempt?

1. **A (Recommended): attempts logged with context "session", grouped by their
   session id where one is recorded, otherwise by gym calendar day** (the gym's
   time zone, as `blockReview.ts:88` and `gymDayIso` use). Pros: works on the
   records that exist today; keeps to the brief's context "session"; a session
   id, if a later lane records one, is used without change. Cons: two
   sessions on one day read as one; this is a reading of "session" (INFERRED),
   not a ruling.
2. **B: session id only.** Pros: exactly the brief's words. Cons: every athlete
   reads "not enough attempts in one session yet" until a separate lane adds a
   session id to the attempt screens.
3. **C: every context on one gym day** (session, drill assignment, assessment,
   open floor, sparring). Pros: more attempts reach 6. Cons: mixes the athlete's
   own open-floor log with sparring and coached work; wider than the brief.

Plain: the app never saves which session an attempt belonged to, so I propose
treating one gym day's "session" attempts as one session.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (grep `fatigue`,
`context_id`, `CAP-D-021`, `training.attempt`, `session`); `docs/research/`
(grep `fatigue`: library titles and a drill-exit note only);
`docs/content-review/w4-sizing/W4_SIZING.md` (grep `CAP-D-021`, `fatigue`: no
hit); this brief; `CORE_CAPABILITY_CONFIRM_2026-12.md:41`; this PR's comments
(none yet).

## 8. GO, split and build state

**GO.** OVERWATCH on #2520 (comment 7552868923, 2026-12-09): GO as planned at
`97e80eae`; Q = A, on one condition: group by the recorded session id where
one exists, and where attempts are grouped by gym day the label says so (for
example "Session attempts on 3 Dec") and never reads as one named session.
Split at 400 accepted as written.

**Split (section 5's rule).** The whole build measured about 500 changed lines
outside tests (module 230, route 44, inventory 30, panel 190, page 2), over 400,
so it is two PRs:

- **FATIGUE-1a (#2520, this PR):** `src/server/pilot/sessionStartEnd.ts`,
  `app/api/pilot/coach/session-start-end/route.ts` and its test, the
  `apiRouteInventory.json` entry, this plan. 304 changed lines outside tests
  and docs. No screen calls the route until 1b.
- **FATIGUE-1b (new draft PR after 1a merges):** `components/SessionStartEndPanel.tsx`
  and its test, and the panel on `app/coach/transfer-check/page.tsx` (import +
  one element). The panel is written and its suite passes locally (6/6); it is
  held back until 1a merges.

**The condition, as built.** The answer carries `grouped_by`
(`recorded_session` or `gym_day`) and the gym day; the recorded session id text
itself is never returned. The 1b panel labels a gym-day group "Session attempts
on Dec 3" and a recorded one "Recorded session, Dec 3".

**One wording change from section 2:** "N other sessions had fewer than 6
attempts of one measure" would be wrong when the same session has a comparison
for another measure, so 1b says "N other measures in a session had fewer than
6 attempts."

## 9. FATIGUE-1b

FATIGUE-1a merged as `6c55d7f6` (OVERWATCH on #2520, comment 7554681199), with a
condition for 1b READY: "since 1b is the first screen that calls this route, add
the `.pg.test.ts` your reviewer suggested (note 8) that runs the sessionStartEnd
SQL against the real `pilot.v_training_attempts_effective` view, and keep the
label "Session attempts on <date>" for day-grouped results."

1b, restarted from `origin/main` at `6c55d7f6` under the same branch name:

- `components/SessionStartEndPanel.tsx` and its test (new): the panel, words as
  in section 2 and section 8. A gym-day group reads "Session attempts on Dec 3";
  a recorded one "Recorded session, Dec 3". An answer of the wrong shape is a
  failed read, never "not enough attempts" (found when the Transfer Check page
  suite's fetch mock answered the new path with transfer-check data).
- `app/coach/transfer-check/page.tsx`: one import and one element, under the
  transfer list.
- `src/server/pilot/sessionStartEnd.pg.test.ts` (new): the module's real SQL on
  the real view, built by the full schema; registered as
  `test:migrations:session-start-end` in `apps/web/package.json` (shared
  add-a-line file). `sessionStartEnd.ts` and `gymTime.ts` are already inside
  `scripts/ci-classify-paths.mjs`'s pg predicate, so no classify change.
