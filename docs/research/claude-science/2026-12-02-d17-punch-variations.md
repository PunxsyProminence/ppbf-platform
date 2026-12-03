STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: D17 punch variations per skill family, what punch classifiers can tell apart, app names, and how "received punch" is defined
DATE: 2026-12-02
ASKED BY: Jason, via Backbone Overwatch 37

## 1. Answer

- The two governing-body manuals I could read (AIBA, USA Boxing) name 12 core variations: straight, hook or uppercut, with the lead or rear hand, to the head or body. They add steps, ranges and counters on top.
- The other named variations come from one USA Boxing manual page, a 1950 textbook or practitioner websites, and sources disagree on their names and families. These include double, power, up and flicker jabs, cross vs straight right, overhand, long, check and shovel hooks, and the bolo.
- Published classifiers separate the 6 hand × path punches in small adult lab, pad or shadow studies. Most report 90–99% on their own test sets, but 63–73% on mixed combinations or shadow sequences (INFERRED from the table in 3.4. The 63–73% figures are Hanada 2024, 63.07% on shadow sequences, and Nagel 2024, 73% on its test set with mixed combinations worse. Cizmic 2023, a kickboxing study, reports 89.55% technique and 75.97% target on new athletes, inside neither range. The 90–99% group includes Amerineni 2021's fused result, a mixed martial-arts sample, and Ovalle 2019, which is not boxing.). No peer-reviewed classifier I found separates head from body versions of a punch, or any named extra.
- The app already names most variations. Three sit in two families at once: body straights, body uppercuts and counters.
- On "received punch": USA Boxing counts only clean knuckle blows to the target area; head-impact research counts every contact, clean or blocked. The app already logs `punch_absorbed` ("Punches you took") with no definition, and the field starts at 0.

## 2. Recommendation (for Jason to decide)

**Recorded outcome (OD-2026-12-02-005, App Overwatch's calls):** A on D17-V1, A on D17-V2 (counter split as AIBA), and A on the received-punch question. None of the three went to Jason. D17-V2's body items follow the D17 map he approved (OD-2026-10-08-009 D17). The received-punch question was treated as a safety point under OD-2026-10-10-007 ruling 3.

**Question D17-V1 (official form).** How should punch variations attach to the approved six-family machine-learning map?
- **A (Recommended):** Keep the six families. Record each punch as *hand role + path* (the 6 existing `PUNCH_TYPES`) + *target zone* (head/torso, already in the ontology) + an optional coach-facing *variation name* (step, double, counter, long, check, shovel, overhand, …). For the machine-learning link, the torso target routes to Body Attack first; otherwise hand and path decide. Named variations stay labels for coaches, not machine-learning classes, until a study shows they can be told apart.
- **B:** Make every named variation its own machine-learning class now. Not recommended: no published classifier separates them, so labels would outrun what can be checked.
- **C:** Keep the approved map with no variation layer. Simplest; drops the vocabulary Jason asked for.

*Plain English:* keep the six families. Each punch is described by which hand, which path, head or body, and optionally a coaching name like "check hook". The computer only learns the parts research shows it can learn.

**Question D17-V2 (official form).** Which family owns the three variations the app currently places in two families?
- Body straights (lead/rear straight to body). **A (Recommended):** Body Attack, consistent with the approved "body target → Body Attack". **B:** Jab System / Rear-Hand System.
- Body uppercuts (currently "shared/held"). **A (Recommended):** Body Attack, same rule. **B:** Uppercut / Inside.
- Counters. AIBA separates a *counter*, a punch thrown into the opponent's punch, from a *counter attack*, a punch thrown after a defence. **A (Recommended):** a counter attack goes to Defense-to-Counter; a counter with no defensive action first goes to the family of the punch thrown (a counter jab goes to Jab). **B:** all counters go to Defense-to-Counter.

*Plain English:* a punch to the body counts as Body Attack. A punch thrown after you defend counts as Defense-to-Counter.

**Question OD-2026-10-03-006 follow-up (official form).** What should a "received punch" event record?
- **A (Recommended):** Record every punch contact the athlete receives. Use the contact words the puncher's event already uses (clean, glancing, guard, non-target, uncertain) and the existing zones (head, torso, glove, forearm, arm). Two counts then come from one record: all head contacts, for safety, and clean target hits, for performance (INFERRED from the contact vocabulary in ontology.ts, section 3.5).
- **B:** Count only scoring-quality blows (USA Boxing's five conditions). This undercounts head contact, because blocked and glancing head hits drop out.
- **C:** Keep one number per round, as the sparring log does now. Simple, but head cannot be told from body, or clean from blocked.

*Plain English:* log every punch that touches the athlete and how cleanly it landed. The app can then show both "how many shots to the head" and "how many clean shots landed".

## 3. Findings

Revised 2026-12-02 08:28 US Eastern after the research digest of 2026-12-02 (NEEDS FIXES): three unlabelled claims now carry labels; kickboxing and mixed martial-arts evidence carries transfer notes; and the review lines state recorded outcomes, not decisions. No fact changed. Revised again 2026-12-03 07:40 US Eastern after the 2026-12-03 digest: section 1's range note wrongly said the 63–73% range includes Cizmic (89.55% and 75.97%); it now names the studies behind each range.

**Backbone Overwatch 37 spot-check, 2026-12-02 01:32 US Eastern (OBSERVED unless marked):**
- Rule book (2026, Backbone `inputs/usa-boxing` copy): the §14.6 scoring-blow conditions ("connect cleanly with the target area"; "knuckle surface of the glove") and the foul "Pivot blows i.e., backhand" match.
- Mirror 5cde9d2c: sparring/page.tsx:106, :221, :546, :944 and formulas/registry.ts:200-208, :300-301 match the quoted text.
- Manoharan 2025 abstract (PubMed 40338954): 91.41 % and 91.91 % are recognition; 92.33 % and 94.56 % are classification. This matches the file's registry note on A8-008.
- Added by this review: the other two per-type counts, "attempted" and "landed", also start at 0 and are always sent as values (page.tsx:104-105, :544-545). The form's whole-session boxes send a blank as null (page.tsx:110-116), so the form already has a "blank" path these three counts do not use. The form also defaults the contact level to 1 and rounds to 6 (page.tsx:540, :542). Whether the server drops an untouched zero: not traced (UNVERIFIED). The design rule in pack file 02 says an unknown value never looks complete or zero.
- Not re-checked: the AIBA and GTF page citations, the classifier abstracts other than Manoharan, and the Le Flao preprint.

### 3.1 The core grid comes from the governing-body manuals
- AIBA divides each basic punch by arm and target. Straight punches go to the head or body with either arm; hooks and uppercuts each come in four types (lead/rear × head/body). Each variation has its own page, and teaching adds standing, forward-step, backward-step and side-step versions. Source: AIBA Coach Manual, PDF pp. 41–55. OBSERVED.
- The USA Boxing Grassroots Task Force (GTF) Training Manual v.01 repeats the AIBA punch pages almost word for word (GTF PDF pp. 39–53). For those items it is the same text, not a second independent source. OBSERVED (passages on AIBA pp. 41/46/51 vs GTF pp. 39/44/49 compared).
- GTF's own skill pages (PDF pp. 134–143) number Left Jab (1), Straight Right (2), Left Hook (3) and Right Uppercut (4), each with variation notes used below. OBSERVED.
- England Boxing: no public technique syllabus found. Its 2026 rulebook judges by "Number of quality blows on target area" and lists pivot blows as a foul. REPORTED (search excerpt of englandboxing.org rulebook).
- Evidence strength: coaching manuals are expert-consensus documents, not tested evidence. All are boxing-specific.

### 3.2 Variations by family
Family column = approved D17 map, with the body target routed to Body Attack. "App" column = existing names in the mirror (5cde9d2c, 2026-11-30, two days old, not stale). Paths are under `apps/web/`. Page numbers are PDF pages.

**Jab / lead straight → SKILL-02 Jab System**

| # | Variation (names) | Difference from base | Family | Sources | Label | Sources disagree? | App name (file:line) |
|---|---|---|---|---|---|---|---|
| 1 | Lead straight to head; jab; left jab (1) | Base punch | SKILL-02 | AIBA p42; GTF p137 | OBSERVED | Naming only: "jab" does not occur in the AIBA text searched | `src/server/pilot/calibration/ontology.ts:156` `lead_straight`; `seed-data/assessment-catalog/seed_scorecard_items.csv:18` "Jab mechanics"; `seed-data/training-tracks/seed_training_tracks.csv:60` "Jab" |
| 2 | Step jab (forward, back, side step) | Same punch landed with a step | SKILL-02 | AIBA p41; GTF p137 | OBSERVED | No | `seed-data/drill-library/seed_drill_scale_levels.csv:1346`; `seed_drill_library.csv:6667` |
| 3 | Lead straight to body; body jab | Knees bend, level drops, torso target | SKILL-10 (approved rule) | AIBA p44; GTF p42 (copy of AIBA) | OBSERVED | **Yes, family:** the app lists it under Body Attack and also as a Jab type | SKILL-10 territory `seed_training_tracks.csv:10`; "Body jab" in five-jabs table `:56`; drill "Jab Variation Set" `seed_drill_library.csv:605` |
| 4 | Double / triple jab | 2–3 jabs before the hand fully resets | SKILL-02 | Wikipedia "Jab"; boxingwiki.org; everythingfight blog | REPORTED (practitioner web; no governing-body source found) | **Yes:** two equal quick jabs vs a jab then a stronger jab | "Double and triple jab" `seed_drill_library.csv:4298` |
| 5 | Power jab | More body weight behind it | SKILL-02 | Wikipedia "Jab"; yellowpages.ca; fereliboxing.com | REPORTED | **Yes:** step forward vs pivot on the lead foot vs lean without a step; Wikipedia names a separate "pivot jab" | five-jabs "Power jab" `seed_training_tracks.csv:56` |
| 6 | Up-jab ("underhand jab") | Rises from a lower position, palm turning up | SKILL-02 | fereliboxing.com; clubbchimera.com | REPORTED, weak | Boundary with lead uppercut unclear (INFERRED) | five-jabs "Up-jab" `seed_training_tracks.csv:56` |
| 7 | Flicker jab | Loose, whipped from a low guard, low power | SKILL-02 | boxingwiki.org; everythingfight blog | REPORTED | **Naming:** the app's "Blinding/flicker jab" merges two names; no outside source found for "blinding jab" | `seed_training_tracks.csv:56`; `seed_drill_library.csv:6936` |
| 8 | Range-finder jab | Light jab used to measure distance | SKILL-02 | Wikipedia "Jab" (one source) | REPORTED | No | five-jabs "Range-finder" `seed_training_tracks.csv:56` |
| 9 | Counter jab; straight counter to head or body | Jab thrown into the opponent's starting punch | SKILL-02 or SKILL-06 (see D17-V2) | AIBA p133 ("Counter to the Head/Body": lead *or* rear straight as the opponent starts a lead straight) | OBSERVED | **Yes, family:** see 3.3 | "counter jab" `seed-data/workout-templates/seed_workout_template_items.csv:729`; SK-CTR-01 "Counter the Jab" sits in SKILL-03 `src/server/pilot/skillFamilies.ts:147`, `seed_drill_library.csv:985` |
| 10 | Slip, backstep, pivot and stiff jabs | Jab combined with a slip, step back or pivot, or pushed | SKILL-02 (+ defence or footwork) | catchthewhip.com; everythingfight blog | REPORTED, weak | Not checked | None found by name |

**Rear straight / cross → SKILL-03 Rear-Hand System**

| # | Variation | Difference | Family | Sources | Label | Disagree? | App |
|---|---|---|---|---|---|---|---|
| 11 | Rear straight to head; straight right (2); commonly "cross" | Base punch | SKILL-03 | AIBA p43; GTF p139 | OBSERVED | **Yes, naming:** GTF says the straight right is *not* the right cross; common usage treats cross = rear straight (Wikipedia "Cross"; CompuBox write-ups) | `ontology.ts:157` `rear_straight`; `seed_scorecard_items.csv:27` "Rear straight"; "Rear straight / cross" `seed_training_tracks.csv:60`; SK-CROSS-01 drills `seed_drill_library.csv:620`, `:635` |
| 12 | Right cross (true cross) | Rear hand travels across the target | SKILL-03 | GTF p139 (called an advanced skill); Wikipedia "Cross" | OBSERVED (GTF) | As row 11 | Merged into "Rear straight / cross" `:60` |
| 13 | Overhand (overhand right) | Elbow bent below 180° and rotating from the shoulder; loops over the guard | SKILL-03 by hand, *or* Hooks by GTF's own rule that a rotational punch (a joint locked) is hook-type | GTF p139; Wikipedia "Punch (combat)" ("semi-circular and vertical", rear hand) | OBSERVED (GTF); REPORTED (Wikipedia) | **Yes, family** | "Overhand" section, "optional tactical punch, not a core base punch" (Jason D-OQ142) `seed_training_tracks.csv:60`; not in `PUNCH_TYPES`, so it can only be labelled `other_punch` |
| 14 | Rear straight to body | Level change, rear straight to the torso | SKILL-10 (approved rule) | AIBA p45; GTF p43 (copy) | OBSERVED | **Yes, family:** the app lists "body rear hand" under SKILL-03 *and* "rear straight to body" under SKILL-10 | `seed_training_tracks.csv:10` (both) |
| 15 | Rear straight at short/medium/long range; with steps | Range or step changes, same path | SKILL-03 | GTF p139 (ranges); AIBA p41 (steps) | OBSERVED | No | None by name |
| 16 | Corkscrew punch | Straight that finishes with a wrist turn at a hook-like angle | SKILL-03? | Wikipedia "Cross" (one source); Dempsey 1950 uses "corkscrew hook" | REPORTED, weak | **Yes:** straight vs hook | None found |

**Hooks → SKILL-04 Hook System**

| # | Variation | Difference | Family | Sources | Label | Disagree? | App |
|---|---|---|---|---|---|---|---|
| 17 | Lead hook to head; left hook (3) | Base punch: elbow about 90°, swung, not extended | SKILL-04 | AIBA p47; GTF p140 | OBSERVED | No | `ontology.ts:158` `lead_hook`; "Hook Arc on the Bag" `seed_drill_library.csv:650`; `seed_scorecard_items.csv:28` |
| 18 | Rear hook to head | Same path, rear arm | SKILL-04 | AIBA p48; GTF p46 (copy) | OBSERVED | No | `ontology.ts:159` `rear_hook`; "Rear Hook Placement" `seed_drill_library.csv:680`; `seed_scorecard_items.csv:24` |
| 19 | Lead hook to body | Knees bend until the shoulder is level with the target | SKILL-10 | AIBA p49; GTF p47 | OBSERVED | No; the app agrees ("lead body hook" in SKILL-10; SKILL-04 is head hooks only) | `seed_training_tracks.csv:10` |
| 20 | Rear hook to body | As row 19, rear arm | SKILL-10 | AIBA p50; GTF p48 | OBSERVED | No ("limited rear body hook") | `seed_training_tracks.csv:10` |
| 21 | Long hook | Elbow about 135°, palm away; used around a reaching guard, "not a power shot" | SKILL-04 | GTF p140 (one source) | OBSERVED, single source | None found | None by name |
| 22 | Short (inside) hook vs outside hook | Tight elbow inside the opponent's arms vs wider | SKILL-04 | Dempsey 1950 (search excerpt) | REPORTED | Overlaps shovel hook | "Short hook, usable finish" cue cited at `seed_drill_library.csv:4806` |
| 23 | Palm-down (amateur) vs palm-in (pro-style) hook | Knuckle orientation; GTF warns referees may call palm-in hooks slapping | SKILL-04 | GTF p140; Wikipedia "Hook" | OBSERVED (GTF) | No | None |
| 24 | Check hook | Lead hook thrown while pivoting off a charging opponent's line | SKILL-04, also a counter (SKILL-06) and footwork (SKILL-07) | Wikipedia "Check hook"; groundedmma.com; satorifightclub.com (citing BoxRec) | REPORTED (no governing-body source found) | **Yes, family.** Not the illegal "pivot blow": the USA Boxing 2026 rulebook foul list gives "Pivot blows i.e., backhand" (p23, OBSERVED) | SKILL-04 note "check-hook … held" `seed_training_tracks.csv:10`; level "Check hook against a pressure cue" `seed_drill_scale_levels.csv:1369` on drill "Hook-Pivot-Recover" `seed_drill_library.csv:6366` |
| 25 | Shovel hook ("upper-hook") | Short punch on a 45° diagonal between hook and uppercut, elbow tucked, often to the liver | SKILL-04 or SKILL-05; body target → SKILL-10 | Dempsey 1950 (separates "shovel hooks" from uppercuts; search excerpt); Wikipedia "Hook", "Shovel hook" | REPORTED | **Yes, family** | None found |
| 26 | Bolo punch | Wide circular wind-up | Unclear | Wikipedia "Bolo punch" (hook + uppercut motion); groundedmma.com (looping uppercut); boxingwiki.org (decoy for the other hand) | REPORTED, weak | **Yes:** hook vs uppercut vs feint (SKILL-09) | None found |

**Uppercuts → SKILL-05 Uppercut / Inside**

| # | Variation | Difference | Family | Sources | Label | Disagree? | App |
|---|---|---|---|---|---|---|---|
| 27 | Lead uppercut to head | Base punch: knees load, fist rises | SKILL-05 | AIBA p52; GTF p50 | OBSERVED | No | `ontology.ts:160`; `seed_scorecard_items.csv:2`; SKILL-05 "lead uppercut head" `seed_training_tracks.csv:10` |
| 28 | Rear uppercut to head; GTF "Right Uppercut (4)" | Rear hand | SKILL-05 | AIBA p53; GTF p142 | OBSERVED | **Numbering:** GTF numbers the right uppercut 4; common six-number systems use 4 = rear hook, 6 = rear uppercut (FightCamp blog) | `ontology.ts:161`; "Uppercut in the Pocket" `seed_drill_library.csv:695` |
| 29 | Lead uppercut to body | Knees bend, upper body rotates to the lead side | SKILL-10 (approved rule) | AIBA p54; GTF p52 | OBSERVED | **Yes:** the app has the body uppercut "shared/held with SKILL-10", but SKILL-10's territory does not list it | `seed_training_tracks.csv:10` (SKILL-05 note) |
| 30 | Rear uppercut to body | Rotates to the rear side | SKILL-10 | AIBA p55; GTF p53 | OBSERVED | As row 29 | As row 29 |

**Body punches → SKILL-10 Body Attack.** AIBA gives every basic punch a body version: rows 3, 14, 19, 20, 29 and 30 (OBSERVED, AIBA pp. 44–55). USA Boxing's judges' guidance says a body blow "should count more than a simple jab". REPORTED (search excerpt, USA Boxing 10-point-must criteria document). The app already owns "body-to-head return gate" in SKILL-10 (`seed_training_tracks.csv:10`).

**Defence-to-counter → SKILL-06 Defense-to-Counter**

| # | Variation | Difference | Sources | Label | Disagree? | App |
|---|---|---|---|---|---|---|
| 31 | Counter (to head / to body) | Punch thrown as the opponent starts, head moving off line, with no separate defence | AIBA p133 | OBSERVED | **Yes, family:** see 3.3 | SK-CTR-01 "Counter the Jab" (SKILL-03) `seed_drill_library.csv:985` |
| 32 | Counter attack | "Responsive action after performing defense move" | AIBA pp. 56, 133 | OBSERVED | No | "Defence Into Counter" `seed_drill_library.csv:865`; "Counter From Defence" `:1000` |
| 33 | By defence type: catch/block-and-return; parry-and-return; slip-counter; roll-counter; pull-counter; step-back or side-step counter | Each defence followed by a return | AIBA p134 (hand/arm/shoulder, body and leg defences) and pp. 57–67; GTF pp. 55–63 | OBSERVED | **Yes, naming:** AIBA "ducking to the lead/rear side" is GTF "DUCKING (Slipping)" (pp. 60–61); AIBA "rotation" is GTF "ROTATION (Roll)" (p63); AIBA calls the pull "swaying back" (p66) | SKILL-06 "catch, slip, roll, pull, block-counter" `seed_training_tracks.csv:10`; "Catch and Return" `:785`; "Parry Redirect" `:800`; "Slip the Line" `:815`; "Roll Under" `:820`; "Block and Cover" `:835`; "Distance Defence" `:850`; "Pull counter" (no skill code) `:6161`; `DEFENSE_TYPES` `ontology.ts:264-278` |
| 34 | Check hook | See row 24 | — | REPORTED | — | — |

### 3.3 Where sources disagree (shown, not reconciled)
1. **Straight right vs cross.** GTF (p139) treats the cross and the overhand as different, advanced punches. Wikipedia and CompuBox write-ups use "cross" for any rear straight. The app merges them as "Rear straight / cross".
2. **Overhand family.** By hand it is Rear-Hand. GTF's own definition (a punch with a locked joint is rotational, which is the straight-vs-hook difference) would put it with hooks.
3. **Body variations owned twice in the app.** Body straights appear in SKILL-03 *and* SKILL-10, and the body jab also appears in SKILL-02. Body uppercuts are "shared/held". All at `seed_training_tracks.csv:10` and `:56`.
4. **Counter vs counter attack.** AIBA (p133) separates the two. The app puts "Counter the Jab" in Rear-Hand (SKILL-03) and "Counter From Defence" in Defense-to-Counter (SKILL-06), close to AIBA's split. The approved map's "defence → Defense-to-Counter" does not say where a counter with no defence goes.
5. **Defence names.** AIBA says ducking, rotation and swaying back; USA Boxing GTF and the app say slip, roll and pull. The app's labelling list has both `slip` and `duck` (`ontology.ts:267,269`). Annotators trained on AIBA wording could disagree here (INFERRED).
6. **Shovel, bolo and corkscrew** each sit between hook and uppercut (or straight and hook), and sources split.
7. **Punch numbers.** GTF numbers the right uppercut 4; common six-number systems number the rear hook 4.
8. **Jab variants** (power, double): practitioner definitions conflict (rows 4–5).

### 3.4 What published punch classifiers could tell apart
Evidence strength: all are small, mostly adult, lab, pad or shadow studies. Several report accuracy on data from the same people the model trained on (e.g., Worsey's single athlete; Amerineni's subject-specific models); Cizmic is the clearest test on new athletes (INFERRED from the designs in the table; Cizmic is kickboxing, not boxing). None tests youth sparring. Accuracies cannot be compared across studies because classes, sensors and validation differ.

| Study | Design and population | Sensor / video | Classes treated as separate | Reported result | Boxing-specific? | Label |
|---|---|---|---|---|---|---|
| Kasiri-Bidhendi 2015 (ICIP) | Shadow boxing; 8 elite boxers, Australian Institute of Sport; sex not stated in abstract | Overhead depth camera | Straight, hook, uppercut × lead/rear (6) | 96% (hierarchical SVM) | Yes | OBSERVED (abstract); class list REPORTED (citing papers) |
| Kasiri-Bidhendi 2017 (CVIU) | Same group, fine-grained version | Depth | Same 6 | 97.3% per a citing paper; full text closed | Yes | REPORTED |
| Worsey 2020 (IoT) | Pad work; model trained on one athlete (250 punches) | Wrist IMUs (± upper back) | Left jab, right cross, left hook, left uppercut, right uppercut (no rear hook) | Best 0.96 (SVM, wrists) / 0.98 (neural net, wrists + back) | Yes | OBSERVED (abstract); class list REPORTED (publisher page excerpt) |
| Amerineni 2021 (Sensors) | 15 martial artists of varying experience; sex not given in the text read | Wrist IMU | 18 = 6 punches (R cross/hook/uppercut, L jab/hook/uppercut) × shadow / heavy bag / pads | Best single-axis 65.1%; fusion about 95%+ in the non-beginner third | Boxing punches; mixed martial-arts sample | OBSERVED |
| Omcirk 2021 (Sensors) | 21 healthy men (10 trained, 11 untrained); shadow combinations; video reference | 3 commercial trackers (Corner, Everlast, Hykso) | Lead/rear straight, hook, uppercut (6) | Straights recognised better than hooks or uppercuts (p<0.001); trained better than untrained (p=0.007); later punches in a combination recognised worse | Punch set boxing; trained group from boxing, MMA and kickboxing | OBSERVED |
| Manoharan 2025 (PLoS One) | 5 elite orthodox boxers (3 men, 2 women), 20–25 y | Wrist IMU + video | No punch; jab, hook, uppercut to the head, lead and rear | 91.41% / 91.91% rear/lead recognition; 92.33% / 94.56% classification, using 15% of usual labels | Yes | OBSERVED |
| Wagner 2019 (ASYU) | 8 athletes, >7,600 punches | Smartwatch accelerometer | Frontal (straight) punch, hook, uppercut, no action; which hand | 98.68% type; 90.80% hand | Yes (level and sex not in abstract) | OBSERVED (abstract) |
| Cizmic 2023 (Appl Sci) | Kickboxing club and national-team athletes, mixed sex and age; independent test 8 athletes, 1,951 punches | Glove IMU + force sensor | Straight (jab and cross merged), hook, uppercut, backfist, ridge hand; valid vs invalid target | 89.55% technique; 75.97% target (independent group); hook F1 0.82, lowest of the punches | **No** (kickboxing) | OBSERVED |
| Hanada 2024 (CRC chapter) | 10 men aged 21–25 (3 with martial-arts experience); shadow | Right-wrist IMU | Step forward, step back, jab, cross | 63.07% | Partly | OBSERVED (abstract) |
| Nagel 2024 (AIIoT) | Not stated | Glove IMU | Jab, hook | 99.9% train, 73% test; mixed combinations worse | Yes | OBSERVED (abstract) |
| Jayakumar 2024 (Proc IMechE P) | Not stated | Multiple IMUs | 6 punches (not named in abstract); reports jab vs hook confusion in earlier systems | 99% accuracy, F1 87% | Yes | OBSERVED (abstract) |
| Baghel 2024 (CVCI) | YouTube video | RGB pose | 14 punch types (not listed in abstract) | 99% (KNN, 10-fold) | Yes | OBSERVED (abstract) |
| Huang 2025 (Sensors) | Participants not detailed in abstract | Skin-strain "Motion Tape" | Jab, hook, with and without bag | No figure in abstract | Yes | OBSERVED (abstract) |
| Stefański 2024 (Entropy) | Olympic-boxing video | Single static camera | Punch vs no-punch frames (detection only) | 95% balanced accuracy; F1 49% on punch frames | Yes | OBSERVED (abstract) |
| Stefański et al. 2026 dataset (Zenodo; not peer-reviewed) | 22 league bouts, schoolboy/junior/youth (minors), Poland 2021 | 4 cameras | Punch to head L/R, punch to torso L/R, block L/R, missed punch L/R | Benchmark of 6 detectors; results not read | Yes | OBSERVED (dataset record) |
| Watanabe & Kameda 2024 (icSPORTS) | Simulated 3-D graphics bouts | Skeleton from video | Punch type + hit / no-hit | No figure in abstract | Synthetic data | OBSERVED (abstract) |
| Sepanosian 2024 (UbiComp) | 1 hobbyist boxer | Earbud IMU | Left/right slips, rolls, pull-backs | 99% test, 96% real-world | Yes, n = 1 | OBSERVED (abstract) |
| Ovalle 2019 | Bare-hand martial-arts pilot, 600 punches | Wristband IMU ± audio | 5 punch types (not listed) | 94.4% | **No** | OBSERVED (abstract) |

What this supports (INFERRED from the table):
- **Told apart:** lead vs rear and straight vs hook vs uppercut (Kasiri, Omcirk, Amerineni, Manoharan, Wagner). Straights are easiest; hooks and uppercuts are confused more (Omcirk; Cizmic). Transfer note: Cizmic is kickboxing; Amerineni's sample is mixed martial artists; Omcirk's trained group mixes boxing, MMA and kickboxing. Their punch sets are boxing punches, but not all athletes are boxers (INFERRED).
- **Context:** shadow vs bag vs pads (Amerineni).
- **Head vs torso version of the same punch:** no peer-reviewed sensor or video classifier found; only the unreviewed Stefański dataset labels it. No evidence found; provisional.
- **Named extras** (double, power, up or flicker jab; cross vs straight right; overhand; long, check or shovel hook; bolo): no evidence found of any classifier treating them as classes.
- **Defensive moves:** one single-subject study (Sepanosian). This is new, weak evidence against registry A8-078.
- **Youth:** no classifier validated on youth athletes found.
- Biomechanics studies also treat these as separate punches: Dinu & Louis 2020 (cross, hook, uppercut; 15 elite vs 8 junior; 17-IMU suit); Kacprzak 2026 (jab, cross, lead hook, rear hook; 30 trained men; stance effects differ by punch); Gatt 2021 (jab vs hook wrist angles; 29 elite); Menzel & Potthast 2021 (four punches; 31 athletes). OBSERVED (abstracts).

### 3.5 Existing app names (mirror, read-only)

| What | Where |
|---|---|
| Family names (SKILL-01…12) | `src/server/pilot/skillFamilies.ts:54-65` |
| Punch-family codes (SK-JAB, SK-CROSS, SK-HOOK, SK-UPPER, SK-BODY, SK-DEF, SK-CTR) | `skillFamilies.ts:146-177` |
| Labelling `PUNCH_TYPES` (lead/rear × straight/hook/uppercut, `other_punch`, `unclassifiable_punch`) | `src/server/pilot/calibration/ontology.ts:155-164` |
| `TARGET_ZONES` head/torso/unknown; `CONTACT_RESULTS`; `CONTACT_ZONES` | `ontology.ts:213`, `:223-230`, `:242-251` |
| `DEFENSE_TYPES` (block, parry, slip, roll_weave, duck, pull_back, step_back, lateral_step, pivot, smother, clinch_defense …) | `ontology.ts:264-278` |
| "Received-punch event" noted as later work (OD-2026-10-03-006) | `ontology.ts:195`, `:605-610`; `src/server/pilot/captureSessions.ts:58` |
| Family territories naming variations | `seed-data/training-tracks/seed_training_tracks.csv:10` |
| Five jabs (range-finder, power, up, body, blinding/flicker) | `seed_training_tracks.csv:56`; `seed-data/pathway-catalog/seed_pathway_stage_defaults.csv:1467` |
| Punch Mechanics Manual sections (Jab … Overhand, Touch/scoring, Power, Counter punches) | `seed_training_tracks.csv:60` |
| Drill names per code | `seed-data/drill-library/seed_drill_library.csv:545-1020` (rows listed in 3.2) |

Not found by name in app files under seed-data or src (research-copy CSVs excluded): shovel hook, bolo, corkscrew, long hook, slip/backstep/pivot/stiff jab.

### 3.6 Part 2 — how "landed" and "received" are defined

| Source | Definition | Target zones | Label |
|---|---|---|---|
| USA Boxing National Rule Book, eff. 1 Jan 2026, §14.6 (PDF pp. 19–20) | Scoring blow must meet all five: connects cleanly with the target area; weight of body or shoulder behind it; knuckle surface of the glove; no rule broken; judge has a clear view | §14.7: front and sides of head (face, temples, front of ears to jaw, nose, chin/lower jaw) and torso (collarbone to beltline, ribs to armpits, abdomen above belt); not back of head, neck, throat, spine, lower back or below belt | OBSERVED |
| USA Boxing "Guide to a Successful Sanction" | Target area "front of the body, from the navel to the top of the forehead (not including arms)" | **Conflicts** with the rulebook (navel vs beltline) | REPORTED (search excerpt) |
| Dunn 2017 (PLoS One), Table 1; 26 elite men, national championship | Hit = punch on the target area; **Miss = contact with the opponent outside the target area**; Air = no contact | Target area | OBSERVED |
| Martusciello 2025 (JFMK); 12 IBA women's world finals | Landed = head and/or body punches hitting the target areas the rules permit; Offensive Effectiveness Ratio = landed ÷ thrown | Head, body | OBSERVED |
| Chen 2026 (PLoS One); 108 international elite bouts | Accuracy = landed ÷ thrown; "landed" not operationally defined in the text read; successful counterattack = valid scoring action right after the opponent's attack, before the exchange resets | — | OBSERVED |
| Le Flao 2023/2024 (Ann Biomed Eng; preprint version read); 7 amateur boxers (4 women, 3 men), 115 sparring rounds | **Receiver-side coding:** every contact coded whatever its size — definite and probable head impact, body impact, probable body impact, prolonged contact ("framing"), clinch, artefact. Direct impact = knuckle part, unobstructed; indirect = partly or fully blocked, deflected or glancing | 16 head areas; body | OBSERVED |
| CompuBox (pro boxing) | Two ringside operators, one per fighter; jab vs "power punch" × thrown / landed; jab = lead-hand straight; later a head vs body split | Head, body | REPORTED (Wikipedia, BoxRec wiki, boxingscene). **Sources conflict:** "everything that isn't a jab" vs "evident intent to cause damage" (boxbetuk.com) |
| App, existing | Assessment protocol: Punches landed = "Clean contact on target"; blocked/parried = contact but defended; air punches; head vs body landed counted separately; "Defensive actions faced" (`seed-data/assessment-catalog/seed_assessment_protocols.csv:36`). Sparring log: `punch_absorbed` labelled "Punches taken" / "Punches you took" (`app/athlete/dashboard/sparring/page.tsx:221`, `:944`), with no definition on screen. The field starts at 0 (`:546`) and is sent as the `punch_absorbed` value (`:106`). Whether an untouched field is filtered out later was not traced (UNVERIFIED); if it is not, a skipped answer would be stored as zero. Feeds MVP-04 Connect Differential = landed − absorbed (`src/server/pilot/formulas/registry.ts:200-208`) and counts as contact (`contactClearanceGate.ts:32-36`). BF-02 Counterpunch Performance and BF-03 Defensive Avoidance are blocked for lack of "validated absorbed-punch observations" (`registry.ts:300-301`) | — | OBSERVED |

What this means (INFERRED): research uses two different "received" counts. One is *scoring-quality* (USA Boxing; Martusciello). The other is *any contact* (Le Flao, built for head-impact exposure). The app's labelling vocabulary already has the contact words needed for both on the puncher's own event. A receiver-side event can reuse them, so one record yields both counts. The word "miss" also needs care when research counts are compared: in Dunn 2017 it means contact *outside* the target area, which the app would record as `non_target_contact`, not `no_contact`.

### 3.7 Redundancy check (registry, 1,193 claims, 2026-08-07)
- **Already covered:** A8-008 (Manoharan classifier); A8-046 (machine-learning movement-recognition review); A8-078 (no verified defence detector); A2-021 (commercial tracker *force* validity, a different Omcirk paper); A2-006, A2-009, A8-007 (lead vs rear straight; punch phases); A2-057–A2-064, A8-001–A8-006, A8-076, A1-060, A3-018–A3-021 (notational counts); A2-077, A3-034, A8-014 (Le Flao sensor counts); A6-025 (USA Boxing 10-point-must, 2021 rulebook); A8-071 (retired app sparring-log design with jab/cross/hook/uppercut/body/other counts).
- **New here:** named variations from the AIBA and USA Boxing manuals; the finding that GTF copies AIBA; naming and family conflicts; 17 classifier records not in the registry (Kasiri ×2, Worsey, Amerineni, Omcirk 2021, Cizmic, Wagner, Hanada, Nagel, Jayakumar, Baghel, Huang, Stefański ×2, Watanabe, Sepanosian, Ovalle); biomechanics (Dinu, Kacprzak, Gatt, Menzel & Potthast 2021; A8-068 covers a different Menzel validation paper); the 2026 rulebook's five-part scoring blow and target area; Dunn's Hit/Miss/Air; Le Flao's contact-coding table; Martusciello's and Chen's definitions; the app's undefined `punch_absorbed`.
- **Registry correction:** A8-008 says "91.41% accuracy for rear-hand punch classification". The abstract gives 91.41% for rear-hand *recognition* (detection) and 92.33% / 94.56% for *classification* (OBSERVED).

## 4. What it could change in the app (proposals, not specs)
- **Content:** a per-family variation glossary for coaches (rows 1–34), each entry showing its source label, with practitioner-only names marked as such.
- **Labelling:** keep `PUNCH_TYPES` as is. Body variations already come from punch type + `target_zone`, so no new class is needed. FUTURE: an optional free-text variation tag on punch events, promoted to a class only if calibration agreement shows coaches agree on it. Overhand currently lands in `other_punch`; how often coaches use `other_punch` would show whether it needs a class.
- **Labelling help text:** define `slip` vs `duck` and `roll_weave` in plain words, including the AIBA equivalents ("ducking to the side" = slip, "rotation" = roll), to cut avoidable disagreement.
- **Received punch:** one receiver-side event reusing `CONTACT_RESULTS` and `CONTACT_ZONES`, linked to the puncher's event when both are labelled. Shown separately: "head contacts (all)" for safety and "clean hits to target" for performance.
- **Sparring log:** give "Punches you took" a one-line definition on screen (any punch that touched you vs clean ones only). Overwatch could check whether a field left at its starting 0 is saved as a real zero; binding rule (pack file 02): an unknown value never looks complete or zero. Until then the number should not be treated as complete; BF-02 and BF-03 stay blocked.
- **Family ownership:** after D17-V2, the three dual-owned variations get one family each in the registry text (`seed_training_tracks.csv:10`). That is a content decision for Jason, not a build item from this file.

## 5. Gaps
- England Boxing: no public technique syllabus found (searched englandboxing.org rulebooks and sparring resource via web search). Its rulebook was read only in search excerpts.
- Textbooks: only Dempsey 1950, read in search excerpts of a scanned copy. "Coaching Olympic Style Boxing" (USA Amateur Boxing, 1995, cited by GTF p142) was not found or read.
- Closed or abstract-only studies: Kasiri 2017 (class list and 97.3% from citing papers), Worsey 2020 (class list from a publisher-page excerpt), Stefański 2023 LNCS, Hanada 2022 BoxerSense, Soekarjo 2019, Puchalski 2024 and Baghel 2025 (no abstract). Baghel 2024 (14 classes) and BoxingVI 2025 (preprint, 6 classes) do not list classes in their abstracts. BoxMAC 2024 (preprint) was seen only in a search excerpt.
- Le Flao was read as the Research Square preprint, not the published version.
- CompuBox: no primary CompuBox document read.
- Not covered: swing or haymaker, gazelle punch, "Russian hook", and the illegal rabbit punch / backhand (fouls only).
- No youth-specific evidence for any classifier. Coach agreement on variation names was not searched beyond registry A8-001 and A8-076 (template-level inter-observer agreement 33–100%).
- Mirror search: `apps/web/seed-data` and `apps/web/src` (text file types; node_modules/.next/dist excluded; research-copy CSVs excluded from the names table), plus one targeted look in `apps/web/app` for the sparring label.

## 6. Sources
Governing-body and textbook
- AIBA Coach Manual (2019 web edition). https://www.iba.sport/wp-content/uploads/2019/01/AIBA-Coach-Regulations-Manual_WEB_2019_01-1.pdf (PDF pages consulted: 41–67, 106, 133–134)
- USA Boxing Grassroots Task Force, Training Manual v.01.1 (2014). https://d36m266ykvepgv.cloudfront.net/uploads/media/lYivrDbNV6/o/usab-gtf-trainingmanual-v-01-1.pdf (PDF pages consulted: 39–64, 109, 134–143; printed page = PDF page − 1)
- USA Boxing National Rule Book, effective 1 Jan 2026. https://assets.contentstack.io/v3/assets/blteb7d012fc7ebef7f/blt5ff28f6e78e9624d/695ed2d8b45570d8a64b74b9/USA_Boxing_Rule_Book_Revisions_-_1.1.2026.pdf (PDF pp. 19–20, 23)
- USA Boxing, Guide to a Successful Sanction (search excerpt). https://assets.contentstack.io/v3/assets/blteb7d012fc7ebef7f/blt8b83238cb1d3ad45/647f5a4efe6e98980e3e9dfd/USA_Boxing_-_Guide_to_hosting_a_successful_sanction.pdf
- USA Boxing, 10 Point Must Scoring Criteria (search excerpt). https://assets.contentstack.io/v3/assets/blteb7d012fc7ebef7f/blt5104739ae187e4bc/64cbc52edffc2785e3796f4f/10_point_must_scoring_criteria_2020_.pdf
- England Boxing Technical & Competition Rules 2026 (search excerpt). https://www.englandboxing.org/wp-content/uploads/2026/01/EB-RB-26.2.pdf
- Dempsey J. Championship Fighting (1950) (search excerpt). https://archive.org/details/Championship_Fighting_Explosive_Punching_and_Aggressive_Defense_1950_Jack_Dempse

Classifiers and biomechanics (peer-reviewed unless marked)
- Kasiri-Bidhendi S et al. 2015, ICIP. doi:10.1109/ICIP.2015.7351667
- Kasiri-Bidhendi S et al. 2017, Comput Vis Image Underst 159:143–153. doi:10.1016/j.cviu.2017.04.007
- Worsey MTO et al. 2020, IoT 1:360–381. doi:10.3390/iot1020021
- Amerineni R et al. 2021, Sensors. doi:10.3390/s21248409; PMID 34960500
- Omcirk D et al. 2021, Sensors. doi:10.3390/s21092968; PMID 33922857
- Cizmic D et al. 2023, Appl Sci. doi:10.3390/app13169073
- Manoharan S et al. 2025, PLoS One. doi:10.1371/journal.pone.0322490; PMID 40338954
- Wagner T et al. 2019, ASYU. doi:10.1109/ASYU48272.2019.8946422
- Hanada Y et al. 2024, CRC Press chapter. doi:10.1201/9781032636054-15
- Nagel C, Min C-H 2024, AIIoT. doi:10.1109/AIIoT61789.2024.10578966
- Jayakumar B, Govindarajan N 2024, Proc IMechE P. doi:10.1177/17543371241237085
- Baghel V et al. 2024, CVCI. doi:10.1117/12.3023943
- Huang S-C et al. 2025, Sensors. doi:10.3390/s25165027; PMID 40871890
- Stefański P et al. 2024, Entropy. doi:10.3390/e26080617; PMID 39202087
- Stefański P et al. 2026, dataset (not peer-reviewed). doi:10.5281/zenodo.21295125
- Watanabe S, Kameda Y 2024, icSPORTS. doi:10.5220/0013018400003828
- Sepanosian T, Durmaz İncel Ö 2024, UbiComp. doi:10.1145/3675094.3680524
- Ovalle JQ et al. 2019, Interacción. doi:10.1145/3335595.3335641
- Kumar R et al. 2025, BoxingVI (preprint). doi:10.48550/arXiv.2511.16524
- Dinu D, Louis J 2020, Front Sports Act Living. doi:10.3389/fspor.2020.598861; PMID 33345181
- Gatt I et al. 2021, Sports Biomech. doi:10.1080/14763141.2021.2006296; PMID 34872457
- Kacprzak J et al. 2026, Biomed Hum Kinet. doi:10.2478/bhk-2026-0003
- Menzel T, Potthast W 2021, Sensors. doi:10.3390/s21237882; PMID 34883881

Part 2
- Dunn EC et al. 2017, PLoS One. doi:10.1371/journal.pone.0188675; PMID 29287064
- Le Flao E et al. 2023/2024, Ann Biomed Eng. doi:10.1007/s10439-023-03369-w; PMID 37728812 (preprint read: https://www.researchsquare.com/article/rs-2940480/latest.pdf)
- Martusciello F et al. 2025, J Funct Morphol Kinesiol. doi:10.3390/jfmk10030350; PMID 40981049
- Chen X et al. 2026, PLoS One. doi:10.1371/journal.pone.0359509; PMID 42804429
- CompuBox (secondary): https://en.wikipedia.org/wiki/CompuBox ; https://boxrec.com/wiki/index.php/Compubox ; https://www.boxingscene.com/articles/what-compubox-can-and-cant-tell-us-about-a-fight ; https://boxbetuk.com/articles/compubox-boxing-betting/

Practitioner and encyclopaedia (REPORTED, low strength)
- Wikipedia: Jab; Cross (boxing); Hook (boxing); Check hook; Shovel hook; Bolo punch; Punch (combat) — https://en.wikipedia.org/wiki/<title>
- boxingwiki.org/articles/how-to-throw-a-jab; everythingfight.blogspot.com/2009/06/jab.html; yellowpages.ca 7-types-of-jabs; catchthewhip.com/jabs-every-boxer-should-know; fereliboxing.com jab guide; clubbchimera.com jab drills; groundedmma.com (check hook; bolo); satorifightclub.com/techniques/check-hook; boxingwiki.org/technique/bolo-punch; blog.joinfightcamp.com six-basic-boxing-punches

Knowledge pack and app (read-only)
- Registry: knowledge-pack/repo-docs/research-evidence-2026-08-07_evidence_registry_boxing_learning.csv (claim IDs in 3.7)
- Mirror C:\Dev\research-mirror\ppbf-platform @ 5cde9d2c (2026-11-30): files and lines in 3.2, 3.5 and 3.6
- Overwatch audit/OWNER_DECISIONS.snapshot.md (D17 at line 508; OD-2026-10-03-006 at lines 3617–3671)
