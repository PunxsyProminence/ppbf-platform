STATUS: WAITING-FOR-OVERWATCH

# PLANPROG-1 plan (REVIEW-3P round 26): a started plan's progress, links and words

Read only. Nothing is built until a comment starting "OVERWATCH: GO". Paths are under apps/web; checked at origin/main cc8384a (the brief's line numbers were at c732825e). Rules read: docs/current/CLOUD_LANE_RULES.md, OD-2026-11-28-012 (rulings 2 and 3). Checked, not answered in: OWNER_DECISIONS.md (no ruling on where an issued-workout link is stored), the brief.

## Findings at origin/main

| Finding | At origin/main? | Evidence (OBSERVED) |
|---|---|---|
| 26D-F3 link lost on reload | Confirmed | The issued id is kept only in page state `issued` (components `PlanProgress.tsx` `setIssued` in `issue()` after-hook, read in `mark()`: `issued[session.block_session_id] ?? ''`). `load()` resets nothing server-side; `chooseAthlete` clears `issued`. Nothing on the server ties an issue to a plan session: `pilot.workout_issues` has no block or session column (workout_issues migration), so only a mark can hold `issue_id`. |
| 26D-F4 two starts share links | Confirmed (page state) | `issued` and `issueKeys` are keyed by `block_session_id` only in `mark()`/`SessionRow`; `issueKeys` uses `[athlete, block_session_id]`. Two starts of one plan have different `block_id` but the same session ids. The server table `athlete_track_session_progress` is already keyed by (org, block_id, block_session_id), so the stored mark is per start. The brief's "athleteTrackProgress.ts:144-153 map" is not in the server file at this commit; the keying fault is in the screen. |
| 26D-F5 re-mark erases link | Confirmed | `markTrackSession` upsert sets `issue_id = excluded.issue_id` (athleteTrackProgress.ts, `on conflict ... do update set ... issue_id = excluded.issue_id`); the screen sends `''` after a reload, so the old link is overwritten with null. |
| 26D-F12 Issue shown for withdrawn template | Confirmed | `athletePlanProgress.ts` session query joins `workout_templates` on `superseded_at is null` only, no `active`, and returns the template either way; `PlanProgress.tsx` shows "Issue this session" whenever `session.template`. `issueWorkoutTemplate` refuses with WORKOUT_TEMPLATE_NOT_CURRENT when `!template.active` (workoutTemplates.ts:1014). classPlans.ts already names the state 'withdrawn' (classPlans.ts:92-95). |
| 26D-F6 "next" after Complete + open next | Confirmed | `athletePlanProgress.ts` next = first unmarked session of any non-cancelled block, so a `completed` block's unmarked sessions still win. `completeBlockAndOpenNext` (athletePlanAdvance.ts) only sets status; it writes no marks. |
| 26D-F1 "Nobody has put you on a track yet." | Confirmed | AthleteWorkspace.tsx:1019-1021 prints it when `readAthleteTracks` returns none; that reads only `admin_track_assignments`, not coach plan starts (athlete_development_blocks with source_track_block_id). athleteTrackStart.ts not edited (REDATE-1 holds it). |

## Fix per finding

- F5 (PR a): the upsert keeps the stored link unless the coach names a different one: `issue_id = coalesce(excluded.issue_id, existing.issue_id)`. A blank from the screen no longer erases. Taking the mark back (Undo) still deletes the row, link included (unchanged).
- F12 (PR a): the plan read returns the template with `active`; the session shape gets `template.withdrawn: boolean` (facts only). The screen says "This workout template has been withdrawn. It cannot be issued." and shows no Issue button. Server refusal path is untouched.
- F6 (PR a, no stored change): derived at read, as the plan already derives place. In a block with status `completed`, an unmarked session reads as `state: 'skipped'` with `marked_on: null` (a derived fact, not written), and next = first session with no mark in a non-completed, non-cancelled block. Skipped already counts as passed. No count, percent or "behind" is added. If Overwatch wants the skips written as real marks instead, that is a stored change and I stop and ask first.
- F1 (PR a): AthleteWorkspace.tsx tracks hunk only: the empty line becomes "No track has been assigned in the app yet." (no claim about plans). Not changing who reads which record. No new warning. trackAssignments.ts: not needed.
- F3 + F4 (PR b, MIGRATION): store the issued-workout link per start and session. New table `pilot.athlete_track_session_issues` (organization_id, block_id, block_session_id, issue_id, issued_at; key (org, block_id, block_session_id); FKs to the block and the issue). New POST on the existing progress route `{block_id, block_session_id, issue_id}` that the screen calls right after a successful issue; it checks the issue is this athlete's and for this session's template (same rule as the mark's issue check, plus template). The plan read returns `issued_issue_id` per session; Mark done uses the stored link when the screen holds none. Page state `issued` and `issueKeys` move to keys of [block_id, session]. This does not touch workoutTemplates.ts (the issue path is TEMPLATE-1's). One question: a new route verb on the existing route needs no new inventory line; a new file would. Writer and reader roles are the same as today's marks (AUTHOR_ROLES + block-write membership); no role, gate or audit meaning changes; one audit row per write, field names only, like marks.

## Split, allowlist, size, test

- PR a (F5, F12, F6, F1; no migration): athleteTrackProgress.ts, athletePlanProgress.ts, PlanProgress.tsx, AthleteWorkspace.tsx (tracks words hunk), tests. About 150 lines outside tests. Named test: `athletePlanProgress.pg.test.ts` + `athleteTrackProgress.pg.test.ts` + `PlanProgress.test.tsx` + the tracks-words case in `components/athleteWorkspace.test.tsx` (new cases: re-mark keeps link; withdrawn template has no Issue; completed block's unmarked show skipped and next is in the opened block; no "Nobody has put you" string for the empty case). Negative control: the same cases are run against origin/main's source and recorded as failing.
- PR b (F3, F4; MIGRATIONS: pilot_slice_postgres_athlete_track_session_issues_migration.sql, runner pins `set local search_path to pg_catalog` before its readiness read): migration + runner + apply-migrations.yml line, athleteTrackProgress.ts, athletePlanProgress.ts, the progress route, PlanProgress.tsx, tests. About 300 lines outside tests. Named test: `athleteTrackProgress.pg.test.ts` (reload keeps the link; two starts do not share) with a negative control. Opens as its own draft PR with its own plan and GO after PR a merges.

## Files other open lanes hold

None of the allowlist files is in another open lane's list. athleteTrackStart.ts (REDATE-1) and workoutTemplates.ts (TEMPLATE-1) are read only. AthleteWorkspace.tsx: only the tracks hunk; merge origin/main before READY.

## Question for Overwatch (non-blocking, recommended first)
QUESTION FOR App Overwatch: F6 shows the closed block's unmarked sessions as skipped by deriving it at read (recommended, no write, no migration) or by writing skip marks when the block is completed (changes stored facts and audit rows)? Checked, not answered in: OD-2026-11-28-012 (rulings 2, 3 say what the screen shows, not how it is kept), the brief.

MIGRATIONS: NONE (this plan PR and PR a); PR b: one migration, named above.
Size: this PR is a doc only.
