# Replay of a made-up gym: written down before the run

Work item 8095334049, GO 8097482539 (issue 3013). Committed before any run on the registered seeds.
**Made-up gym, made-up records. From day 15 the replay assumes that an admin has ratified three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held.**

## Fixed before the run

- **Seeds:** `2026122630` for the one gym that is shown, `2026122631` for the other `200` gyms, which are only counted.
  `2026122699` is for the tiny check and the benchmark, so neither shows a registered result early.
- **Gym:** 12 athletes, 3 coaches, 1 behaviour, 112 days from Monday 2027-01-04. That crosses the clock change of 2027-03-14.
- **Bars:** the approved values, as the app's own tests write them (`golden/ladder.json`, `golden/gap_outcome.json`).
  Days 1 to 14 have none in force.
- **Coaches:** coach 1 reads on Mondays, coach 2 on Wednesdays, both on Fridays. Each misreads 1 tap in 20, except on
  FAKE-A3, whose answers are fixed.
  The Track B athletes do not have the fault; the coaches read them on Fridays too, because checking two coaches
  against each other takes chances with and without the fault.
- **Load and check-ins (Track B only):** 3 rated sessions a week, then 6 long hard ones a week from day 36 to day 49. FAKE-B5 has no hard weeks. FAKE-B6 rates 1 session in 3. About 4 check-ins
  a week on random days.
- **Coach's part:** a Rule 7 card is confirmed on the day it appears. Work starts three days later. The gap stays open.
  A load-jumped card (Rule 6) is never confirmed.
- **Not in the gym:** revised or deleted reports, film, rest weeks, and an attendance register.
- **The day of a tier:** worked out at the end of the day. A coach can first see it the next morning.

## What each script should show

A miss is reported as a finding. The scripts, seeds and bars are not changed to make it pass.

| Athlete | Script | Expected |
|---|---|---|
| FAKE-A1 | shows the fault at every chance | reaches established, and the ladder counts it |
| FAKE-A2 | seen in two sessions only | never gets a tier |
| FAKE-A3 | two coaches read the same chances and always disagree | never gets a tier; the disputed chances are listed on some day |
| FAKE-A4 | shows the fault, then stops on day 57 | gets a tier before the fault stops, and has none at the end |
| FAKE-A5 | shows the fault; from day 50 a third coach, never checked against the others, reads some of the same chances | gets a tier before day 50, and none from then on |
| FAKE-B1 | load jumps and energy drops; after the start day, energy goes above its old usual | Rule 7 card, then `improvement_supported` |
| FAKE-B2 | load jumps and energy drops, and stays low | Rule 7 card, and never `improvement_supported` |
| FAKE-B3 | load jumps and energy drops; checks in for the last time by day 45 | Rule 7 card, and still too few check-ins at the end |
| FAKE-B4 | load jumps first and energy drops days later; after the start day, energy goes back to its old usual | load card first, then Rule 7; never `improvement_supported`, since back to usual is not above usual |
| FAKE-B5 | steady load and steady energy | never a card of any kind |
| FAKE-B6 | the same jump and drop, but most sessions have no rating | never a card a coach can confirm; the board shows a card waiting on ratings |
| FAKE-N1 | no records at all | silent on every day |

Not every one of the 200 gyms is expected to show this: misread taps and random check-in days differ from gym to gym.
There is no pass mark for these misses. The page gives how many gyms showed each script. Only the two alarms below must be 0.

## The checks

A separate counter (`ppbf_sim/replay_check.py`) works out by hand, from the raw records, what the rules allow that day. It
uses none of the copies of the app's code. Each row gets one word:

| Check | Meaning |
|---|---|
| enough on file | an answer or a card, and the counter agrees |
| correct silence | no answer, or only a card that waits on ratings, and the counter finds why: a floor not met, a dispute or hold, no bar in force (days 1 to 14, when the app judges no pattern), or a card raised on soreness and not energy |
| ruling C | the gap outcome has its 5 readings on each side, and the statistical rule itself gives no verdict |
| no card called for | load can be compared, and it did not jump |
| off by design | not judged: the lesson step, where the app allows no answer. The trace shows the fault rate a session beside it |
| not judged | no gap to follow; or a recovery gap is open, which keeps the two load cards (Rules 6 and 7) quiet whatever the records say |
| THIN EVIDENCE | an answer the counter does not support. **Must be 0** |
| UNEXPLAINED SILENCE | no answer, a lower tier or no card, and the counter finds nothing missing; or the two disagree on whether load can be compared. **Must be 0** |

For the gap outcome the counter checks the number of readings only. It does not check a verdict, or ruling C's silence.
It does not compare its reason for a silence with the copy's reason.
The counter and the replay have one author. Two reviewers read both.

## Design calls

Each needs two AI reviewers to agree (GO 8097482539). Status is in the pull request.

1. **Size and length.** Picked: 12 athletes, 112 days. Other option: larger and longer. The tier window is 84 days, so 112
   leaves room for evidence to build and to age out.
2. **How often a coach misreads.** Picked: 1 tap in 20. Others: never, or more often. It is chosen so that a pair can pass
   the check. It is not taken from real coaches.
3. **What counts as a correct silence.** Picked: the separate counter. Other option: the copies' own reasons, which would
   only check them against themselves.
4. **Rules 1 to 5.** Picked: they run with no input, and the page says so, because the work item names check-ins and load.
   Other option: made-up registers, drills and bouts as well. Rule 1 is off in the app anyway: no readiness method is
   established (`readinessProvenance.ts`). Rule 2 is live. It reads the attendance register, and a reviewer showed that a
   register filled from this gym's own sessions makes it raise a card when the two heavy weeks end.
5. **How many gyms.** Picked: 200. Other option: the shown gym alone.

## What was seen before this was written

The code was tried on other seeds only. The counts below are from 120 of them, 1000 to 1119. On those the two "must be 0"
checks were 0. Three things changed during that:
- the counter first sorted one day's paired readings by athlete, not by time, and did not know that a card can fire on
  soreness alone. The counter was wrong both times; the copies of the app's code were not changed;
- the expectation for FAKE-A3 first asked for disputes on the last day. It now asks for them on some day, because no dispute
  is listed while the coaches' own check has lapsed;
- after two reviews, the expectation for FAKE-B6 names the waiting card the app's board shows. It first said "never a card".

23 of the 120 gyms missed at least one expectation:

| Athlete | Gyms missed | Why |
|---|---:|---|
| FAKE-B1 | 12 | the two checks disagree (7), Rule 7 never fires (4), or it fires on soreness and not energy (1) |
| FAKE-B3 | 6 | Rule 7 never fires (4), or 5 check-ins after the start day came in before the last one (2) |
| FAKE-B4 | 4 | Rule 7 never fires (2), or it fires with no load card before it (2) |
| FAKE-B2 | 1 | Rule 7 never fires |
| FAKE-A5 | 1 | no two coaches passed the check against each other on any day before day 50 |

The two coaches' check lapses for days at a time and comes back, and every tier goes with it. FAKE-A3 is one cause: its
scripted disagreements count in the same check. FAKE-A1 was without a checked pair on 23% of the days from day 15 on, and on
12% with FAKE-A3 left out of the gym. The scripts stay as they are.

## Changed in this file since

On 2026-12-27, after it was first merged (#3111) and before any registered run. All in #3114. No
script, expectation, seed or bar changed:
- how misses are reported: no pass mark, the page gives the counts, and only the two alarms must be 0;
- "correct silence" also names a card raised on soreness, and "UNEXPLAINED SILENCE" a disagreement on whether load can be
  compared. The code already did both;
- a load card kept quiet by an open recovery gap is now "not judged". It was "correct silence", though the counter never judged it;
- the "no bar" case of "correct silence" says which days it means;
- the three bars assumed ratified are named, apart from the lesson bar, which stays held;
- under Run: 200 gyms is final and is the floor, and how each gym's seed is made. It first let the benchmark lower the 200.

## Run

```sh
python -I research/sim/replay.py benchmark
python -I research/sim/replay.py
```

App Overwatch runs both. A second run writes over the first. The benchmark only says how long the run takes. The number of gyms is final: 200, and
200 is also the floor. A run with fewer is not the registered run.
Gym number 0 to 199 has the seed `derive_seed(2026122631, "gym", number)` (`ppbf_sim/synth.py`).
