# COACHREVIEWS-1 PR b plan: the athlete can tell a new coach review arrived (23B-F2 part 2)

STATUS: WAITING-FOR-OVERWATCH. Read-only plan; nothing is built before "OVERWATCH: GO". PR a (#2580) merged as dbc71af6.

## Finding, re-read at origin/main (4135711 plus dbc71af6)
- 23B-F2 part 2: CONFIRMED, not fixed. OBSERVED: `apps/web/src/server/pilot/emailAlertEvents.ts` `EVENTS` (end of file) lists six kinds (safety_escalation, parent_reply, gym_notice, coach_message, family_note, guardian_message); none is a coach review. `src/shared/emailAlerts.ts` `EMAIL_ALERT_EVENTS.adult_athlete` is `['coach_message','gym_notice']`. PR a shows the reviews but nothing marks a new one.

## A. In-app "New" mark (fix in PR b)
Where: `components/AthleteCoachReviews.tsx` draws a small "New" word on a review the athlete has not yet seen on this screen. No route, role or gate change, no migration.
How: the component already holds each review's `created_at`. It keeps, per signed-in athlete id, the newest `created_at` already drawn in browser storage (one key, a timestamp; no review text). A review newer than that is marked New; once drawn, the stored point moves to the newest drawn. First time on a device (no stored point): nothing is marked and the point is set, so an athlete is not shown "New" on every old review. Unreadable or unavailable storage: no mark, never an error and never a warning. The mark is plain words, not the red medical-stop mark (OD-2026-10-03-017), and a minor sees nothing different from an adult (no new warning).
Known limit, said plainly: the point is per device and browser, so a review first seen on a phone shows New again on a laptop, and cleared storage resets it. A server-side read mark that follows the athlete needs a new table or column, so a migration (QUESTION 1).
Edge: a review the coach edits later keeps its `created_at` and is not marked New again (stated; no `updated_at` use).
Files (allowlist): `components/AthleteCoachReviews.tsx`, `components/AthleteCoachReviews.test.tsx`, and one line in `components/AthleteWorkspace.tsx` (the mount from PR a, to pass the athlete id). About 60 changed lines outside tests. MIGRATIONS: NONE.
Test (named): `cd apps/web && npx jest components/AthleteCoachReviews.test.tsx`: first load marks nothing and stores the point; a later review newer than the point is marked New once, then not after it was drawn; two athletes on one browser do not share a point; storage that throws marks nothing and draws the review; no mark on a failed read. Negative control: the same cases against origin/main's component (no mark) fail.

## B. Email: does it fit? NO, so it is a question
OBSERVED, against the brief's test "fits the existing alert preferences with no migration":
1. No coach-review kind exists in the gym's ticked list. A new kind is a new key in `src/shared/emailAlerts.ts` `EMAIL_ALERT_EVENTS.adult_athlete` and its label in `components/admin/EmailAlertSettings.tsx`, both outside this lane's allowlist. The stored choice is keyed by kind and needs no migration (the file's own note), but the two files are outside the allowlist.
2. The sweep reads `created_at > from and created_at <= to`. `pilot.coach_reviews` (`infra/azure/pilot_slice_postgres.sql:128`) is indexed only on `(organization_id, session_id)` (line 477); it has no `created_at` index. The earlier sources each got an index-only migration before they were allowed (`pilot_slice_postgres_email_alert_sweep_indexes_migration.sql`, `..._2_migration.sql`). A coach-review source would repeat that.
3. A review row carries no athlete id; the source joins through `pilot.sessions` to the athlete's account, as `coach_message` does through `coach_observations`.
4. The sender emails only an athlete 18 or over (`emailAlertSender.ts`; an unknown date of birth or any under-18 link gets nothing), so a minor would get the in-app mark only either way.
5. Not ruled: OW27-01's options (OD-2026-11-20-001) name no coach-review event, and D, "a coach's message to an athlete", is the nearest; a review is a different record.

## Questions
QUESTION FOR App Overwatch: in-app only now, or also a server-side mark or an email lane? The options and the recommendation are in the PR body.

## Size
Under the recommended option: about 60 lines outside tests, no migration.
