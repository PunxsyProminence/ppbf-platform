# Round 2, fresh reader D

Order read: level4 Z to A, then topics 13 down to 01 (as tasked). Rulings applied: word counts not raised; level A = easier version used when the drill breaks down; level C = separate coach decision (exit_condition).
Sources opened: full.py (claims), slice1/src/seed_drill_library.csv (drill fields), scratchpad/next/seed/drill-library/seed_drill_scale_levels.csv (level A/B/C rows, which the pages cite; byte-identical to q1 and seed-now copies; main-copy differs in size, checked identical for each drill row used), both conflict ledgers, requests/*.csv for gap lines.

## level4/single-moving-pad.md  start 2026-12-15T15:23:19Z  end 2026-12-15T15:23:38Z
1. "Single moving pad, lead hand only" (title) — source opened: drill name — OK
2. "The boxer lands clean lead-hand shots on a moving pad, from stance, guard back after each shot." — source opened: target_behavior — OK
3. "The feet get to the pad's new spot before the hand goes." — source opened: what_good_looks_like — OK (verbatim)
4. "The partner may do anything, so the pad's next spot is unknown." — source opened: execution ("partner may do anything"), standard_setup — OK ("so ... unknown" matches purpose "unpredictability")
5. "The Library has nothing yet tying this drill to moments in a fight; a research request is filed." — source opened: requests/single-moving-pad.csv — OK (row present)
6. "The drill takes skills the boxer already knows and adds surprise." — source opened: purpose ("previously learned material, now with unpredictability") — OK
7. "Whether mixing up the order of practice helps skills stick is disputed: two reviews ... opposite answers; this drill's moving pad has not been studied." — source opened: A1-011; ledgers CT-02 — FIX: A1-011 says "No boxing-specific CI trial located", which is a search result, not proof the drill "has not been studied"; and mixing the ORDER of practice (contextual interference) is not the same thing as a moving, unpredictable target, so the page should not let the reader think the dispute is about this drill. Change to: "... reached opposite answers. That research is about the order skills are practised in, not about a moving pad, and no boxing study of it was found."
8. Note "(reviews of many studies; learners from children to older adults, not boxers; disputed)" — source opened: A1-011 (CONTESTED PRACTICE -> "disputed"; age Children to older adults; sport and PE learners) — OK
9. "If the lead hand reaches, the coach says "Jab, recover, see." once; if that fails, the pad slows to a circling path." — source opened: correction_path steps 2-4 — OK (level A used as the easier version when the drill breaks down, per ruling)

## level4/shadow-imagined-opponent.md  start 2026-12-15T15:23:38Z  end 2026-12-15T15:24:13Z
1. "Shadow With an Imagined Opponent" (title) — source opened: drill name — OK
2. "Shadow boxing that answers one opponent problem the coach names first" — source opened: execution — OK
3. "No study in the Library tests this yet; a research request is filed." — source opened: field_provenance ("no directly relevant research retrieved"); requests/shadow-imagined-opponent.csv — OK
4. "The boxer starts live work with a plan already built, not making it up cold" — source opened: transfer ("walk into sparring with a plan already built, instead of improvising cold") — OK
5. "Punches and feet answer the named problem; eyes on the imagined opponent, not the mirror" — source opened: what_good_looks_like, what_bad_looks_like — OK
6. "If the drill breaks down, the easier version names one simple problem, and the coach calls it out again every 15 to 20 seconds" — source opened: level A row (scl_8f5dbf7ac9d898), correction_path step 3 — OK (matches ruling on level A)
7. "Level C, only if the coach decides: two or three problems, no reminders" — source opened: level C row (scl_3d4a50a18f8e52), exit_condition — OK (matches ruling on level C)

## level4/range-find-and-exit.md  start 2026-12-15T15:24:13Z  end 2026-12-15T15:24:26Z
1. "Range-find and exit" (title) — source opened: drill name — OK
2. "Using the jab to measure distance on a moving partner, then getting out at once" — source opened: purpose — OK
3. "No study in the Library tests this yet; a research request is filed." — source opened: requests/range-find-and-exit.csv row 1 — OK
4. "The Library has nothing yet tying jab-then-exit to winning; a research request is filed." — source opened: requests/range-find-and-exit.csv row 2 — OK
5. "Exit by stepping out or angling off, never straight back down the jab's line, and finish facing the partner with guard up" — source opened: execution, what_good_looks_like — OK
6. "A jab that stays in front is the mistake the coach calls" — source opened: execution ("Coach calls any rep where the boxer jabs and stays in front"), common_errors ("Jabbing and staying") — FIX: the field says the BOXER stays in front after jabbing; "a jab that stays in front" reads as an arm left out, a different fault. Change to: "Jabbing and then staying in front is the mistake the coach calls"
7. "Level C, only if the coach decides: the partner steps in after the jab and the coach calls which way to exit" — source opened: level C row (scl_c404b24bc6dd8f), exit_condition — OK
8. "If the drill breaks down, the easier version has the partner move only forward and back" — source opened: level A row (scl_48756460574a23), correction_path step 4 — OK

## level4/pivot-after-the-1-2.md  start 2026-12-15T15:24:26Z  end 2026-12-15T15:24:39Z
1. "Pivot off the lead foot after the 1-2" (title) — source opened: drill name — OK
2. "The pivot off the lead foot after the 1-2, finishing across the tape" — source opened: purpose — OK
3. "No study in the Library tests this drill; a research request is filed." — source opened: requests/pivot-after-the-1-2.csv row 1 — OK
4. "The Library has nothing yet tying a pivot after the 1-2 to winning; a research request is filed." — source opened: requests/pivot-after-the-1-2.csv row 2 — OK
5. "Pivot without a pause, finish where the partner's shoulder was, and wait for the pad cue" — source opened: what_good_looks_like — OK
6. "Pivoting before the cue is guessing, so the coach goes back to shadow with the tape" — source opened: correction_path step 1 ("when the boxer pivots before the cue on most reps (guessing); go back to shadow with the tape") — FIX: drops "on most reps", so one early pivot reads as enough to send the boxer back to shadow; the field says the pad round stops only when it happens on most reps. Change to: "Pivoting before the cue on most reps is guessing, so the coach stops the pad round and goes back to shadow with the tape"
7. "Level C, only if the coach decides: the coach calls which way to finish" — source opened: level C row (scl_64480d757e563b), exit_condition — OK (the row also allows the coach stepping in; leaving it out does not make the sentence wrong)
8. "If the pivot turns into a spin, the easier version is the pivot on the tape with no punches, then a single jab and pivot, slowly" — source opened: level A row (scl_a162f8d0317e68), correction_path steps 2 and 4 — OK

## level4/landmine-punch-press.md  start 2026-12-15T15:24:39Z  end 2026-12-15T15:24:55Z
1. "Landmine punch press" (title) — source opened: drill name — OK
2. "The punch movement under load, turn kept in" — source opened: purpose — OK
3. "In adult boxers, strong, explosive legs went with harder punches, but upper-body top strength on its own did not; a link, not a cause" — source opened: A3-030; ev ledger searched (no conflict row on strength and punch force) — FIX: the passage also lists upper-body EXPLOSIVE strength as associated with punch force; setting legs against "upper-body top strength" without it reads as "the upper body does not matter", which is stronger than the passage and wrong for a pressing drill. Change to: "In adult boxers, strong legs and explosive strength in both legs and upper body went with harder punches, but upper-body top strength did not; a link, not a cause"
4. Note "(a review of studies; adult boxers, mostly men; moderate)" — source opened: A3-030 (critical review; adult; male-dominated; VERIFIED EVIDENCE moderate -> "moderate") — OK
5. "No study in the Library tests this press, or loaded punch work in young boxers; a research request is filed." — source opened: requests/landmine-punch-press.csv row 1 — OK
6. "The Library has nothing yet on how this press carries into a fight; a research request is filed." — source opened: requests/landmine-punch-press.csv row 2; transfer field (empty) — OK
7. "Drive from the rear foot and turn the hip" — source opened: execution — OK
8. "Keep the load light enough to stay fast; grinding reps mean lighten the load or stop" — source opened: what_good_looks_like, correction_path steps 3 and 5 — OK
9. "Level C is a separate coach decision" — source opened: exit_condition — OK
10. "There the athlete presses on the coach's call from a still stance, same load and speed" — source opened: level C row (scl_225f4ebcd4cbc6) — OK

## level4/hip-and-ankle-preparation.md  start 2026-12-15T15:24:55Z  end 2026-12-15T15:25:11Z
1. "Hip and Ankle Preparation" (title) — source opened: drill name — OK
2. "Ankle and hip range for the positions the stance and pivot need." — source opened: execution — OK
3. "Good work: heel down until the pivot, hips and shoulders turning together, knee over the toes." — source opened: what_good_looks_like — OK
4. "This range and control is what lets the stance hold and the pivot fire cleanly once punches and footwork are added." — source opened: transfer — OK (verbatim)
5. "Five minutes of jogging and then seven minutes of moving warm-up exercises improved sprint, jump and agility." — source opened: A3-097; ledgers (CT-35, CT-36 are about potentiation and warm-up decay, not this claim) — OK
6. Note "(a review of many studies; adult team-sport players, not boxers or children; moderate)" — source opened: A3-097 (systematic review; adult; team sport; VERIFIED EVIDENCE moderate -> "moderate") — OK
7. "The Library has nothing yet on hip and ankle range work for boxing stance or pivots; a research request is filed." — source opened: requests/hip-and-ankle-preparation.csv; field_provenance ("no directly relevant research retrieved") — OK
8. "Rushed reps: slow down and hold the end position for a count." — source opened: what_bad_looks_like, corrections line 1 — OK
9. "Knee caving in: the coach cues it back over the toes." — source opened: what_bad_looks_like, corrections line 2 ("Hands-on cue at the knee") — OK (the field's cue is hands-on; the page's "cues" is not wrong, only less specific)
10. "Or shrink the range, one joint at a time." — source opened: corrections line 3, correction_path (level A: single-joint, stationary reps), level A row (scl_fe73b668e77851) — OK

## level4/evaluate-reset.md  start 2026-12-15T15:25:11Z  end 2026-12-15T15:25:31Z
1. "Evaluate → Reset: Close the Session on Its One Focus" (title) — source opened: drill name — OK
2. "The coach and boxer look back at the session's one focus: what was seen, chosen and done, and whether it held." — source opened: execution — OK
3. "Then the boxer resets to stance." — source opened: execution — OK
4. "The drill ties this to the gym's core loop: observe, decide, execute, evaluate, reset." — source opened: purpose — OK
5. "The Library has nothing yet on how this carries into a fight; a research request is filed." — source opened: requests/evaluate-reset.csv; field_provenance — OK
6. "If the talk drifts, close it with the reset." — source opened: correction_path step 1 — OK
7. "Young athletes fully remembered a coach's feedback only about one time in three; the number of different ideas given was linked to how much they kept." — source opened: A8-035 (31.6% complete retention; ideas transmitted predictive); ledgers (CT-03, CT-04 are feedback frequency and self-control, not this claim) — FIX: the study measured what athletes could REPEAT BACK in an interview, not skill kept (its limits: "retention measured by recall interview, not by performance change"); on a page about keeping skills, "how much they kept" reads as skill. Change to: "...was linked to how much of it they could repeat back later."
8. Note "(a study that recorded coaches' feedback; 193 athletes aged 9 to 13, not boxers; moderate)" — source opened: A8-035 (observational; 193 athletes 9-13; not boxing; VERIFIED EVIDENCE moderate -> "moderate") — OK
9. "Too hard? The coach leads the look-back and calls the reset." — source opened: correction_path step 4, level A row (scl_a667ff5dde8e30) — OK
10. "Level C, only if the coach decides: the boxer speaks first and resets uncalled." — source opened: level C row (scl_f7a9ea359fa466), exit_condition — OK

## level4/conditioned-sparring-single-task.md  start 2026-12-15T15:25:31Z  end 2026-12-15T15:25:47Z
1. "Conditioned Sparring — Single Task" (title) — source opened: drill name — OK
2. "One named action against a defend-only partner" — source opened: execution — OK
3. "At one championship, winners landed a bigger share of punches than losers, with similar totals thrown" — source opened: A8-002 (33% vs 23% landed; total thrown similar; single championship) — OK
4. Note "(a study of fight video; 26 elite adult men; moderate)" — source opened: A8-002 (notational analysis; 26 elite male, adult; VERIFIED EVIDENCE moderate -> "moderate") — OK
5. "Aim for one clean shot over a busy attack" — source opened: transfer line 1 — OK (the page keeps it as a coaching aim and drops the field's causal "beats ... separates winners from losers", which A8-002 does not support; that is the right call)
6. "Not a beginner drill: only with coach authorization, protective gear and the coach at the pair" — source opened: difficulty (intermediate), execution (coach authorization, protective equipment, direct supervision), requires_coach_authorization (True), what_bad_looks_like line 4 — OK
7. "No checked round limit for under-18s was found" — source opened: B6-152 — OK
8. Note "(a documented search; young boxers; not enough evidence yet)" — source opened: B6-152 (INSUFFICIENT EVIDENCE -> "not enough evidence yet"; under 18 and adaptive) — OK
9. "Level C is a separate coach decision" — source opened: exit_condition — OK
10. "There the partner still only defends, but moves, changes angle and sometimes feints" — source opened: level C row (scl_cb478261aa1264) — OK

## level4/burst-finisher.md  start 2026-12-15T15:25:47Z  end 2026-12-15T15:26:00Z
1. "Burst Finisher: 20/10 on Bike or Treadmill, or Maximal Shadow Rounds" (title) — source opened: drill name — OK
2. "Short hard efforts with planned recovery: 8 rounds of 20 seconds hard and 10 seconds easy ... only on days without strength work." — source opened: target_behavior, execution — OK
3. "The Library has nothing yet on how this finisher carries into a fight; a research request is filed." — source opened: requests/burst-finisher.csv; field_provenance — OK
4. "Every effort stays hard and clean, and the recovery is used, not skipped." — source opened: what_good_looks_like — OK
5. "Teenage athletes doing 20 seconds on and 10 off did better on a short kicking test, while 30 on and 10 off raised aerobic fitness more." — source opened: A3-089; ledgers searched for interval/work-to-rest (no row) — OK
6. Note "(an experiment; 30 teenage taekwondo athletes over 8 weeks, not boxers; moderate)" — source opened: A3-089 (randomised, 3 arms, n=30, adolescent, taekwondo; VERIFIED EVIDENCE moderate -> "moderate") — OK
7. "When the efforts stop being high quality, the finisher stops; fewer efforts is the coach's call." — source opened: correction_path steps 1 and 3, level A row (scl_25077fc1b8bc9b) — OK

## level4/bag-rounds-session-focus.md  start 2026-12-15T15:26:00Z  end 2026-12-15T15:26:13Z
1. "Bag Rounds on the Session Focus: Themes With KPIs, 5 × 3 Minutes" (title) — source opened: drill name — OK
2. "Five 3-minute bag rounds, each a theme that carries the session's one focus, each kept to its own target, such as no two jabs in a row the same." — source opened: target_behavior, execution (theme 1 KPI) — OK
3. "A KPI is the round's target: a simple check that its job got done." (italic gloss) — source opened: execution (each theme's KPI) — OK (plain gloss, not a fact claim)
4. "The Library has nothing yet on how themed bag rounds carry into a fight; a research request is filed." — source opened: requests/bag-rounds-session-focus.csv row 1 — OK
5. "The block doubles as aerobic work." — source opened: purpose ("doubling as aerobic and buffering work") — OK
6. "In a lab test of a 3 × 2-minute light-contact bout against pads, about three quarters of the energy came from the aerobic system." — source opened: A3-022 (77% aerobic; semicontact vs pads; 3x2 min); ledgers searched for aerobic/energy (no row) — OK
7. Note "(a lab test; 10 adult male amateur boxers; moderate)" — source opened: A3-022 (lab measurement; n=10; male; 23.7 y; VERIFIED EVIDENCE moderate -> "moderate") — OK
8. "One cue for the block, and one correction per round." — source opened: execution, what_good_looks_like — OK ("for the block" is worded in what_good_looks_like, not execution; the meaning matches)
9. "If tiredness breaks the boxer's choices, drop to one theme for every round at a controlled pace." — source opened: correction_path steps 1, 2 and 4, level A row (scl_35a6fedf77c0e4) — OK

## topics/13-high-intensity-intervals.md  start 2026-12-15T15:26:13Z  end 2026-12-15T15:26:52Z
Ledgers searched for HIIT / interval / A5-02x / B1-019: no conflict row on this topic.
1. "Across 20 studies, high-intensity interval training ... raised top aerobic fitness in trained combat-sport athletes more than the training it was compared with." — source opened: A5-022 — OK
2. Note "(a review of many studies; trained adult combat-sport athletes, partly boxers; moderate)" — source opened: A5-022 (SR+MA; adult; trained; partly boxing; VERIFIED EVIDENCE moderate) — OK
3. "In teenage taekwondo athletes, 8 weeks of 30 seconds hard and 10 seconds rest raised top oxygen use more than 20-second bursts or the comparison group did." — source opened: A3-089 — OK
4. Note "(an experiment; 30 teenage taekwondo athletes; moderate)" — source opened: A3-089 — OK
5. Brain and nerves: "The Library has nothing on this yet; a research request is filed." — source opened: requests/13-high-intensity-intervals.csv row 1 — OK
6. "In a full-contact fight of three 3-minute rounds, heart rate passed 97% of its maximum by round 3, and about 73% of the energy was calculated, not measured, to come from the aerobic system." — source opened: A5-001 (HR >97% in round 3; 73% aerobic, calculated) — OK
7. Note "(a lab test; 10 highly trained adult male amateur boxers; moderate)" — source opened: A5-001 — OK
8. "In a pad-based bout, the authors pointed to aerobic fitness as what lets a boxer keep a high work rate and refill the fast energy store between rounds." — source opened: A5-002 ("authors highlighting aerobic capacity as a prerequisite for high activity rate and inter-round phosphagen resynthesis") — OK
9. Note "(a lab test; 10 adult male amateur boxers; moderate)" — source opened: A5-002 — OK
10. "In a practice Olympic bout, heart rate and oxygen use sat above a high cut-off point, measured for each boxer on a treadmill, for about 220 seconds of the 6 minutes of boxing." — source opened: A3-024 (219.8 s above VT2; 3x2 min; treadmill-derived thresholds) — OK
11. Note "(a lab test; 10 highly trained boxers, 6 men and 4 women; moderate)" — source opened: A3-024 (age not stated; note rightly says no age) — OK
12. "Four weeks of 3-second all-out bag punching with 10-second rests, three times a week, improved punching and upper-body aerobic power more than the same rounds done easy." — source opened: A5-020 — OK
13. Note "(an experiment; 18 experienced adult male amateur boxers; moderate)" — source opened: A5-020 — OK
14. "In a second study, elite boxers who added the same kind of work to normal training raised their own upper-body peak power by about 17% from where they started." — source opened: A5-021 (within-group +16.7%) — OK (correctly framed as within-group, not against the comparison group)
15. Note "(an experiment; 16 elite adult male boxers; moderate)" — source opened: A5-021 — OK
16. "Almost every study here is of adults, mostly men." — source opened: populations of A5-022, A3-089, A5-001, A5-002, A3-024, A5-020, A5-021, B1-019 — FIX: of the 8 studies on the page, 5 are stated adult, 2 are of young people (A3-089 teenagers, B1-019 12-year-olds) and 1 does not state age (A3-024); "almost every" overstates it. Change to: "Most studies here are of adults, mostly men; two are of young people."
17. "A school programme of boxing-based intervals for 12-year-olds, led by older pupils, was only tested for whether it could be run, not for whether it works." — source opened: B1-019 — OK
18. Note "(an experiment without random groups; 21 pupils about 12 years old at one school; weak)" — source opened: B1-019 (21 recipients, 23 controls, 5 peer-leaders aged about 17; VERIFIED EVIDENCE low -> "weak") — FIX: "21 pupils" leaves out the 23 comparison pupils and the 5 older pupil leaders who were also studied. Change to: "(an experiment without random groups; 44 pupils about 12 years old and 5 older pupil leaders at one school; weak)"
19. "No boxing study was found that sets work and rest times for young people moving between training stations." — source opened: B2-044 — OK
20. Note "(a documented search; boxing; not enough evidence yet)" — source opened: B2-044 (INSUFFICIENT EVIDENCE) — OK
21. "The review mixed sports and interval plans, and what each study compared against varied." — source opened: A5-022 limitations — OK
22. "The two boxing training studies had 8 or 9 boxers per group, lasted 4 weeks and included only men." — source opened: A5-020, A5-021 limitations — OK
23. Keep digging 1 "Effects of high-intensity interval training on aerobic and anaerobic capacity in olympic combat sports..." — source opened: full.py A5-022 — OK (title and link match; MISRESOLVED)
24. Keep digging 2 "Sport-Specific Repeated Sprint Training Improves Punching Ability..." — source opened: full.py A5-020 — OK (match; RESOLVED)
25. Keep digging 3 "Effect of High-Intensity Interval Training With Varying Work-to-Rest Ratios..." — source opened: full.py A3-089 — OK (match; RESOLVED)
26. Keep digging 4 "Metabolic and physiological demands of 3×3-min-round boxing fights..." — source opened: full.py A5-001 — OK (match; RESOLVED)

## topics/08-reaction-anticipation-decisions.md  start 2026-12-15T15:26:52Z  end 2026-12-15T15:27:40Z
Ledgers searched for anticipation / reaction / perceptual and each claim id: no conflict row on this topic (A8-060's own limits name the disagreement, and the page reports it).
1. "Skilled fighters in combat sports read attacks and answer them faster and more accurately than less skilled fighters" — source opened: A1-045 ("experts outperformed non-experts") — FIX: the comparison group is "non-experts", which in these studies is not only less skilled fighters; "less skilled fighters" is narrower than the passage. Change to: "...than non-experts do"
2. Note "(a review of many studies; combat-sport athletes of mixed ages, not only boxers; moderate)" — source opened: A1-045 (SR+MA; mixed ages; partly boxing; VERIFIED EVIDENCE moderate) — OK
3. "Reviews say it is still an open question whether training this skill away from real fighting carries into competition" — source opened: A2-049 — OK
4. Note "(reviews of studies; athletes across sports; a reasoned conclusion, not tested directly)" — source opened: A2-049 (two narrative reviews; STRONG EVIDENCE-SUPPORTED INFERENCE) — OK
5. "Experts answered faster and more accurately and looked at fewer places for longer, but this shows what experts are like, not that training made them so" — source opened: A1-044 (limits: expert-novice difference, not a training effect) — OK
6. Note "(a review of many studies; athletes across sports, mixed ages; strong)" — source opened: A1-044 (meta-analysis; VERIFIED EVIDENCE high -> "strong") — OK
7. "In a lab key-press task about punches, beginner boxers' automatic reactions looked like defending and experts' looked like countering; each group was tested once, so training is not shown to be the cause" — source opened: A2-054 — OK
8. Note "(a lab test; adult boxers and non-boxers; moderate)" — source opened: A2-054 — OK
9. "In a screen task built to copy a feint, people answered a punch more slowly when it came on the same side as a signal just before it" — source opened: A2-055 — OK
10. Note "(a lab test; 20 adult boxers, 20 adult non-boxers; moderate)" — source opened: A2-055 — OK
11. "In seven boxers, the back-hand punch reacted more slowly after three rounds of sparring before the competition period than during it, though training, rest or motivation could explain the change" — source opened: A2-065 (rear straight RT 390 vs 310 ms; confounded by training state, taper, motivation) — OK
12. Note "(a comparison; 7 adult men; moderate)" — source opened: A2-065 (n=7, male, 20.3 y; VERIFIED EVIDENCE low-moderate -> "moderate" per key) — OK
13. "A tired mind matters too: 45 minutes of a hard mental task made boxers worse at predicting attacks on video" — source opened: A2-067 — OK
14. Note "(an experiment; adult expert and beginner boxers; moderate)" — source opened: A2-067 — OK
15. "In karate, not boxing, 12 sessions of perceptual-motor training improved decisions, with the gain showing only at the last session; with 6 athletes per group, that may be chance" — source opened: A1-046 — OK
16. Note "(an experiment; 18 skilled girls about 15 years old; weak)" — source opened: A1-046 (randomised 3 groups; 18 female, 15.7 y; VERIFIED EVIDENCE low -> "weak") — OK
17. "In cricket, not boxing, video anticipation training joined with practising the movement improved anticipation" — source opened: A2-050 — OK
18. Note "(an experiment; 12 batters, late teens and adults; moderate)" — source opened: A2-050 — OK
19. "No boxing study of this is in the Library yet; a research request is filed." — source opened: requests/08 row 1 — OK
20. "Most studies here tested adults, and most compared groups at one moment." — source opened: designs of all 10 claims — FIX: second half overstates: 5 of the 10 (A1-045, A1-044, A2-054, A2-055, A8-060) compare groups at one moment; the others are 3 experiments over time, one before-and-after comparison, and one pair of reviews. Change to: "Most studies here tested adults, and half compared groups at one moment."
21. "How reading and reacting develop in young people: the Library has nothing on this yet; a research request is filed." — source opened: requests/08 row 2; A1-046 — FIX: contradicts sentence 15 on the same page: A1-046 is a 12-session training study in girls about 15 years old in a combat sport. Change to: "Apart from one small karate study of teenage girls, the Library has nothing yet on how reading and reacting develop in young people; a research request is filed."
22. "The Library has nothing showing whether these adult findings hold for 12 to 17 year olds; a research request is filed." — source opened: requests/08 row 4 — OK
23. "Not every study agrees: in a kicking task, experienced martial artists were no better than non-athletes at predicting where a kick would land, perhaps because the task was easy" — source opened: A8-060 — OK
24. Note "(a comparison; 76 adults, kicking not punching; moderate)" — source opened: A8-060 (76 participants as the passage states; its 32 + 36 sub-counts add to 68, a gap inside the source, not the page) — OK
25. Keep digging 1 "A comparison of perceptual anticipation in combat sports between experts and non-experts..." — source opened: full.py A1-045 — OK (match; RESOLVED)
26. Keep digging 2 "What boxing-related stimuli reveal about response behaviour" — source opened: full.py A2-054 — OK (match; RESOLVED)
27. Keep digging 3 "Effect of Implicit Perceptual-Motor Training on Decision-Making Skills..." — source opened: full.py A1-046 — OK (match; RESOLVED)
28. Keep digging 4 "Perceptual‐cognitive skill training and its transfer to expert performance in the field: Future research directions" — source opened: full.py A2-049 — OK (match; MISRESOLVED)

## topics/06-how-a-punch-makes-force.md  start 2026-12-15T15:27:40Z  end 2026-12-15T15:28:27Z
Ledgers opened: CT-01 (external focus, UNRESOLVED), CT-22 (punch rank order, method-dependent); both reflected on the page.
1. "In top amateur boxers hitting a test dummy, heavier boxers hit harder mainly because more of their body mass went into the punch, not because their hands moved faster." — source opened: A2-002 (force higher in heavier classes via effective mass, not hand speed) — OK
2. Note "(a lab test; 7 adult male Olympic boxers; strong)" — source opened: A2-002 (VERIFIED EVIDENCE high -> "strong") — OK
3. "When a rear straight punch landed, about 95 parts in 100 of the hit came from the punching arm slowing down, most from the upper arm, then the forearm, then the fist and glove; the test did not measure what the legs and trunk added first." — source opened: A1-064, A2-003 (40% upper arm, 35% forearm, 20% fist and glove; legs/trunk not quantified) — FIX: "most from the upper arm" reads as more than half; the upper arm gave 40 of the 95 parts, the largest share but not most. Change to: "the biggest share from the upper arm, then the forearm, then the fist and glove"
4. Note "(a lab test; 9 adult male expert college boxers; weak)" — source opened: A1-064 (low) and A2-003 (moderate); weaker words used as the brief requires — OK
5. "In one session, trained fighters punched about 4% faster and 5% harder when told to think about something outside the body rather than their own body; nobody checked whether it lasted." — source opened: A1-008 — OK
6. Note "(an experiment; 15 adult boxers and kickboxers; moderate)" — source opened: A1-008 — OK
7. "Whether that kind of cue helps in general is disputed: a re-check of the wider research found much of the advantage may come from which studies got published." — source opened: A2-038, ledger CT-01 — OK
8. Note "(a review of many studies; mixed groups; disputed)" — source opened: A2-038 (CONTESTED PRACTICE -> "disputed") — OK
9. "The legs play a part: how hard and fast boxers pushed on the floor rose and fell with punch output." — source opened: A2-004 (GRF and RFD covary with punch output) — FIX: a fact sentence with no note beside it; the only note comes after the next sentence. Change to: join the two sentences with a semicolon ("...rose and fell with punch output; but no study...") so the one note sits beside one sentence, or repeat the note here.
10. "But no study the Library found has measured what share comes from the legs, so "a set percentage comes from the legs" is not a measured number." — source opened: A2-004 — OK
11. Note "(a summary of three studies; adult amateur boxers, mostly men; disputed)" — source opened: A2-004 (synthesis of three sources; predominantly male; CONTESTED PRACTICE -> "disputed") — OK
12. "After a 9.5-minute leg workout, punch force dropped about 4% on average, most in the cross and left hook." — source opened: A2-011 — OK
13. Note "(a lab test; 10 adult male amateur boxers; moderate)" — source opened: A2-011 — OK
14. "Professional-level college boxers pressed harder through the front of the foot than amateur-level ones, and more pressure there went with punches that picked up speed more quickly; this does not show cause." — source opened: A2-008 — OK
15. Note "(a comparison; 24 adult college boxers; moderate)" — source opened: A2-008 (sex not stated; note rightly gives none) — OK
16. "Stronger, more explosive boxers tend to punch harder; that does not show strength training alone raises punch force." — source opened: A2-013 — OK
17. Note "(a review plus a comparison; adult elite and highly trained amateur boxers; moderate)" — source opened: A2-013 (sex: male) — FIX: "who" leaves out that all were men, which the other notes on the page state. Change to: "(a review plus a comparison; adult male elite and highly trained amateur boxers; moderate)"
18. "Elite boxers punched about twice as hard as novices, but that cannot show how a beginner gets there." — source opened: A2-007 (4800 vs 2381 N) — OK
19. Note "(a comparison; 23 adult boxers at three levels; moderate)" — source opened: A2-007 (7+8+8) — OK
20. "Teen boxers doing 8 weeks of jumping drills or jump rope both threw faster jabs and pushed harder with the back leg; with no group that skipped the extra work, growing and normal boxing may explain part." — source opened: A5-012 — OK
21. Note "(an experiment; 24 high-school boxers aged 12 to 18; weak)" — source opened: A5-012 (VERIFIED EVIDENCE low -> "weak") — OK
22. "In adults, 4 weeks of weighted jumping drills did not change single-punch force but raised total output over 3- and 8-second bursts." — source opened: A5-013 — OK
23. Note "(an experiment with no comparison group; 8 adult male amateur boxers; weak)" — source opened: A5-013 — OK
24. "Almost all of these studies tested small groups of adults, mostly men; only one reports results for boxers under 18 [10]." — source opened: populations of all 13 claims — OK
25. "Different lab machines give different numbers, so studies disagree on which punch is hardest." — source opened: A2-005, ledger CT-22 — OK
26. Note "(two lab tests; adult male amateur boxers; moderate)" — source opened: A2-005 — OK
27. "Three store-bought punch trackers did not closely match lab measures of punch force or speed." — source opened: A2-021 — OK
28. Note "(a lab test; 20 adult men; strong)" — source opened: A2-021 (VERIFIED EVIDENCE high -> "strong") — OK
29. "The Library has nothing on how punch force mechanics differ in boxers under 18 or in women; a research request is filed." — source opened: requests/06 rows 1-2 — OK
30. Keep digging 1 "Biomechanics of the head for Olympic boxer punches to the face" — source opened: full.py A2-002 — OK (match; RESOLVED)
31. Keep digging 2 "Transfer of momentum from different arm segments..." — source opened: full.py A1-064 — OK (match; RESOLVED)
32. Keep digging 3 "The Role of Lower Limb Kinetics in Boxing Punches..." — source opened: full.py A2-004 — OK (match; RESOLVED)
33. Keep digging 4 "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: full.py A5-012 — OK (match; RESOLVED)

## topics/05-balance-stance-footwork.md  start 2026-12-15T15:28:27Z  end 2026-12-15T15:28:58Z
Ledgers searched for balance / stance / footwork / vestibular / agility / prerequisite and each claim id: only CT-24 (injury prediction) hits, not a claim on this page.
1. "More skilled boxers pushed harder through the front of the foot when punching, and harder pushes went with punches that sped up more quickly; the study cannot show one causes the other." — source opened: A2-008 — OK
2. Note "(a comparison; 24 adult college boxers; moderate)" — source opened: A2-008 — OK
3. "Boxers who had trained for years spread their weight between their feet differently from people who do no sport; the study cannot tell whether boxing caused this or the people who took up boxing were already different." — source opened: A2-016 — OK
4. Note "(a comparison; 20 adult boxers, 20 adults who do no sport; moderate)" — source opened: A2-016 (VERIFIED EVIDENCE low-moderate -> "moderate") — OK
5. "When the inner-ear balance sense was tested with a small electric current, the leg muscles of boxing and muay thai fighters answered differently from non-fighters', and the study could not say why." — source opened: A2-018 — OK
6. Note "(a lab test; adults; moderate)" — source opened: A2-018 (VERIFIED EVIDENCE low-moderate -> "moderate") — OK
7. "How the brain keeps balance while a boxer punches and moves: the Library has nothing on this yet; a research request is filed." — source opened: requests/05 row 1 — OK
8. "The feet's push into the floor rises and falls with punch force, but the saying that a set share of power "comes from the legs" has no measured number behind it." — source opened: A2-004 — OK
9. Note "(a review of a few studies; adult boxers; disputed)" — source opened: A2-004 (predominantly male; CONTESTED PRACTICE -> "disputed") — FIX: "who" leaves out that the boxers were mostly men (topic 6 gives the same passage as "mostly men"). Change to: "(a review of a few studies; adult boxers, mostly men; disputed)"
10. "Across 20 studies, strength training improved balance, strength and power in combat sport athletes." — source opened: A5-026 — OK
11. Note "(a review of many studies; 504 adults, mostly men; moderate)" — source opened: A5-026 (428 male / 76 female) — OK
12. "The energy cost of footwork: the Library has nothing on this yet; a research request is filed." — source opened: requests/05 row 2 — OK
13. "After 8 weeks of jumping drills or skipping rope, young boxers pushed harder off the back leg and jabbed faster; with no group that skipped the extra work, normal training and growing may explain some of it." — source opened: A5-012 — OK
14. Note "(an experiment; 24 boxers aged 12 to 18; weak)" — source opened: A5-012 — OK
15. "Beginners' stance improved over four weeks of a structured programme, with no comparison group reported and an unchecked scoring list." — source opened: A2-068 — OK
16. Note "(a follow-up study with no comparison group; beginner women at university; moderate)" — source opened: A2-068 — OK
17. "A search found no study testing whether one boxing skill, such as stance, must be solid before the next is added." — source opened: A2-090 — OK
18. Note "(a search of the research; boxers of all ages; not enough evidence yet)" — source opened: A2-090 (INSUFFICIENT EVIDENCE) — OK
19. "Almost every study here is on adults." — source opened: ages of all 9 claims — FIX: 6 of the 9 are adults; A5-012 (12 to 18) and A2-085 (children and teens) are youth and A2-090 covers all ages. Change to: "Most studies here are on adults."
20. "How agility develops in children and teens has been little studied, and studies define agility in different ways." — source opened: A2-085 — OK
21. Note "(a review of many studies; children and teens in many sports; moderate)" — source opened: A2-085 — OK
22. "Balance and stance in boxers aged 12 to 17: the Library has nothing on this yet; a research request is filed." — source opened: requests/05 row 3 — OK
23. "Nothing here is rated strong." — source opened: grades of all 9 claims (none VERIFIED high) — OK
24. "Several studies are small and measured people once, which shows two things go together, not that one causes the other." — source opened: A2-008, A2-016, A2-018 designs — OK
25. Keep digging 1 "Wearable Sensor-Based Analysis of Punch Acceleration..." — source opened: full.py A2-008 — OK (match; RESOLVED)
26. Keep digging 2 "Long-term effects of asymmetrical posture in boxing assessed by baropodometry" — source opened: full.py A2-016 — OK (match; RESOLVED)
27. Keep digging 3 "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: full.py A5-012 — OK (match; RESOLVED)
28. Keep digging 4 "Development and trainability of agility in youth: A systematic scoping review" — source opened: full.py A2-085 — OK (match; RESOLVED)

## topics/01-skills-learned-and-kept.md  start 2026-12-15T15:28:58Z  end 2026-12-15T15:29:40Z
Ledgers opened: CT-02 (contextual interference, OPEN) reflected on the page; CT-33 mentions the topic but is about contact minutes, not a page claim; no row on sleep, working memory or individual differences.
1. "How well you do in practice today is a poor guide to how much you learned." — source opened: A1-051 — OK
2. Note "(a review of many studies; many kinds of learners, ages not stated; strong)" — source opened: A1-051 (integrative reviews; VERIFIED EVIDENCE high -> "strong") — OK
3. "To know a skill was learned, check it again after a break and in a new situation, without the practice helpers." — source opened: A1-052 — OK
4. Note "(a research rule drawn from many studies; no single group; a reasoned conclusion, not tested directly)" — source opened: A1-052 (STRONG EVIDENCE-SUPPORTED INFERENCE) — OK
5. "In a lab key-press task about punches, expert boxers reacted like countering and beginners like defending; each group was tested once, so training is not shown to be the cause." — source opened: A2-054 — OK
6. Note "(a comparison; adult boxers, lab button task; moderate)" — source opened: A2-054 — OK
7. "Children with less working memory (the brain's short-term notepad) learned less when given five instructions before each practice block." — source opened: A1-039 — OK
8. Note "(a comparison; children aged 8 to 10, basketball shooting; moderate)" — source opened: A1-039 — OK
9. "The study compared only the children with the most and least working memory, which can make the difference look bigger." — source opened: A1-039 limitations — OK
10. Note (same as 8) — source opened: A1-039 — OK
11. "The Library has nothing yet on what changes inside the brain and nerves as a new skill is learned and kept; a research request has been filed." — source opened: requests/01 row 1 — OK
12. "Fencers who trained six weeks aimed better than a comparison group, still four weeks later, with no grip-strength difference: a skill gain, not a strength gain." — source opened: A2-092 — OK
13. Note "(an experiment; adult fencers; moderate)" — source opened: A2-092 — OK
14. "The Library has nothing yet on how tired muscles change the learning of a skill; a research request is filed." — source opened: requests/01 row 2 — OK
15. "Beginners' stance and punches improved after four weeks of a structured boxing programme, measured with the study's own scoring list, which was not checked for reliability." — source opened: A2-068 (limits: "no reported reliability or validity evidence") — FIX: the passage says no check was REPORTED, not that none was done; "was not checked" is stronger than the source. Change to: "...the study's own scoring list, with no reliability check reported." (Noticed while reading this page: topic 05, my line 15, "an unchecked scoring list", rests on the same passage and has the same overstatement; smallest change there: "a scoring list with no reported check".)
16. Note "(a before-and-after study with no comparison group; beginner women at university; moderate)" — source opened: A2-068 — OK
17. "Whether mixing up practice order helps skills last is disputed; two recent reviews disagree." — source opened: A1-011, ledger CT-02 — OK
18. Note "(reviews of many studies; children to older adults; disputed)" — source opened: A1-011 (CONTESTED PRACTICE) — OK
19. "One found a medium benefit overall, mostly in lab studies, but almost none in real-world settings and too small to count in young people." — source opened: A1-013 — OK
20. Note "(a review of many studies; young people to older adults; moderate)" — source opened: A1-013 — OK
21. "Studies usually re-check 1 day to 1 week later; the right gap for boxing is unknown." — source opened: A1-052 limitations — OK
22. Note (same as 4) — source opened: A1-052 — OK
23. "As the notes show, only two studies on this page tested children on their own (ages 8 to 10, and 12 and under), only two used boxing, both with adults, and none tested boxers under 18." — source opened: ages and sports of all 11 claims (A1-039, A1-059 child-only; A2-054, A2-068 boxing, adult) — OK
24. "One search found no randomised trial of a boxing teaching method with a later re-check; that does not prove none exists." — source opened: A1-069 — OK
25. Note "(a search of the research; boxers of all ages; not enough evidence yet)" — source opened: A1-069 (INSUFFICIENT EVIDENCE) — OK
26. "Whether sleep helps children 12 and under learn movement skills is unsettled." — source opened: A1-059 — OK
27. Note "(a review of many studies; children 12 and under; not enough evidence yet)" — source opened: A1-059 (INSUFFICIENT EVIDENCE) — OK
28. "People differ a lot in how they learn movement skills, and today's measures predict this poorly." — source opened: A1-054 — OK
29. Note "(a review of many studies; learners of mixed ages; moderate)" — source opened: A1-054 — OK
30. Keep digging 1 "Learning Versus Performance" — source opened: full.py A1-052 — OK (match; RESOLVED)
31. Keep digging 2 "What boxing-related stimuli reveal about response behaviour" — source opened: full.py A2-054 — OK (match; RESOLVED)
32. Keep digging 3 "Short-Term Effects of a Structured Boxing Program..." — source opened: full.py A2-068 — OK (match; RESOLVED)
33. Keep digging 4 "Working Memory Capacity Limits Motor Learning When Implementing Multiple Instructions." — source opened: full.py A1-039 — OK (match; RESOLVED)

## Totals
Sentences opened (including notes, titles on level 4, gap lines and Keep digging entries): 236. FIX: 16 (plus one same-passage overstatement on topic 05 noted under topic 01 item 15).
No CONFLICT.
