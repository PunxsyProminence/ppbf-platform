# DRILLTEXT plan: strip copied generic drill text

Lane DRILLTEXT, step 1 (plan only). Measured on origin/main at 8e184db729425e71d958be322e6ec4025329e0b4, files `apps/web/seed-data/drill-library/*.csv`, by a `python -I` script over the csv module (OBSERVED).

Ruling this carries out: Jason 2026-12-03 "A" = strip it and leave blanks. Remove the copied generic text so each drill shows only what is specific to it; write no replacement text.

Rulings that bind (read in `docs/current/OWNER_DECISIONS.md`): OD-2026-09-29-005 R2 (a revision is a new version, the old one kept) and R3 (each drill carries its own stop rules; an injury stop applies to every drill; line 16362); OD-2026-11-12-001 (blank setup/steps load blank); OD-2026-10-06-026 (cue rule; cues are not touched here).

## 1. Rows and fields to change

Library file: 583 drills, none superseded.

| Change | File | Rows | Detail |
|---|---|---|---|
| A. Delete the five generic stop lines | `seed_drill_stop_rules.csv` | 595 rows deleted (1680 to 1085) | 119 drills x 5 lines, each on ordinals 1 to 5 of its drill, scope `universal`. Per line: chasing 119, failure pattern 119, coaching language 119, assistant coaches 119, fatigue 119 (a 120th copy of the fatigue line is a different case, see QUESTION 3). |
| B. Renumber what is left | same file | the remaining rows of those 119 drills (own rules were ordinals 6 and up) | ordinals become 1..n in order. `stop_rule_id` is left as is: a later version re-mints every child id from its own drill id (`datasets/drills.ts` :504-510), so the id of a v1 row is only used on a first load. |
| C. Rewrite `correction_path` | `seed_drill_library.csv` | 119 drills | Section 2. |
| D. Blank `common_errors` and `corrections` | same | 131 drills (DOC-123 coach planning grid, all `field_provenance` "PPBF owner-authored") | both fields hold exactly the shared text on all 131 (131/131/131 match). Cells become empty. |

Total: 595 deleted stop rows, 119 + 131 library rows touched (D and C overlap is possible; the script reports the union), 0 columns added.

D leaves the drills' `field_labels` entries for `common_errors` and `corrections` in place. A label on a blank field is already the state of 378 blank `common_errors` and 316 blank `corrections` cells on main (OBSERVED), and the label-on-blank rule is not a validation refusal (`contentLabels.ts`; build step proves it with a plan run in the test).

## 2. correction_path

Today each of the 119 drills' `correction_path` opens "1. Stop first:" and quotes every stop rule of the drill, one sentence each, ending "(stop rule N)." with N the ordinal. 576 drills carry such a reference; "Still not fixed" lines on other drills cite one rule too. The five generic lines are quoted on 120 paths (119 plus one, QUESTION 3).

Method (trim and renumber, no new words): parse each `Stop first:` / `Still not fixed:` line into its "<sentence> (stop rule N)." units; drop the units whose rule was deleted; renumber the survivors to the new ordinals; if a line has no unit left, drop the whole line and renumber the steps 1..n. A line that does not parse cleanly (3 odd forms: "(stop rule N: ...)" once, bare "stop rule N" twice) is listed by the script and fixed by hand, not guessed. The dry run on main parsed all 119 cleanly into 595 removed units, 0 unparsed, 56 "Stop first" lines emptied.

Precedent for a path with no stop line: 65 drills on main already open "1. Most likely break" with no stop rules.

Before and after (names from the file):

1. Touch to Reposition (9 stop units, 4 own plus the re-warm unit survive)
   - before: `1. Stop first: Stop when chasing replaces positioning (stop rule 1). ... Stop when assistant coaches cannot identify what the drill is for (stop rule 5). Stop when exits become late on consecutive reps (stop rule 6). Stop when the athlete is watching punches instead of leaving (stop rule 7). Stop when fatigue makes balance recovery unreliable (stop rule 8). Stop when the room starts treating the drill as volume chasing (stop rule 9). Re-warm before contact ... (stop rule 10).`
   - after: `1. Stop first: Stop when exits become late on consecutive reps (stop rule 1). Stop when the athlete is watching punches instead of leaving (stop rule 2). Stop when fatigue makes balance recovery unreliable (stop rule 3). Stop when the room starts treating the drill as volume chasing (stop rule 4). Re-warm before contact ... (stop rule 5).` Steps 2 to 5 unchanged.
2. Three and Out: five generic units removed, three own units renumbered 1 to 3, re-warm unit becomes stop rule 4.
3. Base Find and Freeze (no own rule survives): before `1. Stop first: ...(stop rule 1) ... (stop rule 5).` / `2. Most likely break: ...` / `3. Fix: use the cue "Split the floor 50/50 between your feet".` / `4. Easier: ...` / `5. When the coach sees ...`; after: the Stop first line is gone and the rest becomes steps 1 to 4: `1. Most likely break: ...` `2. Fix: ...` `3. Easier: ...` `4. When the coach sees the Move on when points at level A on 3 in a row ...`.

Existing guard that this must keep passing (OBSERVED, `apps/web/src/server/pilot/r7DrillExitCorrection.test.ts:218-248`): lines numbered 1..n, each ending in a full stop, every cited rule exists, every own rule is cited on line 1 for contact drills, last line fixed. The 56 emptied drills are all `contact_level none`, so the "opens with Stop first" rule (:227) does not bind them. Expected to pass unchanged; the build step runs it. It is a file outside the allowlist (QUESTION 5) only if it needs a change.

`field_labels.correction_path` (AI draft, lane R7, status INFERRED, source "this drill's own ... stop rules") is kept as is: the path is still the same AI draft, minus lines. No owner-written `correction_path` is among the 119 (checked against the 8 owner hashes in the R7 test).

## 3. Drills left with no stop rule of their own

56 drills end with zero rows in `seed_drill_stop_rules.csv`, all `contact_level none` (31 boxing, 25 conditioning discipline):

Base Find and Freeze; Line Walk to Base; Recovery Step Reset; Seated and Supported Base; Supported Base Under Reach; Weight Shift Metronome; Transfer Into Empty Space; Loaded Transfer Hold; Guard Set and Hold; Guard Through Fatigue; Chin Behind Shoulder; Guard Recovery After Extension; Step-Drag Ladder; Step-Drag on Call; Lateral Box; Pivot to Marker; Two-Marker Angle Chain; In and Out on the Line; Footwork Under Accumulated Fatigue; Jab Return Under Count; Shadow With an Imagined Opponent; Sparring Debrief; Between-Round Reset; Instruction Under Fatigue; Film Study - Single Question; Self-Film Comparison; Self-Assessment Against Criterion; Pre-Session Intention; Imagery Rehearsal; Read the Stance; Wrap Under Supervision; General Movement Warm-Up; Shoulder Preparation; Hip and Ankle Preparation; Neck Preparation; Cervical Endurance Hold; Thoracic Rotation; Cool-Down Walk and Breathe; Post-Session Mobility; Interval Work - Round Structure; Continuous Aerobic Base; Repeat Effort Capacity; Skipping - Continuous; Skipping - Varied; Bodyweight Lower Push; Bodyweight Upper Push; Horizontal Pull; Hinge Pattern; Single-Leg Stability; Rotational Medicine Ball Throw; Countermovement Jump; Anti-Rotation Hold; Loaded Carry; Support-Assisted Footwork; Non-Contact Boxing Circuit; Technique-Only Fitness Session.

Counting the shared re-warm line as not drill-specific would add up to 63 more drills with no specific rule; that line is out of scope and stays.

The other 63 drills (the 119 minus 56) keep 1 to 5 own rules (58 keep one, 4 keep four, 1 keeps five).

## 4. Two blockers the data change alone cannot clear

### BLOCKER 1: the loader cannot load "no stop rules" (OBSERVED)

`datasets/drills.ts` :411-421: a child file replaces a drill's rows only when it has at least one row for the drill; with none, `effective.children` takes `database?.children` (the stored rows). The file header says the same (:57-58, "a drill with no rows there keeps what it has"; `canonical.ts` :169-181). For the 56 drills above the CSV will have zero stop rows, so the new version v(n+1), written because correction_path changed, would COPY the five generic rules from v(n) in the database, and the strip would silently not happen for them while their `correction_path` no longer mentions them. The other 63 are replaced correctly.

Options (put to App Overwatch, QUESTION 1):
- A (recommended): a small loader change so a drill can say "this child file is empty on purpose", for example an optional root column naming child files to replace even with no rows (`specs/drills.ts`, `datasets/drills.ts`, `canonical.ts`, with tests; estimate under 100 changed lines excluding tests and data). Outside the allowlist.
- B: do the 63 now and hold the 56 until the loader change lands as its own item. Nothing is half-applied wrongly: the 56 keep their current text and paths in the CSV unchanged.
- C: no loader change; accept that the 56 keep the generic rules in the database. This does not meet Jason's "A".

### BLOCKER 2: a drill with no own stop rule cannot be adopted (OBSERVED)

`apps/web/src/lib/drillAdoptionReadiness.ts:107`: `if (drill.stop_rules.length === 0) missing.push('It has no stop rules.')`. Its comment (:93-100) says the legacy rows are "what keeps today's 119 seeded drills adoptable"; `contentImport/warnings.ts` :151-168 judges the import the same way (a warning, not a refusal). So after A to D and BLOCKER 1's fix, the 56 drills above would be current versions no gym can newly adopt ("only a current reference version may be newly adopted", :73) until a coach writes a stop rule. Gyms that already adopted a version keep it pinned (`datasets/drills.ts` :31-36). This is a product call, not mine: QUESTION 2.

## 5. Validators and import specs accept the blanks (OBSERVED, file:line)

- `common_errors` and `corrections` are plain `text(...)` with no `required` (`specs/drills.ts` :61-62); 378 and 316 cells are already blank on main.
- A drill with zero stop rows is valid: `stopRules` is a child file with `required` only on its own columns (:128-152); an empty child is legal. Adoption readiness is a warning at import (`warnings.ts` :151-168, `adoptionGaps`).
- `ordinal` is `integer(..., { bound: 'positive' })` (`specs/drills.ts` :143); renumbering 1..n stays valid, and (drill_id, ordinal) stays unique.
- Plain build-step proof: run `validate` on the edited package in the test and expect no blocking finding.

## 6. What a load does (OBSERVED, `datasets/drills.ts` header :22-60, :488-501)

- Changed drill: current head gets `superseded_at` and stays active; v(n+1) is written with every child re-minted; the old version keeps its own children and rows (R2, nothing lost, nothing overwritten in place). All 119 + 131 drills change, so all become v(n+1) (a drill in both sets becomes one new version).
- Held drill (a coach edited the current version in the app, `inAppEdits.ts`): nothing is written for it, the plan says why, the rest applies. Its generic text stays until the coach changes it in the app; it is held again on every later plan. No override. How many drills are held cannot be read from the repo: UNVERIFIED until a dry-run plan on an environment. Overwatch's seed workflow prints it.
- `pilot.drills` (a gym's adopted pin) is never touched (:62-64).
- Load runs only through `.github/workflows/seed-reference-data.yml` by Overwatch on Jason's word. This lane does not run it.

## 7. Out of scope: counts only, nothing changed

- "Re-warm before contact or maximal effort..." stop line: 63 rows, 63 drills.
- "Stop the round when contact rises above the level the coach set for this drill.": 63 rows (noted, not in the ask).
- `target_behavior`: 8 shared values, 131 drills (largest 17). `purpose`: 6 values, 20 drills. `standard_setup`: 25 values, 120 drills. `what_good_looks_like`: 9 values, 76 drills (largest 29). `what_bad_looks_like`: 6 values, 64 drills (largest 29). `equipment_needed`: 19 values, 107 drills. `exit_condition`: 2 values, 5 drills. `execution`, `transfer`, `correction_path`: no repeats.
- Other repeated stop lines beyond the five and the re-warm line: 48 lines, 259 rows.
- The universal injury stop rule: not written. It lives in `pilot.universal_stop_rules`, loader `contentImport/datasets/universalStopRules.ts`, no committed file; Jason writes the wording.

## 8. Migrations

MIGRATIONS: NONE. Data files and tests only. If BLOCKER 1 option A is chosen it is still code, not SQL (the children tables and columns do not change); if a root-column marker needed a SQL change it would be reported first.

## 9. Build-step rules (for the later step)

- Edit the data with a script that reads and writes BYTES. The two files round-trip byte-exact through `csv` with `lineterminator='\n'` (checked now: library 6089539 bytes sha256[:16] 23b26cf1226359fb; stop rules 306598 bytes d86ecc2df838a869; no BOM, LF only). Print a before and after byte-hash for every file written and the row-count diff; check nothing else changed (all untouched cells identical, all other child files byte-identical).
- Add a test under `apps/web/src/server/pilot/contentImport*` that reads the committed CSVs and fails if (a) any current drill still has any of the five lines, (b) the shared DOC-123 `common_errors` or `corrections` text remains, (c) any `correction_path` quotes a removed line or cites a `stop rule N` that is not an ordinal of that drill, (d) a drill's ordinals are not 1..n. A negative control: the test must fail on main's data.
- Run the content-import tests locally (`contentImportValidate`, `contentImportPrepare`, `contentImportLabels`, `r7DrillExitCorrection`, `drillAdoptionReadiness`; the `.pg.test.ts` suites rely on CI, one per jest process). If node_modules is needed, junction it from `C:/Dev_WORKTREES/rpunch/node_modules` with `cmd //c mklink /J`, remove it with `cmd //c rmdir <link>` (no /s) before deleting the worktree.
- Size: data rows excluded, the build is the test (about 80 lines) plus the script kept in scratch; well under 400.
- Never merge, deploy, seed, apply migrations, or touch staging or production; never use `apps/web/.env.local`.

## 10. Scope addition: the universal injury stop rule (Overwatch, Jason 2026-12-03 "Yes")

Wording, exactly as approved: "Stop the drill for any injury." Written verbatim, nothing added.

File: `apps/web/seed-data/drill-library/seed_universal_stop_rules.csv` (new; name fixed by `specs/universalStopRules.ts` :34; add to the allowlist). Header from the spec (:37-47): `organization_id,universal_rule_id,ordinal,condition_text,rule_kind,applies_to_contact_levels`. One row: organization_id the same `{{PPBF_ORG_ID}}` placeholder the drill files use; universal_rule_id minted by the repo's own `content:prepare` / `MINT.universalRule` (`ust_` + hash of the text, `ids.ts` :158), never typed by hand; ordinal 1; condition_text the sentence above; rule_kind `safety` (a listed `stop_rule_kind`, `vocabularies.ts` :90); applies_to_contact_levels blank, which the spec says means every drill (:48-49).

How it loads (OBSERVED, `datasets/universalStopRules.ts` :18-37): dataset name `universal-stop-rules`, into `pilot.universal_stop_rules`. Versioned like drills (R2): new rule inserted as v1; a later changed wording becomes v(n+1) and supersedes the old, which is kept; unchanged is skipped; a rule the file does not name is left alone. `all` loads it in the same transaction as the drills.

Does a drill screen show it on every drill? Code says yes (OBSERVED, not seen running): `drillLibraryV3.ts` :274 reads the rules with `applies_to_contact_levels is null` for every drill detail, and `components/drills/drillDetailView.ts` :55-62 and :174, :215 shows them after the drill's own rules, marked as universal. It does NOT count toward adoption readiness (`drillAdoptionReadiness.ts` :93-100), so the 56 drills of section 4 stay not adoptable on this rule alone. Whether it appears in the athlete instruction view is UNVERIFIED (a test, `assignmentDrillInstruction.test.ts` :219-222, shows the shape carries an origin marker).

CONSEQUENCES, outside the allowlist, QUESTION 5:
- `.github/workflows/seed-reference-data.yml`: `seedWorkflowContract.test.ts` :97-103 fails the day a universal-stop-rules file is committed until `universal-stop-rules` is added to the workflow's dataset choices (workflow comment :69-72 says the same). Adding a choice touches a release workflow file; recommended: yes, one added option line, as its own change if Overwatch prefers.
- The table `pilot.universal_stop_rules` must exist in the target (content-import migration :164-222); this lane cannot see staging or production, UNVERIFIED. MIGRATIONS stays NONE for this PR; if it is missing in an environment the dry-run plan says so.
- Test: the build adds a check that the file has exactly this one row with exactly this text, `safety`, blank contact levels, and validates with no blocking finding.
- This does not unblock BLOCKER 2: one injury line for every drill is stored once and is not counted as a drill's own rule.

QUESTION FOR App Overwatch 5: may the build add the `universal-stop-rules` choice to `.github/workflows/seed-reference-data.yml` (and nothing else in that file)?
Official: A yes, one option line (recommended; required for CI to stay green once the file lands); B hold the CSV until Overwatch makes that change itself.
Plain: committing the injury rule file makes one existing check fail unless the seed workflow's menu also lists it. It is a one-line change in a release workflow file, so I ask.

## Questions for App Overwatch

QUESTION FOR App Overwatch 1: how to load zero stop rules for the 56 drills (BLOCKER 1).
Official: A small loader change, recommended; B build the 63 now and hold the 56; C leave them (does not meet "A").
Plain: today the importer cannot be told "this drill has no stop rules"; it keeps the old ones. To really strip those 56 drills we change the importer a little first. Or we do the other 63 now and the 56 later.

QUESTION FOR App Overwatch 2: 56 drills with no stop rule become not adoptable (BLOCKER 2).
Official: A accept (recommended, consistent with "leave blanks"; coaches add rules); B relax the readiness rule for non-contact drills (product change, outside this lane); C keep one placeholder rule (not allowed, writes text).
Plain: the app refuses to let a gym start using a drill with no stop rule. After the strip, 56 mostly non-contact drills (warm-ups, mobility, strength, film) will show "It has no stop rules" until a coach writes one. Gyms already using a version keep it.

QUESTION FOR App Overwatch 3: the 120th copy of the fatigue line is on "Technical quality at elevated tempo through extended rapid sequences" at ordinal 2, scope `drill_specific`.
Official: A keep it (it is marked drill-specific; recommended, "keep every drill-specific stop rule"); B delete it (same sentence as the generic one).
Plain: one drill has the same generic fatigue sentence but filed as its own rule. I keep it unless you say remove it.

QUESTION FOR App Overwatch 4: loader change and any R7 test change are outside the file allowlist.
Official: may the build edit `specs/drills.ts`, `datasets/drills.ts`, `canonical.ts` (BLOCKER 1 A) and, only if needed, `r7DrillExitCorrection.test.ts`? Recommended yes, as a second PR after the data PR, so the data PR stays data.
Plain: the rule file and importer are outside what I was allowed to edit, so I ask.

Checked, not answered in: OWNER_DECISIONS (R3 line 16362, OD-2026-11-12-001, OD-2026-10-06-026), `drillAdoptionReadiness.ts` comments, loader header.

CONTROL CHECK: Jason 2026-12-03 "A".
