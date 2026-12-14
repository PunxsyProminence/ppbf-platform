# RESULT-1 PR a plan: Correct result opens with the stored result (24D-F9 = 12E-F3)

Read-only plan. Nothing is built before "OVERWATCH: GO". Main checked: a69b544.

## Finding, confirmed at origin/main (OBSERVED)
- `apps/web/app/operations/external-competition/page.tsx:76` `EMPTY_RESULT_FORM = { result: 'won', lesson_note: '' }`.
- `page.tsx:498-502` the "Correct result" / "Record result" button runs `setResultForm(EMPTY_RESULT_FORM)`, so Correct result opens at Won with an empty lesson.
- `page.tsx:291-295` Record PATCHes `{ entry_id, result, lesson_note }` from that form; so fixing only the lesson on a lost entry sends `won`.
- Still open: not fixed on main. The stored `result` and `lesson_note` are already on every `EntryRow` (`page.tsx:31-37`) from the entries GET, so no route read is needed.

## Fix
- Correct result (entry has a stored result): open the form filled from that row, result and lesson. Changing one field keeps the other; the PATCH body is unchanged in shape.
- Record result (no stored result): unchanged (Won default, empty lesson).
- If the stored result is not one of the four known values, the form says "The stored result could not be read, so it can't be corrected here." with no selection and Record disabled; it does not fall back to Won.
- The WRONGREC-1 rule stays: the form is filled per entry on click and Cancel/save empties it, so nothing carries to another athlete's entry.
- Not changed: roles and gates, the route, the audit row (`record_result`), warnings, AI.

## Allowlist and size
- `apps/web/app/operations/external-competition/page.tsx` (Correct result hunk only), `page.test.tsx`, this plan file.
- Route: none (its GET already returns result and lesson). Size: about 30 lines outside tests.
- Held by others: PICKERS-1 PR b later edits this page's picker read; I touch only the result-form hunk and merge origin/main in before READY.

## Test (named, pass/fail)
`npx jest apps/web/app/operations/external-competition/page.test.tsx -t "Correct result"`: a lost entry with a lesson opens as Lost with that lesson; editing only the lesson PATCHes `lost` plus the new lesson; editing only the result keeps the lesson; an unknown stored result shows the message, no Won, Record disabled; the form of one entry does not carry to another. Negative control: the same cases are run against origin/main's page.tsx and must fail.

## Questions
None. Checked, not answered in: OWNER_DECISIONS.md (nothing on result-form defaults; OD-2026-10-09-001 only covers the entry's visibility).
