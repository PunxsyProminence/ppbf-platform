# ATTREAD-1 PR a plan (read-only; nothing built)

Origin/main at plan time: cc8384a. Findings are from REVIEW-3P round 27; each re-checked at that commit. Paths under apps/web.

## Findings

| Finding | At origin/main | Fix |
|---|---|---|
| 27C-F4 start-and-end read drops oldest session when exactly 2000 rows | CONFIRMED. src/server/pilot/sessionStartEnd.ts:235 passes START_END_READ_LIMIT as the limit; :239 `readFull = rows.length >= LIMIT` and :240-241 drops the oldest session, so exactly 2000 rows reports "full" and drops a whole session that was complete. pressureContactSteps.ts:235-239 reads limit+1 (OBSERVED). | Read limit+1; `readFull = rows.length > LIMIT`; use the first LIMIT rows; drop the oldest session only when the extra row proves more exist. |
| 27C-F5 partly done still wins after a coach correction | CONFIRMED in three reads, but the brief's premise is only half right: learning days does NOT use the correction either. learningDays.ts:134 `partly_done ? 'partly done' : verdict(made)` (and `made` is the raw value, route learning-days/route.ts:70-76); pressureContactSteps.ts:132-135 `if (row.partly_done) return 'partly_done'` first; attemptRecovery.ts:67 partly_done first. falseProgress.ts:94-106 also excludes partials regardless of correction (not in the allowlist). | See QUESTION below. Proposed: a current review of state `corrected` replaces the partly-done mark in these reads; the corrected verdict (effective_made, or none for a corrected measurement) is what counts. |
| 27C-F3 (CoachBeyondBest) "newest 50" after Show older | CONFIRMED, two user-facing lines, not three: components/CoachBeyondBest.tsx:109-110 ("From this athlete's newest 50 attempts") and :116 ("No missed attempts in this athlete's newest 50"). :103 is not a count line at this commit. :9 is a code comment. | Take the number read from `attempts.length` and say "the N attempts read" (singular-safe). The component already receives the rows, so no route change. |

27C-F3 attempt-log part, F7, F2, F6: PR b, after ATTEMPTS-1 and CAPS-1 PR b merge (CAPS-1 PR b plan is open, #2631). Not started. ATTEMPTS-1 has no merged commit or open PR on main yet, so what its context ids fixed is not known; PR b's plan will check.

## QUESTION FOR App Overwatch: when a coach corrects a partly-done attempt, what does it count as?
- A (recommended): the correction replaces the partly-done mark. Corrected to made/missed counts as made/missed everywhere these reads count; a corrected measurement (no target) counts as a measurement. Reason: the correction is the coach's restatement of what happened.
- B: partly done stays, the correction is only shown beside it (today's behaviour).
Checked, not answered in: docs/current/OWNER_DECISIONS.md (no partly-done ruling), the FAIL-1 header of pilot_slice_postgres_training_attempt_partials_migration.sql (partly done is neither make nor miss; silent on correction), RECOVER1 header in attemptRecovery.ts (same), this brief (says "as learning days does", which the code does not do).
Under A I would add `review_state='corrected'` to the three queries/rows (sessionStartEnd and pressureContactSteps SQL `partly_done`, learningDays route row, attemptRecovery classifyAttempt). falseProgress.ts (transfer readout) has the same behaviour but is outside the allowlist: say if it joins.

## Allowlist
sessionStartEnd.ts, learningDays.ts (and its route's `partly_done` line if A), pressureContactSteps.ts, attemptRecovery.ts, CoachBeyondBest.tsx, and their tests. No role, gate, route permission, migration or audit row changes.

## Test and size
Named test: `npx jest src/lib/attemptRecovery.test.ts src/lib/learningDays.test.ts components/CoachBeyondBest.test.tsx` plus the two pg tests (sessionStartEnd.pg, pressureContactSteps.pg) where a database is available in CI. Cases: exactly 2000 rows keeps the oldest session and read_full false; 2001 rows drops the cut session and read_full true; partly-done then corrected-to-made counts as made; heading says the real count. Negative control: the same cases run against origin/main source and must fail. Size: about 120 changed lines outside tests.
