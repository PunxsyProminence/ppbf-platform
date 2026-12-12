# AUTOCLOSE-1 PR a: every screen tells the truth about a session the app closed; one organization's error never stops another's sweep

Read-only plan. Nothing is built until a comment starting "OVERWATCH: GO". Checked at origin/main 0c89e48 (the brief's cc8384ac is older). Labels per CLOUD_LANE_RULES: OBSERVED = read in code. Paths are under apps/web.

## Findings at origin/main

- **28B-F1 CONFIRMED (OBSERVED).** `components/AthleteWorkspace.tsx:3123-3132` builds "Training ended" from `session.updatedAt` (the parse at :904). `src/server/pilot/sessionAutoClose.ts:193-194` sets `checked_out_at = last_activity_at + window` and `updated_at = now` (the sweep time), so the two disagree. The sessions list returns the whole row (`select *`), so `checked_out_at` is already on the wire.
- **28B-F2 CONFIRMED (OBSERVED).** `components/RecordDetails.tsx:180-187` shows "Minutes trained" from `duration_minutes` only; an auto-close never writes it (sessionAutoClose.ts header, "WHAT THIS NEVER DOES"), so the line reads "Not recorded". The ruled length (O7 = B1: check-in to last activity) is shown nowhere. `last_activity_at` and `created_at` are on the same row.
- **28B-F3 CONFIRMED (OBSERVED).** `components/CoachWorkspace.tsx:627-635` (`ReviewableSession`), `:637-674` (normalizer) and `:676-680` (`reviewSessionLabel`) keep only date, rpe, enjoyment, completed; the label says "completed" for an auto-closed session and carries no close time.
- **28B-F5 CONFIRMED (OBSERVED).** `src/server/pilot/sessionAutoClose.ts` `runAutoCloseSweep` loops organizations with no per-organization catch, so the first throw leaves every later organization unswept; `scripts/pilot-close-inactive-sessions.ts:80-83` then prints one failure line and exits 1. The header promises "one organization's failure cannot hold or undo another's".

None is already fixed.

## Fix

- **F1.** Add `checkedOutAt` (from `checked_out_at`) to the athlete workspace's stored session; "Training ended" uses it. If a completed session has no `checked_out_at`, the line says "Training ended today" with no time (no guess from `updated_at`). Only the training-ended hunk; no session-note hunk touched.
- **F2.** In `SessionDetail`: if the athlete typed minutes (`duration_minutes` is a number) they show as today. Otherwise, for `close_method = auto_inactivity` with usable `created_at` and `last_activity_at`, show the ruled length computed at read: `N minutes, check-in to last activity (the app closed the session)`; never negative (floor at 0). No schema change, no stored value written. Other sessions unchanged ("Not recorded").
- **F3.** Picker label for an auto-closed session: `<day> - closed by the app at <time>` (time from `checked_out_at`, gym time zone, same formatter the screen already uses); other labels unchanged. No time shown if the stamp is missing or unreadable.
- **F5.** `runAutoCloseSweep` catches per organization, keeps going, records `{organization_id, reason}` for each failure (reason is a machine token, no message text, no session or athlete id), and returns them in the summary (`failed`, `failed_organizations` count). The script prints the one summary line, then exits non-zero if any failed. Each organization already runs in its own transaction, so a failure rolls back only that organization.

## Rules that stay
The auto-close rule and SQL (O6 = A1, O7 = B1), who reads sessions, roles, gates and audit rows are unchanged; the lazy sweep on read is untouched; no new warnings; no AI; no migration.

## File allowlist
- src/server/pilot/sessionAutoClose.ts
- scripts/pilot-close-inactive-sessions.ts (+ .test.ts)
- src/server/pilot/sessionAutoClose.pg.test.ts
- components/AthleteWorkspace.tsx (training-ended hunk, plus the stored-session field it reads)
- components/RecordDetails.tsx (minutes line)
- components/CoachWorkspace.tsx (review session picker)
- tests: components/recordDetails.test.tsx, components/athleteWorkspaceTruth.test.tsx (or a new focused test), a new coachWorkspace picker test
- docs/current/AUTOCLOSE1_PLAN_A.md (this plan)

Open-PR overlap: SESSNOTE-1 holds the session-note hunks of AthleteWorkspace.tsx/CoachWorkspace.tsx and the sessions/update route (not touched); CAPS-1 PR b holds the AthleteWorkspace.tsx sessions hunk and the sessions list route (not touched; I only add one field read in the normalizer next to `updatedAt` -- if CAPS-1 edits that normalizer, QUESTION FOR App Overwatch before I push).

## Test
Named: `session autoclose truth: training-ended uses check-out, minutes shown for an auto-closed session, picker says closed by the app, one organization failing does not stop the sweep`. Cases: the sweep with one organization throwing (pg suite, CI) closes the others and reports the failure; the script exits non-zero with the summary; RecordDetails shows the ruled length; AthleteWorkspace shows checked_out_at not updated_at; the picker label. Negative control: the same cases run against origin/main's source and must fail; recorded in the PR.

## Size
About 110 changed lines outside tests, one PR (a) for all four findings.

## Reviewers
Two fresh-context subagents after build: (1) fix vs finding and edge cases (typed minutes win, missing stamps, negative length, all-organizations-fail, apply vs dry run); (2) no role, gate, reader, consent rule or audit row changed meaning across roles and organizations.

## Questions
None for Jason. For App Overwatch at GO (technical rulings I made): (a) typed minutes win over the ruled length; (b) a completed session with no `checked_out_at` shows "Training ended today" with no time. Checked, not answered in: OWNER_DECISIONS.md (O7 = B1 sets the length, not where it is shown), CLOUD_LANE_RULES.md, this brief.

Check cadence: this session cannot schedule itself here (CAN'T: no scheduling tool loaded); App Overwatch's check wakes it.
