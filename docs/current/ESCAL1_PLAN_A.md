# ESCAL-1 PR a plan: escalations and roster birth dates

Lane ESCAL-1, PR a, started by App Overwatch on 2026-12-12 from the REVIEW-3P round 29 ranking.
This is a read-only plan; nothing is built before "OVERWATCH: GO". Each finding was re-checked at
origin/main `6cd0b92631cecf6fa9653ecec84ca66c410512c5`. Paths are under `apps/web`.
Labels: OBSERVED means read in code (file:line); INFERRED means reasoned, not read directly.

## The four findings at origin/main

### 9B-F5: the pattern scan files again for ones already acknowledged or resolved -- CONFIRMED (OBSERVED)

- `src/server/pilot/escalationLadder.ts:567-579`: before filing a `repeated_pattern` escalation for an
  athlete/trigger pair, `detectRepeatedPatternEscalations` looks only for one with `status = 'open'` (`:574`).
- So once an admin acknowledges it, the next scan (the admin's "Scan" button, `app/api/pilot/escalations/route.ts`
  action `scan_patterns`) files a second one for the same near misses. The same happens after a resolve: the
  same near misses still sit inside the 30-day window and file the pattern again, though a person already closed it.

**Fix.** Per athlete/trigger pair:
1. An `open` or `acknowledged` `repeated_pattern` escalation for the pair: file nothing (it is still being dealt with).
2. Otherwise, if the pair has a `resolved` one: count only the near misses created after the latest
   `resolved_at` (still inside the window). File only if that count reaches the threshold, i.e. a new
   pattern since the person closed the old one. The new row's reason and `occurrence_count` use that count.
3. No earlier pattern escalation: as today.

The doc comment on the function is updated to say this. Choice 2 is a technical reading of "already
resolved" (Overwatch may rule otherwise at GO): never re-filing after a resolve would hide a real new
run of near misses; re-filing on the same near misses is the finding.

### 9B-F2: switching tabs has no request guard -- CONFIRMED (OBSERVED)

- `app/admin/escalations/page.tsx:160-178`: `load(status)` sets `items` from whatever response comes back,
  with no check that it is still the tab on screen. The tab effect calls it at `:201-206`; each tab button
  sets the filter at `:385`.
- Open -> All -> Open in quick succession: if the All response lands last, the Open tab shows every row.
- The action handlers reload with the `statusFilter` captured when they started (`:238`, `:268`, `:292`),
  so a tab switch during an acknowledge/resolve/scan can also land the old tab's list.

**Fix.** A request counter (`useRef`) and a ref holding the tab on screen. `load` drops any response that is
not the latest request; the handlers reload the tab on screen (the ref), not the one they captured.

### 9D-F6: impossible birth dates pass the preview -- CONFIRMED (OBSERVED)

- `src/server/pilot/rosterImport.ts:176` is a shape check only (`/^\d{4}-\d{2}-\d{2}$/`), used at `:353`.
- So `2012-02-30` or `2012-13-01` reaches the preview as "create"; Postgres then refuses it mid-import
  (`pilot.athletes.dob` is `date not null`). A date after today (e.g. a typo `2031-03-14`) passes the
  preview AND the insert; `src/lib/minorAge.ts` `ageInYears` then gives a negative age, which `isMinor`
  reads as a minor, so a wrong birth date decides whether the person is treated as a minor.

**Fix.** In `rejectionReason`, after the shape check:
- the date must be a real calendar day (year/month/day round-trip through `Date.UTC`), and
- it must not be after today at the gym (`gymDayIso` from `src/lib/gymTime.ts`, the same "today" `minorAge.ts` uses).
Each has its own plain refusal in the preview. At plan time no upper age limit was proposed (no source gave one); Overwatch's GO on PR #2697 added one: a date that makes the person more than 110 on the gym's day is refused, using `ageInYears` from `src/lib/minorAge.ts`.
The `now` used is read once per plan (a `now` parameter defaulting to `new Date()`, for tests).

INFORMATION: OD-2026-11-28-009 ruling 4 says people are added to the roster by hand and "there is no roster
import" for the pilot. That is about how the real roster gets in; it does not remove `/admin/import`, and this
fix only refuses more bad rows. No CONFLICT.

### 9B-F7: a resolution note is saved but never shown -- CONFIRMED (OBSERVED)

- Saved: `src/server/pilot/escalationLadder.ts:470` writes `resolution_note`; the route requires one
  (`app/api/pilot/escalations/route.ts`, resolve action).
- Returned: `listEscalations` selects `resolution_note` and `resolved_at` (`escalationLadder.ts:411-415`), and
  GET returns the rows to coach and admin alike.
- Never shown: the page's row type (`page.tsx:29-40`) has no `resolution_note`; a resolved row shows only a
  "resolved" badge (`:528`). The dialog says the note "stays on the child's history" (`:565`); no screen shows it.

**Fix.** On a resolved row the Actions cell shows the badge, the resolved date, and the note ("Why it was
closed: ..."). The dialog line is reworded to what is true: the note stays with this escalation and shows on it
under Resolved and All. No server change: the column is already read and returned.

Who reads: unchanged. The note already reaches the same readers (coach for their athletes' rows, minus
athlete_voice; admin for all) in the GET payload today; this shows it on the page they already open.
`escalationLadder.ts` needs no change for F7.

## PR split and size

One PR (PR a), all four findings. Estimate: about 120 changed lines outside tests (ladder ~40, page ~50,
roster ~30), plus tests and this plan file. No migration. No role, gate, route, reader or audit change.

**File allowlist:**
- `apps/web/src/server/pilot/escalationLadder.ts` and its tests (`escalationLadder.test.ts`, `escalationLadder.pg.test.ts`)
- `apps/web/app/admin/escalations/page.tsx` and its tests (`page.test.tsx`, `page.render.test.tsx`)
- `apps/web/src/server/pilot/rosterImport.ts` and its tests (`rosterImport.test.ts`, `rosterImport.pg.test.ts` only if needed)
- `docs/current/ESCAL1_PLAN_A.md` (this file)

No open lane PR holds these files (brief, 2026-12-12); re-checked against open PRs before the build push.

## Named test and negative control

`npx jest src/server/pilot/escalationLadder.test.ts src/server/pilot/rosterImport.test.ts app/admin/escalations/page.render.test.tsx`
with new cases:
- F5: acknowledged pair files nothing; resolved pair with no newer near misses files nothing; resolved pair
  with enough newer near misses files one (mocked SQL in `escalationLadder.test.ts`, and against real rows in
  `escalationLadder.pg.test.ts`, which CI runs).
- F2: two tab loads answered out of order; the screen shows the later tab's rows.
- F6: `2012-02-30`, `2011-02-29`, `2012-13-01` and a date after today are refused in the preview; `2012-02-29` is accepted.
- F7: a resolved row shows its note and resolved date.

Negative control: the same new cases run against origin/main's three source files and fail.

MIGRATIONS: NONE
