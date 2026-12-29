# From the pose model to SHADOW: the smallest link

Design only, 2026-12-26. Work item ALGO-POSE-LINK-PLAN (issue #3005, comment 8095345470; App Overwatch's GO is comment 8095627978). It was read at main `e8fe6ba7`, before anything here was built; section 6 lists the slices, and the parts corrected since cite their rulings.

**Labels.** OBSERVED: read in the code or a source named here, or seen in a run described here. REPORTED: another session's statement, not checked. INFERRED: reasoned from what was observed. PROPOSAL: this document's suggestion. A row or bullet with a file and line and no label is OBSERVED.

**Paths.** `pilot/` is `apps/web/src/server/pilot/`, `api/` is `apps/web/app/api/pilot/`, `web/` is `apps/web/`, `infra/` is `infra/azure/`. After its first mention a file may be named without its folder. `OD-` entries are in `docs/current/OWNER_DECISIONS.md`. "The audit" is `docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md`.

**Words.** A *report* is one row of `pilot.behaviour_observations`: one coach saying a named behaviour was shown or not shown on one attempt. A *chance* is one attempt. A *tier* is emerging, pattern or established. A *draft* is what this document adds: a list of chances with the model's reading of each, which counts for nothing.

## 1. Answer

**The model writes a draft, never a report.** For one clip, one athlete and one behaviour, the app holds a list of chances and the model's reading of each, in a table of its own that no tier reads. A coach watches each chance and taps Shown or Not shown before the model's reading is revealed. That tap is written by the report writer that exists today, as that coach's report, and the row names the draft and the chance it came from.

No tier rule changes. What changes around the engine is which reports are held back while a draft is open, so its version number goes up (section 5.5).

**In version 1 the model's reading is a comparison, not a help.** The clip generator says when each punch was, and the coach judges every one. The model starts to save work only when it can find the punches itself (N5) and has passed an accuracy test. What version 1 gives is the safe path, and a true record of how often the model and the coaches agree.

**Version 1 is for synthetic clips only.** It runs only on staging, in the test gym, on an invented athlete, and on clips whose hashes were registered when they were generated (section 5.4). Film of a real person waits on the conditions in section 9.

## 2. What the model is

All REPORTED, from the work item and the GO. This session has not seen the model, its code or its files.

- A keypoint model of PPBF's own, started from random numbers with no pretrained weights (OD-2026-10-02-011), trained on synthetic data only.
- Ontology 0.2, 24 body points, by default (`gate3/contract.py:10` on the owner's PC, REPORTED in the GO). Moments in three slots: start, middle, end. Lead sides: orthodox, southpaw, neutral, transition, unknown. Points belong to the actor of their own event (OD-2026-10-03-006).
- Its training-data contract mirrors PR #1150 and `pilot/calibration/ontology.ts`.
- It exports to ONNX, fp32 and fp16, for onnxruntime-web on the tablet, with a bar of 100 ms per frame (OD-2026-10-03-014, Q2 A).
- Real training waits on coach-marked frames.

### Needed from the model side

A review of this document (PR #3086, comment 8096699302) read the model's local files and answered part of this list. It cites `gate3/README.md:68-71, :90, :118` and `gate3/net.py:25` on the owner's PC. Those answers are REPORTED, describe the 0.2 model, and are to be confirmed at M1. "Blocks" names the slice (section 6) or test (section 7) that cannot finish without the answer.

| # | Needed | Reported so far | Why | Blocks |
|---|---|---|---|---|
| N1 | Output tensor names, shapes and types | Input `frame`, float32 (B,3,S,S). Outputs `heatmaps` (B,24,S/4,S/4) and `visible`. The caller works out the positions from the heatmaps | To read points out of a run | GPU test; slice 7b |
| N2 | How a position in the crop maps back to the whole picture | Open | The app stores fractions of the video's own picture, 0 at the left and top edges (`infra/pilot_slice_postgres_calibration_body_points_migration.sql:193-195`) | GPU test |
| N3 | How "not visible" comes out, and whether each point has a confidence value | `visible` is a logit; a sigmoid of 0.5 or more means visible | The app has two states, placed and not visible (`pilot/calibration/ontology.ts:586`) | GPU test |
| N4 | Whether the model outputs lead side, or points only | Points only | Rear and lead are worked out from the stance, never clicked (OD-2026-10-02-011, 3b) | Answered: the generator gives it |
| N5 | **Whether the model finds the punch**, or reads points from a frame it is given | It reads one frame at a time and does not find punches | Someone or something else must say when each punch was | Answered for the test; any real use |
| N6 | With two people in the picture, which one it reads | Open | A report is about one athlete | Any real use |
| N7 | How frames are prepared: size, crop, colour order, scaling | A square crop, RGB 0 to 255, normalised inside the model | The app must prepare them the same way | Slice 7b |
| N8 | Model file size, and which precision passed on the tablet | fp16 moves the visibility values by up to 0.42; size open | #2364 reports that fp16 "shifted some answers" and fp32 matched the PC (its section 3.2) | Slice 7a |
| N9 | Whether the synthetic clips are video files a browser can play, and whether each comes with its true moments, points and lead sides | Earlier previews used a codec (mp4v) that may not play | The coaches must be able to watch them | Slice M2; GPU test |
| N10 | Where the crop around the person comes from | From the true points, plus 30%. The app will need a step that finds the person | A crop taken from the truth flatters the model. Real film has no truth | GPU test, as a label; slice M3 |

**The point lists do not match, and the model side fixes that first.** The model is on 0.2. New studies are stamped 0.5 (`pilot/calibration/ontology.ts:140`), whose 23 points drop both ankles and add the solar plexus (`:492-523, :534-539`; OD-2026-10-04-021). 0.2 was never opened for marking (`:109-113`), and the export sends out only 0.4 and 0.5 (`pilot/teachShadow/trainingExport.ts:38`). The GO rules the fix: retarget the contract to 0.5, with its points in `BODY_POINTS_0_4` order, retrain on synthetic data and export again. App Overwatch does it on the owner's PC. It is slice M1.

**What the model must give, and what stays with people.** In 0.5's own terms:

| Item in 0.5 | Version 1 | Later |
|---|---|---|
| The 23 points at a given moment, each placed or not visible | **Model** | Model |
| When the start, middle and end are | Generator (a coach, once slice 8 is built) | A coach. The present model does not find punches (N5); one that did would need its own test |
| The kind of the middle moment | Worked out from the event, never chosen (`infra/pilot_slice_postgres_calibration_body_points_migration.sql:29-32`) | The same |
| Lead side at each moment | Generator (a coach, once slice 8 is built) | The same: the model gives points only (N4) |
| Event class and punch type | Generator (a coach, once slice 8 is built) | Not proposed here |
| **The received punch** | **Coach only** | Coach only here. Whether a recognizer learns it is open (#2364, its section 4.3) |
| Guard type, stance type, target, contact result and zone, defence type, visibility, certainty | Coach only | Coach only here |

## 3. The app side today

### 3.1 Teach Shadow: footage that teaches the machine

| Stage | Where | Notes |
|---|---|---|
| Who may label | `ANNOTATOR_ROLES`: coach and organization admin (`api/calibration/annotatorGate.ts:59-63`) | The same list guards the teaching footage (`:44-51`) |
| Capture | `web/app/teach-shadow/capture/page.tsx:344` sends the take with the upload | A take-backed upload that names an athlete is refused (`api/video/upload/route.ts:403-411`) |
| Cut | `web/app/teach-shadow/cut/page.tsx:296`; `assertVideoClippable` (`pilot/calibration/projects.ts:286`) | Refuses footage with no take, so Film Study video never becomes a study clip (`:330-332`) |
| Label events | `recordAnnotationEvent` (`pilot/calibration/annotations.ts:637`), table `pilot.calibration_annotation_events` (`infra/pilot_slice_postgres_calibration_annotations_migration.sql:138`) | Blind: a coach reaches only their own latest pass (`annotatorGate.ts:182-199`) |
| Mark points | `api/calibration/body-points/moments/route.ts:72`, `.../points/route.ts:57`; tables `pilot.calibration_body_moments`, `pilot.calibration_body_points` (`infra/pilot_slice_postgres_calibration_body_points_migration.sql:88, :181`; PR #1150) | "machine-proposed point" is on the list of what must not be added there without owner ratification (`:45-49`) |
| Submit | `api/calibration/annotation-set/submit/route.ts:71` | A submitted set is frozen |
| Export | `api/teach-shadow/training-exports/route.ts:75-78`, organization admin only | Adults only, no names or ids (`pilot/teachShadow/trainingExport.ts:25-33`; OD-2026-12-03-016) |

**Event and punch classes** (`pilot/calibration/ontology.ts`): `punch` and `defense` (`:150`), with `received_punch` from 0.5 (`:635-640`); eight punch types (`:175-184`); thirteen defence types (`:284-298`); contact results (`:243-250`). Moment kinds are start, contact, full_extension, furthest_point and end (`:612`). The list leaves out "good/bad guard", "technique score" and similar on purpose (`:17-23`).

**Teach Shadow cannot feed SHADOW, by ruling.** Teaching footage "is never used to assess, coach or report on the person in it" (OD-2026-09-28-006). It names nobody. Its audit writes are kept out of SHADOW (`annotatorGate.ts:66-93`). So the link never runs on teaching footage and never reads a `calibration_` table.

### 3.2 Film Study: footage of one athlete

- A Film Study video names its athlete and has no take. `assertVideoIsFilmStudyMedia` checks the second (`pilot/videoDestination.ts:42-61`).
- `assertFilmStudyConsent` asks consent of the video's own athlete and of everyone tagged in it (`pilot/filmStudyConsent.ts:62-92`). `writeUnderFilmStudyConsent` holds that answer until the write commits (`:117-127`).
- `recorded_at` is when it was shot (`api/video/upload/route.ts:437-464`). The in-app recorder sends it (`web/app/coach/video-analysis/capture/page.tsx:103-104`). "Choose a file instead" sends the day and time typed beside it, read in gym time to the minute, or none when both are empty (`web/lib/filmedAt.ts`, used at `web/app/coach/video-analysis/capture/page.tsx:183` and `:459`). Sent again for the same athlete from the same open page, the same file keeps the time of its first send that was not refused, whatever is typed then (not on a device that gives no upload id). After every answer the boxes are emptied, unless they were changed after the picker opened. After a refused send or a lost answer, that file alone, chosen again for the same athlete with the boxes empty, goes with the time that send carried, on any device; a file with no time kept goes with none unless one is typed. Changing from one chosen athlete to another empties the boxes, and a box the browser holds as part typed is refused, not read as empty.
- The existing AI path writes free-text proposals that a coach accepts, corrects or rejects (`pilot/shadowFilmStudyProposals.ts:107-145, :311-389`). It never writes a report, and pattern formation does not read it (audit, A2 and section 2).

### 3.3 SHADOW's inputs (the audit's A1, A2, A4 and A5)

| Input | Where | What it means for the link |
|---|---|---|
| **A1 Behaviour names** | `createBehaviourKey` (`pilot/behaviourObservations.ts:119-172`) | A gym's own list. The key is random, so a rule cannot know it in advance: a person picks which name a draft is about |
| **A2 Coach reports** | One writer, `recordBehaviourObservation` (`:496-560`). The one screen path is sampled-window taps (`pilot/behaviourSampleWindows.ts:304-335`) | The writer fixes `coach_tag` and `human_observed` in the SQL (`behaviourObservations.ts:542`) |
| The table's own rule | Only `coach_tag` or `manual`, and only `human_observed` (`infra/pilot_slice_postgres_learning_loop_migration.sql:158-161`), and always a named staff member (`:260-269`) | "Film or model output enters later, as its own widening of these two checks" (`:158-159`). A model row cannot be stored there today |
| **A4 Tiers** | `readBehaviourReadingsForEvaluation` reads that table only (`behaviourObservations.ts:641-661`) | One door. A draft kept elsewhere cannot be counted |
| **A5 Whose reading counts** | A person's reading, by a coach in a calibrated pair (`pilot/patterns/tiers.ts:312-328, :340`). A model's reading is never counted (`:340`) and never calibrates against a coach (`pilot/patterns/inference/reliability.ts:429-434`) | Two coaches are needed, with 30 paired judgments, 80% agreement and kappa 0.6 (`pilot/learningPolicyApprovedV1.ts:84-87`) |
| Blind joining | A second coach sees no one else's taps, and an open window's taps stay out of the reports list and the tiers (`behaviourSampleWindows.ts:23-28`; `behaviourObservations.ts:569-592`) | The link has to be at least as blind |

**A window cannot be reused for film.** It opens only on a class that is running (`behaviourSampleWindows.ts:118-130`), and its taps carry the time of the tap (`behaviourObservations.ts:418-423, :519`). A clip read three days later would count as something seen three days later.

## 4. Options

Every option keeps "AI drafts, coaches decide".

### Option A (recommended): a draft in its own table, read blind

1. A draft is made from a **run file** (section 5) for one Film Study clip, one athlete and one behaviour name.
2. Whoever makes the draft says what the athlete was doing and the task, once, as in a window. A coach opens it and watches each chance. They tap Shown, Not shown, or skip. On film, Back goes to the chance before, and a tap there revises the coach's own tap through the server's revision (`pilot/behaviourObservations.ts:761-772`). The sampled window keeps its own Back (7093381575). Approved by App Overwatch, 8153482380.
3. While the draft is open, nobody is shown the model's readings or another coach's taps, and the taps stay out of the reports list and the tiers. A second coach reads the same draft the same way.
4. A coach closes it. The taps start to count under today's rules. The model's readings appear beside the coach's own, unless the draft stopped (section 5.4). Nothing can be tapped or changed after that.

- **For:** a model reading cannot be counted, because no tier reads the table it is in. The two coaches' agreement stays real. The report says where it came from. No tier rule changes.
- **Against:** a migration and a new screen. The coach watches every chance, so in version 1 the model saves the coach nothing.

### Option B: store the model's readings beside the reports, as `ai_proposed`

The table's comment and the engine both foresee this.

- **For:** less to store twice. The engine already keeps a model's reading out of the counts (`tiers.ts:340`).
- **Against, decisive now:** the engine withholds **every** tier when a film reading contradicts a person's (`tiers.ts:353-358`) and when a reading that does not count disagrees with calibrated coaches (`:330-339`). In the run in section 7.4, one wrong model row out of 30 took the tier from `emerging` to none. A model trained only on synthetic data will be wrong more often than that (INFERRED). It also needs the table's rule that every row names a staff member to be loosened.
- **Later:** worth another look once the model has passed an accuracy test on real footage. That test is not designed (OD-2026-12-03-016, "Not ruled here").

### Option C: send the model's output through the Film Study proposal queue

- **For:** the queue, the review and the consent check exist.
- **Against:** a proposal is free text about a clip, not a shown / not shown per chance, and accepting one writes no report. Nothing would reach a tier without most of Option A as well. (The owner did rule that accept or reject feeds pattern learning, F2REC-Q2 in OD-2026-11-21-004. That is about F2, the recommendation producer of OD-2026-10-17-024, not this queue.) The athlete's page may show accepted ones (17F-F6, `OWNER_DECISIONS.md:1705`), which would settle by accident what families see.

### Option D: a hint beside the live window, on the tablet

- **For:** no second viewing.
- **Against:** the coach sees the model's answer before giving their own, so two coaches would agree because the model told them both. It also depends on the tablet runtime and on N5. Not proposed.

### A smaller cut

Slices 1 to 4 and 6 alone, with the taps sent by a script, would prove the storage and the tier. They would not put a coach in front of a clip, which the item asks for. So the screen stays in, and slice 6 gives that smaller proof on the way.

### Why the coach taps first

The approved bar asks whether two coaches **independently** see the same thing. If both see "model says Shown" first, their agreement measures the model. The taps in a window are blind for the same reason (Overwatch 7084899452, cited at `behaviourSampleWindows.ts:27-28`). The owner's calibration ruling speaks of coaches "watching the same clips and mostly agreeing" (OD-2026-10-17-027, quoted in the audit's SIA-15), which is what two blind readers of a draft do. This is design call DC-1.

## 5. The recommended link in detail

### 5.1 The run file (PROPOSAL; the model side confirms or corrects it)

One JSON file per clip, made on the owner's PC. It holds no name, account id or picture.

| Field | Content |
|---|---|
| `format` | `ppbf-pose-run-1` |
| `model` | Name, SHA-256 of the ONNX file, precision, runtime, and the run-time evidence of section 7.3: the driver's name for the GPU, the provider each node ran on, and any fall-back to the CPU |
| `ontology_version` | `boxing-ontology-0.5` |
| `synthetic` | `true`. Version 1 refuses anything else. This is the maker's word and proves nothing; the registered hash does the work (section 5.4) |
| `altered` | `false`, or the list of chances whose points were changed on purpose for the test in section 7 |
| `clip` | SHA-256 of the exact file uploaded, width, height and length in milliseconds |
| `crop_from` | `truth` or `detector`: where the crop around the person came from. Shown wherever the model's readings are counted |
| `chances_from` | `generator` (the synthetic clip's own truth). `coach` (a person marked the times) and `model` are refused in version 1 |
| `chances[]` | In order: start, middle and end in milliseconds; punch type; lead side at the middle; and, for each moment, each point as placed with x and y, or not visible |

**Every chance is in the list,** including those the model could not read. If only the clear or the "shown" ones were listed, the share the bar asks for would be false. The runs in section 7.4 show a second effect: 30 chances that are all "shown" never calibrate a new pair.

**Who finds the punches.** In version 1, the generator does. On real film a coach does (slice 8): the present model does not find punches (N5). That also keeps the link clear of the parked line on "punch detection" (section 9, Q1).

### 5.2 The rule that turns points into a reading

The rule has one source: reviewed app code with a version. The model side's test command runs that same code, never a copy. It is a pure function: a chance in; `shown`, `not_shown` or `cannot_tell` out.

**First rule, `rear-glove-chin-1` (PROPOSAL; design call DC-8).** On a lead straight, at the middle moment, is the centre of the rear glove no lower in the picture than the tip of the chin?

- **Source.** The gym's drill library: "Rear hand at the chin on every jab." (`web/seed-data/drill-library/seed_drill_scale_levels.csv:1407`) and "Rear hand protects chin." (`seed_drill_cues.csv:638`).
- **It invents no number.** It compares two heights. Where to click both points is ruled: the centre of the padded knuckle area, and the tip of the chin (`pilot/calibration/ontology.ts:575-580`). "No lower than the chin" stands in for "at the chin"; it does not check how near the glove is (INFERRED).
- **Rear side.** The right for orthodox, the left for southpaw. Neutral, transition and unknown give `cannot_tell`.
- **What it misses.** Other drills say the rear hand is "at the cheek" or "at the jaw" (`seed_drill_library.csv:527, :2066`). A glove there can be lower than the chin and read `not_shown`. The behaviour name says exactly what is measured, so a coach is never asked a different question from the rule.
- **Either point not visible** gives `cannot_tell`. So does any punch that is not a lead straight.
- **It says what was seen, not whether it was good,** as the ontology requires (`:17-23`).
- **Version.** The rule accepts 0.4 and 0.5, which hold the same 23 points (`:534-539`), and refuses others. No comparison across point lists is made (`:45-47`).

The behaviour name a coach reads should say the same thing in words, for example "Rear glove no lower than the chin when the jab is out" (words PROPOSED). The person making the draft picks the gym's name for it.

### 5.3 Storage (shapes for slice 2 to settle)

| Table or column | Holds |
|---|---|
| `pilot.behaviour_observations_drafts` | Gym, draft id, athlete, behaviour name, video id, clip hash, rule and version, model name and hash, precision and runtime, `crop_from`, `altered`, ontology version, run file hash, `chances_from`, `synthetic`, the day the clip was filmed, context, task, who made it and when, `closed_at`, `stopped_at`, `withdrawn_at`, `deidentified_at` |
| `pilot.behaviour_observations_draft_chances` | Draft, chance number, the three times, the model's reading |
| `pilot.behaviour_observations`: `draft_id`, `draft_chance` | Both null on every report made without a draft; both set on one made from a draft |

- **One draft per clip and behaviour, and at most one per clip and rule,** among drafts not withdrawn. The first is a unique key on gym, athlete, behaviour name and clip hash. The second is checked when a draft is made, across the gym, whatever the name or athlete (PR #3123, comment 8137295142): two drafts read by one rule hold the same readings, so closing one would show a coach the answers for the other. Two known limits: a purge clears the clip's hash, so neither this check nor the one on who may tap (section 5.4) sees a purged athlete's draft; and a person whose make was refused held a run file, and nothing records them. The hash is the server's own, worked out from the stored video, never the run file's claim. The app keeps no video hash today, so slice 3b adds that step. Without it, a second run of the same clip would count the same punches again: in a reviewer's run, 15 real chances filed through two drafts calibrated a pair and reached `emerging`. A clip that was re-cut or re-encoded has another hash and is not caught: a known limit.
- **A wrong draft** can be withdrawn while it has no tap. After the first tap it cannot be withdrawn or replaced.
- **The names start with `behaviour_observations`** so the public-surface denylist covers them, as it does the windows table (`pilot/privacyTiers.ts:1443`; `infra/pilot_slice_postgres_behaviour_sample_windows_migration.sql:10-12`).
- **Append-only,** like the windows table. The only updates are closing, stopping, withdrawing, the purge's de-identification and an account's removal. Context and task are fixed when the draft is made, and every tap takes both from the draft, never from the request. The reports table would refuse two coaches' different contexts on one chance, but it does not compare the task (`infra/pilot_slice_postgres_learning_loop_migration.sql:281-289`), so the draft writer enforces the task itself, with a test.
- **`draft_id` on a report** needs the same care as the video id below: deleting an athlete outside the purge must not fail because reports still point at drafts. Slice 2 leaves the key out, or tests that delete.
- **The video id has no foreign key.** The purge deletes a person's videos before it de-identifies their reports (`web/scripts/pilot-cleanup-deleted-data.mjs:1699, :1716`), so a key would either stop the purge or delete a draft that kept reports point to (INFERRED). Slice 2 tests a purge with a draft and reports in place.
- **The purge** gives the drafts row the athlete's token, as it does reports and windows (`:1413-1447`). The chances table names no athlete.
- **Body points are not stored.** The app reads them from the run file, applies the rule and keeps only the reading and the file's hash (DC-4).

### 5.4 Making a draft, and the tap

**Making one is refused** when any lock below is shut; the clip's hash is not the video's; the run file's model is not registered; the video is not Film Study media, is not this athlete's, is not `ready`, or has no `recorded_at`, or one more than ten minutes ahead of the server's clock (the reports' own allowance); consent does not cover it; the behaviour name is not on the active list; the clip already has a draft for that behaviour, or one the same rule read; or that athlete already has any report on that behaviour from that gym day that did not come from a draft. The last stops one punch counting twice, live and on film. A report filed after the draft is made is not caught: a known limit.

**Four locks keep real film out until slice 10.** Each is checked by the server, and each has a test. They cover making a draft and, later, running the model in the app. Tapping, reading, listing, closing and withdrawing check the first lock too, each on its own, whatever drafts a database holds (issue #3005, comment 8139951342; PR #3128, comment 8145331266).

1. **Staging, by two facts.** The server checks the two facts the staging sign-in uses, which production cannot have (`docs/current/STAGING_DEV_SIGN_IN.md`, "Why staging only"). No setting can stand in for them.
2. **The test gym and its invented athletes.** A server setting, `PPBF_POSE_DRAFT_TEST_ATHLETES`, empty by default, names them as `gym/athlete` pairs separated by commas. Any other gym or athlete is refused. Their ids stay out of this public repository.
3. **A registered clip.** M2 prints the SHA-256 of each clip as it generates it, and a small reviewed PR adds those hashes to a list in the app's code. The server works out the stored video's own hash and refuses one that is not on the list. **The test that matters most:** an unregistered clip is refused even when its run file says synthetic.
4. **The run file** says synthetic, with times from the generator.

No single setting or claim opens it. Slice 10's PR opens them for daily use. Phase E gets a separate door in its own PR, which runs the model on the approved footage only and can make no draft, report or tier.

**Closing.** Where drafts are open for use (lock 1), a coach can always close an open one. Closing checks consent and the video again, in its own transaction; if either fails, the draft is closed all the same and marked stopped too. If no chance has been read by two coaches, Close asks first: a clip closed early can never be read by a pair. It does not ask when the draft must stop, since nobody could read it.

**Stopping.** A draft stops when a check finds that this athlete's own consent (their guardian's, or theirs as an adult) has been withdrawn or no longer covers video, or that the video is gone or is no longer this athlete's Film Study media. **Stopping closes it, in the same transaction**, and `stopped_at` records why. It takes no more taps, and those already made count from then: reports coaches already made stay. The model's readings are never shown on it. (PR #3086, comments 8102187206 and 8107043469; issue #3005, comment 8134910539.)

- **When it is checked:** at a tap, and when staff list or open drafts.
- **A block that can be put right** refuses the tap and leaves the draft open: a new guardian who has not signed yet, a video archived for now, or another athlete tagged on the clip whose consent does not cover it, since a tag can come off.
- **The limit, accepted (8134910539):** if nobody taps, lists or opens drafts after a withdrawal, the draft stays open and its taps stay hidden until someone does. That is never a wrong output.

**A tap** goes through `recordBehaviourObservation`, which gains one input beside `windowChance`: a draft and a chance.

- **Observer:** the coach who tapped. The row stays `coach_tag` and `human_observed`, because the reading is that coach's own; `draft_id` says what prompted it (DC-3). The nearest wording in the engine agrees: a coach's recollection of film is a `coach_tag`, not video evidence (`pilot/patterns/evidence.ts:41-43`).
- **Not the maker.** Whoever made a draft of the clip, a withdrawn one included, held its run file, so they are not blind, and their tap is refused (DC-7). When such a maker's account has been removed, every tap is refused: an account's id is its login email by default, so the same person could come back under it (issue #3005, comment 8136568850). The draft can still be closed.
- **Attempt:** fixed by draft and chance, the way a window chance is (`behaviourObservations.ts:367-374`), so two coaches' taps pair up. It uses the same kind of id, version 5, with its own namespace: that kind is what stops the free-form route from adding to it (`:357, :463`). The refusal's words name only a window and need widening.
- **Session:** `day:` and the gym day of `recorded_at`, worked out by the gym-time function that exists (`gymDayIso`, `web/src/lib/gymTime.ts:182-194`). Two clips from one day are one session. A class run cannot be used: open PR #3083 makes the writer refuse a report under a class that has ended.
- **Time:** `recorded_at`, an exact instant, plus the chance's middle time. A real video's time is never made up from its date: with no instant on record, there is no draft.
- **Checked again at every tap, in the tap's own transaction:** the draft is open; the video is still Film Study media; consent still covers it; the coach may reach the athlete. `assertFilmStudyConsent` can join the writer's transaction (`pilot/filmStudyConsent.ts:62-67`). `writeUnderFilmStudyConsent` cannot, since it opens its own, and `assertVideoIsFilmStudyMedia` needs a form that takes a client (`pilot/videoDestination.ts:42-50`). Slice 3b's plan states the lock order.

### 5.5 What stays true

| Rule | How it is kept |
|---|---|
| AI drafts, coaches decide | Only a tap makes a report. There is no "accept all" |
| Never counted as a coach's reading unless a coach confirms it | Drafts are in a table no tier reads. A test pins that a draft with no taps changes no tier |
| Blind until closed | No route sends a model reading, or another coach's tap, while the draft is open. A test pins both. Film Study's own notes on that video are held by the server too, until the draft is closed or withdrawn (`pilot/openDraftVideos.ts`): the proposals list and a verdict's answer, a Film Study job's output, athlete intelligence, the athlete's own feed, and intervention review. Not covered: a note read before the draft was made, and a second upload of the same clip (section 9, condition 6) |
| The record says where it came from | `draft_id` and `draft_chance` on the report; model hash, run file hash and rule version on the draft |
| Never diagnostic | One rule about two points in a picture. No injury, health, clearance or quality words |
| No score of an athlete | No number about the athlete is made or shown from the model's readings |
| Teach Shadow and Film Study never mix | The footage check above. No `calibration_` table is read, and drafts are not used for training |

**The ladder writer reads the same reports.** It takes a mark of the evidence, and tries again if a window opened or closed while it worked (`pilot/knowledgeLadderWriter.ts:22-25, :272-283`). Drafts must join that mark, or a standing could be saved as current while a draft closes (INFERRED). Hiding open drafts also changes code that a pinned fingerprint covers, so the engine version moves on from `tiers@3` (`pilot/knowledgeLadderWriter.test.ts:289-304`). Both are in slice 3a.

### 5.6 A cost to know about

A pair keeps its calibration only while at least one in five of its sessions on a behaviour is read by both (`pilot/patterns/inference/reliability.ts:630-664`; audit SIA-27). A draft read by one coach is one more session read by one. In the runs in section 7.4, 3 shared sessions carried 12 solo ones and failed at 13. The screen should say when a draft still needs its second reader, and Close asks (section 5.4). ALGO-PAIR-SHARE-WARN (8095388280) builds the general warning. The list's "needs a second reader" sign is not in slice 5: it goes with ALGO-PAIR-SHARE-WARN.

### 5.7 Design calls

Both reviewers of this document agree with every recommended option below. App Overwatch agrees with DC-9 (comment 8095823742).

Algorithm calls are AI calls once two AI reviewers agree (OD-2026-12-11-005, OD-2026-12-20-003). App Overwatch has the last look.

| Call | Recommended | Other options |
|---|---|---|
| DC-1 When the coach sees the model's reading | After the draft is closed; never on one that stopped (section 5.4) | After each tap; or before (Option D's fault) |
| DC-2 Where the model's readings live | Their own table | `ai_proposed` rows among the reports (Option B) |
| DC-3 What a confirmed report is | The coach's own, naming the draft | A new `source_type`, which changes the table's rule and what the engine reads as film |
| DC-4 Body points from a run | Not stored | Stored with the draft, to draw a figure for the coach |
| DC-5 Which versions the first rule accepts | 0.4 and 0.5, the same 23 points | 0.2 as well, which compares across point lists |
| DC-6 The session a film report is under | The gym day filmed | The class run, which #3083 will refuse |
| DC-7 Who may not tap | The person who made the draft | Anyone may, and the pair may not be blind |
| DC-8 The first behaviour | `rear-glove-chin-1`, for the synthetic test. Decide again before real film | Another that compares two points and needs no invented number |
| DC-9 A second way to log | A draft is read like a sampled window, on a clip | Windows only. LL-Q1 (OD-2026-11-21-004) chose the sampled window for logging; reading a draft adds a second place to tap, with the same two answers. App Overwatch: it is the sampled-window method on film |

## 6. Build slices

Sizes are estimates, outside tests. Each is its own draft PR with its own plan and GO. New roles, routes and the migration need App Overwatch's approval in that plan (`docs/current/CLOUD_LANE_RULES.md`, "Rules").

**On the owner's PC, by App Overwatch (not app code)**

| # | Slice | After |
|---|---|---|
| M1 (queue item 20, ALGO-POSE-CONTRACT-05) | Retarget the model's contract to 0.5, points in `BODY_POINTS_0_4` order; retrain on synthetic data; export again. Confirm or answer N1 to N8 | nothing |
| M2 | One command that makes the test clips, in a format browsers play (H.264 MP4, or VP8 or VP9 WebM), with a truth file; one that checks those clips against the registered hashes; one that runs the model and writes the run files. It prints each clip's hash for lock 3. Answer N9 | M1; slice 1, for the run file format and the rule's code, which M2 runs to print each reading. The PC keeps the run files |
| M3 | A person finder: where the athlete is in the picture. The synthetic clips use the true points for the crop; real film needs this. The wait on Q1, Q2, Q3 and Q5 is over: all four are answered (section 9). Film Study video still stays in the app (Q4). Answer N6 and N10. Not designed here | the GPU test |

**In the app**

| # | Slice | Main files | Lines | Migration | After |
|---|---|---|---|---|---|
| 1 | Run file reader and the first rule: pure, no database, no route | `pilot/poseDrafts/runFile.ts`, `rules.ts` (new) | 250 | NONE | nothing |
| 2 | Storage: two tables, two columns, guards, runner, purge, privacy entries | new `infra/` file and runner; `pilot-cleanup-deleted-data.mjs`; `privacyTiers.ts`; registration files | 400 | `pilot:apply-behaviour-drafts` (proposed name) | #3081 (holds `privacyTiers.ts`) |
| 3a | The writer takes a draft chance; taps in drafts that are not closed are hidden from the reports list and the tiers; the ladder's mark (which carries `closed_at` and `stopped_at`) and the engine version | `behaviourObservations.ts`; `knowledgeLadderWriter.ts` | 250 | NONE | 2; #3083 (holds `behaviourObservations.ts`); in turn with ALGO-LADDER-CALLER |
| 3b-1 | Make and withdraw a draft, with the refusals, the four locks and the video hash of section 5.4; retiring a name is refused while a draft on it is open | `pilot/behaviourDrafts.ts` (new); `pilot/poseDrafts/registered.ts` (new, empty) | 260 | NONE | 1, 3a |
| 3b-2 | Read, tap, close and stop a draft, with the check at every tap | `pilot/behaviourDrafts.ts` | 190 | NONE | 3b-1 |
| 3c | Register M2's clip hashes and its model: name, file hash and runtime together (comment 8134910539) | `pilot/poseDrafts/registered.ts` | 20 | NONE | 3b-2, M2 |
| 4 | Routes: make a draft from a run file; list; read; tap, close and withdraw. The Film Study proposals read leaves out a video with an open draft | `api/pilot/coach/behaviour-drafts/` (new); `pilot/openDraftVideos.ts` (new); `apiRouteInventory.json` | 250 | NONE | 3b-2 |
| 5 | Coach screen: the clip at each chance, Shown, Not shown, skip, close, then the comparison. While a draft is open, every AI note on that video is hidden. A box for when it was filmed, day and time, beside "Choose a file" | new component on `web/app/coach/video-analysis/page.tsx`; `.../capture/page.tsx` | 400 | NONE | 4 |
| 6 | Chain proof on real Postgres: the positive control of section 7.2, from run file to `emerging`; and every refusal | new `.pg.test.ts` | 50, plus tests | NONE | 3b-2, 4 |
| — | **The GPU test (section 7)**; queue item 18, ALGO-GPU-TEST-READY | none | | | M1, M2, 1 to 6 on staging |

Slices 3b-1 and 4 must extend the list of files allowed to import the report writer, and hold the new routes to it (`pilot/sessionRunPresenceStaffOnly.convention.test.ts:175-189, :462-467`). Draft #3087 also edits that file.

**After the test**

| # | Slice | Lines | After |
|---|---|---|---|
| 7a | On-device running with onnxruntime-web, and its timing. Touches `web/next.config.ts`. **Synthetic clips only, behind the four locks of section 5.4** | 300 | the GPU test; N8 |
| 7b | Preparing frames and reading the points out, the same way as on the PC. **Synthetic clips only, behind the four locks** | 300 | 7a; N1 to N3, N7 |
| 8 | A coach marks when each punch was, on Film Study video. Teach Shadow's screen cannot be used, by ruling | 400 | 5. Its wait on Q1, Q2, Q3 and Q5 is over (section 9) |
| 9 | Accuracy view: the model against the coaches' blind readings, as counts. It reads drafts only, so the same locks hold it to synthetic clips, and it leaves out chances altered on purpose. The owner has chosen one blind two-coach check for Film Study's AI (Q-FILM-2, OD-2026-11-21-004); this could serve the same way for the pose model | 300 | 5 |
| E | **A real-footage accuracy evaluation.** Its own phase, with its own plan. It needs no separate yes from the owner: his Q1 choice covers it, and he is told when it runs (PR #3086, comment 8107043469, point 2). It reports adults and under-18s separately (comment 8102180554). Gold reference records are adults only (OD-2026-12-03-016), so by 8107043469 the under-18 half comes from coaches' confirmations and corrections of drafts, and the report says so; if that is too thin to pass or fail youth film, the plan says what is missing, and that becomes one owner question. Its plan gets the usual two reviews, and must say how those confirmations are gathered, since E itself makes no draft. It measures the model on real film and feeds nothing: no draft, no report, no tier. It does not open the locks; its own PR gives it a separate door. Not designed here | not sized | 7b, 8, M3 |
| 10 | Open the locks to real film for daily use, and accept punch times marked by a coach | 50 | E passed, and every condition in section 9 |

**Roles proposed.** Reading, tapping and closing: the windows route's own list, coach, organization admin and admin (`api/coach/behaviour-windows/route.ts:22`). Making or withdrawing a draft: organization admin only, as for the training export.

**ALGO items**

| Item | Effect on this work |
|---|---|
| ALGO-BEHAVIOUR-DIRECTION (8094867581; #3085 is its first PR) | None needed. Both add a runner, so the registration files need both sides kept. It adds a direction to behaviour names; a name made for a draft should have one |
| ALGO-PAIR-SHARE-WARN (8095388280) | Not a dependency. Film sessions feed the number it shows. Its plan holds `BehaviourPatternReview.tsx`, which slice 5 does not touch |
| ALGO-LADDER-CALLER (8095257526) | Not needed for a tier on screen; needed before the tier is saved to the ladder. Its first PR and slice 3a both edit `knowledgeLadderWriter.ts`, so they go one after the other. A film report can arrive after the day it describes, so a later save for the same behaviour may differ from an earlier one |
| ALGO-U3-FINISH (8094866851), ALGO-SIA23-RULE (8095387833) | None |

**On slices 7a and 7b, from onnxruntime's documentation**

Read 2026-12-26 from github.com/microsoft/onnxruntime: `js/web/README.md` on `main`; `docs/tutorials/web/ep-webgpu.md` and `deploy.md` on `gh-pages`. The rendered site, onnxruntime.ai, was not reachable from here.

- WebGPU works in Chrome and Edge on Windows from Chromium 113. It lists Chrome and Edge on Android too, with a footnote that says 121 "on Windows"; that 121 is the Android figure is INFERRED. Float16 needs Chrome 121 or Edge 122, stated for Windows only. The backend is "still an experimental feature", and the README marks Firefox and iOS as not supported ("Compatibility" and "WebGPU backend").
- The GPU is chosen with `executionProviders: ['webgpu']` and the import `onnxruntime-web/webgpu` (`ep-webgpu.md`).
- With WebGPU, the library still loads a WebAssembly file, which the site can serve itself (`deploy.md`). `deploy.md` names `ort-wasm-simd-threaded.jsep.wasm`. The published 1.31.1 package's WebGPU bundle names `ort-wasm-simd-threaded.asyncify.wasm` instead (package read 2026-12-26). Slice 7a serves the file its pinned version asks for.
- **The app's own headers would stop it (INFERRED).** Production allows scripts from `'self' 'unsafe-inline'` only (`web/next.config.ts:20-22`). The W3C's Content Security Policy text says WebAssembly needs `'wasm-unsafe-eval'` or `'unsafe-eval'`. That is a security-header change for slice 7a's plan, on that page only.
- The library is not in the app today (`package.json` files searched for "onnxruntime"). Version 1.31.1 is under the MIT licence (npm registry, read 2026-12-26).

## 7. The GPU test, for the owner to run

Two different tests share the queue item ALGO-GPU-TEST-READY, which gives the owner one command for each. **A** is the pose model on this PC's **GPU**, sections 7.1 to 7.4. **B** is SHADOW's own simulation on this PC's **processor**, section 7.5.

**What A proves:** a run file made on this PC's GPU arrives in the app, is held apart, and two coaches' own taps on it reach a tier. **What it does not prove:** that the model is right about real boxers. It has seen only synthetic people. The tier comes from the coaches, so it would come out the same if the model were wrong; steps 3 and 10 are the ones that look at the model.

If one person plays every account, it still tests the chain. It does not test blind reading.

### 7.1 Before starting (App Overwatch)

1. M1 and M2 are done. Slices 1 to 6 are on staging with the migration applied, the test gym and athlete named (lock 2). M2 has made the three clips once, and slice 3c has registered their hashes (lock 3) and the model.
2. The positive control below is green in CI at the version on staging.
3. On staging, all invented: one adult athlete with their own signed media consent covering video, two coach accounts, and one organization admin with a Microsoft sign-in.
4. The pattern bar and the calibration bar are in force there: the admin puts them in force on `/admin/learning-policies` (audit, A3). The staging sign-in notes are in `docs/current/STAGING_DEV_SIGN_IN.md`.
5. A coach has added the behaviour name from a live class's window panel (`web/components/BehaviourSampleWindow.tsx:440`).

### 7.2 The clips, and the positive control

**Three synthetic clips of twelve jabs each,** from M2's command, H.264 in MP4 so that a browser plays them. In 30 of the 36 the rear glove is at or above the chin. In jabs 3, 8, 15, 20, 27 and 31 it is not: two in each clip.

**Filmed times are exact instants,** written into the truth file when the clips are made: for example 18:00 UTC on three gym days, the first and last at least 7 days apart, the last no later than yesterday. They must also be within the last 84 days on the day of the test, or the evidence is too old to count (`pilot/learningPolicyApprovedV1.ts:29`). The session day comes from `gymDayIso`.

**The positive control** is a fixed fixture in slice 6: the same 36 chances, fixed instants, a fixed review day, and both coaches answering as the truth does. It must give `emerging`, every run. It meets the whole approved bar (`pilot/learningPolicyApprovedV1.ts:29-39, :84-89`; `pilot/patterns/tiers.ts:414-431`):

| Part of the bar | Needs | The fixture |
|---|---|---|
| Sessions | 3 | 3 |
| Chances coded | 5 | 36 |
| Share shown | 0.8 | 0.83 |
| Contexts | 1 | 1 |
| Days, first to last | 7 | 7 |
| Coaches who saw it | 1, calibrated | 2 |
| Misses in a row at the end | fewer than 5 | 0 |
| Pair calibrated: judgments, agreement, kappa, share read by both | 30, 0.8, 0.6, 0.2 | 36, 1, 1, 1 |

It shows the chain can reach a tier, so a different result in 7.3 is about the taps, not the chain.

### 7.3 Steps

| # | Who | Do | Pass | Fail |
|---|---|---|---|---|
| 1 | You | Run M2's check command on the three clips already made. Do not make them again: new files have new hashes and lock 3 would refuse them | Three clips play, the truth file has their filmed times, and all three hashes are on the registered list | Anything missing or not on the list: stop, tell App Overwatch |
| 2 | You | Run M2's model command, fp32 | It prints the evidence below: the GPU's name from the driver, every node on the GPU provider, and "no CPU fall-back". Three original run files | Any node on the CPU, or no evidence printed: the GPU was not shown to do the work. Stop |
| 3 | You | Read the summary that command prints: the model's reading of each jab against the truth, and where the crop came from | It prints, and at least 30 of 36 are not "cannot tell" (30 is a PROPOSAL for this test only) | Fewer: the model side has work to do first. How many are *right* is noted, not passed or failed: no acceptance test exists yet |
| 4 | You, as admin | On the Film Study capture page, enter each clip's filmed day and time from the truth file in gym time, to the minute (gym time is America/New_York; the truth file's instants are UTC, so convert each one, minding a clock change inside the window), then choose the clip for the invented athlete. A time that does not exist that day, or happens twice, is refused. Before the next clip, check the time the page names against the truth file | Three videos listed, each sent with the truth file's time | The page refuses one, or names another time: stop, tell App Overwatch. Nothing on the page can change a stored time, and a re-made clip fails lock 3 |
| 5 | You | Wait for the upload scan. If no scan runs on staging, each clip waits for Watch first, then Release, by the uploader or the organization admin (`web/app/coach/video-analysis/page.tsx:905-909, :1146-1155`). The button shows on any held clip. The server releases it only when its scan state is releasable under the gym's release policy (`pilot/videoReleasePolicy.ts:43-73`, used at `api/video/[videoId]/release/route.ts:172-173`): needs human review or no scanner, under any policy; pending or scanning, only under coach-attested; never blocked, infected or error | All three play | One is still held after an hour, or Release is refused: stop, tell App Overwatch. No gate changes. Whether the scan accepts a synthetic clip is not known |
| 6 | You, as admin | Make three drafts: from the first two original run files, and from the altered copy of the third | Three drafts of twelve chances, and the pattern review still shows nothing for this behaviour | The pattern review shows a reading |
| 7 | Coach 1 | Read all three drafts. Tap every chance, going by your own eyes | No model reading, and no AI note on the clip, anywhere | One is visible |
| 8 | Coach 2 | The same, without having seen the run files or coach 1's taps | No model reading, and nothing of coach 1 | Either is visible |
| 9 | You | Look at the pattern review before closing | Still nothing | Anything: open drafts must not count |
| 10 | A coach | Close the drafts | The model's readings appear beside your own and match step 3's summary, except the two altered jabs the command listed (below), which show as disagreements. Tapping stops | Any other reading differs from the summary, or a tap is still taken |
| 11 | A coach | Open the pattern review on `/coach/passbook` for yesterday | The level the whole approved bar gives for the taps made. `emerging` if they meet all of it, as the control does | A level the bar does not support, or none when every part is met. If a part is not met, the page says which (`web/components/BehaviourPatternReview.tsx:66-73`). If it says readings are unverified, the two coaches did not agree well enough, or on enough chances, to be calibrated, and the other needs it lists do not apply. Either is a true result about these taps, not a broken chain |
| 12 | App Overwatch | Look at one stored report | It names its draft and chance, and the coach | Either is missing |
| 13 | The invented athlete | Sign in and look around | Nothing about the drafts or reports | Anything is shown |

**The evidence for step 2.** A run file saying "GPU" is a claim. ONNX Runtime gives parts of a model to the CPU when the GPU provider does not support them. So the command does three things, from ONNX Runtime's own source (github.com/microsoft/onnxruntime, `main`, read 2026-12-26):

- It turns the fall-back off: with `session.disable_cpu_ep_fallback` set to `1`, the session fails to start if any node cannot run on the GPU provider (`onnxruntime_session_options_config_keys.h:392-405`). The CPU provider must not be added by name, or the session also fails. If the model cannot start that way, the command runs once more with the fall-back on, only to print which nodes went to the CPU. The test has not passed, and App Overwatch decides what to do.
- It turns profiling on and lists the provider of every node that ran, from the profile's `provider` field (`onnxruntime/core/framework/sequential_executor.cc:427`).
- It prints the GPU's name as the driver gives it.

**The coach must be able to overrule the model.** M2's command also writes one altered copy of the third run file, in a **separate folder**, with the points of two jabs changed so that the rule reads them wrongly, and `altered` listing them. The three originals are never edited. Step 6 uses the first two originals and the altered copy. At step 10 those two jabs disagree with the coaches, and at step 11 the tier follows the coaches.

**Optional, for `pattern`:** five clips of eight jabs, in 6 of the 40 the glove below the chin, over at least 14 days, with two different answers to "what they are doing".

**Afterwards:** reports are never deleted by hand (`infra/pilot_slice_postgres_learning_loop_migration.sql:194-201`). The invented athlete stays, or goes through the normal purge. To run A again, use another invented athlete named in lock 2: a clip that has been read cannot be drafted twice for the same one.

### 7.4 What was tried on the engine

OBSERVED, 2026-12-26: `evaluateStoredPatternStanding` (`pilot/patterns/fromStore.ts:148`) at `e8fe6ba7`, called directly with invented readings and the two approved bars marked active. No database, route or screen was used. A reviewer ran the main rows again separately. The scripts are not committed; slice 6 makes the lasting test.

| Readings | Tier |
|---|---|
| **The positive control in 7.2:** 3 clips of 12, 6 not shown, exactly 7 days, both coaches agree | `emerging` |
| The same, coach 2 differs on 1 to 3 chances, 200 random layouts each | `emerging` in 200, 200 and 199 |
| The same, coach 2 differs on 4, 5 or 6 | `emerging` in 144, 66 and 28 of 200 |
| The same, coach 2 skips 6 chances; then 7 | `emerging` in 200 of 200; then in none |
| 3 clips of 10, 5 not shown, both coaches agree | `emerging` (kappa 1), but one skip leaves 29 pairs and no tier |
| 3 clips of 10, coaches differ on 1, then on 2 | `emerging` both times (kappa 0.89, 0.76) |
| 3 clips of 10, one coach only | none |
| 27 chances instead of 30 | none: the pair is not calibrated |
| 30 chances, all shown | none: kappa has no value, so the pair is not calibrated |
| 5 clips of 8, 6 not shown, two contexts, exactly 14 days | `pattern` |
| Option B: model rows stored too, all agreeing | `emerging` |
| Option B: model rows stored too, **one of 30 wrong** | **none**: `VIDEO_CONTRADICTS_OBSERVER`, one attempt held |
| Option B: model rows alone | none |
| 3 shared sessions and 12 solo; then 13 solo | `emerging`; then none |

### 7.5 B: SHADOW's own simulation

This already exists, in `research/sim/`; nothing new is designed here. It runs Python copies of SHADOW's algorithms thousands of times on synthetic data, to measure false suggestions and detection. It uses several **processor** cores at once (`multiprocessing`) and **no GPU**: a quiet GPU during B is right, not a fault.

From `research/sim/README.md:47-59, 151-165`:

| Do | Pass | Fail |
|---|---|---|
| `python3 -m pytest research/sim` | Every test passes: the copies match the app's code | Any failure: stop. No run counts |
| `python -I research/sim/item8a.py --out <a new folder> benchmark --processes 1,6,12` | It ends without an error, and `benchmark.json` in that folder shows the speed at each count and names the passing test run | It refuses (uncommitted changes, or a failed test), or writes no file |

The README writes both `python3` and `python`; on the owner's PC use whichever starts Python there. `--out` goes before the command. Without it the run overwrites the committed results. The longer runs, and what their numbers should be, are in the README and in `research/sim/results/`. ALGO-SIM-REST (queue item 15) and ALGO-SIM-REPLAY (item 16) carry the simulation further, and ALGO-GPU-TEST-READY (item 18) gives the owner the single command.

OBSERVED here, 2026-12-26, in this session's container and not on the owner's PC: 444 tests passed, and a small benchmark (`--processes 1,2 --cases 40`) wrote its file in about 2 seconds.

## 8. Already ruled, so not asked

- Teaching footage never feeds this (OD-2026-09-28-006).
- Own model, from nothing, with no outside weights (OD-2026-10-02-011; OD-2026-11-20-002, SH-07).
- Training uses adults only for now (OD-2026-10-03-019, -022). Training footage is not what this link reads.
- Behaviour reports, and patterns about an athlete, are staff only (the owner's Q2, `infra/pilot_slice_postgres_learning_loop_migration.sql:9-10`; OD-2026-10-17-022, item 2). A report made from a draft is a behaviour report.
- Film Study keeps its consent check (OD-2026-09-28-006, item 4). Photo-only consent means no video use at all (OD-2026-10-05-022). An adult consents for themselves (OD-2026-10-08-015).
- At the final purge, coaching records are kept without the person's identity (OD-2026-10-06-023).
- The model moves to 0.5's points before real training (the GO, 8095627978).
- The coach is the final human decision-maker in ordinary training decisions (`AGENT_KERNEL.md`, "Authority doctrine").

#2364, the PUNCH-0 plan, is a draft and evidence only. It reads its event models as "not used on Film Study" and marks that reading INFERRED (its section 3.5, item 12). That is part of why Q1 is asked.

## 9. Before any real person's film

Six conditions for daily use. Only the first is met, and slice 10 waits for all of them.

1. **Met.** Q1, Q2, Q3 and Q5 below are answered (PR #3086, comment 8102180554; OD-2026-12-27-002).
2. The model has passed an accuracy evaluation on real footage (phase E). The owner's Q1 choice covers running it (PR #3086, comment 8107043469, point 2). That test is not designed. It is kept apart from daily use, so real film can be measured without any of it reaching SHADOW.
3. The model runs inside the app on the gym's own devices (slices 7a and 7b). No Film Study video leaves the app (Q4).
4. A person finder exists (slice M3).
5. A coach can mark the punch times (slice 8).
6. The same clip uploaded twice no longer shows the second video's Film Study notes while a draft of the first is open: hold by the clip's hash, or refuse a second upload of a drafted clip (issue #3005, comment 8143179056, point 4).

**The questions** were posted in full, with options, on issue #3005 (comment 8095808178). App Overwatch answered two from existing rulings (comment 8095823742) and sent four to the owner. **All four are answered** (PR #3086, comment 8102180554; OD-2026-12-27-002): the owner chose Q1 and Q2, and App Overwatch applied Q3 and Q5 from existing rulings. Slices M1, M2 and 1 to 6 and the test on synthetic clips go ahead.

| # | Question | State | Recommended option, or the answer |
|---|---|---|---|
| Q1 | "Per-skill AI video scoring (punch detection, footwork, etc.)" is parked, because the risk refused is "shipping machine scores about minors' athletic ability without proven accuracy" (`docs/current/ACTIVE_WORK.md:339`). Does the owner's instruction that the model reach SHADOW cover this link on real Film Study video? | Answered | The owner, "A: Real film after test" (OD-2026-12-27-002): on real Film Study video once the model passes an accuracy test on real footage. It gives no score, a coach always reads first, and the rest of the line stays parked |
| Q2 | May the model be run on film of athletes under 18? | Answered | The owner, "B: Anyone consented" (OD-2026-12-27-002): anyone whose Film Study consent covers video, under-18s included. Training stays adults only (OD-2026-10-03-019), so readings on youth film may be less accurate |
| Q3 | Does a signed consent that covers video also cover PPBF's own pose model reading that video? | Answered | By existing rulings, as App Overwatch applied them (PR #3086, comment 8102180554): yes. The gate is Film Study's own video consent check, unchanged (OD-2026-09-28-006, item 4; OD-2026-10-02-011) |
| Q4 | May Film Study video be copied out of the app to the owner's PC to run the model? | Answered | No, by existing rulings: the model runs inside the app on the gym's own devices (OD-2026-10-02-011), and the only approved export is coach-marked points of adults (OD-2026-12-03-016) |
| Q5 | Consent is withdrawn, or the video is deleted, while the athlete stays in the gym. What happens to an open draft, and to reports coaches already made from it? | Answered | By existing rulings, as App Overwatch applied them (PR #3086, comments 8102180554, 8102187206 and 8107043469): reports already made stay, as the coach's own. The draft takes no new taps, and those already made count once it is closed |
| Q6 | Do athletes or parents see a draft, or the model's reading? | Answered | No, staff only, under the same principle as OD-2026-10-17-022 |

## 10. Not checked

- The model, its files, the tablet page and the owner's PC: nothing was seen.
- Staging and production: no read was made. Which migrations are applied, whether any bar is in force, and whether the upload scan passes a synthetic clip are UNKNOWN.
- No screen was opened in a browser.
- Open PRs #3081, #3083, #3085 and #3087 were read as they stood on 2026-12-26 and may change.
