# What the 15 science pages needed (RH-C slice 1, part 6)

Only what these 15 real pages used or lacked. Nothing here is a schema proposal for pages not yet written. Evidence: the pages in `topics\` and `level4\`, `pagecheck.py`, the reader files in `review\`, and the Library seed files on main (`seed-data/shadow-research/2026-08-07/`, `2026-08-08/`, `research-evidence/2026-08-07/`).

## 1. What each page is made of

**Level 5 page (one per topic).**
- Topic number and name. These came from `phase1-drill-topics.csv`, part 2 of this slice, not from app data.
- Status: draft, read by two, ready.
- Two opening sentences.
- Five fixed sections: brain and nerves; muscles and energy; how it develops over weeks; who was studied; how sure we are.
- Keep digging: 2 to 4 papers.
- Research requests filed by the page.

**Level 4 page (one per drill).**
- Drill id and name.
- Status.
- Four fixed sections: what it builds; when it shows up in a fight; the strategy; what comes next.
- Research requests. No links.

**Every sentence is one of four kinds**, and each kind needs different fields:

| Kind | Needs | Used on these pages |
|---|---|---|
| Fact | claim id (which gives source id, passage, study kind, who was studied, grade) | 65 notes, 57 on level 5 and 8 on level 4 (counted by script on the READY pages; one note can cover two linked sentences) |
| Coaching | the drill field(s) or gym document its words come from, and the label "coaching, not a study" | 46, all on level 4 (READY pages) |
| Gap | the research request it filed | 22 gap lines; 37 request rows in `research-requests.csv` |
| Page summary | the page's own notes it adds up, matched exactly (ruled during reading) | 5, one opening each topic page's "Who was studied" |

Fields the pages needed for each sentence: text, kind, order within its section, and the source fields for its kind. The reader sees the plain-words note *(kind of study; who; how strong)* or *(coaching, not a study; from the drill's <field>)*. The claim, source and chunk ids are kept, but never shown.

## 2. Fields the Library has, and how the pages used them

| Library field | Used for | Where it lives now |
|---|---|---|
| claim_id, chunk text_content | the fact the sentence states | chunks CSV, one chunk per claim |
| source_id, title, url | footnote; Keep digging | chunks CSV, sources CSV |
| verification_status | only RESOLVED or MISRESOLVED papers go in Keep digging | sources CSV metadata |
| evidence_class + confidence | "how strong" in plain words | registry |
| study_design, sample_size | "kind of study" in plain words | registry (free text) |
| population, age_range, sex | "who was studied" | registry (free text) |
| limitations | the limit a sentence must carry | registry |

## 3. What the pages needed that does not exist yet

1. **A plain-words grade.**
   - What it is: "how strong" is worked out from evidence_class and confidence by a fixed key, which today lives only in `WRITER-BRIEF.md`.
   - Need: that key in one place the app reads.
2. **A controlled "kind of study" field.**
   - study_design is free text. Writers produced 21 different phrasings for the kind of study across 15 pages (script count).
   - One finding (A2-068) was called "a before-and-after study with no comparison group" on topic 1 and "a follow-up study with no comparison group" on topic 5. Readers caught it; both pages now share one wording, set by hand.
   - Need: one plain-words kind per claim, from a short fixed list.
3. **One record per finding.**
   - The Library holds the same finding from the same paper more than once (same source_id). Writers and readers met 8 such findings whose copies carry different grades:
     - A2-003 moderate / A1-064 low
     - A1-045 moderate / A8-019 high
     - A1-046 low / A2-051 low-moderate / A8-058 low
     - A2-065 low-moderate / A3-032 low / A8-029 low
     - A2-011 moderate / A1-057 low
     - A2-049 reasoned conclusion / A1-047 untested idea
     - A2-094 high / A5-026 moderate
     - A2-038 disputed / A1-006 moderate
   - Copies also disagree on who was studied: A2-013 says male, A3-030 male and female (mostly male); A2-094 says mixed ages, A5-026 adult; A1-045 says mixed, A8-019 mostly adult.
   - Copies carry different limits. The karate study's video-test limit and its on-mat result are only in A2-051 and A8-058, not in A1-046; the arm-and-legs limit of the punch study is only in A2-003.
   - What the reader sees depended on which copy the writer opened. Readers found these one at a time over six rounds; it was the largest single cause of re-reading.
   - These pages use the weakest grade, a note true to every copy, and every limit any copy gives (rulings in section 5).
   - Need: one record per finding, holding one grade, one population and all its limits.
4. **Claims that cannot be cited.**
   - The 2026-08-08 registry adds 50 claims (PS-, CB-) with no chunk and no source id.
   - Writers wanted 11 of them (PS-011, 012, 014, 015, 017, 023, 024, 026, 034, 040, 042), including the only boxing warm-up passages. All were left out.
   - Need: chunks and sources for them, or removal.
5. **A drill-to-topic link.**
   - The pages hang off the main and other topics in `phase1-drill-topics.csv` (part 2), which is not app data.
   - Need: a topic list and a drill-topics link the app stores.
6. **The drill fields the level 4 headings lean on.**
   - Of the ten drills:
     - 7 have no transfer field. "When it shows up in a fight" then needs a gap line or another field.
     - 9 name no grounding_claim_ids. Writers chose the passages themselves.
   - Need: transfer filled for drills that get a level 4 page.
7. **The drill levels.**
   - "What comes next" and the easier version used the level A and C rows in `seed_drill_scale_levels`.
   - Need from that data, as ruled by both round 1 readers: level A is the fallback when a drill breaks down; level C is a separate coach decision through exit_condition. The page text has to say that, not "first" and "next".
8. **Gym documents as sources.**
   - Seven of the ten drills carry a source_ref to a gym document (The Long Road LR-051, LR-211, LR-212, LR-217; Master Source Manual DOC-027).
   - Coaching sentences cited drill fields instead. A coaching sentence that quotes the gym document itself would need a document reference field.
9. **Research requests.**
   - Fields: topic, question, why it matters, and the page and gap line that filed it.
   - Collected in `research-requests.csv`.

## 4. Content faults found on the way (not page faults)

- **Conditioned Sparring, Single Task** (drl_31f81811de1b2f).
  - Its grounding_claim_ids include B1-043 and B4-017. These are England Boxing rules, which the Library marks as not US policy.
  - Its corrections field leans on them for the concussion return and medical clearance steps.
  - The page cites neither. A US source is filed as a research request.
- **Partner Drill Contract and Stop Signal Rehearsal** stay under topic 17 with 24, as the build lane ruled. No page in this slice covers them, which leaves a gap for the slice that writes topics 17 and 24.

## 5. Rules settled while writing (for the next slice)

- **Word limits count the reading prose only.**
  - Topic pages 250 to 400 words; level 4 pages 60 to 120.
  - The italic notes and footnote numbers are labels, counted apart.
  - Why: the notes OD-2026-12-14-012 requires add 50 to 150 words a page. Counting them would cut a level 4 page to about 30 words of content.
  - Both round 1 readers raised this as undecided. If the build lane wants notes counted, the pages must be cut.
- **Choosing the ten drills when tied.**
  - Ranked by Phase 1 steps, then Phase 1 workouts, as the brief says.
  - Six drills tied at 2 steps for the last 4 places. The brief gives no tie-break, so I set one (my rule, not the brief's).
  - First rule: give a level 4 page to each of the five topics that no chosen drill has as its main topic yet, where a tied drill can.
    - The first six drills have topics 8 and 13 as their main topics, but not 1, 5 or 6.
    - Pivot off the lead foot after the 1-2 has main topic 5, and Landmine punch press has main topic 6.
    - No tied drill has main topic 1.
  - Second rule: count how many workout steps use the drill across all workouts (the template items on main).
    - Conditioned Sparring and Shadow With an Imagined Opponent have 3 each.
    - HIIT and Pad Round With Called Sequences have 2 each, and were left out.
- **One finding held more than once** (section 3, item 3):
  - use the weakest grade;
  - the "who was studied" note must be true to every copy, so it may be broader than any one copy ("mostly men");
  - a limit from any copy that changes the meaning stays on the page.
- **Vague words.** Where a passage uses a vague word such as "largely", the page carries that word as is, rather than choosing a reading of it.
- **Ages.** A 12-year-old is not called a teen; a group aged 12 to 18 is given as ages.
- **"Who was studied" summaries** may add up the page's own notes and must match them exactly.
- **Readers' FIX items that reverse a ruling are rejected**, with the reason written into the reader's file (one case, round 8).
