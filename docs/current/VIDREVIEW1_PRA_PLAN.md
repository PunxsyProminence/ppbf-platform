# VIDREVIEW-1 PR a plan: the video review screen (`/admin/video-review`)

STATUS: approved with changes ("OVERWATCH: GO, with these changes", comment 7699198177). The GO's changes are listed next and win over anything below.

Brief: VIDREVIEW-1, PR a, in `docs/lane-briefs/WAVE6_2026-12-14.md` (branch `overwatch/lane-briefs`), plus "Every lane" in `WAVE3_2026-12-13.md` and "Every lane, added" in `WAVE5_2026-12-14.md`. PR b (items 5-7) gets its own plan and GO after this PR merges, from a fresh origin/main under a new branch name.

Base: origin/main `794bd80b`. Paths are under `apps/web`. Labels: OBSERVED = read in the code at that file:line.

## Brief header

```text
SESSION: VIDREVIEW-1 PR a
MIGRATIONS: NONE
STACKED ON: NONE
CONTESTED: none. Checked against every open PR's files on 2026-12-14: no open PR touches app/admin/video-review/, app/api/pilot/video/list/route.ts or src/server/pilot/refusedTeamClips.ts.
SCOPE: VIDREVIEW-1 PR a, WAVE6 brief (App build lane, 2026-12-14)
```

## Changes from the GO (built as written)

1. Held is `status = 'quarantined'` and nothing else. A coach's release sets `ready` and leaves `scan_state`, so a released clip that still says `needs_human_review` is in neither view (tested).
2. "Not blocked by a person" is written with `is not true`, so a missing `human_review` counts as not blocked (tested with a refused clip with and without an athlete).
3. The link's 15 minutes count from when its request was sent, by `Date.now()`.
4. After a lost answer a decision is named only when a read shows it; otherwise "It is no longer waiting for a decision."
5. The list is read again after every decision; the top bar's count event stays.
6. The note stays after a refusal or an unknown answer, and goes once a decision landed.
7. A team clip says "Team clip, no athlete" and nothing about tags.
H2 and H3 stay in this PR.

## Each fault, checked at origin/main

1. **Only the newest 50 videos are read, then filtered. CONFIRMED.**
   OBSERVED: the page asks for `/api/pilot/video/list?scope=all` with no limit (`app/admin/video-review/page.tsx:85`). The route's default limit is 50 (`app/api/pilot/video/list/route.ts:124`, `parseSafeLimit(..., 50, 100)`). The admin `scope=all` branch reads the newest `limit` rows of every status (`route.ts:331-345`, `order by created_at desc limit $2`). The page then keeps only held rows (`page.tsx:104-109`: `status === 'quarantined' || scan_state === 'needs_human_review' || scan_state === 'blocked'`). A held video behind 50 newer ready ones is never read. The screen also never says the list was cut.
2. **After Block, the video comes back in the same list with Approve, and nothing says a person decided. CONFIRMED.**
   OBSERVED: Block writes `scan_state = 'blocked'` and keeps `status = 'quarantined'`, and merges `scan_detail.human_review` = `{decision, prior_scan_state, reviewed_by_account_id, reviewed_by_role, reviewed_at, notes}` (`src/server/pilot/videoSessions.ts:136-165`). So the row still passes the page's filter (`page.tsx:104-109`) and comes back as an ordinary card with both buttons (`page.tsx:390-407`). The list never reads `scan_detail` (`route.ts:339`), so nothing on screen can say who blocked it. Approve on such a row is allowed by the server today: `authorizeVideoScanReview` asks only for `status = 'quarantined'` (`src/server/pilot/videoScanReview.ts:127-133`), and a review link is bound to the current `scan_state` (`videoScanReview.ts:172-192`).
3. **Approve stays live after the 15-minute link has run out, and is refused after the confirm. CONFIRMED.**
   OBSERVED: the link lives 15 minutes (`app/api/pilot/video/review-link/route.ts:81`, `LINK_EXPIRY_MINUTES = 15`). The server refuses Approve with "Forbidden: open the review link for this footage before releasing it" once the link row is older than 15 minutes (`videoScanReview.ts:170-208`). The page keeps "inspected" for the life of the page (`page.tsx:64`, `:159`) and never looks at `expiresInMinutes` (stored at `page.tsx:155`, never read). It asks `window.confirm` first (`page.tsx:174-179`), so the admin confirms "I have watched it" and is then refused.
4. **The card prints the athlete's id and the video's id; the notices print the video's id. CONFIRMED.**
   OBSERVED: `ID: {video.video_session_id}` (`page.tsx:305-307`), `Athlete: {video.athlete_id ?? 'Unassigned'}` (`page.tsx:309`), and the notices `Video "${videoSessionId}" approved ...` / `blocked ...` (`page.tsx:209-213`).

Also seen while reading, inside the files of this PR (house rules at the top of the WAVE6 brief):
- **H1.** Approve and Block use `disabled={isBusy}` on the button just pressed (`page.tsx:394`, `:402`), and "Inspect / Watch Video" uses `disabled={linkLoading}` (`page.tsx:352`). Focus drops to the top of the page.
- **H2.** A 5xx or dropped answer to Approve or Block shows "Failed to submit review decision" (`page.tsx:205-206`, `:224-225`), which reads as "not saved". It is not known.
- **H3.** No request on this page has a deadline.

## The fix

### Server: `src/server/pilot/heldVideos.ts` (new, a small sibling of `refusedTeamClips.ts`)

Two predicates and one read, next to `REFUSED_TEAM_CLIP_SQL`, which does not change.

```sql
-- HELD: what the page means today (page.tsx:104-109), word for word.
(status = 'quarantined' or scan_state in ('needs_human_review', 'blocked'))

-- BLOCKED BY A PERSON: a recorded human Block that still stands.
status = 'quarantined' and scan_state = 'blocked'
  and scan_detail -> 'human_review' ->> 'decision' = 'block'

-- WAITING FOR A DECISION: held, and not blocked by a person.
```

So every held row is in exactly one of the two views. An Approve sets `status = 'ready'` and `scan_state = 'passed'` (`videoSessions.ts:137-138`), so an approved row is in neither, as now.

`listHeldVideos(organizationId, view, limit)`:
- `where organization_id = $1` and the view's predicate and `athleteNotDeletedSql('pilot.video_sessions')`, the deleted-athlete rule today's `scope=all` read uses (`route.ts:342`). Team clips (no athlete) are kept, as now.
- Joins the athlete's `full_name` (`left join pilot.athletes`, same organization, `deleted_at is null`), returned as `athlete_name`. `athlete_id` stays on the row for the key, as `uploaded_by_account_id` does today.
- In the blocked view it also returns `human_review_at` (the `reviewed_at` text), `human_review_notes`, and the reviewer's account id for the name read only. It never returns the rest of `scan_detail`.
- Order: **waiting, oldest first**, so the clip that has waited longest can never be the one that is cut; **blocked by a person, newest decision first**. Both have `video_session_id` as the second key.
- Reads `limit + 1` rows; the caller learns if there were more.

### Route: `app/api/pilot/video/list/route.ts`, the `filter` part only

- `filter` takes two new values, `held` and `blocked_by_person`, beside `refused_team`. Like `refused_team`, each needs `scope=all` (otherwise a 400), and `scope=all` is already refused to anyone who is not an organization admin (`route.ts:139-141`). No role line changes.
- `limit` for them: default 100, at most 100. The answer is `{ items, has_more }`.
- Each row carries `uploaded_by_name` through `withFilmerNames` as now. The blocked view adds `human_review: { decided_by_name, decided_at, notes }`, the name through `staffNamesByAccount` with its floor words ("Gym office"). The reviewer's account id is not sent.
- `filter=refused_team`, its answer, and the top bar's count (`countRefusedTeamClips`) do not change. The plain `scope=all` read (no filter) does not change either; after this PR nothing on main sends it, and I leave it rather than widen this PR.

### Page: `app/admin/video-review/page.tsx`

- **Two views** in the ordinary review: "Waiting for a decision" and "Blocked by a person", as two links in the address (`?view=blocked`), the way `?filter=refused-team` works now (`page.tsx:67`), so the badge, Back and reload all land where they should. `?filter=refused-team` is unchanged.
- **Cut lists say so**: "More than 100 are waiting. The 100 that have waited longest are shown." / "More than 100 are blocked. The newest 100 decisions are shown." Counts in the headings say "100+" when cut.
- **"Blocked by a person" card**: "Blocked by {name} on {date}" (date through `formatGymStamp` in `src/lib/gymTime.ts`), and "Their note: ..." or "No note was left." The footage stays quarantined; the card says it stays locked away. Approve stays, under the same rule: watch it first (the review link), then confirm. **Block is not offered on this card** (changed action, named here): pressing it again would only overwrite the first person's record (`scan_detail || ...` replaces the `human_review` key, `videoSessions.ts:141`).
- **Expired link (item 3)**: when a link answer lands, the page keeps the moment it arrived and `expires_in_minutes`. On Approve, before the confirm, if the link is 30 seconds or less from running out, nothing is sent and no confirm is shown. The player is closed, the clip goes back to "not watched", and the card says: "The review link has run out. Open it again with Inspect / Watch Video before you approve." The panel heading says "Temporary inspection link, open until {time}". The server's refusal stays as the backstop and is unchanged.
- **Names, not ids (item 4)**: the card shows `Athlete: {athlete_name}`, "Team clip, no athlete" when there is none, and "Athlete name not on file" if the name is missing. The `ID:` line goes. Notices name the clip: `"{title or file name}" approved: it is ready.` / `"{title or file name}" blocked: it stays locked away.`
- **H1**: the three buttons use `aria-disabled` with a ref guard, so a second press sends nothing and focus stays. After a decision moves the card out of the view, focus goes to the notice, or to the heading if there is none, with `preventScroll`, and only if focus was on that card or nowhere.
- **H2**: a 4xx on Approve or Block shows the server's words on the card. A 5xx, a dropped connection or no answer within 30 seconds (one deadline over headers and body) says "It is not known whether this decision was recorded." Then the view is read again, and the card or the notice says what the record shows: "It is now under Blocked by a person.", "It is no longer held.", or "It is still waiting for a decision. You can try again." If that read fails, it says the list could not be read, and the list is shown as unavailable, never as empty.
- **H3**: the list read and the link request get the same 30-second deadline. A 2xx whose body cannot be read, or has no `items` array, is a failed read (as now, `page.tsx:99`).
- Reads are numbered, and only the newest one lands (as now, `page.tsx:72`).

### Every read, added or changed ("Every lane, added")

| Read | Taken off the screen while it runs | When it fails | Server work |
|---|---|---|---|
| View list (`filter=held` or `blocked_by_person`) | First read: the list and its count show "Loading...". A re-read after a decision keeps the rows on screen while it runs (review of the build), so focus and place hold; the buttons are locked while the decision is out | "could not be loaded. The list is unavailable, not empty." The count in the heading is dropped. No "nothing waiting" line is shown. | One indexed query by organization, at most 101 rows, plus one name read per distinct filmer and (blocked view) per distinct reviewer, as `withFilmerNames` does now. Today's read was one query of 50 rows plus the same name reads. |
| Re-read after a decision whose answer was lost | The same | Says the decision is not known and the list could not be read | The same single query |

No count, badge or "nothing needs you" line uses an old list after a failed read: the heading count, the "More than 100" line and the empty-list line all show only when the list was read. The top bar's count is its own read and is not touched.

## Rules that stay

No list makes a playback link (only `review-link` does, unchanged). Consent is checked where it is now: the review link and Approve (`scan-review/route.ts`, unchanged). Who may open the page (`allowedRoles={['admin', 'platform_owner']}`, the owner sees the notice), who may list (`scope=all`, organization admin), who may decide (`VIDEO_REVIEW_DECIDE_ROLES`): all unchanged. No new warning, no new message, no migration. Who filmed it and who decided are names, never account ids (OD-2026-10-06-025, "Show coach name, hide ID").

## Files (allowlist)

- `apps/web/src/server/pilot/heldVideos.ts` (new; `src/server/pilot/` is already matched for pg suites in `scripts/ci-classify-paths.mjs`, so no registration line)
- `apps/web/app/api/pilot/video/list/route.ts` (the `filter` part)
- `apps/web/app/admin/video-review/page.tsx`
- Tests: `apps/web/src/server/pilot/heldVideos.pg.test.ts` (new), `apps/web/app/api/pilot/video/list/route.test.ts`, `apps/web/app/admin/video-review/page.test.tsx`
- `docs/current/VIDREVIEW1_PRA_PLAN.md` (this file)

## Tests (named pass/fail test, real database for the reads)

Pass/fail: `heldVideos.pg.test.ts` plus `page.test.tsx`.
- A held video older than 60 newer ready ones shows under "Waiting for a decision" (pg).
- A clip blocked by a person is under "Blocked by a person", with the reviewer's name and note, and not under "Waiting" (pg + page).
- Every held row is in exactly one view, and `listRefusedTeamClips` and `countRefusedTeamClips` give the same rows and number as before (pg).
- A deleted athlete's held clip is in neither view (pg).
- More than 100 waiting: the oldest 100 and "More than 100" (pg + page).
- An expired link stops Approve before the confirm: no `window.confirm`, no send (page).
- A lost Approve answer says "not known", reads again and says where the clip is (page).
- The card shows the athlete's name and no id; the notice names the clip (page).
- `filter=held` without `scope=all` is a 400; a coach asking `scope=all` is still refused (route).

Negative control: the same cases run against origin/main's source and fail; recorded in the build PR.

## Size

About 200 changed lines outside tests (new read about 70, route about 30, page about 100 net). That is above the brief's "about 150", mostly H2 (the lost answer). If you want it held to 150, H2 and H3 can go to a follow-up and the rest stays.

## Reviewers

Two fresh-context reviewer subagents on the build PR: one for the fix and its edge cases; one for roles, consent and what each answer now carries.

## Questions

None. Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched video review, human_review, quarantine, OD-2026-10-06-025), the WAVE6, WAVE5 and WAVE3 briefs. Two choices above are mine and named so you can overrule them in the GO: waiting is oldest first; Block is not offered on a card already blocked by a person.
