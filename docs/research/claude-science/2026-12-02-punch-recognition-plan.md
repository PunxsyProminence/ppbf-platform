STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: PUNCH-0 plan: punch recognition from the ground up (what we have, outside research, data-rights register, build plan, questions)
DATE: 2026-12-03
ASKED BY: Jason, through Backbone Overwatch 37's lane prompt PUNCH-0 (2026-12-02 13:53 US Eastern); reports to App Overwatch

## 1. Answer

1. The human half of a recognizer is built, with tests (read, not run). That covers filming adult takes, cutting clips, coaches hand-marking 23 body points at start, contact and end, and event agreement and adjudication. The "received punch" event, including its marking screen, landed in code on 2026-12-02 US Eastern (2026-12-03 UTC; lane RPUNCH), and the record says its tables reached production on 2026-12-03 with the body-point tables (OD-2026-12-03-001). New studies now use ontology 0.5: 23 points plus the received punch. The machine half is not built: no export, training, model, on-device runtime, body-point agreement, whole-boxer hold-out or adults-only mark.
2. Jason allows "any boxing photage that we have rights to" (2026-12-02; reading INFERRED, 2.2; not yet recorded in OWNER_DECISIONS, 3.5-14). No outside boxing video found so far is both clearly licensed and adults-only, so PPBF's own adult footage is the only source found.
3. The plan: build the missing data pieces and mark adult events now. Then train small models on Jason's laptop with whole boxers held out. Judge each point against how well two coaches agree with each other, and put a model on the tablet only after it passes. Marking stays in the app; training stays outside it, and only a checked model file comes back (REPORTED from the 2026-12-03 findings).
4. Success is NOT SURE. PPBF's draft estimate is about 10,000 marked frames (280–500 coach-hours) before a model is worth judging, and that figure is disputed. Lab-animal models built from nothing reached most of their accuracy with 100–200 frames. On new horses, though, they stayed behind pretrained models, which PPBF may not use. Boxing coders agree only fairly to moderately with each other.
5. Jason has no open question; his 2026-12-02 answer on footage is applied (section 2.2), though the record has not yet recorded it (3.5-14). Licence and privacy points go to App Overwatch and the attorney list, not to him. New since v3: cloud-only build lanes (OD-2026-12-03-003) meet laptop training; App Overwatch reads that before 4.5 item 9, the off-repo harness (2.4 item 9).

## 2. Recommendation

### 2.1 Plan shape (Jason decides; recommended first)
- **A (recommended): data first, then a small, honest test.**
  - Lanes build the missing data pieces (section 4.5): an adults-only mark, a way to group one boxer's takes without naming them, the fixed camera-angle list, the re-mark and hand-over screens, body-point agreement, a locked test set and the export.
  - Jason marks adult events now on the screens that exist. His own blind re-marks start when the re-mark screen ships. A second coach can mark now under their own sign-in.
  - Gate 3 trains on the laptop with whole boxers held out. Spending comes back to Jason before anything is spent.
  - Pros: the first numbers can be trusted, and they can be set beside the two-coach pass mark (OD-2026-10-02-016 T6 A).
  - Cons: first training results arrive later.
- **B: train as soon as frames exist.** Export what is marked now; add hold-out and agreement later.
  - Pros: earlier numbers.
  - Cons: a model tested on boxers it has already seen looks better than it is (section 3.3, topic 6). There is no two-coach yardstick to compare against. And no export exists yet anyway (section 3.2).

Plain English: build the measuring tape before taking the first measurement, so the first result means something.

### 2.2 Questions for Jason
Each was checked first for an earlier answer in any wording (OD-2026-11-28-007). The check covered OWNER_DECISIONS.md, the lane briefs and the open lane PRs. Safety, legal, medical, privacy and compliance points are not put to him (OD-2026-10-10-007 ruling 3; OD-2026-10-02-016 section 1).

The first draft had a Q1: "does the rule also cover code tools and published methods?" The adversarial review withdrew it. Its choice turned on what NVIDIA's licence and possible patents mean, which is a legal matter, and App Overwatch already makes licence calls under ruling 3 (OD-2026-11-29-002, R8 Q2–Q4). Its legal half (CUDA, patents) is now item 1 of 2.4. Its methods half is answered by the ruling (2.3).

**Answered by Jason during this session; no open question.**
- Jason, typed in this research session on 2026-12-02 (US Eastern), right after the prepared pretraining question was shown to him: *"we can use any boxing photage that we have rights to"*. OBSERVED by this lane in its own session; the exact time was not kept. Overwatch can confirm it with Jason directly (3.5-14).
- **Reading** (INFERRED, open to his correction):
  - Any boxing footage PPBF has rights to may be used, marked or unmarked. That includes first pretraining PPBF's own blank model on unmarked footage, so the prepared change request is answered "yes".
  - The footage need not be filmed by PPBF.
  - Still no outside pretrained model, weights or pose tool (OD-2026-10-02-011 s2; SH-07 C).
  - Adults only still applies to training (OD-2026-10-03-019), which he did not change.
- It widens the recorded "trained only on its own labelled footage" (OD-2026-10-02-011 s2). The record has not recorded it (OD-2026-12-02-016; 3.5-14); until it does, s2's wording stands in the record.
- Whether a given licence gives PPBF "rights" is a legal reading (ATT-5), not a question for Jason (OD-2026-10-10-007).

### 2.3 Applied from earlier answers, not asked again
- **Start.** Jason, 2026-12-02, as relayed in the lane prompt (REPORTED): *"ok let start a session to work on the punch recognition system as a whole in the app ... i want to bild it from the ground up"*. Background:
  - OD-2026-10-07-007 ruling 3 said the teach-AI piece "waits for when he has the best time to focus".
  - SH-04 was answered "B: Start now, alongside patterns". Whether "Start now" meant today is recorded as "a reading by the SHADOW lane and Backbone Overwatch, not Jason's words" (OD-2026-11-20-002).
- **From nothing, with no outside model even as a yardstick.** OD-2026-10-02-011 section 2; SH-07 "C: Keep from nothing" (OD-2026-11-20-002).
- **Where training runs.** Jason's own laptop for gate 3 (OD-2026-10-03-020). The question that ruling answered said "decide again at gate 4 with real data sizes" (OD-2026-10-03-019, question text). Since 2026-12-03, build lanes run in the browser cloud on the admin@ account, and "No lane runs as a local desktop session" (OD-2026-12-03-003). Who starts a laptop training run is therefore open (conflict 3.5-15; 2.4 item 9).
- **Outside the app.** Training and evaluation already sit outside the app (4.5 item 9). The 2026-12-03 findings compared moving labelling or training to outside tools and recommend keeping marking, agreement, adjudication, withdrawal and export in the app, with PPBF's own training code (`2026-12-03-punch-train-outside-app.md`; REPORTED from those findings, whose X9 and C5 are INFERRED there). Those findings were written at mirror ccfe06eb, before OD-2026-12-03-003 was recorded; their "no new ruling" is subject to 2.4 item 9.
- **Adults only.** OD-2026-10-03-019 and -022.
- **Who marks.** Jason is the first marker (OD-2026-10-03-021). Repeat marking is by "another set of eyes" or by Jason "on different screens different lighting and enviroments", not a week later (OD-2026-10-03-022).
- **Pass mark.** OD-2026-10-02-016 T6 A.
- **Spending.** "the computing cost comes back to him for a yes before anything is spent" (OD-2026-10-02-011 s3). The TRAIN-00 draft places this at its gate 4.
- **Methods PPBF writes itself.** Network designs and losses that PPBF writes itself and trains from a blank model on coach-marked footage are "from nothing". That is what option D describes, and the gate-2/3 lanes built them that way under OD-2026-10-03-007; reading it so is INFERRED. Clustering that only chooses which frames a coach marks trains nothing. Training on unlabelled footage PPBF has rights to is now allowed by Jason's 2026-12-02 answer (reading INFERRED, 2.2; not yet recorded, 3.5-14).

### 2.4 For App Overwatch and the architect, not Jason (each item names its basis)
1. **Using CUDA, and the open patent question, while the attorney looks.** Basis: OD-2026-10-10-007 ruling 3 (legal). This was the legal half of the first draft's Q1.
   - Facts:
     - Jason approved installing "PyTorch with CUDA" for this work (OD-2026-10-03-007 s1).
     - CUDA's licence is proprietary and does not name trained weights (section 3.4).
     - Patents on the network designs are unchecked.
     - The reading of Jason's rule is Overwatch's, "open to his correction" (lane prompt).
   - Precedent: App Overwatch already decides licence classes (OD-2026-11-29-002).
   - Suggestion (INFERRED): keep the laptop GPU work going under OD-2026-10-03-007, and send ATT-2 to the attorney.
2. **Phones** (basis: OD-2026-11-28-007; confirm the reading from the gate-2 transcript). "phones" is in OD-2026-10-02-011 s1. "Skip phone completely" is recorded only in the gate-2 report (conflict 3.5-3). Phones are kept as a target, tested last. Reading the skip as covering gate-2 testing only is INFERRED.
3. **Adults-only mark and boxer grouping** (basis: the architect; the privacy side is under ruling 3). How a take is marked adults-only, and how one boxer's takes are grouped when teaching footage "names nobody" (OD-2026-09-28-006 r2). The grouping must not reuse the restricted participant link; its migration header says it is "never a model input" (3.2).
4. **What "de-identified export" means for frames that show a face** (basis: ruling 3, privacy) (nose and chin are marked points).
   - OD-2026-10-06-012 is about SHADOW AI records at a person's purge. Applying it to export is INFERRED.
   - "What counts as identifying ... not ruled here" (same entry).
5. **Which laptop folder holds the frames, and when they are deleted** (basis: ruling 3). OD-2026-10-03-020 says "Not ruled here". The question was first put to Jason as "rules you set" (OD-2026-10-03-019); ruling 3 came later (2026-10-10).
6. **Middle moment for a defence with no contact** (basis: the architect). "The architect's" (OD-2026-10-02-011 s3a). The build uses `furthest_point` as a stand-in "open to ChatGPT's review" (mirror ontology.ts:579-587).
7. **Whether to send A10, A11 and A12 at all** (basis: ruling 3) (patents, telemetry notice, CDN notice; section 2.5).
8. **Every PROPOSAL threshold in 4.2** (basis: the lane prompt).
9. **Who starts a gate-3 training run on the laptop, under OD-2026-12-03-003** (basis: OD-2026-11-28-007, apply earlier answers first). Needed before 4.5 item 9 (the off-repo harness), not now. Earlier answers checked:
   - OD-2026-10-03-007: "set up the GPU work this PC allows, through the local terminal". It was given in a local desktop session, the kind OD-2026-12-03-003 now rules out for lanes ("No lane runs as a local desktop session"). It does not settle who starts a run today.
   - OD-2026-10-03-020: training on the laptop for gate 3. It settles where, not who.
   - OD-2026-12-02-003: offered a local run or a workflow for a compute job, Jason chose "No, build workflow". A pointer toward not running work from a local session; it was a different job (a database backfill).
   - OD-2026-12-01-002 (cloud sessions on the Overwatch account), OD-2026-12-02-012 and -013 (cloud sessions on admin@): where lanes run. They concern lanes, not a GPU run on the laptop.
   - Readings, all on one axis, who presses start (INFERRED): (a) Jason starts each run by hand on the laptop, from a harness a cloud lane wrote; (b) a local session starts it, as an exception App Overwatch reads into OD-2026-12-03-003 from OD-2026-10-03-007.
   - Cloud GPU is not a reading here: OD-2026-10-03-020 chose the laptop for gate 3, and the 2026-12-03 findings did not recommend hosted cloud training. Gate 4 and 4.6 keep it. Only if the record does not settle (a) or (b) does it go to Jason, as one question.

### 2.5 For PPBF's attorney (proposed for the ACTIVE_WORK "Questions for PPBF's attorney" line; numbered ATT- so they are not confused with registry tracks)
- **ATT-1** (register A1): Do permissive code licences (MIT, BSD-2/3, Apache-2.0, PSF, MIT-CMU) used to build and run the model leave PPBF sole owner of its trained weights and app, with notice duties only?
- **ATT-2** (A2): NVIDIA CUDA EULA s1.2/s1.3 and cuDNN SLA s3:
  - Are weights trained on the RTX 2060 "your applications" owned by PPBF?
  - Does the clause on SDK output "to target a non-NVIDIA platform" restrict exporting them to the tablet?
- **ATT-3** (A3): FFmpeg is LGPL, used directly or bundled in the opencv-python and PyAV wheels. What duties apply if it is used only on the training PC, and if it is ever shipped?
- **ATT-5** (widened from register A5, because Jason's 2026-12-02 answer makes "rights" the test): What licence or agreement terms give PPBF the rights to train on boxing footage it did not film, and to own the trained models outright? For example, CC BY 4.0 video, or a written licence from another gym whose adult boxers consent.
- **ATT-4** (A13): The ppbf-platform repo is MIT-licensed. Should model code or trained weights stay out of it, or carry different terms, so PPBF keeps total right?
- **Not proposed:**
  - A4: pingouin; SciPy and statsmodels are IN instead.
  - A6–A9: about datasets that are OUT whatever the answer. A5 is now ATT-5.
  - A10–A12: App Overwatch's call (2.4 item 7).
  - The wording of A1–A13 is in the working note punch0_data_rights.md, section 3.6.
- A separate legal-information session ran on 2026-12-03 (OD-2026-12-03-005). Nothing from it is used in this plan; under that ruling nothing from it enters the build, a lane or `docs/research/` until Jason says.

## 3. Findings

Labels: OBSERVED = read in the source, or run, during this session, by the lead or one of its research sub-agents. REPORTED = a source says so and it was not checked here. INFERRED = reasoning. UNVERIFIED = could not check. PROPOSAL = a threshold or design for App Overwatch, not a decision. Examples are INVENTED.

### 3.1 What binds (quoted from OWNER_DECISIONS.md at mirror 98f31a46; not re-asked. The mirror has since been refreshed to ccfe06eb, and OD line numbers below moved by about +248 there; v4's new citations name their commit)
| Entry | Quoted text | Label |
|---|---|---|
| OD-2026-10-02-011 s2 | "PPBF builds its own pose model from nothing, trained only on its own labelled footage. No third-party pose model is its base." "No borrowed pose tool is used, not as a temporary helper either, until PPBF's own is developed." | OBSERVED |
| OD-2026-10-02-011 s1 | "The pose tool is part of the app and runs on the gym's own devices: this Windows PC, a Samsung Galaxy Tab S10, phones, and Android generally if possible." | OBSERVED |
| OD-2026-10-02-011 s3 | Training, export, computing and the acceptance test "are not designed and not approved"; "the computing cost comes back to him for a yes before anything is spent." | OBSERVED |
| OD-2026-10-02-011 s3a | "All 24 points are required, at three moments on every punch and every defence: start, contact, end." With no contact, the middle moment is "full extension". | OBSERVED |
| OD-2026-10-02-011 s4 | "The opening sentence names every kind of disagreement found, with no counts and no ranking." | OBSERVED |
| OD-2026-10-04-021, -024; OD-2026-10-07-006 r2 | A new version "drops left_ankle and right_ankle"; new studies use "the 23-point list, no ankles". 0.3 had added solar_plexus, so 0.4 has 23 points (mirror ontology.ts:479-503). The lane prompt's "24" is out of date. On live main, 0.5 keeps "0.4's 23 body points unchanged, plus the `received_punch` class" (#2350; live ontology.ts:87), and new studies are created on 0.5 (live ontology.ts:140). | OBSERVED |
| OD-2026-10-02-008 (partly replaced, index line 472) | Standing ruling used here: "**4A.** Studies already under way finish on today's labels; new studies get body points; never mixed." (OWNER_DECISIONS.md:13732-13733). Pick 8A (a pose tool pre-fills), the click range and 9A were replaced by OD-2026-10-02-011 and -10-03-006. | OBSERVED |
| OD-2026-10-02-006 | "Coaches and organization admins see it; below 5 compared clips the screen shows counts and no percentages." Labelling "is to cover the body parts of the movement". | OBSERVED |
| OD-2026-10-02-010 s2 | The Label Agreement screen "does not grade a coach or a boxer"; door wording approved: "It measures the labelling, not a coach and not an athlete." The tablet hand-over is "a labeller switch by name and a short PIN, the screen cleared between labellers ... not built". | OBSERVED |
| OD-2026-10-03-001 (H1–H8) | Hand-over rules, e.g. H4: "The PIN opens only the locked-down labelling mode." | OBSERVED |
| OD-2026-08-29-002 to -005 | The options chosen were: "A person who produced one of the two readings cannot settle the disagreement between them."; "The surface lists the submitted sets and the adjudicator chooses which two to compare."; "The newer adjudication supersedes the older; both are retained as history."; and a revision integer with "a unique index on (pair, revision)" and a translated error. All four are built (blinding.ts:358-359; comparison.ts:234; adjudication.ts:114-140). | OBSERVED |
| OD-2026-10-03-019 | "Training uses adult athletes only for now. Children are added later if the end product turns out not to work on them"; "keep training the AI step from start to finish, even once a model works". | OBSERVED |
| OD-2026-10-03-007 | "set up the GPU work this PC allows, through the local terminal"; the tablet bar is "B, the tighter bar, live speed". Overwatch took it as under 100 ms per frame; "Jason did not name a number". | OBSERVED |
| OD-2026-10-03-020, -021, -022 | "Training runs on Jason's own laptop (option A of the laptop / Azure question; line 515 asked it for gate 3)." "For the first run, Jason alone marks". "Adults only, 'to keep it simple'"; repeat marking by "another set of eyes" or by Jason on other screens and lighting. | OBSERVED |
| OD-2026-10-06-012 | "at the final purge of a person's data, everything in the SHADOW AI records that personally identifies the person is deleted; data that improves the AI and ML is kept, de-identified." "What counts as identifying ... not ruled here". | OBSERVED |
| OD-2026-09-30-002 | "Unwanted footage is ARCHIVED, not deleted"; "Archiving withdraws footage: it stops being playable, clippable, labellable and countable". | OBSERVED |
| OD-2026-10-04-003, -009; OD-2026-10-12-003 | Three rulings on tagged clips. "only coaches and the organization admin may watch tagged clips"; "a staff clip list hides the title and note of a clip whose playback a consent block stops"; "only published clips filed under that child are hidden". They govern tagged Film Study and sparring clips. Teaching footage has no consent step (next row). | OBSERVED |
| OD-2026-09-28-006 | *"Filming for teaching the ml should never be restricted."* Teaching footage "is never used to assess, coach or report on the person in it". Teach Shadow "does not re-open per-skill AI video scoring, which stays parked". | OBSERVED |
| OD-2026-10-08-009 D17 (ruling 5) | "D17: the punch-to-skill map is OK as listed; punch variations are researched and added". | OBSERVED |
| OD-2026-12-02-005 items 4–5 (App Overwatch's application under ruling 3, "NOT a new ruling of Jason's") | "named variations are coach labels, not recognizer classes"; "One receiver-side event per contact, reusing `CONTACT_RESULTS` and `CONTACT_ZONES` and linked to the puncher's event when both are labelled". | OBSERVED |
| OD-2026-10-03-006 | "body points belong to the actor of their own event"; a new "received punch" event class. | OBSERVED |
| Lane RPUNCH plan #2350 (App Overwatch GO, 2026-12-02 22:22 UTC; a lane plan's calls, not a ruling of Jason's) | The receiver's "body points are marked on this event"; its middle moment "is `contact`"; "`no_contact` is refused (a miss stays on the punch)". | OBSERVED (PR body) |
| OD-2026-10-02-016 | Seven answers: D2 A, D3 A and T4–T8. D2 A: "a punch whose landing can't be told is frozen at full extension". D3 A: lead side has a "can't tell" option. T4 A: the tool is kept "behind sign-in, never public". T5 A: withdrawn footage means "the next version is retrained without it and the old version retired". T6 A: "a point passes when the tool agrees about as well as two coaches agree with each other". T7 A: "camera angle from a fixed list". T8 B: no body size or gender yet. | OBSERVED |
| OD-2026-11-20-002 SH-07 | "C: Keep from nothing". Recorded effect: "no outside model at any step, not even as a yardstick". | OBSERVED |
| OD-2026-10-10-007 r3; OD-2026-11-28-007; OD-2026-10-02-016 s1 | Question rules: no safety, legal, medical or compliance questions to Jason; check earlier answers in any wording; "do not re-ask decided items". | OBSERVED |
| Jason, this session, 2026-12-02 | *"we can use any boxing photage that we have rights to"*. Reading in 2.2 (INFERRED). Not yet recorded in OWNER_DECISIONS (3.5-14). | OBSERVED (typed in this lane's session) |
| Jason's words of 2026-12-02, and Overwatch's reading of them | *"only use data from other people if we ckeep total right to what we build"* (REPORTED, lane prompt). Overwatch's reading: no outside pretrained model, weights or pose tool; datasets need commercial use and PPBF ownership of every model trained; unclear = OUT (INFERRED by Overwatch, open to his correction). | REPORTED |

### 3.2 What we have
Line numbers are at mirror 98f31a46 (2026-12-02 11:16Z). Live main was 99ebd74d (2026-12-03 03:11Z), 47 commits ahead, when v3 was written; v4 re-read main at 1ee92fa3 (2026-12-03 20:40Z), 13 commits further. Changes since v3 that touch the recognizer: REPLACE409 #2371 (merged as 06841b7b) makes the annotation page edit a marked event in place instead of sending a PUT the server refused with 409 (ACTIVE_WORK.md:241 at main; OBSERVED commit); the production release on ccfe06eb of the calibration-body-points, calibration-body-point-rules and calibration-received-punch migrations (OD-2026-12-03-001; REPORTED); and a received-punch defect RPUNCH reported, untested: deleting an event that another event counters or defends likely fails (ACTIVE_WORK.md:237 at main; REPORTED). The 47 commits' recognizer changes are lane RPUNCH and CL-D17FAM, shown in the last rows; in the 13 newer commits only the annotation page changed (REPLACE409). ontology.ts, annotations.ts, bodyPoints.ts, comparison.ts, qaReadModel.ts, the agreement page, the annotation page and the events route changed after the mirror, so their line numbers may have moved (OBSERVED, GitHub compare API).

Statuses come from reading code and tests. Nothing was run, so BUILT means the code and tests exist, not that anyone watched the feature work. Production counts: none read (no production access). Two dated records were found:
- "0 adjudications, 0 ties" from production run 36936700286, about 2026-10-01 (OWNER_DECISIONS.md:14471-14472; REPORTED).
- Four desk test videos archived on production on 2026-09-28 (OD-2026-09-30-002 s1; REPORTED).

The full table is in the working note punch0_inventory.md.

| Part | Where (file:line; app paths under apps/web/) | Status | Label |
|---|---|---|---|
| Ontology 0.1–0.4; new studies on 0.4 (23 points) at the mirror; on 0.5 on live main | src/server/pilot/calibration/ontology.ts:59-79, :99-102, :120, :479-503 (mirror); live :116-120, :140 | BUILT | OBSERVED |
| Moments, point states, lead side, guards, stances | ontology.ts:563, :569, :589, :623, :717, :760 | BUILT | OBSERVED |
| Event classes punch and defence; PUNCH_TYPES 6+2; DEFENSE_TYPES 13; CONTACT_RESULTS, CONTACT_ZONES, TARGET_ZONES | ontology.ts:130, :155-164, :264-278, :213, :223, :242 | BUILT | OBSERVED |
| Placement rules for each point | ontology.ts:552-557 (chin, solar plexus and gloves only) | HALF BUILT | OBSERVED |
| Fighter 1 / Fighter 2 (OD-2026-10-08-005) | ontology.ts:198; app/teach-shadow/annotation/page.tsx:1812 | BUILT | OBSERVED |
| Capture (shadow, bag, mitts, sparring); footage names nobody | src/server/pilot/captureSessions.ts:75; app/api/pilot/video/capture-session/route.ts:110 | BUILT | OBSERVED |
| Clip cutting; labelling and body-point marking screens | app/teach-shadow/cut/page.tsx:69; annotation/page.tsx:358, :420 | BUILT | OBSERVED |
| Blinding; comparison with a 100 ms window; adjudication with revisions | calibration/blinding.ts:184, :348; comparison.ts:111-132, :471; adjudication.ts:226 | BUILT | OBSERVED |
| Agreement report and Label Agreement screen (event labels only) | qaReadModel.ts:298; qaReportLoader.ts:135; app/teach-shadow/agreement/page.tsx:149 | BUILT (events) | OBSERVED |
| /admin/calibration review and adjudicate | app/admin/calibration/review/page.tsx:416; adjudicate/page.tsx:854 | BUILT | OBSERVED |
| Withdraw (archive) teaching footage, with a reason | src/server/pilot/videoArchive.ts:45-75; app/api/pilot/video/[videoId]/archive/route.ts:57 | BUILT | OBSERVED |
| Same-person blind re-mark | migration plus annotations.ts:284; no screen | HALF BUILT | OBSERVED |
| Gold / locked test set | calibration/gold.ts:56; no importer, route or screen; event labels only | HALF BUILT | OBSERVED |
| Tablet hand-over (labeller PIN) | app/api/pilot/teach-shadow/labeller-pin/route.ts:50; no screen | HALF BUILT | OBSERVED |
| De-identification at purge | src/server/pilot/shadowConversationDeidentify.ts:85-138 (SHADOW chats only) | HALF BUILT for recognizer data | OBSERVED |
| Body-point agreement (the T6 yardstick) | agreement/page.tsx:21 says "BODY POINTS ARE NOT IN IT YET" (same on live main) | NOT BUILT | OBSERVED |
| Adults-only mark; whole-boxer hold-out; fixed camera-angle list | captureSessions.ts:65-67 ("nothing here filters by age"); camera_view is free text | NOT BUILT | OBSERVED |
| Training export; training code; model; on-device runtime | 0 hits across code and every package.json | NOT BUILT in the repo | OBSERVED |
| **Received punch (live main)** | Merged 2026-12-03 00:01–02:58Z: RP-1a #2352 (ontology 0.5), RP-1b #2355 (event class), RP-2 #2357 (store and route), RP-3 #2359 (agreement link), RP-4 #2360 (annotation page; 0.5 for new studies), RP-5 #2361 and RP-6 #2362 (add-ons). The plan PR #2350 is still an open draft. Live ontology.ts:87, :116-120, :140, :632-636. | BUILT on live main, screen included; released to production 2026-12-03 (OD-2026-12-03-001) | OBSERVED (merges); REPORTED (release) |
| Restricted participant link for teaching footage (TS-ANON-01) | infra/azure/pilot_slice_postgres_capture_participants_migration.sql:1-14. The header says "a restricted control plane keeps the relationship, and only for the three uses the owner approved: verify consent, enforce withdrawal, handle safeguarding events. Nothing in Teach Shadow reads it, and it is never a model input." | Schema only; no app reader | OBSERVED (header); REPORTED (no app reader, rules reviewer's search) |
| **D17 families (live main)** | CL-D17FAM #2347, merged 2026-12-02 23:29Z: "one family each for body straights, body uppercuts and counters" in seed_training_tracks.csv. No code maps PUNCH_TYPES to a family; no family-mapping file changed on live main. | Seed fixed; no code link | OBSERVED (commit); INFERRED (no code link, from the changed-file list) |

Outside the repo (REPORTED from lane-inbox reports; `C:\Dev\ml` is outside this session's granted folders):
- **TRAIN-00:** a draft, not approved by any OD. It sets gates 0 to 5 and estimates about 10,000 marked frames and 280–500 coach-hours before a model is worth judging.
- **Gate 2:** untrained 24-point networks ran at 31–57 ms per frame on the Tab S10+ with WebGPU.
- **Gate 3, fake data only:**
  - The whole chain ran: load, train, ONNX export, speed check and report.
  - Trained models ran at 26.6–61.7 ms per frame on tablet WebGPU. fp16 shifted some answers; fp32 matched the PC.
  - The main failure was left/right foot swaps, and dropping the ankles "does NOT cure" it.
  - A re-run showed the gate-2 processor-only tablet numbers "were optimistic".

The 2026-11-20 weak spots, re-checked: TS-W1 (marking screen unreachable) and TS-W5 (no two-person capture) are fixed. TS-W2 (nothing measures "good enough"), W3 (adults-only), W4 (person hold-out), W11 (hand-over screen) and W13 (locked test set) are still true. OBSERVED.

### 3.3 Outside research (new evidence only)
Already cited in this project's 2026-11-20 findings and not repeated here:
- He, Girshick and Dollár 2019, with its small-data breakdown;
- Mathis 2019/2021;
- DeepLabCut;
- the COCO keypoint tolerances;
- Stefański 2024's 95%/49% result;
- BoxingVI's size;
- Manoharan 2025;
- Cronin 2024;
- BoxMind's misattribution in fast exchanges.

The D17 classifier table and registry A8 rows are not repeated either. Full tables, with an E-number per source, are in the working notes punch0_events_research.md (53 rows) and punch0_pose_research.md. That events note still carries two readings corrected below (E18, E27).

**Topics 1–3: training from nothing, self-supervised pretraining on own video, active learning.**
All TRANSFERRED. No study was found that trains a body-point model from nothing on boxing or combat-sport footage, pretrains on boxing video, or uses active learning for boxing keypoints. That is no evidence found, OBSERVED as searched; the searches are in punch0_pose_research.md. P-numbers are rows in punch0_pose_evidence.csv (42 claims).

*Topic 1: training from nothing on small sets.*
- **Lab animals.** TRANSFERRED.
  - SLEAP: transfer learning "does not confer advantages over the optimal randomly initialized UNet" (P1-01). OBSERVED, from scratch.
  - SLEAP: 50% of peak accuracy with 20 labelled frames, and "90% accuracy with 200 labeled frames" (P1-02). OBSERVED; that these runs started from random weights is INFERRED.
  - LEAP, from scratch: error levelled off at about 100 frames, tested on 168 frames from 7 held-out flies (P1-04). OBSERVED.
  - The DeepPoseKit paper, on the DeepLabCut model: ImageNet weights versus random start reduced error by under 0.5 px (P1-06). OBSERVED.
- **New individuals** (Horse-10, full text; new here, since the 2026-11-20 findings read only the abstract). From-scratch models trained 6× longer matched pretrained ones on the same horses, but not at 160 images, and on unseen horses they "never caught up" with pretrained ones. **Conflict within the paper:** the text says lightweight MobileNetV2s generalised no worse from scratch, but its Fig. 5 shows that even MobileNetV2-0.35 did not reach pretrained accuracy on new horses (P1-07). OBSERVED; TRANSFERRED.
- **A small human network from scratch.** Lite-HRNet-30 reached 67.2 AP on full COCO with 1.8M parameters and 0.31 GFLOPs (P1-08). That is with a large dataset, and no tablet speed was reported. OBSERVED.
- **Boxing and combat-sport datasets.**
  - ShadowPunch has shadow-boxing frames with 17-point poses (P1-11). Only the abstract was read; the PDF returned HTTP 403.
  - BoxingVI's keypoints and an MMA pose dataset's keypoints were machine-made (P1-12, P1-13; REPORTED). They cannot stand in for hand-marks, and they fall outside SH-07 C (INFERRED).
- **Conflict.** OBSERVED.
  - The DeepLabCut protocol (preprint) says the relative error "is more than 4 times lower for DeepLabCut than for LEAP", credits transfer learning, and says LEAP needs about 500 images (P1-10).
  - LEAP, DeepPoseKit and SLEAP report usable from-scratch models at about 100–200 frames (P1-01, P1-04, P1-06).
  - The studies differ in frame sizes, error measures and data.

*Topic 2: self-supervised pretraining on the organisation's own unlabelled video.*
- **Action class.** Pretraining only on each dataset's own unlabelled videos: VideoMAE on HMDB51 (3.5k clips) scored 62.6, against 18.0 from scratch, and the gap grew as data shrank (P2-01). It used 8 data-centre GPUs for the small sets (P2-02). OBSERVED; TRANSFERRED.
- **Timing.** TCC learned from scratch on 40–134 videos per action. On Penn Action phase accuracy it scored 74.68 against 50.71 supervised at 10% of labels, but trailed at full labels (77.30 vs 79.98) (P2-05). OBSERVED; TRANSFERRED. Its key events, such as "Bat hits ball", resemble PPBF's contact moment (INFERRED).
- **Points.** OBSERVED unless marked.
  - The only own-data-only result for body points is at large scale: 150K person crops (ViTPose, P2-04).
  - Small-scale gains were shown with pretrained backbones (Lightning Pose, P2-12), for hands (PeCLR, P2-11), on lab mice (B-KinD, P2-08) and on COCO with 1K labels (31.5 to 41.5 AP, P2-13). For the last two, the starting weights are not stated.
  - Unsupervised keypoint discovery (B-KinD) does not support similar-looking multiple people or heavy occlusion, per its README (P2-09; REPORTED).
- **Compute.** Published runs used 1 to 64 data-centre GPUs: B-KinD trained on one V100, VideoMAE on 8–64. Whether a small run fits a 6 GB RTX 2060 is UNVERIFIED.

*Topic 3: active learning and marking time.*
- **Human pose (MPII).** 80% of full accuracy came in 23% of the annotation time, and the click-assist interface alone saved about 33% (Liu & Ferrari, P3-01). OBSERVED; TRANSFERRED.
- **Conflict: how to pick frames.** OBSERVED.
  - On MPII at 2,000 images, uncertainty pickers led: multi-peak entropy 82.49 and VL4Pose 82.3 PCKh, against 78.05 for random.
  - In the same test, core-set (diversity) came last at 75.66, and learning-loss fell below random at 77.09 (P3-04).
  - In image classification, picking typical examples beat uncertain ones at low budgets (TypiClust, P3-05).
  - By 6,000 images the gain over random shrank to about 1–1.5 points (P3-04).
- **Cold start.** With no model yet, published tools pick the first frames by clustering: PCA plus k-means in LEAP, k-means in the DeepLabCut protocol (P3-08, P3-10). OBSERVED.
- **Conflict: machine proposals.** OBSERVED.
  - Proposals saved time in Liu & Ferrari (33%) and Click-Pose (more than 10× faster) (P3-01, P3-07).
  - Judo (boxes, not keypoints): switching from a heuristic pre-annotator to the first fine-tuned one raised time per image from 9.66 to 15.89 s, and the next version brought it back to 10.13 s. Different batches, no control, so this is weak evidence (P3-12).
- **Marking time.**
  - About 60 s per person for 14 joints (MPII, via P3-02; REPORTED) against about 230 s for 17 points (Click-Pose, P3-07).
  - Per point that is about 4.3 s and 13.5 s. For 23 points, it comes to about 99 s and 311 s per frame (INFERRED arithmetic).
  - TRAIN-00 assumes 3–6 s per tap, or 69–138 s per frame (UNVERIFIED).
- **Boxing (sensor).** The one boxing active-learning study used wrist sensors, not keypoints, and showed no random-selection control. Population: 5 adult boxers (Manoharan, P3-06). OBSERVED.
- **Event marks.** Marking one frame per action took 50 s per minute of video; start and end boundaries took 300 s (SF-Net, P3-11; kitchen video). OBSERVED; TRANSFERRED. This does not argue against the three-moment rule. It says start and end will cost more than contact (INFERRED).

*What it could mean for PPBF (all INFERRED):*
- Start gate 3 with a small specialist network trained from nothing, at SLEAP-UNet or Lite-HRNet scale (P1-01, P1-06, P1-08).
- With one gym and the same boxers, the first plateau may come at hundreds of frames, not thousands (P1-02, P1-04). But gloves, occlusion, blur and a second person were not tested, and new boxers lag far longer (P1-07). Report seen-boxer and new-boxer accuracy separately.
- Pick the first frames to mark by clustering PPBF's own frames, with random selection as the comparison (P3-04, P3-08). Switch to PPBF's own model's uncertainty only once that model exists, and test it against random on PPBF frames, because the sources conflict.
- Time every marked frame from the first one. Machine proposals saved time in two pose studies (P3-01, P3-07); the judo timings are mixed and uncontrolled (P3-12). Proposals are FUTURE anyway.
- Own-video self-supervision is strongest for timing (TCC), not point positions. It has no boxing test and its compute is unverified. Jason's 2026-12-02 answer allows it (reading INFERRED, 2.2; not yet recorded, 3.5-14), so the plan tries it as a second gate-3 arm (4.2), on footage PPBF has rights to, once the record holds that answer.

**Topic 4: punch, defence and contact events with timing.**
- **BOXING (E01, BoxMind; preprint, not peer reviewed):**
  - How coaches marked: start is the hand leaving the guard; end is full retraction.
  - A pose-based detector found punch spans at F1 0.783 at 50% time overlap.
  - "Effective" (landed cleanly, an attribute of the puncher's event): F1 0.620–0.645.
  - Target, head vs torso: F1 0.662–0.768.
  - It used a borrowed pose tool and pretrained features, and tested on 10 random rounds.
  - Population: elite broadcast rounds and national-team sparring. OBSERVED.
- **BOXING (E02, Stefański 2024, full text):** one referee labelled hit frames; 3.62% of frames were punch frames; frames were split at random. The bouts include juniors and cadets. New here: the frame share and the split. OBSERVED.
- **BOXING, no evidence found** (OBSERVED, searched): no study reports start, contact or end timing error in frames or milliseconds, and no study detects defences with timing. The searches are listed in the events working note, section 5.
- **BOXING (E04, conference abstract; search excerpt only):** per-frame hit detection at F1 93.3% on elite multi-view boxing. REPORTED.
- **BOXING, receiver-side coding (E05, Le Flao; preprint read).** This is the same study as registry A8-014 and D17 s3.6; new here is its reliability.
  - A coder re-coding the first minute of 10 rounds, at 30% speed with all angles, agreed with themself 90.2% (95% CI 74.7–96.7).
  - An IBA official, on 8 segments at full speed and on a different task, agreed 50% (95% CI 21.5–78.5).
  - The authors call both "suboptimal".
  - Population: 7 amateur boxers (4 F, 3 M), 115 sparring rounds. OBSERVED.
- **TRANSFERRED (E06, broadcast sport video):** rare events are scored as correct within ±δ frames. Scores drop sharply at δ=0 because quick events fall between frames at 25–30 fps and small labelling inconsistencies count as misses. OBSERVED.
- **TRANSFERRED (E07, cooking video):** segments are scored with segmental F1 at 10/25/50% overlap plus an edit score, because frame accuracy is dominated by long actions. OBSERVED.
- **TRANSFERRED (E08, general images):** contact labelling needed an "uncertain contact" class for 21% of pairs. OBSERVED.

**Topic 5: running models on a tablet or phone.** TRANSFERRED. Borrowed models are cited only to show what is feasible, never for use or as a yardstick.
- Native phone pose networks of 0.36–4.16 GFLOPs ran at 9.02–45.37 ms in fp16 and 15.84–85.75 ms in fp32 on a Snapdragon 865 (E10). OBSERVED.
- 8-bit integer-only inference cut run time by up to 50% (E11). OBSERVED.
- Browsers were 7.8× (mobile GPU) to 16.9× (PC CPU) slower than native. The same paper prints the PC-GPU gap as both 4.9× and 30.6× (a conflict), and it excluded WebGPU (E13). OBSERVED.
- No peer-reviewed WebGPU pose benchmark on mobile was found. PPBF's own tablet timings are the best evidence there is (REPORTED, gates 2–3).

**Topic 6: test sets that hold out whole boxers.** TRANSFERRED; no boxing study compares splits.
- E15 (phone activity data, 30 people; preprint): with whole people held out, error was 27% with 2 people and fell to 9% with 30. Mixing records gave about 2%. OBSERVED.
- E17 (inertial activity data): holding people out cut F1 by 10% and 11% on average, for KNN and decision-tree classifiers. OBSERVED.
- E18, with subjects held out: MHEALTH (GNN) fell from 97.61 to 85.46, and PAMAP2 from 90.90 to 85.50. On a smart-home dataset (Milan, RF), holding out collection dates cut 92.91 to 60.06. OBSERVED.
- **Conflict.**
  - E16: Little says subject-wise testing is "not always" a valid substitute in diagnostic applications. In the same piece, Saeb et al. reply that it remains "a much more meaningful metric".
  - E19: with 10 people, both kinds of split scored about the same (0.899 vs 0.917).
  - OBSERVED.
- Boxing papers: only BoxingVI (E03) holds out athletes; BoxMind holds out random rounds; Stefański uses random frames. INFERRED from E01–E03.

**Topic 7: agreement between coaches.** Kappa is an agreement score where 0 means chance and 1 means perfect.
- **BOXING (E28, ECU thesis; abstract only, full text embargoed to 2028; three observers, a simulated bout):**
  - Between observers: kappa 0.46–0.56 with one camera ("moderate") and 0.23–0.43 with several cameras ("fair").
  - Within each observer: 0.71–0.92 with several cameras and 0.46–0.68 with one. So same-coder agreement exceeded between-coder agreement with several cameras, and the two overlapped with one camera.
  - With headguards: between observers 0.27–0.54; within observers 0.20–0.95.
  - OBSERVED.
- **BOXING (registry):** same-observer agreement beats between-observer agreement (A8-001, A8-076). REPORTED. Registry A8-080 found no published figure for community-gym coaches. E28 and E29 used trained analysts, so that gap remains (INFERRED).
- **BOXING (E29, Chen 2026, PLoS One; 108 international elite amateur bouts, 2019–2025).** The study is in D17 s3.6 for its definitions; new here is its reliability.
  - The same analysts re-coding 20 bouts after 10 days gave ICC 0.91 for punches landed and 0.89 for accuracy.
  - Disagreements were adjudicated by consensus, then a boxing expert.
  - OBSERVED. These count-level ICCs look much better than E28's event-level kappas, but the studies and statistics differ (INFERRED).
- **BOXING (E01, BoxMind):** in its tactical-advantage check (not punch detection), the majority vote included the model itself. OBSERVED. That the model breaks 2–2 ties is INFERRED.
- **TRANSFERRED (E24):** re-annotated action boundaries overlap only 72.5% and 58.7%, and ends are worse than starts. **Conflict:** E25 judged boundary disagreement "not a significant barrier". OBSERVED.
- **TRANSFERRED (E26, simulation):** a model can exceed inter-annotator agreement when annotators are noisy, "as long as the ML model is reasonably well-specified". OBSERVED.
- **TRANSFERRED (E27, eye-disease grading):** against an adjudicated reference, model improvements showed a larger AUC gain (0.942 to 0.986) than against majority vote (0.952 to 0.986). The reference chosen changes what an improvement looks like. OBSERVED.
- **TRANSFERRED (E22, citing COCO):** a keypoint similarity of 0.85 is "the threshold above which also human annotators have a significant disagreement (around 30%)". REPORTED, as it is second-hand. It overlaps the COCO tolerance evidence already cited.

### 3.4 Data-rights register (68 entries: 19 IN, 49 OUT)
Each row's verdict follows Jason's rule as Overwatch reads it (unclear = OUT). Jason added in this session: *"we can use any boxing photage that we have rights to"*. No verdict changes: whether a licence gives PPBF those rights is a legal reading (ATT-5). A licence quote is not a legal reading; the commercial-use cells are the sub-agent's reading of the quoted text (INFERRED where marked).

Verdict marks:
- **OUT‡:** waits on ATT-2.
- **OUT†:** scored OUT by the register only because patents are unchecked. On licence alone (the lane's fields), these designs would be IN, since PPBF writes its own code and the official code is MIT/Apache. Whether an unchecked patent counts as "unclear" is App Overwatch's call (2.4 item 1).

Rows L–T and B01–B12 were checked by the data-rights sub-agent on 2026-12-02. The evidence reviewer re-checked 16 of them against the official source: 14 L–T rows plus D01 and B06. B15, B16 and M06–M10 were added after round 2 and checked by the lead against official sources; B13 and B14 were checked live in round 2. This table supersedes the working CSV; a new version of the CSV with these rows is saved beside it.

| ID | Entry | Licence | Operative text (quoted) | Commercial use | Trained weights owned by | Share-alike | Attribution | Research-only / NC | Consent of people filmed | Minors | Verdict | Label |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| L01 | Python (CPython) | PSF License Agreement (Python Software Foundation) | "PSF hereby grants Licensee a nonexclusive, royalty-free, world-wide license to reproduce, analyze, test, perform and/or display publicly, prepare …" | yes (grant has no field-of-use limit; INFERRED from quoted text) | not stated | no | licence notice kept in derivative versions | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L02 | PyTorch | BSD-3-Clause-style (PyPI expression also lists Apache-2.0, BSD-2-Clause, BSL-1.… | "Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met" | yes (no use restriction in text; INFERRED) | not stated | no | keep copyright notice and disclaimer when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L03 | torchvision | BSD 3-Clause | "BSD 3-Clause License ... Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED from text) | not stated | no | keep notice when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L04 | NumPy | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 (PyPI expression) | "Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED from text) | not stated | no | keep notice when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L05 | ONNX | Apache-2.0 | "each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, …" | yes (INFERRED from text) | not stated | no | NOTICE/licence copy when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L06 | ONNX Runtime (CPU, Python) | MIT | "MIT License Copyright (c) Microsoft Corporation Permission is hereby granted, free of charge, to any person obtaining a copy of this software" | yes (INFERRED from MIT text) | not stated | no | keep notice when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L07 | onnxruntime-gpu | MIT (package); CUDA/cuDNN extras are NVIDIA-proprietary | PyPI classifier "License :: OSI Approved :: MIT License"; requires_dist: "nvidia-cuda-runtime~=13.0; extra == \"cuda\"", "nvidia-cudnn-cu13~=9.0; … | yes for the MIT package; GPU path inherits NVIDIA terms (L11/L12) | not stated | no | keep notice when redistributing | no | n/a (code) | n/a (code) | OUT‡ | OBSERVED |
| L08 | onnxruntime-web | MIT | npm registry field "license": "MIT" (repository field still points to github.com/Microsoft/onnxruntime, now 404) | yes (INFERRED from MIT) | not stated | no | keep notice when redistributing | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L09 | jsDelivr CDN (cdn.jsdelivr.net) | jsDelivr Terms of Use + Privacy Policy | Terms: "using jsDelivr CDN is free for both personal and commercial use"; Privacy: Usage Data "may include information such as your computer's … | yes | not applicable (serves third-party files; content 'must conform to the terms of the service from which it was retrieved') | no | none stated | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L10 | ONNX Runtime Mobile / Android (onnxruntime-android) | not read for the Android package (Maven POM not fetched); ONNX Runtime itself i… | ORT Privacy.md: "Android and iOS retain the SDK's platform device IDs"; official builds collect telemetry on Android | unclear (package licence not read) | not stated | no | not stated | no | n/a (code) | n/a (code) | OUT | UNVERIFIED |
| L11 | NVIDIA CUDA Toolkit (runtime libraries) | NVIDIA Software License Agreement + CUDA Toolkit Supplement (proprietary) | §1.3: "You hold all rights, title and interest in and to your applications"; §1.2: "You may not reverse engineer, decompile or disassemble any … | yes for applications built with the SDK (§1.1.1 grant) | not stated (text covers 'your applications'; NVIDIA keeps the SDK 'and its modifications and derivative works') | no (and SDK may not be put under an open-source licence, §1.2) | distribution notice if redistributing SDK parts (§1.1.2) | no | n/a (code) | n/a (code) | OUT‡ | OBSERVED |
| L12 | NVIDIA cuDNN | NVIDIA Software License Agreement + cuDNN Supplement (proprietary) | §3.2: "You hold all rights, title and interest in and to your applications and your derivative works of the sample source code delivered in the SDK" | yes for applications (grant section) | not stated | no | distribution notice if redistributing | no | n/a (code) | n/a (code) | OUT‡ | OBSERVED |
| L13 | OpenCV (library source) | Apache-2.0 | "each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license" | yes (INFERRED from text) | not stated | no | NOTICE/licence copy | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L14 | opencv-python / opencv-python-headless wheels | MIT (packaging scripts) + Apache-2.0 (OpenCV) + bundled FFmpeg LGPLv2.1 (+ Qt L… | "All wheels ship with [FFmpeg](http://ffmpeg.org) licensed under the [LGPLv2.1]" (README markdown; link target after LGPLv2.1 removed) | unclear (LGPL component duties) | not stated | yes, weak copyleft (LGPL) on the bundled FFmpeg | third-party notices | no | n/a (code) | n/a (code) | OUT | OBSERVED |
| L15 | FFmpeg | LGPL-2.1-or-later; optional parts GPL-2.0-or-later | "Most files in FFmpeg are under the GNU Lesser General Public License version 2.1 or later ... Some optional parts of FFmpeg are licensed under the …" | unclear (copyleft duties; codec patents not covered, see L11 §2.4 for NVIDIA's parallel note) | not stated | yes (LGPL; GPL if GPL parts enabled) | licence + source offer duties | no | n/a (code) | n/a (code) | OUT | OBSERVED |
| L16 | PyAV (av) | BSD-3-Clause (bindings); bundled FFmpeg DLLs with no FFmpeg licence file in the… | METADATA: "License-Expression: BSD-3-Clause"; "Binary wheels are provided on [PyPI][pypi] for Linux, macOS, and Windows with FFmpeg bundled." | unclear (bundled FFmpeg build licence not stated in wheel) | not stated | unclear (FFmpeg build config not stated) | BSD notice | no | n/a (code) | n/a (code) | OUT | OBSERVED |
| L17 | Pillow | MIT-CMU (HPND) | "Permission to use, copy, modify and distribute this software and its documentation for any purpose and without fee is hereby granted" | yes ('for any purpose') | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L18 | LiteRT (formerly TensorFlow Lite) | Apache-2.0 | "each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license" | yes (INFERRED) | not stated | no | NOTICE | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L19 | Albumentations (original) | MIT | LICENSE: "MIT License"; README: "This repository is no longer actively maintained." | yes (INFERRED from MIT) | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L20 | AlbumentationsX | AGPL-3.0-only, or paid commercial licence | PyPI "License-Expression: AGPL-3.0-only"; README badge "Commercial License available" | only under the paid licence (README); AGPL otherwise | not stated | yes, strong (AGPL-3.0) | AGPL notices | no | n/a (code) | n/a (code) | OUT | OBSERVED |
| L21 | Kornia | Apache-2.0 | "each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license" | yes (INFERRED) | not stated | no | NOTICE | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L22 | scikit-learn | BSD-3-Clause | "Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED) | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L23 | statsmodels | BSD-3-Clause | "Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED) | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L24 | SciPy | BSD-3-Clause | "Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED) | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L25 | pingouin | GPL-3.0 | "GNU GENERAL PUBLIC LICENSE Version 3, 29 June 2007" | allowed under GPL terms; duties unclear for PPBF's use | not stated | yes, strong (GPL-3.0) | GPL notices | no | n/a (code) | n/a (code) | OUT | OBSERVED |
| L26 | pycocotools (COCO API) | BSD-2-Clause (FreeBSD) | "Redistribution and use in source and binary forms, with or without modification, are permitted" | yes (INFERRED) | not stated | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| L27 | ppbf-platform repository LICENSE | MIT, "Copyright (c) 2026 Punxsy Prominence Nonprofit" | "Permission is hereby granted, free of charge, to any person obtaining a copy of this software ... to deal in the Software without restriction" | yes, for anyone who obtains a copy | PPBF owns; but anything committed under this MIT licence may be reused by anyone who obtains a copy (INFERRED) | no | keep notice | no | n/a (code) | n/a (code) | IN | OBSERVED |
| D01 | COCO keypoints (2017) | Annotations: CC BY 4.0; images: Flickr Terms of Use | "The annotations in this dataset along with this website belong to the COCO Consortium and are licensed under a Creative Commons Attribution 4.0 …" | annotations yes (CC BY); images unclear (per-image Flickr terms) | not stated | no (CC BY) | yes (CC BY) | not stated as research-only | not stated on terms page | not stated | OUT | OBSERVED |
| D02 | MPII Human Pose | "Simplified BSD" with a research-purposes statement | "We are making the annotations and the corresponding code freely available for research purposes. If you would like to use the dataset for any other …" | no without contacting authors | not stated | no | not stated | yes (research purposes) | not stated (images 'extracted from a YouTube video', REPORTED) | not stated | OUT | REPORTED |
| D03 | CrowdPose | none stated in official repo | Official README has Citation, Code, Dataset and Results sections and no licence text; GitHub licence API returns none. | unclear | not stated | no | not stated | REPORTED academic-only by a third-party paper (arXiv 2011.11232: 'released for academic research only') | not stated | not stated | OUT | OBSERVED |
| D04 | AI Challenger (human keypoint detection, 2017) | no licence found | Official GitHub README points to challenger.ai and states no licence. | unclear | not stated | no | not stated | no | not stated | not stated | OUT | UNVERIFIED |
| D05 | PoseTrack 2017/2018 | not found from source (posetrack.net blocked) | PoseTrack21 paper: PoseTrack 2017 'is no longer available due to ethics issues' | unclear | not stated | no | not stated | no | not stated; withdrawn for 'ethics issues' (REPORTED) | not stated | OUT | REPORTED |
| D06 | PoseTrack21 | signed data agreement (not read); repo code MIT | README: "Please note that we require a (digitally) handwritten signature." Paper: dataset 'will be only for research purposes' | no (research purposes, REPORTED) | not stated | no | not stated | yes (REPORTED) | not stated | not stated | OUT | OBSERVED (README); REPORTED (paper) |
| D07 | Human3.6M | Human3.6M academic licence | "GRANT OF LICENSE FREE OF CHARGE FOR ACADEMIC USE ONLY Licenses free of charge are limited to academic use only." | no | not stated | no | not stated | yes (academic only) | not stated in excerpt; subjects were 'professional men and women actors' (REPORTED, paper excerpt) | not stated | OUT | REPORTED |
| D08 | Penn Action | none stated on official page | Official page text: dataset description, download link, citation, contact; no licence text in the excerpt | unclear | not stated | no | not stated | no | not stated | not stated | OUT | REPORTED |
| D09 | Kinetics (400/600/700) | CC BY 4.0 (for the dataset of links/labels) | "The kinetics dataset is licensed by Google Inc. under a Creative Commons Attribution 4.0 International License." | links/labels yes (CC BY); underlying YouTube videos unclear | not stated | no | yes | no | not stated | not stated | OUT | REPORTED |
| D10 | FineGym | CC BY-NC 4.0 (REPORTED by third parties) | ICLR 2025 data-provenance table lists "FineGym / CC BY-NC 4.0" | no (NC, REPORTED) | not stated | no | not stated | yes (REPORTED) | not stated | not stated | OUT | REPORTED |
| B01 | Olympic Boxing Punch Classification Video Dataset (Kaggle) | custom non-commercial | "The data is for use in non-commercial settings: in academic institutions for teaching and research purposes and in non-profit research …" | no | not stated | no | not stated | yes | not stated in excerpt; companion page says the university's legal department was asked about publishing (REPORTED) | yes: recorded at a league 'of youngsters, cadets and juniors' (REPORTED, companion Kaggle page) | OUT | REPORTED |
| B02 | Olympic Boxing Video Dataset (unlabeled) (Kaggle) | custom non-commercial | "The data is for use in non-commercial settings: in academic institutions for teaching and research purposes and in non-profit research …" | no | not stated | no | not stated | yes | not stated; legal-department interpretation requested (REPORTED) | yes (same youth league, REPORTED) | OUT | REPORTED |
| B03 | BoxingVI | none stated | Official README: dataset description and Google Drive download link; no licence text. GitHub licence API: none. | unclear | not stated | no | not stated | no | not stated; source videos are public YouTube uploads; paper reproduces thumbnails 'under the Fair Use Policy of YouTube' (REPORTED) | not stated | OUT | OBSERVED |
| B04 | serp-ai/boxing-punch-recognition-dataset | none stated | README: "create a dataset of labeled punches from professional boxing matches"; no licence file (GitHub API). | unclear | not stated | no | not stated | no | not stated (broadcast match footage) | not stated | OUT | OBSERVED |
| B05 | balezz/Punch_DL (karate and boxing) | none stated | README: "`MoveNetExtractKeypoints.ipynb` - keypoints extraction for punch videos"; no licence (GitHub API). | unclear | not stated | no | not stated | no | not stated | not stated | OUT | OBSERVED |
| B06 | Boxing punch data (Zenodo 10.5281/zenodo.14965635) | CC BY 4.0 | Zenodo record license id "cc-by-4.0"; description: "IMU (Inertial Measurement Unit) sensor data ... collected from elite boxers" | yes (CC BY) | not stated | no | yes | no | not stated | not stated | OUT | OBSERVED |
| B07 | Force-plate and IMU recordings of jab, cross, lead hook and rear hook… | CC BY 4.0 | "Data were collected with ethics approval KE-O/4/2022 (Jan Długosz University) and written informed consent." | yes (CC BY) | not stated | no | yes | no | written informed consent (OBSERVED); not filmed | not stated | OUT | OBSERVED |
| B08 | Kinetic Differences Between Orthodox and Southpaw Stances (Zenodo 10.… | CC BY 4.0 | "All participants gave informed consent. The study was approved by the Human Subjects Research Committee of Jan Długosz University (KE-O/4/2022)." | yes (CC BY) | not stated | no | yes | no | informed consent (OBSERVED); not filmed | not stated | OUT | OBSERVED |
| B09 | Kinetic assessment of straight punch (Zenodo 10.5281/zenodo.10729180) | CC BY 4.0 | Zenodo license id "cc-by-4.0"; "The original dataset included participant surnames, but these have been replaced with unique numerical identifiers" | yes (CC BY) | not stated | no | yes | no | not stated | not stated | OUT | OBSERVED |
| B10 | Biomechanics of punching - effective mass (Zenodo 10.5281/zenodo.1496… | CC BY 4.0 | Zenodo license id "cc-by-4.0"; "raw sensor data, processed summary statistics, and analysis scripts" | yes (CC BY) | not stated | no | yes | no | not stated | not stated | OUT | OBSERVED |
| B11 | Kickboxing Techniques IMU Dataset (Figshare 10.6084/m9.figshare.32310… | CC BY 4.0 | DataCite rights "Creative Commons Attribution 4.0 International"; "age range 21-61 years" | yes (CC BY) | not stated | no | yes | no | not stated in record | no (age range 21-61, OBSERVED) | OUT | OBSERVED |
| B12 | Factors Influencing Punching Force (Abertay 10.57995/qxp2-jc75) | CC BY 4.0 | DataCite rights "Creative Commons Attribution 4.0 International"; "Seventeen participants (15 male, 2 female), aged 18 to 50" | yes (CC BY) | not stated | no | yes | no | not stated in record | no (aged 18 to 50, OBSERVED) | OUT | OBSERVED |
| T01 | MediaPipe / BlazePose | Apache-2.0 (code) | GitHub licence: Apache-2.0; LICENSE contains "Grant of Copyright License" | yes (code) | not stated | no | not stated | no | not stated | not stated | OUT | OBSERVED |
| T02 | MoveNet | Apache 2.0 (model card) | Model card: "This model follows Apache 2.0." | yes (stated licence) | not stated | no | not stated | no | not stated | not stated | OUT | REPORTED |
| T03 | OpenPose | CMU academic / non-profit non-commercial licence | "ACADEMIC OR NON-PROFIT ORGANIZATION NONCOMMERCIAL RESEARCH USE ONLY" | no (separate commercial licence via FlintBox per README) | not stated | no | not stated | yes | not stated | not stated | OUT | OBSERVED |
| T04 | MMPose / RTMPose | Apache-2.0 (code); pretrained weights' training-data terms not checked | GitHub licence: Apache-2.0 | yes (code) | not stated | no | not stated | no | not stated | not stated | OUT | OBSERVED |
| T05 | Ultralytics YOLO-pose | AGPL-3.0 (or paid enterprise licence) | "GNU AFFERO GENERAL PUBLIC LICENSE Version 3, 19 November 2007" | under AGPL duties only | not stated | yes, strong (AGPL) | not stated | no | not stated | not stated | OUT | OBSERVED |
| M01 | SimpleBaseline heatmap head (Xiao, Wu, Wei 2018) | paper; official code MIT (repo archived) | Official code LICENSE: "Permission is hereby granted, free of charge, to any person obtaining a copy of this software" | code yes (MIT); method: patent not checked | not stated | no | not stated | no | not stated | not stated | OUT† | OBSERVED |
| M02 | ResNet (He et al. 2015) | paper; official code MIT | KaimingHe/deep-residual-networks LICENSE: "Permission is hereby granted, free of charge" | code yes (MIT); method: patent not checked | not stated | no | not stated | no | not stated | not stated | OUT† | OBSERVED |
| M03 | MobileNetV2 (Sandler et al. 2018) | paper; reference code in tensorflow/models (Apache-2.0 file; GitHub reports NOA… | tensorflow/models LICENSE: "Apache License Version 2.0, January 2004" | code yes (Apache-2.0); method: patent not checked | not stated | no | not stated | no | not stated | not stated | OUT† | OBSERVED |
| M04 | HRNet (Sun et al. 2019) | paper; official code MIT | leoxiaobin/deep-high-resolution-net.pytorch LICENSE: "Permission is hereby granted, free of charge" | code yes (MIT); method: patent not checked | not stated | no | not stated | no | not stated | not stated | OUT† | OBSERVED |
| M05 | AdamW optimiser (Loshchilov & Hutter) | paper; implementation ships in PyTorch (L02, BSD-style) | arXiv title: "Decoupled Weight Decay Regularization" | code yes (PyTorch licence); method: patent not checked | not stated | no | not stated | no | not stated | not stated | OUT† | OBSERVED |
| B13 | Olympic Boxing Fight Video Dataset (Zenodo 10.5281/zenodo.21295125, 2026) | CC BY 4.0 (record licence id "cc-by-4.0") | Licence field of the record: "cc-by-4.0"; description: "official 2021 boxing league event held in Szczyrk, Poland, featuring schoolboy, junior, and youth categories" | yes (CC BY) | not stated | no | yes | no | not stated; faces blurred (MogFace) on the university legal department's interpretation (REPORTED by evidence reviewer) | yes: schoolboy, junior and youth categories | OUT | OBSERVED (lead, Zenodo API) |
| B14 | BoxingWeb (github.com/gouba2333/BoxingWeb; BoxMind data) | none found (GitHub API licence: null; no LICENSE file in repo root) | README points to a LICENSE file that is not in the repo (REPORTED by reviewer; lead OBSERVED no LICENSE file) | unclear | not stated | unclear | unclear | unclear | not stated | not stated | OUT | OBSERVED (lead, GitHub API) |
| M06 | Lite-HRNet (Yu et al. 2021; official code github.com/HRNet/Lite-HRNet) | Apache-2.0 (official code) | GitHub licence: Apache-2.0; LICENSE begins "Copyright 2018-2020 Open-MMLab. All rights reserved. Apache License" | yes (Apache-2.0; INFERRED from licence name) | not stated | no | licence notice kept | no | n/a (method) | n/a (method) | OUT† | OBSERVED (lead, GitHub API) |
| M07 | SLEAP UNet (Pereira et al. 2022; official code github.com/talmolab/sleap) | BSD-3-Clause-Clear (official code) | "NO EXPRESS OR IMPLIED LICENSES TO ANY PARTY'S PATENT RIGHTS ARE GRANTED BY THIS LICENSE." | yes (BSD; INFERRED) | not stated | no | licence notice kept | no | n/a (method) | n/a (method) | OUT† | OBSERVED (lead, LICENSE text) |
| M08 | TCC timing loss (Dwibedi et al. 2019; code in google-research/google-research) | Apache-2.0 (repository) | GitHub licence of google-research/google-research: Apache-2.0 | yes (Apache-2.0; INFERRED) | not stated | no | licence notice kept | no | n/a (method) | n/a (method) | OUT† (patents unchecked) | OBSERVED (lead, GitHub API); note: training on unlabelled footage rests on Jason's 2026-12-02 answer, reading INFERRED (2.2), not yet recorded (3.5-14) |
| M09 | Uncertainty frame choice: multi-peak entropy, VL4Pose (Shukla et al. 2022; code github.com/meghshukla/ActiveLearningForHumanPose) | AGPL-3.0 (code repo; README: "official implementations for three algorithms: LearningLoss++, EGL++ and VL4Pose") | GitHub licence: AGPL-3.0 | code: AGPL copyleft; method: PPBF would write its own | not stated | code: yes (AGPL) | code: yes | no | n/a (method) | n/a (method) | OUT (code: AGPL); method OUT† | OBSERVED (lead, GitHub API and README) |
| M10 | Clustering frame choice: PCA plus k-means, as in LEAP and the DeepLabCut protocol | textbook methods; implementation in scikit-learn (L22, BSD-3-Clause) | scikit-learn GitHub licence: BSD-3-Clause | yes (via L22) | n/a: it only chooses which frames a coach marks and trains nothing | no | licence notice kept (L22) | no | n/a (method) | n/a (method) | IN | OBSERVED (licence); INFERRED (verdict) |
| B15 | ShadowPunch (shadow-boxing frames with 17-point poses; openreview.net/forum?id=Jq8HYNZG9s) | not read (PDF returned HTTP 403; abstract only) | not read | unclear | not stated | unclear | unclear | unclear | not stated | not stated | OUT | UNVERIFIED |
| B16 | MMA Fighter Pose Estimation Dataset (Mendeley, doi 10.17632/c456bnk8bm.2) | CC BY-NC-SA 4.0 (DataCite rights field) | DataCite rights: "Creative Commons Attribution Non Commercial Share Alike 4.0 International" | no (non-commercial) | not stated | yes (SA) | yes | yes (NC) | not stated (UFC broadcast images) | not stated | OUT (non-commercial; keypoints machine-made with a pretrained YOLO pose model, against SH-07 C) | OBSERVED (lead, DataCite API) |

Also found:
- The official GitHub repository microsoft/onnxruntime returns 404. The lead re-checked this through the GitHub API on 2026-12-02 (OBSERVED). The PyPI and npm packages are still served (OBSERVED by the sub-agent). This is a source-audit risk, not a licence change.
- The lead re-read the NVIDIA texts in the saved EULA copy (OBSERVED):
  - s1.3: "You hold all rights, title and interest in and to your applications and your derivative works of the sample source code delivered in the SDK, including their respective intellectual property rights, subject to NVIDIA's rights under Section 1.3.1."
  - s1.2: "You may not reverse engineer, decompile or disassemble any portion of the output generated using SDK elements for the purpose of translating such output artifacts to target a non-NVIDIA platform."
  - The word "weight" does not appear on the page (evidence reviewer, OBSERVED).
- Consent of the people filmed: no outside dataset states it.
- Minors: B13 (Zenodo) states schoolboy, junior and youth categories. B01 (Kaggle) is the same league's footage (REPORTED).

### 3.5 Conflicts (shown, not reconciled)
1. **CUDA.** Jason approved installing "PyTorch with CUDA" (OD-2026-10-03-007 s1). Under the "unclear = OUT" reading, CUDA waits on ATT-2. OBSERVED, both sides.
2. **Network designs.** The gate-2/3 networks use ResNet-18, MobileNetV2, a SimpleBaseline head and AdamW. The register scores them OUT on unchecked patents; on licence alone they would be IN. OBSERVED.
3. **Phones.** "phones" in OD-2026-10-02-011 s1 (OBSERVED), against "Skip phone completely" in the gate-2 report (REPORTED). The phone skip is not in OWNER_DECISIONS.md.
4. **Split unit.** TRAIN-00 and the gate-3 export contract split by capture session (REPORTED). Topic 6 evidence says to hold out people (OBSERVED). Teaching footage names nobody, so there is no person field the model pipeline may use; the restricted participant link is "never a model input" (3.2).
5. **Point count.** "24" appears in the lane prompt, OD-2026-10-02-011 and the gate-3 contract ("exactly 24 points"); 0.4 and 0.5 have 23. OBSERVED.
6. **Speed bar.** TRAIN-00 says "under 1 second"; OD-2026-10-03-007 rules live speed, and 100 ms is Overwatch's figure. OBSERVED.
7. **How much data.** TRAIN-00 estimates about 10,000 frames (REPORTED). Grok's review says "the 10,000 figure is not evidence for this task" (REPORTED). He et al. 2019 found from-scratch training matched pretraining on COCO "even when using only 10% of the training data" but broke down at 1k images; those small-data runs were detection box AP, not keypoints (TRANSFERRED; REPORTED from the 2026-11-20 findings).
8. **Head vs body.** D17 found "No peer-reviewed classifier" that separates them. One preprint classifies head vs torso target at F1 0.66–0.77 with borrowed tools (E01). OBSERVED.
9. **Two licences, same footage.** The 2021 Szczyrk league video is CC BY 4.0 on Zenodo (B13, OBSERVED) and non-commercial on Kaggle (B01, REPORTED). Either way it is OUT, because it films minors.
10. **Two readings of CC BY.** App Overwatch classed CC BY material as `open_licence` for text excerpts (OD-2026-11-29-002, R8 Q4). The register holds CC BY training data at OUT, pending A5, because CC BY does not say who owns trained models. No verdict changes: the CC BY sets are sensor-only or film minors. OBSERVED.
11. **Camera set-up.** In E28, several cameras raised same-coder agreement but lowered between-coder agreement. OBSERVED.
12. **Scoring is parked; recognition is not.** ACTIVE_WORK.md:318: "per-skill AI video scoring (punch detection, footwork, etc.) is parked for Phase 2+ ... Teach Shadow teaches recognition only". The event models in 4.3 are recognition on teaching footage. They never score the person and are not used on Film Study. Quote OBSERVED; the reading is INFERRED.
13. **Stale records.**
    - ACTIVE_WORK.md:163 says the received punch is "Not built"; RP-1a to RP-6 have since merged. :224 (the Backbone list row) says "Not started (2026-12-02)", at the mirror and at main.
    - At main 1ee92fa3: ACTIVE_WORK.md:234 says the received punch is merged with "none released", but OD-2026-12-03-001 records the release; :236 says PUNCH-0 is "Not started as of Backbone note 72 (REPORTED)", but draft PR #2364 is open; :241 says REPLACE409 is "Open", but #2371 merged.
    - ACTIVE_WORK.md:294 lists the punch-family map as open (ruled by D17).
    - ACTIVE_WORK.md:89 says agreement covers 0.1 only, but the loader has no version filter (INFERRED from code).
    - The mirror's D17 file is the pre-fix version (git blob, LF, sha256[:16] b49199ba1cfbc352). The fixed copy, 75569220ff7b6dfa, is listed as owed (OVERWATCH-HANDOFF-LIVE.md:50). OD-2026-12-02-005 items 4–5 rest on the pre-fix file; per the evidence reviewer, the fix changes the s1 INFERRED note and adds a "Recorded outcome" paragraph (REPORTED).
    - OBSERVED unless marked.
14. **A newer answer widens a recorded ruling, and the record has not taken it.** OD-2026-10-02-011 s2 records "trained only on its own labelled footage". Jason, 2026-12-02: *"we can use any boxing photage that we have rights to"*, OBSERVED by this lane in its own session (2.2). The record's entry for PUNCH-0 says: "A further reported line about boxing footage PPBF holds rights to appears only inside a research findings file and in no transcript this writer could read; it is not recorded here, and OD-2026-10-02-011 is not widened by this entry." (OD-2026-12-02-016; OWNER_DECISIONS.md:903 at main 1ee92fa3.) This plan applies the newer answer (reading INFERRED); the record does not. Until Overwatch confirms it with Jason and records it, s2's wording stands in the record, and the pretraining arm waits.
15. **Where laptop training runs.** OD-2026-10-03-020 (laptop for gate 3) and OD-2026-10-03-007 ("through the local terminal") against OD-2026-12-03-003 ("No lane runs as a local desktop session"; OWNER_DECISIONS.md:797 at main). OBSERVED, both sides. Whether a training run counts as a build lane is App Overwatch's reading (2.4 item 9).
16. **"PPBF's own code".** Register L03 records that the gate-2 lanes called torchvision constructors with `weights=None`, while register M02 and M03 say PPBF writes its own code from the paper. No outside weights or pose tool is involved either way. OBSERVED, both rows; not reconciled here.

## 4. What it could change in the app: the plan (proposals, not specs)

### 4.1 The pipeline, stage by stage
| # | Stage | Binds | Now | Proposal |
|---|---|---|---|---|
| 1 | Capture: adults film shadow, bag, mitts and sparring takes | OD-2026-10-03-019/-022; T7 A; OD-2026-09-28-006 r2 | Built, but there is no adults-only mark, boxer grouping or angle list | Add a way to record that a take shows adults only, a way to group one boxer's takes without naming them, and the fixed angle list. Film each boxer on 2+ days and from 2+ angles (PROPOSAL; INFERRED from topic 6, where held-out people and dates cut scores: E15, E18). FUTURE: rights-cleared adult footage from elsewhere, such as another gym under a written licence, to add distinct boxers (P1-07; ATT-5). |
| 2 | Hand-marking: 23 points at start, contact and end on every punch and defence; Fighter 1/2; received punches | OD-2026-10-02-011 s3a; OD-2026-10-03-006; #2350 | Built (0.4 at the mirror; 0.5 with the received punch on live main) | Jason marks gate-1 events now on adult takes, with minutes per event recorded, because the TRAIN-00 hours are assumptions. |
| 3 | Agreement and adjudication: same-coach and two-coach marks, compared per point and moment | OD-2026-08-29-002..005; T6 A; OD-2026-10-02-010 s2; OD-2026-10-02-011 s4 | Built for events; not built for body points | Body-point agreement with same-coach and two-coach kept apart (E28, E05). Error is measured against body size, with a fallback when the neck is hidden (TS-W8). The 100 ms window is tuned on real double marks (A-Q10c). |
| 4 | Locked test set: adjudicated events from held-out boxers, never trained on | T6 A; E27 | Gold half built (events only) | Gold for body points, with whole boxers held out. |
| 5 | De-identified export: frames plus a manifest to the laptop | OD-2026-10-03-020; OD-2026-09-30-002; T5 A; 2.4 items 4–5 | Not built (the gate-3 contract exists outside the repo) | An operator-run export of the gate-3 manifest, updated to 23 points. It takes only adult-confirmed, non-withdrawn takes, carries no names or account IDs, uses boxer groups only, and keeps a log of what went out. Each export names the frame-preparation version it assumes, and keeps "seen but hidden" points distinct from "not marked" ones (2026-12-03 findings, X9, C5). |
| 6 | Training on the laptop: random start; heatmap and visibility head; learning curve | OD-2026-10-02-011; SH-07 C; OD-2026-10-03-020 | Fake data only (REPORTED) | Gate 3: a small specialist network trained from nothing, at SLEAP-UNet or Lite-HRNet scale (P1-01, P1-08). Second arm (PROPOSAL; allowed by Jason's 2026-12-02 answer (reading INFERRED, 2.2; not yet recorded, 3.5-14); runs only once the record holds it): the same network first pretrained on PPBF's own unmarked adult footage (P2-01, P2-05). Train at 250/500/1,000/1,500 frames (TRAIN-00), testing with whole boxers held out. PROPOSAL: keep training code and weights out of the MIT repo until ATT-4 is answered. Training uses PPBF's own PyTorch code (with torchvision constructors at `weights=None`, register L03; conflict 3.5-16), not an outside pose framework, and marking stays in the app, not an outside labelling tool (2026-12-03 findings, options A vs B and C). Who starts a run: 2.4 item 9. |
| 7 | Evaluation per point, moment, angle and boxer; never one overall number | T6 A; OD-2026-10-02-006 | Not built | Gates in 4.2. |
| 8 | Event models: start, contact and end from pose sequences; families by rule | D17; OD-2026-12-02-005; ACTIVE_WORK.md:318 | Not built | 4.3. Recognition on teaching footage only. |
| 9 | On-device (FUTURE): tablet first, then PC, then phones | OD-2026-10-02-011 s1; OD-2026-10-03-007; T4 A | Speed shown on fake models (REPORTED) | PROPOSAL: self-hosted onnxruntime-web (IN) on WebGPU in fp32, behind sign-in; no CDN. Before any model is switched on: one written frame-preparation rule shared by the laptop and the app, or frame preparation built into the model itself (H7); a parity test on fixed clips (laptop and app outputs agree within a tolerance); fp32 before fp16; and a model version record. The findings put the main risk at this hand-over (their reading; H1–H6, H9–H10; TRANSFERRED); conversion evidence conflicts (their K7, K8). |
| 10 | Coach review (FUTURE): coaches see machine proposals on teaching footage and correct them | OD-2026-10-02-011 s3 (proposals undesigned, the architect's); OD-2026-09-28-006 | Not built | Proposals never look like coach marks. Corrections feed the next round. Output is never used to assess the person filmed. |
| 11 | Feedback loop: retrain step by step; withdrawn footage means retrain and retire | OD-2026-10-03-019 r2; T5 A | Not built | The first frames to mark are picked by clustering PPBF's own frames, with random selection as the comparison (P3-04, P3-08). PPBF's own model's uncertainty is used only once that model exists, and is tested against random. Each model version records which takes it learned from, so a withdrawal can retire it. Coach corrections of machine proposals leave only through the governed export (2026-12-03 findings, section 4 item 7). |

### 4.2 Evaluation gates (every threshold is a PROPOSAL for App Overwatch)
| Gate | Go if (PROPOSAL) | Grounding |
|---|---|---|
| G1 marking measured | About 20 adult events marked by Jason. Re-marks come from a second coach under their own sign-in now, and from Jason on another screen and lighting once the re-mark screen ships. Report minutes per event and per-point spread, same-coach and two-coach apart, never as a coach's score. | TRAIN-00 gate 1 (REPORTED); OD-2026-10-03-022; OD-2026-10-02-010 s2; E28 |
| G2 speed | Done on untrained and fake-trained models (REPORTED). Re-check on the first real model. | Gate-2 and gate-3 reports |
| G3 first real training | As many distinct adult boxers as possible, each filmed on 2+ days; results reported per held-out boxer. Gate-3 results are not read with fewer than 8 boxers. Seen-boxer and new-boxer accuracy are reported separately (P1-07). If the second arm runs, the own-video pretrained model is kept only if it beats the blank start on the same held-out boxers. Go if the error still falls from 1,000 to 1,500 frames and the projection to the two-coach bar fits the marking time Jason can give. | TRAIN-00 gate 3; E15, where error fell as more people were included (the "8" is INFERRED) |
| G4 spend | Jason's yes on a priced plan | OD-2026-10-02-011 s3 |
| G5 acceptance | On the locked, adjudicated set of held-out boxers, each point passes when its error is within the two-coach spread for that point. Reported per moment, angle, stance and boxer. Fewer than 5 cases show as counts, never as percentages or "passed". | T6 A; OD-2026-10-02-006; TRAIN-00 s F |
| Events | Start, contact and end each correct within ±δ frames, where δ is the two-coach timing spread from G1; scored per event type and per boxer. | E06, E07, E24 |
| Received punch | Contact result (clean, glancing, guard or non-target, with "probable" or "uncertain" certainty) and zone, compared with two coaches. There is no "missed" on a received punch. | #2350; OD-2026-12-02-005 item 5; E08 |
| On-device (FUTURE) | Under 100 ms per frame on the Tab S10, fp32 WebGPU, trained model, with the video still playing smoothly (untested so far) | OD-2026-10-03-007 (Overwatch's figure); gate 3 |

### 4.3 Punch, defence and received-punch events, and the D17 map
- **Classes.** The recognizer's classes are the six PUNCH_TYPES plus "other" and "unclassifiable", and the 13 DEFENSE_TYPES. Named variations stay coach labels (OD-2026-12-02-005 item 4).
- **Families come from a fixed rule, not from ML** (same item):
  - A body target goes to Body Attack.
  - A counter thrown after a defence goes to Defense-to-Counter.
  - A counter thrown into the opponent's punch goes to the family of the punch thrown.
  - The rule needs the target zone and the event sequence. No peer-reviewed head-vs-body classifier exists (D17 s1). One preprint reaches F1 0.66–0.77 (E01). Body Attack therefore rests on the coach's target label for now. NOT SURE.
- **Received punch** is lane RPUNCH's (#2350; built on live main): one event per contact on the receiver, linked to the puncher's event "when both are labelled". RPUNCH keeps received events out of Teach coverage. Whether the recognizer later learns a received-punch class is open, and is the architect's call (INFERRED).
- **Event timing.** Contact is scored as a moment (E06); start-to-end as a span (E07, E01). "End" is expected to be the least consistent mark (E24, INFERRED).

### 4.4 Screens (design proposals; the binding rules from pack file 02 are noted)
- **Every tablet screen below** follows pack file 02: touch targets of at least 55 px, kiosk body text of at least 19.1 px, visible focus, and no state shown by colour alone.
- **Capture:** an "Adults only" confirmation, a boxer group picker ("Boxer A, B..." per gym; INVENTED example) and an angle picker from the fixed list.
- **Label Agreement, body-point section:**
  - "Same coach, re-marked" and "Two coaches" are kept apart.
  - It keeps the opening-sentence rule: name every kind of disagreement, with no counts and no ranking (OD-2026-10-02-011 s4).
  - It keeps counts-only below 5 (OD-2026-10-02-010 s2).
  - It shows spread per point, never per coach, so it "measures the labelling, not a coach and not an athlete".
  - When too few points are double-marked it says so, e.g. "Not measured yet: 3 of 10 re-marks" (INVENTED example), never 0 or a blank pass.
  - Every state has a glyph and a word, not colour alone.
- **Re-mark screen:** opens a blind second pass on a different device or lighting. The server already exists.
- **Marking timer:** seconds per event and per point, recorded from the first frame and shown on the marking summary. It replaces TRAIN-00's assumed 3–6 s per tap with PPBF's own figure (topic 3).
  - It is never shown as a comparison between coaches, because the agreement screen "does not grade a coach or a boxer" (OD-2026-10-02-010 s2).
  - Before the first timed frame it reads "Not measured yet", not 0.
- **"Next frames to mark" queue (FUTURE):** starts from clustered, varied frames and names why each frame was picked, so nothing looks like invented data.
- **Tablet hand-over screen:** a labeller switch by name and a 4-digit PIN (OD-2026-10-03-001). The route already exists. It keeps the hand-over rules:
  - H4: "The PIN opens only the locked-down labelling mode."
  - H5, recorder's reading: "full app access needs that coach's own separate sign-in". No sign-in step is dropped.
  - H7: "60 minutes, counted from when labelling mode starts."
  - H8: "No durable record of failed PIN attempts; only short-term logs."
- **Model test report (FUTURE, after G3):**
  - One row per point and per held-out boxer group, each beside the coaches' own spread, with the sample count shown.
  - Rows describe the model's error on that footage under a boxer group. They are never shown to athletes or parents, and never used to assess the person (OD-2026-09-28-006).
- **Machine proposals on the marking canvas (FUTURE):** machine dots use a different shape and a "machine" label, and are never saved as coach marks.
- **Existing defect:** the canvas point labels are 14 px (BodyPointCanvas.tsx:282). That is below the 19.1 px kiosk text floor if the floor applies to them (INFERRED).

### 4.5 PR split and order (PROPOSAL; about 400 lines each, migrations first; needs, not schema)
1. **Migration:** what is needed to record that a take shows adults only, to group one boxer's takes without naming them, and to choose the camera angle from a fixed list. The design is the architect's.
2. **Screen:** the capture choices from PR 1.
3. **Screen:** same-person blind re-mark (the server exists; OD-2026-10-07-006 r3).
4. **Screen:** tablet hand-over (OD-2026-10-02-010 s2 item 4; OD-2026-10-03-001; the route exists).
5. **Server:** body-point agreement read model (same-coach vs two-coach, per point and moment, with the size fallback).
6. **Screen:** the Label Agreement body-point section.
7. **Server:** gold for body points, with importer and route (a locked test set of held-out boxers).
8. **Server or operator script:** governed export (23-point manifest; adults only; withdrawn takes excluded; boxer groups; export log).
9. **Off-repo, not an app PR:** the training and evaluation harness in `C:\Dev\ml` (gates 3–5). Who starts it under OD-2026-12-03-003: 2.4 item 9.
10. **FUTURE, after G5 only:** model storage behind sign-in (T4), a self-hosted runtime, and the proposal display (the architect's).

Already owned elsewhere and left out of this split: the received punch (lane RPUNCH, plan #2350; RP-1a to RP-6 merged) and the D17 family seed (CL-D17FAM, #2347, merged).

### 4.6 What needs Jason's money, compute or time
- **Laptop GPU** (RTX 2060, 6 GB): no cash. It is ruled for gate 3 (OD-2026-10-03-020), with the location decided again at gate 4. Fake-data gate 3 peaked at 3,199 of 6,144 MiB (REPORTED). Subject to 2.4 item 1 and ATT-2.
- **Cloud GPU**, only if the laptop is too slow: priced when needed, and it comes to Jason before any spend (OD-2026-10-02-011 s3). TRAIN-00's figures of $0.50–$4 per hour and $50–$1,500 across all gates are UNVERIFIED.
- **Coach time**, the largest cost. TRAIN-00 estimated 42–75 hours for gate 3 and 280–500 hours for 10,000 frames (REPORTED; its assumptions are UNVERIFIED). Each event now needs 23 × 3 = 69 points, not 72. Received-punch events add marking (INFERRED). Published marking rates put a 23-point frame at about 99–311 s, against TRAIN-00's assumed 69–138 s (topic 3).
  - At the Click-Pose rate, 10,000 frames would take about 864 hours before any per-event overhead, well above TRAIN-00's range.
  - At the MPII rate it is about 275 hours, close to TRAIN-00's lower end (INFERRED arithmetic).
  - Gate 1's timer decides.
- **Pretraining arm:** extra laptop GPU time. Whether it fits 6 GB is UNVERIFIED; published runs used 1–64 data-centre GPUs (P2-02, P2-08).
- **Attorney time** for ATT-1 to ATT-5: cost not known.

### 4.7 Where success is NOT SURE
- Whether a from-nothing model reaches the two-coach bar with the footage one gym can mark. The data need is disputed (conflict 3.5-7).
  - Lab-animal models built from nothing reached most of their accuracy with 100–200 frames, including on held-out flies (P1-02, P1-04).
  - On new horses, from-scratch models stayed behind pretrained ones, which PPBF may not use (P1-07).
  - Boxing adds gloves, occlusion and a second person, none of which were tested.
- Whether a model trained on a few adult boxers works on new boxers (topic 6), and later on children (OD-2026-10-03-019).
- Whether left/right foot swaps survive real data (gate 3 was fake data only).
- Whether own-video pretraining fits the laptop and helps boxing point positions. There is no boxing test, and the published gains are strongest for timing (P2-02, P2-05).
- Landing:
  - "Landed cleanly" classification of a detected punch (puncher-side) reached F1 0.62–0.65 in one preprint, with borrowed tools (E01).
  - A conference abstract reports per-frame hit detection at F1 93.3% (E04, REPORTED).
  - No receiver-side detector was found.
- Head vs body: see conflict 3.5-8. Defence timing: no evidence found.
- When the two-coach bar can be measured. Jason marks alone at first (OD-2026-10-03-021), and same-coach agreement is usually higher than two-coach agreement (E28 with several cameras; A8-001, A8-076).

### 4.8 DRIFT line
This file stops at stages, gates and a PR outline. Column names, table shapes, routes and code are left to the lanes that build them (DRIFT if written here).

## 5. Gaps
- **About this file.** It was written by the PPBF research session (research and design only), which may only add research files. Hence two departures from the lane prompt:
  - It is saved to the findings folder and offered as a draft PR under `docs/research/claude-science/` on branch `lane/punch-0-plan`, made from main through the GitHub API, not as `docs/current/PUNCH_RECOGNITION_PLAN.md`. App Overwatch may copy it there.
  - No worktree was made, because `C:\Dev_WORKTREES` is outside this session's granted folders.
  - Two adversarial reviewers checked the plan in two rounds:
    - Round 1, on the first draft: a rules review found 31 defects and an evidence review found 32.
    - Round 2, on the second version: 60 of the 63 were fixed and 3 partly. The partly fixed ones were the 4A quote splice, two unlabelled "no evidence found" lines, and the register CSV missing new rows. There were 27 new defects: 12 from the rules review and 15 from the evidence review.
    - The lead fixed every round-2 defect in v3. The v4 review checked all 27 round-2 defects: 26 fixed, 1 partly (evidence N14, fixed in v4).
    - Jason's 2026-12-02 answer on footage came in after round 2 and is applied here, also not re-reviewed.
    - Not fixed, by choice: none. The reviewer reports are listed in section 6.
    - Of the new OD-2026-12-03 entries, -001, -003, -004, -005 and -006 were read in the diff from ccfe06eb to main, in part; -002 (the drill import warning) at its index row only.
  - Live main was checked at 99ebd74d (2026-12-03 03:11Z) when the PR was opened, and last at 1ee92fa3 (2026-12-03 20:40Z) for v4.
  - **Version 4 (2026-12-03).** It adds the record changes on main up to 1ee92fa3 (OD-2026-12-03-001, -003, -005; REPLACE409; RPUNCH's reported defect), the 2026-12-03 train-outside findings, and the M08 fix in the register. One adversarial reviewer checked v4 and found 24 defects (2 high, 13 medium, 9 low). The lead fixed 22. Not fixed, by choice: D05 (names of other AI assistants: one is a verbatim code quote, and the rule this lane follows concerns its own assistant's details only) and D23 (existing repo paths). The fixes were not re-reviewed. That reviewer could not check line numbers at mirror 98f31a46 (its API read was blocked) and did not re-open outside papers or licence pages.
  - The received-punch defect RPUNCH reported (deleting an event that another event counters or defends likely fails; ACTIVE_WORK.md:237 at main, REPORTED, untested) bears on withdrawal and adjudication (4.1 stage 11). It is RPUNCH's to fix.
- **Nothing was run against the app.** The inventory comes from reading code; BUILT does not mean seen working. Live main was read only through the GitHub API (compare, commit and PR lists, PR #2350 body, ontology.ts and the agreement files; for v4, OWNER_DECISIONS.md and ACTIVE_WORK.md).
- **Not readable here:** `C:\Dev\ml`, so all gate numbers are REPORTED from lane reports.
- **Partly read:** long files (AGENT_KERNEL.md, OVERWATCH-HANDOFF-LIVE.md, backbone STATUS.md) were read at search hits only. The #2338 registry patch to A8 rows was not read. The search for missed binding ODs used keywords, not a full read of the 19,380-line file.
- **Events research limits:**
  - The ECU thesis is abstract-only (embargoed).
  - E04 is a search excerpt.
  - Preprint versions were read for E01, E03, E05 and E15.
  - The working note still carries the old readings of E18 and E27, corrected here.
- **Data-rights limits:**
  - The MPII, Human3.6M, Penn Action, FineGym, PoseTrack and Kaggle pages were read only through search excerpts; all are OUT either way.
  - Not checked: the ONNX Runtime Android licence, patents, and Hugging Face or Roboflow datasets.
  - About 50 of 68 register rows have not been re-checked by a reviewer (count from the v4 review; B15, B16 and M06–M10 were checked by the lead only).
- **Pose research:** Lightning Pose and the DeepLabCut protocol were read as preprints. ShadowPunch was read as abstract only (its PDF returned 403), and VATL4Pose at abstract and first-page level. BoxingVI and the MMA dataset were seen only in search snippets. Not searched: glove or wrap keypoints, and tablet latency of small from-scratch nets. The starting weights were not stated for P1-09, P3-01 or B-KinD's encoder.
- **Not traced:** OD-2026-10-08-005 A-Q10b (late angle); OD-2026-09-28-006 ruling 3 (the restricted link to the person filmed); what happens to a coach's annotator ID at purge.

## 6. Sources
**Outside sources (events, on-device, splits, agreement).** Reference lines from the working note punch0_events_research.md. The evidence reviewer re-opened E01, E05, E06, E10, E11, E13, E15–E19, E22 and E24–E29.
- E01 Wang K, Zheng K, et al. BoxMind: Closed-loop AI strategy optimization for elite boxing validated in the 2024 Olympics. arXiv 2601.11492v2 (2026). https://arxiv.org/abs/2601.11492
- E02 Stefański P, Kozak J, Jach T. Boxing Punch Detection with Single Static Camera. Entropy 2024;26(8):617. doi:10.3390/e26080617
- E03 Kumar R, Baghel V, et al. BoxingVI: A Multi-Modal Benchmark for Boxing Action Recognition and Localization. arXiv 2511.16524
- E04 "Detecting punches from multi-views videos data for performance analysis in elite boxing" (conference abstract). https://www.sponet.de/Record/4086172 (search excerpt)
- E05 Le Flao E, Lenetsky S, Siegmund GP, Borotkanics R. Capturing head impacts in boxing: a video-based comparison of three wearable sensors. Ann Biomed Eng 2024;52(2):270-281. doi:10.1007/s10439-023-03369-w; PMID 37728812 (Research Square preprint rs-2940480 read)
- E06 Hong J, Zhang H, Gharbi M, et al. Spotting Temporally Precise, Fine-Grained Events in Video. ECCV 2022. arXiv 2207.10213
- E07 Farha YA, Gall J. MS-TCN: Multi-Stage Temporal Convolutional Network for Action Segmentation. CVPR 2019. arXiv 1903.01945
- E08 Fieraru M, Zanfir M, Oneata E, Popa A-I, Olaru V, Sminchisescu C. Reconstructing Three-Dimensional Models of Interacting Humans. arXiv 2308.01854
- E10 Jiang T, Lu P, Zhang L, et al. RTMPose: Real-Time Multi-Person Pose Estimation based on MMPose. arXiv 2303.07399
- E11 Jacob B, Kligys S, Chen B, et al. Quantization and Training of Neural Networks for Efficient Integer-Arithmetic-Only Inference. CVPR 2018. arXiv 1712.05877
- E13 Wang Q, et al. Anatomizing Deep Learning Inference in Web Browsers. ACM TOSEM. doi:10.1145/3688843; arXiv 2402.05981v2
- E15 Saeb S, Lonini L, Jayaraman A, Mohr DC, Kording KP. The need to approximate the use-case in clinical machine learning. GigaScience 2017. doi:10.1093/gigascience/gix019 (bioRxiv 10.1101/059774 read)
- E16 Little MA, Varoquaux G, et al. Using and understanding cross-validation strategies. Perspectives on Saeb et al. GigaScience 2017. doi:10.1093/gigascience/gix020; PMID 28327989
- E17 Dehghani A, Sarbishei O, Glatard T, Shihab E. A Quantitative Comparison of Overlapping and Non-Overlapping Sliding Windows for Human Activity Recognition Using Inertial Sensors. Sensors 2019;19(22):5026. doi:10.3390/s19225026; PMID 31752158
- E18 Tello A, Degeler V, et al. Too Good To Be True: performance overestimation in (re)current practices for Human Activity Recognition. arXiv 2310.11950
- E19 Levy J, Lalwani A, et al. Assessing Low Back Movement with Motion Tape Sensor Data Through Deep Learning. arXiv 2602.11465
- E22 Ruggero Ronchi M, Perona P. Benchmarking and Error Diagnosis in Multi-Instance Pose Estimation. ICCV 2017. arXiv 1707.05388
- E24 Sigurdsson GA, Russakovsky O, Gupta A. What Actions are Needed for Understanding Human Actions in Videos? ICCV 2017. arXiv 1708.02696
- E25 Alwassel H, Caba Heilbron F, Escorcia V, Ghanem B. Diagnosing Error in Temporal Action Detectors. ECCV 2018. arXiv 1807.10706
- E26 Richie R, Grover S, Tsui F. Inter-annotator agreement is not the ceiling of machine learning performance. BioNLP 2022. doi:10.18653/v1/2022.bionlp-1.26
- E27 Krause J, Gulshan V, Rahimy E, et al. Grader variability and the importance of reference standards for evaluating machine learning models for diabetic retinopathy. arXiv 1710.01711
- E28 Poon W. Boxing performance analysis: The role of camera systems, match conditions, and automation. Edith Cowan University thesis, 2024. doi:10.25958/sawg-j364; https://ro.ecu.edu.au/theses/2860/
- E29 Chen X, Mohamed Shapie MN, Chen W. Technical-tactical indicators associated with winning in elite amateur boxing: A matched-pair analysis. PLoS One 2026;21(9):e0359509. doi:10.1371/journal.pone.0359509; PMID 42804429

**Pose sources (topics 1–3).** P-numbers refer to rows in punch0_pose_evidence.csv. Reference lines from the working note punch0_pose_research.md:
- Pereira et al. 2022, SLEAP, Nat Methods, doi 10.1038/s41592-022-01426-1 (full text)
- Pereira et al. 2019, LEAP, Nat Methods, doi 10.1038/s41592-018-0234-5 (PMC full text); code github.com/talmo/leap
- Graving et al. 2019, DeepPoseKit, eLife, doi 10.7554/eLife.47994 (full text); code github.com/jgraving/deepposekit
- Mathis et al. 2021, Pretraining boosts out-of-domain robustness, arXiv 1909.11229 (full text)
- Yu et al. 2021, Lite-HRNet, arXiv 2104.06403 (full text)
- Xie et al. 2021, Collapsing problem in semi-supervised 2D pose, arXiv 2011.12498 (full text)
- Nath et al. 2019, DeepLabCut protocol, Nat Protoc, doi 10.1038/s41596-019-0176-0 (bioRxiv preprint 10.1101/476531 read)
- Simonyan & Falaleev, ShadowPunch, openreview.net/forum?id=Jq8HYNZG9s (abstract only)
- Kumar et al., BoxingVI, arXiv 2511.16524 (search snippet; REDUNDANCY)
- Faisal 2026, MMA Fighter Pose Estimation Dataset, doi 10.17632/c456bnk8bm.2 (search snippet)
- Tong et al. 2022, VideoMAE, arXiv 2203.12602 (full text)
- Xu et al. 2022, ViTPose, arXiv 2204.12484 (full text)
- Dwibedi et al. 2019, Temporal Cycle-Consistency, arXiv 1904.07846 (full text); code google-research/google-research/tree/master/tcc (REPORTED)
- Sun et al. 2022, B-KinD, arXiv 2112.05121 (full text); github.com/neuroethology/BKinD (README via search)
- Jakab et al. 2020, KeypointGAN, arXiv 1907.02055 (abstract and intro)
- Spurr et al. 2021, PeCLR, arXiv 2106.05953 (full text)
- Biderman et al. 2024, Lightning Pose, Nat Methods, doi 10.1038/s41592-024-02319-1 (bioRxiv 10.1101/2023.04.28.538703 read)
- Liu & Ferrari 2017, Active Learning for Human Pose Estimation, ICCV, doi 10.1109/ICCV.2017.468 (CVF full text)
- Yoo & Kweon 2019, Learning Loss for Active Learning, arXiv 1905.03677 (full text)
- Shukla et al. 2022, VL4Pose, arXiv 2210.06028 (full text)
- Hacohen et al. 2022, TypiClust, arXiv 2202.02794 (full text)
- Manoharan et al. 2025, PLoS One, doi 10.1371/journal.pone.0322490, PMID 40338954 (full text)
- Yang et al. 2023, Click-Pose, arXiv 2308.10174 (full text)
- Ma et al. 2020, SF-Net, arXiv 2003.06845 (full text)
- Miyaguchi et al. 2024, Judo combat phase annotation, arXiv 2412.07155 (full text)
- Taketsugu & Ukita 2024, VATL4Pose, arXiv 2311.05041 (abstract)

**Licence sources.** Each register row's check date is in punch0_data_rights_register.csv, and its URL too, except rows B13–B16 and M06–M10, whose URLs are given only in this file (their rows in 3.4, or below). The main ones:
- NVIDIA CUDA Toolkit EULA: https://docs.nvidia.com/cuda/eula/index.html (s1.2 and s1.3 quoted above)
- NVIDIA cuDNN SLA: https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html
- COCO terms of use: https://cocodataset.org/dataset/termsofuse.htm
- ONNX Runtime LICENSE and Privacy.md in the official wheel: https://pypi.org/project/onnxruntime/
- GitHub API: https://api.github.com/repos/microsoft/onnxruntime (404 on 2026-12-02) and https://api.github.com/repos/gouba2333/BoxingWeb (licence null)
- Zenodo record 21295125: https://zenodo.org/api/records/21295125 (licence cc-by-4.0)
- Official code repositories, read through the GitHub API on 2026-12-03:
  - https://github.com/HRNet/Lite-HRNet (Apache-2.0)
  - https://github.com/talmolab/sleap (BSD-3-Clause-Clear; LICENSE text read)
  - https://github.com/google-research/google-research (Apache-2.0)
  - https://github.com/meghshukla/ActiveLearningForHumanPose (AGPL-3.0; README read)
  - https://github.com/scikit-learn/scikit-learn (BSD-3-Clause)
- DataCite record 10.17632/c456bnk8bm.2: https://api.datacite.org/dois/10.17632/c456bnk8bm.2 (CC BY-NC-SA 4.0)

**PPBF sources (read-only).**
- **Repo mirror** `C:\Dev\research-mirror\ppbf-platform` at 98f31a46:
  - CLAUDE.md; AGENT_KERNEL.md (in part)
  - docs/current/OWNER_DECISIONS.md (the entries in 3.1 and 2.3, and the index at line 472)
  - docs/current/ACTIVE_WORK.md:89, :144, :163, :224, :294, :318
  - docs/SHADOW_EVENT_MODEL.md
  - docs/research/claude-science/2026-12-02-d17-punch-variations.md
  - apps/web/src/server/pilot/calibration/* and the files named in 3.2
  - LICENSE
- **Live main, through the GitHub API (read-only):**
  - compare 98f31a46...main (head 99ebd74d)
  - commits and open PRs, including #2347, #2350 (body), #2352, #2355, #2357, #2359, #2360, #2361 and #2362
  - at main: apps/web/src/server/pilot/calibration/ontology.ts, qaReadModel.ts, comparison.ts and qaReportLoader.ts, and apps/web/app/teach-shadow/agreement/page.tsx
- **Lane inbox** `C:\Users\jason\Documents\PPBF-overwatch\lane-inbox\`:
  - TEACH-BIOMECH-TRAIN-00-feasibility-DRAFT.md; -TRAIN-00-grok-second-opinion-2026-10-03.md
  - -gate2-speed-2026-10-03.md; -gate3-readiness-2026-10-03.md; -02-next-slices-2026-10-08.md
  - -01-02-work-order-DRAFT.md (in part); TEACH-DATA-01-work-order.md
- **Overwatch state:** `...\PPBF-overwatch\OVERWATCH-HANDOFF-LIVE.md` and `backbone-crossover\STATUS.md` (at search hits)
- **Earlier findings** `...\findings\`: 2026-11-20-shadow-review-teach-shadow.md; 2026-11-20-shadow-wave.md; 2026-11-20-shadow-build-start.md; 2026-12-03-punch-train-outside-app.md (v4 additions)
- **Main at 1ee92fa3, through the GitHub API (v4):** compare 99ebd74d...main; docs/current/OWNER_DECISIONS.md (OD-2026-12-03-001, -003, -005; lines 797, 903); docs/current/ACTIVE_WORK.md:163, :234, :236, :237, :241; PR #2364 state (draft, no comments or reviews on 2026-12-03)
- **Knowledge pack** (2026-10-22): 00-README.md, 01-PPBF-ORIENTATION.md, 02-DESIGN-WHAT-BINDS.md; the registry CSV (A8 rows)
- **Working notes from this session** (saved as artifacts):
  - punch0_inventory.md; punch0_ml_lanes_summary.md
  - punch0_events_research.md and punch0_events_evidence.csv
  - punch0_pose_research.md and punch0_pose_evidence.csv
  - punch0_data_rights.md and punch0_data_rights_register.csv
  - the reviewer reports: punch0_review_rules_scope.md and punch0_review_rules_scope_round2.md; 2026-12-03-punch0-plan-evidence-review.md and 2026-12-03-punch0-plan-evidence-review-round2.md
