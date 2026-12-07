# LIFE-1 plan: life-skill homework (CAP-L-009)

Lane LIFE-1, started by App Overwatch on 2026-12-07 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Overwatch said GO on PR #2487 (2026-12-07T10:39Z) with Q1 = A (the
`life_skill` need type in the existing reconciled CHECK) and Q2 = A (keep the
refusal code, change its sentence); this file is the plan as built.

## What is already there (OBSERVED, main b6db07fe)

- **REC-1's path, merged as #2485.** An assignment says whether it is recovery work.
  - The flag: `is_recovery` in `ASSIGNMENT_FIELDS`, an `exists` over `pilot.progression_gaps` with `gap_type = 'recovery'` (`src/server/pilot/progression.ts:108-113`).
  - The family projection carries it (`progression.ts:175`).
  - A linked guardian may mark open recovery work done on `POST /api/pilot/progression/completions` (`completions/route.ts:66-84`, `guardianMarksDone` `:201-256`), only where `guardianMayMarkDone` says so (`progression.ts:215-217`). The entry is `pending` until a coach checks it.
  - The parent hub's Assignments tab shows "Recovery homework" and a **Mark done** button (`components/ParentAssignmentList.tsx:110-180`). The coach sees a tag (`app/coach/progression-intelligence/page.tsx:1408-1412`) and the tick in the existing Completions list.
- **The need types** are a closed vocabulary: TypeScript `progression.ts:24` and the database CHECK `progression_gaps_gap_type_check`. That CHECK is reconciled (dropped and re-added on every run) by `infra/azure/pilot_slice_postgres_progression_gap_recovery_migration.sql:36-44`. That file calls itself the single source of truth for the vocabulary. There is no `life_skill` type.
- **Families already read a need's type and its family wording.** `GET /api/pilot/progression/gaps` admits `parent` (`gaps/route.ts:17`) and sends athletes and parents the family wording (`:29-45`). The parent Progress Visibility page shows the type and the wording (`app/parent/progression-visibility/page.tsx:481-482`), with the rabbit-hole lessons anchored to that type (`:492`).
- **Rabbit-hole lessons are CONCEPT + HOMEWORK** (`src/server/pilot/rabbitHoles.ts:18`). They can be anchored to a need type (`rabbitHoles.ts:53`; authoring labels `components/rabbitHoleAnchorLabels.ts:61-69`). `rabbitHoles.test.ts:62-64,118-122` pins that list to the CHECK in the recovery migration file.
- **`life_skill_transfer`** is a `claim_kind` of `pilot.transfer_claims`. Those claims attach to `pilot.drill_library` (the reference library), not to `pilot.drills`, which assignments anchor to (`ASSIGNMENT_DRILL_JOIN`, `progression.ts`). An operational drill reaches the library only through `pilot.drills.reference_drill_id`, and only when a coach promoted it. No page reads the claims.

## What LIFE-1 builds (one PR)

1. **A need type "Life skill" (`life_skill`). This is the named migration.**
   - The reconciled CHECK in `pilot_slice_postgres_progression_gap_recovery_migration.sql` gains `'life_skill'`, with a dated comment. The change goes in that file and not in a new one: the file drops and re-adds the CHECK on every run, so a second file would be narrowed again whenever this one is re-run after it.
   - Existing rows are untouched, and every value already admitted stays admitted. Re-running is a no-op.
   - The runner's readiness query (`scripts/pilot-apply-progression-gap-recovery-migration.mjs:55-73`) also requires `'life_skill'`.
   - Slug `progression-gap-recovery`, already registered: no new `package.json` or workflow line.
   - The TypeScript union (`progression.ts:24`), the rabbit-hole anchor list (`rabbitHoles.ts:53`) and its label (`rabbitHoleAnchorLabels.ts`) gain the value. `rabbitHoles.test.ts` already fails if they and the SQL differ.
   - One comment line in `progressionSuggestions.ts:54` that lists the vocabulary. No suggestion rule writes `life_skill`.
2. **Server: an assignment says whether it is life-skill work.**
   - `ASSIGNMENT_FIELDS` gains `is_life_skill`, the same organization-scoped `exists`, with `gap_type = 'life_skill'`. `DrillAssignment` and `toFamilyAssignments` name it. It is a yes or no, never the need's text (as REC-1).
   - `guardianMayMarkDone` becomes `is_recovery === true || is_life_skill === true`.
   - The refusal sentences name both kinds of work. The error codes are unchanged (Q2).
3. **Gate change (named).** On `POST /api/pilot/progression/completions`, a linked guardian may also mark open **life-skill** work done.
   - Nothing else changes: no role list changes (`parent` is already admitted), and the order of checks in `guardianMarksDone` is unchanged. Those checks are: tick only, `assertActorCanAccessAthlete`, organization-scoped read, hidden 404, cancelled, closed, kind.
   - The entry is `pending` until the coach checks it. The answer is `toFamilyCompletion`.
   - Every other assignment stays read-only to a guardian (WO-PH-03 "Q1 = B").
   - The `apiRouteInventory.json` row's gate text and notes are updated (a registration file).
4. **Parent hub, Assignments tab.**
   - A life-skill item carries the eyebrow "Life-skill homework" and, while open, the same **Mark done** button and answers as recovery work.
   - The help panel's usage line names both: "Recovery or life-skill homework: press Mark done when it has been done at home, and the coach sees it".
   - The task itself is the coach's own words on the need. The family already reads those on Progress Visibility, through the existing reader, with any rabbit-hole lesson anchored to "Life skill".
5. **Coach progression page.**
   - The need form's type list gains "Life skill".
   - A life-skill assignment carries a "Life-skill homework" tag.
   - The family's tick shows in the existing Completions list as Pending, checked like the athlete's own.

Content: the coach writes the task as the need's description. An example of the kind of task is "use the reset breath before starting homework". The coach anchors the assignment to one of the gym's own drills through the existing assign form (W-D3, OD-2026-09-18-001). No new content is written.

## Not built

- Reading `pilot.transfer_claims` (Q1 option C).
- A record of who ticked (REC-1 Q1 = A: follow-up if a coach asks).
- Changes to the athlete's own pages: the athlete logs as before, and sees the need type "life skill" through the existing page (`app/athlete/progression-intelligence/page.tsx:749`).
- A suggestion rule that writes `life_skill`.
- Any new route, role, reader or table.

## Release note

The code reads `is_life_skill` safely before the migration: the `exists` is simply false. But a coach who picks "Life skill" before the CHECK is widened gets a database refusal (a 500). So the migration is applied first in the release, as OD-2026-10-04-015 did for 'recovery' ("database change first").

## Test (pass/fail)

**Named test.** From `apps/web`, the case "a linked guardian marks open life-skill homework done (pending); non-recovery, non-life-skill work is still refused" in:

```bash
npx jest app/api/pilot/progression/completions/route.test.ts
```

It runs with:

```bash
npx jest app/api/pilot/progression/assignments/route.test.ts components/parentAssignmentList.test.tsx app/coach/progression-intelligence/page.test.tsx src/server/pilot/rabbitHoles.test.ts
```

Real Postgres (`node --experimental-vm-modules`):

- `progressionGapRecovery.pg.test.ts`: `life_skill` is refused before the migration, stores after it, the re-run is a no-op, and the runner refuses an unmigrated database.
- `progressionDispute.pg.test.ts`: `is_life_skill` on every `ASSIGNMENT_FIELDS` read, and another organization's gap never makes work life-skill.

Mutation proofs follow REC-1's method.
