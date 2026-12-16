# Eight-week camp: coordinator rulings, round 1 (2026-12-16)

The coordinator (the workouts session) wrote these rulings. They are not Jason's. They are AI design choices made under OD-2026-12-11-005 ("AI finishes and approves everything … Jason reviews at the end of the build"), and each one goes on the sheet as a SET BY THIS BUILD line. The source is how-it-was-made\CAMP-DESIGN.md (sections 3 to 7). Section numbers below refer to that memo.

Carried over from BT-RULINGS-1.md unchanged:
- R2: book %1RM figures are labelled "(Long Road figure)"; a figure the book does not give is labelled [AI-H].
- R3: by-week doses and clocks are written out for every week.
- R4: no clock may clash with "until HR under 120".
- R7: drill names stay.
- R8: no added warnings; the book's method lines stay as method.
- R9: the coach sets the rounds; the book's round figures are information.
- R10: the ceiling of 8 hard rounds a week governs every week, camp included, and going above it needs the coach's override with its reason logged (PK-68 final answer, main OWNER_DECISIONS.md:8696). The other Long Road counts are information and count all sparring rounds, all types.
- R11 and OD-2026-10-04-003: filming is on the gym's own phone or tablet; clips are deleted or put in the app; tagged clips are staff only; the coach plays them.
- Evaluate → Reset: the last step of every 1.8.1-shaped skill session, inside the cool-down (D-PK63, Q-57, main :8507, :8514).

Decisions:
- CD1, A2. Role day pages Day 1 to Day 7, reused across weeks 1 to 7, with each week's dose written out. A separate page only where the drill or the book's session sheet changes. Week 8 pages by days out. The bout-day page wtp_c0c9286e8bc870 is revised as a new version on the same lineage.
- CD2. Pages are named "Day 1" to "Day 7", and week 8 by days out. The sparring anchor is Day 6. The coach starts the plan 55 days before bout day.
- CD3. A constrained-live session counts as a sparring session for the two-a-week and no-consecutive-days rules. Q-69 makes constrained-live rounds controlled_sparring.
- CD4. Weeks 3 and 4: one buffering session plus the HIIT or speed-endurance session. The second buffering session is dropped under PK-67 (heavy sparring weeks), applied by principle. The page shows the book's week line and says the coach may restore it, and on which slot.
- CD5. LR-235 governs the week 7 and 8 counts. LR-080's taper rows are shown beside them as information, by the principle of Q-66.
- CD6. The Day 2 session stays at Stage 6 or below in weeks 4 to 6. All hard rounds (Stages 7 and 8) sit in the Day 6 anchor.
- CD7. Week 8 keeps one full rest day, at 5 days out, because of the book's weekly rest-day line (LR:2086). LR-080's band content runs on days 7 and 6. The book's "session every day" reading is shown as information.
- CD8. Bout day:
  - Add §11's "full cervical pre-activation" inside the joint-prep row.
  - Add a late-call line, labelled SET BY THIS BUILD and citing the record's own evidence line: repeat the 6-minute activation when the walk is delayed.
- CD9. The weeks 5 and 6 anchor uses the 9.14 warm-up as its rehearsal (+25 min).
- CD10. Keep about 12 hours a week with two-a-days, and disclose the gap against LR:2109's "roughly 14".
- CD11. OD-2026-11-16-004 is not extended to T2.
- CD12. The bout-day plan-day ordinal depends on how the app orders a block's plan days, which is UNVERIFIED. It is an open point for the build lane.

Round 3 rulings (2026-12-16, after CAMP-CHECK-1-LEDGER.md):
- CD11 is replaced. A ruling of Jason's reaches this page by its plain principle, and an AI decision yields to it.
  - The ruling is OD-2026-11-16-004, OW25-23: "A: Show rule line beside sheet line (Recommended)". It shows the USA Boxing weigh-in-on-the-day-you-box line beside any sheet line that puts the weigh-in on the day before.
  - Page 18 (2 days out) prints the book's "Weigh-in day (amateur, often day-before or same-day)". So the USA Boxing line goes beside it, as the seed words it. The book's line is not edited.
  - OW25-24's other two lines do not reach: the ACSM minors line and 'Sodium matters' sit beside salt and carb lines, and the camp has none.
- CAMP-CHECK-1-LEDGER FIX 1 and FIX 3 to FIX 8 are applied as the checker words them. Apply ASKED ONCE.
- R12 and R13 (BT-RULINGS-1.md) reach the camp:
  - R12: the 51 typed steps become library drills, reusing Block Templates' new drills where the line is the same.
  - R13: the linked drills' checks run on the pages.

Round 3 additions (after CAMP-CHECK-1.md: 1 FIX, 5 NOTEs). Main is eaedfe81; since 2f365279 only athlete-arrival UI files changed, so the seed, OWNER_DECISIONS and the importer are the same.
- FIX 1 (ring-walk minutes 0): apply as the checker wrote it.
- NOTE 2 (ids): CORRECTED 2026-12-16. Page ids use the importer's own form, new:camp-<lowercase-hyphen> (ids.ts NEW_ID_PATTERN), the same form as the Block Templates new drills. This replaces "keep the NEW- placeholders". Correct sheet line 70 to state the importer's `new:` form and how it mints ids, using the checker's words. CD12: the bout-day ordinal goes to 7. The importer defines ordinal as "Position in the block's list" (INFERRED reach).
- NOTE 3 (weigh-in and fight-week food "as practised", but never rehearsed). The book asks for this to be tested in camp first (Part 7 §2.6.1; Part 4 §4.5.3 rule 4), so build the rehearsal; do not only disclose it. Add it to the Day 7 page's weeks 5 and 6 dose: rehearse the weigh-in routine and the fight-week meals. If it does not fit, use the checker's disclosure.
- NOTEs 4, 5 and 6: apply as the checker wrote them.

Round 4 rulings (2026-12-16, after camp round 3):
- R12 clarified, for both plans. "A new drill for every line" means one drill for each distinct method line. The dose stays in the step (R12), so lines that differ only by a dose, week, count or label word share one drill. A drill's name and text carry no week, dose or count words; for example "Week 2", "Peak Weeks" or "Six" must not appear. Block Templates already shares identical lines this way.
- D-PK73-2 (the owner's check on conditioning drills) reaches the camp by the same principle as R13. The buffering and HIIT steps already open and close with a boxing check, so mark it ALREADY APPLIED and cite those lines.
- requires_coach_authorization = false on the three new live drills is accepted as an AI choice. It matches the seed's majority for these contact levels: open_sparring 6 false and 1 true; controlled_sparring 71 false and 2 true (seed_drill_library.csv). Disclose it on the sheet.

- Round 4b (camp F7). The bout day runs 9.14 exactly as rehearsed. Its linked drills carry their R14 checks in their records, but no check is run on bout day, because that would add something new in the final 14 days (Part 4 §4.5.3 rule 4, LR:1894). The bout-day notes and a sheet SET line say so; checkcamp C47.

Round 5 rulings (2026-12-16, after CAMP-CHECK-2 and CAMP-CHECK-2-LEDGER):
- Apply all six CAMP-CHECK-2 NOTEs in the checker's words. NOTE 1 (brace-and-push contact raised to light_technical) is a data-integrity fix: the seed's own pre-activation drill is light_technical.
- Ledger FIX 1 (Q-159 D-OQ159-5, K-60): put it in the drill and on page 13 step 3, in the checker's words.
- Ledger NOTE 4: the routine's three cue words are instructional self-talk, because the routine uses them to direct the next action. D-PK74-2 reaches them, so apply the checker's B:568 wording.
- Ledger NOTE 1 (PN-17): narrow the page column only. The claim's label stays on the stage entry (PK-47).
- Ledger NOTE 6: D-PK70-6 is ALREADY APPLIED on the escapes and is cited to page text. K-53 agrees.
- R16 (BT-RULINGS-1) reaches the camp:
  - the pro convention beside the ceilings on the pages that print them (the camp serves PR1-PR5);
  - Q-16 "record any hard incident in the app" on the contact pages.
  The camp ledger missed both.
- Plan day 56's note: move the build-internal text (importer ordinal, file references) to the sheet. Coaches see plan-day notes.

Round 7 rulings (2026-12-16, after CAMP-CHECK-4-LEDGER):
- FIX 1. The bout day is a training page under R17 B. It is not exempt; only the rest day (page 13) is.
  - The scan and the downgrade are rehearsed on page 12's warm-up, so running them on bout day adds nothing new.
  - Round 4b's "nothing new" covers only the R14 boxing checks.
  - My round 6 instruction, which exempted the bout day, is withdrawn. Apply the checker's fix.
- NOTE 3 (PK-160), AI reading:
  - PK-160 sets the ordinary warm-up before sparring: "the coach chooses within 15 to 20 minutes".
  - Page 12 rehearses the bout-day warm-up of 9.14 ("rehearsed identically in camp"). That is not an ordinary pre-sparring warm-up, so its 40 minutes stand.
  - The sheet states this as an AI DECISION. Jason may override it.
- NOTEs 1 and 2: correct the reasons and add the three rows the checker names.

Round 10b rulings (2026-12-16, after camp round 10's flags 1 and 4):
- Rest-day log (flag 1). D-PK74-4's last three owner fields (session quality, first technical failure, next training adjustment) describe a session. Page 13, the rest day, logs the morning lines plus the owner's sleep opportunity and energy; it does not name the three session fields. Every log on a training page carries all eight. This narrows my round-10 "all eight" reading. It matches CAMP-CHECK-7-LEDGER, which accepted page 13's morning fields. C63 enforces both cases.
- Standard warm-up drills (flag 4). D-PK69-2 (main :8553, "the owner's movement and decision activation inside the warm-up's phase 5") reaches every new drill named as the standard warm-up. New drill 10 ("Warm-Up as Standard, Plus Shoulder-Specific and Cervical Work") cuts the phases to 10 minutes but keeps an activation phase, so that phase carries the owner's movement activation (stance, stepping, pivots, balance) and decision activation (light cues or partner interaction that wake up recognition without adding stress), in Block Templates' words. Drill names are unchanged.

Readiness and round 12 (2026-12-16, after CAMP-CHECK-9 and CAMP-CHECK-9-LEDGER):
- Both fresh checks found 0 FIX on the frozen bytes in camp-check9-files.sha256 (16 of 16 OK at the start and end of each check). The camp meets the readiness standard; the two 0-FIX checks are the OD-2026-11-15-011 pair. A copy of those checked bytes is kept in the scratchpad at camp\checked9\.
- Round 12 is a polish round: it applies the two page NOTEs (warm-up order: the neck holds before the activation and its jumps, as §11 and the linked drills have it) and the seven ledger NOTEs, nothing else. One fresh delta checker then confirms every other cell is byte-identical to the checked state, reviews the changed cells, and runs checkcamp. A FIX from that delta check sends the camp back to full checks.

Round 12b (2026-12-16, after CAMP-CHECK-10-DELTA: 0 FIX, 2 NOTEs):
- The camp stays ready: the delta check found 0 FIX on the bytes in camp-check10-files.sha256.
- Round 12b applies the delta checker's two tested patches and nothing else: the PM warm-up order on pages 5 and 6 step 8 (build_camp.py:956 and :1049), and the "Evidence | §4 labels" row as ALREADY APPLIED. The checker tested both together in its scratch copy (scratchpad\camp\chk10d\t2). Its outputs are camp-items-DRAFT.csv de1a1fbe... and CAMP-RULINGS-LEDGER.md 68f35e8b...
- The check for 12b: the live outputs must be byte-identical to that tested copy, and checkcamp must pass. The checker has then already reviewed the final bytes, so no further fresh check is run. Any other difference sends the camp back to a delta check.
