# Round 1, reader B

Order read: level4 Z to A, then topics 13 down to 01.
Timing note: I read the pages in batches and did not stamp each page separately. Every page below carries the same batch window: first page opened 2026-12-15T15:15:10Z, last source check 2026-12-15T15:18:33Z, file written 2026-12-15T15:19:30Z. The per-page start and end times are that window, not separate stamps.
Sources opened: full.py for every footnoted claim, plus A1-012 and A1-014 (the other side of CT-02); seed_drill_library.csv for every drill field, plus seed_drill_scale_levels.csv, seed_drill_stop_rules.csv and seed_drill_cues.csv (next/seed/drill-library) for the level A, B and C rows; both conflict ledgers (CT-01, CT-02, CT-22, CT-35, CT-36 read in full). The ev and ps ledgers do not name claim ids, so I matched them by topic.

## level4\single-moving-pad.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "The boxer lands clean lead-hand shots..." — source opened: target_behavior — OK
2. "The feet get to the pad's new spot..." — source opened: what_good_looks_like — OK
3. "The partner may do anything, so the boxer cannot know..." — source opened: execution ("partner may do anything"), purpose ("unpredictability") — OK
4. "The Library has nothing yet tying this drill..." — gap line — OK
5. "The drill takes skills the boxer already knows and adds surprise." — source opened: purpose — OK
6. "Whether mixing practice up unpredictably helps skills stick is disputed..." — source opened: A1-011; ledger CT-02 (OPEN) — OK
7. "If the lead hand reaches, the coach says "Jab, recover, see." once..." — source opened: correction_path steps 2 to 4; scale level A (circling only, slower) — OK

## level4\shadow-imagined-opponent.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Shadow boxing that answers one opponent problem..." — source opened: execution — OK
2. "No study in the Library tests this yet..." — gap line; field_provenance agrees ("no directly relevant research retrieved") — OK
3. "The boxer starts live work with a plan already built..." — source opened: transfer — OK
4. "Punches and feet answer the named problem; eyes on the imagined opponent..." — source opened: what_good_looks_like, what_bad_looks_like — OK
5. "A first round can start with one simple problem..." — source opened: scale level A; correction_path step 3; scale level B is_starting_point = True — FIX: level A is the easier version used when the drill breaks down, not where the drill starts (level B is the starting point). Change to: "If the drill is too hard, the easier version names one simple problem, and the coach calls it out again every 15 to 20 seconds *(coaching, not a study; from the drill's level A row and correction_path field)*."
6. "Level C, only if the coach decides: two or three problems, no reminders" — source opened: scale level C; exit_condition — FIX: "only if the coach decides" comes from exit_condition, which the note does not name. Change note to: *(coaching, not a study; from the drill's level C row and exit_condition field)*.

## level4\range-find-and-exit.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Using the jab to measure distance on a moving partner..." — source opened: purpose — OK
2. "No study in the Library tests this yet..." — gap line — OK
3. "In finals between elite adult women, pivoting or shifting back, then countering, went with winning..." — source opened: A8-005 — FIX: the sentence matches the passage, but this drill has no counter; the passage links winning to an exit *followed by a counter*, so under this heading it reads as support for the drill's exit alone. The passage's limit "may reflect what judges rewarded" is also missing. Change to: "In finals between elite adult women, pivoting or shifting back and then countering went with winning; a link, not a cause, and it may show what judges rewarded *(a study of fight video; 12 finals, elite adult women; moderate)* [1]. This drill trains the exit, not the counter *(coaching, not a study; from the drill's purpose field)*." Or drop the sentence and use the gap line.
4. "Exit by stepping out or angling off, never straight back down the jab's line" — source opened: execution, what_good_looks_like — OK
5. "Level C, only if the coach decides: the partner steps in after the jab" — source opened: scale level C; exit_condition — FIX: level C also has the coach calling the exit direction, and "only if the coach decides" comes from exit_condition, which is not named. Change to: "Level C, only if the coach decides: the partner steps in after the jab and the coach calls which way to exit *(coaching, not a study; from the drill's level C row and exit_condition field)*."

## level4\pivot-after-the-1-2.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "The pivot off the lead foot after the 1-2, finishing across the tape" — source opened: purpose — OK
2. "No study in the Library tests this teaching order..." — gap line — FIX: "this teaching order" is unclear to a 12-year-old; the drill has no order stated as the thing tested. Change to: "No study in the Library tests this drill; a research request is filed."
3. "In finals between elite adult women, pivoting or shifting back, then countering, went with winning..." — source opened: A8-005 — FIX: same fit problem as range-find: in the study the pivot came before a counter; in this drill the pivot comes after the boxer's own 1-2. Change as for range-find (add the judges limit and "This drill trains the pivot after an attack, not a counter"), or drop it and use the gap line.
4. "Pivot without a pause, finish where the partner's shoulder was, and wait for the pad cue" — source opened: what_good_looks_like — OK
5. "Level C, only if the coach decides: the coach calls which way to finish" — source opened: scale level C; exit_condition — FIX: "only if the coach decides" comes from exit_condition, which is not named. Change note to: *(coaching, not a study; from the drill's level C row and exit_condition field)*.

## level4\landmine-punch-press.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "The punch movement under load, turn kept in" — source opened: purpose — OK
2. "In adult boxers, strong, explosive legs went with harder punches; a link, not a cause" — source opened: A3-030 — FIX: the passage is a critical review, a narrative review, not a systematic review or meta-analysis, so "a review of many studies" overstates it. Change note to: *(a review of studies; adult boxers, mostly men; moderate)*.
3. "No study in the Library tests this press, or loaded punch work in young boxers..." — gap line — OK
4. "Drive from the rear foot and turn the hip" — source opened: execution — FIX: the field text is right, but it is a how-to cue, not "when it shows up in a fight", so under this heading it misleads. Move it under The strategy, and put the gap line under this heading: "The Library has nothing yet on how this press carries into a fight; a research request is filed."
5. "Light enough to stay fast; grinding reps mean lighten the load or stop" — source opened: correction_path; what_good_looks_like ("The load stays light enough for speed") — FIX: the first half comes from what_good_looks_like, which is not named. Change note to: *(coaching, not a study; from the drill's what_good_looks_like and correction_path fields)*.
6. "Level C is a separate coach decision" — source opened: exit_condition — OK

## level4\hip-and-ankle-preparation.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Ankle and hip range for the positions the stance and pivot need." — source opened: execution — OK
2. "Good work: the heel stays down until the pivot..." — source opened: what_good_looks_like — OK
3. "This range and control is what lets the stance hold..." — source opened: transfer — OK
4. "Five minutes of jogging and then seven minutes of moving warm-up exercises improved sprint, jump and agility." — source opened: A3-097 — OK
5. "The Library has nothing yet on hip and ankle range work..." — gap line — OK
6. "If reps get rushed or the knee caves in, slow down, hold the end position..." — source opened: corrections, correction_path, what_bad_looks_like — FIX: the triggers (rushed reps, knee caving in) come from what_bad_looks_like, which is not named; and in the corrections field a caving knee gets a hands-on knee cue, not "slow down". Change to: "If reps get rushed, slow down and hold the end position for a count; if the knee caves in, the coach cues the knee back over the toes; if needed, shrink the range and work one joint at a time. *(coaching, not a study; from the drill's what_bad_looks_like, corrections and correction_path fields)*"

## level4\evaluate-reset.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "The boxer looks back at the session's one focus..." — source opened: execution — FIX: in the execution field the coach and athlete look back together. Change to: "The coach and boxer look back at the session's one focus: ..."
2. "Then they return to stance, ready to start again." — source opened: execution — OK
3. "The drill ties this to the gym's core loop..." — source opened: purpose — OK
4. "The Library has nothing yet on how this carries into a fight..." — gap line — OK
5. "When the talk drifts off the one focus, close it with the reset." — source opened: correction_path step 1 — OK
6. "Young athletes remembered all of a coach's feedback only about one time in three..." — source opened: A8-035 (31.6% complete retention; number of ideas predictive) — OK
7. "At first the coach can lead the look-back." — source opened: correction_path step 4; scale level A; scale level B is_starting_point = true — FIX: level A is the easier version for when the drill breaks down, not the start (level B is the starting point). Change to: "If it is too hard, the coach leads the look-back and calls the reset *(coaching, not a study; from the drill's correction_path field)*."
8. "Later, the boxer gives it first and resets without a call." — source opened: scale level C; exit_condition — FIX: "Later" makes level C read as the next step, but exit_condition says level C "is not the next step after this count" and is a separate coach decision. Change to: "Level C, only if the coach decides: the boxer gives it first and resets without a call *(coaching, not a study; from the drill's level C row and exit_condition field)*."

## level4\conditioned-sparring-single-task.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "One named action against a defend-only partner" — source opened: execution — OK
2. "At one championship, winners landed a bigger share of punches than losers..." — source opened: A8-002 — OK
3. "One clean shot beats a busy attack" — source opened: transfer (the field itself cites A8-002) — FIX: the field turns the A8-002 link (one championship, adult men, partly what judges rewarded) into a flat rule, "beats", so the coaching sentence reads as a proven fact, stronger than the study beside it. Change to: "Aim for one clean shot over a busy attack *(coaching, not a study; from the drill's transfer field)*."
4. "Not a beginner drill: only with coach authorization, protective gear and the coach at the pair" — source opened: difficulty (intermediate), execution, requires_coach_authorization (True) — OK
5. "No checked round limit for under-18s exists" — source opened: B6-152 — FIX: the passage says none "was located"; "exists" is a stronger absence claim than the passage makes. Change to: "No checked round limit for under-18s was found *(a documented search; young boxers; not enough evidence yet)* [2]."
6. "Level C is a separate coach decision" — source opened: exit_condition — OK
7. "There the partner still only defends, but moves, changes angle and sometimes feints" — source opened: scale level C — OK

## level4\burst-finisher.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Short hard efforts with planned recovery: 8 rounds of 20 seconds hard..." — source opened: execution — OK
2. "The Library has nothing yet on how this finisher carries into a fight..." — gap line — OK
3. "Every effort stays hard and clean, and the recovery is used..." — source opened: what_good_looks_like — OK
4. "Teenage athletes doing 20 seconds on and 10 off did better on a short kicking test..." — source opened: A3-089 — OK
5. "When the efforts stop being high quality, the finisher stops..." — source opened: correction_path steps 1 and 3 — OK

## level4\bag-rounds-session-focus.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Five 3-minute bag rounds, each a theme..." — source opened: target_behavior, execution — OK
2. "A KPI is the round's target..." — gloss line; matches execution's use of KPI — OK
3. "The Library has nothing yet on how themed bag rounds carry into a fight..." — gap line — OK
4. "The block doubles as aerobic work." — source opened: purpose ("aerobic and buffering work") — OK
5. "In a lab test of a 3 × 2-minute light-contact bout against pads, about three quarters..." — source opened: A3-022 (77% aerobic) — OK
6. "One cue for the block, and one correction per round." — source opened: execution; what_good_looks_like ("one cue for the block") — OK (could also name what_good_looks_like)
7. "If tiredness breaks the boxer's choices, drop to one theme..." — source opened: correction_path step 2; scale level A — OK

## topics\13-high-intensity-intervals.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Across 20 studies, short very hard bursts with short rests raised top aerobic fitness..." — source opened: A5-022 — FIX: the passage says HIIT, and its limits say the work and rest times varied across studies; "with short rests" adds a detail the passage does not hold. Change to: "Across 20 studies, high-intensity interval training (hard bursts with rests between) raised top aerobic fitness in trained combat-sport athletes more than the training it was compared with."
2. "In teenage taekwondo athletes, 8 weeks of 30 seconds hard and 10 seconds rest..." — source opened: A3-089 — OK
3. "The Library has nothing on this yet..." (Brain and nerves) — gap line — OK
4. "In a full-contact fight of three 3-minute rounds, heart rate passed 97%..." — source opened: A5-001 — FIX: the passage's limits say the energy split was calculated, not measured. Change to: "...and about 73% of the energy was calculated to come from the aerobic system."
5. "In a pad-based bout, the authors pointed to aerobic fitness..." — source opened: A5-002 — OK (plain-words note: "the fast store" may need a few words, for example "the quick fuel used for hard bursts")
6. "In a practice Olympic bout, heart rate and oxygen use sat above the second breathing threshold..." — source opened: A3-024 — FIX: the study compared no groups (a simulated match measured against treadmill thresholds), so "a comparison" is the wrong kind; "second breathing threshold" also needs a plain gloss. Change note to: *(a lab test; 10 highly trained boxers, 6 men and 4 women; moderate)*, and gloss the threshold once, for example "(a point past which hard work cannot be kept up for long)".
7. "Four weeks of 3-second all-out bag punching with 10-second rests..." — source opened: A5-020 — OK
8. "A second group doing the same kind of work on top of normal training raised upper-body peak power by about 17%." — source opened: A5-021 — FIX: this is a different study, and the 16.7% is a before-and-after gain inside that group, not a gain over the comparison group; "A second group" reads as part of the first study. Change to: "In a second study, elite boxers who added the same kind of work to normal training raised their own upper-body peak power by about 17% from where they started."
9. "Almost every study here is of adults, mostly men." — summary of the page's sources — OK
10. "A school programme of boxing-based intervals for 12-year-olds... was shown only to be possible to run, not to work." — source opened: B1-019 — FIX: "not to work" can be read as "shown not to work"; the passage says it was a feasibility study only, with no test of whether it works. Change to: "...was only tested for whether it could be run, not for whether it works."
11. "No boxing study was found that sets the best work and rest times for young boxers." — source opened: B2-044 — FIX: the passage covers work and rest times for youth station rotation, not young boxers' training in general. Change to: "No boxing study was found that sets work and rest times for young people moving between training stations."
12. "The review mixed sports and interval plans..." — source opened: A5-022 limitations — OK
13. "The two boxing training studies had 8 or 9 boxers per group..." — source opened: A5-020, A5-021 — OK
14. Keep digging: "Effects of high-intensity interval training on aerobic and anaerobic capacity..." — source opened: A5-022 (title, link, MISRESOLVED) — OK
15. Keep digging: "Sport-Specific Repeated Sprint Training Improves Punching Ability..." — source opened: A5-020 (RESOLVED) — OK
16. Keep digging: "Effect of High-Intensity Interval Training With Varying Work-to-Rest Ratios..." — source opened: A3-089 (RESOLVED) — OK
17. Keep digging: "Metabolic and physiological demands of 3×3-min-round boxing fights..." — source opened: A5-001 (RESOLVED) — OK

## topics\08-reaction-anticipation-decisions.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "Skilled fighters in combat sports read attacks and answer them faster..." — source opened: A1-045 — OK
2. "Nobody has yet shown that training this skill away from real fighting carries into competition" — source opened: A2-049 — FIX: the passage says reviews call transfer to the field the key open problem; "Nobody has yet shown" is a universal absence claim the passage does not make. Change to: "Reviews say it is still an open question whether training this skill away from real fighting carries into competition."
3. "Experts answered faster and more accurately and looked at fewer places for longer..." — source opened: A1-044 (high, so strong) — OK
4. "Shown a punch picture, beginner boxers' automatic reactions looked like defending..." — source opened: A2-054 — OK
5. "People answered a punch more slowly when it came on the same side as a signal..., the way a feint works" — source opened: A2-055 — FIX: the passage describes a screen task built to copy feint-punch combinations, with results "consistent with" a feint effect; "the way a feint works" states the mechanism as fact and leaves out the screen limit. Change to: "In a screen task built to copy a feint, people answered a punch more slowly when it came on the same side as a signal just before it."
6. "In seven boxers, the back-hand punch reacted more slowly after three rounds of sparring..." — source opened: A2-065 (low-moderate, so moderate) — OK
7. "A tired mind matters too: 45 minutes of a hard mental task made boxers worse..." — source opened: A2-067 — OK
8. "In karate, not boxing, 12 sessions of video decision training improved decisions..." — source opened: A1-046 — FIX: the passage calls it "implicit perceptual-motor training"; that it was video training is not in the passage (only the tests were video-based and on-mat). Change to: "In karate, not boxing, 12 sessions of a perception-and-movement training programme improved decisions, with the gain showing only at the last session."
9. "In cricket, not boxing, video anticipation training joined with practising the movement..." — source opened: A2-050 — OK
10. "No boxing study of this is in the Library yet..." — gap line — OK
11. "Nearly every study here tested adults at one moment." — source opened: A1-046, A2-050, A2-065, A1-045, A1-044 — FIX: there is no source and it is not accurate: three studies on the page follow people over sessions or training periods (A1-046, A2-050, A2-065), and two include teenagers (A1-046 about 15; A2-050 late teens). Change to: "Most studies here tested adults, and most compared groups at one moment."
12. "How reading and reacting develop in young people is under-researched" — source opened: A2-085 — FIX: material. The passage is about agility (quick changes of direction) in youth, not about reading and reacting. Replace with the gap form: "How reading and reacting develop in young people: the Library has nothing on this yet; a research request is filed."
13. "None of the adult findings here has been shown to hold for 12 to 17 year olds." — no source; no note — FIX: this is a fact sentence (an absence claim) with no passage and no note. Change to the gap form: "The Library has nothing showing whether these adult findings hold for 12 to 17 year olds; a research request is filed."
14. "Not every study agrees: in a kicking task, experienced martial artists were no better..." — source opened: A8-060 — OK
15. Keep digging: "A comparison of perceptual anticipation in combat sports..." — source opened: A1-045 (RESOLVED) — OK
16. Keep digging: "What boxing-related stimuli reveal about response behaviour" — source opened: A2-054 (RESOLVED) — OK
17. Keep digging: "Effect of Implicit Perceptual-Motor Training on Decision-Making Skills..." — source opened: A1-046 (RESOLVED) — OK
18. Keep digging: "Perceptual-cognitive skill training and its transfer to expert performance..." — source opened: A2-049 (MISRESOLVED) — OK

## topics\06-how-a-punch-makes-force.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "In top amateur boxers hitting a test dummy, the heavier boxers hit harder mainly because more of their body mass went into the punch..." — source opened: A2-002 (high, so strong) — OK
2. "When a rear straight punch landed, about 95 parts in 100 of the hit came from the punching arm slowing down: upper arm, forearm, then fist and glove..." — source opened: A1-064, A2-003 — FIX: "upper arm, forearm, then fist and glove" reads as an order in time; the passage gives shares (40, 35 and 20). Change to: "...most from the upper arm, then the forearm, then the fist and glove; ..."
3. "In one session, trained fighters punched about 4% faster and 5% harder..." — source opened: A1-008 — OK
4. "Whether that kind of cue helps in general is disputed..." — source opened: A2-038; ledger CT-01 (OPEN) — OK
5. "The legs play a part: how hard and fast boxers pushed on the floor rose and fell with punch output." — source opened: A2-004 — OK
6. "But no study has measured what share comes from the legs..." — source opened: A2-004 — FIX: the passage limits this to "the boxing literature retrieved". Change to: "But no study found has measured what share comes from the legs, ..."
7. "After a 9.5-minute leg workout, punch force dropped about 4%..." — source opened: A2-011 — OK
8. "Professional-level college boxers pressed harder through the front of the foot..., and more pressure there went with faster punches" — source opened: A2-008 — FIX: the study measured punch acceleration, not punch speed. Change "faster punches" to "punches that picked up speed more quickly".
9. "Stronger, more explosive boxers tend to punch harder..." — source opened: A2-013 — OK
10. "Elite boxers punched about twice as hard as novices..." — source opened: A2-007 (4800 vs 2381 N) — OK
11. "Teen boxers doing 8 weeks of jumping drills or jump rope... with no group left out, growing and normal boxing may explain part of it." — source opened: A5-012 — FIX: plain words; "with no group left out" is unclear. Change to: "with no group that skipped the extra work, ..." (the wording topic 05 uses).
12. "In adults, 4 weeks of weighted jumping drills did not change single-punch force..." — source opened: A5-013 — OK
13. "Almost all of these studies tested small groups of adults, mostly men; only one reports results for boxers under 18 [10]." — source opened: all claims on the page — OK
14. "Different lab machines give different numbers, so studies do not agree on which punch is hardest." — source opened: A2-005; ledger CT-22 (no force ranking; the page ranks none) — OK
15. "Three store-bought punch trackers did not closely match lab measures..." — source opened: A2-021 (high, so strong) — OK
16. "The Library has nothing on how punch force mechanics differ in boxers under 18 or in women..." — gap line — OK
17. Keep digging: "Biomechanics of the head for Olympic boxer punches to the face" — source opened: A2-002 (RESOLVED) — OK
18. Keep digging: "Transfer of momentum from different arm segments..." — source opened: A1-064 (RESOLVED) — OK
19. Keep digging: "The Role of Lower Limb Kinetics in Boxing Punches..." — source opened: A2-004 (RESOLVED) — OK
20. Keep digging: "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: A5-012 (RESOLVED) — OK

## topics\05-balance-stance-footwork.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "More skilled boxers pushed harder through the front of the foot..., and harder pushes went with faster punches" — source opened: A2-008 — FIX: same as topic 06, item 8: the study measured acceleration, not speed. Change "faster punches" to "punches that picked up speed more quickly".
2. "Boxers who had trained for years spread their weight between their feet differently..." — source opened: A2-016 (low-moderate, so moderate) — FIX: "who had trained for years" reads as if training caused the difference; the passage's limit says the study cannot tell training from self-selection. Add: "; the study cannot show training caused the difference."
3. "When the inner-ear balance sense was tested with a small electric current..." — source opened: A2-018 — OK
4. "How the brain keeps balance while a boxer punches and moves: the Library has nothing..." — gap line — OK
5. "The feet's push into the floor rises and falls with punch force, but the saying..." — source opened: A2-004 — OK
6. "Across 20 studies, strength training improved balance, strength and power..." — source opened: A5-026 — OK
7. "The energy cost of footwork: the Library has nothing on this yet..." — gap line — OK
8. "After 8 weeks of jumping drills or skipping rope, young boxers pushed harder..." — source opened: A5-012 — OK
9. "Beginners' stance improved over four weeks of a structured programme, with no comparison group and an unchecked scoring list." — source opened: A2-068 — FIX: the kind is wrong. A single group measured before and after is not "an experiment" (the grade key keeps that for randomised or controlled trials), and topic 01 labels the same claim "a follow-up study". The passage also says no comparison group is reported in the abstract. Change to: "...with no comparison group reported and an unchecked scoring list. *(a before-and-after study with no comparison group; beginner women at university; moderate)*", and use the same kind on topic 01.
10. "No study has tested whether stance must be solid before the next skill is added." — source opened: A2-090 — FIX: the passage says no study "was identified", and it covers any one boxing skill before another, not stance alone. Change to: "No study was found that tests whether one boxing skill, such as stance, must be solid before the next is added."
11. "Almost every study here is on adults." — summary of the page's sources — OK
12. "How agility, meaning quick changes of direction, develops in children and teens has been little studied." — source opened: A2-085 — OK
13. "Balance and stance in boxers aged 12 to 17: the Library has nothing on this yet..." — gap line — OK
14. "Nothing here is rated strong." — the page's grades — OK
15. "Most studies are small and measured people once..." — summary of the page's sources — OK
16. Keep digging: "Wearable Sensor-Based Analysis of Punch Acceleration..." — source opened: A2-008 (RESOLVED) — OK
17. Keep digging: "Long-term effects of asymmetrical posture in boxing..." — source opened: A2-016 (RESOLVED) — OK
18. Keep digging: "A Comparison of Plyometric and Jump Rope Training Programs..." — source opened: A5-012 (RESOLVED) — OK
19. Keep digging: "Development and trainability of agility in youth..." — source opened: A2-085 (RESOLVED) — OK

## topics\01-skills-learned-and-kept.md  start 2026-12-15T15:15:10Z  end 2026-12-15T15:18:33Z
1. "How well you do in practice today is a poor guide to how much you learned." — source opened: A1-051 (high, so strong); ledger CT-02 adjudication agrees — OK
2. "To know a skill was learned, check it again after a break, without the practice helpers." — source opened: A1-052 — FIX: the passage requires both a delayed retention test and a transfer test; the sentence leaves out transfer. Change to: "To know a skill was learned, check it again after a break and in a new situation, without the practice helpers."
3. "Shown punch pictures, expert boxers reacted like countering..." — source opened: A2-054 — OK
4. "Children with less working memory... learned less when given five instructions..." — source opened: A1-039 — OK
5. "The Library has nothing yet on what changes inside the brain and nerves..." — gap line — OK
6. "Fencers who trained six weeks aimed better than a comparison group..." — source opened: A2-092 — OK
7. "The Library has nothing yet on how tired muscles change the learning..." — gap line — OK
8. "Beginner boxers' stance and punches improved after four weeks of structured training." — source opened: A2-068 — FIX: it leaves out the passage's main limit (a custom scoring list with no checked reliability), and the people studied were novice university students, not "boxers". Change to: "Beginners' stance and punches improved after four weeks of a structured boxing programme, scored with an unchecked scoring list. *(a before-and-after study with no comparison group; beginner women at university; moderate)*" (same kind as topic 05, item 9).
9. "Whether mixing up practice order helps skills last is disputed; two recent reviews disagree." — source opened: A1-011, A1-012, A1-014; ledger CT-02 (OPEN) — FIX (small): the note names one review, but the sentence rests on two that disagree. Change the kind to "reviews of many studies".
10. "One found the benefit almost vanished in real-world settings and was too small to count in young people." — source opened: A1-013 — FIX: this is the review that found a medium benefit overall (the side in favour); giving only its weak subgroups makes it read as the review against. Change to: "One found a medium benefit overall, but almost none in real-world settings and too small to count in young people."
11. "Studies usually re-check 1 day to 1 week later; the right gap for boxing is unknown." — source opened: A1-052 limitations — OK
12. "No trial of a boxing teaching method with a later re-check was found." — source opened: A1-069 — OK (the passage says randomised trial; "No randomised trial" would be more exact)
13. "Whether sleep helps children 12 and under learn movement skills is unsettled." — source opened: A1-059 — OK
14. "People differ a lot in how they learn movement skills, and today's measures predict this poorly." — source opened: A1-054 — OK
15. Keep digging: "Learning Versus Performance" — source opened: A1-052 (RESOLVED) — OK
16. Keep digging: "What boxing-related stimuli reveal about response behaviour" — source opened: A2-054 (RESOLVED) — OK
17. Keep digging: "Short-Term Effects of a Structured Boxing Program..." — source opened: A2-068 (RESOLVED) — OK
18. Keep digging: "Working Memory Capacity Limits Motor Learning..." — source opened: A1-039 (RESOLVED) — OK

## Page-level notes (not sentence FIXes)
- Word counts depend on whether the italic notes count. Without the notes and footnotes, every page is in range except conditioned-sparring-single-task (58 words, under 60). With the notes counted, bag-rounds (167), burst-finisher (153), evaluate-reset (191), hip-and-ankle (171), single-moving-pad (175) and topic 06 (529) are over their limit. The writer brief does not settle which reading applies.
- Topic 01 "Who was studied" holds only an absence line; it does not say who the page's studies tested (adults, children 8 to 10, fencers, university women).
- Checked on all 15 pages: no claim, source or drill ids in reader text, no he or she, no curly quotes.

## Totals
Sentences opened: 154 (level 4: 62; topics: 92). FIX: 42 (level 4: 16; topics: 26).
CONFLICT: none.
