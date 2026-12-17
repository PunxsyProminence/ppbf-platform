# CAMP-1 review sheet: Eight-week camp, 18 new day pages, the bout day and 28 new drills

Track `trk_a5e16184502c0f`, stages T2, AM1–AM3, PR1–PR5. Lane CAMP-1, App build lane, 2026-12-17 (brief: `WAVE13_2026-12-16.md` on `overwatch/lane-briefs`; App Overwatch's answer A, 2026-12-17). Ids: `CAMP1_IDS.md`.

**AI wrote these.** The workouts session wrote the pages and drills. Its checkers and fresh readers found 0 open faults (REPORTED: CAMP-CHECK-9, CAMP-CHECK-9-LEDGER, CAMP-CHECK-10-DELTA; then CAMP1-PREP-CHECK, FIX 0, and CAMP-R7-CHECK, FIX 4, all 4 applied). On main `b10cbda8`'s seed its checker gives FAILS 0, and a copy of the library's R7 test rules finds 0 of 28 drills off shape (OBSERVED). They are on the owner's end-review list and have not been tested on the floor.

**Source.** Branch `overwatch/phase1-content-drafts`, commit `4cf06d9fcd70777bba5465f65397aba407059ad0`, `docs/content-review/camp-drafts/`, except the files the workouts session has corrected since; the seed carries the corrected bytes. sha256:

| File | Brief (4cf06d9f) | Built from | Why it differs |
|---|---|---|---|
| `camp-templates-DRAFT.csv` | `a308ad3c25ca8515…` | `704f3bc4dbdf40f0…` | Only `duration_minutes` on the 12 two-slot pages: each now takes its longest slot instead of both slots added (Q1 A, docs/backbone/AMATEUR_PRO_PROVENANCE.md:93). Nothing else changed (OBSERVED by diff). |
| `camp-items-DRAFT.csv` | `de1a1fbebe374e98…` | `e2ce01f22bb122a4…` | `coach_note` on 9 steps only (OBSERVED by diff): pages 1 and 2 give the library cue 'Better spot' of One New Item (D-PK70-2), and 7 steps that link Block Templates drills run each drill's own check and log, in the drill's words (D-PK72-3; BT-RULINGS-1 R13, R14). Found once BT-1's drills were in main's seed (checkcamp K46, K52). Then, after review on PR #2838, `coach_note` on 6 more steps: the Day 6 sparring page's step 4 Harder line (review lane F1, BT-1's fix), its step 2 neck minutes, the competition simulation page's steps 1 and 11, and the weigh-in page's steps 1 and 3, each now its drill's own level text (review lane N1 to N4). |
| `camp-plan-days-DRAFT.csv` | `347d8822f71d7fb6…` | `347d8822f71d7fb6…` | same |
| `camp-new-drills-DRAFT.csv` | `4dd59a877a36b091…` | `c35f42c399c9ec01…` | The sign-off counts in 3 drills' labels; then `exit_condition` on 15 drills and `correction_path` on 16 in the library's R7 shape (r7DrillExitCorrection.test.ts; App Overwatch's answer A on #2833), with their labels, and a `stop_rules` label on the 7 drills that gained a stop rule. Then, after review on PR #2838, the 3 sign-off labels say the counts are on main `b10cbda8`, before the camp's drills, and `correction_path` on 2 drills follows their new level A. |
| `camp-new-drill-levels-DRAFT.csv` | `a728614ede842dfd…` | `6f4843bfc5a422a4…` | After review on PR #2838: the A or C rows of 3 drills (`demand_description`, `constraint_applied`) now match the competition simulation steps' Easier and Harder lines (review lane N1). Nothing else changed (OBSERVED by diff). |
| `camp-new-drill-cues-DRAFT.csv` | `10c54ca0d3708849…` | `10c54ca0d3708849…` | same |
| `camp-new-drill-stop-rules-DRAFT.csv` | `d8f9a385b306aebb…` | `7708d315774742a6…` | 7 rows added, 21 to 28: one technique or intent stop for each drill that had none, from the drill's own text, so every drill passes the library's readiness check; no generic or safety line (OD-2026-12-02-017). The 21 rows of the brief are unchanged. |
| `CAMP-SHEET.md` | `146a531783a387b1…` | `3ca2b717f7a0eadc…` | The same minutes in its table and page totals (Q1 A); then line 85's sign-off counts set to main `b10cbda8`'s (open_sparring 8 false of 9, controlled_sparring 77 false of 79). Then, after review on PR #2838, line 85 says the counts are on main `b10cbda8`, before the camp's drills. |

**Order of this sheet.** The Day 6 sparring and competition simulation pages (11 and 12) first, then the fight-week pages (15 to 19), then the rest (1 to 10, 13 and 14). Pages 5 and 6 (Day 2) hold live rounds too: constrained live at Stage 6 or below (CD6). Below the line, the text is `CAMP-SHEET.md` word for word, every line once, only the page sections moved (OBSERVED by script).

## Open points for the owner's end review (not settled here)

- AI DECISIONS D8 (the coach types 3 or 4 weeks per block) and D29 (step notes are coach-only), recorded in OD-2026-12-14-003. They are AI decisions, not owner rulings.
- Coordinator calls BT-RULINGS-1 R25 ("a missing one saves with a note", Q-14) and R26 (Corner Escape keeps `light_technical` contact in both plans).
- Filming: pages say to film on the gym's own phone, and consent rulings act in the app. A line such as "only film athletes whose consent covers video" is the owner's call; nothing is added.
- Contact structure: 9 pages store `non_contact` while their steps read as contact (pages 1, 2, 3, 4, 7, 10, 16, 17 and the bout day). They are carried as drafted; the app already takes the higher of the stored and read values (sessionScriptAuthoring.ts contactStructureAfter), as it does for 11 pages on main.
- Weigh-in day (2 days out), step 1 runs the Phase 1 warm-up at level A, whose own row is contact none, below the drill's light_technical. App Overwatch's answer A (2026-12-17) allows that: a step may sit below its drill only at its own scale level's contact. Main has one use of that drill at level A marked light_technical, more than its level says; it is left as it is (the safe direction).

## The 28 new drills

Each id is the one the importer mints: `drl_` plus the first 14 hex characters of sha256 of `discipline:name` (contentImport/ids.ts).

| Draft id | Seed id | Name | Contact |
|---|---|---|---|
| `new:drl-hiit-warm-up-builds-to-target-pace` | `drl_324c0817a5dc04` | HIIT Warm-Up: Easy, Progressive Builds, Efforts at Target Pace | none |
| `new:drl-warm-up-robustness-circuit-cervical-shoulder-thoracic` | `drl_a5e4111f7751a7` | Warm-Up With Robustness Circuit: Standard, Cervical, Shoulder, Thoracic | none |
| `new:drl-signature-sequences-speed-pads-bag` | `drl_97a8551d02514a` | Signature Sequences at Speed on Pads and Bag | light_technical |
| `new:drl-bag-rounds-scored-constraint` | `drl_fe0d7a5fcbb5c2` | Bag Rounds With a Scored Constraint | none |
| `new:drl-speed-endurance-warm-up-builds-to-full-speed` | `drl_9d68fb48b16cec` | Speed Endurance Warm-Up: Progressive Builds to Full Speed | none |
| `new:drl-speed-endurance-maximal-short-efforts` | `drl_8b4b85973b9c41` | Speed Endurance: Maximal Short Efforts | none |
| `new:drl-speed-endurance-efforts-above-test-speed` | `drl_b9870b306de67f` | Speed Endurance: Efforts Above Test Speed | none |
| `new:drl-isolated-solutions-low-intensity` | `drl_ed23bc43895ed8` | Isolated Solutions: Each Solution Drilled Separately at Low Intensity | light_technical |
| `new:drl-low-intensity-refinement-shadow-pads` | `drl_a0a401c1a1f9b0` | Low-Intensity Refinement: The Week's Item in Shadow and on Pads | light_technical |
| `new:drl-warm-up-standard-shoulder-cervical` | `drl_943bd2ab36b53f` | Warm-Up as Standard, Plus Shoulder-Specific and Cervical Work | none |
| `new:drl-robustness-cuff-scapular-thoracic-cervical-grip` | `drl_ccd7e2b04e7743` | Robustness: Cuff, Scapular, Thoracic, Cervical, Grip | none |
| `new:drl-competition-warm-up-rehearsal-wraps-movement-joint-prep` | `drl_6a0330c66453e7` | Competition Warm-Up Rehearsal: Wraps, General Movement, Joint Prep, Cervical Pre-Activation | light_technical |
| `new:drl-competition-warm-up-rehearsal-gloves-activation-routine` | `drl_0241c0c5b4dcdc` | Competition Warm-Up Rehearsal: Gloves, Activation, Pre-Performance Routine, Physical Activation | none |
| `new:drl-structured-debrief-at-the-break` | `drl_a5db6a80e4690e` | Structured Debrief at the Break | none |
| `new:drl-live-rounds-new-partner-bout-scenario` | `drl_8f398ebafd4d12` | Live Rounds: New Partner, a Bout Scenario Imposed | open_sparring |
| `new:drl-technical-rounds-on-what-failed` | `drl_74a68492b7bf0a` | Technical Rounds on What Failed | controlled_sparring |
| `new:drl-cool-down-recovery-nutrition-screen-log` | `drl_5146fb0b88c856` | Cool-Down and Recovery: Active Recovery, Mobility, Nutrition, Symptom Screen, Log | none |
| `new:drl-weekly-review-sheet` | `drl_5a4c1a9ba01995` | Weekly Review Sheet: Load, Sparring, Body, Decisions | none |
| `new:drl-movement-rounds-technical-sparring` | `drl_a0e03a5e15e78a` | Movement Rounds: Stage 3 Technical Sparring, Movement Only | controlled_sparring |
| `new:drl-skipping-shadow-footwork` | `drl_a9ff103e1c4043` | Skipping, Shadow, Footwork | none |
| `new:drl-wraps-checked-light-general-movement` | `drl_eeac123517a684` | Wraps Checked, Then Light General Movement | none |
| `new:drl-joint-prep-mobility-cervical-pre-activation` | `drl_e8c9827199d786` | Joint Prep and Mobility With Cervical Pre-Activation | light_technical |
| `new:drl-rest-breathe-gloves-on` | `drl_8fd6aaa8793cdc` | Rest, Breathe, Gloves On | none |
| `new:drl-short-sharp-activation-hands-feet` | `drl_b973b99ecca62f` | Short Sharp Activation: Fast Hands, Footwork Bursts | none |
| `new:drl-pre-performance-routine` | `drl_85f6341c624a21` | Pre-Performance Routine: Breathing, Cue Words, Imagery of the First Exchange | none |
| `new:drl-physical-activation-then-vaseline-mouthguard` | `drl_190554e0eba627` | Physical Activation to Raise Heart Rate and Temperature, Then Vaseline and Mouthguard | none |
| `new:drl-ring-walk` | `drl_0011ad94ece33f` | Ring Walk | none |
| `new:drl-weigh-in-fight-week-food-rehearsal` | `drl_874a49f4131634` | Weigh-In and Fight-Week Food Rehearsal | none |

**Labels on each part.** Each level (A, B, C), stop rule and cue of the 28 drills carries its own label, with the drill label's sources and INFERRED, as BT-1 did (App Overwatch's answer A on PR #2833). Stop rules are UNTIERED: AI drafted them, and nobody has checked them yet. Every drill has at least one stop rule (28 in all), so each passes the library's readiness check.

**Coach sign-off on the live drills.** `requires_coach_authorization` is false on all 28, as drafted (the sheet's line on the 3 live drills). On main `b10cbda8` the library holds open_sparring 8 false and 1 true, controlled_sparring 77 false and 2 true (OBSERVED); the brief's 6 of 7 and 71 of 73 were counted on an earlier main.

---

# Eight-week camp — 18 new day pages and the bout day

Track trk_a5e16184502c0f, "Eight-week camp" (stages T2, AM1–AM3, PR1–PR5, Q-67): 8 one-week blocks (one per LR-235 week, Q-66), 56 plan days. Pages are named Day 1 to Day 7 and reused across weeks 1 to 7, each step writing out every week it serves; week 8 runs by days out, counted as the Long Road's taper table counts them (the bout is day 1); the bout-day page wtp_c0c9286e8bc870 is revised as a new version on its lineage (OWNER: OD-2026-09-29-005). Start the plan 55 days before bout day. Nothing is loaded in the app. AI wrote these; change anything you like.
- OWNER: plans advance in order, not by date (OD-2026-11-28-012).
- SET BY THIS BUILD: mark a missed day skipped, so the plan moves on.

Labels: SOURCE = the Long Road (corrected 2026-12-14) says it; OWNER = a ruling in OWNER_DECISIONS, or one relayed by the coordinator and labelled so; SET BY THIS BUILD = chosen here (AI decisions under OD-2026-12-11-005), for the coach or owner to change; the AIs build the real content, not boilerplate (OD-2026-12-11-004). AI DECISION = an AI decision recorded in OWNER_DECISIONS, for Jason's review, not an owner ruling. Section numbers repeat across the book's Parts, so each cite names the Part. OVERWATCH RULING = an App Overwatch ruling on a PR, not an owner ruling. The one this sheet applies (App Overwatch, answer A on PR #2836, 2026-12-17; lane AP's Q1 A, AMATEUR_PRO_PROVENANCE.md:93: 'a multi-slot day takes its longest slot'): a two-slot day's page books its longest slot, not AM and PM together; each step keeps its own minutes, and the page's Total line gives both slots together.

| Page | Day | Weeks | Day role | Minutes | Steps | Linked drills |
|---|---|---|---|---|---|---|
| 1 | Day 1 — Aerobic base / Skill acquisition | week 1 | hard skill | 82 | 7 | 7 |
| 2 | Day 1 — Buffering / Skill acquisition | week 2 | hard skill | 82 | 9 | 9 |
| 3 | Day 1 — HIIT / Skill sharpening | weeks 3 and 6 | hard skill | 70 | 9 | 9 |
| 4 | Day 1 — Speed endurance / Skill sharpening | weeks 4, 5 and 7 | hard skill | 70 | 10 | 10 |
| 5 | Day 2 — Strength A / Constrained live | weeks 1 and 2 | reinforcement | 75 | 15 | 15 |
| 6 | Day 2 — Strength A / Tactical live | weeks 3 to 7 | reinforcement | 93 | 15 | 15 |
| 7 | Day 3 — Recovery / Light skill | weeks 1 to 7 | recovery | 75 | 11 | 11 |
| 8 | Day 4 — Buffering / Strength B | weeks 1 to 4 | reinforcement | 63 | 9 | 9 |
| 9 | Day 4 — Speed endurance / Strength B | weeks 5 and 6 | reinforcement | 42 | 10 | 10 |
| 10 | Day 5 — Primer: sharp skill | weeks 1 to 7 | primer | 75 | 6 | 6 |
| 11 | Day 6 — Sparring | weeks 1 to 4 and 7 | sparring anchor | 80 | 8 | 8 |
| 12 | Day 6 — Competition simulation | weeks 5 and 6 | sparring anchor | 125 | 11 | 11 |
| 13 | Day 7 — Rest / Film review and weekly review | weeks 1 to 7 and 5 days out | off day | 55 | 4 | 4 |
| 14 | 11 days out — Short intense conditioning / Strength | week 7, Day 4 | reinforcement | 30 | 6 | 6 |
| 15 | 7 days out — Movement rounds / Pads | week 8, 7 days out | sparring anchor | 55 | 7 | 7 |
| 16 | 6 days out — Strength / Pads | week 8, 6 days out | reinforcement | 30 | 7 | 7 |
| 17 | 4 and 3 days out — Very short, very sharp | week 8, 4 and 3 days out | primer | 28 | 5 | 5 |
| 18 | 2 days out — Weigh-in day: light movement | week 8, 2 days out | primer | 25 | 3 | 3 |
| 19 | Bout day — Competition-day warm-up, 35–40 min | week 8, bout day | (as seeded, none) | 40 | 9 | 9 |

Plan days (page number on each day):

| Week | Day 1 | Day 2 | Day 3 | Day 4 | Day 5 | Day 6 | Day 7 |
|---|---|---|---|---|---|---|---|
| 1 | 1 | 5 | 7 | 8 | 10 | 11 | 13 |
| 2 | 2 | 5 | 7 | 8 | 10 | 11 | 13 |
| 3 | 3 | 6 | 7 | 8 | 10 | 11 | 13 |
| 4 | 4 | 6 | 7 | 8 | 10 | 11 | 13 |
| 5 | 4 | 6 | 7 | 9 | 10 | 12 | 13 |
| 6 | 3 | 6 | 7 | 9 | 10 | 12 | 13 |
| 7 | 4 | 6 | 7 | 14 | 10 | 11 | 13 |
| 8 | 7 days out: 15 | 6 days out: 16 | 5 days out: 13 | 4 days out: 17 | 3 days out: 17 | 2 days out: 18 | 1 (bout day): 19 |

Each week (minutes are booked step minutes; rounds are the plan, information; the coach sets the rounds):

| Week | Booked minutes | Hours | Planned rounds | Planned hard rounds (Stages 7–8) | 10.5 sparring line (information) |
|---|---|---|---|---|---|
| 1 | 658 min | 11.0 | 7 | 0 | 6–8 rds, Stages 4–5 |
| 2 | 679 min | 11.3 | 8 | 0 | 6–8 rds, Stages 5–6 |
| 3 | 677 min 30 s | 11.3 | 14 | 0 | 12–14 rds, Stage 6 |
| 4 | 689 min | 11.5 | 16 | 8 | 14–16 rds, Stages 6–7 |
| 5 | 718 min 30 s | 12.0 | 15 | 6 | 14–18 rds, Stages 7–8 |
| 6 | 695 min 15 s | 11.6 | 13 | 6 | 12–16 rds, Stage 8 |
| 7 | 505 min | 8.4 | 8 | 0 | 4–8 rds, sharp only |
| 8 | 281 min | 4.7 | 4 | 0 | 0–4 rds movement only |

Applies to every page:
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged (OWNER_DECISIONS main :8696); it also closes K-93 (PK-158). The 10.5 counts and the camp total of 20–35 are information; the planned hard rounds are 8, 6 and 6 in weeks 4 to 6 (20 across the camp).
- OWNER: every override records who made it and why (OWNER_DECISIONS.md:7961, under §1 'AI informs; humans decide' of OD-2026-11-10-001, the Backbone build rules). So a page line about logging an override says it is logged with who and why (BT-RULINGS-1 R19): page 11 notes, page 11 step 4, page 12 notes, page 12 step 6, page 13 notes, page 13 step 3, page 15 notes, and the weekly review drill's execution.
- OWNER: for an athlete under 18 the coach-set % body-weight limit stored on the athlete governs the weekly weight lines (this build's reading of the app, UNVERIFIED; OD-2026-10-06-024 Q2: minors' limits are coach-set data, as OD-2026-09-21-001 set them); the camp stays hidden for under-18s unless the coach ticks the box (OD-2026-10-04-014, applied to the Eight-week camp by OD-2026-11-28-012).
- AI DECISION: step notes are coach-only (D29 of OD-2026-12-14-003, an AI decision recorded for review by Jason; an AI line, not an owner ruling, CAMP-CHECK-2-LEDGER NOTE 11).
- OWNER: the library's one injury rule is not copied into steps (OD-2026-12-02-017); camp phases move on by behaviour, the Long Road weeks as typical timing (D-PK67-2), with no default camp length chosen (K-59, PK-162), so a coach holding an athlete at an earlier picture runs that week's lines on the same page.
- OWNER: the weight lines stay as recorded (PK-58); they appear on the Day 7 page as the book's information, with no added warning.
- OWNER: nothing is withheld because it is medical, legal or safety related (OWNER_DECISIONS §0, 'HARD RULE: nothing is withheld', Jason 2026-10-23); the book's numbers, weight lines and sparring counts print in full as information.
- OWNER: where sources disagree, the owner's system leads and the Long Road fills the gaps, its text kept as source beside the owner rule (OWNER_DECISIONS §3, 'Source priority (when sources disagree)', Jason 2026-10-23).
- OWNER: for professionals the Long Road amateur ceilings stay the default, with typical pro practice beside them as convention; overriding them needs a signed release and a signed risk acknowledgment, and a missing release or acknowledgment saves with a note (Q-14, OWNER_DECISIONS main :8219); professionals do not spar USA Boxing members, and USA Boxing members spar only with USA Boxing members: the step where you set the pairs says so on pages 5, 6, 11, 12 and 15 (Pro sparring defaults and USA Boxing in the gym, Jason 2026-10-24, OWNER_DECISIONS main :8154 and :8158); the override's release line is on step 3 of the competition simulation and in the notes of the sparring anchor and of 7 days out.
- OWNER: R16 (BT-RULINGS-1; CAMP-RULINGS-1 round 5): the pages that print the sparring ceilings show the pro convention beside them, labelled as convention, once a page, with its source: 'Pro convention (Stiller et al. 2014): about 12 x 3 min a session, intense ones a few days apart.' (page 11 step 8, page 12 step 3, page 13 notes, page 15 step 7; PN-04 A, Jason 2026-10-26, OWNER_DECISIONS main :8365: 'the Stiller et al. 2014 and Boxing News camp descriptions are shown with their sources', BT-RULINGS-1 R20 B; no page prints the Boxing News camp account); the owner's words: the Long Road amateur ceilings stay as defaults, 'with typical pro practice shown beside them as convention' (Pro sparring defaults, Jason 2026-10-24, OWNER_DECISIONS main :8158); the figure is the seed's (dft_0f3979b2fd2781, PR2's pro practice sparring reference in seed_pathway_stage_defaults.csv: about 12 three-minute rounds a session, intense sessions a few days apart, labelled coaching convention, not a safety threshold).
- OWNER: R16 (BT-RULINGS-1; CAMP-RULINGS-1 round 5): each contact page says 'Record any hard incident from the rounds in the app (Q-16).' once (page 5 step 15, page 6 step 15, page 11 step 7, page 12 step 11, page 15 step 6): Q-16, Jason 2026-10-25, OWNER_DECISIONS main :8234: hard incidents are recorded; the record exists on main 2a7702bd as apps/web/src/server/pilot/sparringIncidents.ts (OBSERVED by the coordinator, BT-RULINGS-1 R16; not read by this build).
- SET BY THIS BUILD: where the R16 lines sit (coordinator round 5). The Q-16 line is on the step after the rounds that holds the symptom screen, not on the sparring step the coordinator named: the sparring steps of pages 5, 6, 11 and 12 hold 694 to 712 of a step's 720 characters. The pro convention is in the notes on page 13, in place of the notes' body-mass sentence, which step 3 already carries; on page 11, whose notes were full when the R16 lines were placed, and on page 15 it is on the log step, beside the week's count; on page 12 it is on step 3, beside the pro override line.
- OWNER: R17 A (BT-RULINGS-1; the coordinator's camp round 6): the book's own stop and reduction lines are page content, not generic stop lines (D-PK82-5: 'every Long Road stop and reduction line stays'; RULES s0: nothing is withheld); OD-2026-12-02-017 governs drill records, and no invented or boilerplate safety line is added. Part 6 §9.6.6 item 4, what a positive symptom screen means, is on the step that runs the screen (page 5 step 15, page 6 step 15, page 11 step 7, page 12 step 11, page 15 step 6); §9.6.5's stop criteria are read before the rounds, in the notes or a step before the rounds step, never only after them (page 5 notes, page 6 notes, page 11 notes, page 12 notes, page 15 notes). In the book's words, the lead-in and all six items, each line ending with its section: 'Stop the round immediately for: Any concussion symptom — headache, dizziness, fogginess, nausea, light or noise sensitivity, feeling “off,” “not right,” or slowed; Any loss of coordination or balance; Any moment where a boxer stops defending intelligently — this is the clearest observable sign that something is wrong; Visible fatigue degrading defense; Any injury; Any escalation past the agreement (§9.6.5).' and 'If any symptom: no further training that day, medical evaluation, formal graduated return-to-sport (Part 7 §4.6), and no return to sparring without clearance (§9.6.6).'
- SET BY THIS BUILD: the notes of a sparring page that prints §9.6.5 with the owner's D-PK77-4 right after it run up to 2,150 characters (BT-RULINGS-1 R18, amended by R20 D), so that the stop list and the owner's downgrade are read before the rounds: page 5 (2,030 characters), page 6 (2,085 characters), page 11 (2,129 characters), page 12 (2,148 characters), page 15 (1,698 characters); every other page keeps 1,500 and every step 720. Both caps are this build's own readability conventions; the database and the importer set no length (R18, R20 D).
- OWNER: the pages that print Part 6 §9.5's lines (pages 11, 12 and 15) say in their notes which of the lines they print the seed marks as overridable defaults (the D-Q15 labels on seed_training_tracks.csv: 2 sparring sessions a week, 8 hard rounds a week, never on consecutive days, no hard sparring within 10–14 days of a bout, never with an unresolved head injury, 20–35 hard rounds across a camp), that an override of one is logged with who and why, and that the other lines stay as printed; every ceiling of 8 hard rounds a week the pages and steps print is marked D-Q15 (Q-15, Jason 2026-10-25: 'the Long Road absolute sparring ceiling is an overridable default on every stage with sparring'; Q-24: 'only value defaults are overridable per athlete, with a reason'; BT-RULINGS-1 R15). The book's hard rules are stored as defaults a coach can override, each override recorded with who made it and why, and no new restriction, warning or gate is added unless the owner directs (OWNER_DECISIONS §1, 'AI informs; humans decide').
- OWNER: on pages 11 and 12 the 9.5 line 'never with an unresolved head injury' shows its second line beside it, RULE (a requirement on the USA Boxing route), as the seed's 14 rows carry it, and the D-Q15 defaults beside it keep their own label, CONVENTION, RULES s4, as BT-RULINGS-1 R23 reads PN-03 (PN-03, Jason 2026-10-26: USA Boxing 2026 Rule 5.4(4)–(5); USA Boxing rules, Jason 2026-10-23; OD-2026-11-10-002).
- OWNER: the Day 1 pages (1 to 4), whose afternoon follows 1.8.1 or 9.2, end the session with Evaluate → Reset: Close the Session on Its One Focus as the last step, inside the cool-down's minutes, with no Long Road minutes changed (D-PK63-7 and Q-57, Jason 2026-10-30: the 90-minute skill session gains an evaluate-and-reset step; for 9.2's session, LR-218, the same step as D-PK66-7). On pages 1 and 2 the bag rounds' themes carry the session's one focus and keep their KPIs (D-PK63-8 and Q-58).
- OWNER: Evaluate → Reset is also the last step inside every other session whose cool-down is the standard one (§12): the Day 3 and Day 5 afternoons, the sparring anchor of weeks 1 to 4 and 7, 7 days out, 6 days out and 4 and 3 days out, with no Long Road minutes changed (D-PK69-5, Jason 2026-11-01: Evaluate → Reset inside the cool-down; the same step as D-PK63-7). The cool-down's minutes are split with it (9 and 1, 7 and 1, 11 and 2, or 2 and 1 on page 17), the log line moving into the step (SET BY THIS BUILD). Day 2's afternoon ends with 2.8.3's own debrief, the competition simulation with 3.9.1's own cool-down and recovery, and the strength and conditioning sessions get no such step.
- OWNER: where a warm-up is §11's standard or extended warm-up, its task-specific minutes carry the owner's movement activation (stance, steps, pivots, balance) and decision activation (light cues, no added stress), with no Long Road minutes changed (D-PK69-2, Jason 2026-11-01).
- OWNER: conditioning categories (DOC-027): Category 3, burst, on the buffering, HIIT, speed endurance and short intense sessions; Category 5, restoration, on the aerobic and recovery work (Q-55, Jason 2026-10-30, as D-PK63-3; the same categories as D-PK198-1 and D-PK198-2 on the camp track's blocks, under D-PK190). Rest, film, warm-up, cool-down, technical and tactical steps, the bag work and the strength and sparring lines carry none (D-PK198-4).
- OWNER: each of the camp's 15 new physical-preparation and conditioning drills carries the owner's check, stop-or-regress line and log in its own record (PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log'; D-PK72-3 for the warm-ups, robustness work and cool-down, D-PK73-2 for the conditioning sets; BT-RULINGS-1 R14): the seed's words where a matching drill has them, a technique or intent stop and no generic or safety line (OD-2026-12-02-017); no step text changes. Not physical preparation, so outside it: Weekly Review Sheet: Load, Sparring, Body, Decisions; Rest, Breathe, Gloves On; Pre-Performance Routine: Breathing, Cue Words, Imagery of the First Exchange; Weigh-In and Fight-Week Food Rehearsal. The buffering and HIIT steps on pages 2, 3 and 8 open with a fresh boxing check and close by repeating it, as the seed drills they link carry it (D-PK73-2).
- OWNER: PK-82 (B9, Jason 2026-11-03: owner leads on all nine, 13 owner rules on 10 groups of the Part 1 tracks; every Long Road line stays as source text and starting default). Corrections and cues (D-PK82-1) and the readiness gates (D-PK82-4) hold in every session and are written out once: D-PK82-1 on page 1, D-PK82-4 on page 4. The readiness scan before main work (D-PK82-6) and the downgrade when structure breaks (D-PK82-5) are in every session of every training page, each half of a two-session day included, at the session's first step (BT-RULINGS-1 R17 B, clarified per session; it withdraws writing these two once): in the record of the new warm-up drill the session's first step links (first or only session: pages 3, 4, 9, 12, 14 and 19; second session: pages 3, 4, 8 and 9), in the record of Block Templates' warm-up drill it links (first or only session: pages 2, 5, 6, 8 and 16; second session: page 14), in a short clause on that step (first or only session: pages 1, 7, 10, 11, 15, 17 and 18; second session: pages 1, 2, 5 and 16: 'Before main work, the owner's fast readiness scan adjusts the session; downgrade at once when structure breaks.'), and in that step's own words, the downgrade added (second session: pages 6 and 7); page 7's afternoon warm-up writes the scan out in full, and the buffering step of pages 2 and 8 gives the finisher's downgrade as well; the rest day (page 13) is exempt and says so. Variability (D-PK82-2) is on page 4, sparring rounds (D-PK82-3) on the agreement step of every contact page, one main adjustment (D-PK82-9) on page 13, no dead defense (D-PK82-7) on the ropes and corner escapes of pages 5 and 6. Not on a page: the intake and first placement (D-PK82-8), which are the T1 entry gate before these stages; the owner's stop rules and injury or distress response (D-PK82-5), which stay on the Front Matter track, since steps carry no generic stop or injury line (OD-2026-12-02-017); the book's own stop and reduction lines are page content (R17 A, above).
- OWNER: PK-77 (B8, Jason 2026-11-03: owner leads on all six; the Long Road text stays as source text and starting default). The owner's behavioural KPIs and pass 2's stable tags (D-PK77-1), the three-pass review ending in one main coaching response (D-PK77-2, as D-PK71-3) and the weekly review's one main adjustment with its reason, a stable week not changed (D-PK77-3, beside D-PK82-9), are on page 13. The readiness scan (D-PK77-5, as D-PK82-6) and the downgrade by task (D-PK77-4, beside D-PK82-5) hold in every session as above; if readiness does not improve, the session is downgraded before live work begins (D-PK77-5), which matters on the contact pages (5, 6, 11, 12 and 15). D-PK77-4 is printed in the owner's words right after §9.6.5 in the notes of pages 5, 6, 11, 12 and 15 (BT-RULINGS-1 R20 A). It also stands beside every Long Road stop line, in the step, the linked drill's record or the page notes (BT-RULINGS-1 R21; CAMP-CHECK-6-LEDGER FIX 1): pages 14 (step 5) and 16 (step 2) print it in the seed's words after the bar-speed stop; page 9 step 6 carries the owner's two halves after the drop-jump stop; the notes of page 8 carry them beside steps 5 to 7 (the drop jumps' stop, and the throws' own Long Road stop rules in their linked drills), of page 9 beside steps 7 and 8 (the throws' own stop rules) and of page 7 beside steps 7 and 8 (the footwork drills' own stop rules); pages 2 and 8 step 2 carry them beside the buffering stop (as D-PK82-5), and the notes of pages 5 and 6 beside 'Stop the set on any velocity loss'. Page 8 takes the checker's option B (the notes; the step unchanged, every dose and coaching word kept), as the coordinator's R21 message allows. Not on a page: the gameplan priorities (D-PK77-6), which the camp does not carry.
- SET BY THIS BUILD: the block-end half of D-PK77-4 and D-PK82-5 ('A block ends when the room can no longer perform the intended lesson (owner).', BT-RULINGS-1 R20 C) is on every conditioning block with no stop line of its own: page 1 step 1, page 7 step 1. A block's own stop line is one in its step or in its linked drill's own stop rules; these have one and are left as they are: page 2 step 1, page 2 step 2, page 3 step 1, page 3 step 2, page 4 step 1, page 4 step 2, page 4 step 3, page 8 step 1, page 8 step 2, page 9 step 1, page 9 step 2, page 9 step 3, page 14 step 1, page 14 step 2.
- OWNER: every step links a library drill: each typed line became a library drill (OD-2026-11-19-030, Jason 2026-11-19, 'B: Turn typed lines into library drills'; OW27-09 in OD-2026-11-20-001, 'B: A new drill for every line'; under OD-2026-09-18-001, every new assignment is built from an active drill; BT-RULINGS-1 R12; CAMP-RULINGS-1 rounds 3 and 4). The 51 steps that were typed, and the weigh-in rehearsal step added in round 3, 52 steps in all, link 28 new drills and 6 of Block Templates' new drills. The 28 new drills are drafts in camp-new-drills-DRAFT.csv, with their levels, cues and stop rules in camp-new-drill-levels-DRAFT.csv, camp-new-drill-cues-DRAFT.csv and camp-new-drill-stop-rules-DRAFT.csv; each is an AI draft in PPBF words, worded for its method line and not for a page, with no page, week, dose or count word in its name or text (the step keeps the dose). One drill for each distinct method line (CAMP-RULINGS-1 round 4, R12 clarified): lines with the same method link one drill, and the merged lines are named in each drill's field_labels. Exercises live in the drill library (Q-19, Jason 2026-10-25).
- SET BY THIS BUILD: a new: id resolves only inside its own import package (validate.ts:741 at main eaedfe81), so the camp links Block Templates' drills by the ids the import mints for them, 'drl_' + 14 hex of sha256(discipline + ':' + name) (ids.ts:151; specs/drills.ts:42): drl_408f3d03aa64d9 (Technical Block A, Acquisition: One New Item, Tape Then Pads); drl_ddf04b03dfd01d (Technical Block B, Refinement Under Variability: Single Moving Pad, Lead Hand Only); drl_d09e5ee3ccf948 (Warm-Up as Standard, Including Cervical Work); drl_b88470c1caa36b (Robustness: Cervical, Shoulder, Thoracic); drl_def93d4f91bf72 (Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity); drl_bced4f4097a90f (Log and Review). Block Templates' new drills therefore load first; loaded before them, the camp's 13 steps that link them are refused as orphan references (validate.ts:796). A rename of one of these drills before it loads changes its id; checkcamp recomputes each id from bt-new-drills-DRAFT.csv on every run.
- SET BY THIS BUILD: camp lines that link a Block Templates drill though their words differ from its line, the method being the same (R12 clarified, CAMP-RULINGS-1 round 4): 'Technical block A — acquisition: the camp's one new item' links drl_408f3d03aa64d9, whose line is 'Technical block A — acquisition: one new item'; 'Technical block A — acquisition: the camp's second new item' links drl_408f3d03aa64d9, whose line is 'Technical block A — acquisition: one new item'; 'Technical block B — refinement under variability: single moving pad, lead hand only, week 2' links drl_ddf04b03dfd01d, whose line is 'Technical block B — refinement under variability: single moving pad, lead hand only'; 'Buffering warm-up: easy building, progressive builds, efforts at target pace' links drl_def93d4f91bf72, whose line is 'Buffering warm-up: easy building, progressive builds, efforts at target intensity'. 'Target pace' for 'target intensity' is an AI reading as a dose word: the book's buffering warm-up says target intensity (Part 3 §2.8.2); the steps' own text is unchanged.
- SET BY THIS BUILD: requires_coach_authorization is false on the 3 new live drills (Live Rounds: New Partner, a Bout Scenario Imposed; Technical Rounds on What Failed; Movement Rounds: Stage 3 Technical Sparring, Movement Only): an AI choice that matches the seed's majority for these contact levels, open_sparring 8 false and 1 true, controlled_sparring 77 false and 2 true (seed_drill_library.csv on main b10cbda8, before the camp's drills); CAMP-RULINGS-1 round 4 accepts it.
- OWNER: every session cool-down keeps the owner's downshift, walking and controlled breathing included, in the step or the linked drill's record (D-PK74-5, PK-74, Jason 2026-11-02: the cool-down keeps the owner's downshift; the seed's owner text on trk_46c3800c1f6a8d: 'Use simple cooldown movement, light stretching where appropriate, walking, and controlled breathing.'; CAMP-CHECK-1-LEDGER FIX 8; BT-CHECK-16-LEDGER): the sprint-interval cool-downs keep moving easily on the step (easy movement, BT-RULINGS-1 R22; their drill's record walks only in its dizziness stop rule) and end with slow breathing, in 4, hold 2, out 6; the Phase 1 cool-down steps walk (pages 1, 2, 3, 4, 7, 11, 15 and 16); the Day 2 debrief's two easy minutes (pages 5 and 6, step 15) are walked with 4-2-6 breathing; the breathing cool-downs of pages 7 and 18 (step 3) settle with a walking minute; pages 10 and 17 walk on the step; the competition simulation's cool-down recovers actively (R22; its drill's setup gives room to walk) and its mobility breathes. No minutes change. The sessions with no cool-down get none added.
- OWNER: the sleep and readiness log lines carry the owner's tracking fields beside the Long Road's lines: all eight on training pages; the rest day logs the morning lines plus sleep opportunity and energy (CAMP-RULINGS-1 round 10b). Each comes from the step, the linked drill's record or the Long Road morning lines in the step: page 7 step 4 (the linked Log and Review drill's record lists all eight), page 17 step 5 (all eight on the step; CAMP-CHECK-7-LEDGER FIX 3) and, on the rest day, page 13 step 1 (the morning lines give soreness, fatigue and mood; the step adds sleep opportunity and energy, and no session field); no number on a page is a clearance rule or a readiness threshold (D-PK74-4, PK-74, Jason 2026-11-02; the seed's owner text on trk_46c3800c1f6a8d, DOC-072 W-PHYS-06-A: 'sleep opportunity, perceived fatigue, soreness, energy, mood/context, session quality, first technical failure, next training adjustment'; BT-CHECK-16-LEDGER). Pages 7 and 13 read the readiness sum against the athlete's own baseline; page 17's notes keep §4.5.3 rule 3's '9+ hours if possible' as a target.
- SET BY THIS BUILD: each step note runs Clock, Athlete, Watch, Easier, Harder; every notes field starts "AI draft — coach to edit."; no medical, legal or safety warnings are added, and the book's own method lines stay as method (BT-RULINGS-1 R8); library drill names are used as they are (R7); no weekday names in step text; no athlete is named as fastest, first or best.
- SET BY THIS BUILD (coordinator rulings, not owner decisions): a %1RM figure the Long Road gives is marked (Long Road figure), and only a figure the book does not give would carry [AI-H] (R2); where a dose changes by week the clock gives each week's minutes and total, and each page lists its minutes by week (R3); no clock waits on a heart-rate target (R4).
- SET BY THIS BUILD: new pages carry new:camp-… ids: the importer refuses any other shape and takes new:<short-name> (lowercase letters, digits and hyphens) for a new page, minting its id from the name ('wtp_' + 14 hex of sha256(name)) (importer at main 2f365279: specs/templates.ts:75, ids.ts:108 and :152; CAMP-CHECK-1 NOTE 2). Each new page's details hold its day role and contact structure; its evidence lists the Long Road sections it follows as Long Road practice entries.
- SET BY THIS BUILD: the plan-day week column is the camp week (1 to 8) with week_in_block 1; the seed's one plan-day row (the bout day) has week 1, which this draft writes as 8, the numbering the other tracks use.
- SET BY THIS BUILD, the coordinator's camp rulings (CAMP-RULINGS-1, AI decisions under OD-2026-12-11-005):
  - CD1: role day pages, reused across weeks 1 to 7 with each week written out; a new page only where the drill or book sheet changes; week 8 by days out; the bout day revised.
  - CD2: Day 1 to Day 7 and days-out names; the anchor on Day 6; start 55 days before the bout.
  - CD3: a constrained-live session counts as a sparring session for the two-a-week and no-consecutive-days lines.
  - CD4: weeks 3 and 4 run one buffering session plus the HIIT or speed endurance; the second buffering session is dropped under PK-67 by its principle; the coach may restore it in place of Day 1's morning session.
  - CD5: 10.5 governs the week 7 and 8 counts; the taper table's rows are shown beside them as information.
  - CD6: the Day 2 live session stays at Stage 6 or below; all Stage 7–8 work sits in the Day 6 anchor.
  - CD7: week 8 keeps one full rest day, at 5 days out (Part 5 §1.5.1: one full rest day per week, always); the taper table's session-every-day reading is information.
  - CD8: bout day: §11's full cervical pre-activation inside the joint-prep row; a late-call line citing the record's own evidence line.
  - CD9: the weeks 5 and 6 anchor uses the 9.14 warm-up as its rehearsal (+25 min).
  - CD10: about 12 hours a week with two-a-days, booked at 11.0 to 12.0 hours in weeks 1 to 6 (the table above), under Part 5 §1.5.3's "roughly 14"; the gap comes from the primer rule (D-PK72-2) and the dropped live tactical session; the book's midday film blocks (Part 4 §3.8) are not added.
  - CD11 (replaced in round 3): OD-2026-11-16-004 reaches the 2 days out page by its plain principle, so the USA Boxing line sits beside the book's weigh-in line there.
  - CD12 (round 3): the bout-day plan-day ordinal is 7, behind the six new week-8 rows; the importer's ordinal is the position in the block's list, unique per block (trainingTracks.ts:317; INFERRED reach, the app's plan-ordering code not read); this review file has no ordinal column, so the load package adds it (CAMP-CHECK-1 NOTE 2). The bout day's plan-day note carries none of this, since coaches see plan-day notes (coordinator round 5).
- SET BY THIS BUILD: the taper check reads the taper table's volume bands against the booked minutes of the matching week-6 days, by band (days 14–11 against week-6 Days 1–4, 10–8 against Days 5–6, 7–5 against Days 1–2, 4–3 against Days 4–5, 2 against Day 6; rest days left out), within 5 percentage points, or at the figure shown below with its reason; an AI reading of 'volume vs. peak'.
- SET BY THIS BUILD: three taper bands sit more than 5 points from the table and are shown here with their reason (coordinator ruling on point 9): days 14–11 run 79 percent of week 6 against the table's 70; days 7–5 run 45 percent against 40; days 4–3 run 38 percent against 30. The reason is the same for all three: the warm-ups and cool-downs (§11, §12) keep their minutes while 4.5.2 cuts the conditioning, strength, sparring and pad work, so they weigh more as the days shorten; main work alone (warm-ups and cool-downs left out) runs 72, 25 and 24 percent.

## 11. Day 6 — Sparring (weeks 1 to 4 and 7) (new:camp-d6-sparring)

Total 80 min (AM 80 min). Day role: sparring anchor. Contact structure: contact. Plan days: week 1 Day 6; week 2 Day 6; week 3 Day 6; week 4 Day 6; week 7 Day 6.

Minutes by week (BT-RULINGS-1 R3): week 1 62 min; week 2 65 min; week 3 74 min; week 4 80 min; week 7 62 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Arrival and Preparation: Wraps, Headgear, Gloves, Light Movement | B | none | 5 |
| 2 | AM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 15 |
| 3 | AM | partner | Partner Drill Contract | B | light_technical | 2 |
| 4 | AM | sparring | Open Sparring | B | open_sparring | 30 |
| 5 | AM | film | Sparring Debrief | B | none | 3 |
| 6 | AM | bagwork | Bag Work With Stated Purpose | B | light_technical | 12 |
| 7 | AM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 11 |
| 8 | AM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 2 |

Week by week:
- Step 4 (Open Sparring), clock: weeks 1 and 7: 4 x 2 min = 11 min, total 12 min; week 2: 5 x 2 min = 14 min, total 15 min; week 3: 8 x 2 min = 23 min, total 24 min; week 4: as booked, total 30 min.

Choices:
- SOURCE: Part 9 §9.4 (75 min: extended warm-up 15, agreement 2, sparring 30 as 6 x 2 min with 1-min intervals and a 15 s / 15 s debrief, post-sparring specific 15, cool-down + symptom screen + log 13); §11: before sparring, extend the warm-up to 20 min; §12 log items.
- SOURCE: 10.5 sparring lines, weeks 1 to 4 and 7; Part 4 §3.8: sparring 8–10 rounds; Part 4 §4.5.2 days 10–8: one light sparring session, 4–6 rounds at 60%; Part 4 §3.6: partners chosen deliberately, the one better than you for the hard rounds, sparingly; Part 6 §9.4, §9.5, §9.6.1 and §9.6.4.
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged; the other Long Road weekly and camp counts are shown as information (BT-RULINGS-1 R10).
- OWNER: open sparring is open_sparring (Q-69); day role sparring anchor (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture and the stronger partner serves the lesson (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on the Watch of the step where the pairs are set.
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on the agreement step.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09). This page books 20.
- SET BY THIS BUILD: the sparring step is booked at week 4's 10 x 2 min with 1-min intervals (Part 4 §3.8's 8–10), with 4, 5, 8 and 4 rounds in weeks 1, 2, 3 and 7; built on the Long Road's figures, the coach sets the rounds and the stage (BT-RULINGS-1 R9 and R10); partner changes happen in the 1-minute intervals.
- SET BY THIS BUILD: the 20-minute warm-up as Arrival and Preparation 5 + Phase 1 Warm-Up 15; the post-sparring block as Sparring Debrief 3 + Bag Work With Stated Purpose 12; the cool-down's 13 as 11 and 2, the log line moving into Evaluate → Reset; up to 4 rounds filmed for the film review on Day 7.
- SET BY THIS BUILD: the agreement step states 9.6.4's three items in place of the linked Partner Drill Contract's leader, intensity cap and stop signal; the book governs.
- SET BY THIS BUILD: the stage plan by week (week 1 Stage 5; week 2 Stages 5–6; week 3 Stage 6; week 4 up to 8 hard at Stages 6–7; week 7 Stage 5 at 60%) is a plan, not a prescription; the plan day carries it, and the coach sets the stage within the athlete's level.
- OWNER: step 2's warm-up drill carries the owner's check and log, and the step runs it: the boxer resets to stance after each push, and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).
- OWNER: step 4's 30 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this camp: apply, do not ask again). The Min column above shows them as information.

## 12. Day 6 — Competition simulation (weeks 5 and 6) (new:camp-d6-compsim)

Total 125 min (AM 125 min). Day role: sparring anchor. Contact structure: contact. Plan days: week 5 Day 6; week 6 Day 6.

Minutes by week (BT-RULINGS-1 R3): week 5 125 min; week 6 125 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Competition Warm-Up Rehearsal: Wraps, General Movement, Joint Prep, Cervical Pre-Activation | B | light_technical | 14 |
| 2 | AM | warmup | Shadow With an Imagined Opponent | B | none | 8 |
| 3 | AM | warmup | Pad Round With Called Sequences | B | light_technical | 8 |
| 4 | AM | warmup | Competition Warm-Up Rehearsal: Gloves, Activation, Pre-Performance Routine, Physical Activation | B | none | 10 |
| 5 | AM | partner | Partner Drill Contract | B | light_technical | 2 |
| 6 | AM | sparring | Full competition simulation with all of the above | B | open_sparring | 15 |
| 7 | AM | craft | Structured Debrief at the Break | B | none | 5 |
| 8 | AM | sparring | Live Rounds: New Partner, a Bout Scenario Imposed | B | open_sparring | 16 |
| 9 | AM | sparring | Technical Rounds on What Failed | B | controlled_sparring | 17 |
| 10 | AM | bagwork | Bag Work With Stated Purpose | B | light_technical | 15 |
| 11 | AM | cooldown | Cool-Down and Recovery: Active Recovery, Mobility, Nutrition, Symptom Screen, Log | B | none | 15 |

Choices:
- SOURCE: Part 4 §3.9.1 (100 min: pre-session 15, sparring block 55, post-sparring specific 15, cool-down and recovery 15); Part 9 §9.14 warm-up rows and its line: Rehearsed identically in camp; §11: full cervical pre-activation before competition.
- SOURCE: 10.5 weeks 5 and 6; Part 6 §9.2 Stage 8 (camp weeks 4–6 only), §9.5 and §9.6.1.
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged; the other Long Road weekly and camp counts are shown as information (BT-RULINGS-1 R10).
- OWNER: competition-representative sparring is open_sparring (Q-69); day role sparring anchor (D-PK67-6, PK-67, as D-PK63-2 and Q-54).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture and the stronger partner serves the lesson (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on the Watch of the step where the pairs are set.
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on the agreement step.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09). On this page the 9.14 rehearsal (40 min) takes the warm-up's place under CAMP-RULINGS-1 CD9; the coach may cut it to 15–20.
- OWNER: the post-sparring minutes go to the earliest useful break in the chain (D-PK71-11), in place of 3.9.1's 'single largest error'; the owner rule leads, the Long Road line stays as source.
- SET BY THIS BUILD: the 9.14 warm-up (40 min) takes the place of 3.9.1's 15-minute pre-session, so the bout-day warm-up is rehearsed twice; the session runs 125 min (CAMP-RULINGS-1 CD9).
- SET BY THIS BUILD: the sparring clocks are built on 3.9.1's 3 x 3 min blocks, the Long Road's figures; the coach sets the rounds (BT-RULINGS-1 R9 and R10); the 55-minute block splits 2 (the agreement), 15, 5, 16 and 17.
- SET BY THIS BUILD: the plan, 9 rounds with 6 hard (rounds 1–6 at Stages 7–8), keeps the week at 15 or 13 rounds with Day 2, inside 10.5's 14–18 and 12–16, and the hard rounds under the ceiling of 8; rounds 4–6 at Stage 7 and rounds 7–9 controlled_sparring at Stage 5 are AI readings of 3.9.1.
- SET BY THIS BUILD: the post-sparring 3 x 2 min on Bag Work With Stated Purpose with 2-minute rests; the cool-down's active recovery booked at 8 minutes, moving longer only while above 110; up to 4 rounds filmed for the film review. The notes' kit line gives 9.6.1's sparring gloves (16 oz, 18 oz for heavier boxers or size mismatches), the seed's sparring-equipment default on the camp's stages; 3.9.1 asks for the bout's gloves ('Same gloves, same headgear spec, same wraps') and Stage 8 for the bout's glove spec, so the headgear and wraps follow the bout and the 16 oz gloves are an AI reading; the coach may use the bout's gloves.
- OWNER: step 6's 15 and step 8's 16 and step 9's 17 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this camp: apply, do not ask again). The Min column above shows them as information.

## 15. 7 days out — Movement rounds / Pads (week 8, 7 days out) (new:camp-7-days-out)

Total 55 min (PM 55 min). Day role: sparring anchor. Contact structure: contact. Plan days: week 8 7 days out.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | PM | warmup | Arrival and Preparation: Wraps, Headgear, Gloves, Light Movement | B | none | 5 |
| 2 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 15 |
| 3 | PM | partner | Partner Drill Contract | B | light_technical | 2 |
| 4 | PM | sparring | Movement Rounds: Stage 3 Technical Sparring, Movement Only | B | controlled_sparring | 12 |
| 5 | PM | technical | Pad Round With Called Sequences | B | light_technical | 8 |
| 6 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 11 |
| 7 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 2 |

Choices:
- SOURCE: Part 4 §4.5.2 days 7–5 (pad work at full speed in short rounds; movement rounds) and §4.5.3; 10.5 week 8 (0–4 rds movement only); Part 6 §9.2 Stage 3; §11 extended warm-up; §12 symptom screen.
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged; the other Long Road weekly and camp counts are shown as information (BT-RULINGS-1 R10).
- OWNER: live drill rounds are controlled_sparring (Q-69).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture and the stronger partner serves the lesson (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on the Watch of the step where the pairs are set.
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on the agreement step.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09). This page books 20.
- SET BY THIS BUILD: the movement rounds are booked at 10.5's top figure, 4 x 2 min with 1-min intervals; built on the Long Road's figure, the coach sets the rounds (BT-RULINGS-1 R9 and R10); Stage 3 and controlled_sparring are AI readings of 'movement rounds'. Counted over any 7 days rather than by plan week, 13, 9 and 7 days out hold three sessions with contact above light_technical, where the stage default is 2 sparring sessions in 7 days (sparring_sessions_per_7d_max) and Part 6 §9.5 says 2 a week; the taper table places all three, and each plan week holds two or one.
- SET BY THIS BUILD: Movement rounds, a line new to the camp's pages: the book's taper table names them, and the seed library has no movement-rounds drill at the camp's stages, so the line is a new camp drill (BT-RULINGS-1 R12); day role sparring anchor for the week's one live session; the cool-down's 13 as 11 and 2, the log moving into Evaluate → Reset.
- SET BY THIS BUILD: so that §9.6.5 is read before the rounds (R17 A, the coordinator's second addition), the notes carry it and §9.6.6 item 4 moves to step 6, the symptom screen; to fit the notes, the taper's pad line moves to step 5, the filming line to step 7, Stage 3's description to step 4 (where it already stood) and 'a ring' is dropped from the kit.
- OWNER: step 2's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).
- OWNER: step 4's 12 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this camp: apply, do not ask again). The Min column above shows them as information.

## 16. 6 days out — Strength / Pads (week 8, 6 days out) (new:camp-6-days-out)

Total 30 min, the longest slot (AM 24 min, PM 30 min; both slots 54 min). Day role: reinforcement. Contact structure: non_contact. Plan days: week 8 6 days out.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 2 | AM | strength | Trap-bar deadlift | B | none | 9 |
| 3 | AM | strength | Weighted chin-up and pull-up | B | none | 5 |
| 4 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 5 | PM | technical | Pad Round With Called Sequences | B | light_technical | 8 |
| 6 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 7 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: Part 4 §4.5.2 days 7–5 (one strength session: 2 exercises, 2 × 2 @ 85%, explosive intent; pad work at full speed in short rounds); 10.5 week 8 (1 session, 2 exercises); Part 5 §2.8.
- SOURCE: the 85% figure is the Long Road's own (Part 4 §4.5.2) and names the book (BT-RULINGS-1 R2).
- OWNER: day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- SET BY THIS BUILD: the two exercises are the trap-bar deadlift and the weighted chin-up from the camp's own pages (nothing new); §11's warm-up cut to 10 min in the morning; the pads 4 x 1 min.
- OWNER: at least 24 hours between hard sparring and a quality session, 48 hours the more cautious choice; heavy strength counts as a quality session; the same-day 6-hour option and the Tuesday template stay as Long Road information, no new default (PK-83 item 2, final review, Jason 2026-11-08; PK-159, Jason 2026-11-09).
- SET BY THIS BUILD: yesterday's movement rounds are Stage 3 touch contact, not hard sparring (hard read as Stages 7–8, CAMP-DESIGN C6), so PK-83 item 2's 24 hours do not bind this morning's lifts, about 15 hours after them.
- OWNER: steps 2 and 3 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse; step 4's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 17. 4 and 3 days out — Very short, very sharp (week 8, 4 and 3 days out) (new:camp-4-and-3-days-out)

Total 28 min (AM 28 min). Day role: primer. Contact structure: non_contact. Plan days: week 8 4 days out; week 8 3 days out.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 2 | AM | technical | Pad Round With Called Sequences | B | light_technical | 9 |
| 3 | AM | footwork | Skipping, Shadow, Footwork | B | none | 4 |
| 4 | AM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | A | none | 2 |
| 5 | AM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: Part 4 §4.5.2 days 4–3 and §4.5.3 rules 3 and 6; 10.5 week 8 (Minimal, sharp).
- OWNER: day role primer (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- SET BY THIS BUILD: one page used on both days; the full rest in the afternoon is in the notes, not a step; the cool-down is the library cool-down at its shorter level A, 2 minutes, plus 1 minute of Evaluate → Reset carrying the log.
- SET BY THIS BUILD: Skipping, shadow, footwork, a line new to the camp's pages (a new camp drill, BT-RULINGS-1 R12): the taper table's own words; skipping, shadow and footwork run in every warm-up and on the Day 5 primer.
- OWNER: step 1's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 18. 2 days out — Weigh-in day: light movement (week 8, 2 days out) (new:camp-2-days-out)

Total 25 min (AM 25 min). Day role: primer. Contact structure: non_contact. Plan days: week 8 2 days out.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | A | none | 12 |
| 2 | AM | technical | Shadow With an Imagined Opponent | B | none | 8 |
| 3 | AM | cooldown | Diaphragmatic breathing | B | none | 5 |

Choices:
- SOURCE: Part 4 §4.5.2 day 2 and §4.5.3 rule 5; Part 7 §1.8 (day before); Part 7 §2.5 (Amateur boxers should make weight naturally); 10.5 week 8.
- OWNER: the weight lines stay as recorded (PK-58); weight and fight-week nutrition stay on the stage's information entries, never a block (PK-47, PN-18).
- OWNER: day role primer (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: the USA Boxing weigh-in-on-the-day-you-box line, in the seed's own words, sits beside the book's weigh-in line in the notes, nothing on the page edited (OD-2026-11-16-004, OW25-23, Jason 2026-11-16: 'A: Show rule line beside sheet line (Recommended)'; PN-17); OW25-24's ACSM minors and 'Sodium matters' lines do not reach: the page prints no salt or carb line (CAMP-RULINGS-1 round 3, CD11 replaced). USA Boxing rules govern the USA Boxing amateur competition route only, the other lanes using them as a reference baseline (USA Boxing rules, Jason 2026-10-23, OWNER_DECISIONS main :8096); each lane's defaults are vetted against its own governing body (Other lanes are vetted against their governing body, Jason 2026-10-23, :8103).
- SET BY THIS BUILD: the page books 25 minutes, inside the book's 20–30.
- OWNER: step 1's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 19. Bout day — Competition-day warm-up, 35–40 min (wtp_c0c9286e8bc870)

Total 40 min. Day role: none on the seed. Contact structure: non_contact. Plan day: week 8, 1 (bout day).

| Step | Time before | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | 40 min | warmup | Wraps Checked, Then Light General Movement | B | none | 8 |
| 2 | 32 min | warmup | Joint Prep and Mobility With Cervical Pre-Activation | B | light_technical | 6 |
| 3 | 26 min | warmup | Shadow With an Imagined Opponent | B | none | 8 |
| 4 | 18 min | warmup | Pad Round With Called Sequences | B | light_technical | 8 |
| 5 | 10 min | rest | Rest, Breathe, Gloves On | B | none | 4 |
| 6 | 6 min | warmup | Short Sharp Activation: Fast Hands, Footwork Bursts | B | none | 2 |
| 7 | 4 min | warmup | Pre-Performance Routine: Breathing, Cue Words, Imagery of the First Exchange | B | none | 2 |
| 8 | 2 min | warmup | Physical Activation to Raise Heart Rate and Temperature, Then Vaseline and Mouthguard | B | none | 2 |
| 9 | 0 | warmup | Ring Walk | B | none | 0 |

Choices:
- SOURCE: Part 9 §9.14's nine rows, their order and time marks (40, 32, 26, 18, 10, 6, 4, 2, 0 minutes before the ring walk); Part 4 §4.5.2: Competition warm-up protocol only; Part 7 §1.8 fight day; §11: full cervical pre-activation before competition.
- OWNER: the seed's details (contact structure, owner passages, timing rule) and evidence are carried unchanged (D-PK62); the page keeps its seed id as its lineage, a new version of it (OD-2026-09-29-005).
- SET BY THIS BUILD: minutes from the time marks: 8, 6, 8, 8, 4, 2, 2, 2 and 0 (40); the ring walk is a 0-minute row: its Clock reads 0 min and its minutes column is left blank, because the importer takes an item's minutes as 1 to 90 or blank.
- OWNER: the other seven rows link new drills written from their own lines, the seed's words kept in each step (OD-2026-11-19-030; OW27-09; BT-RULINGS-1 R12).
- SET BY THIS BUILD: rows 3 and 4 link Shadow With an Imagined Opponent and Pad Round With Called Sequences, each row's own words kept in the step; the pads row moves from contact none to light_technical, the pad drill's level.
- SET BY THIS BUILD: §11's full cervical pre-activation inside the joint-prep row; the late-call line (repeat the last 6 minutes when the walk is delayed) cites the record's own evidence line (Cunniffe 2017), with the record's label EMERGING, Moderate / Moderate (CAMP-CHECK-3-LEDGER NOTE 1); the book does not say it (CAMP-RULINGS-1 CD8).
- SET BY THIS BUILD: steps 1, 2, 6, 8 and 9 link drills that carry the owner's boxing check in their own records (BT-RULINGS-1 R14), but no check is run on the bout day: the warm-up runs exactly as rehearsed (Part 9 §9.14), and a check would add something new in the final 14 days (Part 4 §4.5.3 rule 4); the page's notes say so (the coordinator's ruling, camp round 4b).

## 1. Day 1 — Aerobic base / Skill acquisition (week 1) (new:camp-d1-wk1)

Total 82 min, the longest slot (AM 45 min, PM 82 min; both slots 127 min). Day role: hard skill. Contact structure: non_contact. Plan days: week 1 Day 1.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Continuous Aerobic Base | B | none | 45 |
| 2 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 3 | PM | technical | Technical Block A, Acquisition: One New Item, Tape Then Pads | B | light_technical | 20 |
| 4 | PM | technical | Technical Block B, Refinement Under Variability: Single Moving Pad, Lead Hand Only | B | light_technical | 20 |
| 5 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 6 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 7 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM Part 5 §3.5.1 (30–60 min continuous at 60–75% HRmax); 10.5 week 1, Conditioning: Aerobic + buffering intro.
- SOURCE: PM Part 3 §1.8.1: warm-up 12, acquisition 20, refinement under variability 20, bag 20, cool-down 10; skill acquisition on fresh days (Part 5 §1.5.1).
- OWNER: corrections follow the owner's timing, and cues are short, stable and reused, from the owner's approved cue families (D-PK82-1, PK-82, Jason 2026-11-03, as D-PK70-2 on 2.3's cue table; owner leads, the Long Road's external-focus, bandwidth and delayed-feedback lines stay as source text).
- SET BY THIS BUILD: no finisher on Day 1, which already has morning conditioning (CAMP-DESIGN §3.4 item 5; the track's owner passage: if sparring quality is the priority, reduce extra conditioning around it); the cool-down is 9 min plus 1 min of Evaluate → Reset carrying the log.
- SET BY THIS BUILD: 45 minutes of aerobic work, inside §3.5.1's 30–60; one 45-minute block at 60–75% rather than 2 x 20 min at threshold.
- OWNER: step 2's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 2. Day 1 — Buffering / Skill acquisition (week 2) (new:camp-d1-wk2)

Total 82 min, the longest slot (AM 58 min, PM 82 min; both slots 140 min). Day role: hard skill. Contact structure: non_contact. Plan days: week 2 Day 1.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity | B | none | 14 |
| 2 | AM | conditioning | Muscle buffering / lactate tolerance | B | none | 34 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 10 |
| 4 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 5 | PM | technical | Technical Block A, Acquisition: One New Item, Tape Then Pads | B | light_technical | 20 |
| 6 | PM | technical | Technical Block B, Refinement Under Variability: Single Moving Pad, Lead Hand Only | B | light_technical | 20 |
| 7 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 8 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 9 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM Part 3 §2.8.2 / Part 9 §9.11 buffering: warm-up 14 (6 min easy building, 4 x 30 s builds with 60 s easy, 2 x 20 s at target, 2 min easy), 2 min efforts with 3 min active recovery, cool-down 10; the 15% rule; the 12–14 mmol/L target.
- SOURCE: 10.5 week 2, Conditioning: Buffering 2x; the second is on Day 4. The 10.4 progression gives 7 x 2 min as the second step.
- SOURCE: PM Part 3 §1.8.1 block minutes, as on the week 1 page.
- SET BY THIS BUILD: no finisher on Day 1 (CAMP-DESIGN §3.4 item 5); the main buffering step books 7 x 2 min plus a 1-minute boxing check before and after (the library drill's own check), so the morning runs 58 min against §2.8.2's 50 for 6 efforts.
- OWNER: step 4's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 3. Day 1 — HIIT / Skill sharpening (weeks 3 and 6) (new:camp-d1-wk3-6)

Total 70 min, the longest slot (AM 45 min, PM 70 min; both slots 115 min). Day role: hard skill. Contact structure: non_contact. Plan days: week 3 Day 1; week 6 Day 1.

Minutes by week (BT-RULINGS-1 R3): week 3 115 min; week 6 115 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | HIIT Warm-Up: Easy, Progressive Builds, Efforts at Target Pace | B | none | 12 |
| 2 | AM | conditioning | High-Intensity Interval Training (HIIT) | B | none | 25 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 8 |
| 4 | PM | warmup | Warm-Up With Robustness Circuit: Standard, Cervical, Shoulder, Thoracic | B | none | 15 |
| 5 | PM | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 6 | PM | technical | Signature Sequences at Speed on Pads and Bag | B | light_technical | 15 |
| 7 | PM | bagwork | Bag Rounds With a Scored Constraint | B | none | 12 |
| 8 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 7 |
| 9 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM Part 3 §1.8.3 / Part 9 §9.10 HIIT: warm-up 12 (5 min easy, 4 x 45 s builds with 45 s easy, 3 x 15 s at target), 4 x 4 min with 2 min recovery, cool-down 8, target 8–12 min above 90% HRmax.
- SOURCE: PM Part 9 §9.2: warm-up + robustness 15, refinement 20 (partner-fed pads, unpredictable), signature sequences 15, bag with KPIs 12 (4 x 2 min), cool-down + log 8.
- SOURCE: 10.5 week 3 (Buffering 2x, HIIT 1x) and week 6 (Speed endurance, HIIT).
- SET BY THIS BUILD: §9.2's constrained-live block (25 min) is left out: it would be a third live session in the week, the day before Day 2's live session; the afternoon runs 70 min against §9.2's 90.
- SET BY THIS BUILD: the main HIIT step books 22 min of intervals plus the drill's boxing check before and after (3 min), so the morning is 45 min, §9.10's total.
- SET BY THIS BUILD: the standard warm-up's five phases as 3, 4, 4, 3 and 1 min to fit §9.2's 15 (§11 lists 3, 4, 4, 3 and 2).

## 4. Day 1 — Speed endurance / Skill sharpening (weeks 4, 5 and 7) (new:camp-d1-wk4-5-7)

Total 70 min, the longest slot (AM 42 min, PM 70 min; both slots 112 min). Day role: hard skill. Contact structure: non_contact. Plan days: week 4 Day 1; week 5 Day 1; week 7 Day 1.

Minutes by week (BT-RULINGS-1 R3): week 4 112 min; week 5 112 min; week 7 86 min 15 s.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Speed Endurance Warm-Up: Progressive Builds to Full Speed | B | none | 12 |
| 2 | AM | conditioning | Speed Endurance: Maximal Short Efforts | B | none | 12 |
| 3 | AM | conditioning | Speed Endurance: Efforts Above Test Speed | B | none | 12 |
| 4 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 6 |
| 5 | PM | warmup | Warm-Up With Robustness Circuit: Standard, Cervical, Shoulder, Thoracic | B | none | 15 |
| 6 | PM | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 7 | PM | technical | Signature Sequences at Speed on Pads and Bag | B | light_technical | 15 |
| 8 | PM | bagwork | Bag Rounds With a Scored Constraint | B | none | 12 |
| 9 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 7 |
| 10 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Week by week:
- Step 2 (Speed Endurance: Maximal Short Efforts), dose: week 4: 6 x 20 s; week 5: 6 x 20 s; week 7: 4 x 20 s.
- Step 2 (Speed Endurance: Maximal Short Efforts), clock: weeks 4 and 5: as booked, total 12 min; week 7: 4 x 20 s maximal with 100 s recovery = 6 min 20 s, total 8 min.
- Step 3 (Speed Endurance: Efforts Above Test Speed), dose: week 4: 4 x 45 s; week 5: 4 x 45 s; week 7: 3 x 45 s.
- Step 3 (Speed Endurance: Efforts Above Test Speed), clock: weeks 4 and 5: as booked, total 12 min; week 7: 3 x 45 s with 3 min recovery = 8 min 15 s, total 8 min 15 s.
- Step 6 (Pad Round With Called Sequences), clock: weeks 4 and 5: as booked, total 20 min; week 7: 4 x 2 min with 1 min = 11 min, total 14 min.
- Step 7 (Signature Sequences at Speed on Pads and Bag), clock: weeks 4 and 5: as booked, total 15 min; week 7: 2 x 2 min with 1 min = 5 min, total 9 min.
- Step 8 (Bag Rounds With a Scored Constraint), clock: weeks 4 and 5: as booked, total 12 min; week 7: 2 x 2 min with 1 min = 5 min, total 6 min.

Choices:
- SOURCE: AM Part 9 §9.12 speed endurance: warm-up 12, set 1 6 x 20 s maximal with 100 s recovery, set 2 4 x 45 s at ~105% VIFT with 3 min recovery, cool-down 6.
- SOURCE: PM Part 9 §9.2 block minutes, as on the weeks 3 and 6 page; 10.5 weeks 4, 5 and 7; Part 4 §4.5.2 days 14–11: full-intensity conditioning at reduced volume.
- OWNER: variability once the target pattern exists, no chaos before control (D-PK82-2); a Harder line, more load or a higher stage only once the owner's readiness gates show (D-PK82-4) (PK-82, Jason 2026-11-03; owner leads, the Long Road's variability text and competency gate stay as source text and starting defaults).
- SET BY THIS BUILD: §9.12's blocks add to 42 min against its 40-minute title; the page books the blocks (42).
- SET BY THIS BUILD: no speed-endurance drill was found in the seed library by name, so the session's warm-up and two sets link new camp drills written from their lines (BT-RULINGS-1 R12).
- SET BY THIS BUILD: week 7 (14 days out) cuts set 1 to 4 efforts, set 2 to 3, and the afternoon's pads, sequences and bag rounds (the taper check prints the ratio); §9.2's constrained-live block is left out, as on the weeks 3 and 6 page.
- SET BY THIS BUILD: the 10.5 week 5 line asks for speed endurance twice; the second is on Day 4.

## 5. Day 2 — Strength A / Constrained live (weeks 1 and 2) (new:camp-d2-wk1-2)

Total 75 min, the longest slot (AM 55 min, PM 75 min; both slots 130 min). Day role: reinforcement. Contact structure: contact. Plan days: week 1 Day 2; week 2 Day 2.

Minutes by week (BT-RULINGS-1 R3): week 1 130 min; week 2 130 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 2 | AM | power | Jump squat | C | none | 5 |
| 3 | AM | power | Medicine ball punch throw | B | none | 5 |
| 4 | AM | strength | Trap-bar deadlift | B | none | 20 |
| 5 | AM | strength | Rear-foot-elevated split squat | B | none | 5 |
| 6 | AM | strength | Weighted chin-up and pull-up | B | none | 5 |
| 7 | AM | strength | Robustness: Cervical, Shoulder, Thoracic | B | none | 5 |
| 8 | PM | warmup | Pressure-Session Warm-Up: Standard Warm-Up Plus Lateral Movement | B | none | 15 |
| 9 | PM | craft | Pressure-Fighter Briefing: The Problem and Its Four Solutions | B | none | 3 |
| 10 | PM | technical | Isolated Solutions: Each Solution Drilled Separately at Low Intensity | B | light_technical | 18 |
| 11 | PM | partner | Partner Drill Contract | B | light_technical | 2 |
| 12 | PM | sparring | Constrained Live vs. Pressure: Taped Channel, No Straight-Line Retreat | A | controlled_sparring | 12 |
| 13 | PM | technical | Ropes escape and reset | B | none | 8 |
| 14 | PM | technical | Corner Escape | B | light_technical | 7 |
| 15 | PM | cooldown | Pressure-Session Debrief: What Worked, What Failed, Two Exchanges on Film | B | none | 10 |

Week by week:
- Step 2 (Jump squat), dose: week 1: 4 x 3 jump squats at 30 percent of 1RM (Long Road figure); week 2: 4 x 3 at that load.
- Step 3 (Medicine ball punch throw), dose: week 1: 3 x 3 throws each side; week 2: 3 x 3 each side.
- Step 4 (Trap-bar deadlift), dose: week 1: 4 x 5 trap-bar deadlift at 80 percent of 1RM (Long Road figure); week 2: 4 x 4 at 85 percent of 1RM (Long Road figure).
- Step 5 (Rear-foot-elevated split squat), dose: week 1: 2 x 5 each side at RPE 7; week 2: 2 x 5 each side at RPE 7.
- Step 6 (Weighted chin-up and pull-up), dose: week 1: 3 x 4 weighted chin-ups; week 2: 3 x 4 weighted.
- Step 12 (Constrained Live vs. Pressure: Taped Channel, No Straight-Line Retreat), dose: week 1: inside the taped channel, partner at 60 percent; week 2: channel lifted, open controlled at 50 to 70 percent at Stage 5.

Choices:
- SOURCE: AM in Part 4 §3.9.2's shape (warm-up 10, power 10, primary 20, secondary 10, robustness 5) with Part 3 §2.8.1's ladder on the primary lift (wk1 4×5@80%, wk2 4×4@85%).
- SOURCE: PM Part 9 §9.3 (warm-up 12, briefing 3, isolated solutions 20, constrained live 30, situational 15, debrief + film + cool-down 10); the pressure-fighter content of Part 3 §2.8.3; §12: symptom screen after any session with head contact.
- SOURCE: the %1RM figures (30%, 80%, 85%) are the Long Road's own (Part 4 §3.9.2, Part 3 §2.8.1) and name the book (BT-RULINGS-1 R2).
- OWNER: constrained-live rounds are controlled_sparring (Q-69), so the page is a contact page; day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: the partner plays one or two of the pressure fighter's habits in the isolated solutions and the live rounds, not a full imitation (D-PK67-3, on the 9.3 tactical session, LR-219, Jason 2026-10-31; the same rule as D-PK71-4, PK-71, Jason 2026-11-01, and D-PK66-3; the Long Road line stays).
- OWNER: the ropes and corner escapes are trained with their exit and reset: on the ropes only briefly, then exit, pivot or deny (D-PK71-5, PK-71, Jason 2026-11-01); each defence trained with its return, exit or reset (D-PK66-1, PK-66); no dead defense, every defense exits or returns (D-PK82-7, PK-82); the partner pressures without punching, so no counter follows in these escapes (D-PK70-6 allows one when structure allows).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the coach plays the clips and the athlete watches beside the coach: OD-2026-12-16-001 (Jason 2026-12-16, 'Yes, with the coach'); OD-2026-10-04-003 still applies: athletes and parents do not open tagged sparring clips themselves.
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture and the stronger partner serves the lesson (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on the Watch of the step where the pairs are set.
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on the agreement step.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09).
- AI DECISION (Jason may override): PK-160 sets the ordinary warm-up before sparring at 15 to 20 minutes, the coach's choice. Page 12 rehearses the 9.14 bout-day warm-up, which the book has rehearsed identically in camp, so its 40 minutes stand.
- OWNER: at least 24 hours between hard sparring and a quality session, 48 hours the more cautious choice; heavy strength counts as a quality session; the same-day 6-hour option and the Tuesday template stay as Long Road information, no new default (PK-83 item 2, final review, Jason 2026-11-08; PK-159, Jason 2026-11-09).
- SET BY THIS BUILD: heavy strength in the morning and the Stage 4–6 live rounds about 9 hours later: hard sparring is read as the Stage 7–8 rounds (CAMP-DESIGN C6; CAMP-RULINGS-1 CD6), so PK-83 item 2's 24 hours do not bind this day; the morning meets the Long Road's same-day line (≥6 h, Part 5 §1.5.1), which PK-159 keeps as information; to keep 24 hours, move the lifting to the day before.
- SET BY THIS BUILD: 3.9.2's primary dose (4 x 3 at 87–90%) is replaced in weeks 1 and 2 by 2.8.1's ladder, to follow 10.5's moderate-heavy and heavy weeks; 3.9.2's other doses stand.
- SET BY THIS BUILD: the constrained-live step books 3 x 2 min, half of §9.3's 6 x 2 min, so the week (3 here, 4–5 on Day 6) stays inside 10.5's 6–8 rounds; built on the Long Road's figures, the coach sets the rounds (BT-RULINGS-1 R9 and R10); 12 min booked against §9.3's 30, so the afternoon runs 75 min against 90.
- SET BY THIS BUILD: the agreement (Partner Drill Contract, 2 min) is added before the live rounds, taken from the isolated solutions (18 against §9.3's 20), so the owner's stop rule has an agreement to act on; the warm-up before the live rounds is booked at 15, PK-160's low end.
- SET BY THIS BUILD: week 1 at Stage 4, week 2 at Stage 5, following 10.5 (Q-66: the camp follows LR-235; Part 4 §3.6.1's weeks 1–2 Stages 4–6 shown as information); a constrained-live session counts as a sparring session for the two-a-week and no-consecutive-days lines (CAMP-RULINGS-1 CD3).
- SET BY THIS BUILD: §9.3's situational block (15) is Ropes escape and reset 8 + Corner Escape 7, each at Part 3 §2.8.3's 8 repetitions; §11's warm-up is cut to 10 min in the morning (3.9.2's 10).
- OWNER: steps 2, 4, 5 and 6 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).
- OWNER: step 12's 12 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this camp: apply, do not ask again). The Min column above shows them as information.

## 6. Day 2 — Strength A / Tactical live (weeks 3 to 7) (new:camp-d2-wk3-7)

Total 93 min, the longest slot (AM 55 min, PM 93 min; both slots 148 min). Day role: reinforcement. Contact structure: contact. Plan days: week 3 Day 2; week 4 Day 2; week 5 Day 2; week 6 Day 2; week 7 Day 2.

Minutes by week (BT-RULINGS-1 R3): week 3 148 min; week 4 148 min; week 5 144 min 30 s; week 6 126 min 45 s; week 7 106 min 5 s.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 2 | AM | power | Jump squat | C | none | 5 |
| 3 | AM | power | Medicine ball punch throw | B | none | 5 |
| 4 | AM | strength | Trap-bar deadlift | B | none | 20 |
| 5 | AM | strength | Rear-foot-elevated split squat | B | none | 5 |
| 6 | AM | strength | Weighted chin-up and pull-up | B | none | 5 |
| 7 | AM | strength | Robustness: Cervical, Shoulder, Thoracic | B | none | 5 |
| 8 | PM | warmup | Pressure-Session Warm-Up: Standard Warm-Up Plus Lateral Movement | B | none | 15 |
| 9 | PM | craft | Pressure-Fighter Briefing: The Problem and Its Four Solutions | B | none | 3 |
| 10 | PM | technical | Isolated Solutions: Each Solution Drilled Separately at Low Intensity | B | light_technical | 18 |
| 11 | PM | partner | Partner Drill Contract | B | light_technical | 2 |
| 12 | PM | sparring | Situational Spar: Defense Before Score, Ropes Escape, Higher-Pace Finish | B | controlled_sparring | 30 |
| 13 | PM | technical | Ropes escape and reset | B | none | 8 |
| 14 | PM | technical | Corner Escape | B | light_technical | 7 |
| 15 | PM | cooldown | Pressure-Session Debrief: What Worked, What Failed, Two Exchanges on Film | B | none | 10 |

Week by week:
- Step 2 (Jump squat), dose: week 3: 4 x 3 loaded jump squats at 30 percent of 1RM (Long Road figure); week 4: 4 x 3; week 5: 4 x 3; week 6: 2 x 3; week 7: 2 x 3.
- Step 2 (Jump squat), clock: weeks 3, 4 and 5: as booked, total 5 min; weeks 6 and 7: 2 x 15 s with 1 min = 1 min 30 s, total 2 min 30 s.
- Step 3 (Medicine ball punch throw), dose: week 3: 3 x 3 punch throws per side; week 4: 3 x 3; week 5: 3 x 3; week 6: 2 x 3; week 7: 2 x 3.
- Step 3 (Medicine ball punch throw), clock: weeks 3, 4 and 5: as booked, total 5 min; weeks 6 and 7: 2 x 30 s with 1 min = 2 min, total 3 min 30 s.
- Step 4 (Trap-bar deadlift), dose: week 3: 4 x 3 at 88 percent of 1RM (Long Road figure); week 4: 4 x 3 at 87 to 90 percent of 1RM (Long Road figure); week 5: 3 x 3; week 6: 2 x 3; week 7: 2 x 3.
- Step 4 (Trap-bar deadlift), clock: weeks 3 and 4: as booked, total 20 min; week 5: 3 x 30 s with 3 min = 7 min 30 s, total 16 min 30 s; weeks 6 and 7: 2 x 30 s with 3 min = 4 min, total 13 min.
- Step 5 (Rear-foot-elevated split squat), dose: week 3: 2 x 5 per leg at RPE 7; week 4: 2 x 5; week 5: 2 x 5; week 6: 1 x 5; week 7: 1 x 5.
- Step 5 (Rear-foot-elevated split squat), clock: weeks 3, 4 and 5: as booked, total 5 min; weeks 6 and 7: 1 x 1 min 30 s = 1 min 30 s, total 2 min 30 s.
- Step 6 (Weighted chin-up and pull-up), dose: week 3: 3 x 4 chin-ups with added weight; week 4: 3 x 4; week 5: 3 x 4; week 6: 2 x 4; week 7: 2 x 4.
- Step 6 (Weighted chin-up and pull-up), clock: weeks 3, 4 and 5: as booked, total 5 min; weeks 6 and 7: 2 x 30 s with 1 min 15 s = 2 min 15 s, total 3 min 15 s.
- Step 10 (Isolated Solutions: Each Solution Drilled Separately at Low Intensity), clock: weeks 3, 4, 5 and 6: as booked, total 18 min; week 7: 1 x 4 min = 4 min, total 5 min.
- Step 12 (Situational Spar: Defense Before Score, Ropes Escape, Higher-Pace Finish), clock: weeks 3, 4 and 5: as booked, total 30 min; weeks 6 and 7: 4 x 2 min = 11 min, total 24 min.
- Step 13 (Ropes escape and reset), dose: week 7: 4 repetitions.
- Step 13 (Ropes escape and reset), clock: weeks 3, 4, 5 and 6: as booked, total 8 min; week 7: 4 x 15 s with 45 s = 3 min 15 s, total 4 min.
- Step 14 (Corner Escape), dose: week 7: 4 repetitions.
- Step 14 (Corner Escape), clock: weeks 3, 4, 5 and 6: as booked, total 7 min; week 7: 4 x 15 s with 40 s = 3 min, total 3 min 20 s.

Choices:
- SOURCE: AM Part 4 §3.9.2 (jump squat 4 x 3 @ 30% 1RM, medicine-ball punch throw 3 x 3/side, trap-bar deadlift 4 x 3 @ 87–90% with 3 min rest, split squat 2 x 5/side @ RPE 7, chin-up 3 x 4 weighted, robustness 5); week 3's primary from Part 3 §2.8.1 (wk3 4×3@88%).
- SOURCE: 10.5 strength by week; Part 4 §4.5.2 days 14–11: Strength: 2 sessions, heavy loads, ~50% volume.
- SOURCE: PM Part 9 §9.3 and Part 3 §2.8.3, as on the weeks 1 and 2 page; §12 symptom screen after head contact.
- OWNER: situational live rounds are controlled_sparring (Q-69); day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: the partner plays one or two of the pressure fighter's habits in the isolated solutions and the live rounds, not a full imitation (D-PK67-3, on the 9.3 tactical session, LR-219, Jason 2026-10-31; the same rule as D-PK71-4, PK-71, Jason 2026-11-01, and D-PK66-3; the Long Road line stays).
- OWNER: the ropes and corner escapes are trained with their exit and reset: on the ropes only briefly, then exit, pivot or deny (D-PK71-5, PK-71, Jason 2026-11-01); each defence trained with its return, exit or reset (D-PK66-1, PK-66); no dead defense, every defense exits or returns (D-PK82-7, PK-82); the partner pressures without punching, so no counter follows in these escapes (D-PK70-6 allows one when structure allows).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the coach plays the clips and the athlete watches beside the coach: OD-2026-12-16-001 (Jason 2026-12-16, 'Yes, with the coach'); OD-2026-10-04-003 still applies: athletes and parents do not open tagged sparring clips themselves.
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture and the stronger partner serves the lesson (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on the Watch of the step where the pairs are set.
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on the agreement step.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09).
- OWNER: at least 24 hours between hard sparring and a quality session, 48 hours the more cautious choice; heavy strength counts as a quality session; the same-day 6-hour option and the Tuesday template stay as Long Road information, no new default (PK-83 item 2, final review, Jason 2026-11-08; PK-159, Jason 2026-11-09).
- SET BY THIS BUILD: heavy strength in the morning and the Stage 4–6 live rounds about 9 hours later: hard sparring is read as the Stage 7–8 rounds (CAMP-DESIGN C6; CAMP-RULINGS-1 CD6), so PK-83 item 2's 24 hours do not bind this day; the morning meets the Long Road's same-day line (≥6 h, Part 5 §1.5.1), which PK-159 keeps as information; to keep 24 hours, move the lifting to the day before.
- SET BY THIS BUILD: 3.9.2's primary is cut by sets from week 5 (3 sets, then 2 in weeks 6 and 7), and 3.9.2's power and 3.9.2's secondary from week 6 (2 sets of power; 1 x 5 split squat and 2 x 4 chin-ups), to follow 10.5's low volume (week 5), minimal (week 6) and heavy, low volume (week 7) lines; the %1RM stays at the book's 87–90.
- SET BY THIS BUILD: §9.3's 30-minute constrained-live block runs Situational Spar at Stage 6, all Stage 7–8 work in the Day 6 anchor (CAMP-RULINGS-1 CD6); 6 x 2 min in weeks 3 to 5 and 4 x 2 min in weeks 6 and 7, built on the Long Road's figure, the coach sets the rounds (BT-RULINGS-1 R9 and R10).
- SET BY THIS BUILD: the agreement (2 min) is added before the live rounds, taken from the isolated solutions (18 against §9.3's 20); the warm-up before the live rounds is booked at 15, PK-160's low end.
- SET BY THIS BUILD: week 7 (13 days out) runs 4 rounds at Stage 6, inside 10.5's 4–8 for the week; the taper table's 6–8 for this session is shown as information (CAMP-RULINGS-1 CD5); week 7 also cuts the isolated solutions and the escapes.
- SET BY THIS BUILD: §9.3's situational block is Ropes escape and reset 8 + Corner Escape 7 at §2.8.3's 8 repetitions; §11's warm-up is cut to 10 min in the morning (3.9.2's 10); the trap bar, not a back squat, in the heavy sparring weeks (Part 5 §2.8).
- OWNER: steps 2, 4, 5 and 6 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).
- OWNER: step 12's 30 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this camp: apply, do not ask again). The Min column above shows them as information.

## 7. Day 3 — Recovery / Light skill (weeks 1 to 7) (new:camp-d3)

Total 75 min, the longest slot (AM 40 min, PM 75 min; both slots 115 min). Day role: recovery. Contact structure: non_contact. Plan days: week 1 Day 3; week 2 Day 3; week 3 Day 3; week 4 Day 3; week 5 Day 3; week 6 Day 3; week 7 Day 3.

Minutes by week (BT-RULINGS-1 R3): week 1 115 min; week 2 115 min; week 3 115 min; week 4 115 min; week 5 115 min; week 6 115 min; week 7 88 min 40 s.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Continuous Aerobic Base | B | none | 20 |
| 2 | AM | mobility | Post-Session Mobility | B | none | 12 |
| 3 | AM | cooldown | Diaphragmatic breathing | B | none | 5 |
| 4 | AM | cooldown | Log and Review | B | none | 3 |
| 5 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 6 | PM | technical | Low-Intensity Refinement: The Week's Item in Shadow and on Pads | B | light_technical | 16 |
| 7 | PM | footwork | Shadow with direction calls | B | none | 11 |
| 8 | PM | footwork | Mirror movement | B | none | 11 |
| 9 | PM | footwork | Shoulder tag | B | light_technical | 15 |
| 10 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 11 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Week by week:
- Step 6 (Low-Intensity Refinement: The Week's Item in Shadow and on Pads), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 16 min; week 7: 1 x 2 min shadow = 2 min, total 8 min 30 s.
- Step 7 (Shadow with direction calls), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 11 min; week 7: 2 x 2 min with 1 min = 5 min, total 5 min.
- Step 8 (Mirror movement), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 11 min; week 7: 2 x 2 min with 40 s = 4 min 40 s, total 5 min 40 s.
- Step 9 (Shoulder tag), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 15 min; week 7: 2 x 2 min with 30 s = 4 min 30 s, total 7 min 30 s.

Choices:
- SOURCE: AM Part 9 §9.13 recovery (easy aerobic 20, mobility 12, breathing 5 in the 4-2-6 pattern, log and review 3).
- SOURCE: PM Part 4 §3.8's light skill session (75 min: low intensity refinement, footwork, distance games); Part 6 §5.3 distance games (Shoulder tag; Mirror); Shadow with direction calls and Mirror movement at the library's 4 x 2 min, Shoulder tag at 5 x 2 min.
- OWNER: before the afternoon's main work the coach runs the owner's readiness scan and adjusts the session; an athlete may attend at a lower level (D-PK82-6, PK-82, Jason 2026-11-03; the Long Road's recovery signals stay as source text and starting defaults), on the afternoon warm-up.
- OWNER: the recovery day is protected (D-PK72-2: when the LR-087 camp week is used, the owner's weekly roles apply); day role recovery (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- SET BY THIS BUILD: the afternoon's 75 minutes split as warm-up 12, refinement 16, direction calls 11, mirror 11, shoulder tag 15, cool-down 9 and Evaluate → Reset 1.
- SET BY THIS BUILD: week 7 (12 days out) cuts the refinement, direction calls, mirror and shoulder tag rounds; nothing new (Part 4 §4.5.3 rule 4).
- OWNER: step 5's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 8. Day 4 — Buffering / Strength B (weeks 1 to 4) (new:camp-d4-wk1-4)

Total 63 min, the longest slot (AM 63 min, PM 45 min; both slots 108 min). Day role: reinforcement. Contact structure: non_contact. Plan days: week 1 Day 4; week 2 Day 4; week 3 Day 4; week 4 Day 4.

Minutes by week (BT-RULINGS-1 R3): week 1 98 min; week 2 103 min; week 3 99 min 30 s; week 4 108 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity | B | none | 14 |
| 2 | AM | conditioning | Muscle buffering / lactate tolerance | B | none | 39 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 10 |
| 4 | PM | warmup | Warm-Up as Standard, Plus Shoulder-Specific and Cervical Work | B | none | 10 |
| 5 | PM | power | Depth jumps and drop jumps | B | none | 10 |
| 6 | PM | power | Ballistic bench press throw | B | none | 8 |
| 7 | PM | power | Medicine ball punch throw | B | none | 6 |
| 8 | PM | power | Plyometric push-ups, clap push-ups, drop push-ups | B | none | 6 |
| 9 | PM | strength | Robustness: Cuff, Scapular, Thoracic, Cervical, Grip | B | none | 5 |

Week by week:
- Step 2 (Muscle buffering / lactate tolerance), dose: week 1: 6 x 2 min; week 2: 7 x 2 min; week 3: 8 x 2 min; week 4: 8 x 2 min.
- Step 2 (Muscle buffering / lactate tolerance), clock: week 1: 6 x 2 min = 27 min, total 29 min; week 2: 7 x 2 min = 32 min, total 34 min; weeks 3 and 4: as booked, total 39 min.
- Step 5 (Depth jumps and drop jumps), dose: week 1: 4 x 4 drop jumps; week 2: 4 x 4; week 3: 3 x 4; week 4: 4 x 4.
- Step 5 (Depth jumps and drop jumps), clock: weeks 1, 2 and 4: as booked, total 10 min; week 3: 3 x 30 s with 2 min = 5 min 30 s, total 7 min 30 s.
- Step 6 (Ballistic bench press throw), dose: week 1: 4 x 3 ballistic bench throws at 35 percent of 1RM (Long Road figure); week 2: 4 x 3; week 3: 3 x 3; week 4: 4 x 3.
- Step 6 (Ballistic bench press throw), clock: weeks 1, 2 and 4: as booked, total 8 min; week 3: 3 x 15 s with 2 min = 4 min 45 s, total 5 min 45 s.
- Step 7 (Medicine ball punch throw), dose: week 1: 4 x 4 punch throws per side; week 2: 4 x 4; week 3: 3 x 4; week 4: 4 x 4.
- Step 7 (Medicine ball punch throw), clock: weeks 1, 2 and 4: as booked, total 6 min; week 3: 3 x 30 s with 1 min = 3 min 30 s, total 4 min 30 s.
- Step 8 (Plyometric push-ups, clap push-ups, drop push-ups), dose: week 1: 3 x 4 plyometric push-ups; week 2: 3 x 4; week 3: 2 x 4; week 4: 3 x 4.
- Step 8 (Plyometric push-ups, clap push-ups, drop push-ups), clock: weeks 1, 2 and 4: as booked, total 6 min; week 3: 2 x 15 s with 2 min = 2 min 30 s, total 3 min 45 s.

Choices:
- SOURCE: AM Part 3 §2.8.2 / Part 9 §9.11 buffering; the 10.4 progression 6, 7, 8 x 2 min; 10.5 conditioning: week 1 buffering intro, weeks 2 to 4 buffering 2x.
- SOURCE: PM Part 9 §9.7: warm-up 10, plyometric 10 (drop jumps 4 x 4), upper explosive 20 (ballistic bench throw 4 x 3 @ 35%; MB punch throw 4 x 4/side; plyometric push-up 3 x 4), upper strength 18, robustness 8, cool-down 4; Part 4 §3.8: Strength 45 min: power/contrast, throws, plyometrics.
- OWNER: at least 24 hours between hard sparring and a quality session, 48 hours the more cautious choice; heavy strength counts as a quality session; the same-day 6-hour option and the Tuesday template stay as Long Road information, no new default (PK-83 item 2, final review, Jason 2026-11-08; PK-159, Jason 2026-11-09).
- SOURCE: the Long Road decides what counts as a quality session: new technical acquisition, maximal strength, maximal velocity work (Part 1 §3.2.2; 10.5 layout). The 24 hours apply to those: this evening's maximal-velocity work ends about 38 hours before the anchor's first round.
- OWNER: the buffering block may be dropped in heavy sparring weeks (PK-67: D-PK67-4 on 10.4's buffering block, as D-PK66-5 on 2.8.2's buffering session); the 24-hour spacing stays; day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: the 9.7 session ends with the owner's post-strength check, a SKILL-01 reset or a SKILL-02 jab-recovery check, and the log, inside the last step's minutes, with no Long Road minutes changed (D-PK72-4, PK-72, Jason 2026-11-02; DOC-072 W-PHYS-02-A); the 45-minute cut has no cool-down, so the check closes the robustness step (SET BY THIS BUILD).
- SET BY THIS BUILD: weeks 3 and 4 run one buffering session, not 10.5's two; the second is dropped under PK-67 by its principle; the coach may restore it in place of Day 1's morning session (CAMP-RULINGS-1 CD4).
- SET BY THIS BUILD: Strength B moves from the primer day to Day 4's evening, because the day before the anchor is a primer with no added load (D-PK72-2; CAMP-DESIGN §3.4 item 1); the evening's maximal-velocity work keeps 24 hours from the anchor (about 38), not the more cautious 48.
- SET BY THIS BUILD: 9.7 cut to 45 min: its upper-strength block (18), 3 of its robustness minutes and its 4-minute cool-down are left out; the chin-up stays on Day 2; week 3 drops one set of each power exercise for 10.5's reduced volume.
- SET BY THIS BUILD: week 4 holds week 3's 8 x 2 min (the 10.4 progression tops out at 8); the main set is booked at 8 x 2 min plus the drill's 1-minute boxing check before and after; §11's warm-up cut to 10 min (9.7's 10).
- OWNER: steps 5, 6 and 8 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 9. Day 4 — Speed endurance / Strength B (weeks 5 and 6) (new:camp-d4-wk5-6)

Total 42 min, the longest slot (AM 42 min, PM 39 min; both slots 81 min). Day role: reinforcement. Contact structure: non_contact. Plan days: week 5 Day 4; week 6 Day 4.

Minutes by week (BT-RULINGS-1 R3): week 5 81 min; week 6 72 min 30 s.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Speed Endurance Warm-Up: Progressive Builds to Full Speed | B | none | 12 |
| 2 | AM | conditioning | Speed Endurance: Maximal Short Efforts | B | none | 12 |
| 3 | AM | conditioning | Speed Endurance: Efforts Above Test Speed | B | none | 12 |
| 4 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 6 |
| 5 | PM | warmup | Warm-Up as Standard, Plus Shoulder-Specific and Cervical Work | B | none | 10 |
| 6 | PM | power | Depth jumps and drop jumps | B | none | 8 |
| 7 | PM | power | Ballistic bench press throw | B | none | 6 |
| 8 | PM | power | Medicine ball punch throw | B | none | 5 |
| 9 | PM | power | Plyometric push-ups, clap push-ups, drop push-ups | B | none | 5 |
| 10 | PM | strength | Robustness: Cuff, Scapular, Thoracic, Cervical, Grip | B | none | 5 |

Week by week:
- Step 6 (Depth jumps and drop jumps), dose: week 5: 3 x 4 drop jumps; week 6: 2 x 4.
- Step 6 (Depth jumps and drop jumps), clock: week 5: as booked, total 8 min; week 6: 2 x 30 s with 2 min = 3 min, total 5 min 30 s.
- Step 7 (Ballistic bench press throw), dose: week 5: 3 x 3 ballistic bench throws at 35 percent of 1RM (Long Road figure); week 6: 2 x 3.
- Step 7 (Ballistic bench press throw), clock: week 5: as booked, total 6 min; week 6: 2 x 15 s with 2 min = 2 min 30 s, total 3 min 45 s.
- Step 8 (Medicine ball punch throw), dose: week 5: 3 x 4 punch throws per side; week 6: 2 x 4.
- Step 8 (Medicine ball punch throw), clock: week 5: as booked, total 5 min; week 6: 2 x 30 s with 1 min = 2 min, total 3 min 30 s.
- Step 9 (Plyometric push-ups, clap push-ups, drop push-ups), dose: week 5: 3 x 4 plyometric push-ups; week 6: 2 x 4.
- Step 9 (Plyometric push-ups, clap push-ups, drop push-ups), clock: week 5: as booked, total 5 min; week 6: 2 x 15 s with 2 min = 2 min 30 s, total 2 min 45 s.

Choices:
- SOURCE: AM Part 9 §9.12 (warm-up 12, 6 x 20 s maximal with 100 s, 4 x 45 s at ~105% VIFT with 3 min, cool-down 6); 10.5 weeks 5 and 6.
- SOURCE: PM Part 9 §9.7 and Part 4 §3.8, as on the weeks 1 to 4 page; Part 5 §2.8: no heavy lower-body work within 48 h of a competition-simulation session.
- OWNER: at least 24 hours between hard sparring and a quality session, 48 hours the more cautious choice; heavy strength counts as a quality session; the same-day 6-hour option and the Tuesday template stay as Long Road information, no new default (PK-83 item 2, final review, Jason 2026-11-08; PK-159, Jason 2026-11-09).
- SOURCE: the Long Road decides what counts as a quality session: new technical acquisition, maximal strength, maximal velocity work (Part 1 §3.2.2; 10.5 layout). The 24 hours apply to those: this evening's maximal-velocity work ends about 38 hours before the anchor's first round.
- OWNER: day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- OWNER: the 9.7 session ends with the owner's post-strength check, a SKILL-01 reset or a SKILL-02 jab-recovery check, and the log, inside the last step's minutes, with no Long Road minutes changed (D-PK72-4, PK-72, Jason 2026-11-02; DOC-072 W-PHYS-02-A); the 45-minute cut has no cool-down, so the check closes the robustness step (SET BY THIS BUILD).
- SET BY THIS BUILD: §9.12's blocks add to 42 min against its 40-minute title; the page books the blocks; the session's warm-up and two sets link new camp drills (BT-RULINGS-1 R12) because no speed-endurance drill was found in the seed library by name.
- SET BY THIS BUILD: Strength B is booked at week 5's 3 sets of each power exercise and cut to 2 in week 6, for 10.5's low volume and minimal; 9.7's upper-strength block, 3 robustness minutes and cool-down are left out, as on the weeks 1 to 4 page; §11's warm-up cut to 10 min (9.7's 10).
- SET BY THIS BUILD: the evening's maximal-velocity work keeps 24 hours from the anchor (about 38), not the more cautious 48.
- OWNER: steps 6, 7 and 9 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 10. Day 5 — Primer: sharp skill (weeks 1 to 7) (new:camp-d5)

Total 75 min (PM 75 min). Day role: primer. Contact structure: non_contact. Plan days: week 1 Day 5; week 2 Day 5; week 3 Day 5; week 4 Day 5; week 5 Day 5; week 6 Day 5; week 7 Day 5.

Minutes by week (BT-RULINGS-1 R3): week 1 75 min; week 2 75 min; week 3 75 min; week 4 75 min; week 5 75 min; week 6 75 min; week 7 55 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 2 | PM | technical | Shadow With an Imagined Opponent | B | none | 13 |
| 3 | PM | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 4 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 5 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 6 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Week by week:
- Step 2 (Shadow With an Imagined Opponent), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 13 min; week 7: 2 x 2 min with 1 min = 5 min, total 7 min.
- Step 3 (Pad Round With Called Sequences), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 20 min; week 7: 4 x 2 min with 1 min = 11 min, total 14 min.
- Step 4 (Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes), clock: weeks 1, 2, 3, 4, 5 and 6: as booked, total 20 min; week 7: 3 x 3 min with 1 min = 11 min, total 12 min.

Choices:
- SOURCE: Part 4 §3.8's 75-minute skill session (pads, bag, speed work); Part 4 §3.8: sparring is preceded by a lower-fatigue day; Part 4 §4.5.2 days 10–8: sharp technical work at competition intensity.
- OWNER: the day before the anchor is a primer with no added load (D-PK72-2); day role primer (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- SET BY THIS BUILD: the 75 minutes split as warm-up 12, shadow 13, pads 20, bag 20, cool-down 9 and Evaluate → Reset 1; speed work is pads at speed below maximal, not maximal speed intervals, so the day holds no quality session before the anchor.
- SET BY THIS BUILD: week 7 (10 days out) cuts the shadow, pad and bag rounds.
- OWNER: step 1's warm-up drill carries the owner's check and log, and the notes run it: after the warm-up one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

## 13. Day 7 — Rest / Film review and weekly review (weeks 1 to 7 and 5 days out) (new:camp-d7)

Total 55 min, the longest slot (AM 11 min, PM 55 min; both slots 66 min). Day role: off day. Contact structure: non_contact. Plan days: week 1 Day 7; week 2 Day 7; week 3 Day 7; week 4 Day 7; week 5 Day 7; week 6 Day 7; week 7 Day 7; week 8 5 days out.

Minutes by week (BT-RULINGS-1 R3): week 1 51 min; week 2 51 min; week 3 51 min; week 4 51 min; week 5 66 min; week 6 66 min; week 7 51 min; week 8 51 min.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | rest | Post-Session Mobility | B | none | 11 |
| 2 | PM | film | Film Study — Single Question | B | none | 30 |
| 3 | PM | craft | Weekly Review Sheet: Load, Sparring, Body, Decisions | B | none | 10 |
| 4 | PM | craft | Weigh-In and Fight-Week Food Rehearsal | B | none | 15 |

Week by week:
- Step 4 (Weigh-In and Fight-Week Food Rehearsal), clock: weeks 5 and 6: as booked, total 15 min; weeks 1, 2, 3, 4, 7 and 8: not run, total 0 min.

Choices:
- SOURCE: Part 5 §1.5.1 (one full rest day per week); Part 6 §7.3.1 self-review; Appendix G (HARD rounds (7–8) [ceiling: 8]; 7-day mean body mass); 10.5 weight column by week; Part 4 §3.8: weekly review with coach, film study 30 min.
- OWNER: the weight lines stay as recorded (PK-58); the stages' weight information entries stay information, never a block (PK-47, PN-18).
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged; the other Long Road weekly and camp counts are shown as information (BT-RULINGS-1 R10). The review sheet carries an override line, who and why (BT-RULINGS-1 R19).
- OWNER: the coach plays the clips from the app and the athlete watches beside the coach: OD-2026-12-16-001 (Jason 2026-12-16, 'Yes, with the coach'); OD-2026-10-04-003 still applies: athletes and parents do not open tagged sparring clips themselves.
- OWNER: the film review plays the sparring clips from the app, the only place a clip is kept; filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11); day role off day (D-PK67-6, PK-67, as D-PK63-2 and Q-54).
- OWNER: when a bottleneck is diagnosed, one main adjustment at a time, on the smallest variable that addresses it, with its reason recorded, and a stable week not changed (D-PK82-9, PK-82, Jason 2026-11-03, with D-PK77-3, PK-77; the Master Bottleneck Table's interventions stay as source text and the menu to choose from), in the notes.
- OWNER: pass 2 tags the moments that represent the pattern, with the owner's stable tags (clean exit, chase, reset, decision, composure), the Long Road KPI list staying as source text; each review follows the three passes and ends with one main coaching response, and up to one technical and one tactical fix carry into the next week (D-PK71-2 and D-PK71-3, Jason 2026-11-01, as D-PK66-4; the owner's behavioural KPIs lead, D-PK77-1, PK-77, Jason 2026-11-03).
- SET BY THIS BUILD: the page serves every week, including 5 days out in week 8 (the week's full rest day, CAMP-RULINGS-1 CD7); the override line (who and why, BT-RULINGS-1 R19) is added beside Appendix G's hard-rounds line because whether the app's sparring log records an override's who and why is UNVERIFIED (CAMP-DESIGN §3.5).
- OWNER: each camp week has one primary behavioural emphasis, moving from control to applied movement, disruption response, event picture and sharpening; you name next week's at this review with next week's decisions, and the Long Road's loading order (volume first, intensity peaking late) stays as the pages' source text and starting default (D-OQ159-5, Q-159 item 5 on K-60, Jason 2026-11-04; recorded on the Phase 3 track trk_e5b8bb2f3ea9b8); step 3 and its linked drill, the weekly review sheet, carry it (CAMP-CHECK-2-LEDGER FIX 1, coordinator round 5).
- SET BY THIS BUILD: the anchor films up to 4 rounds, so 12-minute passes 1 and 2 cover the footage (4 x 3 min at most).
- SET BY THIS BUILD: no readiness scan or downgrade when structure breaks is written on this page (D-PK82-6, D-PK82-5): rest and off days are exempt (BT-RULINGS-1 R17 B); step 1 says so, the notes having no room.
- SET BY THIS BUILD: weeks 5 and 6 add step 4, the weigh-in and fight-week food rehearsal (15 min, this build's minutes), so the 2 days out page's rehearsed weigh-in routine and nutrition protocol have a rehearsal behind them before the final 14 days (Part 7 §1.8 and §2.6.1; Part 4 §4.5.3 rule 4; CAMP-CHECK-1 NOTE 3, coordinator round 3).

## 14. 11 days out — Short intense conditioning / Strength (week 7, Day 4) (new:camp-11-days-out)

Total 30 min, the longest slot (AM 30 min, PM 26 min; both slots 56 min). Day role: reinforcement. Contact structure: non_contact. Plan days: week 7 Day 4.

| Step | Slot | Block | Drill | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Speed Endurance Warm-Up: Progressive Builds to Full Speed | B | none | 12 |
| 2 | AM | conditioning | Speed Endurance: Maximal Short Efforts | B | none | 12 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 6 |
| 4 | PM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 5 | PM | strength | Trap-bar deadlift | B | none | 10 |
| 6 | PM | strength | Weighted chin-up and pull-up | B | none | 6 |

Choices:
- SOURCE: Part 4 §4.5.2 days 10–8 (short intense conditioning 4 × 30 s max or 6 × 20 s; strength 1 session, 2 exercises, 2 × 3 @ 85%) and §4.5.3 rules 1 and 4; 10.5 week 7 (Short intense; 1–2 sessions, heavy, low volume).
- SOURCE: the 85% figure is the Long Road's own (Part 4 §4.5.2) and names the book (BT-RULINGS-1 R2).
- OWNER: day role reinforcement (D-PK67-6, PK-67: DOC-027 day roles, as D-PK63-2 and Q-54).
- SET BY THIS BUILD: the days 10–8 conditioning and strength sit on day 11, because day 10 is the primer and day 8 the rest day (CAMP-DESIGN §3.6); the two exercises are the trap-bar deadlift and the weighted chin-up, both from the camp's Day 2 page.
- SET BY THIS BUILD: 6 x 20 s, the taper table's second option, because the athlete knows it from §9.12's set 1; §11's warm-up cut to 10 min.
- OWNER: steps 5 and 6 link lifts that carry the owner's check and log, and each runs it in its Watch: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: 'on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default'; BT-RULINGS-1 R13).

Nothing is loaded in the app. AI wrote these; change anything you like.
