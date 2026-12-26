# From the pose model to SHADOW: the smallest link

Design only, 2026-12-26. Work item ALGO-POSE-LINK-PLAN (issue #3005, comment 8095345470). Nothing here is built. Read at main `e8fe6ba7`.

**Labels.** OBSERVED: read in the code or a source named here, or seen in a run described here. REPORTED: another session's statement, not checked. INFERRED: reasoned from what was observed. PROPOSAL: this document's suggestion. A row or bullet with a file and line and no label is OBSERVED.

**Paths.** `pilot/` is `apps/web/src/server/pilot/`, `api/` is `apps/web/app/api/pilot/`, `web/` is `apps/web/`, `infra/` is `infra/azure/`. After its first mention a file may be named without its folder. `OD-` entries are in `docs/current/OWNER_DECISIONS.md`. "The audit" is `docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md`.

**Words.** A *report* is one row of `pilot.behaviour_observations`: one coach saying a named behaviour was shown or not shown on one attempt. A *chance* is one attempt. A *tier* is emerging, pattern or established. A *draft* is what this document adds: a list of chances with the model's reading of each, which counts for nothing.

## 1. Answer

**The model writes a draft, never a report.** For one clip, one athlete and one behaviour, the app holds a list of chances and the model's reading of each, in a table of its own that no tier reads. A coach watches each chance and taps Shown or Not shown before the model's reading is revealed. That tap is written by the report writer that exists today, as that coach's report, and the row names the draft and the chance it came from.

Nothing in the tier engine changes. Six build slices reach a test on invented data; two more, on-device running and an accuracy view, come after it.

**The first test needs no real footage.** It uses synthetic clips and an invented adult athlete on staging. Using the link on film of a real person waits on the questions in section 9.

## 2. What the model is

All REPORTED, from the work item. This session has not seen the model, its code or its files.

- A keypoint model of PPBF's own, started from random numbers with no pretrained weights (OD-2026-10-02-011), trained on synthetic data only.
- Ontology 0.2, 24 body points. Moments in three slots: start, middle, end. Lead sides: orthodox, southpaw, neutral, transition, unknown. Points belong to the actor of their own event (OD-2026-10-03-006).
- Its training-data contract mirrors PR #1150 and `pilot/calibration/ontology.ts`.
- It exports to ONNX, fp32 and fp16, for onnxruntime-web on the tablet, with a bar of 100 ms per frame (OD-2026-10-03-014, Q2 A).
- Real training waits on coach-marked frames.

### Needed from the model side

The design does not guess these. "Blocks" names the slice (section 6) or test (section 7) that cannot finish without the answer.

| # | Needed | Why | Blocks |
|---|---|---|---|
| N1 | Output tensor names, shapes and types | To read points out of a run | GPU test; slice 7 |
| N2 | Coordinate system: fractions of the whole picture or of a crop, and which corner is zero | The app stores fractions of the video's own picture, 0 at the left and top edges (`infra/pilot_slice_postgres_calibration_body_points_migration.sql:193-195`) | GPU test |
| N3 | How "not visible" comes out, and whether each point has a confidence value | The app has two states, placed and not visible (`pilot/calibration/ontology.ts:586`) | GPU test |
| N4 | Whether the model outputs lead side, or points only | Rear and lead are worked out from the stance, never clicked (OD-2026-10-02-011, 3b) | GPU test |
| N5 | **Whether the model finds the punch**, or reads points from a frame it is given | A keypoint model as described gives points in a picture. It does not say when a punch started, or that it was a jab | GPU test; any real use |
| N6 | With two people in the picture, which one it reads | A report is about one athlete | Any real use |
| N7 | How frames are prepared: size, crop, colour order, scaling | The app must prepare them the same way | Slice 7 |
| N8 | Model file size, and which precision passed on the tablet | #2364 reports that fp16 "shifted some answers" and fp32 matched the PC (its section 3.2; REPORTED) | Slice 7 |
| N9 | Whether the synthetic clips are video files, and whether each comes with its true moments, points and lead sides | The test compares the model, and the coaches, with the truth | GPU test |

**The point lists do not match.** The model is on 0.2. New studies are stamped 0.5 (`pilot/calibration/ontology.ts:140`), whose 23 points drop both ankles and add the solar plexus (`:492-523, :534-539`; OD-2026-10-04-021). 0.2 was never opened for marking (`:109-113`). So coach-marked frames will arrive on 0.4 or 0.5, and the export sends out only those (`pilot/teachShadow/trainingExport.ts:38`). INFERRED: the model must move to the 23-point list before real training. The link test can run on 0.2, because a rule may use only points both lists hold (section 5).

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
- `recorded_at` is when it was shot (`api/video/upload/route.ts:437-464`). The in-app recorder sends it (`web/app/coach/video-analysis/capture/page.tsx:94-95`). "Choose a file" sends none (`:173`).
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
2. A coach opens it, picks what the athlete was doing and the task, as in a window, and watches each chance. They tap Shown, Not shown, or skip.
3. While the draft is open, nobody is shown the model's readings or another coach's taps, and the taps stay out of the reports list and the tiers. A second coach reads the same draft the same way.
4. A coach closes it. The taps start to count under today's rules. The model's readings appear beside the coach's own. Nothing can be tapped or changed after that.

- **For:** a model reading cannot be counted, because no tier reads the table it is in. The two coaches' agreement stays real. The report says where it came from. The tier engine is untouched.
- **Against:** a migration and a new screen. The coach watches every chance, so the model saves the coach finding and counting, not judging.

### Option B: store the model's readings beside the reports, as `ai_proposed`

The table's comment and the engine both foresee this.

- **For:** less to store twice. The engine already keeps a model's reading out of the counts (`tiers.ts:340`).
- **Against, decisive now:** the engine withholds **every** tier when a film reading contradicts a person's (`tiers.ts:353-358`) and when a reading that does not count disagrees with calibrated coaches (`:330-339`). In the run in section 7.4, one wrong model row out of 30 took the tier from `emerging` to none. A model trained only on synthetic data will be wrong more often than that (INFERRED). It also needs the table's rule that every row names a staff member to be loosened.
- **Later:** worth another look once the model has passed an accuracy test on real footage. That test is not designed (OD-2026-12-03-016, "Not ruled here").

### Option C: send the model's output through the Film Study proposal queue

- **For:** the queue, the review and the consent check exist.
- **Against:** a proposal is free text about a clip, not a shown / not shown per chance, and accepting one writes no report. Nothing would reach a tier without most of Option A as well. The athlete's page may show accepted ones (17F-F6, `OWNER_DECISIONS.md:1705`), which would settle by accident what families see.

### Option D: a hint beside the live window, on the tablet

- **For:** no second viewing.
- **Against:** the coach sees the model's answer before giving their own, so two coaches would agree because the model told them both. It also depends on the tablet runtime and on N5. Not proposed.

### Why the coach taps first

The approved bar asks whether two coaches **independently** see the same thing. If both see "model says Shown" first, their agreement measures the model. The taps in a window are blind for the same reason (Overwatch 7084899452, cited at `behaviourSampleWindows.ts:27-28`). This is design call DC-1.

## 5. The recommended link in detail

### 5.1 The run file (PROPOSAL; the model side confirms or corrects it)

One JSON file per clip, made on the owner's PC. It holds no name, account id or picture.

| Field | Content |
|---|---|
| `format` | `ppbf-pose-run-1` |
| `model` | Name, SHA-256 of the ONNX file, precision, and the runtime and provider that actually ran |
| `ontology_version` | For example `boxing-ontology-0.2` |
| `synthetic` | `true` when the clip is synthetic |
| `clip` | SHA-256, width, height and length in milliseconds |
| `chances_from` | `generator` (the synthetic clip's own truth) or `coach` (a person marked the times). `model` is refused in version 1 |
| `chances[]` | In order: start, middle and end in milliseconds; punch type; lead side at the middle; and, for each moment, each point as placed with x and y, or not visible |

**Every chance is in the list,** including those the model could not read. If only the clear or the "shown" ones were listed, the share the bar asks for would be false. The run in section 7.4 shows a second effect: 30 chances that are all "shown" never calibrate a new pair.

**Who finds the punches.** Until N5 is answered, a person or the generator does. That also keeps the link clear of the parked line on "punch detection" (section 9, Q1).

### 5.2 The rule that turns points into a reading

The rule lives in the app, in reviewed code with a version, not on the PC. It is a pure function: a chance in; `shown`, `not_shown` or `cannot_tell` out.

**First rule, `rear-glove-chin-1` (PROPOSAL; section 9, Q6).** On a lead straight, at the middle moment, is the centre of the rear glove no lower in the picture than the tip of the chin?

- **Source.** The gym's drill library: "Rear hand at the chin on every jab." (`web/seed-data/drill-library/seed_drill_scale_levels.csv:1407`) and "Rear hand protects chin." (`seed_drill_cues.csv:638`).
- **It invents no number.** It compares two heights. Where to click both points is ruled: the centre of the padded knuckle area, and the tip of the chin (`pilot/calibration/ontology.ts:575-580`). "No lower than the chin" stands in for "at the chin"; it does not check how near the glove is (INFERRED).
- **Rear side.** The right for orthodox, the left for southpaw. Neutral, transition and unknown give `cannot_tell`.
- **Either point not visible** gives `cannot_tell`. So does any punch that is not a lead straight.
- **It says what was seen, not whether it was good,** as the ontology requires (`:17-23`).
- **Version.** Glove and chin are in every list from 0.2 to 0.5 (`:465-539`). A rule names the ontology versions it accepts and refuses others. Comparing across versions needs a recorded decision (`:45-47`): this is DC-5.

The behaviour name a coach reads should say the same thing in words, for example "Rear glove no lower than the chin when the jab is out" (words PROPOSED). The person making the draft picks the gym's name for it.

### 5.3 Storage (shapes for slice 2 to settle)

| Table or column | Holds |
|---|---|
| `pilot.behaviour_observations_drafts` | Gym, draft id, athlete, behaviour name, video, rule and version, model name and hash, precision and runtime, ontology version, run file hash, `chances_from`, `synthetic`, the day the clip was filmed, context, task, who made it and when, `closed_at`, `deidentified_at` |
| `pilot.behaviour_observations_draft_chances` | Draft, chance number, the three times, the model's reading |
| `pilot.behaviour_observations`: `draft_id`, `draft_chance` | Both null on every report made without a draft; both set on one made from a draft |

- **The names start with `behaviour_observations`** so the public-surface denylist covers them, as it does the windows table (`pilot/privacyTiers.ts:1443`; `infra/pilot_slice_postgres_behaviour_sample_windows_migration.sql:10-12`).
- **Append-only,** like the windows table: closing, the purge's de-identification and an account's removal are the only updates.
- **The purge** gives both new places the athlete's token, as it does reports and windows (`web/scripts/pilot-cleanup-deleted-data.mjs:1413-1447`).
- **Body points are not stored.** The app reads them from the run file, applies the rule and keeps only the reading and the file's hash (DC-4).

### 5.4 The tap

`recordBehaviourObservation` gains one input beside `windowChance`: a draft and a chance.

- **Observer:** the coach who tapped. The row stays `coach_tag` and `human_observed`, because the reading is that coach's own; `draft_id` says what prompted it (DC-3). A coach watching film is a `coach_tag` in the engine's own terms (`pilot/patterns/evidence.ts:41-43`).
- **Attempt:** fixed by draft and chance, the way a window chance is (`behaviourObservations.ts:367-374`), so two coaches' taps pair up.
- **Session:** `day:` and the gym day the clip was filmed. Two clips from one day are one session. A class run cannot be used: open PR #3083 makes the writer refuse a report under a class that has ended.
- **Time:** `recorded_at` plus the chance's middle time. A video with no `recorded_at` is refused, with the reason.
- **Double counting:** if that athlete already has window reports on that behaviour from that gym day, the draft is refused. The same punch would otherwise count twice, and the day as two sessions. A window opened later the same day is not caught: a known limit for slice 3's plan.
- **Checked again at every tap, in the tap's own transaction:** the draft is open; the video is still Film Study media and still allowed (section 3.2); the coach may reach the athlete.

### 5.5 What stays true

| Rule | How it is kept |
|---|---|
| AI drafts, coaches decide | Only a tap makes a report. There is no "accept all" |
| Never counted as a coach's reading unless a coach confirms it | Drafts are in a table no tier reads. A test pins that `readBehaviourReadingsForEvaluation` answers the same with and without drafts |
| The record says where it came from | `draft_id` and `draft_chance` on the report; model hash, run file hash and rule version on the draft |
| Never diagnostic | One rule about two points in a picture. No injury, health, clearance or quality words |
| No score of an athlete | No number about the athlete is made or shown from the model's readings |
| Teach Shadow and Film Study never mix | The footage check above. No `calibration_` table is read, and drafts are not used for training |

### 5.6 A cost to know about

A pair keeps its calibration only while at least one in five of its sessions on a behaviour is read by both (`pilot/patterns/inference/reliability.ts:630-664`; audit SIA-27). A draft read by one coach is one more session read by one. In the run in section 7.4, 3 shared sessions carried 12 solo ones and failed at 13. The screen should say when a draft still needs its second reader. ALGO-PAIR-SHARE-WARN (8095388280) builds the general warning.

### 5.7 Design calls

Algorithm calls are AI calls once two AI reviewers agree (OD-2026-12-11-005, OD-2026-12-20-003). These are for the reviewers and App Overwatch.

| Call | Recommended | Other options |
|---|---|---|
| DC-1 When the coach sees the model's reading | After the draft is closed | After each tap; or before (Option D's fault) |
| DC-2 Where the model's readings live | Their own table | `ai_proposed` rows among the reports (Option B) |
| DC-3 What a confirmed report is | The coach's own, naming the draft | A new `source_type`, which changes the table's rule and what the engine reads as film |
| DC-4 Body points from a run | Not stored | Stored with the draft, to draw a figure for the coach |
| DC-5 Which versions a rule accepts | Named per rule; 0.2, 0.4 and 0.5 for the first | 0.5 only, which holds the test until the model is retrained |
| DC-6 The session a film report is under | The gym day filmed | The class run, which #3083 will refuse |

## 6. Build slices

Sizes are estimates, outside tests. Each is its own draft PR with its own plan and GO. New roles, routes and the migration need App Overwatch's approval in that plan (`docs/current/CLOUD_LANE_RULES.md`, "Rules").

| # | Slice | Main files | Lines | Migration | After |
|---|---|---|---|---|---|
| 1 | Run file reader and the first rule: pure, no database, no route | `pilot/poseDrafts/runFile.ts`, `rules.ts` (new) | 250 | NONE | nothing |
| 2 | Storage: two tables, two columns, guards, runner, purge, privacy entries | new `infra/` file and runner; `pilot-cleanup-deleted-data.mjs`; `privacyTiers.ts`; registration files | 400 | `pilot:apply-behaviour-drafts` (proposed name) | #3081 (holds `privacyTiers.ts`) |
| 3 | Server: make, read, tap, close; open drafts hidden from the reports list and the tiers | `pilot/behaviourDrafts.ts` (new); `behaviourObservations.ts` | 400 | NONE | 1, 2, and #3083 (holds `behaviourObservations.ts`) |
| 4 | Routes: make a draft from a run file; list; read; tap and close | `api/coach/behaviour-drafts/` (new); `apiRouteInventory.json` | 250 | NONE | 3 |
| 5 | Coach screen: the clip at each chance, Shown, Not shown, skip, close, then the comparison | new component; mounted on `web/app/coach/video-analysis/page.tsx` | 400 | NONE | 4 |
| 6 | Chain proof on real Postgres: run file, two coaches, both bars, `emerging`; and the refusals | new `.pg.test.ts` | 50, plus tests | NONE | 3, 4 |
| — | **The GPU test (section 7)** | none | | | 1 to 6 on staging |
| 7 | On-device running with onnxruntime-web, likely two PRs | new page code; `web/next.config.ts` | 600 | NONE | the GPU test; N1, N2, N3, N7, N8; Q1 to Q4 |
| 8 | Accuracy view: the model against the coaches' blind readings, as counts | new read and panel | 300 | NONE | 5, and real use |

**Roles proposed.** Reading, tapping and closing: the windows route's own list, coach, organization admin and admin (`api/coach/behaviour-windows/route.ts:22`). Making a draft from a run file: organization admin only, as for the training export.

**ALGO items**

| Item | Effect on this work |
|---|---|
| ALGO-BEHAVIOUR-DIRECTION (8094867581; #3085 is its first PR) | None needed. Both add a runner, so the registration files need both sides kept. It adds a direction to behaviour names; a name made for a draft should have one |
| ALGO-PAIR-SHARE-WARN (8095388280) | Not a dependency. Film sessions feed the number it shows. Its plan holds `BehaviourPatternReview.tsx`, which slice 5 does not touch |
| ALGO-LADDER-CALLER (8095257526) | Not needed for a tier on screen. It is needed before the tier is saved to the ladder. A film report can arrive after the day it describes, so a later save for the same behaviour may differ from an earlier one |
| ALGO-U3-FINISH (8094866851), ALGO-SIA23-RULE (8095387833) | None |

**On slice 7, from onnxruntime's documentation**

Read 2026-12-26 from github.com/microsoft/onnxruntime: `js/web/README.md` on `main`; `docs/tutorials/web/ep-webgpu.md` and `deploy.md` on `gh-pages`. The rendered site, onnxruntime.ai, was not reachable from here.

- WebGPU works in Chrome and Edge on Windows from Chromium 113, and on Android from 121. Float16 needs Chrome 121 or Edge 122. The backend is "still an experimental feature", and Firefox and iOS are not covered (README, "Compatibility" and "WebGPU backend").
- The GPU is chosen with `executionProviders: ['webgpu']` and the import `onnxruntime-web/webgpu` (`ep-webgpu.md`).
- With WebGPU, the library still loads a WebAssembly file, `ort-wasm-simd-threaded.jsep.wasm`, which the site can serve itself (`deploy.md`).
- **The app's own headers would stop it (INFERRED).** Production allows scripts from `'self' 'unsafe-inline'` only (`web/next.config.ts:20-22`). The W3C's Content Security Policy text says WebAssembly needs `'wasm-unsafe-eval'` or `'unsafe-eval'`. That is a security-header change for slice 7's plan, on that page only.
- The library is not in the app today (`package.json` files searched for "onnxruntime"). Version 1.31.1 is under the MIT licence (npm registry, read 2026-12-26).

## 7. The GPU test, for the owner to run

**What it proves:** the chain works from a clip to a tier, with a coach deciding every step. **What it does not prove:** that the model is right about real boxers. It has seen only synthetic people.

### 7.1 Before starting

1. Slices 1 to 6 are on staging, and App Overwatch has applied the migration there.
2. On staging, all invented: one adult athlete with their own signed media consent covering video, two coach accounts, and one organization admin with a Microsoft sign-in.
3. The admin has put the pattern bar and the calibration bar in force on `/admin/learning-policies` (audit, A3). The staging sign-in notes are in `docs/current/STAGING_DEV_SIGN_IN.md`.
4. A coach has added the behaviour name from a live class's window panel (`web/components/BehaviourSampleWindow.tsx:440`).
5. The model side has answered N1 to N5 and N9.

### 7.2 The clips

**Three synthetic clips of ten jabs each.** Filmed days: three different gym days, at least 7 days from first to last, the last no later than yesterday. Across the 30 jabs, 25 have the rear glove at or above the chin and 5 do not, spread over all three clips. The last jab of the last clip is one of the 25.

These numbers come from the approved bars (`pilot/learningPolicyApprovedV1.ts:31-39, :84-87`) and were tried on the engine (section 7.4). Fewer than 30 cannot calibrate the pair.

### 7.3 Steps

| # | Do | Expect |
|---|---|---|
| 1 | Make the three clips, with their true moments, points and lead sides | Three video files and a truth file |
| 2 | Run the model on this PC's GPU, fp32 first. Write one run file per clip | Each run file names the provider that actually ran. If it names the CPU, stop: the test has not used the GPU |
| 3 | Compare the model's points with the truth, on the PC | A number to note. No pass mark is set here: the acceptance test is not designed |
| 4 | Upload the clips on staging as the invented athlete's Film Study video, with the filmed day | "Choose a file" sends no filmed day (section 3.2). Until slice 5 or another change adds one, App Overwatch posts them to the upload route with `recorded_at` |
| 5 | Wait until each clip has cleared the upload scan | The clip plays |
| 6 | As the admin, make a draft from each run file | Three drafts of ten chances. **The tier page still shows nothing for this behaviour** |
| 7 | As coach 1, read all three drafts | The model's reading is shown nowhere |
| 8 | As coach 2, read all three drafts | Coach 1's taps are shown nowhere |
| 9 | Look at the tier before closing | Still nothing: open drafts do not count |
| 10 | Close the drafts | The model's readings appear beside your own, and tapping stops |
| 11 | Open the pattern review on `/coach/passbook` for yesterday | **`emerging`**, with 3 sessions and about 30 chances |
| 12 | Sign in as the invented athlete | Nothing about the drafts or the reports |

**The coach must be able to overrule the model.** If the model happened to read everything correctly, change two readings in a copy of one run file and make that draft instead. At step 10 those two show the coach and the model disagreeing, and at step 11 the tier follows the coaches.

**It fails if** the tier moves at step 6 or 9; if a model reading is visible before closing; if a report lacks its draft and chance; or if the athlete sees anything.

**Optional, for `pattern`:** five clips of six jabs over at least 14 days, with two different answers to "what they are doing".

**Afterwards:** reports are never deleted by hand (`infra/pilot_slice_postgres_learning_loop_migration.sql:194-201`). The invented athlete stays, or goes through the normal purge.

### 7.4 What was tried on the engine

OBSERVED, 2026-12-26: `evaluateStoredPatternStanding` (`pilot/patterns/fromStore.ts:148`) at `e8fe6ba7`, called directly with invented readings and the two approved bars marked active. No database, route or screen was used. The script is not committed; slice 6 makes the lasting test.

| Readings | Tier |
|---|---|
| 3 clips of 10, 5 not shown, both coaches agree | `emerging` (kappa 1) |
| The same, coaches differ on 1, then on 2 | `emerging` both times (kappa 0.89, 0.76) |
| The same, one coach only | none |
| 27 chances instead of 30 | none: the pair is not calibrated |
| 30 chances, all shown | none: kappa has no value, so the pair is not calibrated |
| 5 clips of 6, two contexts, 18 days | `pattern` |
| Option B: model rows stored too, all agreeing | `emerging` |
| Option B: model rows stored too, **one of 30 wrong** | **none**: `VIDEO_CONTRADICTS_OBSERVER`, one attempt held |
| Option B: model rows alone | none |
| 3 shared sessions and 12 solo; then 13 solo | `emerging`; then none |

## 8. Already ruled, so not asked

- Teaching footage never feeds this (OD-2026-09-28-006).
- Own model, from nothing, with no outside weights (OD-2026-10-02-011; OD-2026-11-20-002, SH-07).
- Training uses adults only for now (OD-2026-10-03-019, -022). Training footage is not what this link reads.
- Behaviour reports are staff only (the owner's Q2, "A: Staff only", `infra/pilot_slice_postgres_learning_loop_migration.sql:9-10`).
- The coach is the final human decision-maker in ordinary training decisions (`AGENT_KERNEL.md`, "Authority doctrine").

#2364, the PUNCH-0 plan, is a draft and evidence only. It reads its event models as "not used on Film Study" and marks that reading INFERRED (its section 3.5, item 12). That is part of why Q1 is asked.

## 9. Questions for App Overwatch

Posted on issue #3005. None is decided here. Q1 to Q5 hold back use on film of real people; they do not hold slices 1 to 6 or the test on synthetic clips.

| # | Question | Recommended |
|---|---|---|
| Q1 | "Per-skill AI video scoring (punch detection, footwork, etc.)" is parked (`docs/current/ACTIVE_WORK.md:339`). Does the owner's instruction that the model reach SHADOW cover this link on real Film Study video? | Yes for this link only: a draft the coach reads first, no score, and a person marks the punches. The parked line otherwise stands |
| Q2 | May the model be run on film of athletes under 18? | Adults only at first, as for training |
| Q3 | Does the consent already signed for Film Study cover running PPBF's own pose model on that video? | The owner decides; the design adds no new consent step on its own |
| Q4 | Do athletes or parents see anything from a draft or a report made from one? | No: staff only, as behaviour reports are today |
| Q5 | If consent is withdrawn or the video is deleted, what happens to the draft, and to reports coaches already made from it? | The draft stops at once. The coach's own reports follow the rule for behaviour reports today |
| Q6 | Is "rear glove no lower than the chin when the jab is out" the right first behaviour? | Yes: it is in the gym's own drills and needs no invented number |
| Q7 | Should the model move from the 24-point list to the 23-point list before real training? | Yes, before the first marked frames are used |

## 10. Not checked

- The model, its files, the tablet page and the owner's PC: nothing was seen.
- Staging and production: no read was made. Which migrations are applied, whether any bar is in force, and whether the upload scan passes a synthetic clip are UNKNOWN.
- No screen was opened in a browser.
- Open PRs #3081, #3083 and #3085 were read as they stood on 2026-12-26 and may change.
