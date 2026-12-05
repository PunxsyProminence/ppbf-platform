# SP-14 plan: the session's contact level at End session (lane SP14)

Plan only. Nothing here is built until App Overwatch posts `OVERWATCH: GO` on this plan's PR. This lane touches no database (staging or production) and applies no migration.

**Labels.** OBSERVED = read in code at main `ee2fc79f0f2bfcd087f7023eef89d0d9d27d799b`, with file:line (paths under `apps/web/` unless they start `infra/` or `docs/`). INFERRED. UNVERIFIED. REPORTED = Claude Science's spec (research R-C, 2026-12-03, written at main `3fad279c`), relayed by the lane brief; the research file is not in this repo (grep of `docs/research/` for "R-C", "SP-14", "whole-session": 0 hits), so every line of it was re-checked below on main.

**Sources read.** The lane brief (Jason 2026-12-03 "b"; OD-2026-12-03-011 "i want to get everything started that missing"); `docs/current/CLOUD_LANE_RULES.md`; `AGENT_KERNEL.md`; `docs/current/OWNER_DECISIONS.md` (OD-2026-12-03-008, -011, -017; OD-2026-12-02-005; OD-2026-11-15-007; OD-2026-10-10-007); `docs/backbone/` D-SP14 and D-Q01; plan PR #2379 (BB2-FU). `docs/content-review/w4-sizing/W4_SIZING.md` has no SP-14 section (grep "SP-14|SP14|logged_contact_level|contact level reached": 0 hits).

## 0. SP-14's home moves off `pilot.activity_log`

D-SP14 put the level on `activity_log.logged_contact_level` (`docs/backbone/DECISION_REGISTER.json:768-778`; `SCHEMA_PROPOSAL.md:233-237`; `DATA_MODEL.md:327-332`). App Overwatch's Placement A (lane brief; a technical call, not Jason's words) stores each member's level with the session's presence marks instead. OBSERVED reasons:

- An `activity_log` row needs a sign-in account (`person_account_id text not null references pilot.accounts`, `infra/azure/pilot_slice_postgres_activity_log_migration.sql:45`), and most athletes have none (`src/server/pilot/sparringExposure.ts:24-29`). `recordActivity` has no caller outside tests (`src/server/pilot/activityLog.ts:100`; grep of `src/` and `app/`).
- `activity_log` is the athlete-day attendance record (CT-13); a presence mark is "SESSION DETAIL, NOT ATTENDANCE" (`infra/azure/pilot_slice_postgres_session_run_athletes_migration.sql:26-33`; `src/server/pilot/sessionRunAthletes.ts:19-27`).

So nothing in this plan writes `activity_log`, and attendance, floor hours and accounts do not change. OD-2026-12-03-008 call 2 (Q1 B: SP-14 "held as FUTURE until a staff screen writes `pilot.activity_log`") was App Overwatch's own call; this brief is its newer call on SP-14. The Backbone documents that name `activity_log` belong to Claude Science. This lane does not edit them; App Overwatch passes the move on.

## 1. What is on main today (OBSERVED)

- **Screen.** `/coach/class` mounts the live console `components/SessionScriptLiveDelivery.tsx` (`app/coach/class/page.tsx:278`). It is a floor page: `KioskSurface` in `app/coach/class/layout.tsx`, listed in `src/design/kioskTapFloor.test.tsx:167`.
- **End session.** "End session..." opens the settle panel (`SessionScriptLiveDelivery.tsx:1562`), where every field is optional (:1567-1571). "Record as completed" and "Record as abandoned" build one body, `{ action: 'finish', run_state, ... }` (`finishBody` :1124, `settle` :1148). That body is sent through the page's save queue with a request key (`keptRunAction` :938) or sent plainly (`mutateRun` :1017). A settled run goes up through `settledByThisConsole` (:483). The class page then drops the console and says "This session was recorded as ..." (`app/coach/class/page.tsx:286-293`).
- **Route.** `PATCH /api/pilot/session-scripts/runs/[runId]`. Its roles are `coach`, `admin` and `organization_admin` (`route.ts:44`). The finish accepts a closed list of fields (:46-53, :222-271), and any other field gets a 400.
- **Module.** `finishSessionScriptRun` (`src/server/pilot/sessionScriptRuns.ts:842`) acts only on the delivering coach's own live run (`requireOwnLiveRun` :356; another coach's run gets a 404, the same answer as a missing run). `keyedSessionScriptRunAction` (:902) locks the run and records the request key on the run's audit event, using `recordedAsk` (:875). `settleRun` (:716) runs `FINISH_SQL` (:687) in one transaction. The time comes from the server's clock: `ended_at = now()`, and an open pause is banked.
- **Presence.** `pilot.session_run_athletes` has one row per (run, athlete) (migration :80-102). A mark that is taken back keeps its row, with `removed_at` set. Only the delivering coach writes it, while the run is live, and that coach must be staff here and reach the athlete (`sessionRunAthletes.ts:29-36`; `lockStaffMembership`, `src/server/pilot/sessionStaffNotes.ts:181`). It is a staff-only table (`src/server/pilot/privacyTiers.ts:764`). The present list, by name, comes from `GET .../runs/[runId]/athletes` (`listPresentAthletes`, `sessionRunAthletes.ts:310`).
- **Tied class.** `session_script_runs.class_id` (`infra/azure/pilot_slice_postgres_session_run_class_migration.sql:99-106`).
- **Day.** `delivered_on` is `coalesce(<day given>, current_date)` (`sessionScriptRuns.ts:459`). That is the database's date, not the gym's day. INFERRED: the database's time zone was not read.
- **P22.** The gated levels are `controlled_sparring` and `open_sparring` (`src/server/pilot/medicalRestrictions.ts:457`). `medicalRestrictionNote` and `assertNoMedicalRestriction` check the gym day(s) and take a transaction client (:530-600). `medicalRestrictionRefusal` gives the refusal words (:547). Reads made before a migration is applied are tolerant (`readTolerant` :640, codes 42P01 and 42703). Group precedent: the group Coach Card skips and lists restricted members (`src/server/pilot/coachCards.ts:292-302`).
- **P14.** `recordShowings` (`src/server/pilot/appNotes.ts:399`), `memberSparringNotes` (:438), `assignmentNotes` (:510), and the pairing note "No partner is named on this entry." (:285). The source kinds on main are `sparring_exposure`, `sparring_incident`, `bout_record`, `drill_assignment` and `workout_issue`. The last two were widened in place by BB2-FU FU-3 (`infra/azure/pilot_slice_postgres_app_note_events_migration.sql:65-74`; OD-2026-12-03-008 call 2, Q3 A). Every coach Sparring Exposure save fires the notes (`app/api/pilot/coach/sparring-exposure/route.ts:448`). A segment's day is `session_date`, otherwise the linked activity's `occurred_on` (`sparringExposureDay`, `sparringExposure.ts:182`).
- **Notes list.** `components/AppNotesList.tsx:196` takes `whoOf` to name a member, and has the one-tap "seen".
- **Words.** The five levels are named in `src/lib/drillPresentation.ts:7-13` ("No contact", "Light technical contact", "Conditioned contact", "Controlled sparring", "Open sparring"). The ladder is `src/server/pilot/contentImport/vocabularies.ts:41-55`.

The R-C spec (REPORTED) checked against main: "End session..." is at :1562 (OBSERVED). The roles match `route.ts:44` (OBSERVED). "Own run only" is `requireOwnLiveRun` (OBSERVED). Minutes, class and saver are already on the run row (`sessionScriptRuns.ts:36-65`, OBSERVED).

## 2. Storage: one new migration, `session-run-contact-level`

File: `infra/azure/pilot_slice_postgres_session_run_contact_level_migration.sql`. It is additive and catalog-guarded, in the same way as the session-run-class migration (:99-185).

- **Each member's level.** `pilot.session_run_athletes.contact_level text null`, with the check `pilot_session_run_athletes_contact_level_check`: null, or one of `none`, `light_technical`, `conditioned`, `controlled_sparring`, `open_sparring`. Null means "Not set" and never means `none`.
- **The session's level, as the coach chose it.** `pilot.session_script_runs.contact_level_reached text null`, with the check `pilot_ssrun_contact_level_reached_check` (null or the same five).
- The migration fails loudly if `pilot.session_run_athletes` is missing. There is no default, existing rows read null, no data changes, and no index is added (nothing lists by level). Both columns get comments: session detail, not attendance; SP-14 (D-SP14 narrowed, moved here by Placement A).
- **Not stored, because the run already has it.** Minutes (`started_at`, `ended_at`, `paused_seconds`), the class (`class_id`) and the saver (`delivered_by_account_id`).
- **Privacy and cascades.** Both columns sit on staff-only tables that are already registered (`privacyTiers.ts:764`), and the rows already go with their run and athlete. `privacyTiers.ts` is not edited.
- **`vocabularies.ts`.** The `contact_level` list gains the two constraint lines, so `contentImportVocabularies.pg.test.ts` keeps the ladder and both checks together. This follows the shape BB2-FU proposed for its SP-14 column (#2379 section 2).
- **Runner.** `apps/web/scripts/pilot-apply-session-run-contact-level-migration.mjs`:
  - `BEGIN`;
  - `set local lock_timeout = '10s'` on the next line (OD-2026-12-03-008 call 1);
  - the SQL;
  - a readiness check: both columns exist and both checks admit exactly the five values;
  - `COMMIT`, or `ROLLBACK` on any error.
- **Registrations.** `apps/web/package.json` gets `pilot:apply-session-run-contact-level` and `test:migrations:session-run-contact-level`. `.github/workflows/apply-migrations.yml` gets the choice list and both `all` lists, after `session-run-class`.

**The P14 source kind (named for the GO).** The P14 showings for this save need a source kind, `session_run`, whose source id is the run id. The app-note-events migration drops and re-adds every check on each run (its header :25-27), so a later file cannot widen it. `session_run` is therefore added in place in that file. This is the same reasoning and the same kind of edit as OD-2026-12-03-008 call 2, Q3 A, which I apply here rather than ask again. As a result, the migration PR's `MIGRATIONS:` line names `session-run-contact-level` and `app-note-events`. It is still one new migration file.

## 3. The save: it rides the finish (Q1, recommended A)

**The finish's fields.** The list at `route.ts:46-53` gains two:
- `contact_level_reached`: one of the five. Absent means "Not set".
- `athlete_contact_levels`: a list of `{ athlete_id, contact_level }`, where each level is one of the five. The list holds at most 500 entries (the `NO_SHOWS_MAX` precedent, `route.ts:63`). Each id is 1 to 200 characters (`isIdText`), with no repeats. A row left at "Not set" is not sent.
- Anything else gets a 400, as today. A finish with neither field is exactly today's.

**In `settleRun`'s transaction, before `FINISH_SQL`.** This covers both the plain and the keyed path, so the levels and the finish are one transaction.
1. The caller must be staff here, under the marks' existing rule (`lockStaffMembership`). If not, no level is written and each named member is listed `not_permitted`.
2. The named members' rows are locked `for update`, but only where the mark stands (`removed_at is null`) and the athlete is not deleted. A named member without a standing mark is listed `not_marked_present`, and nothing is written for them.
3. P22 is applied per member (section 4).
4. `contact_level` is written on each accepted row, and `contact_level_reached` on the run.
5. `FINISH_SQL` settles the run, unchanged.

**Before the migration is applied.** The level writes run under a savepoint. An undefined column rolls back to that savepoint, the session still settles, and the answer says the levels were not saved. This is P22's tolerant pattern (`readTolerant`). SP-14 never makes a finish fail.

**The day.** The session's day is the gym day of the run's `started_at` (`gymDayOf`, `medicalRestrictions.ts:485`). It is not `delivered_on` (section 1).

**The answer.** It stays `{ run }` when no level was sent. When levels were sent, it adds:
- `contact_levels`: `{ state: 'saved' | 'not_saved', saved: [{ athlete_id, contact_level }], not_saved: [{ athlete_id, reason, message? }] }`;
- `medical_restriction_notes`: `[{ athlete_id, ...note }]`;
- `app_notes` (section 5).

**Request key (W4 item 7).** `recordedAsk` adds the levels to what a finish's key is recorded with, but only when levels are sent. So a key reused with different levels is refused `SESSION_RUN_KEY_REUSED`, and a kept finish from a page loaded before this change still matches its key. A resend of a key that already landed writes nothing. Its answer gives the levels as stored and shows the notes again without recording a second showing (SAVEFAIL-P3 Q2 A, OD-2026-12-03-008 call 3, applied to this save).

## 4. P22 at the save, per member

- **At `controlled_sparring` or `open_sparring`.** If a restriction blocks the member on the session's gym day (`medicalRestrictionNote` on the transaction's client), the level is not saved. The member stays at "Not set" and is listed with P22's own refusal words (`medicalRestrictionRefusal`: "Not saved: A USA Boxing medical restriction is on file ..."). The rest of the session saves and the session settles (Q2 A; the group Coach Card's skip-and-list). There is no override.
- **At `none`, `light_technical` or `conditioned`.** The level saves. A member the restriction blocks gets P22's note (OD-2026-11-15-007 ruling 1: "Entries at none, light_technical and conditioned save, with the note"; OW25-11 "B: Block only the two sparring levels").
- **At "Not set".** Nothing is written for the member, P22 is not checked and no note is shown, including for a member under a restriction. Sources: the lane brief; OD-2026-12-02-005 item 6 (Q30: "never reads as no contact, never blocks, and carries no further warning"); OD-2026-10-10-007 ruling 3.
- **The session's own level** is the coach's statement about the session, not an entry for a member, so P22 does not apply to it.

## 5. P14 notes at the save, per member, after the commit

- **When they fire.** For each member saved at `controlled_sparring` or `open_sparring` who has no sparring segment that day. "No segment" means no `pilot.sparring_exposure` row for that member whose day (`sparringExposureDay`) is the session's gym day. A segment at any stage counts, because every Sparring Exposure save already fires the notes (`sparring-exposure/route.ts:448`). Sources: D-SP14, "for sessions logged as controlled or open sparring without a sparring segment"; D-Q01.
- **When they do not fire.** At `light_technical`, `conditioned`, `none` or "Not set" (D-Q01). Also not for a member whose sparring level P22 did not save (as BB2-FU section 4).
- **The notes themselves.**
  - The five keys and their texts are as BB2-12 built them, unchanged.
  - Each member's showings are recorded under `session_run` with the run id, using PK-01's per-member 7-day full or badge rule.
  - No partner is named, so the pairing note reads "could not check: No partner is named on this entry." (appNotes.ts :285), as in FU-6.
- **Never blocking.** The notes are evaluated after the finish commits and never throw (appNotes.ts header). A failure is listed as unchecked. A `null` answer means the notes call failed, and the screen says so: never "no notes".
- **New in `appNotes.ts`.**
  - `session_run` in the source-kind type.
  - `sessionRunNotes`: the segment check, then `assignmentNotes`' loop with source `{ kind: 'session_run', id: runId }`.
  - A replay form that reads the run's recorded showings and shows them again without writing.

## 6. The screen

These fields go inside "End session...", above the finish buttons.

- **"Contact level reached".** A select with "Not set" (the default), "No contact", "Light technical contact", "Conditioned contact", "Controlled sparring" and "Open sparring" (the words from `drillPresentation.ts:7-13`; "Not set" from Q30). The copy is PROPOSED and Jason's to change.
- **One row per athlete marked here.** Each row has the name and the same select. A row starts at the session's level and follows it until the coach changes that row. The present list is read when the panel opens, and again when the marks change, as the no-shows offer already does (`presentFromMarks` :1105, `SessionNoShows` :1574).
- **Nothing else is asked.** Minutes, class and saver come from the run.
- **Unknown or empty.** If who is here cannot be read, the panel says so, and no member's level goes with the finish (unknown, never none). With nobody marked, there are no rows.
- **The finish buttons.** "Record as completed" and "Record as abandoned" send the levels with the finish (section 3). Nothing new holds, gates or warns on the buttons.
- **After the session settles.** The class page shows these under its "This session was recorded ..." line (page :286-293):
  - each P22 line, by member name (not saved at sparring, or the note);
  - a line for each member no longer marked here (copy PROPOSED);
  - the P14 notes, through `AppNotesList` with `whoOf` and its one-tap "seen".

  These are mat-paper information cards. They never use the `--locked` red, add no new warning, banner or disclaimer, and use only P22's and P14's existing words plus the one PROPOSED line.
- **Floor rules.** The selects and the "seen" tap are at least 55px (`--tap`), and the text is at least 19.1px (`--t-md`).
- **Files.** The fields are a new component, `components/SessionContactLevels.tsx`. The 1,683-line console gains only its mount, the body fields, and passing the answer to `onSettled`: `SettledRunSummary` (:242) gains the answer's three extras.

## 7. Tests that fail first

**SP14-1 (migration)**
- `sessionRunContactLevelMigration.pg.test.ts` (new). Before the migration, both columns are absent. After it, existing rows read null and each of the five levels saves; `hard`, `sparring` and `''` are refused by the two named checks. A re-run changes nothing. The session-run-athletes and session-run-class runners, re-run after it in `all` order, still pass readiness and keep the columns.
- `appNoteEventsMigration.pg.test.ts` (edit). `session_run` saves, and a re-run with such a row present passes. Main's SQL fails that re-run, because its re-add refuses the row.
- `contentImportVocabularies.pg.test.ts` with the two new constraint lines.
- Also red until done: `migrationDispatchCoverage.test.ts` and `pgTestCoverage.test.ts` until the new slug and suite are registered, and `scripts/migration-runner-lock-timeout.test.ts` for a runner without `lock_timeout`.

**SP14-2a (save on the finish, P22)**
- Route test (`[runId]/route.test.ts`): a bad level, repeated ids, more than 500 rows, or a row with a stray field each get a 400. A finish without the fields answers exactly `{ run }`.
- `sessionContactLevels.pg.test.ts` (new):
  - each member's level and the session's level are stored; "Not set" rows stay null;
  - no row is added to `pilot.activity_log`, and `scheduler_attendance` is unchanged (counts before and after);
  - a mark taken back gives `not_marked_present`, with nothing written;
  - a restricted member at `controlled_sparring` gets `not_saved` with P22's words, while the others save and the run settles;
  - a restricted member at `conditioned` saves with P22's note;
  - a restricted member at "Not set" gets nothing and no note;
  - another coach's run gets a 404 and nothing is written;
  - keyed: the same key with the same levels writes nothing and answers with the stored levels; the same key with other levels gets 409 `SESSION_RUN_KEY_REUSED`;
  - on a schema without the migration, the finish settles and says the levels were not saved.

**SP14-2b (notes)**
- `appNotesSessionRun.pg.test.ts` (new):
  - a member at `controlled_sparring` with no segment that day: notes are recorded under `session_run` and the run id;
  - a segment that day: none for that member;
  - a segment on another day: the notes fire;
  - `conditioned`: none;
  - the pairing note is listed as not recorded;
  - a failing notes read leaves the run settled and the notes unchecked;
  - a replay shows the notes again with no second row.

**SP14-3 (screen)**
- `components/SessionContactLevels.test.tsx` (new):
  - the default is "Not set" and is never shown as "No contact";
  - there are six options;
  - rows follow the session's level until changed;
  - "Not set" rows are not sent;
  - the present-list read failing says so and sends no member level;
  - the selects carry the 55px tap and the 19.1px text.
- `components/sessionScriptLiveDelivery.test.tsx` (edit): the finish body carries the levels, and with everything at "Not set" it is identical to today's.
- `app/coach/class/page.test.tsx` (edit): after a settle, the P22 lines, the not-marked lines and `AppNotesList` render with member names; an answer without the extras shows today's line only.
- Each new guard (the mark check, the P22 skip, the segment check, the key comparison) is proved by `npm run mutation:prove`.

**Run here or in CI.** This container cannot run `.pg.test.ts` (no Postgres; AGENT_KERNEL "Running the tests"). The pg suites run in `pre-release-migrations.yml` and CI. Jest suites are run here by path.

## 8. PR split

Sizes are INFERRED and count changed lines outside tests. Each PR is a draft from main, built by Opus at high effort, with two adversarial reviewers (it touches minors' data, a migration and the P22 gate).

| # | PR | Migration | Files (new unless marked) | Size | Ships |
|---|---|---|---|---|---|
| SP14-1 | storage | `session-run-contact-level`; `app-note-events` (edited) | `infra/azure/pilot_slice_postgres_session_run_contact_level_migration.sql`; `apps/web/scripts/pilot-apply-session-run-contact-level-migration.mjs`; `infra/azure/pilot_slice_postgres_app_note_events_migration.sql` (edit: the list); `apps/web/src/server/pilot/contentImport/vocabularies.ts` (edit: two lines); registrations; tests | ~250 | first; applied in a release on Jason's word |
| SP14-2a | save on the finish, P22 | none | `apps/web/src/server/pilot/sessionContactLevels.ts`; `apps/web/src/server/pilot/sessionScriptRuns.ts` (edit); `apps/web/app/api/pilot/session-scripts/runs/[runId]/route.ts` (edit); `scripts/ci-classify-paths.mjs` (edit, if a pg suite reaches the new module); `apps/web/package.json` (test line); tests | ~280 | after SP14-1 |
| SP14-2b | P14 notes | none | `apps/web/src/server/pilot/appNotes.ts` (edit); `sessionContactLevels.ts` and `route.ts` (edit: the notes in the answer; the replay); tests | ~120 | SHIP WITH SP14-3 |
| SP14-3 | the screen | none | `apps/web/components/SessionContactLevels.tsx`; `apps/web/components/SessionScriptLiveDelivery.tsx` (edit); `apps/web/app/coach/class/page.tsx` (edit); tests | ~300 | SHIP WITH SP14-2b |

- The order is SP14-1, SP14-2a, SP14-2b, SP14-3.
- SP14-2b and SP14-3 reach production in the same release, because a showing recorded with no screen to show it is false (the BB2-12/13 rule; #2379 FU-6/FU-7).
- SP14-2a alone takes levels that no screen sends yet, and records no showing.
- Any PR over about 400 lines is split before it is pushed.

## 9. Permissions and gates (named for the GO)

- **No route's roles change** (`RUN_ROLES`, `route.ts:44`). There is no new route, only two finish fields, so `apiRouteInventory.json` is untouched.
- **Who writes.** It is the finish's existing rule: the delivering coach's own live run. For the member rows, it is also the marks' existing staff-here rule (`lockStaffMembership`). Both rules exist today; using the second on the finish's member writes is named here.
- **One gate.** P22's existing gate on a member's sparring level, as skip-and-list (Q2). There is no new gate, warning, banner or disclaimer.
- **No athlete or parent read path.** Both columns are on staff tables. The on-the-floor line reads named columns only (`src/server/pilot/onTheFloor.ts:120-130`) and is unchanged.

## 10. Collisions (open PRs read 2026-12-04 with `gh api`)

- **#2400 (SAVEFAIL-P3 PR-b)** holds `medicalRestrictions.ts`. This plan only calls its exports and edits nothing in it.
- **#2397 (PRIV-1)** holds `privacyTiers.ts` and `apiRouteInventory.json`. This plan edits neither.
- **SAVEFAIL-P3 PR-c** (the sparring segment save; not open at this read) is ordered after BB2-FU's FU-6 on `appNotes.ts` (OD-2026-12-03-008 call 4). SP14-2b also edits `appNotes.ts`, so I name it for App Overwatch to order.
- **Registration files.** #2403, #2400 and #2398 hold `apps/web/package.json` and/or `.github/workflows/apply-migrations.yml`. Under the registration-file exception, this plan adds lines only, and merges origin/main in before READY-FOR-MERGE-CHECK.
- **No other open PR** touches `SessionScriptLiveDelivery.tsx`, `sessionScriptRuns.ts`, the run route, `sessionRunAthletes.ts`, `app/coach/class/`, `AppNotesList.tsx`, `vocabularies.ts` or the app-note-events migration.
- Before each build push, its file list is checked against every open PR again.

## 11. Questions for App Overwatch

These are posted in the PR in the official form. Recommended options are listed first.

- **Q1. Where the levels are saved.**
  - (A) On the finish: one tap, one transaction, one request key.
  - (B) A separate save in the panel before the finish.
- **Q2. P22 for a restricted member at a sparring level.**
  - (A) Skip that member's level and list them; the session settles.
  - (B) Refuse the finish until the coach changes that row.
- **Q3. Where the stored level is read back.**
  - (A) Nowhere new in this lane.
  - (B) Also on Finished sessions.

## Not in this plan

- No write to `pilot.activity_log`, and no change to attendance, floor hours, accounts, sign-in or roles.
- No edit to the Backbone documents (`docs/backbone/`).
- No database touched, and no migration applied by this lane. Migrations apply only in a release on Jason's word.
