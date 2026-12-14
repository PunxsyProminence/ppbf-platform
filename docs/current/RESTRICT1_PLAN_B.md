# RESTRICT-1 plan, PR b (read-only until "OVERWATCH: GO")

Lane RESTRICT-1, PR b: 18B-F1. PR a (#2671) merged as 73083dfa. SCHED-1 #2597 merged as aba8a03, as Overwatch's Q1 ruling required before PR b. Checked at origin/main `aba8a03` (2026-12-12). OBSERVED means read in code at that commit.

## Rulings that bind this PR
- OD-2026-10-08-006 ruling 5 (A-Q19): one per-athlete "cleared tonight" answer. No CONFLICT (checked in PR a).
- Overwatch on #2671:
  - **Q1 A**: `app/admin/waiver-status/page.tsx` and the check-in hunk of `app/schedule/page.tsx`, with their tests, join PR b.
  - **Q2 A**: a new answer, "Cleared, no sparring", with the Restricted mark, ranked between "Cleared to train" and "Cleared, no contact". It states the existing sparring gate and blocks nothing new. If the restriction could not be read, the answer must not say plain "Cleared".
- OD-2026-11-10-002 with OW25-04 B: a restriction refuses `controlled_sparring` and `open_sparring` only.
- OD-2026-11-17-009 ruling 5 (OW25-38 A): an in-force restriction wears the Restricted mark (▲ and the word), never `--locked`.
- OW25-06 A: only "on file", the minimum end date and "release needed" leave the server.
- OD-2026-10-06-024 ruling 1 ("Warn only, both places"): check-in blocks nothing; the note comes after the mark is stored.

## 18B-F1 at origin/main (CONFIRMED, not already fixed)
OBSERVED:
- `src/server/pilot/clearedTonight.ts:205-222`: `clearedTonightAnswer(hold, medical)` takes only the hold and the clearance record.
- `clearedTonight.ts:313-350`: `getOrganizationClearedTonight` never reads a medical restriction.
- `app/admin/waiver-status/page.tsx:34, 62-72, 172-200`: five answers and their badges. "Why" lists the hold and the clearance only.
- `app/api/pilot/scheduler/route.ts:1719-1830` (single check-in): the response carries `hold_warning` only (`:1817-1828`).
- `scheduler/route.ts:1832-1925` (bulk check-in): the response carries `hold_warnings` only (`:1906-1925`). No screen calls bulk (grep: no caller outside the route and attendanceReporting.ts's comment).
- `app/schedule/page.tsx:257, 469, 933-935, 1254-1256`: the check-in reads and draws `hold_warning` only.

## Fix
### Server: `src/server/pilot/clearedTonight.ts`
- New answer `cleared_no_sparring`. RESTRICTIVENESS order: cleared 0, cleared_to_train 1, cleared_no_sparring 2, cleared_no_contact 3, not_cleared 4.
- Each athlete's restriction is read through `familyMedicalRestriction(org, athlete, today)` (medicalRestrictions.ts:714). It returns exactly the OW25-06 A fields, or null when none blocks today. A missing table reads as none; that is the module's documented pre-migration contract, the same one holds keep.
- `tonight.restriction` is `{ minimum_end_date, release_needed } | null | 'unavailable'`. Never the source, loss of consciousness, note, incident or start date.
- Answer rule:
  - A known not_cleared still stands whatever else was not read.
  - Otherwise any unread source (hold, clearance or restriction) makes the answer `unavailable`, never "Cleared" (Q2's condition).
  - Otherwise the most restrictive of the three, with an in-force restriction giving at least `cleared_no_sparring`.
- The module header's "two rules" paragraph is updated to name the third record and Q2.

### Route: `app/api/pilot/admin/waiver-status/route.ts`
- No change; it copies `tonight`. The test pins the new field. Who reads it is unchanged (admin, organization_admin).

### Screen: `app/admin/waiver-status/page.tsx`
- `TONIGHT_BADGE.cleared_no_sparring`: rung `badge--restricted`, glyph ▲, label "Cleared, no sparring".
- "Why" gets one line, after the clearance line:
  - "USA Boxing medical restriction: no sparring until <day> has passed[ and a physician's release is on file]."
  - "USA Boxing medical restriction: none in force."
  - "USA Boxing medical restriction: could not be read."
- These are statements, not warnings; the words follow MedicalRestrictionNotice's sentence.
- The header comment is updated.

### Route: `app/api/pilot/scheduler/route.ts` (check-in actions only)
- Single check-in: `restriction_note` sits beside `hold_warning`.
  - Staff roles only (coach, admin, organization_admin), the same gate readStaffHoldWarning applies.
  - Read after the mark is stored, and never able to fail it.
  - `'unreadable'` on a failed read. The key is absent when none is in force.
  - For an athlete beyond a coach's reach, only `{ on_file: true, details_withheld: true }` is sent, as holdWarningWithinReach does.
- Bulk check-in: the same as `restriction_notes` / `restriction_notes_unreadable`, one read per athlete in the batch.

### Screen: `app/schedule/page.tsx` (check-in hunk only)
- `checkInRestrictionFrom(result.restriction_note)` beside `checkInHoldWarningFrom`. The line goes under the hold line, for the same athlete:
  - in force: the RestrictedMark, then "USA Boxing medical restriction: no sparring until <day> has passed[ and a physician's release is on file]. The check-in is recorded."
  - unreadable: "Medical restriction: could not be checked just now." (OD-2026-11-17-009 ruling 3's line, staff form).
  - withheld: "USA Boxing medical restriction on file."

Unchanged: every role, gate, `requireRole` and `allowedRoles` line, every reader and audit row. Check-in still blocks nothing; the sparring gate is unchanged. No new warning to a member or parent (these are staff screens). No `--locked`. No AI. MIGRATIONS: NONE.

## File allowlist (Q1 A)
- `apps/web/src/server/pilot/clearedTonight.ts`
- `apps/web/app/api/pilot/scheduler/route.ts` (the two check-in actions, about `:1719-1930`)
- `apps/web/app/admin/waiver-status/page.tsx`
- `apps/web/app/schedule/page.tsx` (check-in hunk: about `:240-290` for the reader, `:469` for state, `:930-936`, and `:1254` plus the line it draws)
- Tests:
  - `src/server/pilot/clearedTonight.test.ts`
  - `app/api/pilot/scheduler/route.test.ts`
  - `app/api/pilot/admin/waiver-status/route.test.ts`
  - `app/admin/waiver-status/page.test.tsx`
  - `app/schedule/checkInHoldWarning.test.tsx` (or a new `app/schedule/checkInRestriction.test.tsx`)

No open PR touches these files (checked 2026-12-12 16:57Z).

## Named test
`npx jest src/server/pilot/clearedTonight.test.ts app/api/pilot/scheduler/route.test.ts app/admin/waiver-status/page.test.tsx app/schedule/checkInRestriction.test.tsx`

Cases:
- restriction alone gives cleared_no_sparring;
- restriction with a contact-only hold gives cleared_no_contact;
- restriction with an all-training hold gives not_cleared;
- an unread restriction is unavailable, or not_cleared when an all-training hold is on file;
- no restriction leaves the answer unchanged;
- the badge is ▲ "Cleared, no sparring" and never `--locked`;
- the "Why" line;
- check-in returns `restriction_note` for staff and not for an athlete or parent;
- a failed read is `'unreadable'` and the mark is still stored;
- beyond reach, the details are withheld;
- the schedule line in each of its three states.

Negative control: the same cases against origin/main's source, recorded failing.

## Size
About 220-300 changed lines outside tests.
