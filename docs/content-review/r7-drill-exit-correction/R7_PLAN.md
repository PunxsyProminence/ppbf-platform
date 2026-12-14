# R7 plan (R7-0): "Move on when" and "If it breaks", AI drafts and screen labels

STATUS: WAITING-FOR-OVERWATCH (docs only; nothing is built until "OVERWATCH: GO")

Lane R7, plan PR. Inputs: `docs/research/claude-science/2026-11-28-drill-exit-conditions-and-correction-paths.md` (the finding; section 3.7 is the drafting template) read with `2026-11-29-r7-drill-exit-correction-errata.md`; `apps/web/seed-data/drill-library/seed_drill_library.csv`; `docs/current/CLOUD_LANE_RULES.md`. Rulings applied, not re-asked: OD-2026-11-29-002 (R7 Q1-Q5), OD-2026-11-15-011, OD-2026-11-28-011 item 2, OD-2026-11-19-012, OD-2026-11-28-001. Labels: OBSERVED (read or run here), INFERRED, UNVERIFIED.

R7 is not a W4 item, so there is no `W4_SIZING.md` section to re-read (checked: `docs/content-review/w4-sizing/` has none). The finding and the errata stand in its place.

## 1. What the work is

- OBSERVED (script over the CSV on main `a23f21e`): 583 drills, all version 1. 566 have no `exit_condition`, 576 no `correction_path`; 578 have at least one empty; 5 have both. The 19 owner-written drills hold the 17 exit-condition and 7 correction-path values already there (the finding's 3.1; pinned today by `apps/web/scripts/backbone-export-drill-library.test.ts:373-394`).
- Cells to draft: 566 + 576 = 1,142.
- The errata's counts reproduce exactly. Contact = `contact_level` conditioned, controlled_sparring or open_sparring (92). Youth = `stage_keys` has Y1-Y5, or `content_class` says "youth" (95). Union 166. Of the 166: 160 have no exit condition, 159 no correction path, 161 lack at least one. The 22 warm-up, cool-down and mobility drills (`category`) all have both cells empty. FT1-linked (`stage_keys` contains FT1): 157, all lacking both.

## 2. Groups and PR order

Each drill goes in exactly one PR, taken in this order: FT1-linked, then contact or youth, then the rest.

| PR | Drills | Cells | No label row today |
|---|---|---:|---:|
| R7-1 | none (two screen labels, code) | 0 | n/a |
| R7-2 | 157 FT1-linked (131 FT1-only, 26 FT1 plus other stages); 18 of them are also contact or youth; 10 are conditioning | 314 | 0 |
| R7-3 | 143 contact or youth, not FT1-linked, with an empty cell (148 minus 5 already complete); 3 of them are warm-up/cool-down/mobility | 283 | 15 |
| R7-4 | 139 of the other 278: boxing, in CSV row order | 275 | part of the 100 |
| R7-5 | the last 139: the remaining 50 boxing, then all 89 conditioning; 19 are warm-up/cool-down/mobility | 270 | rest of the 100 |

R7-2 to R7-5 total 578 drills, 1,142 cells. Of the 22 Q3 drills, 19 fall in R7-5 and 3 in R7-3 (OBSERVED); all 22 get the "done when" rule wherever they fall.

The brief's "160 with no exit condition" includes the 18 that are also FT1-linked, so R7-3 is 143 drills, not 160 (OBSERVED: FT1-linked and contact-or-youth = 18). A count difference, not a scope change; see Q3.

## 3. How drafts are made (the FT1d / L2b path)

OBSERVED in `ACTIVE_WORK.md` rows 170 (FT1d-1) and 173 (L2b) and `lane2DrillDrafts.test.ts`: the earlier lanes edited the drill CSV rows in place, labelled every drafted field in `field_labels` with a `draft` marker and status INFERRED (with the sources it was built from) or UNVERIFIED (none), added no approval source, wrote review sheets under `docs/content-review/`, passed each sheet through two adversarial AI reviewers, and pinned it in a test that reads only the committed CSVs. R7 does the same.

Per drill, a drafting subagent (Sonnet, medium effort) reads that drill's own text only: `name`, `purpose`, `target_behavior`, `what_good_looks_like`, `what_bad_looks_like`, `common_errors`, `corrections`, `contact_level`, `difficulty`, and its rows in `seed_drill_cues.csv`, `seed_drill_scale_levels.csv`, `seed_drill_stop_rules.csv`. It writes only the empty cell(s). Template, from the finding's 3.7 and the rulings:

- **Move on when** (`exit_condition`): one or two things the coach can see, taken from the drill's good list; a suggested count or time; at level B, at the set pace and contact, without prompts; on two separate sessions; what it unlocks (level C, a named next drill, or keep as maintenance). It ends with a plain sentence that the count is the coach's to change (Q5 A). It never unlocks more contact, a round count or dose, or an age or calendar gate (3.7 point 6; the brief: "Keep both").
- **If it breaks** (`correction_path`): the one most likely root error; step 1 one short fix using the drill's own cue or correction; step 2 make it easier (level A, or the constraint that removes the error); step 3 stop and reset, naming the drill's own stop rule; the way back to level B. For a contact drill (contact above none or light_technical, or a youth sparring drill) the first line is the stop: contact above the set level, a hard head shot or lost control stops the round before any correction (3.7 point 6).
- **The 22 warm-up, cool-down and mobility drills** (Q3 A): `exit_condition` opens "Done when:" with the readiness signs that end the block; `correction_path` is a short fix (what to ease, when to stop and tell the coach).
- **Owner-written values stay as written.** Where a drill has one cell written and one empty, only the empty one is drafted and the written cell's label is not touched. A non-empty cell is never changed.
- A drill with too little own text for a field: the draft says only what the drill supports and its label is UNVERIFIED with no sources. Nothing comes from outside the drill and the finding's template. No boxing study sets these counts (finding section 1 and 3.3; errata 3.1 flags 7 and 8), so they are suggestions.
- Text with steps is one item per line, as the screen's `listItemsOrNotWritten` expects (OBSERVED, `DrillDetail.tsx:110-111`).

## 4. Versioning

OBSERVED (`contentImport/specs/drills.ts:47-49`, `describe.ts:229-235`): a changed drill becomes the next version at load, the old version stays live for gyms that adopted it, an unchanged drill is skipped. So the CSV rows are edited in place and keep `version` 1, as FT1d and L2b did; the importer makes version 2. The R7 PRs change the CSV only. Loading to staging and production is App Overwatch's step after merge. The exporter (`backbone-export-drill-library.mjs`) refuses to put the frozen blanks back over these cells without `--allow-overwrite`, as it does for the earlier drafts. After loading, 578 drills have a new version; a gym on an older version keeps "Not written yet" until it moves; templates pinned to an older version are read as the lineage's newest by FT1-H (`ACTIVE_WORK.md` row 170).

No migration (checked: no new column, table or vocabulary; `exit_condition` and `correction_path` are already in `DRILL_MARKED_FIELDS`, `drillLibraryV3.ts:209-214`). UNVERIFIED: that a label-only add on a drill with no label row loads cleanly; the build PRs read `contentImportDrills.pg.test.ts` and `contentLabels.pg.test.ts`, and CI runs any database suite. I do not touch any database.

## 5. How drafts are marked

The mark data is `field_labels` JSON in the CSV row, one entry per drafted field, same shape as L2b:

```json
"exit_condition": {"draft": "AI draft, lane R7, 2026-11-30 (OD-2026-11-29-002 R7 Q1; OD-2026-11-15-011)", "sources": ["<the drill's source_ref doc ids>", "R7 finding 2026-11-28, section 3.7 (sha256[:16] d4100cd3659a4fa5)"], "status": "INFERRED"}
```

`correction_path` likewise. A field without enough own text gets `"status": "UNVERIFIED"` and `"sources": []`. No "Jason <date> (OD-...)" approval source is added to a draft (OW25-16 A; `lane2DrillDrafts.test.ts` enforces the same). On screen (OBSERVED, `DrillDetail.tsx:113-134`, `drillLibraryV3.ts:176-198`): a `draft` key reads as true, so coaches and admins see the AI-draft mark and the "Looks right" press beside the field (Q2 A); the athlete and parent view carries no coach data and shows the text with no AI-draft line. A coach's in-app edit writes a non-draft label and the mark goes (existing behaviour, `drillLibraryEdit.ts`).

Consequence to name (kernel rule 3): 115 drills have no label row, and a coach sees one "not checked" note under the header for each. A drill that gets a label row for just these two fields becomes "labelled", and a coach then sees "(not checked)" beside each of its other fields instead of the one note. OBSERVED precedent: lane HW gave `drl_e7587c167c1ebd` a label for `cues` alone. Staff only; athletes unaffected. See Q2.

## 6. Reviews

Two adversarial AI reviewers (fresh-context subagents, given the brief and the sheet, not my conclusions) pass each sheet (OD-2026-11-15-011); verdicts go in the PR; a miss is fixed in the CSV and the sheet and re-passed. Per drill they check: nothing in "Move on when" unlocks contact, a round count, a dose, an age or a calendar; the count is stated as the coach's to change; the text comes from the drill's own fields and adds nothing the drill does not hold; contact drills' paths stop first; owner text untouched; the label is right. Models: Sonnet drafts everywhere; reviewers on Sonnet for R7-2, R7-4 and R7-5; Opus for R7-3, as the brief says. My addition, for Overwatch to strike (Q3): the Opus reviewers also read the 18 contact-or-youth drills inside R7-2. The risk the finding names (an unchecked "move on" line on a youth sparring drill reading as permission to step up) is what they weigh most.

Review sheets: `docs/content-review/r7-drill-exit-correction/<pr>.md`, flags first, one block per drill: id, name, contact level, drafted text, label status, reviewer verdicts. Same layout as `docs/content-review/lane2-drills/`.

## 7. PR split, files, size

The cap is about 400 changed lines outside tests and seed data rows. Review sheets are prose, one block per drill, and run long (Q1).

| PR | Files | Code lines | Tests |
|---|---|---:|---|
| R7-1 | `apps/web/components/drills/DrillDetail.tsx` (headings at 259 and 288; `FIELD_LABEL` at 364); `apps/web/components/drills/DrillEditForm.tsx` (36, 38) | about 6 | `DrillDetail.notWritten.test.tsx`, `DrillDetail.draftMarks.test.tsx`, `DrillEditForm.test.tsx` (the labels they find by text) |
| R7-2 | `seed_drill_library.csv` (157 rows); `docs/content-review/r7-drill-exit-correction/r7-2.md` | 0 | new `apps/web/src/server/pilot/r7DrillExitCorrection.test.ts`; `apps/web/scripts/backbone-export-drill-library.test.ts` (NW-b block) |
| R7-3 | `seed_drill_library.csv` (143 rows); `.../r7-3.md` | 0 | the new test, extended |
| R7-4 | `seed_drill_library.csv` (139 rows); `.../r7-4.md` | 0 | the new test, extended |
| R7-5 | `seed_drill_library.csv` (139 rows); `.../r7-5.md` | 0 | the new test, extended |

R7-1 renames: the heading "Exit condition" becomes "Move on when" and "Correction path" becomes "If it breaks" on the drill screen (coach and athlete), the coach edit form, and the "Looks right: <field>" line (it reads `FIELD_LABEL`). Stored names stay. Nothing is added, removed or gated (Q4 A). The other places that say "exit condition" or "correction path" are the content-import help text and spec descriptions (`contentImport/specs/drills.ts:63-64`, `describe.ts`), which name the stored columns and are not drill screens; I leave them. I search `e2e/` and the other trees for the old labels before pushing R7-1.

The new test `r7DrillExitCorrection.test.ts` (modelled on `lane2DrillDrafts.test.ts`; reads only the committed CSVs) pins, and grows by one group per PR: (1) the 19 owner-written cells byte-identical to main (hashes taken from main); (2) every drill in the merged groups has both cells non-empty; (3) every drafted cell has its label with the R7 `draft` marker and status INFERRED or UNVERIFIED, never OBSERVED or REPORTED, and no approval source; (4) no drafted "Move on when" matches a contact, round count, dose, age or calendar pattern, and each carries the coach-changes sentence; (5) for contact drills the correction path's first line is the stop; (6) the 22 Q3 drills open "Done when:"; (7) 583 rows, with contact levels and `requires_coach_authorization` unchanged. The NW-b block would fail on R7-2 (it expects exactly 19 filled drills, `backbone-export-drill-library.test.ts:379-394`); it changes to assert that the 19 owner drills keep their values and the row count stays 583, and the new test owns the rest. OBSERVED by reading; not yet run against a draft.

Before each push I run the test files that read the CSV (17 found by grep, among them `ft1DrillDrafts`, `lane2DrillDrafts`, `contentPackageContract`, `committedTemplateIssueSweep`, `contentImportValidate`) and `npm run typecheck`, `lint`, `test`. A pinned count that the data changes is fixed only inside the two test files named in Q1; any other test outside the allowlist goes to Overwatch as a question first.

## 8. Collisions (checked 2026-11-30)

Open PRs on the repo (read through the GitHub tool): one, an infra PR touching `infra/modules/container-app.bicep`. No file in this plan is in it. I re-check against every open PR before each push. `seed_drill_library.csv` is shared with any lane that adds or edits drills; if an open PR touches it I do not push and I post the overlap. No registration files are added (no route, no migration), and no `PG_SUITE_DEPENDENCIES` entry (no new shared file; the new test is a plain unit test).

## 9. Questions

**QUESTION FOR App Overwatch: Q1. The allowlist and size cap need additions, or the data PRs cannot pass CI.**
Official: (A, recommended) Add `apps/web/scripts/backbone-export-drill-library.test.ts` (the NW-b block only), the new `apps/web/src/server/pilot/r7DrillExitCorrection.test.ts`, and `docs/content-review/r7-drill-exit-correction/*.md` (review sheets) to the allowlist, and count the review sheets like seed data rows for the 400-line cap. (B) Keep the allowlist as written: R7-2 cannot land, because the NW-b test fails once any cell is drafted. (C) Review sheets stay out of the repo and go in PR comments.
Plain: An existing test says only 19 drills have these fields filled; the first drafted drill breaks it, so it needs a one-block edit. The review sheets are long (one block per drill); earlier lanes committed theirs.
Checked, not answered in: the brief, `CLOUD_LANE_RULES.md`, `OWNER_DECISIONS.md` (searched "review sheet", "allowlist", OD-2026-11-15-011), `ACTIVE_WORK.md` rows 170 and 173 (they committed sheets; no cap ruling).

**QUESTION FOR App Overwatch: Q2. Coaches will see "(not checked)" beside the other fields on drills that gain a label row.**
Official: (A, recommended) Accept it. The per-field mark can only be stored in `field_labels`, and that turns a drill "labelled". 115 drills have no label row, all in R7-3 to R7-5 (15 in R7-3, 100 in R7-4 and R7-5); R7-2 has none. Staff only, as lane HW did for one cue. (B) Also write UNVERIFIED labels for each of those drills' other filled fields so no "(not checked)" shows (more content, unsourced). (C) Drop the mark for unlabelled drills (breaks the per-field mark of OD-2026-11-19-012).
Plain: To mark the new text as an AI draft for coaches, those drills get a label record, and the coach's screen then says "not checked" next to their other fields. Athletes and parents are not affected.
Checked, not answered in: `OWNER_DECISIONS.md` OD-2026-11-19-012 and OD-2026-11-29-002 (R7 Q2); the finding's Q2; `DrillDetail.tsx:113-134`.

**QUESTION FOR App Overwatch: Q3. The 18 drills that are both FT1-linked and contact or youth.**
Official: (A, recommended) They stay in R7-2 (157 as in the brief); the Opus reviewers also read those 18 entries; R7-3 is 143 drills. (B) Move them to R7-3: R7-2 is 139 drills, R7-3 is 161, and Opus reads all of the contact or youth group.
Plain: Eighteen drills are on two of your lists. I can draft them with the FT1 batch and have the stricter reviewers read just those, or draft them with the contact batch.
Checked, not answered in: the brief; errata 3.1 flag 3; the finding's suggested order (INFERRED, "a scope call for Overwatch").

**QUESTION FOR App Overwatch: Q4. Branch name for the build PRs.**
Official: (A, recommended) This session may push only to `claude/sleepy-wright-x878vw`. Each build PR reuses that name, restarted from the latest main after the previous PR is merged; the plan PR is merged or closed on your GO first. (B) You name a branch per PR.
Plain: One branch name for all the PRs, one at a time, each starting fresh from main.
Checked, not answered in: the brief; `CLOUD_LANE_RULES.md`.

## 10. Not done, not claimed

- No draft written, no CSV row changed, no test run against a draft. Every count above is from a read-only script over the CSV on main.
- The importer's handling of a label-only add on drills with no label row is UNVERIFIED (section 4).
- No floor validation: drafts are text checks, and the counts are suggestions no boxing study sets (finding 3.3).
- Staging and production: not touched; no load run.

On acceptance, App Overwatch posts "OVERWATCH: GO R7-1" (or a wider scope); I post a STATUS line before each step.
