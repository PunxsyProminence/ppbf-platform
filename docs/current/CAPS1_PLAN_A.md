# CAPS-1 PR a plan: every attempt can be reached from both logs, both logs re-read on return, a failed roster read is said (19E-F5, 20D-F2, 20D-F4, R2 B-F6)

Read-only plan. No source file is changed by this PR until "OVERWATCH: GO". PR b (19E-F1, the sessions card) is a separate draft PR opened after this one merges.

## Confirmed at origin/main a69b544 (OBSERVED, file:line under apps/web)

- **19E-F5 / 2B-F7 / 20D-F2 confirmed.** `src/server/pilot/trainingAttempts.ts:276-290` `listAttempts` takes `{ metricKind, limit }`, default 50, ceiling 200, `order by attempted_at desc`, no offset or cursor. `app/api/pilot/training-attempts/route.ts:45` calls it with only `metricKind`, so the log always gets the newest 50. `components/AthleteAttemptLog.tsx:146-150` (the one fetch) and `app/coach/attempt-log/page.tsx:~405` (`reloadAttempts`) read that one page with no way to ask for older. Other `listAttempts` callers (`athleteIntelligence.ts:172`, `coach/learning-days/route.ts:49`) pass their own limit and must not change.
- **20D-F4 / 22E-F2 confirmed.** `AthleteAttemptLog.tsx:169-172` reads on mount and after the athlete's own save only. `app/coach/attempt-log/page.tsx:~417-441` reads when the athlete changes and after a review only. Neither uses `components/useRereadOnReturn.ts` (used by ten other panels, e.g. `FromYourCoach.tsx:57`).
- **R2 B-F6 confirmed.** `app/coach/attempt-log/page.tsx:~375-381` roster fetch: `if (!response.ok) return;` and `catch {}` ("Silent: the picker degrades to empty"). No message, no retry.

## Fix, per finding

1. **Older attempts (19E-F5, 20D-F2).** `listAttempts` gets an optional keyset cursor `before: { attemptedAt, attemptId }` and orders by `attempted_at desc, attempt_id desc` (stable on ties). It reads `limit + 1` rows to tell whether more exist. A new `listAttemptsPage` returns `{ items, hasMore }`; `listAttempts` keeps its signature and result for the other callers. The route GET accepts `before_at` and `before_id` (both or neither, else 400; an unparseable date is 400) and `limit` (via `parseSafeLimit`, default 50, max 200), and answers `{ items, has_more }`. `items` is unchanged, so existing readers keep working. Both logs get a "Show older" button under the list while `has_more`; it appends the next page and shows "Could not load older attempts" with a retry on failure, leaving the rows already shown.
2. **Re-read on return (20D-F4, 22E-F2).** Both logs read through `useRereadOnReturn` (aborting stale answers; the coach page keeps its current-athlete check). A re-read fetches the newest page and merges: fresh rows replace the loaded rows that are as new as the fresh page's oldest row; older rows already loaded stay, and `has_more` comes from the oldest loaded page. A failed re-read keeps what is on screen and does not blank the list. The coach's after-review reload uses the same read.
3. **Roster failure (R2 B-F6).** The picker read says "Could not read the athlete list" with a "Try again" button (existing `btn btn--ghost` pattern, as in `AthleteAttemptLog.tsx:268`) on a non-OK answer or a thrown read; it also reads again on return. No other new warning.

## Not changed (OBSERVED)

Roles and gates: `ATTEMPT_ROLES`, `requirePrincipal`, `assertActorCanAccessAthlete` in the route stay exactly as written; parents still have no read. Medical-restriction logic, the POST path, review routes and audit rows are untouched. The cursor is read after the same access check, scoped by `organization_id` and `athlete_id` in the same SQL. Nothing in OWNER_DECISIONS is reversed; no AI.

## File allowlist

`src/server/pilot/trainingAttempts.ts`, `app/api/pilot/training-attempts/route.ts`, `components/AthleteAttemptLog.tsx`, `app/coach/attempt-log/page.tsx`, and tests (`trainingAttempts.test.ts`, `app/api/pilot/training-attempts/route.test.ts`, `components/athleteAttemptLog.test.tsx`, `app/coach/attempt-log/page.test.tsx`). If `apiRouteInventory.json` cites a shifted line for this route I update that one note (origin/main merged in before READY). No migration.

## Named test

`npx jest --runInBand src/server/pilot/trainingAttempts.test.ts app/api/pilot/training-attempts/route.test.ts components/athleteAttemptLog.test.tsx app/coach/attempt-log/page.test.tsx`. Cases: page 1 returns 50 and `has_more`; the cursor returns the next rows with none repeated or skipped across equal timestamps; the last page says `has_more: false`; half a cursor or a bad date is 400; the athlete and coach logs append older rows, keep them across a re-read, show a newly added row after a return event, keep the list when a re-read fails; the coach log drops an answer for an athlete no longer picked; a failed roster read shows the message and "Try again" reads again and fills the picker. Negative control: the same cases run against origin/main's source for the four source files and must fail. The `trainingAttempts.pg.test.ts` cursor check runs only if embedded PostgreSQL works here; otherwise the declaration says UNIT.

## Size

About 260 changed lines outside tests. Under 400.

## PR b preview (separate PR, own plan and GO)

19E-F1 confirmed at `app/api/pilot/sessions/list/route.ts:21` (default limit 200) and `AthleteWorkspace.tsx:2056` (no limit); `TrainingCard.tsx:128-130,185-190` counts and dates from the rows handed in. Plan: the list route also answers `{ total_completed, first_session_date }` from one count/min query under the same access check; the card uses them; the readers and the 200-row list stay as they are.

## Notes

- Open-PR file check: none of #2596, #2597, #2600, #2602, #2603, #2604, #2479, #2408, #2364 lists these files (PICKERS-1 and REREAD-5 hold other pages; I have no PR from them to read, so I touch no coach/cards or floor-groups page).
- Questions: none. Checked, not answered in: OWNER_DECISIONS.md (no ruling on attempt-log paging or reread), CLOUD_LANE_RULES.md, this brief.
- Labels: everything above is OBSERVED in code at the lines given, except the line ranges marked `~`, which I will re-confirm at build.
