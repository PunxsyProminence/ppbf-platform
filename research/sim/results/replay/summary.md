# Replay of a made-up gym

**Made-up gym, made-up records. From day 15 the replay ASSUMES that an admin has ratified three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held. It says nothing about any real gym or athlete.**

## The two questions

- Did it ever answer on fewer records than the rules ask for? **No.**
- Was it ever silent when the rules called for an answer? **No.**

One row is one athlete, one step and one day, in the gym shown here and in 200 more. A separate counter that does not use the copies of the app's code (`ppbf_sim/replay_check.py`) judged 811214 of the 1350720 rows. The rest it did not judge: the lesson step is off, the athlete has no gap to follow, or a recovery gap is open. An open recovery gap keeps the two load cards (Rules 6 and 7) quiet, whatever the records say. On days 1 to 14 the app judges no pattern, because no bar is in force. The counter agrees, so those rows are "correct silence" below.

**What it does not check:** in the before-and-after step it only counts the check-ins, 5 on each side. It does not check that the verdict on them, or the silence of the two checks, is right. A missing "waiting on data" card would not count as an alarm either. And a verdict never says why readings changed: no answer here says that the work worked or failed.

A fault pattern is worked out at the end of a day; a coach can first see it the next morning.

## Each made-up athlete

Where it was silent, the page gives up to two of the most common reasons, and on how many days of that stretch each applied.

What to expect of each athlete was written down before this run, but after trying the code on more than 120 other made-up gyms. So it is not a blind prediction.

**FAKE-A1**: shows the fault at every chance.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (no two coaches have passed the check against each other, so no reading counts, 11 days), then day 26 pattern, then day 29 established pattern, then day 54 no pattern (no two coaches have passed the check against each other, so no reading counts, 21 days), then day 75 established pattern.
- Expected: reaches established, and the ladder counts it. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-A2**: seen in two sessions only.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (too few sessions, 66 days; too few chances, 66 days).
- Expected: never gets a tier. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-A3**: two coaches read the same chances and always disagree.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (coaches disagree on a chance, 66 days; too few sessions, 66 days).
- Expected: never gets a tier; the disputed chances are listed on some day. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-A4**: shows the fault, then stops on day 57.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (no two coaches have passed the check against each other, so no reading counts, 11 days), then day 26 pattern, then day 29 established pattern, then day 54 no pattern (not shown often enough, 38 days; coaches disagree on a chance, 38 days).
- Expected: gets a tier before the fault stops, and has none at the end. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-A5**: shows the fault; from day 50 a third coach, never checked against the others, reads some of the same chances.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (no two coaches have passed the check against each other, so no reading counts, 11 days), then day 26 pattern, then day 29 established pattern, then day 50 no pattern (a coach who has not passed the check read the same chance, 42 days; no two coaches have passed the check against each other, so no reading counts, 21 days).
- Expected: gets a tier before day 50, and none from then on. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-B1**: load jumps and energy drops; after the start day, energy goes above its old usual.

- Suggestion: day 1 no card (load cannot be compared, 21 days; load did not jump, 15 days), then day 37 card: load jumped, then day 38 card: load up, wellness down, then day 39 no card (recovery gap already open, 74 days).
- Before and after the work: day 1 nothing to follow (no gap, 37 days), then day 38 not assessed (too few check-ins after the start day, 8 days; the check-in on the start day is left out, 8 days), then day 49 energy check-ins were higher after, and both checks met their bar.
- Expected: Rule 7 card, then `improvement_supported`. **This happened** here, and in 187 of the 200 other gyms.

**FAKE-B2**: load jumps and energy drops, and stays low.

- Suggestion: day 1 no card (load cannot be compared, 21 days; load did not jump, 15 days), then day 37 card: load jumped, then day 42 card: load up, wellness down, then day 43 no card (recovery gap already open, 70 days).
- Before and after the work: day 1 nothing to follow (no gap, 41 days), then day 42 not assessed (too few check-ins after the start day, 5 days; the check-in on the start day is left out, 5 days), then day 50 no improvement shown by these readings.
- Expected: Rule 7 card, and never `improvement_supported`. **This happened** here, and in 196 of the 200 other gyms.

**FAKE-B3**: load jumps and energy drops; checks in for the last time by day 45.

- Suggestion: day 1 no card (load cannot be compared, 21 days; load did not jump, 15 days), then day 37 card: load jumped, then day 42 card: load up, wellness down, then day 43 no card (recovery gap already open, 70 days).
- Before and after the work: day 1 nothing to follow (no gap, 41 days), then day 42 not assessed (too few check-ins after the start day, 68 days; no start day yet, 3 days).
- Expected: Rule 7 card, and still too few check-ins at the end. **This happened** here, and in 192 of the 200 other gyms.

**FAKE-B4**: load jumps first and energy drops days later; after the start day, energy goes back to its old usual.

- Suggestion: day 1 no card (load cannot be compared, 21 days; load did not jump, 15 days), then day 37 card: load jumped, then day 51 no card (load did not jump, 62 days).
- Before and after the work: day 1 nothing to follow (no gap, 112 days).
- Expected: load card first, then Rule 7; never `improvement_supported`, since back to usual is not above usual. **This did NOT happen** here, and in 191 of the 200 other gyms.

**FAKE-B5**: steady load and steady energy.

- Suggestion: day 1 no card (load did not jump, 91 days; load cannot be compared, 21 days).
- Before and after the work: day 1 nothing to follow (no gap, 112 days).
- Expected: never a card of any kind. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-B6**: the same jump and drop, but most sessions have no rating.

- Suggestion: day 1 no card (load cannot be compared, 21 days), then day 22 card waiting on data, cannot be confirmed (earlier sessions have no rating, 91 days; sessions this week have no rating, 79 days).
- Before and after the work: day 1 nothing to follow (no gap, 112 days).
- Expected: never a card a coach can confirm; the board shows a card waiting on ratings. **This happened** here, and in 200 of the 200 other gyms.

**FAKE-N1**: no records at all.

- Fault pattern: day 1 not judged: no bar in force, then day 15 no pattern (too few sessions, 66 days; too few chances, 66 days).
- Suggestion: day 1 no card (load cannot be compared, 112 days).
- Before and after the work: day 1 nothing to follow (no gap, 112 days).
- Expected: silent on every day. **This happened** here, and in 200 of the 200 other gyms.

## Steps a coach cannot see in the app yet

- ladder: the nightly save and the card on the knowledge page are built, each behind a switch that is off by default.
- lesson: held: a lesson bar is approved in code, but it is not in force and nothing in the app judges a lesson yet (SIA-04, SIA-22 in `docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md`).

## Left out of this gym

- No attendance register is kept. With one, Rule 2 (training days dropping) could also raise a card, for example when the two heavy weeks end.
- No readiness scores, assignments, transfer checks or competitions, so Rules 1, 3, 4 and 5 have nothing to read. Rule 1 is off in the app anyway.
- A load-jumped card (Rule 6) is never confirmed; only a load-up, wellness-down card (Rule 7) is.
- No revised or deleted reports, no film and no rest weeks.

## Rows by check

Made-up gym, made-up records. From day 15 the replay ASSUMES that an admin has ratified three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held. It says nothing about any real gym or athlete.

The gym shown:

| Check | tier | ladder | suggestion | gap outcome | lesson |
|---|---:|---:|---:|---:|---:|
| enough on file | 118 | 109 | 28 | 127 | 0 |
| correct silence | 1226 | 1235 | 889 | 90 | 0 |
| no card called for | 0 | 0 | 213 | 0 | 0 |
| ruling C | 0 | 0 | 0 | 0 | 0 |
| off by design | 0 | 0 | 0 | 0 | 1344 |
| not judged | 0 | 0 | 214 | 1127 | 0 |
| THIN EVIDENCE | 0 | 0 | 0 | 0 | 0 |
| UNEXPLAINED SILENCE | 0 | 0 | 0 | 0 | 0 |

The 200 other gyms together:

| Check | tier | ladder | suggestion | gap outcome | lesson |
|---|---:|---:|---:|---:|---:|
| enough on file | 29230 | 20719 | 4383 | 34027 | 0 |
| correct silence | 239570 | 248081 | 177800 | 21733 | 0 |
| no card called for | 0 | 0 | 31512 | 0 | 0 |
| ruling C | 0 | 0 | 0 | 124 | 0 |
| off by design | 0 | 0 | 0 | 0 | 268800 |
| not judged | 0 | 0 | 55105 | 212916 | 0 |
| THIN EVIDENCE | 0 | 0 | 0 | 0 | 0 |
| UNEXPLAINED SILENCE | 0 | 0 | 0 | 0 | 0 |

## Why it was silent, in the other gyms

Rows with each reason; one row can have several.

| Step | Reason | Rows |
|---|---|---:|
| gap outcome | too few check-ins after the start day | 18475 |
| gap outcome | the check-in on the start day is left out | 10164 |
| gap outcome | no start day yet | 2298 |
| gap outcome | the card was raised on soreness, not energy | 960 |
| gap outcome | the earlier readings were already improving | 124 |
| gap outcome | the checks could not judge these readings | 124 |
| ladder | the saved pattern is not established | 193481 |
| ladder | no bar in force | 33600 |
| ladder | nothing saved | 21000 |
| suggestion | load cannot be compared | 159643 |
| suggestion | earlier sessions have no rating | 18157 |
| suggestion | sessions this week have no rating | 17522 |
| tier | not shown often enough | 131112 |
| tier | too few settings | 118698 |
| tier | too few coaches | 118698 |
| tier | coaches disagree on a chance | 95356 |
| tier | not seen lately | 91111 |
| tier | no two coaches have passed the check against each other, so no reading counts | 53580 |
| tier | too few chances | 50057 |
| tier | too few sessions | 49546 |
| tier | too short a time | 34706 |
| tier | no bar in force | 33600 |
| tier | a coach who has not passed the check read the same chance | 9128 |

## Where each step comes from

Paths are under `apps/web/src/server/pilot/`. The numbers are from the Python copies.

| Step | Code |
|---|---|
| tier | patterns/tiers.ts evaluatePatternTiers |
| ladder | knowledgeLadderWriter.ts attemptSubject; knowledgeLadderReader.ts stateOf |
| suggestion | progressionSuggestions.ts deriveSuggestions; suggestionBoard.ts blockedLoadCards |
| gap outcome | gapOutcome.ts assessGapOutcome |
| lesson | patterns/lessons.ts evaluateValidatedAthleteLesson; patterns/inference/drift.ts buildSessionRateSeries |

Seeds [2026122630, 2026122631]; 112 days; commit 83ba693d8bd2b6e68e4339b2a8d98594af842e6a; parity suite 1429 passed.
