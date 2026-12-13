# LISTWORDS-1 PR a plan: two list screens stop saying false things (D24, D25)

Read at origin/main `6cd0b926`. Plan only: no source changes in this PR until "OVERWATCH: GO".

D24 and D25 are AI decisions (two Claude reviewers who read main at 1e1478a9 and ran nothing), made under Jason's words on 2026-12-11: "i am going to let AI finsih an approve everything, ill review everything at the end of the build". They are not Jason's own rulings.

## Findings, confirmed at origin/main (OBSERVED)

**D24 (8A-F1): CONFIRMED.**
- `apps/web/app/admin/people/page.tsx:2113`: every guardian link row reads `Sees <athlete name> (relationship)`, with no age check.
- `apps/web/src/server/pilot/guardianAccess.ts:48` (`guardianLinkEnded`) and its header comment (OD-2026-10-07-008, "Goes dormant at 18"): the link stops answering for the guardian at 18; the row is not deleted.
- `staffProvisioning.ts:1263` (`listOrganizationGuardianLinks`) selects no date of birth, so the page cannot tell an ended link from a live one. The admin's words are false for an ended link.

**D25 (13C-F2): CONFIRMED.**
- `src/server/pilot/announcements.ts:122-165` (`projectAnnouncementForBoard`): board principals get no `message` and no `author_name`, on purpose.
- `apps/web/app/notices/page.tsx:540-546`: the register still renders `item.message` and `item.author_name` for a board principal, so those cells are blank and unexplained.

## Fix

**D24:** keep the row; say the link ended.
- `listOrganizationGuardianLinks` also selects `to_char(ath.dob, 'YYYY-MM-DD')`, computes `link_ended = guardianLinkEnded(dob)` with the module's own helper (no second age rule; unknown date of birth is a minor, so not ended), and returns only that boolean. The date of birth is not sent to the page.
- The page row for an ended link reads `Link ended at 18: <athlete name> (relationship)`. The remove-link and move controls stay as they are, so the admin can still clear it.
- No role, gate or read changes: same route, same admins, same rows; one boolean added.

**D25:** the text stays hidden and the page says so.
- For a board principal the register drops the "What it says" and "Written by" columns, and one line sits above it: "Notice text and who wrote each notice stay outside the board role. This register shows where and when each notice runs." (Same sentence the code already states at `announcements.ts:138`.)
- Other roles' register is unchanged. The API projection is not touched.

## File allowlist (exact)

Source:
- `apps/web/src/server/pilot/staffProvisioning.ts`
- `apps/web/app/admin/people/page.tsx`
- `apps/web/app/notices/page.tsx`

Tests:
- `apps/web/src/server/pilot/guardianLinkEndedList.test.ts` (new)
- `apps/web/app/admin/people/guardianLinkEnded.test.tsx` (new)
- `apps/web/app/notices/page.test.tsx` (add cases)
- `apps/web/app/api/pilot/admin/staff/route.test.ts` (only if the added field breaks a typed mock)

No migration, no `apiRouteInventory.json`, no shared add-a-line file, no gate change.

## Test (pass/fail, named)

`cd apps/web && npx jest src/server/pilot/guardianLinkEndedList.test.ts app/admin/people/guardianLinkEnded.test.tsx app/notices/page.test.tsx`

Cases: a link on a 17-year-old, a link on an 18-year-old, an unknown date of birth (not ended); the row words for each; a board principal sees no message text, no author name and the explaining line; an admin still sees both. Negative control: the same cases are run against origin/main's source and must fail; the result is recorded in the PR.

## Size

About 60 changed lines outside tests.

## Checked against rulings

OD-2026-10-07-008 (dormant at 18, row kept: matches D24), OD-2026-10-17-018 (not touched in PR a), OD-2026-10-04-010 (unknown date of birth is a minor: kept). No ruling blocks this work: no CONFLICT. No open PR holds these files (main 6cd0b926).

Later PRs (own plan and GO each, after this one merges): PR b D12 (`schedulerDb.ts`, plan name to staff on the /schedule class row), PR c D27 (`apps/web/components/FinishedSessions.tsx`, the session's own contact level only; no athlete's level).
