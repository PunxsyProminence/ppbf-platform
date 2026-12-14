# SAFEQUEUE-1 plan: safety flags and safeguarding reports that can be missed

STATUS: WAITING-FOR-OVERWATCH. Plan only, nothing built.
Brief: section "SAFEQUEUE-1" of `docs/lane-briefs/WAVE6_2026-12-14.md` (branch overwatch/lane-briefs), with "Every lane" (WAVE3) and "Every lane, added" (WAVE5).
Checked at origin/main `794bd80b`. Paths are under `apps/web`. Labels: OBSERVED (read in code), INFERRED.

One PR. About 170 lines outside tests. No migration. No role, gate or route-permission change.

## Findings, each checked at origin/main

1. **Flag shows "Athlete ID ..." and no name.** CONFIRMED (OBSERVED `app/admin/safety-flags/page.tsx:385-386`). The GET (`app/api/pilot/safety-flags/route.ts:88-114`) returns raw rows from `listOpenSafetyFlags` (`src/server/pilot/safetyFlags.ts:186-203`), no name.
2. **A flag about a person who is not an athlete shows no subject.** CONFIRMED (OBSERVED `page.tsx:385`: only `athlete_id` is rendered; a `person_account_id` row shows nothing). Only an organization admin can raise one (`route.ts:160-171`); a coach sees only person flags about their own account (`route.ts:69-85`).
3. **One Resolve draft for every flag.** CONFIRMED (OBSERVED `page.tsx:205`, one `resolveDraft`; `page.tsx:259` clears it after A's save whatever flag it now holds; `page.tsx:263` puts A's refusal in the page-wide line).
4. **Feedback list is the newest 100 of every status.** CONFIRMED (OBSERVED `app/admin/feedback/page.tsx:196` sends `limit: 100`; `src/server/pilot/feedback.ts:125-152` orders safeguarding first then newest, every status, `limit $4`). Closed safeguarding reports come before an older open one, so 100 closed ones push it off.
5. **Banner counts closed reports.** CONFIRMED (OBSERVED `page.tsx:221` filters on route only; `page.tsx:301-307`).
6. **Triage note wiped on a refused save.** CONFIRMED (OBSERVED `page.tsx:168-169`: `handleTriage` catches every error (`page.tsx:259-261`), so its promise always resolves and `.then(() => setNote(''))` runs on a refusal too). The answer line is page-wide and says only "Marked done." (`page.tsx:258`, `page.tsx:349`).
7. **Board count leaves out acknowledged escalations.** CONFIRMED (OBSERVED `src/server/pilot/escalationLadder.ts:686-693`, every filter is `status = 'open'`; statuses are `open | acknowledged | resolved`, `escalationLadder.ts:57`). Page words say "open" and "None open" (`app/board/escalation-monitoring/page.tsx:50-55, 126, 146-152`).

Nothing is already fixed. No open PR touches any file below (checked the 28 open PRs' file lists). No ruling blocks any part; relevant rulings: OD-2026-10-06-025 ("Show coach name, hide ID"), OD-2026-09-30-004 (a deleted writer's closed report leaves the gym's queue), both kept.

## The fix, per finding

### 1 and 2: the flag's subject, named on the server

- `safetyFlags.ts`: a new `listOpenSafetyFlagsWithSubjects(organizationId, filter)`. Same `where` and order as `listOpenSafetyFlags` (which stays unchanged: `safetyReview.ts:175` reads it), plus, in the same statement, left joins:
  - the flag's athlete row (same organization): `subject_athlete_name` = `full_name` when `deleted_at is null`, and `subject_athlete_deleted` = whether the row carries `deleted_at`;
  - for a person-subject row, the account (same organization) and the athlete it belongs to, if it is an athlete's login: the same two columns from that athlete row.
  It returns the row plus those fields. Order gains `flag_id` as a second key so equal times keep their place.
- Route GET: calls the new read, then `coachVisibleFlags` exactly as now (same filter, same input fields), THEN names. Staff names are looked up only for the rows left after the filter: person-subject rows with no athlete behind the login go through `staffNamesByAccount` (`staffNameLookup.ts`). Each row the route returns gets one `subject` object and the joined columns are dropped:
  - `{ kind: 'athlete', name }`, or `{ kind: 'athlete', name: null, gone: true }` when the athlete is marked deleted;
  - `{ kind: 'person', name }` for staff and other logins.
  `athlete_id` and `person_account_id` stay in the answer as today (taking fields out of the answer is outside this brief); the page stops printing them and never prints an id.
- Who sees which row: unchanged. The rows come from the same `where`, and `coachVisibleFlags` runs on the same rows before any name is attached. An athlete name read in the join for a row the filter then drops never leaves the server (INFERRED from the code path; the pg test proves the coach's rows are the same set).
- Page words:
  - athlete: "About {name}";
  - athlete marked deleted: "About an athlete whose record was deleted". A purged athlete's flags are gone with the athlete row (`on delete cascade`, OBSERVED `infra/azure/pilot_slice_postgres_safety_flags_migration.sql:86-87`), so "purged" cannot show on an athlete flag; a person-subject login whose athlete link was cleared falls to the staff path below;
  - person: "About {name}";
  - **no name known**: see Question 1. Recommended: "About a person with no name on record". Never an id, never an email.

### 3: one draft per flag

- `page.tsx`: drafts become a map keyed by `flag_id`; opening B does not touch A's draft. Each card has its own answer line.
- A's save answer acts on A only: a landed save removes A's draft (only A's); a 4xx refusal keeps A's draft and shows the refusal on A's card; a dropped connection, timeout or 5xx says on A's card "Not known whether this was saved. Reading the list again." and re-reads the list: if A is no longer open, A's draft is removed and A's card line says it was resolved; if it is still open, the draft stays and the line says it is still open.
- The Resolve button: `aria-disabled` and a ref guard instead of `disabled` (house rule).
- List reads are numbered; the newest wins. A 2xx without a `flags` array is a failed read, not an empty list. After a failed read the old list stays and the three severity counts and the "nothing open" line say the read failed (the WAVE5 rule).

### 4 and 5: the gym's own feedback list

- `feedback.ts`: a new `listOrganizationFeedbackQueue(organizationId, closedLimit)` with two statements, same columns and joins as `ORGANIZATION_FEEDBACK_SQL`:
  - open (`new`, `triaged`, `planned`): every row, no limit, safeguarding first, then newest, then `submission_id`;
  - closed (`done`, `declined`): with the deleted-writer rule unchanged (`submissionWriterNotDeletedSql`), newest first, then `submission_id`, `limit closedLimit + 1` so the answer can say there are more.
  `ORGANIZATION_FEEDBACK_SQL`, `listOrganizationFeedback` and `PLATFORM_FEEDBACK_SQL` do not change.
- Route: a new body field `queue: true`, read only for the organization scope. With it the answer is `{ items: open, closed: [...], closed_more: boolean }`, with the same staff-naming step over both lists. Without it the answer is exactly today's, so `components/GymOfficeQueues.tsx:172-190` (its `triage_status: 'new'` count) is untouched. The platform owner's answer ignores `queue` and is today's.
- Page (organization scope): sends `queue: true`. Open reports first, safeguarding section first; closed reports behind a "Show closed" button (existing `btn btn--ghost`), and when `closed_more` is true: "Showing the newest 100 closed reports. Older closed reports are not shown." Platform scope keeps today's single list.
- Banner: counts only safeguarding reports whose status is open. None open, no banner. The safeguarding section still lists them; a closed safeguarding report shows under "Show closed".
- A 2xx without an `items` array is a failed read (today it reads as "Nobody has sent anything yet").

### 6: the triage note

- `handleTriage` returns what happened instead of swallowing it: landed, refused (4xx, or `updated: false`), or not known (dropped, timeout, 5xx). A 2xx whose body cannot be read is landed; the list is read again for the new status.
- The card clears its note only when the save landed AND the box still holds the text that was sent.
- The answer line moves onto the card it is about ("Marked done.", the refusal, or "Not known whether this was saved. Reading the list again."), so it cannot be read as being about another report.
- Save Triage: `aria-disabled` and a ref guard instead of `disabled`.

### 7: the board's escalation count

- `getBoardEscalationSummary`: all eight filters use `status in ('open', 'acknowledged')`. `boardCountMetric`, `BOARD_MINIMUM_COHORT_SIZE` and the field names (`openBySeverity`, `open_*`) stay exactly as they are; the small-number rule is untouched.
- Page words: "not resolved yet" where it says "open"; "None open" becomes "None unresolved"; the intro and the empty-ladder line say the count is every escalation not resolved yet, seen or not.

## Reads this adds or repeats (WAVE5 rule)

| Read | Takes off screen while running / on failure | Server work |
| --- | --- | --- |
| Flag list (same route, now with subjects) | Nothing while running; on failure the old list stays and the counts and "nothing open" line say the read failed | Same query plus two left joins on primary keys; one name read per distinct person-subject left after the filter (admins only in practice) |
| Flag list re-read after a lost resolve answer | Same as above | One extra list read, only after a lost answer |
| Feedback queue (`queue: true`) | Nothing while running; on failure nothing is listed, the error line shows, no banner | Two queries instead of one; the open one is uncapped (open reports are few; the old cap is what hid them) |
| Feedback re-read after a lost triage answer | The list stays; the card says not known | One extra list read, only after a lost answer |
| Board summary | Unchanged | Same single query, wider filter |

## Exact file allowlist

- `apps/web/src/server/pilot/safetyFlags.ts` (new list read only)
- `apps/web/app/api/pilot/safety-flags/route.ts` (GET only)
- `apps/web/app/admin/safety-flags/page.tsx`
- `apps/web/src/server/pilot/feedback.ts` (new gym queue read only)
- `apps/web/app/api/pilot/feedback/list/route.ts`
- `apps/web/app/admin/feedback/page.tsx`
- `apps/web/src/server/pilot/escalationLadder.ts` (`getBoardEscalationSummary` only)
- `apps/web/app/board/escalation-monitoring/page.tsx` (words only)
- tests: `app/admin/safety-flags/page.test.tsx`, `app/api/pilot/safety-flags/route.test.ts`, `app/admin/feedback/page.test.tsx`, `app/api/pilot/feedback/list/route.test.ts`, `app/board/escalation-monitoring/page.test.tsx`, `src/server/pilot/escalationLadder.pg.test.ts`, and one new `src/server/pilot/safeQueue.pg.test.ts` (registered in `scripts/ci-classify-paths.mjs` if the classifier needs it).

## Tests

Named pass/fail test: `src/server/pilot/safeQueue.pg.test.ts` (real database), with the page tests beside it.

- Real database: a coach's flag list through the route GET is the same set of flag ids as `listOpenSafetyFlags` + `coachVisibleFlags` gave before, now with names; another athlete's deleted record reads as deleted; no answer carries an email.
- Real database: an open safeguarding report older than 200 closed ones shows in the gym queue; `closed_more` is true; the `triage_status: 'new'` answer is unchanged.
- Real database: an acknowledged critical escalation is counted; with fewer than the cohort minimum it is still suppressed.
- Page: banner gone with only closed safeguarding reports; the triage note survives a 4xx and a dropped connection; A's save leaves B's draft and A's refusal shows on A.
- Negative control: the same cases run against origin/main's source and fail; the run is recorded in the build PR.

Two fresh-context reviewers: one for the fix and its edge cases; one for who can now read what (coach vs admin rows, names, emails) and the board's small-number rule.

## Questions

QUESTION FOR App Overwatch: what does a flag about a person say when no name is known?
1. (Recommended) "About a person with no name on record". The lookup's own fallback, "Gym office", would read as if the flag were about the office.
2. The lookup's fallback word as is: "About Gym office".
Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (OD-2026-10-06-025 rules out the id, not the fallback words), the WAVE6 brief, `staffNameLookup.ts`.
