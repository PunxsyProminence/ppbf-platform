# CAPNOTES-1 PR a: plan (read-only; no code in this PR)

Findings 28C-F5 and 28C-F7 (REVIEW-3P round 28). Paths under apps/web; line numbers at origin/main 0c89e48.

## Confirmed at origin/main (OBSERVED)
- 28C-F5 CONFIRMED. `src/server/pilot/athleteCapacityNotes.ts:53` `LIST_LIMIT = 100`; `:175-196` `readCapacityNotes` returns the newest 100 plus `olderNotes`; no cursor exists. Route GET `app/api/pilot/coach/athlete-capacity-notes/route.ts:70-88` returns `older_notes` and takes no paging parameter. `components/CapacityNotesPanel.tsx:322-326` prints "Older notes are kept but not listed here". Notes past 100 cannot be opened on any screen.
- 28C-F7 CONFIRMED. `athleteCapacityNotes.ts:216-240`: the insert and audit row commit in `withTransaction`, then `withAuthorNames` (`:240`) runs and can throw after the commit. The route then answers 500. `CapacityNotesPanel.tsx:148-158` shows "NOT SAVED ... Nothing changed." for any non-ok answer and for a network failure (`:157-158`). `note_id` is a server `randomUUID()` (`:214`), so a retry inserts a second row.

## Fix
- F5, "Show older" paging, no migration. GET takes an optional `before_note_id`. The server finds that note's `note_seq` (same organization and athlete) and returns the next 100 live notes below it, newest first, plus `older_notes`. An unknown id answers the same refusal as a bad request, not a different message. The panel gets a "Show older" button that appends the next page and drops the "kept but not listed" line. Access check, `can_withdraw` and author names are unchanged per page.
- F7, no new column. The panel makes a UUID (`crypto.randomUUID`) as `client_note_id` and sends it; the server uses it AS `note_id`, so the existing primary key `(organization_id, note_id)` refuses a second copy. If the id already exists for the same author and athlete, the server returns that stored note and writes no second note or audit row. If it exists for a different author or athlete, the server refuses with a validation error and reveals nothing. Absent `client_note_id`: the server makes its own id as today. The name enrichment after commit falls back to `STAFF_AUTHOR_NAME_FLOOR`, so a name lookup failure cannot fail a saved note.
- Panel: the id is kept across retries of the same draft and renewed after success or when the text changes. On a network failure or a 5xx, the panel re-reads the list before saying anything: if the id is there it counts as saved. If the re-read fails it says "Could not confirm whether this was saved. Check again; pressing Add note again will not make a second copy." It says "NOT SAVED ... Nothing changed" only for a refusal the server clearly answered (4xx).

## Unchanged
Who reads and writes capacity notes (roles, `assertNoteAccess`, `requireRole`), the audit row meaning, no new warnings, no AI.

## File allowlist
`athleteCapacityNotes.ts`, `app/api/pilot/coach/athlete-capacity-notes/route.ts`, `CapacityNotesPanel.tsx`, their tests (`athleteCapacityNotes.pg.test.ts`, `route.test.ts`, `CapacityNotesPanel.test.tsx`). No migration (the primary key already serves). This plan file is the only file in this PR.

## Named test (pass/fail) and negative control
`npx jest components/CapacityNotesPanel.test.tsx app/api/pilot/coach/athlete-capacity-notes/route.test.ts` (run from apps/web) plus the pg suite `athleteCapacityNotes.pg.test.ts` in CI (this sandbox has no Postgres server). Cases: 101+ notes reachable through "Show older"; same client id posted twice gives one row and one audit row; a name-lookup failure after commit still answers saved; the panel with a dropped reply re-reads and shows saved, not NOT SAVED. Negative control: the same cases run against origin/main source and must fail.

## Size
About 250 changed lines outside tests, one build PR (PR b). Collisions: none of the listed open lanes touch these files.

## Questions
None. Checked, not answered in: docs/current/OWNER_DECISIONS.md (capacity-note rulings OD-2026-10-08-002 and OD-2026-10-10-003 only set who reads and withdraws, not paging or duplicates), docs/current/CLOUD_LANE_RULES.md, this brief.
