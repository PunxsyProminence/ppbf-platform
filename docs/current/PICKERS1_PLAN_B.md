# PICKERS-1 plan (PR b): the athlete pickers on the external-competition and wrestling-league pages (12E-F9)

Lane PICKERS-1. PR a (coach cards and floor groups) merged as bebc9dce. OVERWATCH: GO for option A (PR #2630 comment): this PR builds the wrestling-league page only; the external-competition hunk waits for #2610 and ships here if it has merged by READY, else as PR c. Line numbers at origin/main bebc9dce.

Checked, not answered in: docs/current/OWNER_DECISIONS.md (no ruling on a failed picker read, searched in PR a), docs/current/CLOUD_LANE_RULES.md, PR #2608 comments, PR #2610 body and comments.

## Finding confirmed at origin/main (OBSERVED)

12E-F9, "Athlete picker failures silent; empty picker, no retry": still open on both pages, unchanged since PR a.
- `apps/web/app/operations/external-competition/page.tsx:166-185`: the athlete read does `if (!response.ok) return;` (`:177`) and has a silent `catch` (`:182`, "the picker degrades to empty"); the "Enter athlete" select is at `:585`.
- `apps/web/app/operations/wrestling-league/page.tsx:177-196`: the same (`:188`, `:193`); the roster picker select (`Choose an athlete`) is at `:565`, listing `pickableAthletes` (athletes not already on the season roster, `:363`).

## Fix (same pattern as PR a)

Each page: the athlete read becomes `loadAthletes(signal?)`, newest-read-wins, setting `athletesUnreadable` on a non-ok answer or a throw and clearing it on success. Where the picker is: "The athlete list could not be read." with a "Try again" button (re-reads only that list). The add button stays disabled as now (no athlete chosen), and the line beside it says why. Who is listed is unchanged (external competition: the list as the server sends it; wrestling: the same list minus athletes already on the roster). The old comment ("a refused list simply sees no options; the POST is the real gate") is replaced. Nothing else on either page changes; every POST, role gate and reader stays.

No role, gate, reader, consent rule, audit row, migration or AI. No new warning beyond "could not be read".

## Files and collision

Allowlist: `apps/web/app/operations/external-competition/page.tsx`, `apps/web/app/operations/wrestling-league/page.tsx` (athlete read and picker only), their two `page.test.tsx`, this plan doc.

**Overlap: open draft PR #2610 (RESULT-1 PR a) edits `external-competition/page.tsx` and its test** (hunks at about `:75-85` and `:497-560`, the result form). My hunks are the athlete-read effect (`:166-185`) and the picker (`:585`): different hunks, same file. Nothing is pushed to that file until Overwatch answers.

QUESTION FOR App Overwatch: may PR b touch `external-competition/page.tsx` by hunk while #2610 is open?
- A (recommended): split. Build the wrestling-league page now (no overlap), and the external-competition hunk as soon as #2610 merges (new branch from origin/main, no conflict).
- B: build both now, touching only the athlete-read and picker hunks, and merge origin/main in before READY (the hunk rule your brief gives for AthleteWorkspace and CoachWorkspace).
- C: hold the whole of PR b until #2610 merges.
Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md (collisions: "any shared file: do not push; post the overlap and wait"), PR #2608 and #2610 comments.

## Named test and negative control

`cd apps/web && npx jest --runInBand app/operations/external-competition/page.test.tsx app/operations/wrestling-league/page.test.tsx`. New cases per page: a refused read and a thrown read show "could not be read"; Try again fills the picker and drops the line; the add button sends nothing; a readable list claims no failure; an older read never lands over a newer one; wrestling still excludes already-rostered athletes. Negative control: the same new cases against origin/main's two page sources must fail. eslint and tsc on the changed files.

## Size

About 70 changed lines outside tests across both pages (PR a's pattern was 160 for two pages with more states). Under 400.

## Reviewers (before READY)

Two fresh-context subagents: (1) fix against the finding and edge cases (abort, retry race, picker after an add); (2) no role, gate, reader, consent rule or audit row changed meaning, across roles and organizations.
