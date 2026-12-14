# ASSESSVER-1 PR a: plan (read-only, no code). Fixes 28A-F2 and 28A-F3 from outside review round 28.

MIGRATIONS: NONE

Checked, not answered in: docs/current/OWNER_DECISIONS.md (searched assess, protocol, version, import; no ruling covers built-in protocol ids or showing a protocol version), docs/current/CLOUD_LANE_RULES.md. No ruling blocks this work; no CONFLICT.

## Findings at origin/main 0c89e48 (line numbers re-checked; the brief's were at cc8384ac)

**28A-F2 CONFIRMED (OBSERVED).**
- `apps/web/src/server/pilot/contentImport/datasets/assessmentCatalog.ts`: plan marks an existing protocol id with different content `new_version` (about :278-284); apply sets the old version `active = false` and inserts the next (:318-334).
- `apps/web/src/server/pilot/assessmentResults.ts:90` `PROTOCOL_VERSION = 1`; `ensurePpbfAssessmentProtocols` (:192) inserts v1 with `on conflict do nothing`, then (:218-225) counts active rows at version 1 and throws if fewer than the built-ins.
- `apps/web/app/api/pilot/coach/assessments/route.ts:202` calls it before every jump/shuttle/timed/rating save. Nothing in the plan stops a file reusing a `ppbf-*` id (ids at `assessmentResults.ts:43-55`, `skillRubricProtocolId` :93).
- Result: an import of a changed built-in id retires v1, so every coach save throws.

**28A-F3 CONFIRMED (OBSERVED).**
- `assessmentResults.ts` `listAthleteAssessmentHistory` (~:559-564) selects no `protocol_version`; `AssessmentHistoryRow`/`AssessmentHistoryEntry`/`toEntry` (~:487-545) carry none. The column exists on `pilot.assessments` (inserts at :321, :457 write it).
- `apps/web/app/api/pilot/athlete/assessments/route.ts` `fromHistory` (:101-106) returns no version.
- `apps/web/app/coach/assessments/page.tsx` history list (~:728-738) shows date, value and note only.

Neither is already fixed.

## Fix

**F2 (importer refusal; no change to ensure).** In `assessmentCatalog.ts` plan, for each protocol row whose `protocol_id` is a built-in id, push a `bad_id` finding on that line: "'<id>' is one of the gym's built-in assessment protocols and cannot be imported; give your protocol a different protocol_id." The row then plans as `reject` through the existing reasons path, so nothing is written and the file is refused with a plain reason. Built-in ids come from a small exported pure helper `isBuiltInProtocolId(id)` placed in assessmentResults.ts (a one-line export of the existing `PPBF_PROTOCOL_IDS`; the import side takes it from there, no new module). Refuses even an identical row (never touches the built-ins). Existing orgs whose built-in is already retired are not repaired here (not reported; stated for Overwatch). Why not "accept newer active version": it would change what a result row's FK/version means for every save; refusal is the narrow option the brief names. `bad_id` reuses an existing finding code, so types.ts is untouched.

**F3 (version on history).** Add `a.protocol_version` to the history select; `protocol_version: number` on row, entry, and `toEntry`. Athlete route `OwnAssessmentResult` gains `protocol_version`. Both screens show "v2" beside the date only when that protocol (same `protocol_id`) appears in the loaded history under more than one version; a protocol with one version looks unchanged. Roles, readers, access checks and audit rows untouched; no new warning.

## Files (allowlist)
`src/server/pilot/contentImport/datasets/assessmentCatalog.ts`; `src/server/pilot/assessmentResults.ts` (export line plus version hunks only); `app/coach/assessments/page.tsx` (history hunk); `app/api/pilot/athlete/assessments/route.ts` (version field); the athlete screen that renders it only if the type needs a label (to be named; check `AthleteAssessmentResults.tsx` is held by REREAD-5 #2606, so if it must change I post QUESTION FOR App Overwatch first; otherwise the field is returned and the athlete screen change waits). Tests next to each.

## Split and size
- PR b: F2 refusal. About 40 lines outside tests. Can build now (assessmentCatalog.ts is not held; its one `assessmentResults.ts` line is an added export, to be merged after #2625).
- PR c: F3 history version. About 90 lines outside tests. Builds after #2625 merges (merge origin/main first; it edits `toEntry`, as does DATAFIX-1).

## Tests (one named pass/fail test per PR, with negative control against origin/main source)
- PR b: `src/server/pilot/contentImport/datasets/assessmentCatalog.builtinIds.test.ts`: cases for each built-in id (jump, shuttle, timed, `ppbf-skill-rating-*`) refused with the plain reason; a non-built-in id (for example the Backbone `PP-T01` style) not refused. Run with jest on that file.
- PR c: `app/coach/assessments/historyVersion.test.ts` (and athlete route test): version returned; label shown only when more than one version of a protocol is present. Run with jest.

## Questions
None open. One note for Overwatch: F3 "more than one version" is read as within the athlete's history on screen; say if you want org-wide instead.

Reviewers (two fresh-context subagents) and the declaration block come with each build PR.
