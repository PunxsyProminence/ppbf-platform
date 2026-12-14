STATUS: NOT APP SOURCE — research for Jason's review
TOPIC: Source text of DOC-154 sheets 3 (5 days out) and 4 (6 days out), for the PL2 load lane
DATE: 2026-11-30
ASKED BY: App Overwatch, for lane PL2 (OD-2026-11-29-002: J1 A, J2 B)

# DOC-154 sheets 3 and 4: source text

This file gives the PL2 lane the text of the two fight-week weigh-in checklists. Read it with
2026-11-28-pl2-youth-5-day-6-day-weigh-in-sheets-load-plan.md and 2026-11-29-pl2-weigh-in-sheets-errata.md.
The sheets are PPBF's own material (DOC-154, "PPBF owner-authored"; PL2 finding section 3). J1 A loads them
verbatim as sheets 3 and 4 of the DOC-154 library track.

## Provenance

- **Sheet 3, 5 days out.** One Microsoft 365 read by App Overwatch on Jason's approval, 2026-11-30 (Jason: "A: You read it", to "OK for me to read the 5-day weigh-in sheet from SharePoint once, for PL2?"; J2 B). File: SharePoint site PPBFOperationsHub, Shared Documents/COACH__Standards/5_Days_Out_Weigh_In_Checklist.pdf, last modified 2026-02-02T18:08:26Z. Text as the Microsoft 365 connector returned it (Graph PDF text), line breaks restored at the checkbox marks and headings. OBSERVED.
- **Sheet 4, 6 days out.** Library Intake\R01 - Boxing and Athlete Development\6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf, sha256[:16] 0a644d4388988c95 (the same hash the PL2 finding recorded). Text from `pdftotext -layout -enc UTF-8`. OBSERVED. (The .docx with the same name is a different sheet, the fight-day warm-up: J4, not loaded.)
- **Checkbox marks.** Each checklist item starts with a checkbox drawn in a symbol font. The 5-days text shows it as `n` (Graph) and the 6-days text as `s` (pdftotext). Both are the box glyph, not a letter; below they are written `[ ]`. The REMINDERS bullets are `•` in both.
- Typography kept as in the files: en dash in the title, right single quote in "don’t".

## Sheet 3: 5 DAYS OUT FROM WEIGH-IN

```text
5 DAYS OUT FROM WEIGH-IN – FIGHT WEEK CHECKLIST (USA BOXING)
Athlete: ____________ Weight Class: ______ Target Weight: ______
Weigh-In Date: ____________ Bout Date: ____________
DAILY TRAINING & RECOVERY CHECKLIST
[ ] DAY -5 Sharp technical session only (no hard conditioning). Hydrate normally.
[ ] DAY -4 Speed & movement focus. Cut junk food, soda, excess salt.
[ ] DAY -3 Light technical work. Begin slightly lower carbs.
[ ] DAY -2 Very light movement only. Stretch, relax, early sleep.
[ ] DAY -1 REST / WEIGH-IN. Stay calm. Small sips after weigh-in.
NUTRITION & HYDRATION CHECKLIST (YOUTH SAFE)
[ ] Protein every meal
[ ] Carbs earlier in day
[ ] Avoid salty / fried foods
[ ] No energy drinks
[ ] Drink water consistently (don’t chug)
MENTAL CHECKLIST
[ ] Review game plan
[ ] Visualize calm first round
[ ] Control breathing
[ ] Trust preparation
REMINDERS
• No new techniques
• No extreme weight cutting
• Sleep matters more than extra training
```

## Sheet 4: 6 DAYS OUT FROM WEIGH-IN

```text
6 DAYS OUT FROM WEIGH-IN – FIGHT WEEK CHECKLIST (USA BOXING)
Athlete: ____________ Weight Class: ______ Target Weight: ______
Weigh-In Date: ____________ Bout Date: ____________
DAILY TRAINING & RECOVERY CHECKLIST
[ ] DAY -6 Final structured workout. Technique, timing, no max conditioning.
[ ] DAY -5 Sharp technical session. Hydrate normally.
[ ] DAY -4 Speed & movement focus. Remove junk food and excess salt.
[ ] DAY -3 Light technical work. Slightly reduce carbs.
[ ] DAY -2 Very light movement only. Stretch, relax, early sleep.
[ ] DAY -1 REST / WEIGH-IN. Stay calm. Small sips after weigh-in.
NUTRITION & HYDRATION CHECKLIST (YOUTH SAFE)
[ ] Protein every meal
[ ] Carbs earlier in day
[ ] Avoid salty / fried foods
[ ] No energy drinks
[ ] Drink water consistently (don’t chug)
MENTAL CHECKLIST
[ ] Review game plan
[ ] Visualize calm first round
[ ] Control breathing
[ ] Trust preparation
REMINDERS
• No new techniques
• No extreme weight cutting
• Sleep matters more than extra training
```

## Gaps

- The 5-days text is the connector's conversion, not a byte copy of the PDF; spacing inside lines was collapsed to single spaces. The words and their order are as returned. The PDF's own hash was not taken (the connector gives no download).
- The 6-days title is split over two lines in the PDF layout ("... FIGHT WEEK" / "CHECKLIST (USA BOXING)"); it is joined here into one line, as the 5-days title is.
