# Lane Y48-1 plan: 12 workouts and 48 plan days for the youth plan

Plan only. Nothing is built until a PR comment starting "OVERWATCH: GO".
Brief: section "Y48-1", `docs/lane-briefs/WAVE12_2026-12-15.md`, branch `overwatch/lane-briefs` at `9b2fceae`, with App Overwatch's two changes (a plan step; pushable pieces because of the usage limit).
Base: origin/main `cd02e535`. The brief read its facts at `706ca9b9`.

## The brief's facts, confirmed at main `cd02e535`

`git diff 706ca9b9 cd02e535` is empty for `apps/web/seed-data/`, `sessionScriptAuthoring.ts`, `startableTracks.ts`, `drillCueRule.ts`, `contentImport/specs/trainingTracks.ts` and `docs/current/OWNER_DECISIONS.md` (OBSERVED).

| Fact | At main | Label |
|---|---|---|
| Draft files at `f2d64e29`: rows 12 / 166 / 48, all five sha256 match the brief's table | yes | OBSERVED |
| `check48.py` at main: `workouts 12 steps 166 plan days 48 \| longest step note 719 \| longest coach notes 1494`, `FAILS 0`, exit 0 | yes | OBSERVED (run from a scratch folder) |
| Three main rows `wtp_43c793b8f90e77`, `wtp_ed57bea28de0f7`, `wtp_d861f584584788`: version 1, 14 steps each, names "— Weeks 1–4 / 5–8 / 9–12, Monday to Thursday" | yes | OBSERVED, `seed_workout_templates.csv:58,72,70` |
| Their `details`: `block_notes` (warmup 0–8, technical 8–20, conditioning 35–50) and `contact_structure: non_contact`; `requires_coach_authorization` false, `stage_keys` `Y1\|Y2`, `active` true | yes | OBSERVED |
| Draft blocks run 8 / 12 / 15 / 15 / 10 minutes on all 12; each workout adds to 60 | yes | OBSERVED |
| All 166 draft steps `contact_level` none; 28 drills used, all current, all `none`, none needing sign-off | yes | OBSERVED, `seed_drill_library.csv` |
| Only drill with no cue: `drl_7c236b9eb91129` "Strict 1-Minute Rest Intervals", discipline `conditioning`, step 11 of weeks 9–12 | yes | OBSERVED, `seed_drill_cues.csv` |
| Five block names already on main | yes | OBSERVED |
| `contactStructure` at `sessionScriptAuthoring.ts:154` | yes | OBSERVED |
| `carriesLoadOrTaper: false` for `trk_c517c15740fb41` | yes, line 35 | OBSERVED |
| PK-31 to PK-35 and Q-44 at `OWNER_DECISIONS.md:8344-8358` | yes | OBSERVED |
| Track has 48 rows: 16 per block, weeks 1–12, Monday to Thursday; drafts keep the three block ids of `seed_track_blocks.csv` and list no week/day twice | yes | OBSERVED |
| `specs/trainingTracks.ts` | the file is `apps/web/src/server/pilot/contentImport/specs/trainingTracks.ts` | OBSERVED (path correction only) |
| No load in the drafts: the only "weight" words (4) are body weight over the feet | yes | OBSERVED (word search) |

Nine new ids, by #2749's rule (`wtp_` + first 14 hex of sha256 of the name, `contentImport/ids.ts`; 159 of 159 committed lineage rows match it). None is already a template id or name:

| Draft | Id |
|---|---|
| NEW-y48-week-2 | wtp_81f0ab5581a3b3 |
| NEW-y48-week-3 | wtp_2b7c8ac59ea433 |
| NEW-y48-week-4 | wtp_8bfa845493a84f |
| NEW-y48-week-6 | wtp_f217d6d136229b |
| NEW-y48-week-7 | wtp_bc55dbbcbf167d |
| NEW-y48-week-8 | wtp_b94816e33f8881 |
| NEW-y48-week-10 | wtp_710a694c45709c |
| NEW-y48-week-11 | wtp_fa12736d4b250c |
| NEW-y48-week-12 | wtp_2c8a405f33ba20 |

The three rewrites keep their lineage ids; their names change, so they will no longer match the mint. Step 1 checks whether any test asserts id = mint(name) for every row; if one does, it gets the same exception #2749 used, or it goes here as a question.

Name lookups (step 1 shows this in full): the old names appear only in test comments; the ids appear in `startableTracks.ts`, `typedLinesContent.test.ts:48-50` (content hashes) and `backbone-export-youth-recreational.test.ts:544-546`. The one name match in `workoutTemplates.ts:930` is for drills, not workouts.

Collisions: none of the 14 open PRs touches any file below (checked file lists, 2026-12-16).

## Pieces (each ends at a pushable point; one STEP comment after each push)

The PR stays a draft with no READY line until piece 4 is done.

1. **The twelve workouts and the ids file, with their tests.** `seed_workout_templates.csv` (3 rows edited in place, 9 added), `seed_workout_template_items.csv` (42 old steps replaced by 166), `docs/content-review/y48/Y48_IDS.md`, new `src/server/pilot/y48Pages.test.ts` (no `NEW-` id reaches a seed file; each new id is the mint of its name; 60 minutes each; every step at its drill's contact level; `block_notes` and `contact_structure` exactly as on main; `requires_coach_authorization`, `stage_keys`, `active`; the draft mark and its reason text; old step details kept, new steps given none), and the pinned tests updated: `typedLinesContent.test.ts`, `backbone-export-youth-recreational.test.ts`. Old step `details` and source lines kept the way #2749 did (`details.replaced_steps`, OD-2026-11-17-002). `field_labels` `draft` key with the reason text in the brief; no `evidence` entry on the nine new pages beyond what #2749 gave its new pages.
2. **The 48 plan days and the under-18 check.** `seed_track_block_sessions.csv` (the track's 48 rows replaced from the map; `week` is the plan week, ordinals 1–16 per block; `week_in_block` and `note` not loaded), new `src/server/pilot/y48PlanDays.test.ts` (every day opens a current workout; no week lists a day twice; ordinals and days), and a test that pins `carriesLoadOrTaper: false` with the reason (no weights, all steps non-contact, check weeks lighter by cutting added work only). The track and block text stays as it is. `startableTracks.ts` is not edited.
3. **check48.py, the importer plan on a real Postgres, and the issue sweep.** `check48.py` at the branch head (last two lines and exit code in the PR); `content:plan` against a local Postgres 16 loaded to main's state, expecting 9 new workouts, 3 new versions, 1 new plan version, 0 rejected, all else unchanged, with `block_notes` and `contact_structure` read back for all twelve; a pg case that an athlete already started on the old version keeps their days and marks (`athletePlanProgress.pg.test.ts`, as #2749 did); `committedTemplateIssueSweep.test.ts` updated so each of the 12 can be issued, or the PR says what stops it.
4. **The review sheet and the second reviewer's read.** `docs/content-review/y48/Y48_REVIEW.md`: week 1 first (baseline movement assessment), then check weeks 4, 8, 12, then the rest; the draft sheet's "AI additions" and "Where this manual and the Long Road differ" carried over as written; the five polish notes; the open points. Two fresh-context reviewers who did not write it; the second reads weeks 1, 5 and 9 whole, each step against its drill's A, B and C text. Then the class-plan pictures, the declaration block and `READY-FOR-MERGE-CHECK`.

Allowlist: the files named above, all under `apps/web/seed-data/workout-templates/`, `apps/web/seed-data/training-tracks/seed_track_block_sessions.csv`, `apps/web/src/server/pilot/*.test.ts` named above, and `docs/content-review/y48/`. No migration, no screen, no role or gate change, no drill row.

Size: over 400 lines, nearly all seed rows (about 175 CSV rows changed or added) and tests. The brief makes this one PR, as #2749 was; I keep it one PR unless told to split.

## CAN / CAN'T / NOT SURE

- CAN: seed edits, ids, tests, `check48.py` (run above).
- CAN, not yet run: importer plan on a real Postgres. Postgres 16 binaries are on this machine (OBSERVED: `/usr/lib/postgresql/16`); the run itself is step 3.
- NOT SURE: class-plan pictures at 390 px and 820 x 1180. It needs the app running with the seed loaded. I will try in step 4; if it cannot run, the PR says so and the design lane takes them from this branch.
- Usage limit: this account may pause before the end; it resets 2026-12-17 19:59 UTC. Every piece ends at a pushed, consistent state.

## Open points (listed, not settled)

- Gloves or bare hands: the pages do not say; put to the owner by App Overwatch. Nothing added.
- Five polish notes from the ninth fresh reader, not applied: week 3 step 11 (the 40 s between bursts); week 11 step 4 (level C's changing timing); week 3 step 7 Watch line ("one row at a time"); week 5 step 5 (exit side first); weeks 8 and 12 step 2 (each part ending in stance). They go in the review sheet.

No wording is changed by this lane. Anything wrong in the drafts goes in the PR as a question.
