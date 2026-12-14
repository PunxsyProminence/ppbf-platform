STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Drill exit conditions and correction paths: what they should hold, and how to fill the empty ones (R7)
DATE: 2026-11-28
ASKED BY: Jason (item 3, "research whats needed", of his 2026-11-28 answers); prompt R7 written by Backbone Overwatch 35

Read with: research mirror at main `9b447f44` (2026-11-28 17:24 −05:00; `a54dcfe7` is its ancestor, so it is current). Repo citations are `file:line` at that SHA. Labels: OBSERVED (read or run here), REPORTED (a source says so, not checked), INFERRED (my reasoning from sources), UNVERIFIED. Nothing here is a decision.

## 1. Answer

- 566 of 583 drills (97%) have no exit condition and 576 (99%) have no correction path. Only 19 drills have either one, and all 109 conditioning drills have neither.
- Exit condition ("move on when"): one or two things the coach can see, a count, done at level B without prompting, held on two separate days, and what it unlocks (level C). It never unlocks more contact.
- Correction path ("if it breaks"): one root fix, then drop to level A, then the drill's own stop rule, then how to earn level B back. For contact drills, stop first.
- Fill them with AI drafts built from each drill's own text, marked as drafts for coaches, checked by two AI reviewers, then used and edited by coaches. This matches your answer 2 and OD-2026-11-15-011.
- The evidence comes mostly from other sports or lab tasks. No boxing study tests either field, so the counts in the drafts are suggestions a coach changes.

## 2. Recommendation (Jason decides)

| Option | What happens | Cost | Risk |
|---|---|---|---|
| **A (recommended): AI drafts all, coaches use and edit** | A content lane drafts both fields for every empty drill from the drill's own text (what good and bad look like, errors, corrections, levels A/B/C, stop rules) using the template in 3.7. Two adversarial AI reviewers check each sheet. Drafted fields carry the coach-only AI-draft mark; coaches press "Looks right" or edit. | One content lane, about 1,142 cells (566 + 576). Each changed drill becomes a new version (578 drills have at least one empty field). A gym pinned to an old version keeps "Not written yet" until a coach moves it. No hours estimate measured. | Wording that sounds right but hasn't been tried on the floor. Reduced by the mark, the reviewers, and coach edits. |
| B: Coaches write them in the app | Coaches fill the fields through the existing Edit path as they use drills. | No lane; all coach time; 566 drills to go. | Slow and uneven; most drills stay "Not written yet" for a long time. |
| C: Split | AI drafts for no-contact and light-contact adult drills; coaches write the 160 contact or youth drills that are empty. | One smaller lane plus coach time on the riskiest drills. | Contact and youth drills, where a correction path matters most, wait longest. |
| D: Leave as "Not written yet" | Nothing changes. | None. | Coaches and athletes get no "move on" standard or fix order for 97% of drills. |

Suggested fill order for A (a scope call for Overwatch): the 157 FT1-linked drills first because FT1 is the first track (DATA_MODEL.md:164-165), then the 160 contact or youth drills, then the rest. INFERRED.

### Questions for Jason

**Q1. Fill method.**
Official: "How should the 566 empty `exit_condition` and 576 empty `correction_path` cells in the drill library be filled? (A, recommended) A content lane drafts both for every drill from the drill's own text and the R7 template; the lane's two adversarial reviewers pass each sheet (OD-2026-11-15-011); drafted fields carry the AI-draft mark for coaches and admins; coaches press Looks right or edit. (B) Coaches write them in the app; no lane. (C) AI drafts for no-contact and light-contact adult drills; coaches write the contact and youth drills. (D) Leave them as Not written yet."
Plain: Should AI write first drafts of "when to move on" and "what to do when it goes wrong" for every drill, so coaches only check and fix them? Recommended: yes (A).

**Q2. What athletes and parents see while the text is still a draft.**
Official: "Drafted `exit_condition` and `correction_path` text: (A, recommended) shown to athletes and parents as written, with no AI-draft line, the same as OD-2026-11-19-012 for other drill text; coaches and admins see the per-field mark. (B) For the 166 drills at conditioned contact or above or linked to youth stages or youth material, athletes and parents see Not written yet until a coach presses Looks right or edits (needs a build lane). (C) Same as B for every drill."
Plain: Should athletes, including minors, see AI-drafted "move on" and "fix it" text before a coach has checked it? A keeps your 2026-11-19 rule. B holds it back only on contact and youth drills.
Risk note (B and C exist because of this): an unchecked "move on when" line on a youth sparring drill could read to a young athlete as permission to step up. The draft rule "never unlocks more contact" (3.7) is meant to prevent that.

**Q3. Warm-up, cool-down and mobility drills (22 drills).**
Official: "(A, recommended) Write a 'done when' line (the readiness signs that end the block) in `exit_condition` and a short correction path. (B) Leave them as Not written yet."
Plain: A warm-up isn't a skill you graduate from. Should these get a short "you're warmed up when..." line instead?

**Q4. Screen words.**
Official: "(A, recommended) The drill screen labels the fields 'Move on when' and 'If it breaks'; the stored names stay `exit_condition` and `correction_path`. (B) Keep 'Exit condition' and 'Correction path'."
Plain: In boxing, "exit" also means getting out of an exchange. 6 of the 17 exit conditions already written use it that way ("3 clean exits under pressure"), so "Exit condition" can read as "how to exit".

**Q5. Numbers in drafts.**
Official: "(A, recommended) Drafts carry a suggested count (for example 'about 8 of 10', 'two separate sessions'), stated as the coach's to change. (B) Drafts use words only, no counts."
Plain: No study sets these numbers. A count makes the standard checkable on the floor; leaving it out keeps the draft from looking more exact than the evidence is.

## 3. Findings

### 3.1 How many drills lack each field (counted in code)

Source: `apps/web/seed-data/drill-library/seed_drill_library.csv` at `9b447f44`. All 583 rows are current versions (version 1, active, none superseded). A field counts as empty when it is blank after trimming; no placeholder text was found. OBSERVED.

| Discipline | Drills | No exit_condition | No correction_path |
|---|---:|---:|---:|
| boxing | 474 | 457 | 467 |
| conditioning | 109 | 109 | 109 |
| **All** | **583** | **566** | **576** |

| Contact level | Drills | No exit_condition | No correction_path |
|---|---:|---:|---:|
| none | 395 | 390 | 393 |
| light_technical | 96 | 86 | 92 |
| controlled_sparring | 73 | 71 | 72 |
| conditioned | 12 | 12 | 12 |
| open_sparring | 7 | 7 | 7 |
| **All** | **583** | **566** | **576** |

| Category | Drills | No exit_condition | No correction_path |
|---|---:|---:|---:|
| technical | 123 | 119 | 123 |
| tactical | 85 | 79 | 80 |
| footwork | 79 | 78 | 79 |
| defense | 58 | 57 | 58 |
| exercise | 44 | 44 | 44 |
| head_movement | 38 | 38 | 37 |
| conditioning | 37 | 36 | 37 |
| punch_integration | 34 | 33 | 34 |
| sparring | 21 | 19 | 20 |
| strength | 15 | 15 | 15 |
| warmup | 11 | 11 | 11 |
| film | 8 | 7 | 8 |
| cooldown | 8 | 8 | 8 |
| power | 7 | 7 | 7 |
| shadow | 5 | 5 | 5 |
| bagwork | 3 | 3 | 3 |
| mobility | 3 | 3 | 3 |
| partner | 3 | 3 | 3 |
| padwork | 1 | 1 | 1 |
| **All** | **583** | **566** | **576** |

- 19 drills have either field written: 17 have an exit condition and 7 a correction path; 5 have both. All 19 are PPBF owner-authored. This matches ACTIVE_WORK.md:141 ("17 of 387 drills have an exit condition, 7 a correction path; 19 drills in all"). OBSERVED.
- By authoring label: Long Road practice 190/190 empty; LITERATURE-GROUNDED DRAFT 106/106; COACHING-CRAFT DRAFT 85/85; PPBF source manual v3 5/5; PPBF owner-authored 180/197 without an exit condition and 190/197 without a correction path. OBSERVED.
- Riskier groups: 92 drills at conditioned, controlled or open sparring (90 without an exit condition, 91 without a correction path). 95 drills are linked to a youth stage (Y1–Y5) or youth class material (90 and 88 empty). All 157 drills linked to FT1 lack both. OBSERVED.
- The raw material for drafts exists. Every drill has `what_good_looks_like`, three scale levels (A, B, C) and its own stop rules. 506 drills have a coach watch point, and 141 of the empty drills also have both common errors and corrections. Weak spots: 119 drills have a placeholder level B ("The drill as designed: standard system level…"), and 131 share one generic corrections sentence. OBSERVED (counts); INFERRED (that these limit drafts).
- A different measure: HANDOFF_NOTE.md:58 (PK-197) says "151 drills have no exit_condition and 190 no correction_path", counted over the frozen Backbone's 387 drills, empty *and* without a gap line. ACTIVE_WORK.md:141 says the same. The table above is the whole 583-drill seed library. REPORTED (PK-197); OBSERVED (difference).
- The full discipline × category × contact table is in the companion artifact `r7_empty_counts_by_discipline_category_contact.csv` (40 rows). OBSERVED.

### 3.2 What the app already does with the two fields

- Both are text columns. The import spec describes each as "as the source writes it. A blank one shows as not written on the drill screen" (`apps/web/src/server/pilot/contentImport/specs/drills.ts:63-64`). OBSERVED.
- An empty value reads "Not written yet" (`apps/web/src/lib/drillPresentation.ts:30-40`), which follows PK-197: "Show the two fields as not written, never as empty or complete" (HANDOFF_NOTE.md:58). OBSERVED.
- The drill screen shows "Exit condition" as its own section (`apps/web/components/drills/DrillDetail.tsx:258-263`). "Correction path" sits inside the collapsed "Corrections" expander (`:281-292`). Both headings carry the per-field AI-draft mark and a "Looks right" press when the field is a draft (`:129`, `:259`, `:288`; `apps/web/src/server/pilot/drillLibraryV3.ts:209-213`). OBSERVED.
- The draft mark is for coaches and admins only; athletes and parents see no AI-draft line (OD-2026-11-19-012 ruling 1, `docs/current/OWNER_DECISIONS.md:2883`). OBSERVED.
- Coaches can edit both fields in the app. An edit writes a new version and never changes a drill in place; the edited field's label becomes REPORTED with the editor's name; a later import does not overwrite an in-app edit (`apps/web/src/server/pilot/drillLibraryEdit.ts:22-32, 44-57`). OBSERVED.
- Any change to a drill makes a new version; the old one stays live for gyms that adopted it (`specs/drills.ts:228-230`). A gym pinned to an older version keeps "Not written yet" until a coach moves it to the newer one (ACTIVE_WORK.md:141). OBSERVED/REPORTED.
- A drafted field is marked by a `draft` key in the row's `field_labels` JSON; 468 of 583 rows carry one somewhere (seed CSV). OBSERVED.
- Lane NW-b (#1976) is on main as commit `2939d10e` (2026-11-19). ACTIVE_WORK.md:141 still reads "PR open, not merged", so that row is stale; Overwatch 35's list also has it merged on that date (BACKBONE_REMAINING_2026-11-28.md:23, OneDrive). OBSERVED.
- Precedent for AI drafts: FT1 drills were "AI drafts, coach approves" (OD-2026-11-12-005, OWNER_DECISIONS.md:4811). From lane L2b onward, drafts load without Jason's review once the lane's two adversarial reviewers pass each sheet, and drafted fields keep their AI-draft labels (OD-2026-11-15-011 rulings 1–2, `:4350-4351`). Overwatch 35 reads your answer 2 as "AI-drafted drills … can be used as they are and edited by coaches" (TO_APP_OVERWATCH.md:243, OneDrive). OBSERVED (rulings); REPORTED (Overwatch's reading of answer 2).

### 3.3 Evidence for what an exit condition ("move on when") should hold

Registry check: challenge point, retention vs in-session performance, feedback frequency and instruction load are already in the 2026-08-07 registry, so they are reused here, not researched again (REDUNDANCY on those points). New in R7: the England Boxing handbook, the criteria-based progression sources, Hodges & Lohse 2022, Tollabi 2024, Wadden 2019, Lee 2016 and Milanese 2017, and the resistance-training progression statements.

- **Match difficulty to the athlete.** Learning is best when the task is neither too easy nor too hard for the athlete (challenge point). A2-033; Guadagnoli & Lee 2004, PMID 15130871. Theory paper; general motor learners; not boxing. REPORTED (registry) / OBSERVED (abstract). A practice schedule set from each learner's own rate of improvement (an individualized challenge point) improved retention in a serial reaction-time task (Wadden 2019, PMID 30395786; two lab experiments; not boxing). OBSERVED (abstract). *So an exit condition is the sign that level B has become easy enough to move to C.* INFERRED.
- **Practice has different jobs.** An applied version of the framework names three kinds of practice: to learn, to transfer to competition, and to maintain skills. Coaches adjust difficulty, motivation and how competition-like the practice is. Hodges & Lohse 2022, PMID 35019816. Narrative framework paper; sport coaching in general; not boxing; abstract only (closed access). OBSERVED (abstract). *So "move on" can mean level C, a more competition-like drill, or "keep as maintenance".* INFERRED.
- **One good session is not learning.** Proof of learning needs a delayed retention test without practice supports, not an end-of-session measure (A1-052). Practice performance and lasting learning can split apart (A2-100; conflict CT-02 "directionally usable"). The England Boxing handbook says the same: learning is a relatively permanent improvement over time, and an improvement may come from growing up rather than from training (EB Handbook Part 1, p.134). Lab and sport studies, not boxing; the EB handbook is boxing-specific coach education, not research. REPORTED (registry) / OBSERVED (EB). *So "held on two separate sessions". The number two is a convention, not a finding.* INFERRED.
- **Boxing's own progression ladder.** EB's boxing skills progression figure runs from static technique, to applying it while moving, to speed, power and accuracy, to different styles, to choosing under pressure, to reading the opponent, along axes of experience and consistency (EB Handbook Part 1, p.90). Boxing-specific; governing-body coach education (Level 1 course); expert guidance, not a study. OBSERVED. The AIBA Coaches Manual (2019) says punches are practised and mastered standing before being trained with boxing steps. Boxing-specific; expert guidance. REPORTED (read in a search snippet only; www.iba.sport is blocked here and I did not request access).
- **Progress on criteria, not the calendar.** A rehab commentary notes that standardized, objective progression criteria are lacking and proposes progressing by measured functional goals (Myer 2006, PMID 16776488; clinical commentary; post-ACL athletes; not boxing). A systematic review of 30 tendinopathy RCTs found progression criteria were mostly pain-based or stage-based, that their use is not supported by strong evidence, and called for trials that compare progression criteria (Escriche-Escuder 2020, PMID 33444210; patients; not boxing). OBSERVED (abstracts). *Use criteria rather than dates, but no evidence says which criterion or what number.* INFERRED.
- **Individual differences are large and hard to predict** (A1-054; critical review; not boxing). REPORTED. *So the coach adjusts the number per athlete.* INFERRED.
- **No boxing trial.** No RCT of a boxing instruction or practice method with a retention test was found (A1-069). My PubMed searches (boxing with coaching plus skill, technique, feedback or instruction: 12 records; boxing technique training in novices or youth: 1) found none either. All 12 titles were read; one (PMID 12848388) studies peer tutoring in French boxing (savate), not progression or correction. OBSERVED (search); REPORTED (registry).
- **Owner precedent.** Owner-authored exit conditions already use counts, e.g. "3 clean reps in a row" (`drl_4698397d9a30a6`, seed CSV:3289) and "3 clean exits under pressure" (`drl_81950b7109357f`). OBSERVED.

### 3.4 Evidence for what a correction path ("if it breaks") should hold

- **Watch, then fix one thing.** EB tells coaches to observe several times before analysing. When there are several errors, correct one, look for the root cause that fixes others, or note it and act later; give feedback on one or two points, ask the boxer what they noticed before giving your own view, then check what they will do next (EB Handbook Part 1, pp.132–133). Boxing-specific coach education; expert guidance. OBSERVED.
- **Children hold little at once.** Children aged 8–10 with lower working-memory capacity learned less when given five explicit instructions before each block (A1-039; basketball). Young athletes aged 9–13 fully kept only about a third of coach feedback episodes, and fewer ideas per episode helped (A8-035). Analogy instructions helped children and novices most (A1-037; meta-analysis of 16 RCTs). Not boxing. REPORTED (registry).
- **Make it easier when the same error repeats.** Errorless learning, which constrains early practice so errors are rare, has an active evidence base (A2-099; registered systematic review; children to adults; not boxing). REPORTED. EB padwork starts set technique slowly and speeds up as it is learned, with fault correction on that set technique (p.98). OBSERVED.
- **Conflict: are errors useful?** Lee 2016 (PMID 26047067; five lab experiments on keypress sequences; not boxing) found some errors during practice help learning while others do not. A2-099 favours keeping errors low early. OBSERVED (abstract) / REPORTED. *Shown, not settled. My working reading: drop a level when the same error keeps repeating (the stop rule "practising the exact failure pattern"); keep the level when errors vary and the athlete is adjusting.* INFERRED.
- **Conflict: how often to give feedback.** EB says constant feedback delays long-term learning and makes the boxer coach-dependent (p.133). That is the classic guidance hypothesis (A1-025; lab experiments; adults). The registry rules it out: a meta-analysis found no effect of reduced feedback frequency (A1-026; conflict CT-03 "resolved against the traditional rule"; mostly adults; not boxing). OBSERVED (EB) / REPORTED (registry). *So correction paths should not prescribe a feedback frequency. They can follow EB's better-supported points: one point at a time, ask first.* INFERRED.
- **Exaggerating the error may help, on thin evidence.** In 30 trained male weightlifters, one session of a method that amplifies the error improved snatch technique more than direct instruction, and the gain held at one week (Milanese 2017, PMID 27070868; small RCT; not boxing). OBSERVED (abstract). *Too thin to make a default step.* INFERRED.
- **Boxing coaches' habits.** Ringside feedback at an amateur championship was mostly controlling and internal-focus (A1-029; observational; boxing-specific). Elite boxers' punching did not change with false feedback (A1-065; boxing-specific). Evidence attaches to classes of cue, not to individual wordings (A1-070). REPORTED. *So drafts reuse the drill's existing cues and don't invent new ones.* INFERRED.

### 3.5 What differs for youth, contact drills and conditioning

- **Youth.** Keep to one cue, short words and analogies (3.4). In one taekwondo study, external-focus cues improved kicking only in the less-skilled young athletes (A1-066; ages 10–15; partly transferable). In a trial of children aged 9–10, low nominal difficulty gave the best learning (Tollabi 2024, PMID 39369556; RCT, n=96, dart throwing; not boxing; OBSERVED abstract). Judge progress over sessions, because growth can mimic learning (EB p.134; A2-084). *For minors, start easier and hold a higher success rate before moving on.* INFERRED.
- **Contact.** EB describes a continuum from technique sparring to conditioned sparring to open sparring, says most sparring (about 80%) is conditioned, and gives open-sparring feedback without stopping the flow (p.99). It also says: "The boxer who is intent on survival is not a learning boxer." (p.99). OBSERVED, boxing-specific. There is no evidence-based sparring dose, and PPBF must not publish one (A3-112). England Boxing bans sparring under age 10 (A6-030; USA Boxing's equivalent rule was not checked here). REPORTED. Phase gates in the data model show met, not met or not scored, and "It never moves anyone." (DATA_MODEL.md:173-178). Progression gates are competency- and safety-based and human-approved (CT-21). OBSERVED/REPORTED. *So for contact drills: the exit condition includes "contact stayed at the level the coach set"; it never unlocks a higher contact level or sets rounds; the correction path stops first on any safety failure, then steps down along technique → conditioned sparring.* INFERRED.
- **Conditioning and strength.** For healthy adults, the ACSM position stand recommends a 2–10% load increase once the athlete can do the current load for one or two reps more than the target (PMID 19204579; position stand; adults; not boxing). OBSERVED (abstract). For youth, the AAP clinical report says exercises start with little or no load until technique is mastered (Pediatrics 2020, PMID 32457216). The ASCA position stand and British Weight Lifting's youth statement also put technical competence before load. REPORTED (search snippets of hosted copies; full texts not read). *So conditioning exit conditions are "technique held, then change one thing (time, tension, then load)". For fatigue drills, the exit is a later breakdown point, not more volume.* INFERRED.

### 3.6 Who should write them

- Coaches decide training and safety (project instructions). Your answer 2 and OD-2026-11-15-011 allow AI drafts that coaches use and edit; the app already marks drafts per field and offers Looks right and Edit (3.2). OBSERVED/REPORTED. *Both: AI writes the first draft from the drill's own text; the coach who runs the drill confirms or rewrites it. The 19 owner-written values stay as written; a coach may add to them.* INFERRED. The data model already ranks AI-drafted seed drills below owner content (DATA_MODEL.md:151-154). OBSERVED.

### 3.7 Definitions (template for drafts) with examples

**Exit condition: "Move on when".** INFERRED from 3.3 and 3.5.
1. What to see: one or two observable points taken from `what_good_looks_like`.
2. How much: a count or time ("about 8 of 10", "3 in a row", "two full rounds"); the coach's to change.
3. Under what conditions: at level B, at the set pace and contact, without coach prompts.
4. Over time: on two separate sessions.
5. What it unlocks: level C, a named next drill, or "keep as maintenance".
6. Never: more contact, a round count or dose, or an age or calendar gate.

- Good (INVENTED drill "Jab from stance"): "At level B the jab comes straight back to the cheek and the stance holds on about 8 of 10 reps, with no word from the coach, on two different days. Then try level C."
- Poor (INVENTED): "Looks good" (nothing to see or count). "Jab mastered" (not observable). "After 3 sessions" (calendar, not skill). "Ready to spar" (unlocks contact).
- Existing owner text, measured against the parts above (the text stays as written): "3 clean reps in a row" has a count and needs "clean" defined from the drill's good list; "round stays clean" has a time but no definition and one session only; "athlete resets without looking lost." can be seen but has no count. OBSERVED (text); INFERRED (rating).

**Correction path: "If it breaks".** INFERRED from 3.4 and 3.5. It differs from stop rules (when to stop) and from `corrections` (a list of fixes); it is the order of fixes.
1. Name the most likely root error, one only, from `common_errors` or `what_bad_looks_like`.
2. Step 1: one short fix, using the drill's own cue or correction; ask the athlete what they noticed first if there is time.
3. Step 2: make it easier, either level A or the constraint that removes the error (slower, fewer choices, shorter range).
4. Step 3: stop and reset, naming the drill's own stop rule.
5. Way back: what earns level B again.
6. Contact drills: a safety failure (contact above the set level, a hard head shot, lost control) stops the round first, before any correction.

- Good (INVENTED): "1. Hand drops after the jab: one cue, 'back to the cheek'. 2. Still dropping: level A, jab from a freeze, slow. 3. Practising the drop: stop the set (stop rule 2). Back to B after 3 clean in a row at A."
- Poor (INVENTED): "Fix technique." "Correct errors as needed." Six cues at once.
- Existing owner text: "Stance / Balance / Guard / Speed last" gives a priority order but no step-down. The mirror drill's error-to-cue list ("Rushing → 'SLOW DOWN'" and so on) covers steps 1–2. "stop immediately and reset the rule before restarting" is a good contact-drill first step. OBSERVED (text); INFERRED (rating).

## 4. What it could change in the app (proposals, not specs)

### 4.1 Content: worked drafts for nine real drills (drill content only; INFERRED; not floor-tested)

Each draft is built from the drill's own fields (OBSERVED text at the lines given) plus the template in 3.7. Counts are suggestions for the coach to change.

**D1. Chin Behind Shoulder**: `drl_01fa10cd503857` · boxing / technical / no contact · beginner · seed_drill_library.csv:253; seed_drill_scale_levels.csv:53-55
- Move on when: at level B, the chin turns in behind the lead shoulder, the shoulder rises to the jaw and the eyes stay on the mirror for the whole hold, on about 8 of 10 reps with no tap or word, on two separate sessions. Then level C (side called from behind).
- If it breaks: 1. Chin drifting forward or dropping onto the chest: tap the shoulder up on the next rep. 2. Still breaking: shorten the rotation until the chin reaches the shoulder every time (level A: one rotation, check the mirror each time). 3. Grooving the dropped chin: stop the set and reset the guard (stop rule 2). Back to B after 3 clean holds in a row.

**D2. Stance transitions (forward-back) through slow stepping**: `drl_248b0c4e9b65bb` · boxing / footwork / no contact · beginner · FT1 · seed_drill_library.csv:1532; seed_drill_scale_levels.csv:371-373
- Move on when: at level B, every stop lands in stance on the line (lead foot first going forward, rear foot first going back, no crossing, no bounce) for the whole set the session plan gives, with at most one cue, on two separate sessions. Then level C (linked steps).
- If it breaks: 1. One cue at the stop: "Get set first." (the drill's cue). 2. Still crossing or bouncing: level A, one step, full stop, stance check. 3. One cue doesn't fix it: stop the set (stop rule 1) and restart at A. Back to B after a clean run of single steps along the line.

**D3. Optional punch introduction: hook mechanics in shadow boxing (Week 2)**: `drl_47c74661807ae5` · boxing / shadow / no contact · coach authorization required · FT1 · one of the three PK-156 drills · seed_drill_library.csv:1699; seed_drill_scale_levels.csv:458-460
- Move on when: at level B, the lead hook returns through the guard with the lead foot pivoting and weight to the rear foot, and every freeze is balanced, on most reps over two sessions, as judged by the coach who authorised it. Then level C (side called). Shadow only: hitting a bag or pads is the coach's separate call.
- If it breaks: 1. Losing balance on the stop: "Get set first," and hold the freeze longer. 2. Still drifting: level A (lead hook only, slow, freeze before and after). 3. Balance or recovery still breaking (stop rules 1–3): the hook goes back to "not yet", and the athlete returns to stance-and-movement work until clean stops are back (the drill's own "earned" rule, `purpose`).

**D4. Distance Defence**: `drl_87d9424cc9f2a3` · boxing / defence / light technical (partner reach) · beginner · seed_drill_library.csv:638; seed_drill_scale_levels.csv:161-163
- Move on when: at level B, the athlete answers the reach with one step that leaves the fingertips an inch or two short, hands at guard and weight resettled with no pause, on about 8 of 10 reaches with no step-counting from the coach, on two separate sessions. Then level C (feints and real entries).
- If it breaks: 1. Over-retreating (two or three steps): count steps out loud. 2. Still over-retreating: a cone at the minimum distance, or slow the reach (level A: partner fixed, one telegraphed reach). 3. Leaning instead of stepping: call "feet" and restart the rep. If the reach turns into a strike, stop and reset the contact level. Back to B when the retreat matches the reach on 5 in a row.

**D5. 3-Punch Limit Drill**: `drl_d3d85f78276536` · boxing / tactical / controlled sparring · youth stages Y3–Y5 · DOC-152 · seed_drill_library.csv:4466; seed_drill_scale_levels.csv:1379-1381
- Move on when: at level B, in every exchange the athlete stops at three, the third punch is controlled and the exit or reset starts at once, with contact staying where the coach set it, for two full rounds on two separate sessions. Then level C (change the sequence each exchange). This does not move the athlete to a higher contact level; that stays the coach's decision.
- If it breaks: 1. Contact rising above the set level: stop the round first (stop rule 4). 2. A fourth punch or a lost exit: one cue, "Quality over quantity" (the drill's cue). If it repeats, go to level A, a two-punch cap or a pre-called combination (stop rule 1). 3. Flurrying that a reset doesn't fix: stop the round (stop rule 3). Back to B after a round at A with no broken count. Youth: one cue at a time, short words.

**D6. Open Sparring**: `drl_93b8eac77911a2` · boxing / sparring / open sparring · advanced · coach authorization required · seed_drill_library.csv:860; seed_drill_scale_levels.csv:227-229
- Move on when (to level C, disruption): across two sessions the athlete stops on every call with no punch after "stop", breaks cleanly, works the one focus named before the round, and contact stays where the coach set it. Rounds, volume and any move toward competition are the supervising coach's call; this field sets none (no safe dose exists, A3-112).
- If it breaks: 1. A stoppage-level head blow or any medical concern: stop the session, with no restart without medical input (the drill's corrections). 2. Composure or control lost: stop, then step down to level A (jab and footwork only, partner at reduced intensity) or to conditioned sparring. 3. Coach out of position: reposition before restarting (drill's corrections). Stop first, then correct.

**D7. Split Squat Iso Hold**: `drl_d75b4c493c3c82` · conditioning / exercise / no contact · beginner · DOC-089 · FT1 and adult stages · seed_drill_library.csv:4541; seed_drill_scale_levels.csv:1397-1399
- Move on when: at level B, the athlete holds for the session plan's full time with the knee tracking over the toes, the front heel down, hips square and no rising out, with at most one cue, on two separate sessions. Then level C (max tension). Youth: technique first; this drill adds no load.
- If it breaks: 1. One fix at a time from the drill's own list: too high, drop 2 inches; knee caves, push out; heel up, drive through the heel. 2. Still failing: level A (coach sets the position, shorter hold). 3. The knee caves or the athlete rises and one cue doesn't fix it: end the hold (stop rule 1). If the set only makes the athlete hotter and more tired before the next work, end the set (stop rule 2).

**D8. Guard Through Fatigue**: `drl_d418eb017730d7` · conditioning / conditioning / no contact · intermediate · seed_drill_library.csv:243; seed_drill_scale_levels.csv:50-52
- Move on when: with the same work set, the recorded first drop of the hands comes later, or not at all, on two sessions in a row, and the athlete calls their own drop before the coach does. Then level C (reactive layer). Not: more total bouts.
- If it breaks: 1. Hands sag: a touch or a single word, without stopping the clock. 2. Sagging early: cut the work intensity, not the guard standard (the drill's correction). 3. Fatigue breaking decision quality (stop rule 4): end the bout and log the drop point; start at B next session.

**D9. 1-second rule**: `drl_49141fcde606c6` · boxing / defence / controlled sparring · intermediate · Long Road (a thin source) · seed_drill_library.csv:3329; seed_drill_scale_levels.csv:968-970
- Move on when: at level B (5 × 2 min, the Long Road's prescription), about 4 of 5 defences in a round are scored with a return inside the second, the returns come from position rather than a scramble, and the coach's tally matches what was seen, on two separate sessions. Then level C (two-punch combinations). Contact stays controlled; this does not lead to open sparring.
- If it breaks: 1. Returns from broken balance just to beat the clock: one cue, "Defense must leave you able to answer" (the drill's cue), then level A, a single straight feed (stop rule 1). 2. Partner drifts from the set pace or contact: stop and reset the roles (stop rule 2). 3. It turns into trading: stop the round (stop rule 3). Keep scoring every round; the drill's own note says the constraint only works if enforced.

### 4.2 Screens (proposals; nothing here binds)
- Labels "Move on when" and "If it breaks" (Q4). The stored names stay.
- Move "If it breaks" out of the collapsed Corrections expander (DrillDetail.tsx:281-292) to sit next to "Move on when", so step 1 is visible on the floor without a tap. **Moved content, named:** the correction path would leave the "Corrections" expander.
- Show each step on its own numbered line, readable at 2–4 m. Kiosk body text stays at least 19.1 px; any press stays at least 55 px; "Not written yet" stays exactly as it is (binding rules, pack file 02).
- FUTURE: on the gym TV, show the current drill's "Move on when" line during its block. Not checked whether the TV view shows drill text today.

### 4.3 Data
- None new. Both columns exist; drafts would carry the `field_labels` draft key like other drafted fields (3.2). No schema change is proposed. No DRIFT.

### 4.4 For Overwatch (technical; not questions for Jason)
- `drills.ts:63-64` call the fields "as the source writes it". An AI-drafted value would need that wording to allow drafts, plus its `field_labels` draft key so the mark and the Looks right press show. INFERRED.
- ACTIVE_WORK.md:141 still says NW-b's PR is open; `2939d10e` (#1976) is on main. OBSERVED.
- Noticed outside R7: 6 of 7 `open_sparring` drills have `requires_coach_authorization` false, 3 of them youth-linked (`drl_1e110a463a923e`, `drl_7474ad3b744c34`, `drl_7654a30ec2e74c`). Whether another gate covers them was not checked. OBSERVED / UNVERIFIED.
- Noticed: Distance Defence's cues ("Move your head off the line…", "Roll under it…", "Tap it off line…") are slip, roll and parry cues, while the drill trains retreat distance. OBSERVED (text); INFERRED (mismatch).

## 5. Gaps
- Not read in full: Hodges & Lohse 2022 (closed access; abstract only); the 2014 youth resistance-training consensus (PMID 24055781) and the NSCA 2009 youth statement (PMID 19620931), neither retrieved, snippets only; the AAP 2020 report (snippet of a hosted copy; PubMed record matched by title); the AIBA Coaches Manual (www.iba.sport is blocked by the sandbox; I chose not to request access; snippet only); USA Boxing coach-education content (member courses; not read).
- PubMed searches run 2026-11-28 (hit counts): challenge point with sport, coach or practice (35); challenge-based practice design in coaching (1); mastery, performance or practice-to-criterion with motor, skill or sport (94; the top 10 were rehab and behaviour-analysis papers); mastery learning in PE or sport (5); criteria-based progression reviews in rehab (21); augmented-feedback reviews (25); error correction or corrective feedback in coaching (13); adaptive difficulty in motor learning (5); boxing with coaching, feedback or instruction (12); boxing technique training for novices or youth (1); youth augmented feedback (8); fatigue-related technique breakdown (0). Web: England Boxing coaching, USA Boxing coach certification, youth resistance-training competency. No boxing study of progression criteria or correction order was found.
- Not checked: the DOC-023 manual text behind the owner exit conditions (archive-only); DOC-041 drill KPI scorecards (not drafted, PK-170), which may hold drill standards; the frozen Backbone's gap lines (the PK-197 measure); USA Boxing youth sparring rules (the registry holds England Boxing's only); whether Looks right shows on the kiosk view.
- The nine drafts are not floor-tested, and every number in them is a convention.
- Per this prompt's WRITES line, nothing was posted to TO_APP_OVERWATCH.md; the questions are in this file.

## 6. Sources
Repo (mirror `9b447f44`): apps/web/seed-data/drill-library/seed_drill_library.csv, seed_drill_scale_levels.csv, seed_drill_stop_rules.csv, seed_drill_cues.csv; apps/web/src/server/pilot/contentImport/specs/drills.ts:47, 63-64, 228-230; apps/web/src/lib/drillPresentation.ts:30-40; apps/web/components/drills/DrillDetail.tsx:129, 258-263, 281-292; apps/web/src/server/pilot/drillLibraryV3.ts:176-213; apps/web/src/server/pilot/drillLibraryEdit.ts:22-57; docs/backbone/HANDOFF_NOTE.md:58; docs/backbone/DATA_MODEL.md:151-154, 164-165, 173-178; docs/current/ACTIVE_WORK.md:141; docs/current/OWNER_DECISIONS.md:2883 (OD-2026-11-19-012), 4350-4352 (OD-2026-11-15-011), 4811 (OD-2026-11-12-005); git commit 2939d10e (#1976).
OneDrive: PPBF-AI-Lanes\Research\Backbone\working\overwatch\BACKBONE_REMAINING_2026-11-28.md:22-23; TO_APP_OVERWATCH.md:240-247.
Knowledge pack: 00-README.md; 02-DESIGN-WHAT-BINDS.md; registry 2026-08-07 claims A1-025, A1-026, A1-029, A1-037, A1-039, A1-052, A1-054, A1-065, A1-066, A1-069, A1-070, A2-033, A2-084, A2-099, A2-100, A3-112, A6-030, A8-035; conflict ledger CT-02, CT-03, CT-21.
Outside (design · population · boxing?):
- England Boxing, Boxing Coaching Handbook Part 1 (v8), pp.90, 98, 99, 132–134. https://www.englandboxing.org/wp-content/uploads/2022/03/EB_Boxing-Coaching-Handbook-Part-1_v8-002.pdf · governing-body coach education · club coaches of children and adults · boxing-specific (expert guidance, not research).
- AIBA Coaches Manual 2019. https://www.iba.sport/wp-content/uploads/2019/01/AIBA-Coach-Regulations-Manual_WEB_2019_01-1.pdf · expert manual · boxing-specific · snippet only.
- Guadagnoli & Lee 2004, J Mot Behav, PMID 15130871, doi 10.3200/JMBR.36.2.212-224 · theory · general · not boxing.
- Hodges & Lohse 2022, J Sports Sci, PMID 35019816, doi 10.1080/02640414.2021.2015917 · applied framework · sport coaching · not boxing.
- Wadden et al. 2019, J Mot Behav, PMID 30395786, doi 10.1080/00222895.2018.1518310 · two lab experiments · serial reaction-time task · not boxing.
- Tollabi et al. 2024, Hum Mov Sci, PMID 39369556, doi 10.1016/j.humov.2024.103296 · RCT · 96 children aged 9–10, with and without ADHD · not boxing.
- Lee et al. 2016, J Mot Behav, PMID 26047067, doi 10.1080/00222895.2015.1046545 · lab experiments · keypress · not boxing.
- Milanese et al. 2017, J Sports Sci, PMID 27070868, doi 10.1080/02640414.2016.1172727 · RCT · 30 trained male weightlifters · not boxing.
- Myer et al. 2006, J Orthop Sports Phys Ther, PMID 16776488, doi 10.2519/jospt.2006.2222 · clinical commentary · post-ACL athletes · not boxing.
- Escriche-Escuder et al. 2020, BMJ Open, PMID 33444210, doi 10.1136/bmjopen-2020-041433 · systematic review of 30 RCTs · tendinopathy patients · not boxing.
- ACSM 2009 position stand, Med Sci Sports Exerc, PMID 19204579, doi 10.1249/MSS.0b013e3181915670 · position stand · healthy adults · not boxing.
- AAP clinical report, Resistance Training for Children and Adolescents, Pediatrics 2020, PMID 32457216, doi 10.1542/peds.2020-1011 (read via https://ncys.org/wp-content/uploads/2022/10/Resistance-Training-for-Youth_AAP-Position-Paper.pdf, snippet) · clinical report · children and adolescents · not boxing.
- Lloyd et al. 2014, International Consensus on youth resistance training, Br J Sports Med, PMID 24055781, doi 10.1136/bjsports-2013-092952 (snippet of a hosted copy) · consensus · youth · not boxing.
- ASCA position stand on resistance training for children and youth (https://static1.squarespace.com/static/5f0a85a92f73d10e7ca438dc/t/686763b24ad9bf52f7f782ee/1751606249494/resistance-training-for-children-and-youth-asca-position-stand.pdf, snippet) and British Weight Lifting youth position statement (https://britishweightlifting.org/resources/youth-position-statement-270918145402.pdf, snippet) · position statements · youth · not boxing.
