# Block Templates: coordinator rulings, round 1 (2026-12-15)

Written by the coordinating session (Real workouts and coach floor mock-ups). These are build rulings, not Jason's words. Each one cites the owner ruling or the book line it applies. Jason can change any of them.

R1. Skill days follow the book's 1.8.1 worked session (90 min): warm-up 12, technical block A 20, technical block B 20, specific/physical bag 20, conditioning finisher 8 on non-strength days, cool-down 10. Constrained live is left out because the seed days are non_contact and constrained-live rounds are controlled_sparring (owner ruling Q-69). The 2.4 table adds up to 95 min and is not the page format. ChatGPT's "90 vs 95" and "missing constrained live" items come from the coordinator's own prompt, which described the 2.4 table. They are rejected.
- Like G3 in the youth build, the fault was in the prompt, not the pages.

R2. [AI-H] means "an unsourced AI rule of thumb" (OD-2026-10-04-014, OWNER_DECISIONS.md:13490). A %1RM figure the book gives names the book instead.
- Jump squat 4 x 3 at 30% 1RM and trap-bar deadlift or squat 4 x 3 at 87-90% come from 3.9.2 (heading at line 1761; the figures are at lines 1765 and 1767).
- Use the words "(Long Road figure)" in the step.
- Only a figure the book does not give carries [AI-H].

R3. Where a dose changes week by week, the Clock gives each week's minutes and total, not one week's. This applies to the buffering efforts (6, 7, 8, then the deload), the strength ladders and the running minutes. ChatGPT P6-5 is accepted as a rule for every page.

R4. A clock never conflicts with a heart-rate target. Where the book says "until HR is under 120", the Clock books the planned minutes and says the athlete keeps moving past them only if HR is still above 120.

R5. Running in the anatomical adaptation block: weeks 1-4 at 15, 16, 17 and 18 min, the rest of the 30 min on a machine, each week written out (ChatGPT P2-11). The writer's line for athletes already running more is kept: they keep their own minutes and add no more than 10% a week. The book's cap is about early running volume; it does not cut an athlete's existing base.

R6. "Mobility: 10 minutes daily" (Months 0-3, line 1116) holds for the anatomical adaptation block. Each of its 7 pages shows where the 10 min happen.
- Cool-down mobility counts only if that cool-down gives 10 min of mobility.
- Otherwise add a separate 10 min mobility step, or a single line telling the athlete to do it later that day.

R7. ChatGPT items that would drop a library drill name, rename a drill or change a drill's level against its library text are rejected. Drill names stay (owner ruling).

R8. ChatGPT items that add safety, medical or legal warnings, or generic stop lines, are rejected (OD-2026-12-02-017; L1 SAFETY). The book's own method lines stay as the method, not as warnings:
- the buffering 15% end point;
- "stop the set on any velocity loss";
- the cool-down symptom screen after head contact.

R9 (added 2026-12-15 23:2xZ, after BT-DISPOSITION-2 SB-5). The sparring day's round count is shown as information, not as a prescription, under owner ruling PK-68 ("the camp and weekly round counts and the spine's weekly ceilings both stand, shown as information").
- The step may build its clock on the book's figure (6 x 2 min). It must say, in a few words, that this is the book's figure and that the coach sets the rounds.
- The library's line that it prescribes no round count stays as the drill's own text. It does not remove the book's figure.

R10 (added 2026-12-15 ~23:50Z; corrects R9 and my earlier PK-68 summary). PK-68 has two owner answers in OWNER_DECISIONS.md:
- the first, at line 8345 of the 470ea387 mirror (line 8542 on main 7a419e1b): "the camp and weekly round counts and the spine's weekly ceilings both stand, shown as information, decided at 'Final owner acceptance review'";
- the final-review answer, which replaces the decided-at-final-review part, at line 8499 of the 470ea387 mirror (line 8696 on main 7a419e1b) (Jason, 2026-11-08, A-60): "the spine ceiling of 8 hard rounds a week governs in every week, camp included; Long Road weekly counts are all sparring rounds, all types; rounds above 8 need a coach override with its reason logged."
So:
- The ceiling of 8 hard rounds a week GOVERNS. It is never labelled information. A page that counts hard rounds says that above 8 needs the coach's override with its reason logged.
- The Long Road's weekly and camp counts (rounds a week, sessions a week, hard rounds by block or camp week, the 20-35 camp total) stay information. They count all sparring rounds, all types.
- R9 stands for the session's own round count: the coach sets the rounds.

R11 (added 2026-12-16 ~00:50Z). Filming follows owner ruling OD-2026-12-14-010 item 3 (main 7a419e1b, OWNER_DECISIONS.md:918): "Filming of bag work and sparring uses the gym's own phones or tablets only. Clips are watched on the spot, then deleted, or put in the app if the coach wants to keep one. Not the athlete's phone and not the coach's."
- Every page that films (pages 9, 11, 13 and 14 as of round 5) names the gym's own phone or tablet as the device, not "a camera" or "a phone".
- A clip kept for a later session goes into the app. Otherwise it is deleted before leaving.
- The film review page plays the clips from the app.
- This applies to partner drills filmed for a debrief too, so every page treats filming the same way.
- The checkers before R11 read OWNER_DECISIONS at 470ea387, which predates this ruling. From round 5 on, checkers read main's copy, saved at scratchpad\bt\main-7a419e1b\OWNER_DECISIONS.md. Main's seed data is unchanged since ccd81fe7, per the gh compare of ccd81fe7...7a419e1b.

R12 (2026-12-16, after BT-CHECK-9-LEDGER FIX 4). Every typed step becomes a library drill, as Jason ruled:
- OD-2026-11-19-030 (OW26-05): "B: Turn typed lines into library drills".
- OW27-09: "B: A new drill for every line". Main OWNER_DECISIONS :5234 and :5020-5028.

Why this matters (OBSERVED, apps/web/src/server/pilot/classPlans.ts:101-111 on main 2f365279): a template that mixes drills with typed steps counts its typed steps as refused, so it cannot be issued. Only an all-typed template is "coach_run" (OD-2026-11-15-001).

How to apply it:
- Each typed line gets a new AI-draft drill in PPBF words, even where the library already holds a similar drill.
- The step links that new drill.
- Earlier batches (y48, Phase 1) have 0 typed steps. Block Templates had 17 and the camp 51.

R13 (2026-12-16). BT-CHECK-9-LEDGER FIX 3. D-PK72-3 (PK-72, Jason 2026-11-02: "on each drill the owner's check, stop-or-regress line and log ... the Long Road prescription staying the starting default") reaches every page that links a drill carrying it. The page tells the coach to run the linked drill's check and log, using the checker's words where they fit. Generic stop lines stay off the steps (OD-2026-12-02-017).

R14 (2026-12-16, after BT-CHECK-11-LEDGER FIX 2 and NOTE 1). PK-72 reads "on each drill the owner's check, stop-or-regress line and log". This means every new physical-preparation or conditioning drill carries all three in the drill record itself: warm-ups, robustness work, cool-downs and lifts. The step does not repeat them, so step lengths do not change.
- The stop line is a technique or intent stop, for example the kind intent_drift or technique_degradation.
- It is never a generic or safety stop (OD-2026-12-02-017).
- The seed's matching drill gives the wording where one exists. For the robustness drill this is W-PHYS-04-A.
- The rule applies to both plans' new drills.

R15 (2026-12-16, BT-CHECK-11-LEDGER FIX 1). Q-15 (Jason, 2026-10-25): "the Long Road absolute sparring ceiling is an overridable default on every stage with sparring". Q-24 adds: "only value defaults are overridable per athlete, with a reason; ... information rows are shown, not overridden".
- Where a page prints the 9.5 lines, it says which of them the seed marks as overridable defaults (D-Q15). An override of one of those is logged with its reason.
- The other 9.5 lines stay as printed.

R16 (2026-12-16, resolves the BT-CHECK-12-LEDGER CONFLICT; corrects R10). R10 was too broad where it called "sessions a week" and "the 20-35 camp total" information.
- Q-15 (Jason, 2026-10-25) says "the Long Road absolute sparring ceiling is an overridable default on every stage with sparring". The seed, built 2026-11-09 after PK-68's final answer, stores both lines as default_rule rows with the constraint sparring_absolute_ceiling and labels them D-Q15: dft_88fad26b0a525b "max 2 sparring sessions/wk" and dft_d4da7596a3a287 "total hard rounds per 8-week camp 20-35", on T2 and PR1-PR5.
- So both lines are overridable defaults, and an override of either is logged with its reason (Q-15, Q-24). Q-24's "information rows are shown, not overridden" is not cited for them.
- Still in force from R10:
  - The ceiling of 8 hard rounds a week governs (PK-68 final).
  - The Long Road's weekly and per-block round counts stay information and count all sparring rounds, all types (PK-68).
  - R9: the coach sets a session's own rounds.
- The camp pages already follow this. Both plans must read the same way.
- Also: a page that prints the ceilings on the pro stages (PR1-PR5) shows the pro practice beside them, labelled as convention ("Pro sparring defaults"; seed reference dft_0f3979b2fd2781). Contact pages say a hard incident is recorded in the app (Q-16). The record exists on main 2a7702bd as apps/web/src/server/pilot/sparringIncidents.ts (OBSERVED).

R17 (2026-12-16, resolves BT-CHECK-13-LEDGER CONFLICTs A and B; withdraws part of round 7b). Applies to both plans.
- A. The book's own stop and reduction lines are page content. They are not "generic stop lines".
  - OD-2026-12-02-017 governs drill records: it strips copied generic text and sets the one universal injury stop. Round 7b's reading, which extended it to the book's lines on a page, is withdrawn.
  - D-PK82-5 says "every Long Road stop and reduction line stays". RULES s0 says "nothing is withheld".
  - So a sparring page carries the book's 9.6.5 stop criteria and 9.6.6 item 4 (what a positive symptom screen means), in the book's words.
  - Still no invented or boilerplate safety line.
- B. D-PK82-6 says "before main work the coach runs the owner's fast readiness scan and adjusts the session". D-PK82-5 says "a session is downgraded at once when structure breaks". Both are owner rules for every session, so every training page carries both. Rest and off days are exempt. Writing them once (round 7b) is withdrawn for these two.
  - Where a page's first step links a new warm-up drill, the drill record carries them, in the R14 style.
  - Where it links a committed seed drill, the step text carries a short clause.
- D-PK82-1 (corrections and cues) and D-PK82-4 (readiness gates before higher demand) stay written once. They govern how a coach decides, not a step to run.

R18 (2026-12-16, resolves camp round 6 CONFLICT flag 1; applies to both plans). The 1,500-character notes cap and the 720-character step cap are this build's own conventions, chosen for readability. Neither comes from the app.
- OBSERVED on main 2a7702bd: the database columns coach_notes and coach_note are unbounded "text" (infra/azure/pilot_slice_postgres_workout_templates_v2_migration.sql:56 and :82).
- OBSERVED on main 2a7702bd: the importer's text() column takes no length limit (contentImport/specs/common.ts:62).
- No owner ruling sets either cap; the search was not exhaustive.
- So a sparring page that prints §9.6.5 in its notes may run to 1,950 characters, so that the stop list is read before the rounds.
- Every other page keeps 1,500.
- Steps keep 720.
- The sheet discloses the raised cap with a SET BY THIS BUILD line.

R17 B clarified (2026-12-16, after BT-CHECK-14-LEDGER FIX 1 and 2). The owner's words are "apply in every session" and "before main work", so the unit is the session, not the page.
- Every session on a page gets both the scan and the downgrade before its main work. That includes each half of a two-session day.
- They go in that session's first step, or in the record of the new warm-up drill that step links.
- A downgrade that appears only on a later finisher does not count.
- Applies to both plans.

R19 (2026-12-16). RULES s1 (OD-2026-11-10-001) asks for who overrode and why. So a page line about logging an override says "logged with who and why". Applies to both plans.

R17 B placement (2026-12-16, after round 14 flag 1). The owner's test is "before main work".
- The scan and the downgrade go in the session's first step, or in the warm-up steps that follow it before any main work, or in the record of the new warm-up drill those steps link.
- An arrival or setup step that comes before the warm-up does not have to carry them. Page 13 step 2 is accepted.
- Owner quotes are never reworded. PK-68's own words "with its reason logged" stay as quoted; R19 governs only our own page text.

R20 (2026-12-16, after BT-CHECK-15-LEDGER FIX 1-3; applies to both plans)
- A. D-PK77-4 goes beside every printed §9.6.5 list. Its owner text, from the seed (D-PK77-4, Jason 2026-11-03), is: "beside the Long Road stop and reduce lines, the work is downgraded at once when fatigue is erasing decisions and a block ends when the room can no longer perform the intended lesson".
  - Print it right after the list, both halves, labelled as the owner's (D-PK77-4).
  - Pages: BT page 13; camp pages 5, 6, 11, 12 and 15.
- B. PN-04: "the Stiller et al. 2014 and Boxing News camp descriptions are shown with their sources". Every printed "Pro convention" line carries "(Stiller et al. 2014)", the source the seed gives (dft_0f3979b2fd2781). A line that prints the Boxing News camp account carries that source too.
- C. The block-end half of D-PK77-4 and D-PK82-5 goes on every conditioning block that has no stop line of its own.
- D. The R18 cap is amended. A sparring page that prints §9.6.5 with D-PK77-4 beside it may run its notes to 2,150 characters.
  - This is our own convention. The database and importer are unbounded (R18).
  - Every other page keeps 1,500, and steps keep 720.
  - Disclose the change in the SET BY line.

R20 A scope (2026-12-16, round 15 flag 2): the seed's exact D-PK77-4 words are required only on the line printed right after a §9.6.5 list. The owner's downgrade or block-end lines elsewhere (BT pages 1, 4, 8, 9, 11 and 12, and the camp's) keep their current wording, which gives the ruling's substance. The block-end clause may read "a block ends" or "the block stops".

R21 (2026-12-16, round 16 placement question, option A). Under D-PK77-4, "beside every Long Road stop line" is met if the owner's downgrade and block-end line appears in any of these places:
- the same step;
- the linked drill's record;
- the page's notes.
Where a page has neither half in any of those places, add the owner line to the step that carries the book's stop line (BT pages 8 and 12, step 2).
Seed drill records are never edited.
K53 and C32 check every book stop line in a step or in its linked seed drill record, and accept the owner line in the step, the record or the notes.
Applies to both plans. Rulings checkers do not flag notes placement.

R22 (2026-12-16, round 16 flag 2). Under D-PK74-5, "simple cooldown movement ... walking and controlled breathing", a cool-down meets the rule when it has walking or easy movement plus controlled or slow breathing. These can be in the step or in its linked drill's record. Applies to both plans.

R23 (2026-12-16, after BT-CHECK-19-LEDGER; both plans):
- PN-03 (main :8364, "show a second line, RULE (a requirement on the USA Boxing route), beside their label"): the D-Q15 defaults line on a page that prints the head-injury RULE line also names their evidence label, "CONVENTION, RULES s4". Apply the checker's words.
- Filming consent: OD-2026-10-04-003 and OD-2026-10-05-016, -021 and -022 act in the app (staff-only tagged clips, playback, retraction, scan). OD-2026-12-14-010 accepted the page's clip sentence ("Put the clip in the app ... or delete it before you leave") and kept those rulings unchanged. Pages add no consent clause; ledger rows read DOES NOT REACH with that reason. Checkers do not raise it.
- R23 correction (camp round 11 flag 3): OD-2026-10-04-003 is printed on pages ("tagged clips are staff only") and stays ALREADY APPLIED where a page prints it. Only OD-2026-10-05-016, -021 and -022 read DOES NOT REACH. The reason's source, OD-2026-12-14-010, was re-read at main :922: "The consent rulings for filming are unchanged (OD-2026-10-04-003, OD-2026-10-05-016, -021, -022)."

R24 (2026-12-16, after BT-CHECK-20 and BT-CHECK-20-LEDGER):
- BT-CHECK-20 (pages and drills) found 0 FIX and 0 NOTE on the bytes in bt-round20-files.sha256. A copy of those bytes is kept in the scratchpad at bt\checked20\.
- D-PK77-1 (main :8647): page 14 names the owner's six KPIs in its notes, as simple counts or simple quality ratings, in the checker's words. Both of page 14's steps link seed drills, which this build never edits, and step 2 is at 708 of 720. So page 14's notes cap rises to 1,700, as R20 D did for page 13, with a SET BY line saying so. The caps are this build's own convention; the database and importer have no limit.
- OD-2026-11-16-003 is split: "#1 room" is applied on page 14; the drill, footage and scale half stays DOES NOT REACH.
- After round 20: a full fresh ledger check. The page side gets a delta check, which confirms that every cell outside round 20's changes is byte-identical to checked20 and reviews the changed cells. A FIX from either check means full checks again.

R25 (2026-12-16, after BT-CHECK-21-DELTA and BT-CHECK-21-LEDGER):
- Q-14 (main :8219, "A pro override with a missing signed release or acknowledgment saves with a note") reaches every page that prints the pro release rule. BT-CHECK-11 and -15 read it as app behaviour; BT-CHECK-21-LEDGER read "only with" as a block the app does not make. The camp already prints "a missing one saves with a note". This ruling settles the disagreement: page 13 step 1 uses the checker's 720-character text, and checkers do not reopen it.
- BT-CHECK-21-DELTA FIX 1: page 13's cap line on the sheet names page 14's 1,700.
- After round 21: a delta check of the pages against checked21 (scratchpad bt\checked21\) and a full ledger check. Page-side checks found 0 FIX in BT-CHECK-19 and -20, so the pages get a delta check; the ledger, where the findings have come from, gets a full check.

R26 (2026-12-16, after BT-CHECK-22-DELTA: 0 FIX, 0 NOTE; and BT-CHECK-22-LEDGER: 0 FIX, 3 NOTEs):
- READY. Both checks found 0 FIX on the bytes in bt-round22-files.sha256 (copy at scratchpad bt\checked22\). With BT-CHECK-20's full page check (0 FIX, 0 NOTE) and the delta checks since then, Block Templates meets readiness and the OD-2026-11-15-011 pair.
- Q-63 (main :8523, the B2 sign-offs on the LR-061 session): "the others none" sets contact for that session's records, the seed's wtp_bc964fe230d8f3. It does not change Corner Escape's library levels, which carry no D-OQ63 label and are all light_technical. A page step that links Corner Escape keeps its library level (page 9 step 10 here; camp pages 5 and 6 step 14). The ledger's reason changes to the checker's words; K7 is not the reason. Checkers do not reopen this.
- Pro sparring ceilings: the camp's reading holds for both plans. The row is DOES NOT REACH, replaced by the 2026-10-24 Pro sparring defaults, whose row carries page 13's text.
- Round 22 is a ledger-only polish: the three NOTEs, plus comment-only lines in build_bt.py. Every page and drill output must stay byte-identical to checked22. One fresh delta checker reviews the changed ledger rows; a FIX sends Block Templates back to full checks.
- R26 addendum (round 22b): the writer flagged that the sheet's page 13 OWNER line (BT-SHEET.md:408, built at build_bt.py:932) and the :885 comment still credit the replaced 10-23 ruling. The words they credit to it are "until pro-specific numbers are found". Main :8158 (Pro sparring defaults, 2026-10-24) reads "the Long Road amateur ceilings stay as defaults, with typical pro practice shown beside them as convention". So the sheet line drops the 10-23 cite, and its words "until pro-specific numbers are found", and credits the defaults to the 10-24 ruling in that ruling's words. Only BT-SHEET.md and comments may change; the 8 drafts stay byte-identical to checked22. The round-22 delta checker reviews this line too.

R27 (2026-12-16, after BT-CHECK-23-DELTA: 0 FIX, 2 NOTEs):
- FINAL. The polish delta check found 0 FIX on the bytes in bt-round23-files.sha256, copied as bt-final-files.sha256. Block Templates is final on those bytes.
- Its two NOTEs are change-log wording in the ledger's round-22 and 22b sections. They are left as they are and listed in the hand-off. No row, page or drill is affected. NOTE 1 says "8 drafts" where there are 7 CSV drafts plus BT-SHEET.md. NOTE 2 leaves out the added "and" on sheet :408.
- Correction to the R26 addendum: "the 8 drafts" means the 7 bt-*-DRAFT.csv files. With BT-SHEET.md that makes 8 outputs.
