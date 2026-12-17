# BT-1 review sheet: Block Templates — Copy and Adapt, 14 day pages and 12 new drills

Track `trk_89c3ba325a7e0d`, stages T2, AM1–AM3, PR1–PR5. Lane BT-1, App build lane, 2026-12-17 (brief: `WAVE13_2026-12-16.md` on `overwatch/lane-briefs`; App Overwatch's answer A, 2026-12-17).

**AI wrote these.** The workouts session wrote the pages and drills; checkers and fresh readers found 0 faults (REPORTED: BT-CHECK-20, BT-CHECK-22-DELTA, BT-CHECK-22-LEDGER, BT-CHECK-23-DELTA). They are on the owner's end-review list and have not been tested on the floor. Change anything you like.

Source: branch `overwatch/phase1-content-drafts`, commit `4cf06d9fcd70777bba5465f65397aba407059ad0`, `docs/content-review/bt-drafts/`, except the drill file (see "Exit conditions and correction paths" below) and the three files named next. The sheet below is `BT-SHEET.md` (sha256 `4b80574293d065a465c1ecb1b119e9210b2a493a9e3f325c04a35e56d01adafc`) word for word: the workouts session's local copy after App Overwatch's answer A on PR #2836 (two-slot days book their longest slot), made after 4cf06d9f, as are the templates draft (sha256 `f447ef1f733868e517fd8c82216da33065f5bc6c8cc1385e0d897522e93567fa`, the six two-slot lengths) and the steps draft (sha256 `8f186f7286ea764f9d1a1b605350eb00b880e1ffb4df6162386764a6fbfece2b`, two Harder lines after review lane ROUND-75: page 8 step 4 and page 13 step 4, which this sheet does not print). The workouts session keeps each earlier file beside it. Its page sections are in this order: page 13 (sparring) first, then pages 2 and 5 (strength), then the rest.

## Open points for the owner's end review (not settled here)

- AI DECISIONS D8 (the coach types 3 or 4 weeks per block) and D29 (step notes are coach-only), recorded in OD-2026-12-14-003. They are AI decisions, not owner rulings.
- Coordinator calls BT-RULINGS-1 R25 (page 13 prints "a missing one saves with a note", Q-14) and R26 (Corner Escape keeps `light_technical` contact in both plans).
- Filming: pages say to film on the gym's own phone, and consent rulings act in the app. A line such as "only film athletes whose consent covers video" is the owner's call; nothing is added.

## The 12 new drills

Each id is the one the importer mints: `drl_` plus the first 14 hex characters of sha256 of `discipline:name` (contentImport/ids.ts). The six the Eight-week camp links are marked.

| Draft id | Seed id | Name | Contact |
|---|---|---|---|
| `new:drl-block-a-acquisition-one-new-item` | `drl_408f3d03aa64d9` (camp) | Technical Block A, Acquisition: One New Item, Tape Then Pads | light_technical |
| `new:drl-block-b-variability-moving-pad-lead-hand` | `drl_ddf04b03dfd01d` (camp) | Technical Block B, Refinement Under Variability: Single Moving Pad, Lead Hand Only | light_technical |
| `new:drl-strength-warm-up-bike-hips-jumps-neck` | `drl_5eebf2c0868b35` | Strength Warm-Up: Bike, Hips and Ankles, Glutes and Hamstrings, Jump Squats, Neck | none |
| `new:drl-cool-down-hip-stretch-breathing-log` | `drl_e205bba6a7b59b` | Cool-Down: Hip Flexor and Adductor Stretch, Breathing, Log | none |
| `new:drl-block-a-hard-skill-item-again` | `drl_40c93158cecfe6` | Technical Block A, Reinforcement: The Hard-Skill Day's Item Again on a Random Cue | light_technical |
| `new:drl-warm-up-standard-with-cervical` | `drl_d09e5ee3ccf948` (camp) | Warm-Up as Standard, Including Cervical Work | none |
| `new:drl-robustness-cervical-shoulder-thoracic` | `drl_b88470c1caa36b` (camp) | Robustness: Cervical, Shoulder, Thoracic | none |
| `new:drl-block-a-acquisition-archetype-item` | `drl_2a8abfdd27e2d8` | Technical Block A, Acquisition: One Item Aimed at an Archetype Problem | light_technical |
| `new:drl-block-b-refinement-moving-pad-lead-hand` | `drl_f8a6e3395e0e51` | Technical Block B, Refinement: Single Moving Pad, Lead Hand Only | light_technical |
| `new:drl-buffering-warm-up-builds-to-target` | `drl_def93d4f91bf72` (camp) | Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity | none |
| `new:drl-log-and-review` | `drl_bced4f4097a90f` (camp) | Log and Review | none |
| `new:drl-block-a-hard-skill-item-refined` | `drl_bca185cddd1aab` | Technical Block A, Refinement: The Hard-Skill Day's Item on a Random Cue | light_technical |

**Exit conditions and correction paths, rewritten to the library's shape.** On 2026-12-17 the workouts session rewrote these two fields on the 7 drills that are not warm-ups or cool-downs, so they read like the rest of the library: the exit names level B, a share of reps and the pace; the correction path says what to drop back to. That is 14 cells; nothing else changed (App Overwatch's answer A on #2833). The drill file is `bt-new-drills-DRAFT.csv`, sha256 `4836dbf2d1662e9578a973536fa499b329928e1672be66799009cc3e2cf22ec4`, made after that commit and not on that branch: it is in the workouts session's local drafts folder, with the 7 pre-change drafts and the check kept beside it. This PR's seed carries its text exactly (splice proof). A fresh check found 0 faults and 4 notes (REPORTED, `BT-R7-CHECK.md`), left for the owner's review. (1) The robustness drill's correction step 3 (Fix) repeats step 4 (Easier). (2) Four exits add a short phrase taken from the drill's own level B wording, such as "as the holder moves the pad freely". (3) The robustness exit counts "8 of 10 sets", but the drill gives no set count. (4) The 7 cells carry lane BT's mark, not lane R7's; the tests take BT's mark for these drills.

**Labels on each part.** Each level (A, B, C), stop rule and cue of the 12 drills carries its own label, with the drill label's sources and INFERRED. Stop rules are UNTIERED: AI drafted them, and nobody has checked them yet. The six conditioning drills have no cue (OD-2026-10-06-026 ruling 2).

---

# Block Templates — Copy and Adapt: 14 day pages

Track trk_89c3ba325a7e0d, Block Templates — Copy and Adapt (LR-231 and LR-234, Q-66), stages T2, AM1–AM3, PR1–PR5 (Q-67). Two blocks of seven days, Monday to Sunday: the anatomical adaptation block (Long Road 10.1) and the buffering block (10.4). Each page is used in every week of its block; the coach types 3 or 4 weeks when starting the plan (AI DECISION: D8 of OD-2026-12-14-003, an AI decision recorded for review by Jason). Every page keeps its seed id as its lineage, a new version of it (OWNER: OD-2026-09-29-005). Nothing is loaded in the app. AI wrote these; change anything you like.

Labels: SOURCE = the Long Road (corrected 2026-12-14) says it; OWNER = a ruling in OWNER_DECISIONS; AI DECISION = a decision AI made under OD-2026-12-11-005 and recorded in OWNER_DECISIONS (D8 and D29 of OD-2026-12-14-003), for review by Jason, not an owner ruling; SET BY THIS BUILD = chosen here, for the coach or owner to change. OVERWATCH RULING = an App Overwatch ruling on a PR, not an owner ruling.

| Page | Day | Day role | Long Road line | Minutes | Steps | Linked drills |
|---|---|---|---|---|---|---|
| 1 | AA Monday | hard skill | Boxing skill | 90 | 7 | 7 |
| 2 | AA Tuesday | optional support | Strength A | 62 | 9 | 9 |
| 3 | AA Wednesday | optional support | Aerobic 30 min | 41 | 2 | 2 |
| 4 | AA Thursday | reinforcement | Boxing skill | 90 | 7 | 7 |
| 5 | AA Friday | optional support | Strength B | 60 | 9 | 9 |
| 6 | AA Saturday | reinforcement | Boxing + aerobic | 92 | 6 | 6 |
| 7 | AA Sunday | off day | Rest | 11 | 1 | 1 |
| 8 | Buffering Monday | hard skill | Strength (reduced) / Boxing skill | 82 | 13 | 13 |
| 9 | Buffering Tuesday | reinforcement | Buffering / Boxing tactical | 76 | 11 | 11 |
| 10 | Buffering Wednesday | recovery | Recovery / Boxing skill | 82 | 10 | 10 |
| 11 | Buffering Thursday | reinforcement | Buffering / Boxing skill + fatigued technique | 82 | 9 | 9 |
| 12 | Buffering Friday | primer | Strength (reduced) / Boxing skill + fatigued technique | 77 | 13 | 13 |
| 13 | Buffering Saturday | sparring anchor | Sparring | 80 | 8 | 8 |
| 14 | Buffering Sunday | off day | Rest / Film | 30 | 2 | 2 |

Applies to every page:
- SOURCE: the block lines of 10.1 and 10.4 are carried word for word in each page's notes, and the seed's Long Road line stays as the first words of each intent (OWNER: D-PK62).
- OWNER: the seed's details (day role, contact structure) and evidence are carried unchanged, and nothing is deleted (D-PK62; PK-67 day roles, D-PK67-6, as D-PK63-2 and Q-54). The library's one injury rule is not copied into steps (OD-2026-12-02-017). Templates are hidden for minors by default; the coach ticks the box per athlete (OD-2026-10-04-014).
- AI DECISION: step notes are coach-only (D29 of OD-2026-12-14-003, recorded for review by Jason; PR #2706).
- SET BY THIS BUILD: each step note runs Clock, Athlete, Watch, Easier, Harder; every notes field starts "AI draft — coach to edit."; no medical, legal or safety warnings are added; library drill names are used as they are; no day names in step text; no athlete is named as fastest, first or best.
- OVERWATCH RULING (App Overwatch, answer A on PR #2836, 2026-12-17; lane AP's Q1 A, AMATEUR_PRO_PROVENANCE.md:93: 'a multi-slot day takes its longest slot'): a two-slot day's page books its longest slot, not AM and PM together; each step keeps its own minutes, and the page's Total line gives both slots together. The seed's field_labels and stage_keys are not repeated in the draft and stay as they are on the seed.
- OWNER: every step links a library drill: each typed line became its own new AI-draft drill in PPBF words, even where the library holds a similar drill (OD-2026-11-19-030, Jason 2026-11-19, 'B: Turn typed lines into library drills'; OW27-09 in OD-2026-11-20-001, 'B: A new drill for every line'; under OD-2026-09-18-001, every new assignment is built from an active drill; BT-RULINGS-1 R12; exercises live in the drill library, Q-19, Jason 2026-10-25). The 17 steps that were typed (pages 1, 2, 4, 5, 8, 9, 10, 11, 12) link 12 new drills, one per distinct line. They are drafts in bt-new-drills-DRAFT.csv, with their levels, cues and stop rules in bt-new-drill-levels-DRAFT.csv, bt-new-drill-cues-DRAFT.csv and bt-new-drill-stop-rules-DRAFT.csv; their new: ids resolve only when they load in the same package as these pages.
- SET BY THIS BUILD: a linked library drill must be current and list one of this track's stages (or none), so the library's T1/RC1-only drills are not linked. The new drills are real content worded for their line, not boilerplate (OD-2026-12-11-004) and not for a page, so another sheet can link the same drill for the same line: the step keeps its session dose (clock, sets, rounds, rests) and links level B, the drill holds the method, and its levels A and C are the step's Easier and Harder in general form. Cues from the owner's families (D-PK82-1): 'Better spot' on the technical block A drills, 'Feet first' on the technical block B drills; the conditioning drills have none (OD-2026-10-06-026 ruling 2: a cue is required except on conditioning drills). Each technical drill has one stop rule from its line's own watch point. Each conditioning drill (the warm-ups, the robustness circuit, the cool-downs) carries the owner's check, a stop-or-regress line and the log in its own record, the stop a technique or intent stop, in the words of the seed's matching drill where one exists (the Phase 1 Warm-Up, drl_6d21ac893974ec; for the robustness circuit, Thoracic spine mobility, drl_09e85ad8df9c95, W-PHYS-04-A); the steps do not repeat them (D-PK72-3, PK-72; BT-RULINGS-1 R14). No generic stop or safety rule is added (OD-2026-12-02-017).
- SET BY THIS BUILD: the bag block of the pages that follow 1.8.1 (1, 4, 6, 8 and 10) links Bag Rounds on the Session Focus as the library writes it: the coach ties 1.8.1's five round themes, each kept to its KPI, to the session's item, and a theme may repeat; 1.8.1 runs the five themes in order.
- OWNER: the pages that follow 1.8.1 (1, 4, 6, 8 and 10) end the session with Evaluate → Reset: Close the Session on Its One Focus as the last step, inside the cool-down's 10 minutes, with no Long Road minutes changed (D-PK63-7 and Q-57, Jason 2026-10-30: the 90-minute skill session gains an evaluate-and-reset step).
- SET BY THIS BUILD: those 10 minutes are split as the cool-down 9 and Evaluate → Reset 1, and the log line moves into that last minute; the gym's own 1.8.1 record (wtp_c2c4bec001a56b, step 7) books no minutes on the step and shares the cool-down's last minute instead.
- OWNER: the bag rounds of those pages carry the session's one focus: the coach picks the themes that carry it and keeps their KPIs (D-PK63-8 and Q-58, Jason 2026-10-30).
- OWNER: Evaluate → Reset is also the last step inside the cool-down on pages 11 and 12 (afternoons) and 13, whose cool-downs are the standard cool-down of §12, with no Long Road minutes changed (D-PK69-5, Jason 2026-11-01: Evaluate → Reset inside the cool-down; the same step as D-PK63-7, D-PK66-7 and D-PK70-5). Pages 11 and 12 split the 10 minutes as 9 and 1, page 13 its 13 as 11 and 2, the log line moving into the step (SET BY THIS BUILD). Page 9's afternoon ends with 2.8.3's own debrief, and the strength and conditioning sessions get no such step (in the same batch the owner put the step in the LR-218 cool-down and named none for LR-061 or the strength and buffering sessions: D-PK66-7).
- OWNER: where a warm-up is §11's standard warm-up (the mornings of pages 8 and 12, page 9's afternoon, page 13), its task-specific minutes carry the owner's movement activation (stance, stepping, pivots, balance) and decision activation (light cues, no added stress), with no Long Road minutes changed (D-PK69-2, Jason 2026-11-01).
- OWNER: conditioning categories (DOC-027): Category 3, burst, on the buffering sessions (pages 9 and 11) and on 1.8.1's finisher (pages 1 and 4); Category 5, restoration, on the aerobic and recovery work (pages 3, 6 and 10) (Q-55 and D-PK63-3, Jason 2026-10-30; the gym's records carry the same: PK-113 on 1.8.1, PK-198 on the two blocks). Rest, film, warm-up, cool-down, technical and tactical steps, the bag-work block and the strength and sparring lines carry none (PK-113.4; PK-198.4).
- OWNER: PK-82 (B9, Jason 2026-11-03: owner leads on all nine, 13 owner rules on 10 groups; every Long Road line stays as source text and starting default). Corrections and cues (D-PK82-1) and the readiness gates (D-PK82-4) hold in every session and are written out once, on page 1 and page 4. The readiness scan before main work (D-PK82-6) and the downgrade when structure breaks (D-PK82-5) come before the main work of every session (BT-RULINGS-1 R17 B, which withdraws writing them once; clarified in round 14: the session, not the page): both in the record of the new warm-up drill the first step links (pages 2 and 5, and the morning on pages 8, 9, 11 and 12); both in step 1's Watch on pages 1, 3, 4, 6 and 10, and in step 2's on page 13; both in the afternoon warm-up's Watch on pages 8 to 12 (page 11's with the full scan and the lower level). A conditioning block stops when the room can no longer perform the intended lesson (D-PK82-5's second half) on every conditioning block: the finishers (pages 1 and 4, step 5), the buffering (pages 9 and 11, notes, as D-PK77-4), the aerobic blocks (page 3 notes, page 6 step 4, page 10 step 1), and the fatigued and combination blocks through their linked drills' own block stops (page 11 step 7, page 12 step 11; BT-RULINGS-1 R20 C; BT-CHECK-15-LEDGER NOTE 1). The rest and off days (pages 7 and 14) are exempt. Variability (D-PK82-2) is on page 4, sparring rounds (D-PK82-3) on page 13, no dead defense (D-PK82-7) on page 9, one main adjustment (D-PK82-9) on page 14. Not on a page: the intake and first placement (D-PK82-8), which are the T1 entry gate before these stages (T2 on); the owner's stop rules and injury or distress response (D-PK82-5), which the app carries on every drill as its universal stop rule (ust_57413ec14acab2, 'Stop the drill for any injury.'; OD-2026-12-02-017, which also keeps copied generic stop lines out of drill records). The Long Road's own stop and reduction lines are page content (BT-RULINGS-1 R17 A), so page 13 prints 9.6.5 (its notes, read before the rounds) and 9.6.6 item 4 (step 7).
- OWNER: PK-77 (B8, Jason 2026-11-03: owner leads on all six; the Long Road text stays as source text and starting default). The owner's six behavioural KPIs as simple counts or simple quality ratings (page 14's notes) and pass 2's stable tags (step 2's Watch) (D-PK77-1), and the three-pass review ending in one main coaching response (D-PK77-2, as D-PK71-3), are on page 14. The readiness scan (D-PK77-5, as D-PK82-6) comes before every session's main work, as above; on page 13 step 2 it ends: if readiness does not improve, the session is downgraded before live work begins (D-PK77-5). The downgrade by task (D-PK77-4) is beside D-PK82-5 on pages 1 and 4, and beside the Long Road stop lines on pages 8 and 12 (step 2, the jump squats; BT-RULINGS-1 R21), page 8 (notes), pages 9 and 11 (step 2 and notes), page 12 (step 4) and page 13 (notes, beside §9.6.5, the list the seed puts D-PK77-4 beside in Appendix I.2; BT-RULINGS-1 R20 A). Not on a page: the weekly review (D-PK77-3) and the gameplan priorities (D-PK77-6), which these blocks do not carry.
- OWNER: a live cue on a linked drill is the library's cue phrase for that drill (seed_drill_cues.csv, main #2768), an approved cue family first, then the shortest (D-PK70-2, Jason 2026-11-01; the families are D-PK82-1's). Cues on drills with no library phrase stay short and are listed in BT-DISPOSITION-6 (round 7b). Calls (combinations, pivots, direction changes, stop) and the 15 s correction are not cues.
- SET BY THIS BUILD (coordinator rulings, not owner decisions): a %1RM figure the Long Road gives is marked (Long Road figure), and only a figure the book does not give would carry [AI-H], OD-2026-10-04-014's label for an unsourced AI rule of thumb (BT-RULINGS-1 R2); where a dose changes week by week the clock gives each week's minutes and total, and the page's minutes by week are listed under its total (R3); no clock waits on a heart-rate target: the planned minutes are booked and the athlete keeps moving past them only while the heart rate is above 120 (R4); every anatomical adaptation page shows where its 10 minutes of mobility happen (R6).

## 13. Buffering — Saturday — Sparring (wtp_b368e0355b3bbb)

Total 80 min (AM 80 min). Day role: sparring anchor. Contact structure: contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Arrival and Preparation: Wraps, Headgear, Gloves, Light Movement | B | none | 5 |
| 2 | AM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 15 |
| 3 | AM | partner | Partner Drill Contract | B | light_technical | 2 |
| 4 | AM | sparring | Open Sparring | B | open_sparring | 30 |
| 5 | AM | film | Sparring Debrief | B | none | 3 |
| 6 | AM | bagwork | Bag Work With Stated Purpose | B | light_technical | 12 |
| 7 | AM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 11 |
| 8 | AM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 2 |

Choices:
- SOURCE: the sparring session sheet (Part 9 §9.4, 75 min: extended warm-up 15, agreement 2, sparring 30 as 6 x 2 min with 1 min intervals and a 15 s coach / 15 s boxer debrief, post-sparring specific 15 on the single biggest error, cool-down + symptom screen + log 13).
- SOURCE: §11: before sparring, extend the warm-up to 20 min with a longer punching ramp and full cervical pre-activation; §12 log items.
- SOURCE: Part 6 §9.4 Phase 2 weekly prescription, §9.5 ceilings, §9.6.1 kit, §9.6.4 pre-round agreement, §9.6.5 stop criteria, §9.6.6 post-sparring routine (item 1 in the notes; item 4, what a positive symptom screen means, on step 7).
- OWNER: PK-68, final review (Jason, 2026-11-08): the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged. The Long Road's weekly and per-block round counts are shown as information (BT-RULINGS-1 R10, R16); contact page, open_sparring, as seeded (Q-69); day role sparring anchor (PK-67: DOC-027 day roles).
- OWNER: the seed marks six of the 9.5 card lines as the Long Road's absolute sparring ceiling, an overridable default on every stage with sparring (D-Q15): 'Max 2 sparring sessions per week', 'Max 8 HARD rounds per week', 'Never on consecutive days', 'No hard sparring within 10–14 days of a bout', 'Never with an unresolved head injury' and '20–35 total hard rounds across an 8-week camp' (Q-15 and Q-24, Jason 2026-10-25, checkpoint 1; RULES s1 of OD-2026-11-10-001: a hard rule from source material is stored as a default, and every override records who made it and why; BT-RULINGS-1 R15, R16). The notes group all six under 'D-Q15 defaults', five in the seed's words and the 8 a week in PK-68's, which governs every week, camp included (PK-68); step 8's Watch logs an override of one, per athlete, with who made it and why (BT-RULINGS-1 R19). The 2 sessions a week and the 20–35 camp total are defaults, not information (BT-RULINGS-1 R16); the Long Road's weekly and per-block round counts stay information (PK-68; BT-RULINGS-1 R10, R16). The other 9.5 lines (readiness markers, return-to-play, supervision) stay as printed (BT-RULINGS-1 R15). Nothing is withheld (RULES s0 of OD-2026-11-10-001): the notes keep every 9.5 line, the kit, 9.6.5's stop criteria (the lead-in and all six items, read before the rounds) and 9.6.6's item 1 (after the rounds), and step 7 runs the symptom screen with 9.6.6's item 4, all in the book's words (BT-RULINGS-1 R17 A).
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: the Sparring Continuum rules (PK-71, Jason 2026-11-01; owner leads, the Long Road lines stay as source): past the agreement the round is stopped at once, then downgraded, reframed or ended, with no restart until the cause is corrected (D-PK71-7); the corner is silent except to interrupt for safety, total drift or repeated wrong-pattern practice, and the coach's 15 seconds carry one correction or one reinforcement (D-PK71-9 and D-PK71-10, as D-PK70-3 and D-PK70-4); partners rotate once the lesson is stable (D-PK71-8); the post-sparring minutes go to the earliest useful break in the chain, which may not be the biggest visible error (D-PK71-11); 'better than you' rounds stay sparing (1–2) and run only when the coach controls the picture (D-PK71-12); after a layoff, injury, bad experience or concussion the owner's reentry assessment sets the level (D-PK71-6), written on step 1's Watch, where the pairs are set (coordinator round 7b).
- OWNER: every sparring round has a role, a purpose and a coaching focus, with the boxer's stated objective as part of it; when chaos rises above the round's educational value, intensity is reduced or the round is stopped (D-PK82-3, PK-82, Jason 2026-11-03; LR-019's operating rules stay as source text), on step 3.
- OWNER: the warm-up before sparring is the coach's choice within 15 to 20 minutes; §11's 20 and 9.4's 15 both stand as information, no default (PK-160, Jason 2026-11-09); this page books 20.
- OWNER: step 4's 30 minutes are information, not a preset: they load in the step's details with the duration column blank; timers, issuing and presets never read them, and you set contact volume in person (OD-2026-11-17-002, Jason 2026-11-17, 'A: Show as info (Recommended)'; its words reach this amateur and pro track).
- OWNER: step 1's Watch, where you set the pairs, carries the gym's sparring-partner rules: USA Boxing members spar only with USA Boxing members (USA Boxing in the gym (Jason, 2026-10-24)); for professionals the Long Road amateur ceilings stay as defaults (Pro sparring defaults (Jason, 2026-10-24)), and overriding them needs a signed release and a signed risk acknowledgment; a missing one saves with a note (Q-14, main :8219), and professionals do not spar USA Boxing members (Pro sparring defaults (Jason, 2026-10-24), carried in OD-2026-11-10-001). Its 'typical pro practice shown beside them as convention' is on step 8's Watch: about 12 x 3 min a session, intense sessions a few days apart (the seed's reference dft_0f3979b2fd2781; BT-RULINGS-1 R16), with its source, Stiller et al. 2014 (PN-04 A, Jason 2026-10-26: the Stiller et al. 2014 and Boxing News camp descriptions are shown with their sources; BT-RULINGS-1 R20 B).
- SET BY THIS BUILD: the coach picks the stage within the athlete's level (the coordinator's brief; no owner ruling names it).
- SET BY THIS BUILD: the 20-minute warm-up as Arrival and Preparation 5 + Phase 1 Warm-Up 15; the post-sparring block as Sparring Debrief 3 + Bag Work With Stated Purpose 12; the rounds filmed for the film review (section 14).
- SET BY THIS BUILD: this page's notes may run to 2,150 characters, past the 1,500 every other page keeps but page 14 (1,700, BT-RULINGS-1 R24), so that §9.6.5 is printed whole, with the owner's D-PK77-4 beside it, and read before the rounds; these caps and the 720 for steps are this build's own conventions, not the app's: its coach_notes and coach_note columns are unbounded text and the importer sets no length (BT-RULINGS-1 R18, amended by R20 D).
- SOURCE: the post-sparring bag rounds at 3.9.1's 3 x 2 min, low volume, high precision (BT-CHECK-2 item 4).
- OWNER: the agreement step states 9.6.4's three items in place of the linked Partner Drill Contract's leader, intensity cap and stop signal; the book governs (App seed drills, main :8071; RULES s3; BT-CHECK-1 item 3).
- SET BY THIS BUILD: step 4's clock is built on the Long Road's 6 x 2 min, shown as information, with 13 min for partner changes and kit checks, one pair per ring; the coach sets the rounds (BT-RULINGS-1 R9 and R10, coordinator rulings); its hard rounds count against the governing ceiling of 8 a week (PK-68).
- OWNER: step 2's Watch carries the owner's readiness scan before the main work (stance, attention, emotional state, stiffness, one simple instruction); if readiness does not improve, the session is downgraded before live work begins (D-PK77-5, PK-77, Jason 2026-11-03; the Long Road waking score and decision rules stay the starting defaults); the same Watch downgrades at once when structure breaks (D-PK82-5; BT-RULINGS-1 R17 B).
- OWNER: the notes print 'never with an unresolved head injury (RULE, USA Boxing route)': the RULE line sits beside the line's own label, CONVENTION, which the D-Q15 group prints (RULES s4; the seed's second evidence line: 'shown beside the row's own label, which is unchanged') because the seed's sparring_with_unresolved_head_injury rows carry it on every stage of this track (T2, AM1 to AM3, PR1 to PR5), a requirement on the USA Boxing route (PN-03 A, Jason 2026-10-26: the stop rules touched by USA Boxing 2026 Rule 5.4 show a second line, RULE, beside their label).
- OWNER: the warm-up drill's own check and log reach step 2: after the neck cue drill, one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 2. Anatomical adaptation — Tuesday — Strength A (wtp_66e85b0fc287ea)

Total 62 min. Day role: optional support. Contact structure: non_contact.

Minutes by week (BT-RULINGS-1 R3): week 1 52 min 30 s; week 2 54 min 30 s; week 3 62 min; week 4 62 min.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | warmup | Strength Warm-Up: Bike, Hips and Ankles, Glutes and Hamstrings, Jump Squats, Neck | B | none | 10 |
| 2 | — | strength | Romanian deadlift | B | none | 7 |
| 3 | — | strength | Bodyweight Upper Push | B | none | 7 |
| 4 | — | strength | Barbell row, dumbbell row, single-arm row | B | none | 7 |
| 5 | — | strength | Loaded Carry | B | none | 6 |
| 6 | — | strength | Face pulls, external rotation at multiple angles, prone Y/T/W, serratus work | A | none | 6 |
| 7 | — | strength | Isometric holds — flexion, extension, both lateral flexions | B | none | 5 |
| 8 | — | mobility | Post-Session Mobility | B | none | 10 |
| 9 | — | cooldown | Cool-Down: Hip Flexor and Adductor Stretch, Breathing, Log | B | none | 4 |

Week by week:
- Step 2 (Romanian deadlift): week 1: 2 x 8; week 2: 2 x 10; week 3: 3 x 10; week 4: 3 x 8 with more load.
- Step 3 (Bodyweight Upper Push): week 1: 2 x 8; week 2: 2 x 12; week 3: 3 x 12; week 4: 3 x 8 on the next variation (feet raised, or dumbbell bench).
- Step 4 (Barbell row, dumbbell row, single-arm row): week 1: 2 x 10; week 2: 2 x 12; week 3: 3 x 12; week 4: 3 x 10 with more load.
- Step 5 (Loaded Carry): week 1: 2 x 30 m; week 2: 3 x 30 m; week 3: 3 x 30 m with more load; week 4: 3 x 30 m at that load.
- Step 6 (Face pulls, external rotation at multiple angles, prone Y/T/W, serratus work): week 1: 2 x 10 of each; week 2: 2 x 12; week 3: 2 x 10 with a firmer band; week 4: 2 x 12 with that band.
- Step 7 (Isometric holds — flexion, extension, both lateral flexions): week 1: 3 x 10 s each direction; week 2: 3 x 15 s; week 3: 3 x 10 s pressing harder; week 4: 3 x 15 s at that pressure.

Choices:
- SOURCE: exercises, sets and reps from the Months 0–3 table (Part 3 §1.4); RPE 6–7; progression reps → sets → load; neck from week 1, every session.
- SOURCE: warm-up and cool-down content from the 70-minute strength session (1.8.2).
- SOURCE: no %1RM figure on the anatomical adaptation pages: 10.1 and the Months 0–3 table set every load by RPE 6–7.
- SOURCE: Mobility: 10 minutes daily (Months 0–3), as its own 10-minute step before the cool-down (BT-RULINGS-1 R6).
- SET BY THIS BUILD: each clock gives every week's minutes and total (BT-RULINGS-1 R3); the page runs 52 min 30 s in week 1, 54 min 30 s in week 2 and 62 min in weeks 3 and 4.
- SET BY THIS BUILD: the split of the table into A (hinge, horizontal push and pull, carry, shoulder health, neck) and B (squat, single leg, vertical pull and push, anti-rotation, neck).
- SET BY THIS BUILD: the week-by-week doses: 3-set rows start at 2 sets (10.1 allows 2–3), week 2 adds reps, week 3 adds a set, week 4 adds load; the carry, a fixed 30 m, adds its set in week 2 and its load in week 3; 2-set rows stay at 2 sets and add load in week 3; fixed-rep rows start 2 reps lower; the neck holds keep the table's 3 sets, 10 s in weeks 1 and 3 and 15 s in weeks 2 and 4, pressing harder from week 3.
- SET BY THIS BUILD: 90 s rest, 1 min per set in the clock, no deload week (10.1 names none; owner's call: Part 3 §1.7 deloads every 4th week and Part 1 §3.5 every 3–5 weeks, which would make week 4 week 3's load with volume cut 40–50%), no power potentiation (not in the Months 0–3 table).
- SET BY THIS BUILD: between 1.8.2's warm-up and cool-down, the Months 0–3 table's exercises and doses, and its 10 minutes of daily mobility, take the place of 1.8.2's power (8 min), primary (20), secondary (16) and accessory (12) blocks; each clock gives its own minutes.
- OWNER: the notes carry the linked lifts' own check, regress line and log: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 5. Anatomical adaptation — Friday — Strength B (wtp_a7b1f9ac59530e)

Total 60 min. Day role: optional support. Contact structure: non_contact.

Minutes by week (BT-RULINGS-1 R3): week 1 55 min; week 2 55 min; week 3 60 min; week 4 60 min.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | warmup | Strength Warm-Up: Bike, Hips and Ankles, Glutes and Hamstrings, Jump Squats, Neck | B | none | 10 |
| 2 | — | strength | Front squat | A | none | 7 |
| 3 | — | strength | Rear-foot-elevated split squat | A | none | 6 |
| 4 | — | strength | Weighted chin-up and pull-up | A | none | 7 |
| 5 | — | strength | Overhead press (standing) | A | none | 5 |
| 6 | — | strength | Anti-Rotation Hold | B | none | 6 |
| 7 | — | strength | Isometric holds — flexion, extension, both lateral flexions | B | none | 5 |
| 8 | — | mobility | Post-Session Mobility | B | none | 10 |
| 9 | — | cooldown | Cool-Down: Hip Flexor and Adductor Stretch, Breathing, Log | B | none | 4 |

Week by week:
- Step 2 (Front squat): week 1: 2 x 8; week 2: 2 x 12; week 3: 3 x 12; week 4: 3 x 8 with more load.
- Step 3 (Rear-foot-elevated split squat): week 1: 2 x 8 each side; week 2: 2 x 10; week 3: 2 x 8 with more load; week 4: 2 x 10 at that load.
- Step 4 (Weighted chin-up and pull-up): week 1: 2 x 8; week 2: 2 x 10; week 3: 3 x 10; week 4: 3 x 8 with less assistance.
- Step 5 (Overhead press (standing)): week 1: 2 x 8; week 2: 2 x 10; week 3: 2 x 8 with more load; week 4: 2 x 10 at that load.
- Step 6 (Anti-Rotation Hold): week 1: 2 x 8 each side; week 2: 2 x 10; week 3: 2 x 8 with a firmer band; week 4: 2 x 10 with that band.
- Step 7 (Isometric holds — flexion, extension, both lateral flexions): week 1: 3 x 10 s each direction; week 2: 3 x 15 s; week 3: 3 x 10 s with firmer pressure; week 4: 3 x 15 s at that pressure.

Choices:
- SOURCE: exercises, sets and reps from the Months 0–3 table (Part 3 §1.4); depth before load; vertical push only if overhead range is adequate.
- SOURCE: warm-up and cool-down content from the 70-minute strength session (1.8.2).
- SOURCE: RPE 6–7, no %1RM, in this block (10.1; the Months 0–3 table).
- SOURCE: Mobility: 10 minutes daily (Months 0–3), as its own 10-minute step before the cool-down (BT-RULINGS-1 R6).
- SET BY THIS BUILD: each clock gives every week's minutes and total (BT-RULINGS-1 R3); the page runs 55 min in weeks 1 and 2 and 60 min in weeks 3 and 4.
- SET BY THIS BUILD: the A/B split, the week-by-week doses (same ladder as Strength A), 90 s rest and the level picks: front squat, split squat, chin-up and overhead press at the library's level A.
- SET BY THIS BUILD: between 1.8.2's warm-up and cool-down, the Months 0–3 table's exercises and doses, and its 10 minutes of daily mobility, take the place of 1.8.2's power (8 min), primary (20), secondary (16) and accessory (12) blocks; each clock gives its own minutes.
- OWNER: the notes carry the linked lifts' own check, regress line and log: after each set one boxing check (stance reset or jab recovery), the first degradation logged, the lift regressed when the check comes out worse (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 1. Anatomical adaptation — Monday — Boxing skill (wtp_53b2fb2632b55b)

Total 90 min. Day role: hard skill. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 2 | — | technical | Technical Block A, Acquisition: One New Item, Tape Then Pads | B | light_technical | 20 |
| 3 | — | technical | Technical Block B, Refinement Under Variability: Single Moving Pad, Lead Hand Only | B | light_technical | 20 |
| 4 | — | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 5 | — | conditioning | Burst Finisher: 20/10 on Bike or Treadmill, or Maximal Shadow Rounds | B | none | 8 |
| 6 | — | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 7 | — | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: the six-part 90-minute skill session (1.8.1): warm-up 12, acquisition 20, refinement 20, bag 20, finisher 8 (non-strength days only), cool-down 10.
- SOURCE: the acquisition and refinement doses (4 x 2 min shadow, 3 x 2 min pads; 5 x 2 min single moving pad, lead hand only) and the external-cue and bandwidth-feedback rules.
- OWNER: day role hard skill and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62).
- OWNER: corrections follow the owner's timing, and cues are short, stable and reused, from the owner's approved cue families (D-PK82-1, PK-82, Jason 2026-11-03; owner leads, the Long Road's external-focus, bandwidth and delayed-feedback lines stay as source text); the finisher downgrades at once when structure breaks and stops when the room can no longer perform the intended lesson (D-PK82-5, as D-PK77-4).
- SOURCE: Mobility: 10 minutes daily (Months 0–3); on this page it is done later that day (BT-RULINGS-1 R6).
- SET BY THIS BUILD: steps 2 and 3 link the new drills written from their lines (see 'Applies to every page'); the library's single-moving-pad drill lists T1 and RC1 only, not this track's stages, so it is not linked.
- SET BY THIS BUILD: rests and set-up minutes inside each clock; the 1.8.1 session is written for months 3–9 and is used here for the block's skill days.
- SET BY THIS BUILD: step 3 runs 1.8.1's 5 x 2 min alternating with 1 min rest, then a sixth 2 min round (with 1 min to change over) so each partner works 3 x 2 min; 1.8.1's 5 alternating rounds leave one partner a round short (BT-DISPOSITION-1 P1-9).
- OWNER: step 1's warm-up drill carries its own check and log: it resets to stance after the push, and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 3. Anatomical adaptation — Wednesday — Aerobic 30 min (wtp_ca384cb3b5581a)

Total 41 min. Day role: optional support. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | conditioning | Continuous Aerobic Base | B | none | 30 |
| 2 | — | mobility | Post-Session Mobility | B | none | 11 |

Week by week:
- Step 1 (Continuous Aerobic Base): running + machine, week 1: 15 min + 15 min, total 30 min; week 2: 16 min + 14 min, total 30 min; week 3: 17 min + 13 min, total 30 min; week 4: 18 min + 12 min, total 30 min.

Choices:
- SOURCE: 30 min aerobic (10.1) at 65–75% HRmax, mixed modality, conversational (Months 0–3); running starts at 15–20 min and adds ≤10% per week.
- SOURCE: Mobility: 10 minutes daily — ankles, hips, thoracic spine, shoulders (Months 0–3).
- OWNER: Category 5 restoration conditioning and day role optional support stay as seeded (D-PK62; PK-67: DOC-027 day roles).
- SET BY THIS BUILD: running starts at 15 min (the bottom of 15–20) and rises 1 min a week (15, 16, 17, 18), all on this day, each week written out in the clock (BT-RULINGS-1 R5); the boxing + aerobic day has no running.
- SET BY THIS BUILD: an athlete already running more keeps their minutes and adds no more than 10% a week; the 10 minutes of mobility and a 1-minute log are a second step.
- SET BY THIS BUILD: the seed's conditioning_categories for_item_id names the version 1 item (wti_a600479d92210a); the importer writes details as given and gives a new version's steps new ids, so once loaded it still names that version 1 item, the same aerobic block, step 1 there and here. Pointing it at this version's step 1 (wti_bd86767749c3c8 if it loads as version 2) is the loader's call; this draft carries the seed's details unchanged (D-PK62).

## 4. Anatomical adaptation — Thursday — Boxing skill (wtp_fe550473f8a412)

Total 90 min. Day role: reinforcement. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 2 | — | technical | Technical Block A, Reinforcement: The Hard-Skill Day's Item Again on a Random Cue | B | light_technical | 20 |
| 3 | — | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 4 | — | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 5 | — | conditioning | Burst Finisher: 20/10 on Bike or Treadmill, or Maximal Shadow Rounds | B | none | 8 |
| 6 | — | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 7 | — | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: the 1.8.1 session shape and block minutes, and its doses except step 3's, as on the hard-skill day.
- OWNER: variability once the target pattern exists, no chaos before control (D-PK82-2); a Harder line, more load or a higher stage only once the owner's readiness gates show (D-PK82-4); the finisher downgrades at once when structure breaks and stops when the room can no longer perform the intended lesson (D-PK82-5, as D-PK77-4) (PK-82, Jason 2026-11-03; owner leads, the Long Road's variability text, competency gate and reduction rules stay as source text and starting defaults).
- OWNER: day role reinforcement and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62).
- SOURCE: Mobility: 10 minutes daily (Months 0–3); on this page it is done later that day (BT-RULINGS-1 R6).
- SET BY THIS BUILD: no new item on a reinforcement day; step 2 repeats the hard-skill day's item with random cues; step 3 links Pad Round With Called Sequences for refinement under variability in place of 1.8.1's lead-hand-only single moving pad, at 6 x 2 min with 1 min to swap mitts (the library drill gives no dose), three rounds working and three holding (1.8.1: 5 x 2 min with 1 min rest).
- SET BY THIS BUILD: rests and set-up minutes inside each clock.
- OWNER: step 1's warm-up drill carries its own check and log: after the neck cue drill, one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 6. Anatomical adaptation — Saturday — Boxing + aerobic (wtp_4d509fa48087ab)

Total 92 min. Day role: reinforcement. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 2 | — | technical | Shadow With an Imagined Opponent | B | none | 20 |
| 3 | — | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 4 | — | conditioning | Continuous Aerobic Base | B | none | 30 |
| 5 | — | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 6 | — | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Week by week:
- Step 4: 30 minutes on the bike, rower or incline walk in every week; no running on this day.

Choices:
- SOURCE: Boxing + aerobic (10.1); the 1.8.1 warm-up, bag block and cool-down; aerobic 25–45 min at 65–75% HRmax, mixed modality (Months 0–3).
- OWNER: day role reinforcement and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62).
- SOURCE: Mobility: 10 minutes daily (Months 0–3); on this page it is done later that day (BT-RULINGS-1 R6).
- SET BY THIS BUILD: the technical block links Shadow With an Imagined Opponent, 6 x 2 min shadow with 1 min rest, in place of 1.8.1's Block B (5 x 2 min on a single moving pad, lead hand only); no acquisition block and no finisher; 30 aerobic minutes, none of them running.
- OWNER: step 1's warm-up drill carries its own check and log: after the neck cue drill, one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 7. Anatomical adaptation — Sunday — Rest (wtp_7db7ce1a5c11d8)

Total 11 min. Day role: off day. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | — | rest | Post-Session Mobility | B | none | 11 |

Choices:
- SOURCE: Rest (10.1); Mobility: 10 minutes daily (Months 0–3); the morning lines of the daily log sheet (Appendix H).
- OWNER: day role off day stays as seeded (PK-67: DOC-027 day roles).
- SET BY THIS BUILD: one 11-minute step (10 mobility, 1 log) linked to Post-Session Mobility, ankles added after its shoulders, hips and upper back order.

## 8. Buffering — Monday — Strength (reduced) | Boxing skill (wtp_bdb23cdf150b86)

Total 82 min, the longest slot (AM 55 min, PM 82 min; both slots 137 min). Day role: hard skill. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 2 | AM | power | Jump squat | C | none | 5 |
| 3 | AM | power | Medicine ball punch throw | B | none | 5 |
| 4 | AM | strength | Trap-bar deadlift | B | none | 20 |
| 5 | AM | strength | Rear-foot-elevated split squat | B | none | 5 |
| 6 | AM | strength | Weighted chin-up and pull-up | B | none | 5 |
| 7 | AM | strength | Robustness: Cervical, Shoulder, Thoracic | B | none | 5 |
| 8 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 9 | PM | technical | Technical Block A, Acquisition: One Item Aimed at an Archetype Problem | B | light_technical | 20 |
| 10 | PM | technical | Technical Block B, Refinement: Single Moving Pad, Lead Hand Only | B | light_technical | 20 |
| 11 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 12 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 13 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM Strength (reduced) as the maintenance session 3.9.2: jump squat 4 x 3 @ 30% 1RM, medicine-ball punch throw 3 x 3/side, trap-bar deadlift 4 x 3 @ 87–90% with 3 min rest, split squat 2 x 5/side @ RPE 7, chin-up 3 x 4 weighted, robustness 5.
- SOURCE: PM as 1.8.1 without the finisher (non-strength days only); archetype technical work from the Phase 2 specific preparation week (2.7.2).
- SET BY THIS BUILD: step 10 runs 1.8.1's 5 x 2 min alternating with 1 min rest, then a sixth 2 min round (with 1 min to change over) so each partner works 3 x 2 min; 1.8.1's 5 alternating rounds leave one partner a round short (BT-DISPOSITION-1 P1-9).
- SET BY THIS BUILD: the afternoon runs 82 min against 2.7.2's 90 for the archetype skill session: 1.8.1's 8-min finisher runs on non-strength days only.
- SOURCE: the %1RM figures (30% on the jump squat, 87–90% on the primary lift) are the Long Road's own (3.9.2) and name the book, not [AI-H] (BT-RULINGS-1 R2).
- OWNER: day role hard skill and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62); templates hidden for minors by default with the coach's tick (OD-2026-10-04-014).
- SET BY THIS BUILD: Strength (reduced) read as the Long Road's maintenance session; the trap-bar on this day and the back squat on the primer day (3.9.2 says trap-bar deadlift or squat).
- SET BY THIS BUILD: jump squats linked at the library's level C (loaded); the same dose every week (maintenance, no week-by-week change in the source); owner's call: Part 3 §2.7 deloads every 4th week, which would cut week 4's strength and skill volume 40–50% with intensity kept.
- SET BY THIS BUILD: 3.9.2's 'warm-up as standard' is the standard warm-up of §11 (12–15 min) cut to the session's 10 min: general 3, joint prep 3, neck 2, activation 2 (fast feet in stance on light cues, the owner's movement and decision activation, then two practice jumps, the session's first movement, in place of §11's medicine-ball throws and punch flurries), in §11's order; §11's robustness phase is step 7, 3.9.2's robustness block.
- SET BY THIS BUILD: 3.9.2's doses stand where a linked drill's level B dose differs (trap-bar deadlift 4–5 x 3–5 @ 80–88%, medicine-ball punch throw 4–6 x 3–5/side, split squat 3 x 6–8/side @ RPE 7–8, chin-up 4 x 3–6 with added mass); the book governs, and the notes say so.
- OWNER: the linked lifts (steps 2, 4, 5 and 6), the robustness neck holds (step 7) and the afternoon warm-up (step 8) carry the owner's check and log in their step text: after each set one boxing check (stance reset or jab recovery), the first degradation logged and the lift regressed if it worsens; after the robustness neck holds and the warm-up's neck cue drill the same check, the exposure logged (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default). The new warm-up and robustness drills (steps 1 and 7) also carry the check, a stop-or-regress line and the log in their own records (BT-RULINGS-1 R14).

## 9. Buffering — Tuesday — Buffering | Boxing tactical (wtp_a6af9b142437ca)

Total 76 min, the longest slot (AM 63 min, PM 76 min; both slots 139 min). Day role: reinforcement. Contact structure: non_contact.

Minutes by week (BT-RULINGS-1 R3): week 1 129 min; week 2 134 min; week 3 139 min; week 4 119 min.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity | B | none | 14 |
| 2 | AM | conditioning | Muscle buffering / lactate tolerance | B | none | 39 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 10 |
| 4 | PM | warmup | Pressure-Session Warm-Up: Standard Warm-Up Plus Lateral Movement | B | none | 12 |
| 5 | PM | craft | Pressure-Fighter Briefing: The Problem and Its Four Solutions | B | none | 3 |
| 6 | PM | technical | Pivot-out drill | B | none | 10 |
| 7 | PM | technical | Uppercut on entry | B | light_technical | 17 |
| 8 | PM | technical | Frame-and-reset | B | light_technical | 9 |
| 9 | PM | technical | Ropes escape and reset | B | none | 8 |
| 10 | PM | technical | Corner Escape | B | light_technical | 7 |
| 11 | PM | cooldown | Pressure-Session Debrief: What Worked, What Failed, Two Exchanges on Film | B | none | 10 |

Week by week:
- Step 2 (Muscle buffering / lactate tolerance): week 1: 6 x 2 min = 27 min, total 29 min; week 2: 7 x 2 min = 32 min, total 34 min; week 3: 8 x 2 min = 37 min, total 39 min; week 4, deload: 4 x 2 min = 17 min, total 19 min.

Choices:
- SOURCE: 2.8.2 buffering session: warm-up 14 (6 min easy building, 4 x 30 s builds with 60 s easy, 2 x 20 s at target, 2 min easy), main set 2 min efforts with 3 min active recovery, cool-down 10; the 15% rule; record every interval; the 12–14 mmol/L target.
- SOURCE: week doses 6, 7, 8 x 2 min (10.4); deload = volume down 40–50% with intensity and frequency kept (the Long Road's glossary).
- OWNER: the buffering block may be dropped in heavy sparring weeks; the 24-hour spacing stays (PK-67: D-PK63-5, D-PK66-5, D-PK67-4; the 10.4 line).
- OWNER: the main set opens with a 1-minute fresh check of one boxing task and repeats it after the set, the buffering drill's own check (its owner rules: D-PK73-2, PK-73, Jason 2026-11-02; DOC-072 W-PHYS-01-C), on step 2; the Long Road protocol stays the starting default.
- OWNER: no dead defense; every defense exits or returns (D-PK82-7, PK-82, Jason 2026-11-03; the Long Road's attached-return lines stay as source text): written on step 8; steps 6, 9 and 10 end in their exits.
- OWNER: each defence is trained with its return, exit or reset (D-PK66-1) and leads into a counter when the structure allows, the uppercut on entry here (D-PK70-6); each partner plays one or two of the pressure fighter's habits, not a full imitation (D-PK66-3, D-PK67-3, D-PK71-4); on the ropes the boxer holds only briefly, then exits, pivots or denies (D-PK71-5): steps 9 and 10 escape by pivot or angle. Owner leads (PK-66, PK-67, PK-70, PK-71, Jason 2026-10-31 and 2026-11-01); the Long Road lines stay as source text. Steps 6 to 10.
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- SET BY THIS BUILD: deload week = 4 x 2 min (half of week 3); the main-set step is booked at week 3's 37 minutes plus a 1-minute boxing check before and after (the library drill's own check); the clock gives each week's minutes and total (BT-RULINGS-1 R3).
- SET BY THIS BUILD: the PM tactical session is 2.8.3 vs a pressure fighter (the Long Road's worked archetype session; its 9.3 tactical session is the generic template) with Block B, constrained live, left out because the page is non-contact; Block C adds Corner Escape for the corner start, at the book's 8 repetitions (2.8.3 'same task'; Part 6 §8.1: 8 repetitions per session).
- SET BY THIS BUILD: Block A booked at 36 min, not 2.8.3's 20: its own doses (pivot-out 4 x 2, uppercut 3 x 2 each side, frame-and-reset 3 x 2) are 26 min of rounds before roles and swaps; the afternoon runs 76 min.
- SET BY THIS BUILD: the standard warm-up cut to 9 min (2 general, 3 joint prep, 2 activation, 2 neck) so the 3 lateral minutes fit 2.8.3's 12.
- OWNER: beside the Long Road's 15 percent end point on step 2's buffering set, when fatigue is erasing decisions the work is downgraded at once, and a block ends when the room can no longer perform the intended lesson; the Long Road line stays as written (D-PK77-4, PK-77, Jason 2026-11-03).

## 10. Buffering — Wednesday — Recovery | Boxing skill (wtp_d6eb362e8eca13)

Total 82 min, the longest slot (AM 40 min, PM 82 min; both slots 122 min). Day role: recovery. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Continuous Aerobic Base | B | none | 20 |
| 2 | AM | mobility | Post-Session Mobility | B | none | 12 |
| 3 | AM | cooldown | Diaphragmatic breathing | B | none | 5 |
| 4 | AM | cooldown | Log and Review | B | none | 3 |
| 5 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 6 | PM | technical | Technical Block A, Refinement: The Hard-Skill Day's Item on a Random Cue | B | light_technical | 20 |
| 7 | PM | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 8 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 9 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 10 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM as the recovery session 9.13 (easy aerobic 20, mobility 12, breathing 5 in the 4-2-6 pattern, log and review 3).
- SOURCE: PM in the 1.8.1 session shape and block minutes; Boxing skill (10.4).
- OWNER: day role recovery and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62).
- SET BY THIS BUILD: no finisher on the recovery day's afternoon (1.8.1 runs it on non-strength days; this build keeps the recovery day light).
- SET BY THIS BUILD: no new item on the recovery day; step 6 refines the hard-skill day's item with random cues; step 7 links Pad Round With Called Sequences for refinement under variability in place of 1.8.1's lead-hand-only single moving pad, at 6 x 2 min with 1 min to swap mitts (the library drill gives no dose), three rounds working and three holding (1.8.1: 5 x 2 min with 1 min rest), as in section 4.
- OWNER: step 5's warm-up drill carries its own check and log: after the neck cue drill, one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).

## 11. Buffering — Thursday — Buffering | Boxing skill + fatigued technique (wtp_52f7e4342df818)

Total 82 min, the longest slot (AM 63 min, PM 82 min; both slots 145 min). Day role: reinforcement. Contact structure: non_contact.

Minutes by week (BT-RULINGS-1 R3): week 1 135 min; week 2 140 min; week 3 145 min; week 4 125 min.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | conditioning | Buffering Warm-Up: Easy Building, Progressive Builds, Efforts at Target Intensity | B | none | 14 |
| 2 | AM | conditioning | Muscle buffering / lactate tolerance | B | none | 39 |
| 3 | AM | cooldown | SIT Cool-Down: Easy Until Heart Rate Under 120, Then Mobility | B | none | 10 |
| 4 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 5 | PM | technical | Shadow With an Imagined Opponent | B | none | 20 |
| 6 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 7 | PM | conditioning | Fatigued technical work | B | none | 20 |
| 8 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 9 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Week by week:
- Step 2 (Muscle buffering / lactate tolerance): week 1: 6 x 2 min = 27 min, total 29 min; week 2: 7 x 2 min = 32 min, total 34 min; week 3: 8 x 2 min = 37 min, total 39 min; week 4, deload: 4 x 2 min = 17 min, total 19 min.

Choices:
- SOURCE: 2.8.2 buffering session and the 10.4 week doses, as on the first buffering day; Fatigued technical work: the last 15–20 min of the session, moderate physical intensity, strict technical KPIs (Part 5 §3.6); guard-height and combination-discipline KPIs (Part 5 §3.9, weeks 6–9 example).
- OWNER: buffering may be dropped in heavy sparring weeks (PK-67: D-PK63-5, D-PK66-5, D-PK67-4); the 24-hour spacing stays (the 10.4 line).
- OWNER: the main set opens with a 1-minute fresh check of one boxing task and repeats it after the set, the buffering drill's own check (its owner rules: D-PK73-2, PK-73, Jason 2026-11-02; DOC-072 W-PHYS-01-C), on step 2; the Long Road protocol stays the starting default.
- OWNER: before the afternoon's main work the coach runs the owner's readiness scan and adjusts the session; an athlete may attend at a lower level (D-PK82-6, PK-82, Jason 2026-11-03; the Long Road's recovery signals stay as source text and starting defaults); the session is downgraded at once when structure breaks (D-PK82-5); both on step 4.
- OWNER: the fatigued block runs only once the day's main behaviour is stable, and is left out for an athlete already confused before it starts (D-PK70-7 and D-PK69-3, Jason 2026-11-01); the Long Road's placement stays.
- OWNER: filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's; clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- SET BY THIS BUILD: guard height on this day and combination discipline on the primer day; the guard-height block runs 4 x 3 min to fill 3.6's last 20 minutes (Part 9 §8's guard-height rounds run 3 x 3 min); the shadow block (Shadow With an Imagined Opponent) ends with the fresh guard check the fatigued block compares against.
- SET BY THIS BUILD: the same deload and booking as the first buffering day.
- OWNER: step 4's warm-up drill carries its own check and log: after the neck cue drill, one boxing check (stance reset or jab recovery), and you log the exposure (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default).
- OWNER: beside the Long Road's 15 percent end point on step 2's buffering set, when fatigue is erasing decisions the work is downgraded at once, and a block ends when the room can no longer perform the intended lesson; the Long Road line stays as written (D-PK77-4, PK-77, Jason 2026-11-03).

## 12. Buffering — Friday — Strength (reduced) | Boxing skill + fatigued technique (wtp_f581f36db0076e)

Total 77 min, the longest slot (AM 55 min, PM 77 min; both slots 132 min). Day role: primer. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | warmup | Warm-Up as Standard, Including Cervical Work | B | none | 10 |
| 2 | AM | power | Jump squat | C | none | 5 |
| 3 | AM | power | Medicine ball punch throw | B | none | 5 |
| 4 | AM | strength | Back squat | B | none | 20 |
| 5 | AM | strength | Rear-foot-elevated split squat | B | none | 5 |
| 6 | AM | strength | Weighted chin-up and pull-up | B | none | 5 |
| 7 | AM | strength | Robustness: Cervical, Shoulder, Thoracic | B | none | 5 |
| 8 | PM | warmup | Phase 1 Warm-Up: General, Joint Prep, Activation, Neck Holds | B | light_technical | 12 |
| 9 | PM | technical | Pad Round With Called Sequences | B | light_technical | 20 |
| 10 | PM | bagwork | Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes | B | none | 20 |
| 11 | PM | conditioning | Combination discipline | B | none | 15 |
| 12 | PM | cooldown | Phase 1 Cool-Down: Easy Movement, Static Stretching, 4-2-6 Breathing, Log | B | none | 9 |
| 13 | PM | cooldown | Evaluate → Reset: Close the Session on Its One Focus | B | none | 1 |

Choices:
- SOURCE: AM as 3.9.2 (squat as the primary lift; the sheet says trap-bar deadlift or squat); PM: Boxing skill + fatigued technique (10.4), pads and sharpness (2.7.2), combination-discipline KPI (Part 5 §3.9, weeks 6–9 example).
- SOURCE: the %1RM figures are the Long Road's own (3.9.2) and name the book, not [AI-H] (BT-RULINGS-1 R2).
- OWNER: day role primer and the non-contact structure stay as seeded (PK-67: DOC-027 day roles; D-PK62).
- OWNER: at least 24 hours between hard sparring and a quality session; 48 hours the more cautious choice (PK-83 item 2, final review, Jason 2026-11-08); that reading covers heavy strength as a quality session, and the Long Road's same-day 6-hour option stays information (PK-159, Jason 2026-11-09). The fatigued block runs only once the day's main behaviour is stable (D-PK70-7 and D-PK69-3).
- SOURCE: the Long Road decides what counts as a quality session (new technical acquisition, maximal strength, maximal velocity), and 10.4's own layout puts this day's skill and fatigued-technique block the day before sparring (Part 1 §3.2.2; 10.4 layout). The 24 hours apply to the quality sessions the book lists: this morning's lifting ends at least 24 hours before the contact session's first hard round, the next morning; the afternoon's pads, bag and fatigued block are not on the list. 48 hours would take the heavy lifting off this day (your call). The day after the contact session is rest and film (page 14), and the next quality sessions (page 8) come 48 hours after it.
- SET BY THIS BUILD: back squat as the primary lift; Combination discipline as this day's fatigued block at its own 3 x 3 min.
- SET BY THIS BUILD: the afternoon runs 77 min against 2.7.2's 75 for the pads-and-sharpness session: warm-up 12, pads 20, bag 20, the 15-min fatigued block that 10.4 pairs with this day, cool-down 10.
- SET BY THIS BUILD: as in section 8, the warm-up is §11's standard warm-up cut to 3.9.2's 10 min, and 3.9.2's doses stand where a linked drill's level B dose differs; the book governs, and the notes say so.
- OWNER: the linked lifts (steps 2, 4, 5 and 6), the robustness neck holds (step 7) and the afternoon warm-up (step 8) carry the owner's check and log in their step text: after each set one boxing check (stance reset or jab recovery), the first degradation logged and the lift regressed if it worsens; after the robustness neck holds and the warm-up's neck cue drill the same check, the exposure logged (D-PK72-3, PK-72, Jason 2026-11-02: on each drill the owner's check, stop-or-regress line and log; the Long Road prescription stays the starting default). The new warm-up and robustness drills (steps 1 and 7) also carry the check, a stop-or-regress line and the log in their own records (BT-RULINGS-1 R14).
- OWNER: beside the Long Road's end on any loss of bar speed on step 4's primary lift, when fatigue is erasing decisions the work is downgraded at once, and a block ends when the room can no longer perform the intended lesson; the Long Road line stays as written (D-PK77-4, PK-77, Jason 2026-11-03).

## 14. Buffering — Sunday — Rest | Film (wtp_9cd67911f6c526)

Total 30 min, the longest slot (AM 11 min, PM 30 min; both slots 41 min). Day role: off day. Contact structure: non_contact.

| Step | Slot | Block | Drill or typed step | Level | Contact | Min |
|---|---|---|---|---|---|---|
| 1 | AM | rest | Post-Session Mobility | B | none | 11 |
| 2 | PM | film | Film Study — Single Question | B | none | 30 |

Choices:
- SOURCE: Rest | Film (10.4); Self-review 7.3.1; daily log morning lines (Appendix H); Mobility: 10 minutes daily (Months 0–3).
- OWNER: day role off day stays as seeded (PK-67: DOC-027 day roles).
- AI DECISION: step notes are coach-only (D29 of OD-2026-12-14-003, recorded for review by Jason; PR #2706).
- OWNER: when a bottleneck is diagnosed, one main adjustment at a time, on the smallest variable that addresses it, with its reason recorded (D-PK82-9, PK-82, Jason 2026-11-03; the Master Bottleneck Table's interventions stay as source text and the menu to choose from), in the notes.
- OWNER: the film review plays the sparring clips from the app, the only place a clip is kept; filming uses the gym's own phones or tablets only, not the athlete's phone and not the coach's (OD-2026-12-14-010 item 3; BT-RULINGS-1 R11).
- OWNER: tagged clips are staff only (coaches and the organization admin), not yet athletes or parents (OD-2026-10-04-003, Jason's 'Staff only' answer, left unchanged by OD-2026-12-14-010).
- OWNER: the coach plays the clips from the app with the athlete beside them: an athlete may watch their own tagged clips when the coach plays them from the app (OD-2026-12-16-001, Jason 2026-12-16, 'Yes, with the coach'); the app itself keeps tagged clips staff only (OD-2026-10-04-003).
- OWNER: pass 2 tags the moments that best represent the pattern, with the owner's stable tags (clean exit, stayed too long, chase, good or bad reset, late or wrong decision, rushing), the Long Road KPI list staying as source text; the KPIs pass 2 notates are the owner's six, as simple counts or simple quality ratings (clean exits, chasing instances, reset success quality, exchange cap compliance, composure rating, decision quality notes under stress; D-PK77-1; OD-2026-11-16-003 ruling 1, DOC-027's six for room and session monitoring); each review follows the three passes and ends with one main coaching response, and up to one technical and one tactical fix carry into the next week (D-PK71-2 and D-PK71-3, Jason 2026-11-01, as D-PK66-4; the owner's behavioural KPIs lead, D-PK77-1, PK-77, Jason 2026-11-03).
- SET BY THIS BUILD: Film Study — Single Question linked for the 30 minutes, its one question being pass 3's; the rest morning mirrors the anatomical block's rest day.
- SET BY THIS BUILD: page 14's notes may run to 1,700 characters so the owner's six KPIs (D-PK77-1) print beside pass 2; our own convention, the database and importer are unbounded (BT-RULINGS-1 R18; R24).

Nothing is loaded in the app. AI wrote these; change anything you like.
