STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: PL2 — find, check and plan the load of the youth 5-day and 6-day weigh-in sheets (DOC-154; OD-2026-11-16-004 ruling 2)
DATE: 2026-11-28
ASKED BY: Jason, 2026-11-28 (prompt "PL2" written by Backbone Overwatch 35, working/overwatch/NEXT_SESSION_PROMPTS.md)

Repo citations are path:line at mirror 9b447f44 (checked in 3.1). Backbone citations are the frozen OneDrive folder PPBF-AI-Lanes\Research\Backbone (manifest sha256[:16] 38b52df4c2d8d7a1). Plan only: no code, no schema, no decision.

## 1. Answer

- The "5-day and 6-day sheets" are DOC-154's two fight-week weigh-in checklists (Day −5 or −6 to Day −1), not training-week plans. They are PPBF's own material, made on 2 February 2026. The 6-day sheet is in Library Intake R01; the 5-day sheet is only on the OpsHub SharePoint site.
- Both were read item by item on 2026-11-16, and the files checked here are unchanged. New: the R01 ".docx" named as the 6-day sheet actually holds a different, hand-typed fight-day warm-up sheet.
- Best fit: add them, word for word, to the DOC-154 library track that is already loaded, as sheets 3 and 4. No workout templates are needed, so nothing needs an AI draft.
- Ruling 2's three notes can follow, but the ACSM note cannot be copied word for word into the public code (publisher copyright; OD-2026-10-02-013). A short line in PPBF's own words is proposed instead.
- 4 questions for Jason and 3 for App Overwatch (section 2).

## 2. Recommendation and questions

Options for Jason:
- **A (Recommended):** load in two parts: Part A the sheet text (DOC-154 sheets 3 and 4), then Part B ruling 2's three notes. Both wait for answers to J1–J3. The warm-up sheet is catalogued on its own (J4).
- **B:** Part A only now. Hold ruling 2's notes until the private excerpt path (research lane R8) can carry the ACSM sentence itself.
- **C:** turn the Day rows into workout templates (11 templates, 44 AI-drafted cells; reverses CD-Q01 A).

**QUESTION FOR Jason (J1): how the sheets load**
Official: The 5-days and 6-days sheets count as DOC-154 (OD-2026-11-16-002, OW25-20 A). Q-195 A (D-OQ195) gives "one verbatim library track per document; no drill, session, block or catalog row" (OWNER_DECISIONS.md:5963), and CD-Q01 A gives "DOC-154 one track, each sheet a group verbatim" (Backbone working/OPEN_QUESTIONS.md:2382). Options:
1. "A: Sheets 3 and 4 of the DOC-154 library track, verbatim (Recommended)": no template, item, drill or block; nothing AI-drafted.
2. "B: Fight-week workout templates": one per Day row, 11 templates. Their 44 required cells (session type, difficulty, minutes, intent) would be AI-drafted under answer 2. The sheets give no minutes, so the durations would be UNVERIFIED. Reverses CD-Q01 A for these sheets.
3. "C: Both".
Plain: Should the two checklists appear as read-only sheets in the coach Library beside the other fight-week sheets, or be turned into sessions a coach can issue?
Checked, not answered in: OWNER_DECISIONS.md OD-2026-11-16-002, OD-2026-11-16-004; Backbone working/OPEN_QUESTIONS.md:2382.

**QUESTION FOR Jason (J2): where the lane reads the 5-day sheet**
Official: The 5-days sheet is at SharePoint PPBFOperationsHub/Shared Documents/COACH__Standards/5_Days_Out_Weigh_In_Checklist.pdf. It is not in Library Intake or the Backbone (filename searches, 3.3). No build lane has been shown to read OpsHub: the 2026-11-16 read needed a Microsoft 365 approval card. Options:
1. "A: You copy it into Library Intake\R01 - Boxing and Athlete Development\ (Recommended)": the 6-days sheet and the two loaded sheets are already there.
2. "B: Approve one Microsoft 365 read by the lane".
3. "C: The lane uses the script copy in the 2026-11-16 finding": connector text sha256[:16] 42d43c288b1f4ab2, labelled REPORTED (second-hand).
Plain: The 5-day sheet is only on the OpsHub site, which the build lanes may not be able to open. Can you drop a copy next to the 6-day sheet?
Checked, not answered in: OD-2026-11-16-002 (that read was for research, not for a lane).

**QUESTION FOR Jason (J3): wording of the ACSM minors note**
Official: Ruling 2 shows "the frozen ACSM minors line (D-PK47)" beside the salt, carb and "No extreme weight cutting" lines. That frozen line is a sentence of the ACSM 2021 consensus statement (publisher copyright). OD-2026-10-02-013 answer 2A keeps licensed excerpts "in the database only, never in the public code repository". The repo holds only the youth default's own Backbone wording (3.6). Options:
1. "A: One short PPBF-worded line, AI-drafted and labelled (Recommended)". Example draft (INFERRED paraphrase, for review): "For under-18s, the ACSM 2021 consensus discourages any weight making (all weight-category sports, partly boxing)." Source keys: EXT-ACSM-2021 Table 6 and the youth default youth_weight_making_information. The library page is read-only, so the lane's reviewers or you check the line before merge; a coach cannot edit it in the app.
2. "B: Show the youth default's own wording as is": it describes the guidance rather than stating it.
3. "C: Quote the ACSM sentence after the private excerpt path exists" (research lane R8).
Plain: The exact ACSM sentence is copyrighted, and your rule keeps such text out of the public code. Should the app show a short line in PPBF's own words that says the same thing?
Checked, not answered in: OD-2026-11-16-004; OD-2026-10-02-013; DECISION_REGISTER.json D-PK47.

**QUESTION FOR Jason (J4): the misnamed warm-up file**
Official: Library Intake R01 "6_Days_Out_Weigh_In_Checklist_USA_Boxing.docx" does not hold the 6-days checklist. It holds a "Fight Day Warm up" sheet: 40 lines of warm-up moves, shadow and mitt countdowns, five mitt combinations and stretches. A person's account last saved it on 2026-02-06 (name not copied). It is in neither the Backbone nor the repo. Options:
1. "A: Own DOC number at the next inventory pass; not in this lane (Recommended)".
2. "B: Load it in this lane as DOC-154 sheet 5".
3. "C: Leave it unlisted".
Plain: A file named like the 6-day checklist is really a fight-day warm-up someone at the gym typed. Should it be catalogued on its own later?
Checked, not answered in: OD-2026-11-16-002 (names a 6-days DOCX in another folder, unopened).

**QUESTION FOR App Overwatch (O1): where the new rows go**
Official: The DOC-154 track is committed as version 1 (seed_training_tracks.csv:31), written by lane YR's exporter. That exporter refuses on rerun to overwrite a row edited in the repo (YOUTH_RECREATIONAL_PROVENANCE.md:10) and expects 2 notes (exporter :80). Options:
1. "A: A new version of the DOC-154 track carrying sheets 1–4 and all notes (Recommended)": lane YR's v1 row and tests stay byte-identical. The Library shows only the current version (classPlans.ts:31-39). Not checked: whether the content loader plans a next track version as it does for scripts (yrContentPackage.pg.test.ts:303).
2. "B: Edit the v1 row in place": update lane YR's exporter, EXPECTED_COUNTS.besideLines and its three test files.
3. "C: A separate library track for the two weigh-in sheets": departs from CD-Q01 A "DOC-154 one track", which is Jason's to change.
Plain: Add the sheets as a new version of the fight-week track rather than rewrite the row the last lane made.

**QUESTION FOR App Overwatch (O2): which note goes beside which line**
Official: Ruling 2 says the three lines are shown "each beside its sheet line" but does not pair them. The OW25-24 card text lists "Avoid salty / fried foods" (OWNER_DECISIONS.md:4136); the ruling text does not (:4151). Options:
1. "A: Follow the ruling text (Recommended)": Day −4 salt line: "Sodium matters" and the minors note. Day −3 carb line: the minors note. "No extreme weight cutting": the minors note. Day −1 "REST / WEIGH-IN": the USA Boxing line as ruling 1 words it. That is 5 per sheet, 10 in all.
2. "B: Option A plus 'Avoid salty / fried foods'" ("Sodium matters" and the minors note): 7 per sheet, 14 in all. Card Jason first, since the ruling text omits that line.
3. "C: All three notes beside every named line".
Plain: Which guidance note sits next to which sheet line, and does "avoid salty/fried foods" get one?

**QUESTION FOR App Overwatch (O3): load path**
Official: FROZEN.md:7 says every later change is made in the app repo; lane YR's exporter reads only files hashed in FREEZE_MANIFEST.json (exporter :16-18). Options:
1. "A: A repo-side load of the two sheets (Recommended)": copies each line verbatim by script from the named source files, records their sha256 and stops on a mismatch. Kept apart from the frozen exporter.
2. "B: Give lane YR's exporter a non-frozen input": breaks its hashed-input rule.
Plain: Load the two sheets with their own small step instead of bending the frozen exporter's rule.

## 3. Findings

### 3.1 Checks before the work
- Mirror HEAD 9b447f4402b50672e1e0b1d6c4384e9b186f90ea (2026-11-28 17:24 −0500); a54dcfe7 is its ancestor, so the mirror is at or past the required commit. OBSERVED (git log -1; git merge-base --is-ancestor, exit 0).
- Backbone FREEZE_MANIFEST.json hashes to 38b52df4c2d8d7a1, the value lane YR exported from. OBSERVED. The 1,056 frozen files were not re-hashed one by one.
- Registry (2026-08-07, 1,193 claims): no claim covers these sheets. Related claims: A5-128 (rapid weight loss in 25%–94% of child and adolescent combat athletes; systematic review; partly boxing; doi:10.1186/s40337-022-00595-w) and A6-024 (USA Boxing daily weigh-ins; rulebook; boxing). Most youth-volume claims are transferred from other sports (B3-053, B1-070). OBSERVED (script search of the CSV).
- REDUNDANCY: the item-by-item reading of both sheets is already in findings/2026-11-16-doc041-kpi-scorecards-and-doc154-weigh-in-v2.md (sha256[:16] 52e3b49337a4be98, sections 3.5 and A3–A10). It is reused here, not redone.
- New in this file: the R01 DOCX mismatch (3.3); the load plan (section 4); the ACSM copyright conflict (3.6); the card-versus-ruling gap on "Avoid salty / fried foods" (3.6); the overlap in Overwatch 35's list (3.8); the DOC-153 weekly packets ruled out (3.8).

### 3.2 The ruling and where the lane stands
- "Ruling 2" is OD-2026-11-16-004 ruling 2 (OW25-24 A). Its text: on the 5-days and 6-days sheets, beside the "excess salt", "slightly lower carbs" / "Slightly reduce carbs", "No extreme weight cutting" and Day −1 "REST / WEIGH-IN" lines, "the app shows the frozen ACSM minors line (D-PK47), the 'Sodium matters' hydration line and the USA Boxing day-of weigh-in line, each beside its sheet line". Ruling 3 says this "rides with the lane that loads the fight-week sheets (Backbone ACTIONS A-94)". OWNER_DECISIONS.md:4117, 4151-4152. OBSERVED.
- Lane YR placed ruling 1's USA Boxing line beside both frozen Thursday lines. It left ruling 2 waiting because "those sheets are not in the frozen Backbone". YOUTH_RECREATIONAL_PROVENANCE.md:52-60; ACTIVE_WORK.md:175. OBSERVED.
- Lane order: OD-2026-11-17-006 ruling 3 puts "the 5-day and 6-day weigh-in sheets" after the database-timeouts lane, Rule 6 and dependabot, with at most two build lanes (OWNER_DECISIONS.md:3855). Jason's "5 do it" (2026-11-28) makes the load App Overwatch's (TO_APP_OVERWATCH.md:246, Backbone working/overwatch). REPORTED. Whether the earlier lanes are finished was not checked.
- Answer 2 ("but they can still use them and edit") was read by Overwatch 35 as being about the AI-drafted drills (TO_APP_OVERWATCH.md:243). Applying it to these sheets is INFERRED.

### 3.3 The sheets found
| Sheet | Where | Date, version | Who wrote it | Label |
|---|---|---|---|---|
| 5-days (23 items) | SharePoint PPBFOperationsHub/Shared Documents/COACH__Standards/5_Days_Out_Weigh_In_Checklist.pdf; a same-name copy in the admin OneDrive folder "Microsoft Copilot Chat Files"; the v69 inventory names ATH__Development (location conflict C6) | modified 2026-02-02 18:08:26 UTC; no version line | DOC-154, PPBF owner material (see below) | REPORTED (2026-11-16 finding v2, 3.5 and A3-A4) |
| 6-days PDF (24 items) | Library Intake\R01 - Boxing and Athlete Development\6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf | sha256[:16] 0a644d4388988c95, 2,892 bytes, 1 page; ReportLab; created 2026-02-02 18:11:08 UTC; no version or date line in the text | as above | OBSERVED (hash, metadata, text parse here; matches the 2026-11-16 hash) |
| 6-days DOCX | same R01 folder, .docx | sha256[:16] fa06afaf9a366ace, 28,272 bytes; created by python-docx, last saved 2026-02-06 17:49 UTC by a person's account | not the checklist: a "Fight Day Warm up" sheet (J4) | OBSERVED |
| Loaded sheets 1-2 | R01 Fight_Week_Checklist_USA_Boxing.pdf, Fight_Week_One_Page_USA_Boxing.pdf | sha256[:16] e8c59a8430f977b0 and 040764c4a6b64c80, unchanged since the Cowork handover (Backbone working/cowork-docs-draft-2026-11-09/HANDOVER.md:76-77); ReportLab, 2026-02-02 17:41 and 17:40 UTC | PPBF owner-authored (D-OQ196) | OBSERVED |

- Not in Library Intake: no file named for the 5-days sheet among 1,040 files (filename search). Not in the frozen Backbone either: no filename match among the 616 data/ files or the 503 files in inputs/, docs/, working/ and parked/, and no data/ record names it except the DOC-154 gap line. The frozen DOC-154 record lists it as a gap ("in SharePoint OpsHub only and was not opened", trk_98f1b755dce913.json gaps). OBSERVED.
- Authorship: DOC-154 carries "PPBF owner-authored", CONVENTION, and its "USA Boxing" title words are "their own text, not RULE" (CD-Q02 A, Backbone working/OPEN_QUESTIONS.md:2392). The track's sources include Jason's "owner youth material DOC-151 to DOC-155" (RULES s9). The 6-days sheet counts as DOC-154 (OD-2026-11-16-002 ruling 2, OWNER_DECISIONS.md:4238). OBSERVED.
- The three PDFs checked here (sheets 1-2 and 6-days) were all made by ReportLab within 30 minutes 13 seconds on 2026-02-02 (17:40:55 to 18:11:08 UTC, metadata). The 5-days file was modified at 18:08:26 the same day (REPORTED), and copies sit in a "Microsoft Copilot Chat Files" folder. The sheets were likely generated with an AI chat tool for PPBF. INFERRED.
- One web search for the sheet's title wording found no published USA Boxing document that matches. No evidence found of outside text (searched: one query on the title phrase), so OD-2026-10-02-013 does not appear to hold the sheets back. INFERRED; not exhaustive.

### 3.4 What is loaded now, and how the two sheets map
- Committed DOC-154 row (seed_training_tracks.csv:31): version 1; groups "DOC-154 sheet 1" (25 blocks) and "DOC-154 sheet 2" (19 blocks); 2 notes (the USA Boxing line at sheet 1 block 5 and sheet 2 block 10); stages Y2-Y5. OBSERVED (script read).
- No workout template or item cites DOC-154 (0 of 144 templates, 0 of 665 items in apps/web/seed-data/workout-templates/). OBSERVED.
- Frozen pattern (trk_98f1b755dce913.json): each sheet is one group with its lines verbatim in order, as text, checkbox or sub-heading blocks, plus a source line and a storage line. OBSERVED.
- Mapped the same way: sheet 3 (5-days) would be about 23 blocks and sheet 4 (6-days) about 24: 2 header lines, 4 sub-headings, the Day rows, 5 + 4 checkboxes and 3 bullets. INFERRED (counted here; the lane's script copy decides).
- The Library page already shows any number of notes under one line and never drops a note it cannot place (apps/web/app/coach/library/page.tsx:242, 258, 279-284, 307, 323-328). The checkbox is a glyph, not an input (:272). OBSERVED. So Part B likely needs no screen change. INFERRED.

### 3.5 What is blank, and where an AI draft would come in
- Sheet text: nothing blank. The header's five fields (Athlete, Weight Class, Target Weight, Weigh-In Date, Bout Date) are blank lines by design, kept as printed, as the frozen record does for sheets 1-2 (trk_98f1b755dce913.json gaps). OBSERVED. Filling them would invent athlete data, including minors' weights (pack 02 "no invented data"). INFERRED.
- Route J1-A: 0 AI-drafted cells. The only new wording is the ACSM note, if J3-A. INFERRED.
- Route J1-B: 11 templates × 4 required fields = 44 AI-drafted cells; the four fields stay required (ACTIVE_WORK.md:175). The sheets state no minutes, so durations would be UNVERIFIED. COMPUTED / INFERRED.

### 3.6 Ruling 2's three notes: where their text lives, and two conflicts
| Note | Text in the repo today | Label |
|---|---|---|
| USA Boxing day-of weigh-in | Committed; the Backbone's own sentence ("'Day-before' conflicts with USA Boxing 2026 Rule 11.1(2) …") with its excerpt-only caveat (exporter :102-108). It fits the new sheets' Day −1 only if weigh-in is the day before the bout, which their separate Weigh-In and Bout Date fields allow | OBSERVED / INFERRED (fit) |
| "Sodium matters" | Committed in the hydration default on all 18 stages, source LR-157 (seed_pathway_stage_defaults.csv:10). The Long Road is Jason's (ACTIVE_WORK.md:176) | OBSERVED |
| ACSM minors line (D-PK47) | D-PK47 makes it "one information entry on Y1-Y5" (DECISION_REGISTER.json). The committed entry youth_weight_making_information (Y2 at seed_pathway_stage_defaults.csv:1200) carries Backbone wording that describes the line, plus citations. The ACSM sentence is only in the frozen spine.json; no repo file has it (git grep) | OBSERVED |

- Conflict 1, copyright (J3). The ACSM 2021 statement (doi:10.1249/JSR.0000000000000831, PMID 33790193) is publisher copyright. A university repository lists the publisher's version as "License All rights reserved". OD-2026-10-02-013 answer 2A keeps licensed excerpts out of the public repository (OWNER_DECISIONS.md:12728-12729), and lane YR dropped all 469 research quotes for that reason (YOUTH_RECREATIONAL_PROVENANCE.md:29). OBSERVED (sources); INFERRED (that the frozen sentence falls under 2A). The evidence is transferred: all weight-category sports, partly boxing.
- Conflict 2, scope (O2). The card text named "Avoid salty / fried foods" (OWNER_DECISIONS.md:4136); the ruling text does not (:4151). OBSERVED; shown, not reconciled.

### 3.7 Conflicts with the loaded Thursday lines and the weigh-in line (shown, not reconciled)
| Point | Loaded sheets 1-2 | 5-days / 6-days sheets | USA Boxing note |
|---|---|---|---|
| Weigh-in day | "THURSDAY – REST / WEIGH-IN", then "FRIDAY – FIGHT DAY" | Day −1 "REST / WEIGH-IN"; separate Weigh-In and Bout Date fields; the title counts days out from weigh-in | weigh in on the day you box (read in excerpts only) |
| Rest content | weigh-in day: "Walk, Stretch, Rehydrate, Early sleep" | Day −2: "Very light movement only. Stretch, relax, early sleep." | — |
| After weigh-in | "Rehydrate" / "Rehydrate smart" | "Small sips after weigh-in" | — |
| Weight lines | none (blank Weight field) | salt, carbs, "No extreme weight cutting" | the minors note goes beside these (ruling 2) |
| Rounds | "Rounds: Youth (2 x 2 min)" with the CD-Q07 note | no rounds field | — |
Sources: seed_training_tracks.csv:31 (sheets 1-2), the 6-days PDF (OBSERVED), the 2026-11-16 finding A4-A7 (5-days, REPORTED), exporter :102-111. The day count is ambiguous: Day −1 is the weigh-in day, yet the title counts from weigh-in (INFERRED, as the 2026-11-16 finding A7).

Risk note: trimming salt and carbohydrate in the last days before a weigh-in are the usual water- and glycogen-cut steps for adult combat athletes (spine ISSN-08, ISSN-14, as cited in the 2026-11-16 finding A7; adults; transferred). On a youth sheet they can read as a cut, which is why ruling 2's notes sit beside them. INFERRED.

### 3.8 Other things found
- Overlap in Overwatch 35's list: its item "DOC-154's weigh-in checklist sheet … need Google Drive / SharePoint access" (BACKBONE_REMAINING_2026-11-28.md:27) is the same 5-days sheet as item 5, and it was read on 2026-11-16 (OWNER_DECISIONS.md:4240). Note 48 lists it as unanswered item 7 (TO_APP_OVERWATCH.md:249). OBSERVED; that the entry is stale is INFERRED.
- Youth weekly packets in Library Intake (R04 Punxsy_Prominence_Youth_Expanded_Weekly_Packet.pdf, R07 Punxsy_Prominence_Youth_Weekly_Packet_Mon-Thur.pdf) are DOC-153. Jason ruled DOC-153 "not converted" (D-PK31; Backbone working/merge-prep-2026-11-02/MERGE_PREP.md:254). They are not ruling 2's sheets. OBSERVED.
- The R98 copy of Fight_Week_Checklist has the same hash as R01 (e8c59a8430f977b0). OBSERVED.

## 4. What it could change in the app (proposals, not specs)

Parts a load lane could ship in (each a proposal for App Overwatch):
- **Part 0, decisions (no code):** J1-J4 and O1-O3. Part A needs J1, J2, O1 and O3. Part B also needs J3 and O2.
- **Part A, the sheet text:** "DOC-154 sheet 3" (5-days) and "DOC-154 sheet 4" (6-days), each line verbatim and in order, each with its source file and location, under the same owner label. Stages stay Y2-Y5. No template, item or drill.
- **Part B, ruling 2's notes:** 10 notes (O2-A) on sheets 3-4, each naming its sheet line, the ruling, its source key and any caveat, as the two existing notes do. Parts A and B can ship as one PR once J3 and O2 are answered. Part A alone can ship first.
- **Part C, check on the floor (no code):** a signed-in look at the Library on a phone and a kiosk tablet. Can the stacked notes under one line be read, are notes told apart by their word label and not by colour, and is kiosk body text at least 19.1 px (pack 02)?
- **Not in this lane:** the warm-up DOCX (J4); DOC-153 (D-PK31); a per-athlete fight-week tick list with a target weight (FUTURE: it would store minors' weight data, which is Jason's privacy decision; DRIFT if built here).

Tests to propose (names only):
1. Verbatim: every line of sheets 3-4 equals the source line, in order (23 and 24 items). A source hash mismatch stops the load.
2. Nothing else moves: sheets 1-2 and the 2 existing notes stay byte-identical, and lane YR's exporter rerun stays byte-identical (O1-A) or its counts are updated (O1-B).
3. Placement: each new note's sheet line equals the block at its place. The count is 10 (or 14 under O2-B), and the line keys are as paired.
4. Copyright guard: no committed file carries the ACSM sentence or any other held outside text (as lib/backbone-export-guards.mjs does for DOC-136).
5. Privacy: no names, dates of birth, weights or contact details in the rows; the header blanks stay as printed.
6. Page: the notes show under the right line on sheets 3-4, an unplaced note shows at the end, no warning colour appears, and the checkbox stays a glyph (extend page.test.tsx:134-152, 157, 210-226, 325).
7. Load on a gym that already has lane YR: only the DOC-154 change is planned, and the Library shows one current DOC-154 track (extend yrContentPackage.pg.test.ts:303, 344).

Design notes (look is free; pack 02 binds):
- Up to two notes may sit under the Day −4 line. Each already carries the word label "Shown beside the sheet" (page.tsx:80), so the state never relies on colour. One option: group a line's notes under one label to cut repetition on phones.
- Blank header fields stay visible blank lines, never "0" or a filled look (pack 02: an unknown value never looks complete or zero).

## 5. Gaps
- The 5-days sheet was not re-read: OpsHub SharePoint is outside this session's folders. Its text and date rest on the 2026-11-16 read (connector text 42d43c288b1f4ab2).
- The "Microsoft Copilot Chat Files" copies (5-days PDF, 6-days PDF and DOCX) were not opened (outside the granted folders); whether they match is UNVERIFIED.
- USA Boxing Rule 11 is still read only in excerpts (OD-2026-11-16-004 "Not ruled here").
- Not checked: whether the content loader plans a next version for tracks (O1); whether the lanes ahead of this one under OD-2026-11-17-006 are finished.
- Copyright checks: two web searches only, with no legal opinion. Who typed the warm-up DOCX: not identified, and not sought.
- The 30-minute check in INSTRUCTIONS.md (TO_BACKBONE.md; "ACK PROCEDURE 2026-11-24") was not done: this prompt allows one write.
- Not opened: any member, family or footage file. The amateur-pro exporter was not read.

## 6. Sources
- Repo, mirror 9b447f44: docs/current/ACTIVE_WORK.md:175-176; docs/current/OWNER_DECISIONS.md:123, 3826-3857 (OD-2026-11-17-006), 4117-4156 (OD-2026-11-16-004), 4203-4242 (OD-2026-11-16-002), 5963-5964 (Q-195 to Q-200), 12682-12741 (OD-2026-10-02-013); docs/backbone/YOUTH_RECREATIONAL_PROVENANCE.md:10, 29, 35-47, 50-61; docs/backbone/DECISION_REGISTER.json (D-PK47); apps/web/scripts/backbone-export-youth-recreational.mjs:16-18, 31-37, 75-81, 99-117, 394-409; apps/web/scripts/backbone-export-youth-recreational.test.ts:211, 274-298; apps/web/src/server/pilot/yrContentPackage.pg.test.ts:303, 344-352; apps/web/app/coach/library/page.tsx:11-17, 74-87, 230-290, 297-328; apps/web/app/coach/library/page.test.tsx:91, 134-157, 210-226, 301-307, 325; apps/web/src/server/pilot/classPlans.ts:31-39; apps/web/seed-data/training-tracks/seed_training_tracks.csv:31; apps/web/seed-data/pathway-catalog/seed_pathway_stage_defaults.csv:10, 1200; apps/web/seed-data/workout-templates/seed_workout_templates.csv, seed_workout_template_items.csv.
- Frozen Backbone (OneDrive PPBF-AI-Lanes\Research\Backbone): FROZEN.md:7, 9; FREEZE_MANIFEST.json (38b52df4c2d8d7a1); data/content/tracks/trk_98f1b755dce913.json (dcffd5f0fc07c7cf); data/spine/spine.json (c9a5b0158362c230); working/OPEN_QUESTIONS.md:2382, 2392; working/overwatch/ACTIONS.md:107 (A-94); working/cowork-docs-draft-2026-11-09/HANDOVER.md:76-77; working/merge-prep-2026-11-02/MERGE_PREP.md:254; working/overwatch/BACKBONE_REMAINING_2026-11-28.md:25, 27 (54f74cdee382fc20); working/overwatch/TO_APP_OVERWATCH.md:240-249.
- Library Intake R01 (read-only): 6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf and .docx; Fight_Week_Checklist_USA_Boxing.pdf; Fight_Week_One_Page_USA_Boxing.pdf; R98 duplicate.
- Findings: 2026-11-16-doc041-kpi-scorecards-and-doc154-weigh-in-v2.md (52e3b49337a4be98), sections 3.5, A3-A7.
- Knowledge pack: 02-DESIGN-WHAT-BINDS.md; registry CSV research-evidence-2026-08-07 (claims A5-128, A6-024, B3-053, B1-070).
- Outside: ACSM 2021 consensus, doi:10.1249/JSR.0000000000000831, PMID 33790193; publisher-licence listing https://acuresearchbank.acu.edu.au/item/8x899/acsm-expert-consensus-statement-on-weight-loss-in-weight-category-sports; title-phrase web search (no match).
