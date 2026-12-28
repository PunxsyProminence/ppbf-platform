# What the registered replay showed

**Made-up gyms, made-up records. This says nothing about any real gym or athlete.** From day 15 the replay assumes that an
admin has ratified three approved bars: fault pattern, coach check and gap outcome. The lesson bar stays held.

App Overwatch ran it once, on 2026-12-27, at commit `83ba693d` (issue 3013, comment 8132182011). `summary.md`, `summary.json` and
`trace.csv` are as the run wrote them. This page is written by hand from those three files, after the run.

## The two questions

- **Did it ever answer on fewer records than the rules ask for?** No alarm, within what the counter judges: 0 rows, in the gym
  shown and in the 200 others.
- **Was it ever silent when the rules called for an answer?** No alarm, within what the counter judges: 0 rows, in all 201 gyms.

The separate counter judged 811,214 of the 1,350,720 rows. It does not judge the verdict on a gap, and a missing "waiting on
data" card would not raise an alarm. `summary.md` lists the rest of what it did not judge or cannot see.

## Which stories happened

The expectations were written before this run, but after trying the code on more than 120 other made-up gyms. So this is
**not a blind prediction**. There was no pass mark for misses (`PREREGISTRATION.md`).

| Athlete | Expected | In the gym shown | Happened in, of 200 | Missed in, of 200 |
|---|---|---|---:|---:|
| FAKE-A1 | reaches established, and the ladder counts it | happened | 200 | 0 |
| FAKE-A2 | never gets a tier | happened | 200 | 0 |
| FAKE-A3 | never gets a tier; the disputed chances are listed on some day | happened | 200 | 0 |
| FAKE-A4 | gets a tier before the fault stops, and has none at the end | happened | 200 | 0 |
| FAKE-A5 | gets a tier before day 50, and none from then on | happened | 200 | 0 |
| FAKE-B1 | Rule 7 card, then `improvement_supported` | happened | 187 | 13 |
| FAKE-B2 | Rule 7 card, and never `improvement_supported` | happened | 196 | 4 |
| FAKE-B3 | Rule 7 card, and still too few check-ins at the end | happened | 192 | 8 |
| FAKE-B4 | load card first, then Rule 7; never `improvement_supported` | **did not happen** | 191 | 9 |
| FAKE-B5 | never a card of any kind | happened | 200 | 0 |
| FAKE-B6 | never a card a coach can confirm; the board shows a card waiting on ratings | happened | 200 | 0 |
| FAKE-N1 | silent on every day | happened | 200 | 0 |

**How to read FAKE-B4 in `summary.md`.** It says: "This did NOT happen here, and in 191 of the 200 other gyms." The 191 are the
gyms where the story **did** happen. The number always counts gyms where it happened, and the sentence reads badly after
"did NOT". The number is right; the wording is a fault of the page, left as the run wrote it.

## Why FAKE-B4's story did not happen in the gym shown

The script: load jumps on day 36, and energy drops from day 41. The first card should be the load card (Rule 6), then the
load-up, wellness-down card (Rule 7). Only the load card came, on days 37 to 50.

- Rule 7 needs both at once: load at least 2 times the usual week, and energy or soreness worse by at least 1.0 point.
- Load was at 2 times or more on days 37 to 50 only (`trace.csv`, "load ratio").
- On those days the average energy of the last 7 days was down by about 0.9 at most: from 2.9 to 2.0 on days 45 to 50. Check-in
  answers are whole numbers, and no 7-day average of them other than exactly 2 prints as 2.0. So the fall was between 0.85
  and 0.95, under the 1.0 the rule needs.
- The separate counter works from the raw records, soreness included. On each of those 14 days it also called for the load card
  and not for Rule 7. The trace does not list soreness.
- The recent average stayed at 2.0 until day 56 and fell further from day 57. By then the load was no longer high, so there
  was no card.

So the rule did what it says, and the story missed by a small margin. **No sign of a fault** in the app's rule or in its copy.

Our reading, from this one gym and the rule itself: when average energy or soreness gets worse by a little less than 1.0 point
while load is high, and neither reaches 1.0, Rule 7 stays silent, and the coach sees the load card only. The trace does not show
that the late drop was the cause: on day 47 the last 7 days were all after the drop and the days before them all before it, and
the fall was still about 0.9. Whether an earlier drop would have brought the card, these files cannot say.

## The other misses

In the 200 other gyms, 34 stories missed. The run keeps totals for them, not each gym's story, so it does not say in how many gyms
at least one missed, or which athlete missed for which reason. The totals do say this much:

- **In 21 of the 34, the Rule 7 card never came.** FAKE-B1 to B4 should each get one, so 800 in 200 gyms. 779 came. The gap
  outcome step has 268,800 rows, and `summary.json` has 212,916 of them as "not judged": the days with no open gap. So 55,884
  rows have one. The suggestion step has 55,105 rows as "not judged": the quiet days after the card, while the gap is open.
  55,884 - 55,105 = 779, one day for each card. No other athlete can have had one: the stories of FAKE-B5 and B6 held in all
  200, and the rest have no sessions.
- **In the other 13** the card came, and another part of the story did not fit.

On the 120 practice gyms the misses were in FAKE-B1, B2, B3, B4 and once A5, for the reasons listed in
`PREREGISTRATION.md`. Here they are in FAKE-B1 to B4 again, and none in A5.

## What this does not show

- That the rules are right for real athletes, or that any work helped.
- Anything about the ladder or a lesson in the app: a coach cannot see those steps yet (`summary.md`).
- Rules 1 to 5, which had nothing to read here.
