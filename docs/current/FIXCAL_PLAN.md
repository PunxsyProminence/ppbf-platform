# FIX-CAL plan (lane FIX-CAL, 2026-12-05)

Read-only plan for the four calibration follow-ups in the brief. Every item came
from a lane comment (ACTIVE_WORK rows "Follow-ups from the 2026-12-02 lanes" and
"Follow-ups from the 2026-12-05 lanes") and was re-checked here in code on main
`e340b5fc1605c4b7d5e4086bc1d4a59005fd7153`. Labels: OBSERVED (read in code,
file:line), INFERRED, UNVERIFIED.

## Item 1. Counter and defends keys null the whole key: NOT REAL ON MAIN, drop

- The creating migration still declares the whole-key form
  (`infra/azure/pilot_slice_postgres_calibration_annotations_migration.sql:301-308`), and that is on purpose:
  CAPDEL left it unedited (OBSERVED).
- CAPDEL #2440 (`0333c9d912e75b6a7f8c7049cb0c779977a4658d`) added
  `infra/azure/pilot_slice_postgres_composite_set_null_scope_migration.sql`. It drops and re-adds both keys as
  `on delete set null (counter_against_event_id)` (:149) and `on delete set null (defends_against_event_id)` (:162)
  (OBSERVED, :137-165).
- The received-punch key was created scoped from the start:
  `infra/azure/pilot_slice_postgres_calibration_received_punch_migration.sql:159-161`,
  `on delete set null (received_from_event_id)` (OBSERVED).
- The pg proof the brief asks for already exists:
  `apps/web/src/server/pilot/compositeSetNullScopeMigration.pg.test.ts:635-660`. It runs the statement
  `deleteAnnotationEvent` issues. Before the migration the delete fails NOT NULL; after it, only the pointer is
  cleared (OBSERVED by reading the test; this lane did not run it). It is registered as
  `test:migrations:composite-set-null-scope` (`apps/web/package.json:298`).
- Whether `composite-set-null-scope` is applied on staging or production: UNKNOWN. This lane touches no database.

## Item 2. PUT 409 on a marked event vs "Replace it and remove the marks": NOT REAL ON MAIN, drop

- REPLACE409 #2371 (`06841b7`) removed that confirm. On main the page sends PATCH for every body-point set
  (`apps/web/app/teach-shadow/annotation/page.tsx:608`, `const editsInPlace = isBodyPointSet`; :1121). The
  confirm state holds only `'delete'` (:569). PUT is sent only for a set whose version holds no body points, and
  such a set can hold no marks (`apps/web/app/api/pilot/calibration/events/route.ts:233`, :269) (OBSERVED).
- The text "Replace it and remove the marks" is not in `page.tsx` on main (grep, OBSERVED).

## Item 3. A deleted punch silently unlinks its received punch: REAL, build

- DELETE removes the punch with no check for a received link (`events/route.ts:431-472`). The key clears the
  received punch's link (received-punch migration :159-161), and the list then shows "not linked to a punch"
  (`page.tsx:370`) (OBSERVED).
- The existing delete confirm (`page.tsx:1999-2030`, `data-testid="event-marks-warning"`) opens only when the
  event holds marks (`page.tsx:1991`). A linked punch with no marks is deleted with one tap and no word (OBSERVED).
- Ruling: OD-2026-12-02-015 item 8, F6: "one plain sentence in the existing delete confirm saying the received
  punch stays and will show as not linked. No new dialog and no block."
- Fix: QUESTION FIX-CAL-Q1 in the PR, on the no-marks case. Under A: the same confirm also opens when a received
  punch in the set names this punch, with the one sentence, "The received punch linked to it stays, and will show
  as not linked." The title reads by case. "Delete it anyway" stays; "Keep the marks" reads "Keep it" when there are no marks, so it does not name marks that are not there. Under B: the sentence
  goes only in the confirm that already opens (the punch holds marks).
- Files (PR FIXCAL-3): `apps/web/app/teach-shadow/annotation/page.tsx`. Tests in
  `apps/web/app/teach-shadow/annotation/page.test.tsx`. About 30 lines outside tests.
- Tests that fail first:
  1. A 0.5 set: a punch named by a received punch, holding marks. Delete shows the confirm with the marks text and
     the sentence.
  2. (A only) A 0.5 set: a linked punch with no marks. Delete shows the confirm with the sentence and sends no
     DELETE until "Delete it anyway".
  3. Controls: a punch nobody names, with no marks, is deleted at one tap (no confirm, no sentence). A marked,
     unlinked punch shows the marks text without the sentence.

## Item 4. accept_a recorded with neither_valid or b_event_real: REAL, build

- `recordAdjudication` checks each vocabulary on its own (`apps/web/src/server/pilot/calibration/adjudication.ts:229-236`)
  and refuses a verdict when both events are present (:246-251). It never checks the resolution against the
  verdict (OBSERVED, :226-300).
- `gold.ts:621-622` already refuses body points on such a record: `neither_valid`, or the other side's event named
  as the real one (OVERWATCH 7441235955 on #2390, 7b-1-Q2 A) (OBSERVED).
- Fix: `recordAdjudication` refuses with a 400 (a `Missing missed_event_verdict: ...` message, which `jsonError`
  maps to 400, `apps/web/src/server/pilot/http.ts`) before any write, for:
  - `accept_a` with `neither_valid` or `b_event_real`;
  - `accept_b` with `neither_valid` or `a_event_real`. The accept_b half is INFERRED from the symmetric rule at
    `gold.ts:621` and 7b-1-Q2 ("`a_event_real` with side b"). The brief names only accept_a.
  - Every other pair is unchanged. Rows already stored are not re-checked, because the change is at write time.
  - No database CHECK, so no migration: `gold.ts` stays the gate on body points, and a CHECK would also have to
    decide what to do with rows already stored.
- Files (PR FIXCAL-4): `apps/web/src/server/pilot/calibration/adjudication.ts`. Tests: a new
  `apps/web/src/server/pilot/calibration/adjudication.test.ts` (db mocked), and one `describe` case added to
  `apps/web/src/server/pilot/calibrationAdjudication.pg.test.ts` (already registered). About 25 lines outside tests.
- Tests that fail first:
  1. Unit: each of the four pairs rejects with `/missed_event_verdict/`, and `withTransaction` is never called.
  2. Unit controls: `accept_a` with `a_event_real`, and `accept_b` with `b_event_real`, reach the transaction.
  3. pg: `accept_a` with `b_event_real` on a lone side-a event writes no adjudication row.
  4. Mutation: delete the new check. Tests 1 and 3 go red (`npm run mutation:prove`).

## PR split and order

1. FIXCAL-4 (item 4). Server only. MIGRATIONS: NONE.
2. FIXCAL-3 (item 3), after FIX-CAL-Q1. Page only. MIGRATIONS: NONE.

No migration, no route, no role or gate change. Each build PR gets a builder plus two adversarial reviewers.

## Collisions (checked 2026-12-05, `gh api` files of every open PR: #2454, #2453, #2408, #2390, #2384, #2364, #2150)

- The only calibration file any of them touches is `apps/web/src/server/pilot/calibration/bodyPoints.test.ts`
  (#2454). This lane does not touch it.
- The steps PUNCH-1 has left (8b-2, 8c; #2390 comments) are the governed export. The #2390 split table names none
  of the files above for those steps (INFERRED for 8c: its files are not listed yet). The collision check is run
  again before each push.

MIGRATIONS: NONE
