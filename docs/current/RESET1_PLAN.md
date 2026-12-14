STATUS: BUILDING

# RESET-1 plan: reset ability (CAP-J-005)

```text
SESSION: RESET-1 (claude/zen-curie-sekbzs)
MIGRATIONS: reset-entries
STACKED ON: NONE
CONTESTED: NONE held by an open PR beyond the shared add-a-line files. RESET-1a touches the shared add-a-line files (package.json, apply-migrations.yml, migrationDispatchCoverage.test.ts, privacyTiers.ts, privacyTiers.test.ts): lines added, origin/main merged in before READY. RESET-1c needs app/coach/passbook/page.tsx, held by FRUST-1c: it starts only after FRUST-1c has merged. Checked against the files of open PRs #2506, #2479, #2408, #2364 on 2026-12-08
SCOPE: CAP-J-005 "Reset ability" (domain J). Lane RESET-1 started by App Overwatch on 2026-12-08 under the approved finish plan ("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that missing")
```

**OVERWATCH: GO on #2511 at `5ed8a4c2`** for RESET-1a, then 1b, then 1c, each its own PR. Q1 = A (an
Overwatch ruling on storage, not Jason's words): a sibling record `pilot.reset_entries` with FRUST-1's rules
copied; 1c only after FRUST-1c has merged. Staff only, as section 5 says. Before 1a goes READY the
`declaration` check must pass. This PR (#2511) is RESET-1a.
Labels: OBSERVED (read in a file at `main` `9dcb8fa`, file:line given), INFERRED, UNVERIFIED.

## 1. What exists already (OBSERVED)

- **CONFIRM-XW:** CAP-J-005 NOT BUILT (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:85`).
  Re-checked: "reset" in the code is the boxing skill family "Stance / Guard / Reset"
  (`apps/web/src/server/pilot/skillFamilies.ts:54`), whose own comment says its reset is "the active,
  in-exchange return to a position you can fight from" and that Between-Round Reset "is a between-bout
  pause ... The word collides, the meaning does not" (`skillFamilies.ts:118-121`). "Between-Round Reset"
  is a seed drill (SK-RET-01, "Practise the between-round sequence: breathing, one instruction, and
  returning to base", `apps/web/seed-data/drill-library/seed_drill_library.csv:1200`): drill content, not
  a record about an athlete. A session-script cue says "Relax and reset" (`apps/web/seed-data/session-scripts/seed_session_script_blocks.csv:203`; script content, not a record).
- **Capability text:** CAP-J-005 "Reset ability", domain J intent "... without clinical labeling"
  (`PRODUCT_CAPABILITIES.json:6067-6076`). The owner-decision file it cites
  (`PPBF_OWNER_DECISION_MENTAL_BEHAVIORAL_LEADERSHIP_GUARDIAN_HOME_2026-08-22.md`, `:6088`) is not in
  this repository (FRUST1_PLAN.md section 1 searched by name; not re-searched outside the repo).
- **No ruling on a mental reset:** `docs/current/OWNER_DECISIONS.md` searched for "reset", "cue word",
  "breath", "refocus", "between round", "bounce back": every "reset" hit is a usage reset, a password or
  PIN reset, a sign-in link reset or drill text (for example `:1287`, a drill's "reset corrections"); none is about recording an athlete's reset.

## 2. Does FRUST-1's record already carry it? (the first decision)

FRUST-1's record (`pilot.frustration_responses`, on main since #2505 and #2509):

| Reset asks for | FRUST-1 field | Carries it? |
|---|---|---|
| What happened (a mistake, a bad exchange, a lost round) | `set_off_by`, required text, "What set it off" (`frustrationResponses.ts:145`) | **Partly.** Only as the cause of frustration the coach saw |
| How the athlete reset (a breath, a step back, a cue word, not yet) | `response_word`, required, one of kept_working, went_quiet, showed_it, rushed_or_forced, stepped_away, something_else (`frustrationResponses.ts:43-50`; migration `:91-92`) | **No.** These are how they *responded to frustration*, not how they reset. "Stepped away" is not "a step back". Only `response_note` free text could hold it |
| How quickly they were back on task | `back_to_work`, optional text, "What it took to get back" (`frustrationResponses.ts:148`; migration `:71`) | **Partly.** Free text only; no plain word |

**Finding: FRUST-1 does not carry it.** Two reasons, both OBSERVED:
1. **Every FRUST-1 entry presumes frustration was seen.** The table's own meaning is "how one athlete
   responded to frustration" (migration `:6-11`, table comment `:220-221`), and `response_word` is
   required (`:69`, not null). A reset after a lost round where no frustration showed would force the
   coach to pick a frustration response that did not happen (INFERRED: most likely "Kept working" or
   "Something else"), and FRUST-1's list (`listFrustrationResponses`, `frustrationResponses.ts:171-188`)
   would then show it as a frustration response. That changes what its one reader means.
2. **Reset is its own capability.** PRODUCT_CAPABILITIES lists CAP-J-004 "Frustration response" and
   CAP-J-005 "Reset ability" as two items (`:6067`, and CAP-J-004 above it), and FRUST-1's plan put
   CAP-J-005 out of scope (`docs/current/FRUST1_PLAN.md:235`).

Readers of `pilot.frustration_responses` today (grep of the repo for `frustration_response`,
`frustrationResponses`, `frustration-responses`, at `9dcb8fa`; tests listed separately):
`frustrationResponses.ts` (writer and only reader), `app/api/pilot/coach/frustration-responses/route.ts`,
`privacyTiers.ts:663-684` (column tiers) and `:819` (`PUBLIC_SURFACE_FORBIDDEN_TABLES`),
`apiRouteInventory.json:7129+`, the runner `pilot-apply-frustration-responses-migration.mjs`, and the
registration lines in `package.json:378,606` and `apply-migrations.yml:305,493,505`. Tests:
`frustrationResponses.pg.test.ts`, `route.test.ts`, `privacyTiers.test.ts:176`,
`migrationDispatchCoverage.test.ts:518-520`. FRUST-1c's panel (`components/FrustrationResponses.tsx`) is
not on main yet. **Not read by:** data deletion, the purge script, the audit read allow-lists, any
pattern or lesson evaluator, any family or athlete route (the same grep).

So this goes to Overwatch as **Q1** (section 9): A, a sibling record (recommended); B, the smallest
addition to FRUST-1; C, nothing.

## 3. The other record types checked, with their readers, and why none is reused

FRUST-1's plan read these on 2026-12-08 (`docs/current/FRUST1_PLAN.md` section 2, readers listed there);
the deciding facts re-checked here at `9dcb8fa`:

- **Behaviour observations** (`behaviourObservations.ts`): every report needs a behaviour name filed under
  a skill code from the skill graph (`behaviourObservations.ts:132-135`, OD-2026-10-17-022 ruling 1) and
  becomes an episode the pattern and lesson evaluators count toward a habit (readers:
  `patterns/fromStore.ts`, `patternStanding.ts`, `learningPolicyApprovedV1.ts`,
  `behaviourSampleWindows.ts`, `sessionScriptRuns.ts`, the coach route and `BehaviourReportsList.tsx`,
  the purge). **Not reused:** a reset entry would be counted into a habit, which the brief forbids, and
  every evaluator would start counting something new. Staff only (route comment,
  `app/api/pilot/coach/behaviour-observations/route.ts:14-16`, Jason 2026-10-18 "A: Staff only").
- **Behaviour standards and recognition** (`behaviorStandards.ts:23-28`): praise tags
  (`back_after_a_loss`, `worked_when_it_was_hard`); the standards migration is "deliberately not a
  per-athlete conduct log" (`pilot_slice_postgres_behavior_standards_migration.sql:1-12`). **Not reused:**
  a recognition says "well done", not what happened or how they reset.
- **Coach observations** (`pilot.coach_observations`, one free-text `note_text`,
  `infra/azure/pilot_slice_postgres.sql:461-472`; about 20 readers, among them staff reads that take every
  `note_type`). **Not reused:** the three plain words would be packed into prose, and every-type staff
  reads would show the entry as an unlabelled note.
- **Session staff notes**: each note hangs on exactly one session or one session run with the athlete in it
  (`pilot_slice_postgres_session_staff_notes_migration.sql:40,55-59`, widened by
  `pilot_slice_postgres_session_run_athletes_migration.sql:115-142`, `pilot_session_staff_notes_one_subject`).
  **Not reused:** an entry made after a sparring round may have no session or run row, and the note is one
  free-text field.
- **Attempt log** (`pilot.training_attempts`): the athlete reads their own rows
  (`app/api/pilot/training-attempts/route.ts:17-24`). **Not reused:** a coach's reset observation there
  would reach the athlete, breaking staff only; a lost round is not an attempt.
- **Mental skills log** (`athleteMentalSkills.ts:12-20`): athlete-written self-talk cues and imagery;
  linked guardians read it (OD-2026-10-04-011). **Not reused, and not linked:** a coach's entry there would
  reach the family, and joining a staff-only entry to a family-read cue would leak one into the other.

## 4. What an entry holds (option A; option B's columns are in section 9)

| Field | Required | Content |
|---|---|---|
| `observed_on` | yes | The day. Defaults to today; the coach may pick an earlier day; not later than tomorrow (FRUST-1's rule) |
| `setback` | yes | One plain word for what happened (list below) |
| `what_happened` | no | What happened, in the coach's words, at most 500 characters |
| `reset_how` | yes | One plain word for how the athlete reset (list below) |
| `reset_note` | no | How, in the coach's words (for example the cue word they heard), at most 500 characters |
| `back_on_task` | no | One plain word for how quickly they were back on task (list below); blank when the coach did not see |
| author account and role, `created_at`, `removed_at` | system | As FRUST-1: author account id stored, never returned; readers see the author's display name |

**Proposed words** (what the coach saw; never a trait, a mood label or a finding):

| Field | Stored | Shown |
|---|---|---|
| `setback` | `mistake` | A mistake |
| | `bad_exchange` | A bad exchange |
| | `lost_round` | Lost a round |
| | `something_else` | Something else |
| `reset_how` | `breath` | A breath |
| | `step_back` | A step back |
| | `cue_word` | A cue word |
| | `another_way` | Another way |
| | `not_yet` | Not yet |
| `back_on_task` | `right_away` | Right away |
| | `later_that_round` | Later that round |
| | `by_the_next_round` | By the next round |
| | `not_this_session` | Not this session |

No cross-check between the words (for example "Not yet" with "Right away"): the coach judges. Nothing is
scored, counted, totalled, trended, summarised or labelled; no AI; no mental-health, personality or
learning-style label (learning styles and personality scores withdrawn: `docs/current/OWNER_DECISIONS.md:654`;
no clinical labeling: `PRODUCT_CAPABILITIES.json:6076`). An entry is fixed once written; only its
author may hide it; a correction is a new entry (FRUST-1's rules). An entry is not linked to a FRUST-1
entry, a behaviour report, a recognition or the athlete's own self-talk cue.

## 5. Who reads and who writes

- **Write, read, hide:** `coach`, `organization_admin`, `admin` with an active membership in the
  athlete's gym, for an athlete `assertActorCanAccessAthlete` lets them reach, run with the membership
  role: `sessionStaffNotes.ts`'s exported helpers `staffRoleReachingAthlete` (`:142`),
  `lockStaffMembership` (`:181`), `lockLiveAthlete` (`:209`), reused unchanged as FRUST-1 reuses them
  (`frustrationResponses.ts:11-15`). Not about oneself (an athlete login that also holds a staff seat).
  Only the author hides. Out of reach answers the shared hidden not-found.
- **Never:** athlete, parent/guardian, volunteer, board, platform_owner, any public surface. **Staff only.**
  No ruling lets a coach's observation of this kind reach the family: OD-2026-10-10-003 ruling 3 (a
  coach's own session note is staff only), OD-2026-10-17-022 ruling 2 (patterns about an athlete are
  staff only), and behaviour observations are staff only (Jason 2026-10-18, route `:14-16`). The same
  reading Overwatch GO'd for FRUST-1 (#2505); so no question for Jason is raised.
- **No new reader of athlete records** beyond the staff set the frustration-responses and
  behaviour-observations routes already admit. No existing reader is changed (option A).
- **Audit:** create and hide write a `pilot.audit_events` row, entity `reset_entry`, ids only, kept off
  `COACH_ALLOWED_AUDIT_ENTITY_TYPES` and `FAMILY_ALLOWED_AUDIT_ENTITY_TYPES`
  (`auditReadAllowlist.ts:24`, `:70`), as FRUST-1 does.
- **Deletion:** entries cascade with the athlete and the gym; an account purge sets the author to null
  (FRUST-1's FK pattern). The purge script is not changed (FRUST-1 did not change it either).
- **Privacy tiers:** `pilot.reset_entries` added to `PUBLIC_SURFACE_FORBIDDEN_TABLES`
  (`privacyTiers.ts:768`) and its two text columns given `organization` tiers, as FRUST-1's are
  (`:663-684`).

## 6. What will be built (option A: three PRs, in order, each its own draft PR)

### RESET-1a: storage (after GO)

| File | Change | Lines (est.) |
|---|---|---|
| `infra/azure/pilot_slice_postgres_reset_entries_migration.sql` | new table `pilot.reset_entries`, modelled line for line on FRUST-1's: composite athlete FK cascade, author FKs `on delete set null`, checks on the three word lists, text lengths and author role, guard trigger (writer of this gym, not about oneself, live athlete, not in the future, born live, fixed once written, only the author hides, cascade only detaches, direct DELETE refused), read index, table comment; idempotent | ~220 |
| `apps/web/scripts/pilot-apply-reset-entries-migration.mjs` | runner on FRUST-1's runner pattern; `set local search_path to pg_catalog` before its readiness read | ~175 |
| `apps/web/package.json` | `pilot:apply-reset-entries`, `test:migrations:reset-entries` (registration) | +2 |
| `.github/workflows/apply-migrations.yml` | the slug in its three lists (registration) | +3 |
| `apps/web/src/server/pilot/privacyTiers.ts` | `pilot.reset_entries` in `PUBLIC_SURFACE_FORBIDDEN_TABLES` | +2 |
| `docs/current/RESET1_PLAN.md` | this plan | (docs) |
| tests: new `resetEntries.pg.test.ts`; `migrationDispatchCoverage.test.ts`; `privacyTiers.test.ts` | | (tests) |

Size outside tests and the plan doc: about 400 lines (the migration and runner are FRUST-1's at 221 and
175 lines, measured with `wc -l`).

### RESET-1b: server module and route (after 1a merges)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/src/server/pilot/resetEntries.ts` | `SETBACK_WORDS`, `RESET_WORDS`, `BACK_ON_TASK_WORDS`; `recordResetEntry`, `listResetEntries` (newest day first, hidden entries left out, author display name, no account id, 100 a page with `more`), `hideResetEntry` (author only, in the UPDATE's own WHERE); audit rows | ~230 |
| `apps/web/app/api/pilot/coach/reset-entries/route.ts` | **new route**: GET `?athleteId=[&before=]`, POST (record), DELETE `?entryId=` (hide own); roles `coach`, `organization_admin`, `admin`; hidden not-found | ~125 |
| `apps/web/src/server/pilot/apiRouteInventory.json` | the route's three entries (registration) | ~+90 |
| `apps/web/src/server/pilot/privacyTiers.ts` | tiers for `reset_entries.what_happened`, `reset_entries.reset_note` | ~+15 |
| tests: `resetEntries.pg.test.ts` (extended, through the real route); `reset-entries/route.test.ts`; `privacyTiers.test.ts` if its coverage asks | | (tests) |

Size outside tests: about 370 lines, inventory included.

### RESET-1c: the coach's panel (after 1b merges AND FRUST-1c has merged)

| File | Change | Lines (est.) |
|---|---|---|
| `apps/web/components/ResetEntries.tsx` | on the coach passbook: a short form (day; "What happened" word buttons and optional words; "How they reset" word buttons and optional words; "Back on task" word buttons) and the athlete's entries over time, newest first: day, the three words, the coach's words, author name; hide on the author's own; save disabled while a save is in flight. Words and icons, not colour alone; `--locked` never used; tap and text minimums kept | ~260 |
| `apps/web/app/coach/passbook/page.tsx` | render it beside FRUST-1c's panel | +3 |
| tests: `components/resetEntries.test.tsx`; `app/coach/passbook/page.test.tsx` if its mocks need the new fetch | | (tests) |

Size outside tests: about 265 lines. Changed actions, named per the UI rule: one panel added to the coach
passbook; nothing moved or removed. If FRUST-1c has not merged when 1b merges, RESET-1c waits and says so
in its PR.

## 7. File allowlist

Exactly the files in each PR's table. Anything else is a stop. Not touched: FRUST-1's files
(`frustrationResponses.ts`, its route, migration and runner, `components/FrustrationResponses.tsx`);
`sessionStaffNotes.ts` (imported, not changed); `behaviourObservations.ts`, `behaviorStandards.ts`,
`athleteMentalSkills.ts`, `intake.ts`, `passbook.ts`, `trainingAttempts.ts`; SKREG-2's and PMD-1's files;
`docs/current/ACTIVE_WORK.md`; `scripts/pilot-cleanup-deleted-data.mjs`; `auditReadAllowlist.ts`.

## 8. Routes, roles, gates, migration

- **New route (option A):** `/api/pilot/coach/reset-entries`, GET/POST/DELETE, roles `coach`,
  `organization_admin`, `admin` (RESET-1b). No other new route.
- **Roles and gates:** no change to any existing `requireRole` set, `allowedRoles`, `RoleSessionGate` or
  page gate. The passbook page gate is unchanged. **No warning, gate or block added**; nothing reacts to
  an entry.
- **Migration (option A):** `reset-entries` (RESET-1a). Overwatch applies it; this lane never does. It must
  be applied before RESET-1b deploys. Its runner pins `set local search_path to pg_catalog` before the
  readiness read.

## 9. Questions (recommended option first)

**Ruled (OVERWATCH: GO on #2511): Q1 = A.** The question as asked is kept below.

**QUESTION FOR App Overwatch: Q1. FRUST-1's record does not carry a reset (section 2). Which record holds CAP-J-005?**
- **A (recommended): a sibling record, `pilot.reset_entries`,** with FRUST-1's rules copied (staff only,
  fixed once written, author hides), three PRs as in section 6, about 1,035 lines outside tests in all.
  No existing table or reader changes. A reset is recorded whether or not frustration showed.
- **B: the smallest addition to FRUST-1.** A new migration `frustration-response-reset` adds two optional
  word columns to `pilot.frustration_responses`, `reset_how` (the five words above) and `back_on_task`
  (the four), and replaces FRUST-1's guard so both are fixed once written (today's guard compares a named
  column list, migration `:162-190`, so a new column it does not name could be changed in place);
  `frustrationResponses.ts`, its route and `components/FrustrationResponses.tsx` gain the two words.
  About 450 lines outside tests, after FRUST-1c merges (the brief: FRUST-1's files change only after it).
  Cost: a reset is recordable only as part of a frustration entry, so a calm reset after a lost round has
  no place, and FRUST-1's list keeps meaning "frustration responses" only if coaches never use it for one.
- **C: nothing new.** The coach writes the reset into FRUST-1's `response_note` and `back_to_work` text.
  Cost: no plain words for how they reset or how quickly; the same frustration-only limit as B.

Plain English: FRUST-1 records how a child handled being frustrated. A reset is how they come back after
something goes wrong, frustrated or not. A keeps the two apart; B bolts the reset onto the frustration
entry; C uses the text boxes already there.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched "reset", "cue word", "breath",
"refocus", "between round", "bounce back", "frustrat", OD-2026-10-10-003, OD-2026-10-17-022,
OD-2026-10-04-011), `docs/research/` ("reset" hits are drill exit conditions, app scrub and punch
variations; none about recording a reset), `docs/content-review/w4-sizing/` (no reset item),
`docs/current/FRUST1_PLAN.md` (puts CAP-J-005 out of scope), `docs/current/CLOUD_LANE_RULES.md`, this lane's
brief. This PR has no OVERWATCH comments yet.

**Q2 (none for Jason).** Staff only is not unclear (section 5), so no "QUESTION FOR Jason" is raised.

## 10. The named pass/fail test

**RESET-1a and 1b: `apps/web/src/server/pilot/resetEntries.pg.test.ts`**
(`npm run test:migrations:reset-entries`). Passes only if all hold, on a real Postgres:
1. (1a) the table refuses: a word outside each list, a blank or over-long text, an author role outside
   the three, an athlete of another gym, an author not staff of this gym, an entry about oneself, a soft-
   deleted athlete, a day after tomorrow; an in-place UPDATE of any column but the hide is refused; hiding
   twice and hiding by anyone but the author are refused; a direct DELETE is refused; deleting the athlete
   deletes the entries; an account purge nulls the author and changes nothing else;
2. (1a) the migration runs twice cleanly; the runner's readiness read fails when the guard trigger is gone;
3. (1b) through the real route: `coach`, `organization_admin`, `admin` record and read; `athlete`, `parent`,
   `volunteer`, `board`, `platform_owner` are refused on GET, POST and DELETE and nothing is written; a coach
   of another gym gets the hidden not-found; no response carries an account id; a hidden entry is gone from
   the list; only the author hides;
4. (1b) no existing reader changes: with a reset entry present, FRUST-1's list, the behaviour-observations
   list and the coach-observations read return the same rows as without it.

**RESET-1c:** `apps/web/components/resetEntries.test.tsx` (jest).

Where it runs: here and in CI's `pg` job. **CAN** run here: on 2026-12-08 at `9dcb8fa`, after `npm ci`,
`npm run test:migrations:frustration-responses` passed 80 of 80 in this cloud container (real Postgres).

Reviewers per PR: two fresh-context subagents, one on who can read and write what across organizations
and roles with families and minors in mind, one on whether every existing reader in sections 2 and 3
still means what it meant.

## 11. Out of scope (named, not built)

- Any count, trend, summary, score, flag, streak or AI reading of entries; linking an entry to a
  frustration entry, a behaviour report, a recognition, a pattern, a lesson or the athlete's own cue.
- The athlete or family seeing entries.
- Recording from the live session screen or the attempt log.
- Editing an entry in place; anyone but the author hiding one.
- The other domain-J capabilities.

## 12. Session check

This session schedules its own check about every 30 minutes while the PR is open (a one-shot scheduled
message back into this session, renewed at each check). ACK PROCEDURE 2026-11-24.
