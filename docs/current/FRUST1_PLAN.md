STATUS: BUILDING

# FRUST-1 plan: frustration response (CAP-J-004 and CAP-G-010, built once)

```text
SESSION: FRUST-1 (claude/clever-einstein-bot2cs)
MIGRATIONS: frustration-responses
STACKED ON: NONE
CONTESTED: apps/web/src/server/pilot/privacyTiers.ts and privacyTiers.test.ts are also in open #2504 (OUTCOME-1); see Q1. Registration files (package.json, apply-migrations.yml, apiRouteInventory.json, migrationDispatchCoverage.test.ts): lines added, origin/main merged in before READY. Checked against the files of open PRs #2479, #2502, #2504, #2408, #2364 on 2026-12-08
SCOPE: CAP-J-004 "Frustration response" (domain J) and CAP-G-010 "Frustration response" (domain G), one record built once. Lane FRUST-1 started by App Overwatch on 2026-12-08 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

**OVERWATCH: GO on #2505 at `49e06ac7`** for FRUST-1a, then 1b, then 1c, each its own PR. Q1: A. Three additions:
(1) the author account FK is `on delete set null` (GOAL-1a pattern) and the guard admits that set-null;
(2) FRUST-1b keeps `frustration_response` off `COACH_ALLOWED_AUDIT_ENTITY_TYPES` and the family list, with file:line,
or adds an `auditEntityOwners.ts` resolver; (3) FRUST-1c disables save while a save is in flight.
Labels: OBSERVED (read in a file at `main` `c78a5bb`, file:line given), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

CONFIRM-XW found both capabilities NOT BUILT
(`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:61`, `:84`). Re-checked here:

- **No frustration record.** `grep -rni frustrat` over `apps/web` and `infra` finds only the feedback form
  kind (`apps/web/src/server/pilot/feedback.ts:33`, `components/FeedbackBox.tsx:20`), a comment in the
  behaviour-standards migration (`infra/azure/pilot_slice_postgres_behavior_standards_migration.sql:5`)
  and test fixtures naming a standard "Reset after frustration". Module 067 "Frustration Response
  Monitor" is a stub with no code (`docs/capabilities/modules/067-frustration-response-monitor.md`).
- **Nearest records are praise tags.** `RECOGNITION_KINDS` `back_after_a_loss`, `worked_when_it_was_hard`
  (`apps/web/src/server/pilot/behaviorStandards.ts:23-28`; `apps/web/src/shared/achievementPaths.ts:398-401`).
  A recognition says "well done", not what happened.
- **Capability text.** Domain J: "whole-person development without clinical labeling"
  (`PRODUCT_CAPABILITIES.json:6050`); domain G: "recovery/reset ... what changed next" (`:4701`).
  Both cite owner-decision files of 2026-08-22 that are not in this repository (searched by file name).

## 2. The existing record types checked, every reader, and why none is reused

The brief asks to reuse a record type if one fits. Each candidate, with its readers:

**A. `pilot.behaviour_observations` (`behaviourObservations.ts`).** Readers: the pattern and lesson
evaluators (`patterns/fromStore.ts`, `patternStanding.ts`, `learningPolicyApprovedV1.ts`,
`behaviourSampleWindows.ts`), `sessionScriptRuns.ts` (activity signal), the coach route
`app/api/pilot/coach/behaviour-observations/route.ts` and `components/BehaviourReportsList.tsx`, and the
purge (`scripts/pilot-cleanup-deleted-data.mjs:1183`, `:1355`). **Not reused:** every report needs a
behaviour name filed under a skill code from the skill graph (`behaviourObservations.ts:119-140`,
OD-2026-10-17-022 ruling 1) and becomes an episode the evaluators COUNT toward a habit. Frustration is
not a skill, and the brief says nothing may be counted into a trait. Putting it there would change what
every evaluator counts.

**B. `pilot.coach_observations` (free-text `note_type` + `note_text`, no check on `note_type`,
`infra/azure/pilot_slice_postgres.sql:461-472`).** Readers (20 non-test files): `intake.ts` (writer; parent
messages `:1005`; barrier types `:1043`; reader allow-lists `coachObservationNoteTypesForReader` `:1164`),
`app/api/pilot/intake/domain-get/route.ts:127` (staff read every type), `passbook.ts:543`,
`behaviourNotes.ts:52`, `familyObservations.ts:39`, `athleteCoachMessages.ts:56,95`,
`familyMessageReplies.ts:72`, `familyMessageReads.ts:40`, `parentTasks.ts:129,189`, `emailAlertEvents.ts:208,375,393`,
`sessionAutoClose.ts:166` (any note = activity), `shadowDecisionOutcomes.ts:74`, `auditEntityOwners.ts:71`,
`dataDeletion.ts:98`, `drills/proposals/route.ts:243`, `parent/observations/route.ts:62`,
`parent/barrier-report/route.ts`, `components/ParentHub.tsx`, `app/coach/decision-loop/page.tsx`.
**Not reused:** it has one free-text column, so the response word could only be packed into prose, and
the staff reads that take every type (domain-get, decision loop) would show it as an unlabelled note.
A new `note_type` would be staff only by the allow-lists, but the entry would lose its structure.

**C. `pilot.session_staff_notes` (`sessionStaffNotes.ts`).** Readers: `sessionStaffNotes.ts` and its
route `app/api/pilot/coach/session-staff-notes/route.ts`; `sessionScriptRuns.ts:218` (activity signal);
`onTheFloor.ts`, `stoppedComing.ts`, `sessionRunAthletes.ts`, `sessionRunClass.ts` import its staff-role
helpers only. **Not reused:** every note must hang on a session (`session_id not null`, session FK,
`infra/azure/pilot_slice_postgres_session_staff_notes_migration.sql:40,56-59`) and is one free-text note;
an in-the-moment entry may have no session row, and adding columns would make every staff note carry
fields that mean nothing for it.

**D. The attempt log (`pilot.training_attempts`, `trainingAttempts.ts`).** One row per measured attempt;
the athlete reads their own (`app/api/pilot/training-attempts/route.ts:23`). **Not reused:** frustration
can follow a hard round or a correction, not only an attempt, and the athlete reads attempt rows, which
would breach staff only.

**E. Recognition / behaviour standards.** Praise tags (above). **Not reused:** wrong meaning.

**F. Mental skills log (`athleteMentalSkills.ts`).** Athlete-written; linked guardians read it
(OD-2026-10-04-011). **Not reused:** a coach's observation there would reach the family.

**Conclusion: a new table, `pilot.frustration_responses`.** No existing reader changes; nothing reads
the new table except this lane's module.

## 3. What an entry holds

| Field | Required | Content |
|---|---|---|
| `observed_on` | yes | The day it happened. Defaults to today (in the moment); the coach may pick an earlier day (after a session). Not later than tomorrow (UTC slack for the gym's time zone) |
| `set_off_by` | yes | What set it off, in the coach's words, 1-500 characters (e.g. "missed the slip three times in a row") |
| `response_word` | yes | One plain word for how the athlete responded, from the list below |
| `response_note` | no | How, in the coach's words, at most 500 characters |
| `back_to_work` | no | How long or what it took to get back to work, in the coach's words, at most 500 characters |
| author account and role, `created_at`, `removed_at` | system | Author account id is stored, never returned; readers see the author's display name |

**Proposed response words** (what the coach saw, never a trait, mood label or finding):

| Stored | Shown |
|---|---|
| `kept_working` | Kept working |
| `went_quiet` | Went quiet |
| `showed_it` | Showed it out loud |
| `rushed_or_forced` | Rushed or forced it |
| `stepped_away` | Stepped away |
| `something_else` | Something else |

Nothing is scored, counted, totalled, trended or summarised. There is no AI, no score, and no mental-health,
personality or learning-style label (learning styles and personality scores were withdrawn,
`docs/current/OWNER_DECISIONS.md:654`). An entry is not edited in place (freeze trigger). The author may
remove their own entry (it is hidden, the row stays, as session staff notes do); a correction is a new entry.

## 4. Who reads and who writes

- **Write and remove:** `coach`, `organization_admin`, `admin` of the athlete's gym, for an athlete
  `assertActorCanAccessAthlete` lets them reach (`access.ts:385-425`: a coach or org admin reaches any athlete of
  their own gym). Only the author removes. The same set as the behaviour-observations route
  (`app/api/pilot/coach/behaviour-observations/route.ts`, `OBSERVATION_ROLES`).
- **Read:** the same three roles, same athlete check. An athlete or gym the caller may not reach answers
  the hidden not-found.
- **Never:** athlete, parent/guardian, volunteer, board, platform_owner, any public surface.
  **Staff only.** No ruling lets this record reach the family: OD-2026-10-10-003 ruling 3 (a coach's
  own session note is staff only) and OD-2026-10-17-022 ruling 2 (patterns about an athlete are staff
  only) point the same way, so the brief's default holds and no question for Jason is needed.
- **No new reader of athlete records** beyond the staff set the behaviour-observations route already admits.
- **Audit:** create and remove write a `pilot.audit_events` row with ids only (no text), as
  `sessionStaffNotes.ts:446-454` does.
- **Deletion:** entries cascade with the athlete (as session staff notes do). The gym-wide name scrub of
  other children's notes is not extended (session staff notes are not in it either); out of scope.

## 5. What will be built (three PRs, in order)

### FRUST-1a: storage (this PR, after GO)

| File | Change | Lines (est.) |
|---|---|---|
| `infra/azure/pilot_slice_postgres_frustration_responses_migration.sql` | new table; composite athlete FK cascade; checks on text lengths and the six words; author role check; freeze trigger allowing only `removed_at` null→set; read index; table comment; idempotent | ~110 |
| `apps/web/scripts/pilot-apply-frustration-responses-migration.mjs` | runner on the training-attempt-partials runner's pattern; `set local search_path to pg_catalog` before its readiness read | ~150 |
| `apps/web/package.json` | `pilot:apply-frustration-responses`, `test:migrations:frustration-responses` (registration) | +2 |
| `.github/workflows/apply-migrations.yml` | the slug in its lists (registration) | +3 |
| `apps/web/src/server/pilot/privacyTiers.ts` | `pilot.frustration_responses` in `PUBLIC_SURFACE_FORBIDDEN_TABLES` (see Q1) | +2 |
| `docs/current/FRUST1_PLAN.md` | this plan | (docs) |
| tests: new `frustrationResponses.pg.test.ts`; `migrationDispatchCoverage.test.ts`; `privacyTiers.test.ts` | | (tests) |

Size outside tests and the plan doc: about 270 lines.

### FRUST-1b: server module and route (second PR, after 1a merges)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/src/server/pilot/frustrationResponses.ts` | `RESPONSE_WORDS`; `recordFrustrationResponse`, `listFrustrationResponses` (newest first, removed hidden, author display name, no account id, 100 per page with a "more" flag), `removeFrustrationResponse` (author only, in the UPDATE's own WHERE); audit rows | ~190 |
| `apps/web/app/api/pilot/coach/frustration-responses/route.ts` | **new route**: GET `?athleteId=`, POST (record), DELETE `?entryId=` (remove own); roles `coach`, `organization_admin`, `admin`; `assertActorCanAccessAthlete`, hidden not-found | ~110 |
| `apps/web/src/server/pilot/apiRouteInventory.json` | the route's entry (registration) | ~+50 |
| tests: `frustrationResponses.pg.test.ts` (extended, through the real route); `route.test.ts` | | (tests) |

Size outside tests: about 350 lines.

### FRUST-1c: the coach's panel (third PR, after 1b merges)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/components/FrustrationResponses.tsx` | on the coach passbook: a short form (day, "What set it off", six word buttons, "How", "What it took to get back") and the athlete's entries over time, newest first, each with day, word, the coach's words and author name; remove on the author's own. Words and icons, not colour alone; `--locked` never used; tap and text minimums kept | ~250 |
| `apps/web/app/coach/passbook/page.tsx` | render it under `BehaviourReportsList` (`:371`) | +2 |
| tests: `components/frustrationResponses.test.tsx`; `app/coach/passbook/page.test.tsx` if its mocks need the new fetch | | (tests) |

Size outside tests: about 255 lines. Changed actions, named per the UI rule: one panel added to the coach
passbook; nothing moved or removed.

## 6. File allowlist

Exactly the files in each PR's table above. Anything else is a stop. Not touched: OUTCOME-1's
session-objective-outcomes files and `app/coach/development-blocks`; SKREG-1/2's `skillRatingWentBack.ts`,
`app/api/pilot/coach/assessments`, `app/coach/assessments`; PMD-1's files; `behaviourObservations.ts`,
`sessionStaffNotes.ts`, `intake.ts`, `passbook.ts`; `docs/current/ACTIVE_WORK.md`;
`scripts/pilot-cleanup-deleted-data.mjs`.

## 7. Routes, roles, gates, migration

- **New route:** `/api/pilot/coach/frustration-responses` (FRUST-1b), GET/POST/DELETE, roles
  `coach`, `organization_admin`, `admin`.
- **Roles and gates:** no change to any existing `requireRole` set, `allowedRoles`, `RoleSessionGate` or page
  gate. The passbook page's gate (`app/coach/passbook/page.tsx:191`) is unchanged.
- **No warning, gate or block added.** Nothing else in the app reads or reacts to an entry.
- **Migration:** `frustration-responses` (FRUST-1a). Overwatch applies it; this lane never does. It must be
  applied before FRUST-1b deploys (the route reads the table).

## 8. The named pass/fail test

**FRUST-1a and 1b: `apps/web/src/server/pilot/frustrationResponses.pg.test.ts`**
(`npm run test:migrations:frustration-responses`). Passes only if all hold, on a real Postgres:
1. (1a) the table refuses: a word not in the six, a blank or over-long text, an author role outside the
   three, an athlete of another gym (composite FK); in-place UPDATE of any column but `removed_at` is
   refused; setting `removed_at` twice is refused; deleting the athlete deletes the entries;
2. (1a) the migration runs twice cleanly; the runner's readiness read fails when the freeze trigger is gone;
3. (1b) through the real route: `coach`, `organization_admin`, `admin` record and read; `athlete`, `parent`,
   `volunteer`, `board`, `platform_owner` get refused on GET, POST and DELETE and nothing is written; a coach
   of another gym gets the hidden not-found; the list carries no account id; a removed entry is gone from
   the list; only the author can remove;
4. (1b) no existing reader changes: the behaviour-observations list and the coach-observations reads
   return the same rows with an entry present (the table is not joined by them).

Where it runs: here and in CI's `pg` job. CAN run here: on 2026-12-08 at `c78a5bb`, after `npm ci`,
`npm run test:migrations:training-attempt-partials` passed 20 of 20 in this cloud container.

**FRUST-1c:** `apps/web/components/frustrationResponses.test.tsx` (jest).

Reviewers per PR: two fresh-context subagents, one on who can read and write what across organizations
and roles with families and minors in mind, one on whether every existing reader in section 2 still means
what it meant.

## 9. Questions (recommended option first)

**Ruled (OVERWATCH: GO on #2505): Q1 A.** The question as asked is kept below.

**QUESTION FOR App Overwatch: Q1. `privacyTiers.ts` and `privacyTiers.test.ts` are also in open #2504 (OUTCOME-1). How does FRUST-1a handle them?**
- **A (recommended): treat them like the registration files for this lane.** FRUST-1a adds one entry to
  `PUBLIC_SURFACE_FORBIDDEN_TABLES` and one to the test's expected list, merges origin/main in before READY,
  and keeps both sides in any conflict. Every earlier new staff-only table did the same
  (FAIL-1a #2495, SKILL-1a #2491).
- B: FRUST-1a waits until #2504 merges, then adds the lines.
- C: leave the table out of the list (nothing public reads it today, but nothing would stop a future public surface).

Plain English: two lanes each add one line to the list of tables no public screen may read.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "frustrat", "mental",
"emotional", "behaviour observation", "staff only", OD-2026-10-10-003, OD-2026-10-17-022),
`docs/research/` ("frustrat": only a feedback-triage page row), `docs/current/CLOUD_LANE_RULES.md`
(collisions section names three registration files, not `privacyTiers.ts`), this lane's brief,
`docs/content-review/w4-sizing/` (no frustration item). This PR has no OVERWATCH comments yet.

## 10. Out of scope (named, not built)

- Recording from the live session screen or the attempt log (the passbook form serves in the moment and after).
- Any count, trend, summary, score, flag or AI reading of entries; linking entries to recognition, patterns or lessons.
- The athlete or family seeing entries.
- Editing an entry in place; another coach removing someone else's entry.
- CAP-J-005 "Reset ability" and other domain-J or domain-G capabilities.

## 11. Session check

This session schedules its own check about every 30 minutes while the PR is open (a one-shot scheduled
message back into this session, renewed at each check). ACK PROCEDURE 2026-11-24.
