# TIMING: RH-C slice 1, parts 3 and 4 (15 science pages)

All times are UTC, 2026-12-15. Every time here is AI agent time, not a person's.
Sources:
- `timing-log.csv`: events stamped with `date -u` as they happened.
- The harness's own run length for each writer and reader agent.
- Each reader's per-page start and end stamps in `review/round*-reader-*.md`, parsed by `timing.py` and `timing_tables.py`.

## The clock

- Start 15:10:28Z: the first page writers started.
- End 16:05:42Z: the last two pages cleared.
- **55 min 14 s wall clock** for 5 topic pages and 10 level 4 pages, from first draft to READY.
- Not on the clock, and not measured: setting up before the first page. That covered the Library tools (q.py, full.py), picking the ten drills, and the writer and reader briefs.
- The coordinator's own work between rounds is also not timed separately. That is sorting fixes, rulings, byte edits and the page check.

## Wall clock by round

| Round | Started | Pages read | FIX raised (readers' own totals) | Wall time to next round |
|---|---|---|---|---|
| Writing, all 15 in parallel | 15:10:28 | - | - | 4 min 19 s |
| 1 | 15:14:47 | 15 | 78 (A 36, B 42) | 8 min 18 s |
| 2 | 15:23:05 | 15 | 28 (C 12, D 16) | 8 min 05 s |
| 3 | 15:31:10 | 15 | 11 (E 6, F 5) | 8 min 59 s |
| 4 | 15:40:09 | 5 changed | 6 (G 0, H 6) | 5 min 17 s |
| 5 | 15:45:26 | 4 changed | 6 (I 3, J 3) | 4 min 39 s |
| 6 | 15:50:05 | 3 changed | 6 (K 4, L 2) | 5 min 03 s |
| 7 | 15:55:08 | 2 changed | 2 (M 1, N 1) | 4 min 04 s |
| 8 | 15:59:12 | 2 changed | 3 raised (O 1, P 2); O's 1 rejected because it reversed a ruling | 3 min 17 s |
| 9 | 16:02:29 | 2 changed | 0 (Q 0, R 0) | 3 min 13 s, then READY |

Each round used two fresh readers, who had seen no earlier reader's file. A page is READY when both readers in a round found nothing to fix and the page has not changed since; the hash files `review/round*-pages.sha256` prove the second part.

Pages went READY in these rounds:
- round 3: 10 pages (topics 1 and 13, and 8 level 4 pages);
- round 4: shadow;
- round 5: landmine;
- round 6: topic 5;
- round 9: topics 6 and 8.

The round 9 log line was written just before two wording edits to topic 8. The round 9 readers began at 16:02:54Z by their own stamps, after those edits.

## Agent minutes per page

- **First draft** and **fixing**: each writer run's measured length. A run that fixed several pages is split evenly across them.
- **Reading**: the sum of every reader's own page stamps.
- Round 1 reader B gave one 203 s window for all 15 pages, counted as 1/15 each.
- Not in this table, because they were not timed: the coordinator's byte edits, which were topic 8 in rounds 5 to 8 and topic 5 in round 5.

| Page | First draft | Fixing, all rounds | Reading, all readers (page stamps) | Readings | Total |
|---|---|---|---|---|---|
| 01-skills-learned-and-kept | 2.9 | 0.8 | 2.7 | 6 | 6.4 |
| 05-balance-stance-footwork | 2.0 | 0.9 | 5.8 | 12 | 8.7 |
| 06-how-a-punch-makes-force | 1.6 | 4.7 | 14.0 | 18 | 20.4 |
| 08-reaction-anticipation-decisions | 2.0 | 1.6 | 13.8 | 18 | 17.3 |
| 13-high-intensity-intervals | 1.4 | 0.7 | 2.3 | 6 | 4.5 |
| evaluate-reset | 0.5 | 0.5 | 1.8 | 6 | 2.9 |
| single-moving-pad | 0.5 | 0.5 | 1.6 | 6 | 2.7 |
| bag-rounds-session-focus | 0.5 | 0.2 | 1.4 | 6 | 2.1 |
| burst-finisher | 0.5 | 0.2 | 1.3 | 6 | 2.1 |
| hip-and-ankle-preparation | 0.5 | 0.2 | 1.5 | 6 | 2.2 |
| range-find-and-exit | 0.7 | 0.4 | 1.0 | 6 | 2.1 |
| conditioned-sparring-single-task | 0.7 | 0.2 | 1.6 | 6 | 2.5 |
| shadow-imagined-opponent | 0.7 | 0.3 | 1.8 | 8 | 2.8 |
| landmine-punch-press | 0.7 | 1.4 | 3.0 | 10 | 5.1 |
| pivot-after-the-1-2 | 0.7 | 0.4 | 1.0 | 6 | 2.1 |
| all 15 | 16.0 | 13.0 | 54.7 | | 83.7 |

Reader agents ran **73.5 agent-minutes** in all. The page stamps sum to 54.7 min; the rest is reading the brief and the Library before the first page.

| | Agent minutes | Share |
|---|---|---|
| Writing first drafts | 16.0 | 16% |
| Fixing (writer runs) | 13.0 | 13% |
| Reading (18 reader runs) | 73.5 | 72% |
| All measured | 102.5 | |

## What took longest

- **Reading and re-reading.** Readers ran about 4.6 times as long as first drafting. Rounds 4 to 9 were spent on 5 pages, and topics 6 and 8 took 6 extra rounds alone.
- **The two hardest pages.** Topic 6 (punch force) and topic 8 (reaction and decisions) each took about 17 to 20 agent-minutes, against about 2 to 3 for a level 4 page. They cite the most papers, and several of those papers are held more than once in the Library.

## What the readers kept finding

These categories come from the FIX items in the review files, as the coordinator sorted them; they are not a script count.

- **Rounds 1 and 2:**
  - "the Library has nothing on X" stated more strongly than the search showed;
  - the wrong kind of study;
  - a missing limit (no comparison group, lab target not an opponent);
  - who was studied left vague (sex, age, level);
  - the drill levels misread: level A is the fallback, and level C is a separate coach decision.
- **Rounds 3 to 8:** the same paper held two or three times in the Library with different grades, people studied or limits. Each reader opened a different copy, so a fix for one copy raised another (WHAT-THE-PAGES-NEED.md, section 3, item 3). The next most common fault was a reference a young reader could misread, such as "the study above" or "these findings".

## Per reader, per page (seconds / FIX parsed from the files)

The parsed FIX counts can differ from a reader's own total (round 1 B, round 3 E, round 4 H). In round 8 O, the coordinator's ruling text is in the same file. The table above uses the readers' own totals.

```
page | R1A | R1B | R2C | R2D | R3E | R3F | R4G | R4H | R5I | R5J | R6K | R6L | R7M | R7N | R8O | R8P | R9Q | R9R
bag-rounds-session-focus |  22.0s/0 | 203.0s/0 |  12.0s/0 |  13.0s/0 |  16.0s/0 |   8.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
burst-finisher |  22.0s/1 | 203.0s/0 |  11.0s/0 |  13.0s/0 |  15.0s/0 |   6.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
conditioned-sparring-single-task |  22.0s/1 | 203.0s/2 |  18.0s/0 |  16.0s/0 |  14.0s/0 |  12.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
evaluate-reset |  28.0s/3 | 203.0s/3 |  16.0s/0 |  20.0s/1 |  18.0s/0 |  14.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
hip-and-ankle-preparation |  28.0s/1 | 203.0s/1 |  11.0s/0 |  16.0s/0 |  12.0s/0 |   9.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
landmine-punch-press |  28.0s/2 | 203.0s/3 |  18.0s/2 |  16.0s/1 |   8.0s/0 |  14.0s/1 |  19.0s/0 |  21.0s/1 |  22.0s/0 |  21.0s/0 | - | - | - | - | - | - | - | -
pivot-after-the-1-2 |  10.0s/0 | 203.0s/3 |  11.0s/0 |  13.0s/1 |   7.0s/0 |   6.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
range-find-and-exit |  10.0s/1 | 203.0s/2 |  11.0s/1 |  13.0s/1 |   6.0s/0 |   4.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
shadow-imagined-opponent |  23.0s/1 | 203.0s/2 |  10.0s/0 |  35.0s/0 |   9.0s/0 |   6.0s/0 |   2.0s/0 |   8.0s/0 | - | - | - | - | - | - | - | - | - | -
single-moving-pad |  23.0s/1 | 203.0s/0 |  15.0s/1 |  19.0s/1 |   8.0s/0 |  20.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
01-skills-learned-and-kept |  26.0s/5 | 203.0s/4 |  29.0s/2 |  42.0s/1 |  32.0s/0 |  21.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
05-balance-stance-footwork |  19.0s/6 | 203.0s/4 |  33.0s/2 |  31.0s/2 |  24.0s/1 |  20.0s/0 |  40.0s/0 |  26.0s/3 |  38.0s/1 |  32.0s/1 |  39.0s/0 |  32.0s/0 | - | - | - | - | - | -
06-how-a-punch-makes-force |  17.0s/3 | 203.0s/4 |  31.0s/2 |  47.0s/3 |  33.0s/3 |  48.0s/2 |  30.0s/0 |  57.0s/2 |  48.0s/2 |  51.0s/1 |  59.0s/2 |  42.0s/1 |  55.0s/0 |  60.0s/1 |  45.0s/2 |  62.0s/1 |  74.0s/0 |  70.0s/0
08-reaction-anticipation-decisions |  21.0s/7 | 203.0s/6 |  30.0s/2 |  48.0s/3 |  29.0s/3 |  59.0s/2 |  40.0s/0 |  59.0s/1 |  41.0s/0 |  66.0s/1 |  67.0s/2 |  46.0s/1 |  51.0s/1 |  68.0s/0 |  46.0s/0 |  63.0s/1 |  43.0s/0 |  38.0s/0
13-high-intensity-intervals |  17.0s/4 | 203.0s/6 |  22.0s/0 |  39.0s/2 |  18.0s/0 |  29.0s/0 | - | - | - | - | - | - | - | - | - | - | - | -
totals FIX per reader: {'R1A': 36, 'R1B': 40, 'R2C': 12, 'R2D': 16, 'R3E': 7, 'R3F': 5, 'R4G': 0, 'R4H': 7, 'R5I': 3, 'R5J': 3, 'R6K': 4, 'R6L': 2, 'R7M': 1, 'R7N': 1, 'R8O': 2, 'R8P': 2, 'R9Q': 0, 'R9R': 0}
```
