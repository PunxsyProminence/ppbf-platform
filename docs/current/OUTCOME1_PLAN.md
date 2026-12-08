# OUTCOME-1 plan: session outcomes (CAP-D-012)

Lane OUTCOME-1, started by App Overwatch on 2026-12-08 under Jason's finish plan ("Q1 A, Q2 A": finish line = the 464 core capabilities; M3 = coaching depth) and OD-2026-12-03-011 ("i want to get everything started that missing"). This is the plan, written before any build. **OVERWATCH: GO on #2504 (2026-12-08T18:14Z)** for OUTCOME-1a, then 1b, then 1c, each its own PR, with **question 1 = A** (section 8) and two additions:
- no audit event, following the objective-link route (if one is ever added, the `auditEntityOwners.ts` resolver goes in the same PR);
- in 1c, "Record outcome" is disabled while a save is in flight.

Base: `origin/main` at `e120aa6`. Paths are under `apps/web/` unless shown otherwise. Labels: OBSERVED = read in the file at that line; INFERRED = my reading; UNVERIFIED = not checked.

## 1. What exists today (re-checked on `e120aa6`)

CONFIRM-XW marks CAP-D-012 PARTLY (`docs/current/CORE_CAPABILITY_CONFIRM_2026-12.md:37`). Re-read here:

- **Run close-out.** `POST /api/pilot/session-scripts/runs/[runId]` with `action: finish` (`app/api/pilot/session-scripts/runs/[runId]/route.ts:285-347`, roles `RUN_ROLES` coach, admin, organization_admin) sets `run_state` to `completed` or `abandoned`. It also takes `blocks_completed`, `athletes_present`, `reset_protocol_used` and three free-text fields: `deviation_note`, `what_worked` and `what_did_not` (`:318-323`).
  - One statement writes these, and only while `run_state = 'in_progress'` (`src/server/pilot/sessionScriptRuns.ts:686-713`). Once a run is settled, nothing writes those fields again.
  - The live screen sends them at `components/SessionScriptLiveDelivery.tsx:1209-1211`.
  - These are the coach's words about the **whole session**. They are not tied to an objective, and there is no "met / not met". OBSERVED.
- **Block link.** `pilot.session_run_development_block_links` (`infra/azure/pilot_slice_postgres_session_block_link_migration.sql:90-109`) records a coach's statement that a session supported one athlete's block. It cascades on run and block delete (`:105`, `:108`). The coach makes it on `app/coach/development-blocks/page.tsx:768`. The picker lists only settled runs (`src/server/pilot/sessionBlockLinks.ts:343`). The write itself checks only that the run exists (`:142-147`). OBSERVED.
- **Objective link.** `pilot.session_run_block_objective_links` (`infra/azure/pilot_slice_postgres_session_objective_link_migration.sql:112-135`) records a coach's statement that a session addressed one objective of that block. Its primary key is `(organization_id, run_id, objective_id)`. It cascades on objective delete and on block-link delete.
  - The module's header says the link is a statement and **not an outcome**, and that nothing is counted (`src/server/pilot/sessionObjectiveLinks.ts:1-47`).
  - Unlinking deletes the row (`:215-221`). OBSERVED.
- **Session staff notes.** `src/server/pilot/sessionStaffNotes.ts:11-69` holds a note **on one athlete**, either in a session or in a run, in the author's name. It is staff only (OD-2026-10-10-003 ruling 3) and can be edited or removed only by its author. It is per athlete, not per objective, and it has no outcome state. OBSERVED.
- **Block review.** `pilot.athlete_development_block_reviews` holds the coach's judgment of a **whole block**: append-only, many entries per block (`src/server/pilot/blockReview.ts:181-188`). It is the precedent for "a changed mind is a new dated row". It is not per session. OBSERVED.

Missing: nowhere does a coach record what a delivered session achieved **against the objectives it addressed**. That gap is CAP-D-012.

### Every reader of runs, staff notes and objective links (sub-agent sweep, spot-checked by me where marked)

**Readers of `pilot.session_script_runs` that return the three close-out notes.** All are staff only:

| Reader | Route and roles |
|---|---|
| `getLiveRunForCoach`, `listSettledRunsForScript`, `listSettledRunsForOrganization` (`sessionScriptRuns.ts:340, 1068, 1116`) | `GET /api/pilot/session-scripts/runs`, with `RUN_ROLES` coach, admin, organization_admin (`runs/route.ts:57`, checked). `?finished=true` is filtered further by `staffPermittedAthleteIds` (`:72`, checked). Screens: `components/FinishedSessions.tsx:95` (checked), `app/coach/session-scripts/page.tsx:283`, `CoachWorkspace.tsx:1506`, `SessionScriptLiveDelivery.tsx:889, 932` |
| `listSessionsForBlock` (`sessionBlockLinks.ts:217`) | `GET /api/pilot/coach/session-block-links?block_id=`, with `LINK_ROLES` coach, organization_admin, admin (`:60`, checked). Screen: `app/coach/development-blocks/page.tsx:575`, shown at `:1687-1699` (checked) |
| `listSessionsForObjective` (`sessionObjectiveLinks.ts:296`) | **No caller** outside its pg test (grep, checked) |

**Other readers of runs.** None of them returns the notes. Each uses timing, state or presence only:
- `blockEvidence` (`blockReview.ts:269`)
- `listCoachedSessionSeals` (`adultEarnedItems.ts:139`)
- `markedOnLiveRuns` (`onTheFloor.ts:113`; this one also has a family arm, `onTheFloorForFamily`, which returns no notes)
- `readSessionForTv` and the other TV reads (`gymTvs.ts:683, 197, 407, 780`)
- `roundTimers.ts:274`
- `behaviourSampleWindows.ts:124`
- `behaviourObservations.ts:265`
- `sessionNotes.ts:165`
- `sessionRunAthletes.ts:90`
- `sessionRunClass.ts:186, 221, 520`
- `stoppedComing.ts:161`
- `sessionScriptAuthoring.ts:774` (an existence check)

Some of these column lists are UNVERIFIED in the sweep. None is changed by this lane.

**Readers of `pilot.session_staff_notes`:**
- `listSessionStaffNotes` and `listRunStaffNotes` (`sessionStaffNotes.ts:327, 374`), through `GET /api/pilot/coach/session-staff-notes` with `STAFF_NOTE_ROLES` coach, organization_admin, admin. The screen is `SessionStaffNotesPanel.tsx`.
- `lastActivitySql` (`sessionScriptRuns.ts:207`) reads only a timestamp, for the idle close.

**Readers of the objective links:**
- Only `GET /api/pilot/coach/session-objective-links` (`LINK_ROLES`, every path gated on `getDevelopmentBlock`; `route.ts:51-109`, read).
- Only `app/coach/development-blocks/page.tsx:598, 971, 977` calls that route. `e2e/coach-journey.spec.ts:1068` stubs it.
- No athlete or parent route or screen reads either link table. The sweep grepped `app/api/pilot/{athlete,parent}`, `app/{athlete,parent}` and `components` for the table and module names. `components/DevelopmentBlockPlanView.tsx` has no fetch, and the family's `app/api/pilot/athlete/development-blocks/route.ts` imports neither link module (checked).

**Rulings checked.** I searched `docs/current/OWNER_DECISIONS.md` for: outcome, session outcome, objective, staff note, session run, run close, partly met, not judged. Two apply, and neither conflicts with this plan:
- **OD-2026-10-10-003 ruling 3:** "A coach's own session note is staff only: no athlete or parent view."
- **036a §5, answered by the owner on 2026-08-28** (`docs/capabilities/proposals/engine-unlock/036a-plan-vs-actual-execution-design.md`, indexed by OWNER_DECISIONS under "Decisions recorded elsewhere"):
  - D1: "Nothing a coach wrote is ever overwritten; a correction is a new entry."
  - D5: no single figure, percentage, grade or index.
  - D3 (a) let the family read the **block** review verbatim. That is a different record (the block, not a session), and this brief forbids a new reader. So outcomes stay staff only, under ruling 3 above (INFERRED).

Nothing rules on a per-session outcome. No CONFLICT.

## 2. What an outcome is recorded as, and where

**An outcome is the coach's statement, per objective a session addressed:**
- whether the objective was **met**, **partly met** or **not met** in that session, or **not judged**;
- an optional short note in their own words on what was achieved and how the group responded.

**Where.** A new append-only table, `pilot.session_run_objective_outcomes`. Each row is one statement about one (run, objective) pair.

- **Recorded only while the objective link stands.** The write checks, in SQL, that the link `(organization_id, run_id, objective_id)` exists, and the caller has cleared the block. "Addressed" stays the link's meaning; the outcome sits beside it and never changes it.
- **Recorded only on a settled run**: `run_state` is null, `completed` or `abandoned`. This is the same rule as the link picker (`sessionBlockLinks.ts:343`). An outcome is about a session that happened.
- **Append-only** (036a D1). A changed mind is a new dated row. The newest row is shown as the outcome, and the earlier rows stay readable below it as "Earlier entries". Nothing is edited or deleted, except by the database cascades in section 3.
- **Nothing is computed.** There is no default outcome. "No outcome recorded" (no row) and "Not judged" (the coach chose it) are two different states on screen. There is no count, no "2 of 3 met", no percentage and no score. An outcome never changes an objective's status: `completed` stays a separate choice by the coach. No AI is involved.
- **Who reads and writes:** coach, organization_admin and admin, through the same gate as the objective links (section 4). It is staff only. No athlete, parent, volunteer, board or platform_owner path, and no family screen.
- **Not per athlete.** An objective belongs to one athlete's block, so the outcome is about that block's objective, exactly as the objective link already is. No per-athlete outcome in a group session is added. (The brief keeps that out of scope, and no existing session reader admits one.)
- **Not on the run's close-out screen.** At close-out, the run is not yet tied to any block or objective. Blocks and objectives are linked later, on the development-blocks page. Bringing blocks into the close-out screen would add a per-child read to a gym-level screen. The close-out and its `completed` / `abandoned` state are not touched.

## 3. What I will build (after GO): three PRs, in order

The lane is about 900 changed lines outside tests, so it is split into three PRs, each 400 lines or fewer. This draft PR becomes OUTCOME-1a. After it merges, OUTCOME-1b and then OUTCOME-1c each get a new draft PR from this branch, recreated from `origin/main` under the same name.

### OUTCOME-1a: storage and runner (migration `session-objective-outcomes`)

New table `pilot.session_run_objective_outcomes`:

| column | rule |
|---|---|
| `organization_id` | text, not null, references `pilot.organizations` on delete cascade |
| `outcome_id` | uuid, not null, default `gen_random_uuid()`; primary key `(organization_id, outcome_id)` |
| `run_id` | text, not null; FK `(organization_id, run_id)` to `pilot.session_script_runs`, on delete cascade |
| `objective_id`, `block_id` | text, not null; FK `(organization_id, objective_id)` to the objectives table's primary key, on delete cascade. As built after review B on #2504: the plan first named the `(organization_id, objective_id, block_id)` unique index, but that made the index load-bearing, and the session-objective-link suite drops it. The objective–block pairing is held by the guard's link check, since the link's own key requires the objective to be on its block |
| `outcome` | text, not null, check in (`met`, `partly_met`, `not_met`, `not_judged`); no default |
| `note` | text, not null, default `''`, check `char_length(note) <= 2000` (the session staff note cap, `STAFF_NOTE_MAX`, `sessionStaffNotes.ts:75`) |
| `recorded_by_account_id` | text, **null**, references `pilot.accounts` on delete set null. This is GOAL-1a's pattern, which Overwatch checked on #2491, so that no account purge is blocked. |
| `recorded_at` | timestamptz, not null, default `now()` |

- **Indexes:** `(organization_id, block_id, run_id, objective_id, recorded_at desc)` for the block read, and `(organization_id, objective_id, recorded_at desc)` for the objective read.
- **Append-only guard:** a trigger refuses UPDATE and DELETE made directly. It admits the FK cascades (delete) and the account set-null from inside another trigger, as SKILL-1a's guard does.
- **The row is NOT keyed to the objective-link row.** If it were, unlinking would delete the coach's outcome words. Instead, the outcome stays when a link is removed. **This is QUESTION 1 below.**
- **No count, score or derived column.** The pg test pins the exact column list.

Files:
- `infra/azure/pilot_slice_postgres_session_objective_outcomes_migration.sql` (new, about 110 lines)
- `scripts/pilot-apply-session-objective-outcomes-migration.mjs` (new, about 170 lines). GOAL-1a's runner shape: one transaction, the declared write target, and `set local search_path to pg_catalog` before the readiness read.
- `src/server/pilot/privacyTiers.ts` (+2): the table joins `PUBLIC_SURFACE_FORBIDDEN_TABLES` as staff text, beside `training_attempt_partials`.
- registration:
  - `package.json` (+2: `pilot:apply-…`, `test:migrations:…`)
  - `.github/workflows/apply-migrations.yml` (+3/-2)
- tests:
  - `src/server/pilot/sessionObjectiveOutcomes.pg.test.ts` (new)
  - `migrationDispatchCoverage.test.ts` (orders it after `session-objective-link`)
  - `privacyTiers.test.ts` (pins the list)
- this plan file

Size: about 290 lines outside tests, estimated in the plan. **As built at `edf710d`: 362** (migration 187, runner 166, registrations and privacy tier 9; `git diff --numstat e120aa6`, tests and docs excluded).
- The built table has a third index, `(organization_id, run_id)`, so a run's delete cascade is indexed.
- The guard re-checks at insert, in the database, the three things the module will also check: the standing link, the settled run, and the writer's active coach or gym-admin seat (as SKILL-1a's guard does).
- The guard sets `recorded_at` to the database's `now()`.

### OUTCOME-1b: server module and route (no migration)

- `src/server/pilot/sessionObjectiveOutcomes.ts` (new, about 170 lines):
  - `recordSessionObjectiveOutcome`:
    - It first checks the write floor, `hasBlockWriteMembership`, before any existence read. This is called, as `sessionObjectiveLinks.ts:110` does, not copied.
    - It then runs one `insert … select` that requires, at once: the objective is on the block the caller cleared; the link stands; and the run is settled. Anything else returns a hidden not-found. No dedupe, so every entry is its own row.
  - `listOutcomesForBlock(organizationId, blockId)` returns flat rows for the block:
    - the outcome fields, joined through the **standing** link, with the run's `script_name` ("Plain session" when there is no script) and `delivered_on`;
    - newest first per (run, objective);
    - no count.
- `app/api/pilot/coach/session-objective-outcomes/route.ts` (new, about 150 lines): **a new route, with roles coach, organization_admin and admin** (the `LINK_ROLES` of the objective-link route). Every path is gated on `getDevelopmentBlock` and `block_id` is required, exactly as `session-objective-links/route.ts` is.
  - **GET `?block_id=`** returns `{ ok, outcomes }`. Each row carries `recorded_by_name` from `coachNamesByAccount` (`staffNameLookup.ts:41`), never the account id (OD-2026-10-06-025).
  - **POST `{ run_id, objective_id, block_id, outcome, note? }`** answers 201 with the row, 404 when hidden, and 400 for a bad outcome or a note over 2000 characters.
  - No PATCH and no DELETE.
- `src/server/pilot/apiRouteInventory.json`: two entries (a registration file, under the exception).
- tests:
  - the pg suite gains the module cases (section 6)
  - `app/api/pilot/coach/session-objective-outcomes/route.test.ts` (new)

Size: about 380 lines outside tests. **Nothing else changes.** `sessionObjectiveLinks.ts`, its route, `sessionBlockLinks.ts`, `sessionScriptRuns.ts` and every reader listed in section 1 stay as they are.

### OUTCOME-1c: the coach's screen (no migration, no route)

Changes to `app/coach/development-blocks/page.tsx` (about 200 lines), or a new component beside it if the page grows past readability:

- The page loads the block's outcomes with the session panel.
- **The session's history.** In "Sessions that worked this plan", under each objective marked **Addressed**:
  - its current outcome (label, the note verbatim, "by <coach name>", and the date) or "No outcome recorded";
  - a small form: outcome select (no preselected value), optional note, "Record outcome";
  - "Earlier entries" when there are any.
  - Unmarked objectives get no outcome control.
- **The objective's history.** In the "Objectives" panel, each objective lists the linked sessions that carry an outcome: date, session name, outcome, note and author.
  - The objective status select is unchanged and is never moved by an outcome.
- A failed read says "could not be read", not "none", as the page already does for links (`:1646-1652`).
- No count, tally or bar anywhere.
- Tests:
  - `app/coach/development-blocks/page.test.tsx` (fetch mock and cases)
  - `e2e/coach-journey.spec.ts` (one stub line for the new route, if the journey needs it)

## 4. Who can read and write what

| Who | Read outcomes | Record an outcome |
|---|---|---|
| coach of this gym (any athlete of the gym, OD-2026-10-11-007, through `getDevelopmentBlock`) | yes, per block | yes, if they also hold an active block-write membership here |
| organization_admin, admin | same | same |
| athlete, parent, volunteer, staff, board, platform_owner | no: `requireRole` refuses them | no |
| any role in another organization | no: the block read is scoped to the caller's organization, and every query filters on `organization_id` | no |

- These are the same admits as `GET/POST /api/pilot/coach/session-objective-links` today, so there is **no new reader** of athlete records.
- There are no warnings, gates or blocks on anyone's training. The only refusals are input checks on the record itself: a standing link, a settled run, and the four allowed values.

## 5. Allowlist

- **1a:** the seven files and the plan file named under OUTCOME-1a.
- **1b:** the module, the route and its test, `apiRouteInventory.json`, and the pg suite.
- **1c:** `app/coach/development-blocks/page.tsx`, its `page.test.tsx`, an optional new `components/SessionObjectiveOutcomes.tsx` with its test, and `e2e/coach-journey.spec.ts`.

Nothing else. Before each push, the files are checked against every open PR. On `e120aa6`, the open PRs #2479, #2408 and #2364 hold none of these files. SKREG-1 and ICOMP-1 work in skill ratings, assessments, `patterns/lessons.ts` and `app/coach/intervention-protocols`, and none of those is in this allowlist.

## 6. The named pass/fail test

**`src/server/pilot/sessionObjectiveOutcomes.pg.test.ts`**, run on embedded Postgres with `npm run test:migrations:session-objective-outcomes` from `apps/web`.

**CAN run here.** On 2026-12-08 at `e120aa6`, after `npm ci`, `npm run test:migrations:session-objective-link` passed 25 of 25 in this cloud container. AGENT_KERNEL's line saying a container cannot is out of date for this container (as FAIL-1 also found). That line is reported here, not edited.

**1a passes only if all of these hold:**
- the column list matches exactly, with no count or score column;
- an outcome outside the four values is refused, and so is a note over 2000 characters;
- a direct UPDATE or DELETE is refused;
- deleting the objective or the run cascades, and so does the retention purge's per-athlete delete. (The organization foreign key is declared on delete cascade and pinned by the runner's readiness check. It is not tested by a delete: in the full schema, `delete from pilot.organizations` is refused first by an existing `accounts` foreign key. Reviewer A, #2504.)
- deleting the recording account sets `recorded_by_account_id` to null and keeps the row;
- removing the objective link leaves the outcome rows in place;
- the runner refuses an unmigrated database and accepts a migrated one, and a second apply is a no-op.

**1b adds these to the same suite:**
- recording is refused without a standing link, on an `in_progress` run, for an objective on another block, from another organization, and from an account with no block-write membership;
- a second record keeps the first row;
- the block read returns only outcomes whose link still stands;
- on a group run serving two children's blocks, block A's read never returns block B's outcomes;
- no response field is a count.

The route test covers each refused role (403), the hidden block (404) and bad input (400).

**1c's test is `app/coach/development-blocks/page.test.tsx`**, which checks that:
- recording an outcome works;
- "No outcome recorded" and "Not judged" render differently;
- earlier entries show;
- the objective's history lists the outcome;
- no text matching a count or percentage appears.

## 7. Size

| PR | Outside tests | Migration | New route |
|---|---|---|---|
| OUTCOME-1a | ~290 | `session-objective-outcomes` | none |
| OUTCOME-1b | ~380 | none | `/api/pilot/coach/session-objective-outcomes` GET, POST; roles coach, organization_admin, admin |
| OUTCOME-1c | ~200 | none | none |

The time box is one week. If it runs short, 1c is cut back to the session-side display first, and the objective-side history follows.

## 8. Question

**QUESTION FOR App Overwatch: when a coach unlinks a session from an objective, what happens to the outcomes recorded on that pair?**

- **A (recommended): kept, and shown only while the link stands.** Unlinking works exactly as today. The outcome rows stay in the table but are not read while unlinked. Linking again brings them back.
  - Plain English: nothing a coach wrote is lost (036a D1), and the screen never shows "met" for an objective the coach now says the session did not address.
- **B: deleted with the link** (FK to the link row, on delete cascade).
  - Plain English: simpler, but one click on "Unlink" erases the coach's outcome words.
- **C: kept and still shown**, labelled "this session is no longer marked as addressing this objective".
  - Plain English: most transparent, but it adds a second state to every reader, and a stale outcome sits beside a link the coach withdrew.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched for outcome, objective, unlink, staff note, session run), 036a §5 (D1 covers corrections, not unlinking), `docs/research/` (searched for session outcome and objective outcome: no match), this brief, and this PR's comments (none yet).

No other question. The readers are settled by OD-2026-10-10-003 ruling 3 and the brief's no-new-reader rule. Corrections are settled by 036a D1.
