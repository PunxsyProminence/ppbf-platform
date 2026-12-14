STATUS: WAITING-FOR-OVERWATCH

MIGRATIONS: NONE

# SAFEREAD-1 plan: what a family and a coach read about a hold or a restriction (31B-F4, 31B-F7)

Lane SAFEREAD-1, App Overwatch wave 2 brief of 2026-12-12 (REVIEW-3P round 31). One PR. Base: origin/main `6cd0b926`.
Rulings checked: docs/current/OWNER_DECISIONS.md ("below sparring", "background read", "keep the list", "last read"), docs/current/CLOUD_LANE_RULES.md, the brief. Nothing rules against either fix. No CONFLICT.

## 31B-F4 at origin/main `6cd0b926` (OBSERVED): CONFIRMED, not already fixed
- `apps/web/app/parent/safety/page.tsx:371-392`: under a hold the guardian reads `SCOPE_HEADLINE[scope]`, e.g. "Training is paused right now" (:131-135, :379).
- Same file :396-404: `<MedicalRestrictionFromRead read={read} />` with no `belowSparring`, so the default `true` applies and the statement ends "Training below sparring is fine." (`components/MedicalRestrictionNotice.tsx:93-100`).
- The athlete's own screen already drops that line under a hold: `components/AthleteWorkspace.tsx:3567-3573` passes the hold read; `MedicalRestrictionNotice.tsx:197` sets `belowSparring={(hold ?? ownHold) === 'none'}`, i.e. dropped for EVERY hold scope and for an unread hold (RESTRICT-1, 20G-F4; comment :85-91).
- The guardian route sends `hold` as a hold or `null`; a failed hold read takes the whole child's row down (`app/api/pilot/parent/safety/route.ts:208-246`), so there is no "hold unread" state on this page.

Fix: pass `belowSparring` to `MedicalRestrictionFromRead` on the guardian page. Which holds drop it is Q1 below (recommended: any hold, `belowSparring={!item.hold}`, the same rule as the child's screen). The sparring line itself stays; the hold's own words still say what is open.

## 31B-F7 at origin/main `6cd0b926` (OBSERVED): CONFIRMED, not already fixed
- `apps/web/components/MedicalRestrictionsPanel.tsx:222-254` `read()`: the only guard before painting is `shownFor.current !== forAthlete` (:233, :252). Two reads of the SAME athlete both paint, in whatever order they land.
  - Race: a quiet re-read (focus :291-297, or the gym-day tick :293-296) is in flight; the coach saves; the save's own re-read (:365) paints the new list; the older quiet read lands last and paints the list from before the save -- including "No medical restriction on file for this athlete." (:528-531) over a restriction just recorded.
  - The `busy` lock only removes the listeners (:288, :298-302); it does not stop a read already in flight.
- Same function :238-240 and :250-252: a failed quiet re-read sets `readError`; the render (:520-527) puts the "Not read" alert in place of the list, so a good list is replaced by "Not read". The existing test `components/MedicalRestrictionsPanel.test.tsx:207-222` asserts exactly that (old behaviour, replaced by this finding).

Fix (`MedicalRestrictionsPanel.tsx` only):
1. Only the newest read paints. A `readSeq` ref is bumped at the start of every read; a read paints rows, hidden count, error and `readOnDay` only if it is still the newest and still for the shown athlete. A superseded read returns `null` (a save's recheck then says "unknown", never a wrong "saved"/"not saved"; in practice nothing supersedes it, since listeners are off while busy).
2. A failed background (quiet) read while a list is on screen keeps the list and its hidden-row count, and shows one line above it, with the time of the last good read through `src/lib/gymTime.ts` (`formatGymDateTime`). Wording PROPOSED: "The list could not be read again. This is the list as last read on December 12, 2026 at 7:30 PM." Plain `t-body`, `role="status"`, kiosk text size, as the hidden-rows line. Cleared by the next good read. The tick keeps retrying (every ten minutes, as today) because `readOnDay` is not advanced.
3. A first read (or any non-quiet read: athlete chosen, after a save) that fails still shows "Not read" with "Nothing is shown as clear because of it." -- never "none". A quiet read with no list on screen yet also shows "Not read", as today.

Unchanged: who reads or writes a restriction, the route, every role/gate line, the audit rows, the void rule, the save/recheck words. No new warning beyond the line the brief names. No AI. No `--locked`.

## Files (allowlist)
- `apps/web/app/parent/safety/page.tsx`
- `apps/web/components/MedicalRestrictionsPanel.tsx`
- Tests: `apps/web/app/parent/safety/page.test.tsx`, `apps/web/components/MedicalRestrictionsPanel.test.tsx`
- This plan file.

Size: about 5 changed lines in the page and about 40 in the panel, outside tests. Tests about 150 lines.

## Tests
Named test: `cd apps/web && npx jest app/parent/safety/page.test.tsx components/MedicalRestrictionsPanel.test.tsx`. New cases:
- Guardian page: all-training hold plus a restriction in force: "Training is paused right now" and the sparring line, without "Training below sparring is fine."; no hold plus restriction: the line stays; (per Q1) contact-only and conditioning-only holds.
- Panel: a quiet read started before a save lands after the save's re-read and does not repaint (the saved restriction stays, no "No medical restriction on file"); a quiet read that fails keeps the list and says when it was last read; a later good read clears that line; a first read that fails says "Not read", never "No medical restriction on file". The test at :207-222 is rewritten to the new rule.
- Negative control: the new cases against origin/main's two source files must fail.

## Collisions (checked against every open PR's files, 2026-12-12)
No open PR touches `app/parent/safety/*`, `MedicalRestrictionsPanel*` or `MedicalRestrictionNotice*`. None of the brief's held files is touched.

## Questions
QUESTION FOR App Overwatch: Q1. On the guardian Safety page, which holds drop "Training below sparring is fine."?
- A (recommended): any hold, all three scopes -- `belowSparring={!item.hold}`. Exactly the child's screen (`MedicalRestrictionNotice.tsx:85-91, :197`), so a guardian and child never read different lines about the same child; the page header claims "the same information your child can see".
- B: only an all-training hold, the brief's literal words ("when an all-training hold stands"). A contact-only or conditioning-only hold would then still show the line to the guardian but not to the child.
Plain English: the brief says "all-training hold" and also "as the athlete's screen does"; the athlete's screen drops it for every hold. Which one wins?
Checked, not answered in: docs/current/OWNER_DECISIONS.md, docs/current/CLOUD_LANE_RULES.md, the SAFEREAD-1 brief, `MedicalRestrictionNotice.tsx` comments (":85-91 ... Overwatch may narrow this").
