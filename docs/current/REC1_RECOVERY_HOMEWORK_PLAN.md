# REC-1 plan: recovery homework (CAP-L-008)

Lane REC-1, started by App Overwatch on 2026-12-07 under Jason's finish plan
("Q1 A, Q2 A") and OD-2026-12-03-011 ("i want to get everything started that
missing"). Read-only plan; nothing is built before "OVERWATCH: GO". The PR body
carries the same plan with its questions.

## What is already there (OBSERVED, main 930fe0c)

- A coach records a need of type **Recovery** on an athlete
  (`app/coach/progression-intelligence/page.tsx:1117`; gap types,
  `src/server/pilot/progression.ts:24`) and assigns a gym drill against it
  (`page.tsx:729`, `POST /api/pilot/progression/assignments`, coach/admin/org
  admin only, `assignments/route.ts:97`). So recovery homework can already be
  set; nothing downstream knows it is recovery work.
- The family reads the child's assignments on the parent hub's Assignments tab
  (`components/ParentAssignmentList.tsx`, `GET /api/pilot/progression/assignments`,
  guardian link checked by `assertActorCanAccessAthlete`, family projection
  `toFamilyAssignments`, `progression.ts:129-161`). The tab is read-only
  (`ParentAssignmentList.tsx:23-27`, "Q1 = B").
- The athlete logs a completion (`POST /api/pilot/progression/completions`,
  roles athlete/coach/admin/org admin, `completions/route.ts:62`); the coach
  sees it under "Completions" on the progression page and verifies it
  (`page.tsx:1516`, `page.tsx:777-784`).

## What REC-1 builds (one PR)

1. **Server: an assignment says whether it is recovery work.** `ASSIGNMENT_FIELDS`
   gains `is_recovery`: true when the assignment's gap, in the same organization,
   has `gap_type = 'recovery'`. A boolean only: the gap's description never
   reaches a family (a Rule 7 recovery suggestion's text carries the load ratio,
   `progressionSuggestions.ts:419-422`, which OD-2026-11-17-004 keeps from
   under-18s and their parents). `toFamilyAssignments` names the field.
2. **Gate change (named): a linked guardian may mark recovery homework done.**
   `POST /api/pilot/progression/completions` admits `parent` as well. For a
   parent: the guardian link is checked by the same `assertActorCanAccessAthlete`
   (a dormant link after 18 does not pass); the assignment must be open
   (assigned or in progress) recovery work or the write is refused with a
   sentence; no reps, notes or verify are taken;
   the answer is `toFamilyCompletion` (no notes) with no medical-restriction
   note. Every other assignment stays read-only for a guardian. The entry is
   `pending` until the coach checks it, exactly like an athlete's log.
   `apiRouteInventory.json` updated for the POST.
3. **Parent hub Assignments tab.** A recovery item carries the eyebrow
   "Recovery homework" and, while open, a **Mark done** button. One tick is one
   time done (work set for several times a week stays open until it has them
   all), so the card says "Marked done once. Your coach will see it."; a refusal
   shows the server's own sentence; after any answer the list is read again.
   Other items are unchanged and have no control. The help panel names the one
   control.
4. **Coach progression page.** A recovery assignment carries a "Recovery
   homework" tag (it promises no one: an adult's guardian link has ended, and
   some athletes have no linked guardian); the gap picker shows each gap's type, so the coach can see
   which need is recovery. The tick shows in the existing Completions list.

Content: the routine is a drill from the gym's own drills, picked by the coach
through the existing assign form (W-D3, OD-2026-09-18-001: every new
assignment is anchored to a gym drill). No new content is written.

## Not built

The athlete's own pages (the athlete already logs through Log completion); a
record of who ticked it (question Q1); a home-safe filter in the coach's drill
picker (`GET /api/pilot/drills` does not return the HOME-1 mark).

## Test

`npx jest app/api/pilot/progression/completions/route.test.ts app/api/pilot/progression/assignments/route.test.ts components/parentAssignmentList.test.tsx app/coach/progression-intelligence/page.test.tsx`
passes; plus `is_recovery` assertions in
`src/server/pilot/progressionDispute.pg.test.ts` (real Postgres; it turned out
to run in this container too, with `--experimental-vm-modules`).
