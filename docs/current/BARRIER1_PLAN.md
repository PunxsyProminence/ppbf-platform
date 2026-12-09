# BARRIER-1 plan: which barriers go with lower attendance, gym-wide (CAP-AD-006)

Lane BARRIER-1 (cloud, plan first). Read on `origin/main` at `a448f673168488caeaa1a33e16e489b85c6366e0`.
Nothing is built until a PR comment starting "OVERWATCH: GO".
Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.

## 1. What already exists

- **Barrier reports (the record reused).** A guardian files one through
  `POST /api/pilot/parent/barrier-report` (`app/api/pilot/parent/barrier-report/route.ts:40-90`,
  `requireRole(['parent'])` and `assertActorCanAccessAthlete`). It is stored as a
  `pilot.coach_observations` row whose `note_type` is `home_barrier` or
  `transportation_barrier` (`intake.ts:1022`, `BARRIER_NOTE_TYPES`), with the
  guardian's account id in `coach_account_id` and the free text in `note_text`
  (OBSERVED, `intake.ts:944-970`). `note_type` is unconstrained text, and
  `intake/domain-upsert` takes `note_type` from the payload with no check against
  these two values (OBSERVED, `domain-upsert/route.ts:257`), so a staff writer could
  also file a row under one of them. Every existing reader filters by `note_type`
  alone, and so will this one, so the record keeps its meaning (INFERRED).
- **Every existing reader of barrier rows** (grep over `src`, `app`, `components`,
  `lib` for the two note types and `BARRIER_NOTE_TYPES`):
  1. `intake.ts:1041` `listAthletesWithBarrierReports` and `intake.ts:1060`
     `listBarrierReports`, behind `GET /api/pilot/coach/barrier-reports`
     (`requireRole(DECISION_LOOP_ROLES)` and per-athlete `assertActorCanAccessAthlete`,
     route.ts:22-50). Read by `components/CoachWorkspace.tsx:1474`, labels
     "Something at home" / "Getting to the gym" (`CoachWorkspace.tsx:531-532`).
  2. `passbook.ts:165-174` `PASSBOOK_STAFF_NOTE_TYPES` (staff passbook only;
     athlete passbook excludes them, `passbook.ts:88,120`).
  3. `intake.ts` `coachObservationNoteTypesForReader` (`intake.ts:1164-1178`): staff
     unrestricted, athlete and parent never receive these types; used by
     `intake/domain-get` (`route.ts:36-48`) and the intake case aggregate (`intake.ts:2160-2170`).
  None of these changes. The new reader adds a query; it does not change a filter.
- **Attendance (the second record reused).** `pilot.attendance_reconciled`, one row
  per athlete per gym day, status `present | absent | excused`, CT-13
  (`docs/current/ATTENDANCE_PRECEDENCE.md`; `attendancePrecedence.ts:1-35`). It is
  the one attendance record a figure may read (OD-2026-09-28-008). Rate rule
  already used for coaches: present / (present + absent); excused counts against
  nothing; an unmarked day is not an absence (`attendancePrecedence.ts:236-243`).
  The open-gym "here" marks count as coming on the stopped-coming page only
  (OW27-32 A); this view does not read them.
- **Per-person lists only.** `app/coach/stopped-coming/page.tsx` names athletes
  who stopped coming; the coach workspace lists each barrier report by athlete.
  Nothing looks across athletes (CONFIRM-XW, `CORE_CAPABILITY_CONFIRM_2026-12.md:165`).
- **The minimum-group rule.** `boardSummary.ts:5` `BOARD_MINIMUM_COHORT_SIZE = 5`
  and `boardSummary.ts:74` `boardAggregateStatus(recordCount, participantCount)`:
  0 records is `unavailable`, under 5 participants is `insufficient_data`.
  Reused by import, not copied.
- **Who reads barrier reports today.** `DECISION_LOOP_ROLES` = coach,
  organization_admin, admin (`shadowRoleSets.ts:61-65`). The stopped-coming gate
  is those same three roles (`stopped-coming/route.ts:39-44`) and then an active
  staff membership in this gym (`stoppedComing.ts:191`,
  `staffNoteRoleInOrganization`, `sessionStaffNotes.ts:121-131`). A coach's reach is
  the whole gym (`access.ts:398-403`), so a coach and a gym admin already read every
  barrier report and every athlete's attendance in the gym, by name.

## 2. What will be built (one build PR, BARRIER-1a)

A read-only, gym-wide page for staff: for one complete past calendar quarter, each
barrier kind beside the attendance of the athletes whose family reported it in that
quarter and of the athletes whose family did not.

### Who is counted (one SQL statement, `barrierAttendance.ts`)

- The gym: the caller's organization from the session only; no organization field.
- Athletes: live athletes of the gym (`deleted_at is null`), not only those active
  today, so deactivating an athlete later does not change a past quarter (the board
  report's rule, `boardSummary.ts:220-226`), who have at least one present or
  absent day in the quarter in `pilot.attendance_reconciled`.
- For each kind (after review on #2518): rows whose recorded `author_role` is a staff
  role are left out, so a staff note filed under a barrier type through
  `intake/domain-upsert` does not read as a family's report; the parent route writes
  `author_role` 'parent', and a row with none (written before the column) counts, as
  in the barrier inbox.
- For each kind: "reported" = a row of that `note_type` whose gym-local filing day
  (`created_at at time zone GYM_TIME_ZONE`) falls in the quarter; "not reported" =
  every other counted athlete. A report's text, author and id are never read.
- An athlete with a barrier report and no present or absent day in the quarter is
  in neither group; the page says so in words (no count of them).

### What each group shows (an "entry")

Per kind, two groups, each with:
- **Athletes**: the number in the group.
- **Days present per athlete**: present days in the quarter / athletes, 1 decimal.
- **Present on marked days**: present / (present + absent), whole percent.

### The minimum-group rule, applied

- A kind's two groups are shown only when **both** have at least 5 athletes
  (`boardAggregateStatus` on each, `BOARD_MINIMUM_COHORT_SIZE`). If either is under
  5, **both** show "Fewer than 5 athletes" and no figure. Reason: the gym-wide total
  for the same quarter can be read elsewhere, so showing one side would give the
  other by subtraction (complementary suppression).
- No quarter with zero counted athletes shows a zero: it shows "No register marks
  in this quarter" (`unavailable`).
- Only complete past calendar quarters, one length, never overlapping: two choices
  never share a day, so comparing two periods cannot isolate an athlete. The
  current quarter is refused (400), because figures that move day by day would let
  a reader see one new report move between groups.
- No "any barrier" row: with "home", "transport" and "any", an athlete reporting both
  could be isolated by subtraction. Two kinds and their complements cannot give
  the intersection.
- No athlete id, name, date of birth, report text or report count per athlete leaves
  the server. The response holds kind, status and the three figures per group.

### Proposed words (page `/coach/barriers-and-attendance`)

- Title: "Barriers and attendance"
- Lead: "For the whole gym, one quarter at a time: attendance of athletes whose
  family reported a barrier that quarter, beside athletes whose family did not."
- Kinds: "Something at home", "Getting to the gym" (the coach workspace's words).
- Columns: "Family reported it" / "Did not report it"; rows "Athletes", "Days present
  per athlete", "Present on marked days".
- Held back: "Fewer than 5 athletes in a group, so no figures are shown for this
  barrier."
- Footnote: "This shows what went together, not what caused what. It names no one
  and changes no plan. Counted: athletes with at least one present or absent day in
  the quarter; excused days are left out. A family's report counts in the quarter it
  was sent."
- No colour carries meaning; no warning, flag, rank or link to an athlete.

### Not in scope

- **Development.** No existing development measure was found that can be grouped
  by quarter without new data: goal status has no stored history
  (`boardSummary.ts`, RP-04 comment, "Active athletes and goal status have no stored
  history"). Assessment results and skill ratings were not evaluated in this lane.
  Named as a later step: "barriers beside a dated development measure".
- No write, flag, message, plan change, AI, export, table or migration.

## 3. Route

`GET /api/pilot/coach/barrier-attendance?quarter=YYYY-Qn`
- `requirePrincipal`, `requireRole(principal, [...DECISION_LOOP_ROLES])`, then
  `staffNoteRoleInOrganization` (active staff membership here) or 403.
- Refused before any read: athlete, parent, board, platform_owner, staff,
  volunteer, any other role (403); a missing, malformed, future or current quarter,
  or any other query field (400).
- `cache-control: private, no-store`.
- No new role, no change to any existing gate.

## 4. File allowlist (BARRIER-1a)

New:
- `apps/web/src/server/pilot/barrierAttendance.ts` (~130)
- `apps/web/app/api/pilot/coach/barrier-attendance/route.ts` (~45)
- `apps/web/app/coach/barriers-and-attendance/page.tsx` (~160)
- tests: `barrierAttendance.test.ts`, `barrierAttendance.pg.test.ts`,
  `app/api/pilot/coach/barrier-attendance/route.test.ts`,
  `app/coach/barriers-and-attendance/page.test.tsx`

Add a line or entry:
- `apps/web/components/buildingMap.ts`, `components/roomPlaces.ts`,
  `components/ClusterNav.tsx` (the page beside Stopped Coming) and any nav test
  that lists pages
- `apps/web/src/server/pilot/apiRouteInventory.json` (one entry)
- `apps/web/package.json` (`test:migrations` chain, the pg suite)
- `scripts/ci-classify-paths.mjs` (only if the pg suite needs a dependency line)
- `apps/web/src/server/pilot/privacyTiers.ts` / `privacyTiers.test.ts` only if a
  test there requires the new reader to be listed

Size: about 350-400 changed lines outside tests. If the measured diff passes 400,
it splits before push: BARRIER-1a server module + route, BARRIER-1b page + nav.

**Split, as measured after the GO.** The full build measured 493 changed code lines
outside tests (`git diff --numstat` against `a448f67`, test files, this doc and the
inventory JSON left out), so it splits as written above:
- **BARRIER-1a (this PR):** `barrierAttendance.ts`, the route, their tests, the
  pg suite and its `test:migrations:barrier-attendance` line in `package.json`,
  one `apiRouteInventory.json` entry.
- **BARRIER-1b (a new draft PR after 1a merges):** the page, its test, and the
  `buildingMap.ts`, `roomPlaces.ts`, `ClusterNav.tsx` lines (and
  `clusterNav.test.tsx`, which lists the cluster's pages).

## 5. Tests

Named pass/fail test: `npx jest src/server/pilot/barrierAttendance.test.ts`
(run from `apps/web`): suppression of both groups when either is under 5;
`unavailable` vs `insufficient_data`; quarter parsing (current and future refused);
no id or name in the built output.
Also run: the route test (every role admitted and refused), the page test,
`attendancePrecedence.test.ts` (CT-13 guard). The pg suite (org isolation, deleted
athletes out, note-type filter, gym-time quarter edges, excused left out) runs in
CI's `test:migrations`; this container has no Postgres.

## 6. Migrations

None. No table.
