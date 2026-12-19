# Round 3, reader F (fresh). Pages read in reverse order: level4 Z to A, then topics 13 down to 01.
Sources opened: full.py (claims), seed_drill_library.csv (drill fields), seed_drill_scale_levels.csv (levels A/B/C), both conflict ledgers, requests\*.csv (gap lines).
Rulings applied: word counts not raised; level A = easier version when the drill breaks down, level C = separate coach decision; weakest copy when the same finding is held twice; "Who was studied" summary must match the page's own notes.

## level4\single-moving-pad.md  start 2026-12-15T15:31:28Z  end 2026-12-15T15:31:48Z
1. "The boxer lands clean lead-hand shots on a moving pad..." — source opened: drl_07afeb target_behavior — OK
2. "The feet reach the pad's new spot first." — source opened: what_good_looks_like ("The feet get to the pad's new spot before the hand goes.") — OK
3. "The partner may do anything." — source opened: execution ("partner may do anything") — OK
4. "The Library has nothing yet tying this drill to moments in a fight; a research request is filed." — source opened: requests\single-moving-pad.csv (row present) — OK
5. "The drill adds surprise to known skills." — source opened: purpose ("previously learned material, now with unpredictability") — OK
6. "Whether mixing up practice order helps skills stick is disputed: two reviews of many studies reached opposite answers." — source opened: A1-011 (CONTESTED PRACTICE; two 2023-2024 meta-analyses, opposite conclusions); ledgers CT-02 (OPEN) — OK
7. "That research is about practice order, not a moving pad, and no boxing study of it was found." + note (reviews of many studies; learners from children to older adults, not boxers; disputed) — source opened: A1-011 (age children to older adults; "No boxing-specific CI trial located") — OK
8. "If the lead hand reaches, the coach says "Jab, recover, see." once; if that fails, the coach stops the round." — source opened: correction_path steps 2, 3, 5 — OK
9. "The easier version: a slower, circling pad." — source opened: correction_path step 4; scale level A ("slower, readable path (circling only)") — OK

## level4\shadow-imagined-opponent.md  start 2026-12-15T15:31:57Z  end 2026-12-15T15:32:03Z
1. "Shadow boxing that answers one opponent problem the coach names first" — source opened: drl_e7587c execution ("named opponent problem stated by the coach beforehand") — OK
2. "No study in the Library tests this yet; a research request is filed." — source opened: requests\shadow-imagined-opponent.csv (row present); field_provenance on page source list — OK
3. "The boxer starts live work with a plan already built, not making it up cold" — source opened: transfer — OK
4. "Punches and feet answer the named problem; eyes on the imagined opponent, not the mirror" — source opened: what_good_looks_like line 2; what_bad_looks_like line 4 — OK
5. "If the drill breaks down, the easier version names one simple problem, and the coach calls it out again every 15 to 20 seconds" — source opened: correction_path step 3; scale level A ("calls out that same cue once every 15-20 seconds") — OK
6. "Level C, only if the coach decides: two or three problems, no reminders" — source opened: scale level C; exit_condition ("Level C is a separate coach decision") — OK

## level4\range-find-and-exit.md  start 2026-12-15T15:32:08Z  end 2026-12-15T15:32:12Z
1. "Using the jab to measure distance on a moving partner, then getting out at once" — source opened: drl_8aabee purpose — OK
2. "No study in the Library tests this yet; a research request is filed." — source opened: requests\range-find-and-exit.csv row 1 — OK
3. "The Library has nothing yet tying jab-then-exit to winning; a research request is filed." — source opened: requests\range-find-and-exit.csv row 2 — OK
4. "Exit by stepping out or angling off, never straight back down the jab's line, and finish facing the partner with guard up" — source opened: execution ("steps out or angles off"); what_good_looks_like lines 2-3 — OK
5. "Jabbing and then staying in front is the mistake the coach calls" — source opened: execution ("Coach calls any rep where the boxer jabs and stays in front"); common_errors — OK
6. "Level C, only if the coach decides: the partner steps in after the jab and the coach calls which way to exit" — source opened: scale level C; exit_condition — OK
7. "If the drill breaks down, the easier version has the partner move only forward and back" — source opened: correction_path step 4; scale level A — OK

## level4\pivot-after-the-1-2.md  start 2026-12-15T15:32:17Z  end 2026-12-15T15:32:23Z
1. "The pivot off the lead foot after the 1-2, finishing across the tape" — source opened: drl_4b07e8 purpose — OK
2. "No study in the Library tests this drill; a research request is filed." — source opened: requests\pivot-after-the-1-2.csv row 1 — OK
3. "The Library has nothing yet tying a pivot after the 1-2 to winning; a research request is filed." — source opened: requests\pivot-after-the-1-2.csv row 2 — OK
4. "Pivot without a pause, finish where the partner's shoulder was, wait for the pad cue" — source opened: what_good_looks_like lines 1, 2, 4 — OK
5. "Pivoting before the cue on most reps is guessing, so the coach stops the pad round and returns to shadow with the tape" — source opened: correction_path step 1 — OK
6. "Level C, only if the coach decides: the coach calls which way to finish" — source opened: scale level C; exit_condition — OK
7. "If the pivot turns into a spin, the easier version: the pivot on the tape with no punches, then one slow jab and pivot" — source opened: correction_path steps 2, 4; scale level A — OK

## level4\landmine-punch-press.md  start 2026-12-15T15:32:28Z  end 2026-12-15T15:32:42Z
1. "The punch movement under load, turn kept in" — source opened: drl_9a3451 purpose ("punching pattern under load with the rotation kept in") — OK
2. "In adult boxers, strong legs and explosive strength in both the upper and lower body went with harder punches, but upper-body top strength did not; a link, not a cause" + note (a review of studies; adult boxers, mostly men; moderate) — source opened: A3-030 (VERIFIED EVIDENCE / moderate; critical review; adult; male-dominated; limitation "association not causation"); q.py "upper-body maximal strength" (one copy only, so no weaker copy) — OK
3. "No study in the Library tests whether this press builds punch power, and none tests loaded punch work in young boxers; a research request is filed." — source opened: requests\landmine-punch-press.csv; A5-028 — FIX: the Library holds A5-028, an 8-week resistance-training study in 29 adolescent boxers measuring straight-punch performance (results not in the passage), so "none tests loaded punch work in young boxers" is broader than the search supports and reads as false next to topic 06's own request about A5-028. Change to: "No study in the Library tests whether this press builds punch power, in adults or in young boxers; a research request is filed."
4. "The Library has nothing yet on how this press carries into a fight; a research request is filed." — source opened: requests\landmine-punch-press.csv row 2 — OK
5. "Drive from the rear foot and turn the hip" — source opened: execution — OK
6. "Keep the load light enough to stay fast; grinding reps mean lighten the load or stop" — source opened: what_good_looks_like line 3; correction_path steps 3 and 5 — OK
7. "Level C is a separate coach decision" — source opened: exit_condition — OK

## level4\hip-and-ankle-preparation.md  start 2026-12-15T15:32:49Z  end 2026-12-15T15:32:58Z
1. "Ankle and hip range for the positions the stance and pivot need." — source opened: drl_0eaa11 execution — OK
2. "Good work: heel down until the pivot, hips and shoulders turning together, knee over the toes." — source opened: what_good_looks_like lines 1, 2, 4 — OK
3. "This range and control is what lets the stance hold and the pivot fire cleanly..." — source opened: transfer line 1 (verbatim) — OK
4. "Five minutes of jogging and then seven minutes of moving warm-up exercises improved sprint, jump and agility." + note (a review of many studies; adult team-sport players, not boxers or children; moderate) — source opened: A3-097 (VERIFIED EVIDENCE / moderate; systematic review; team sport; adult; boxing_specific no) — OK
5. "The Library has nothing yet on hip and ankle range work for boxing stance or pivots; a research request is filed." — source opened: requests\hip-and-ankle-preparation.csv — OK
6. "Rushed reps: slow down and hold the end position for a count." — source opened: what_bad_looks_like line 4; corrections line 1 — OK
7. "Knee caving in: the coach cues it back over the toes." — source opened: what_bad_looks_like line 2; corrections line 2 ("Hands-on cue at the knee to reset tracking over the toes") — OK
8. "Or shrink the range, one joint at a time." — source opened: corrections line 3; correction_path (level A, single-joint stationary reps); scale level A — OK

## level4\evaluate-reset.md  start 2026-12-15T15:33:03Z  end 2026-12-15T15:33:17Z
1. "Coach and boxer review the session's one focus: what was seen, chosen and done, and whether it held." — source opened: drl_4845ed execution (Evaluate part) — OK
2. "Then the boxer resets to stance." — source opened: execution (Reset part) — OK
3. "The drill ties this to the gym's core loop: observe, decide, execute, evaluate, reset." — source opened: purpose — OK
4. "The Library has nothing yet on how this carries into a fight; a research request is filed." — source opened: requests\evaluate-reset.csv — OK
5. "If the talk drifts, close it with the reset." — source opened: correction_path step 1 — OK
6. "Young athletes fully remembered coach feedback about one time in three; the number of different ideas given was linked to how much of it they could repeat back later." + note (a study that recorded coaches' feedback; 193 athletes aged 9 to 13, not boxers; moderate) — source opened: A8-035 (VERIFIED EVIDENCE / moderate; 31.6% complete retention; number of ideas predictive; 193 athletes, 9-13; boxing_specific NO; recall interview); q.py "31.6|193 young" (one copy) — OK
7. "Too hard? The coach leads the look-back and calls the reset." — source opened: correction_path step 4; scale level A — OK
8. "Level C, only if the coach decides: the boxer speaks first and resets uncalled." — source opened: scale level C; exit_condition — OK

## level4\conditioned-sparring-single-task.md  start 2026-12-15T15:33:24Z  end 2026-12-15T15:33:36Z
1. "One named action against a defend-only partner" — source opened: drl_31f818 execution — OK
2. "At one championship, winners landed a bigger share of punches than losers, with similar totals thrown" + note (a study of fight video; 26 elite adult men; moderate) — source opened: A8-002 (VERIFIED EVIDENCE / moderate; notational analysis; 26 elite male; adult; single championship); q.py found A2-060 copy, same grade, so no weaker copy — OK
3. "Aim for one clean shot over a busy attack" — source opened: transfer line 1 — OK
4. "Not a beginner drill: only with coach authorization, protective gear and the coach at the pair" — source opened: difficulty (intermediate); execution ("Requires coach authorization, protective equipment ... and direct supervision"); requires_coach_authorization True — OK
5. "No checked round limit for under-18s was found" + note (a documented search; young boxers; not enough evidence yet) — source opened: B6-152 (INSUFFICIENT EVIDENCE; under 18 and adaptive; no number may be stated) — OK
6. "Level C is a separate coach decision" — source opened: exit_condition — OK
7. "There the partner still only defends, but moves, changes angle and sometimes feints" — source opened: scale level C — OK

## level4\burst-finisher.md  start 2026-12-15T15:33:41Z  end 2026-12-15T15:33:47Z
1. "Short hard efforts with planned recovery: 8 rounds of 20 seconds hard and 10 seconds easy ... only on days without strength work." — source opened: drl_02c125 target_behavior; execution — OK
2. "The Library has nothing yet on how this finisher carries into a fight; a research request is filed." — source opened: requests\burst-finisher.csv — OK
3. "Every effort stays hard and clean, and the recovery is used, not skipped." — source opened: what_good_looks_like — OK
4. "Teenage athletes doing 20 seconds on and 10 off did better on a short kicking test, while 30 on and 10 off raised aerobic fitness more." + note (an experiment; 30 teenage taekwondo athletes over 8 weeks, not boxers; moderate) — source opened: A3-089 (VERIFIED EVIDENCE / moderate; RCT; 30 adolescent taekwondo; 8 weeks); q.py "taekwondo" (one copy) — OK
5. "When the efforts stop being high quality, the finisher stops; fewer efforts is the coach's call." — source opened: correction_path steps 1, 3; scale level A — OK

## level4\bag-rounds-session-focus.md  start 2026-12-15T15:33:52Z  end 2026-12-15T15:34:00Z
1. "Five 3-minute bag rounds, each a theme that carries the session's one focus, each kept to its own target, such as no two jabs in a row the same." — source opened: drl_6529e1 target_behavior; execution (KPI 1 "no two consecutive identical jabs") — OK
2. "*A KPI is the round's target: a simple check that its job got done.*" — source opened: execution (each theme's KPI listed) — OK (plain-English gloss, not a fact claim)
3. "The Library has nothing yet on how themed bag rounds carry into a fight; a research request is filed." — source opened: requests\bag-rounds-session-focus.csv row 1 — OK
4. "The block doubles as aerobic work." — source opened: purpose ("doubling as aerobic and buffering work") — OK
5. "In a lab test of a 3 × 2-minute light-contact bout against pads, about three quarters of the energy came from the aerobic system." + note (a lab test; 10 adult male amateur boxers; moderate) — source opened: A3-022 (VERIFIED EVIDENCE / moderate; 77% aerobic; n=10, male, 23.7 y; semicontact against pads); q.py found A5-002 copy, same grade — OK
6. "One cue for the block, and one correction per round." — source opened: execution ("One cue, and one correction per round, on that focus"); what_good_looks_like — OK
7. "If tiredness breaks the boxer's choices, drop to one theme for every round at a controlled pace." — source opened: correction_path steps 2, 4; scale level A — OK

## topics\13-high-intensity-intervals.md  start 2026-12-15T15:34:06Z  end 2026-12-15T15:34:35Z
Ledgers searched (interval, HIIT, VO2, aerobic, the page's claim ids): no conflict row, so nothing on this page has to be written as disputed.
1. "Across 20 studies, high-intensity interval training ... raised top aerobic fitness in trained combat-sport athletes more than the training it was compared with." + note (a review of many studies; trained adult combat-sport athletes, partly boxers; moderate) — source opened: A5-022 (VERIFIED EVIDENCE / moderate; 20 studies; adult; partly boxing); checked A3-087, A3-088 are different papers — OK
2. "In teenage taekwondo athletes, 8 weeks of 30 seconds hard and 10 seconds rest raised top oxygen use more than 20-second bursts or the comparison group did." + note (an experiment; 30 teenage taekwondo athletes; moderate) — source opened: A3-089 (VO2peak 4.72% vs 1.96% vs 0.47%) — OK
3. "The Library has nothing on this yet; a research request is filed." (Brain and nerves) — source opened: requests\13-high-intensity-intervals.csv row 1 — OK
4. "In a full-contact fight of three 3-minute rounds, heart rate passed 97% of its maximum by round 3, and about 73% of the energy was calculated, not measured, to come from the aerobic system." + note (a lab test; 10 highly trained adult male amateur boxers; moderate) — source opened: A5-001 (">97% in round 3"; "calculated energy provision was 73% aerobic"; limitation "calculated, not directly measured") — OK
5. "In a pad-based bout, the authors pointed to aerobic fitness as what lets a boxer keep a high work rate and refill the fast energy store between rounds." + note (a lab test; 10 adult male amateur boxers; moderate) — source opened: A5-002 (authors highlight aerobic capacity as prerequisite for high activity rate and inter-round phosphagen resynthesis); A3-022 same paper, same grade — OK
6. "In a practice Olympic bout, heart rate and oxygen use sat above a high cut-off point, measured for each boxer on a treadmill, for about 220 seconds of the 6 minutes of boxing." + note (a lab test; 10 highly trained boxers, 6 men and 4 women; moderate) — source opened: A3-024 (219.8 s above VT2; 3x2 min; treadmill-derived thresholds; age not stated, and the note rightly gives none) — OK
7. "Four weeks of 3-second all-out bag punching with 10-second rests, three times a week, improved punching and upper-body aerobic power more than the same rounds done easy." + note (an experiment; 18 experienced adult male amateur boxers; moderate) — source opened: A5-020 — OK
8. "In a second study, elite boxers who added the same kind of work to normal training raised their own upper-body peak power by about 17% from where they started." + note (an experiment; 16 elite adult male boxers; moderate) — source opened: A5-021 (within-group +16.7%, alongside conventional training) — OK
9. "Most studies here are of adults, mostly men; two are of young people." — source opened: the page's own notes [1]-[9] (adults in 1, 3, 4, 6, 7; age not given in 5; young people in 2 and 8; 9 is a search, not a study; sex where given is men except 5) — OK
10. "A school programme of boxing-based intervals for 12-year-olds, led by older pupils, was only tested for whether it could be run, not for whether it works." + note (an experiment without random groups; 21 pupils about 12 years old, 23 comparison pupils and 5 older pupil leaders at one school; weak) — source opened: B1-019 (VERIFIED EVIDENCE / low; non-randomised feasibility; feasibility only, not efficacy) — OK
11. "No boxing study was found that sets work and rest times for young people moving between training stations." + note (a documented search; boxing; not enough evidence yet) — source opened: B2-044 (INSUFFICIENT EVIDENCE) — OK
12. "The review mixed sports and interval plans, and what each study compared against varied." — source opened: A5-022 limitations — OK
13. "The two boxing training studies had 8 or 9 boxers per group, lasted 4 weeks and included only men." + note (experiments; adult male boxers; moderate) — source opened: A5-020 (9 per group, male), A5-021 (8 per group, male) — OK
14. Keep digging: "Effects of high-intensity interval training on aerobic and anaerobic capacity in olympic combat sports..." — source opened: full.py A5-022 (title and link match; MISRESOLVED) — OK
15. Keep digging: "Sport-Specific Repeated Sprint Training Improves Punching Ability..." — source opened: full.py A5-020 (title and link match; RESOLVED) — OK
16. Keep digging: "Effect of High-Intensity Interval Training With Varying Work-to-Rest Ratios..." — source opened: full.py A3-089 (title and link match; RESOLVED) — OK
17. Keep digging: "Metabolic and physiological demands of 3×3-min-round boxing fights..." — source opened: full.py A5-001 (title and link match; RESOLVED) — OK

## topics\08-reaction-anticipation-decisions.md  start 2026-12-15T15:34:49Z  end 2026-12-15T15:35:48Z
Ledgers searched (anticipation, reaction, perceptual, occlusion, decision, mental fatigue, the page's claim ids): no conflict row. The page itself reports the one study that disagrees (A8-060).
1. "Skilled fighters in combat sports read attacks and answer them faster and more accurately than non-experts do" + note (a review of many studies; combat-sport athletes of mixed ages, not only boxers; moderate) — source opened: A1-045 (VERIFIED EVIDENCE / moderate; 27 studies; mixed ages; partial boxing) — OK
2. "Reviews say it is still an open question whether training this skill away from real fighting carries into competition" + note (reviews of studies; athletes across sports; a reasoned conclusion, not tested directly) — source opened: A2-049 (STRONG EVIDENCE-SUPPORTED INFERENCE; two narrative/framework reviews) — OK
3. "Experts answered faster and more accurately and looked at fewer places for longer, but this shows what experts are like, not that training made them so" + note (a review of many studies; athletes across sports, mixed ages; strong) — source opened: A1-044 (VERIFIED EVIDENCE / high; limitation "EXPERT-NOVICE DIFFERENCE, NOT A TRAINING EFFECT"); q.py found one copy only — OK
4. "In a lab key-press task about punches, beginner boxers' automatic reactions looked like defending and experts' looked like countering; each group was tested once..." + note (a lab test; adult boxers and non-boxers; moderate) — source opened: A2-054 (cross-sectional; adult); A8-057 copy, same grade — OK
5. "In a screen task built to copy a feint, people answered a punch more slowly when it came on the same side as a signal just before it" + note (a lab test; 20 adult boxers, 20 adult non-boxers; moderate) — source opened: A2-055 — OK
6. "In seven boxers, the back-hand punch reacted more slowly after three rounds of sparring before the competition period than during it, though the two training periods differed..." + note (a comparison; 7 adult men; weak) — source opened: A8-029 (VERIFIED EVIDENCE / low); copies A3-032 (low) and A2-065 (low-moderate), so the weakest copy is used — OK
7. "A tired mind matters too: 45 minutes of a hard mental task made boxers worse at predicting attacks on video" + note (an experiment; adult expert and beginner boxers; moderate) — source opened: A2-067 — OK
8. "In karate, not boxing, 12 sessions of perceptual-motor training improved decisions, with the gain showing only at the last session; with 6 athletes per group, that may be chance" + note (an experiment; 18 skilled girls, average age about 16; weak) — source opened: A1-046 (VERIFIED EVIDENCE / low; "late-emerging effect or ... noise"); copies A2-051 (low-moderate) and A8-058 (low), so the weakest copy is used — OK
9. "In cricket, not boxing, video anticipation training joined with practising the movement improved anticipation" + note (an experiment; 12 batters, late teens and adults; moderate) — source opened: A2-050 — OK
10. "No boxing study of this is in the Library yet; a research request is filed." — source opened: requests\08 row 1; q.py reaction/anticipation search (no boxing anticipation or decision training trial found) — OK
11. "Most studies here tested adults, and half compared groups at one moment." — source opened: the page's own notes [1]-[10]; A1-045, A1-044, A2-054, A2-055, A8-060 (cross-sectional) — FIX: under the ruling, a "Who was studied" summary may sum up the populations in the page's notes and must match them exactly. "Most studies here tested adults" fits the notes (adults in 4, 5, 6, 7, 10; adults among others in 1, 3, 9). "half compared groups at one moment" is about study design, not population, and the notes do not show it: they call 4 and 5 "a lab test", and they call 6 "a comparison" although study 6 tested one group in two periods. It is true from the passages (5 of 10), but a reader cannot match it to the notes. Change to: "Most studies here tested adults."
12. "Apart from one small karate study of teenage girls, the Library has nothing yet on how reading and reacting develop in young people; a research request is filed." — source opened: q.py "reaction|anticipat|decision-making|perceptual"; A5-012 — FIX: the Library holds A5-012 (24 high-school boxers aged 12-18; punch reaction time improved over 8 weeks of plyometric or jump-rope training; VERIFIED EVIDENCE / low; no untrained group), so "nothing yet on how ... reacting develop[s] in young people" is false as written. Change to: "Apart from one small karate study of teenage girls, the Library has nothing yet on how reading attacks and making decisions develop in 12 to 17 year olds; a research request is filed." (Or keep "reacting" and add A5-012 as its own fact sentence with the note (an experiment without an untrained group; 24 boxers aged 12 to 18; weak).)
13. "The Library has nothing showing whether these adult findings hold for 12 to 17 year olds; a research request is filed." — source opened: requests\08 row 4 — OK
14. "Not every study agrees: in a kicking task, experienced martial artists were no better than non-athletes at predicting where a kick would land, perhaps because the task was easy" + note (a comparison; 76 adults, kicking not punching; moderate) — source opened: A8-060 (no expertise effect; limitation "may reflect task ease") — OK
15. Keep digging: "A comparison of perceptual anticipation in combat sports between experts and non-experts..." — source opened: full.py A1-045 (title and link match; RESOLVED) — OK
16. Keep digging: "What boxing-related stimuli reveal about response behaviour" — source opened: full.py A2-054 (title and link match; RESOLVED) — OK
17. Keep digging: "Effect of Implicit Perceptual-Motor Training on Decision-Making Skills..." — source opened: full.py A1-046 (title and link match; RESOLVED) — OK
18. Keep digging: "Perceptual‐cognitive skill training and its transfer to expert performance in the field..." — source opened: full.py A2-049 (title and link match; MISRESOLVED) — OK

## topics\06-how-a-punch-makes-force.md  start 2026-12-15T15:36:05Z  end 2026-12-15T15:36:53Z
Ledgers opened: CT-01 (external focus, OPEN, must be labelled contested) and CT-22 (punch rank order is method-dependent). The two ledger files hold the same rows for both.
1. "In top amateur boxers hitting a test dummy, heavier ones hit harder mainly because more of their body mass went into the punch, not because their hands moved faster." + note (a lab test; 7 adult male Olympic boxers; strong) — source opened: A2-002 (VERIFIED EVIDENCE / high; "primarily via higher effective mass, not higher hand speed"); q.py found one copy only — OK
2. "When a rear straight punch landed, about 95 parts in 100 of the hit came from the punching arm slowing down ... the test did not measure what the legs and trunk added first." + note (a lab test; 9 adult male expert college boxers; weak) — source opened: A1-064 (low) and A2-003 (moderate), same paper, so the weaker words are right; A2-003 gives the limit about legs and trunk — OK
3. "In one session, trained fighters punched about 4% faster and 5% harder when told to think about something outside the body ... the study did not check whether it lasted." + note (an experiment; 15 adult boxers and kickboxers; moderate) — source opened: A1-008 (acute only, no retention test) — OK
4. "Whether such cues help in general is disputed: a re-check of the wider research found much of the advantage may come from which studies got published." + note (a review of many studies; mixed groups; disputed) — source opened: A2-038 (CONTESTED PRACTICE); CT-01 — OK
5. "The legs play a part: how hard and fast boxers pushed on the floor rose and fell with punch output; but no study the Library found has measured what share comes from the legs..." + note (a summary of three studies; adult amateur boxers, mostly men; disputed) — source opened: A2-004 (CONTESTED PRACTICE; GRF and RFD covary with output; "no validated partition") — OK
6. "After a 9.5-minute leg workout, punch force dropped about 4% on average, most in the cross and left hook." + note (a lab test; 10 adult male amateur boxers; moderate) — source opened: A2-011 — OK
7. "Professional-level college boxers pressed harder through the front of the foot than amateur-level ones ... this does not show cause." + note (a comparison; 24 adult college boxers; moderate) — source opened: A2-008; A8-069 copy, same grade — OK
8. "Stronger, more explosive boxers tend to punch harder; that does not show strength training alone raises it." + note (a review plus a comparison; adult male elite and highly trained amateur boxers; moderate) — source opened: A2-013; A3-030 (same paper, src_1e9a92bf4787b14b, same grade) — FIX: the same review in the Library says upper-body maximal strength is NOT associated with punch force (A3-030), and the landmine level 4 page tells readers exactly that. "Stronger ... boxers tend to punch harder" with no qualifier says more than the review shows and clashes with the other page. Change to: "Boxers with stronger legs, and more explosive ones, tend to punch harder; that does not show strength training alone raises it."
9. "Elite boxers punched about twice as hard as novices, but that cannot show how a beginner gets there." + note (a comparison; 23 adult boxers at three levels; moderate) — source opened: A2-007 (4800 vs 2381 N; cross-sectional) — OK
10. "Boxers aged 12 to 18 doing 8 weeks of jumping drills or jump rope both threw faster jabs and pushed harder with the back leg; with no group that skipped the extra work, growing and normal boxing may explain part." + note (an experiment; 24 high-school boxers aged 12 to 18; weak) — source opened: A5-012 (VERIFIED EVIDENCE / low; limitation "No true (non-training) control group ... ongoing boxing training or maturation") — OK
11. "In adults, 4 weeks of weighted jumping drills did not change single-punch force but raised total output over 3- and 8-second bursts." + note (an experiment with no comparison group; 8 adult male amateur boxers; weak) — source opened: A5-013 — OK
12. "Almost all these studies tested small groups of adults, mostly men; only one reports results for boxers under 18 [10]." — source opened: the page's own notes [1]-[13] (adults in all but 4 (mixed groups) and 10 (12 to 18); groups of 7 to 24; men where sex is given) — OK
13. "Different lab machines give different numbers, so studies disagree on which punch is hardest." + note (two lab tests; adult male amateur boxers; moderate) — source opened: A2-005; CT-22 ("METHOD-DEPENDENT") — OK
14. "Three store-bought punch trackers did not closely match lab measures of force or speed." + note (a lab test; 20 adult men; strong) — source opened: A2-021 (VERIFIED EVIDENCE / high) — OK
15. "The Library has nothing on punch force mechanics in boxers under 18 or in women; a research request is filed." — source opened: requests\06; q.py "punch" filtered for youth and for women (PS-015/PS-016 hold women's punch data but have NO CHUNK and cannot be cited); A5-012 — FIX: this page's own sentence 10 reports how hard 12 to 18 year olds pushed with the back leg during the jab, and how fast the jab was (A5-012), so "nothing on punch force mechanics in boxers under 18" contradicts the page. The women half is correct for citable passages. Change to: "Apart from the one training study of 12 to 18 year olds above, the Library has nothing on how punch force is made in boxers under 18, and nothing on it in women; a research request is filed."
16. Keep digging: "Biomechanics of the head for Olympic boxer punches to the face" — source opened: full.py A2-002 (title and link match; RESOLVED) — OK
17. Keep digging: "Transfer of momentum from different arm segments..." — source opened: full.py A1-064 (title and link match; RESOLVED) — OK
18. Keep digging: "The Role of Lower Limb Kinetics in Boxing Punches..." — source opened: full.py A2-004 / A2-011 (title and link match; RESOLVED) — OK
19. Keep digging: "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: full.py A5-012 (title and link match; RESOLVED) — OK

## topics\05-balance-stance-footwork.md  start 2026-12-15T15:37:11Z  end 2026-12-15T15:37:31Z
Ledgers searched (stance, balance, footwork, asymmetry, agility, vestibular, prerequisite, strength training): only CT-24 (injury prediction) matched, and it does not bear on this page.
1. "More skilled boxers pushed harder through the front of the foot when punching ... the study cannot show one causes the other." + note (a comparison; 24 adult college boxers; moderate) — source opened: A2-008; A8-069 copy, same grade — OK
2. "Boxers who had trained for years spread their weight between their feet differently from people who do no sport; the study cannot tell whether boxing caused this..." + note (a comparison; 20 adult boxers, 20 adults who do no sport; moderate) — source opened: A2-016 (VERIFIED EVIDENCE / low-moderate, which the key turns into moderate; "long-term"; limit: training vs self-selection); one copy — OK
3. "When the inner-ear balance sense was tested with a small electric current, the leg muscles of boxing and muay thai fighters answered differently from non-fighters', and the study could not say why." + note (a lab test; adults; moderate) — source opened: A2-018 (low-moderate; adult; "cannot attribute to head impacts causally") — OK
4. "How the brain keeps balance while a boxer punches and moves: the Library has nothing on this yet; a research request is filed." — source opened: requests\05 row 1 — OK
5. "The feet's push into the floor rises and falls with punch force, but the saying that a set share of power "comes from the legs" has no measured number behind it..." + note (a review of a few studies; adult boxers, mostly men; disputed) — source opened: A2-004 (CONTESTED PRACTICE) — OK
6. "Across 20 studies, strength training improved balance, strength and power in combat sport athletes." + note (a review of many studies; 504 adults, mostly men; moderate) — source opened: A5-026 (moderate) and A2-094 (same paper, high), so the weaker copy is used — OK
7. "The energy cost of footwork: the Library has nothing on this yet; a research request is filed." — source opened: requests\05 row 2 — OK
8. "After 8 weeks of jumping drills or skipping rope, young boxers pushed harder off the back leg and jabbed faster; with no group that skipped the extra work..." + note (an experiment; 24 boxers aged 12 to 18; weak) — source opened: A5-012 — OK
9. "Beginners' stance improved over four weeks of a structured programme, with no comparison group reported and a scoring list with no reliability check reported." + note (a before-and-after study with no comparison group reported; beginner women at university; moderate) — source opened: A2-068 — OK
10. "A search found no study testing whether one boxing skill, such as stance, must be solid before the next is added." + note (a search of the research; boxers of all ages; not enough evidence yet) — source opened: A2-090 (INSUFFICIENT EVIDENCE) — OK
11. "Most studies here are on adults." — source opened: the page's own notes [1]-[9] (adults in 1, 2, 3, 4, 5, 7; 12 to 18 in 6; all ages in 8; children and teens in 9) — OK
12. "How agility develops in children and teens has been little studied, and studies define agility in different ways." + note (a review of many studies; children and teens in many sports; moderate) — source opened: A2-085 — OK
13. "Balance and stance in boxers aged 12 to 17: the Library has nothing on this yet; a research request is filed." — source opened: requests\05 row 3; A5-012 measured leg push and jab speed, not balance or stance — OK
14. "Nothing here is rated strong." — source opened: the grades of the page's notes [1]-[9] — OK
15. "Several studies are small and measured people once, which shows two things go together, not that one causes the other." — source opened: A2-008, A2-016, A2-018 (cross-sectional) — OK
16. Keep digging: "Wearable Sensor-Based Analysis of Punch Acceleration..." — source opened: full.py A2-008 (title and link match; RESOLVED) — OK
17. Keep digging: "Long-term effects of asymmetrical posture in boxing assessed by baropodometry" — source opened: full.py A2-016 (title and link match; RESOLVED) — OK
18. Keep digging: "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: full.py A5-012 (title and link match; RESOLVED) — OK
19. Keep digging: "Development and trainability of agility in youth: A systematic scoping review" — source opened: full.py A2-085 (title and link match; RESOLVED) — OK

## topics\01-skills-learned-and-kept.md  start 2026-12-15T15:37:45Z  end 2026-12-15T15:38:06Z
Ledgers opened: CT-02 (contextual interference, OPEN, directionally usable); CT-33 does not bear on this page.
1. "How well you do in practice today is a poor guide to how much you learned." + note (a review of many studies; many kinds of learners, ages not stated; strong) — source opened: A1-051 (VERIFIED EVIDENCE / high; integrative reviews; age N/A) — OK
2. "To know a skill was learned, check it again after a break and in a new situation, without the practice helpers." + note (a research rule drawn from many studies; no single group; a reasoned conclusion, not tested directly) — source opened: A1-052 (STRONG EVIDENCE-SUPPORTED INFERENCE) — OK
3. "In a lab key-press task about punches, expert boxers reacted like countering and beginners like defending; each group was tested once..." + note (a comparison; adult boxers, lab button task; moderate) — source opened: A2-054 (cross-sectional; adult; moderate) — OK
4. "Children with less working memory (the brain's short-term notepad) learned less when given five instructions before each practice block." + note (a comparison; children aged 8 to 10, basketball shooting; moderate) — source opened: A1-039 — OK
5. "The study compared only the children with the most and least working memory, which can make the difference look bigger." + note (same) — source opened: A1-039 limitations ("Extreme-groups design ... inflates apparent group differences") — OK
6. "The Library has nothing yet on what changes inside the brain and nerves as a new skill is learned and kept; a research request has been filed." — source opened: requests\01 row 1 — OK
7. "Fencers given six weeks of a special practice method aimed better than a comparison group, still four weeks later, with no grip-strength difference..." + note (an experiment; adult fencers; moderate) — source opened: A2-092 — OK
8. "The Library has nothing yet on how tired muscles change the learning of a skill; a research request is filed." — source opened: requests\01 row 2 — OK
9. "Beginners' stance and punches improved after four weeks of a structured boxing programme, measured with the study's own scoring list, with no reliability check reported." + note (a before-and-after study with no comparison group reported; beginner women at university; moderate) — source opened: A2-068 — OK
10. "Whether mixing up practice order helps skills last is disputed; two recent reviews disagree." + note (reviews of many studies; children to older adults; disputed) — source opened: A1-011 (CONTESTED PRACTICE); CT-02 — OK
11. "One found a medium benefit overall, mostly in lab studies, but almost none in real-world settings and too small to count in young people." + note (a review of many studies; young people to older adults; moderate) — source opened: A1-013 (moderate) and A2-031 (same paper, src_c9a9a3616bd67d7b, high), so the weaker copy is used — OK
12. "Studies usually re-check 1 day to 1 week later; the right gap for boxing is unknown." + note (a research rule ...; a reasoned conclusion, not tested directly) — source opened: A1-052 limitations — OK
13. "As the notes show, only two studies on this page tested children on their own (ages 8 to 10, and 12 and under), only two used boxing, both with adults, and none tested boxers under 18." — source opened: the page's own notes [1]-[11] (children alone in 4 and 10; boxing in 3 (adult boxers) and 6 (women at university); 9 is a search) — OK
14. "One search found no randomised trial of a boxing teaching method with a later re-check; that does not prove none exists." + note (a search of the research; boxers of all ages; not enough evidence yet) — source opened: A1-069 (INSUFFICIENT EVIDENCE; "not proof of absence") — OK
15. "Whether sleep helps children 12 and under learn movement skills is unsettled." + note (a review of many studies; children 12 and under; not enough evidence yet) — source opened: A1-059 (INSUFFICIENT EVIDENCE / low) — OK
16. "People differ a lot in how they learn movement skills, and today's measures predict this poorly." + note (a review of many studies; learners of mixed ages; moderate) — source opened: A1-054 — OK
17. Keep digging: "Learning Versus Performance" — source opened: full.py A1-052 (title and link match; RESOLVED) — OK
18. Keep digging: "What boxing-related stimuli reveal about response behaviour" — source opened: full.py A2-054 (title and link match; RESOLVED) — OK
19. Keep digging: "Short-Term Effects of a Structured Boxing Program..." — source opened: full.py A2-068 (title and link match; RESOLVED) — OK
20. Keep digging: "Working Memory Capacity Limits Motor Learning When Implementing Multiple Instructions." — source opened: full.py A1-039 (title and link match; RESOLVED) — OK

## Totals
Sentences opened: 164 (level 4: 71; topics: 93).
Per page: single-moving-pad 9/0; shadow-imagined-opponent 6/0; range-find-and-exit 7/0; pivot-after-the-1-2 7/0; landmine-punch-press 7/1; hip-and-ankle-preparation 8/0; evaluate-reset 8/0; conditioned-sparring-single-task 7/0; burst-finisher 5/0; bag-rounds-session-focus 7/0; topic 13 17/0; topic 08 18/2; topic 06 19/2; topic 05 19/0; topic 01 20/0.
Total FIX: 5 (landmine-punch-press #3; topic 08 #11 and #12; topic 06 #8 and #15).
CONFLICT: none.
