# DRILLCUE-1 PR a: plan (read-only, nothing built)

The opened drill instruction must show the card's cues. Scale level is PR b.

## Findings, checked at origin/main cc8384a (line numbers differ from the brief's c732825e)

- 26A-F2 CONFIRMED (OBSERVED). The card's cues are the operational drill row's `cues` (`progression.ts:116`, `:180` `d.cues as drill_cues`; `AthleteWorkspace.tsx:323`). A proposal adoption writes new cues to the new operational version and copies `reference_drill_id` forward unchanged (`drillVersioning.ts:896-913`). The opened instruction reads cues only from the reference's `pilot.drill_cues` rows (`drillLibraryV3.ts:1348-1358`, `assignmentDrillInstruction.ts:141-156`), so it shows the catalog's.
- 26E-F6 CONFIRMED (OBSERVED). A gym-written drill has no `reference_drill_id`, so the chain stops at `assignmentDrillInstruction.ts:124-126`: staff get `gym_written` (words only, `CoachInstructionPanel.tsx:43`), an athlete gets `unavailable` (`:147-149`). The card's cues never open.
- 26B-F4 / 26E-F7 CONFIRMED (OBSERVED). `DrillDetail` already takes `chosenScale` (`DrillDetail.tsx:76,87,305`) and `CoachInstructionPanel` passes it through (`:62`), but only `SessionScriptLiveDelivery.tsx:1446` supplies it. Athlete progression page `<DrillDetail>` at `:831` and coach cards `<CoachInstructionPanel>` at `:678`, `:882`, `:928` pass none. The issued level is the step's `scale_level` (workouts steps already on both pages: athlete `openedStep`, coach cards `:1740` shape).

## Split

- PR a (this one, cues): 26A-F2 and 26E-F6.
- PR b (scale, own plan and GO after a merges): 26B-F4 and 26E-F7.

## PR a fix

In `resolveAssignmentDrillInstruction` (after the operational row is read, the catalog pointer kept as is), when the operational drill's own `cues` has at least one non-blank entry, the instruction's cues are those, in their stored order, for both audiences (athlete projection and coach detail). No other field changes; stop rules, scale levels and the pointer stay the reference's. Reads only; no role, gate, reader or audit change.

26E-F6 needs a decision first, see the question. Until it is answered, PR a does the adopted-drill case (26A-F2) and leaves `gym_written` unchanged.

## QUESTION FOR App Overwatch: gym-written drill, what does opening show?

A gym-written drill has no instruction to open. Options:
1. (Recommended) Staff: `gym_written` also carries the gym's cues, `CoachInstructionPanel` lists them under the existing sentence. Athlete stays `unavailable` (the header of assignmentDrillInstruction.ts says an athlete is never told why there is nothing to open). The card already shows the cues, so the athlete loses nothing new.
2. Both audiences get an `available` view built from the gym's own row (name, cues): changes what an athlete is told about provenance and needs new view code outside the allowlist.
Checked, not answered in: OWNER_DECISIONS.md (drill, cue greps: OD-2026-12-03-019 is the cue wording, not this), CLOUD_LANE_RULES.md, assignmentDrillInstruction.ts header.

Second point, UNVERIFIED: "the gym's drill has its own cues" is read as `pilot.drills.cues` non-blank. `promoteReferenceDrill` (`drills.ts:306`) takes `cues` as a parameter, so whether adoption copies the catalog's cues in is decided by its callers; if it does, a copied set equals the catalog's and nothing differs. Plan: test both.

## Allowlist

`assignmentDrillInstruction.ts`, `assignmentDrillInstruction.test.ts`, `assignmentDrillInstruction.pg.test.ts`; option 1 adds `CoachInstructionPanel.tsx` and `drillInstructionRead.ts` (need Overwatch to add them). Not touched: `drillVersioning.ts`, `drillLibraryV3.ts`, `AthleteWorkspace.tsx` (the card is already right), both progression pages.

## Test and size

Named test: `assignmentDrillInstruction.test.ts` "opened instruction shows the operational drill's cues". Cases: refined drill with new cues (both audiences), blank or whitespace cues fall back to the catalog, order kept. Negative control: the same cases run against origin/main's source and must fail. Size: about 60 lines outside tests (about 110 with option 1).
