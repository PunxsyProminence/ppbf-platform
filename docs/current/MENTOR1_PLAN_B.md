# MENTOR-1 PR b plan: the 1% Club majority counts current staff only (23F-F9)

Read-only plan (this PR adds only this file under docs/current/). No build until a comment starting "OVERWATCH: GO". PR a (23F-F5, F6, F7) merged as 28159341. Base: origin/main `2815934`.

## The finding at origin/main (OBSERVED, not already fixed)
`apps/web/src/server/pilot/onePercentClub.ts`:
- `countEligibleVoters` (`:120-129`) counts accounts in this organization with `active_flag = true` and role in coach, organization_admin, admin: current staff.
- `getTally` (`:410-430`) counts yes and no from `pilot.one_percent_votes` with only `organization_id` and `nomination_id` in the where clause (`:414-418`). A vote by an account that has since been deactivated, or whose role is no longer coach or admin, still counts.
- `majority_reached` is `eligibleCount > 0 && yesCount * 2 > eligibleCount` (`:428`), so a departed voter's yes is counted against a current-staff-only denominator. Example: 3 current staff, 2 staff have since left having voted yes: yes_count 2 of eligible 3 confirms with 2 of the people who left and 0 of those who stay.
- `castVote` (`:342-405`) confirms the nomination from that tally (`:393-405`); the route and the coach page only echo `yes_count`, `eligible_count`, `majority_reached` (`app/api/pilot/coach/one-percent-club/route.ts:145`, `app/coach/one-percent-club/page.tsx:151-155`). `getTally` is the one place the numbers are computed, so the fix is one query.

## Fix
In `getTally`, count votes only from accounts that are eligible right now, with exactly the filter `countEligibleVoters` uses (same organization, `active_flag = true`, role in coach, organization_admin, admin): join `pilot.one_percent_votes v` to `pilot.accounts` on organization and `account_id = v.voter_account_id`. `yes_count`, `no_count`, `eligible_count` and `majority_reached` then count current staff on both sides. The role list is written once (a shared constant used by both queries), so the two cannot drift.
- Not changed: who may nominate, vote or withdraw; `isEligibleVoterRole`; the immutable-vote rule; vote rows (a leaver's vote stays stored and still shows in `listVotes`, so no audit row or record is removed or rewritten); the route and the page.
- Consequence to state, not a new rule: a nomination already confirmed stays confirmed (nothing moves out of confirmed). Only an open nomination's tally changes, and it is recomputed at the next vote or read.

## Allowlist, test, size
- Files: `apps/web/src/server/pilot/onePercentClub.ts` (`getTally` and the shared role list only) and tests `apps/web/src/server/pilot/onePercentClub.test.ts` and `onePercentClub.pg.test.ts`. This plan file.
- Named test: `cd apps/web && npx jest src/server/pilot/onePercentClub.test.ts -t "MENTOR-1 PR b"`. Cases: the vote query is limited to currently eligible accounts and carries the same org, active and role filter as the eligible count (asserted on the SQL and parameters); yes votes from a departed voter do not reach majority (3 current staff, the only yes votes recorded are from accounts the query excludes: tally 0 of 3); current staff's yes still reaches majority; a departed voter's no vote is not counted either. The pg suite gets one real-database case (a deactivated voter's yes not counted); it runs in CI only: this session has no database, so that case is UNVERIFIED here.
- Negative control: the same cases against origin/main's source, recorded before READY.
- Size: about 25 changed lines outside tests (under 400), 1 source file.
- Collisions: checked the file list of every open PR by REST at plan time: none touches `onePercentClub` files. No route, role, gate, migration or wording change; no AI.

## QUESTION FOR App Overwatch: none. Checked, not answered in: OWNER_DECISIONS.md (grep "1% club", "one percent", "majority": the owner's design words "majority of coach and admin ON THE LIST" are quoted in the code header; nothing rules on a departed voter's vote), CLOUD_LANE_RULES.md, this brief.
