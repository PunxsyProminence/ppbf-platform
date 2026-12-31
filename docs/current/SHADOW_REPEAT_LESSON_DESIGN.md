# SHADOW repeated lessons: can a good lesson earn the two stronger labels? (results and a proposal)

**Status: research. Nothing is adopted and no app code changed; one test was added.** This is item 22 of the algorithm queue. Issue 3013 holds the plan (comment 8140783833), its GO (8140853768) and the approved corrections (8141169598). **All data is synthetic: made-up athletes, not a gym's. No rate here is a forecast.**

Paths: `pilot/` is `apps/web/src/server/pilot/`; `results/` is `research/sim/results/repeat_lesson/`. Lines were read on main at `373e5e4b`. INFERRED marks what I concluded and did not measure. **Every percentage from these runs is in `results/tables.md`**, which `python -I research/sim/repeat_lesson_tables.py` builds from the result files; "table 3" means a table there.

## 1. The answer, in plain English

The app plans three labels for a lesson that seems to have fixed a habit. "Improved after lesson" takes one good result. "Likely worked" takes two, from the same drill on the same habit, given at different times, each checked again a day or more later. "Worked, replicated" takes three. No screen shows any of them yet.

A simulation asked which rule would let a good lesson earn the two stronger labels, without giving them to a lesson that did nothing. It tested today's rules and four other ways.

- **Under today's rules, nobody in the test earned the two stronger labels.** With every lesson working, not one of 384,000 made-up athletes got either in two years.
  - *"Likely worked" can be earned, but expect to see it almost never.* A hand-made record earns it in the app's own judging code (`pilot/lessonJudgement.test.ts`, "what repeated lessons can earn"). It is an unusual one: the third setting is first used in session 16, so the habit is confirmed late; the same drill then helps twice, and between the two lessons the habit comes back for one session.
  - *"Worked, replicated" cannot be reached under today's rules.* A lesson must start within 8 sessions of the habit being confirmed, each check takes 5 sessions, and lessons may not overlap. The first starts after 0 sessions at the earliest, the second after 5, the third after 10, and 10 is more than 8.
- **The other four ways seldom give a stronger label wrongly.** Each was tested twice, on new athletes the second time. In the worst group, 9 of 5,000 made-up athletes got a false "Likely worked" in a year (0.18%). The limit, set before any run, was 5%.
- **But almost nobody earns those labels that way either.** Even when every lesson works, about 3 made-up athletes in 100 earn "Likely worked" in two years under the best of the four, and fewer than 1 in 100 under the others. The best one also assumes the most: an athlete with three confirmed habits that one drill can fix. On the groups run with both, two such habits instead of three brought it from 7.92% down to 3.86%. "Worked, replicated" stays at or under about 3 in 1,000. These are averages over all the groups tested. The easiest group reached 40 in 100, with a drill that cuts the habit to 1 try in 10.
- **Four things stand in the way.**
  1. *A habit that is fixed for good cannot be fixed again.* The second good result must come from the same drill on the same habit. If the first lesson removes the habit for good, there is nothing left to show it on, whatever the other rules say. Only the ways that count another setting or another habit get past this.
  2. *The 8-session limit.* When the habit does come back, a lesson counts only if it starts within 8 sessions of the habit first being confirmed. In the test, dropping one or two of the other rules never got round this one (3d).
  3. *The one-fault rule.* One slip in the trained setting, between the lesson and its check, and the lesson gets no label at all. It hurts the first label too: in the test where every lesson works, 6.8% of athletes earn "Improved after lesson" with it, and 33.3% without it. It also works backwards: the more tries a coach records, the fewer good lessons get credit.
  4. *The bar itself, for a drill that helps in part.* It asks for a clear change. Even with three habits to show it on and the one-fault rule off, a drill that leaves the habit in half of the chances earned "Likely worked" for 7.38% of athletes.
- **Dropping the one-fault rule outright is not the answer.** Then too many lessons that did nothing get "Improved after lesson". And under today's rules nobody in the test truly earned the two stronger labels, with it or without it. A softer version has not been tested.

**Recommendation: keep today's rules, say on the page how rare the two stronger labels are under them, and study the one-fault rule next.** That study decides how many good lessons get the first label, and whether any of the four ways is worth building. Section 6 has the one question for the owner.

| what (made-up athletes) | result | false "Likely worked", worst group | truly earn "Likely worked" | truly earn "Worked, replicated" | who decides |
|---|---|---|---|---|---|
| 0. today's rules | never given | none | 0% | 0% | |
| 1. again after a relapse | confirmed | 0.04% | 0.54% | 0.11% | AI call |
| 2. a relapse with a fresh window | confirmed | 0.08% | 0.75% | 0.25% | AI call |
| 3. staggered across settings | confirmed | 0.02% | 0.54% | 0.02% | owner |
| 4. staggered across habits (athletes with three) | confirmed | 0.18% | 2.84% | 0.29% | owner |

*Made-up athletes; no figure is a forecast. Hold-out for options 1 to 4, the exploration for option 0, a start at most 8 sessions after the count begins. False: of athletes who had a lesson looked at in one year. Earned: of all athletes in two years, when every lesson works. "Improved after lesson" is a weaker claim, and it is not always within 5%: section 3a. Tables 1 and 2.*

## 2. How it was tested

The rule, the cells and the seeds were fixed first: `results/PREREGISTRATION.md`, merged in #3126 (`9995f1ea6`) before any run. In short:

- **An athlete** has a habit that shows in 90% or 95% of chances. The coach gives a lesson whenever the rules allow and never gives up.
- **A false label** is one where any lesson behind it did nothing. 444 kinds of athlete (636 for option 3, 984 for option 4) test it, each with 5,000 athletes who had a lesson looked at in one year.
- **An option holds** when the one-sided 95% upper bound is at or below 5% in every one of those cells, for both stronger labels. Each option is judged alone. One that holds is run once more on new seeds, the hold-out: that is "confirmed".
- **Reach** is the share of athletes who truly earn a label in two years when every lesson works.
- **The one-fault rule as built decides.** Every figure is also given with that rule off, which decides nothing.

| step | commit | files |
|---|---|---|
| switches and exploration | `afbe12349` | `switches.json`, 38 `exploration_*.json` |
| selection, before any hold-out run | `050782065` | `selection.json` |
| hold-out and confirmation, options 1 to 4 | `804ae0c98` to `2e7aa8346` | 17 `holdout_*.json`, 4 `confirmation_*.json` |
| sensitivity | `8622f937b` to `0d59bb4a7` | 28 `sensitivity_*.json` |

**Departures from the pre-registration: none found.** What was checked:
- All 89 expected files are there, each added by one commit and never changed after. The table script reads each through the runner's own check (its cells, each once and in full, its size, its master seed, counts that agree). It works out the selection and the four confirmations again, and they are the same.
- All 84 run files, `selection.json` and the confirmations name the same six code ids, and those are the ids at `9995f1ea6`, at the runs' commit `f1fcd8ec2` and on main today. To see them: `git rev-parse f1fcd8ec2:research/sim/repeat_sim`, and the same for `ppbf_sim`, `repeat_lesson.py`, `item8a.py`, `item8c.py` and the pre-registration.
- No cell reached the cap on athletes drawn (table 1).

**Worth knowing, though the rule allows them:**
- The PC shut down during part 5 of option 4's hold-out. By the runner's log, which is not committed, the part began at 16:02Z on 29 December and left an empty unfinished file. That was deleted and the part was given again at 14:37Z on 30 December, as the README says.
- The runs used 6 processes, not the README's 12. The benchmark, in the same log, put one command at 17 to 24 minutes with 6 and 19 to 26 with 12. Each chunk has its own seed, so the number of processes changes no count.
- Five commands took 32 to 39 minutes, over the GO's guide of about 30.
- Commit `6c22ae6ff` says "the switches and the exploration" but holds parts 1 to 4 of option 4's hold-out.

## 3. The results

### 3a. False labels

The cell with the highest bound. Each entry: false athletes of 5,000 taught, the rate, and the upper bound. The limit is 5%.

| option | start within | run | result | "Likely worked" | "Worked, replicated" | "Likely worked", one-fault rule off | "Worked, replicated", off |
|---|---|---|---|---|---|---|---|
| 0 | 3 | exploration | never given | 0 (0.00%); 0.05% | 0 (0.00%); 0.05% | 0 (0.00%); 0.05% | 0 (0.00%); 0.05% |
| 0 | 8 | exploration | never given | 0 (0.00%); 0.05% | 0 (0.00%); 0.05% | 1 (0.02%); 0.09% | 0 (0.00%); 0.05% |
| 1 | 3 | exploration | holds | 2 (0.04%); 0.12% | 0 (0.00%); 0.05% | 7 (0.14%); 0.26% | 2 (0.04%); 0.12% |
| 1 | 8 | exploration | holds, picked | 2 (0.04%); 0.12% | 0 (0.00%); 0.05% | 13 (0.26%); 0.41% | 4 (0.08%); 0.18% |
| 1 | 8 | **hold-out** | **confirmed** | 2 (0.04%); 0.12% | 0 (0.00%); 0.05% | 11 (0.22%); 0.36% | 2 (0.04%); 0.12% |
| 2 | 3 | exploration | holds | 4 (0.08%); 0.18% | 0 (0.00%); 0.05% | 18 (0.36%); 0.53% | 4 (0.08%); 0.18% |
| 2 | 8 | exploration | holds, picked | 5 (0.10%); 0.21% | 0 (0.00%); 0.05% | 25 (0.50%); 0.69% | 6 (0.12%); 0.23% |
| 2 | 8 | **hold-out** | **confirmed** | 4 (0.08%); 0.18% | 1 (0.02%); 0.09% | 27 (0.54%); 0.74% | 3 (0.06%); 0.15% |
| 3 | 3 | exploration | holds | 1 (0.02%); 0.09% | 1 (0.02%); 0.09% | 5 (0.10%); 0.21% | 2 (0.04%); 0.12% |
| 3 | 8 | exploration | holds, picked | 3 (0.06%); 0.15% | 1 (0.02%); 0.09% | 11 (0.22%); 0.36% | 3 (0.06%); 0.15% |
| 3 | 8 | **hold-out** | **confirmed** | 1 (0.02%); 0.09% | 0 (0.00%); 0.05% | 14 (0.28%); 0.43% | 1 (0.02%); 0.09% |
| 4 | 3 | exploration | holds | 3 (0.06%); 0.15% | 1 (0.02%); 0.09% | 20 (0.40%); 0.58% | 3 (0.06%); 0.15% |
| 4 | 8 | exploration | holds, picked | 6 (0.12%); 0.23% | 1 (0.02%); 0.09% | 43 (0.86%); 1.10% | 9 (0.18%); 0.31% |
| 4 | 8 | **hold-out** | **confirmed** | 9 (0.18%); 0.31% | 1 (0.02%); 0.09% | 38 (0.76%); 0.99% | 8 (0.16%); 0.28% |

- **A low false rate is cheap when a label is hardly ever given.** Read this table with the next one.
- For comparison only, a stricter line of 0.25% (5% of 5%, which nothing has ruled): as built, options 1 to 3 have both bounds under it on the hold-out, and option 4's bound for "Likely worked" is over it.
- **The weakest label has more false ones.** In an athlete with three habits (option 4's cells) "Improved after lesson" was false for up to 8.70% of those taught in a year, and that rate was over 5% in 48 of 984 cells. Each habit there is judged by today's rule, so this is a fact about having three habits coded, not about option 4 (INFERRED). With one habit the worst was 4.48% (option 3; 4.26% for options 1 and 2, 4.06% today). This label claims no cause and decides nothing here (table 2).

### 3b. How often a true label is reached

Mean over the cells where every lesson works; "off" is the same with the one-fault rule off (table 1).

| option | start within | run | "Improved after" | off | "Likely worked" | off | "Worked, replicated" | off |
|---|---|---|---|---|---|---|---|---|
| 0 | 3 | exploration | 6.80% | 33.27% | 0.00% | 0.00% | 0.00% | 0.00% |
| 0 | 8 | exploration | 6.80% | 33.27% | 0.00% | 0.00% | 0.00% | 0.00% |
| 1 | 3 | exploration | 6.80% | 33.27% | 0.52% | 6.31% | 0.10% | 2.86% |
| 1 | 8 | exploration | 6.80% | 33.28% | 0.52% | 6.31% | 0.10% | 2.86% |
| 1 | 8 | **hold-out** | 6.82% | 33.49% | **0.54%** | 6.39% | **0.11%** | 2.90% |
| 2 | 3 | exploration | 6.80% | 33.27% | 0.78% | 6.91% | 0.26% | 3.55% |
| 2 | 8 | exploration | 6.80% | 33.28% | 0.78% | 6.91% | 0.26% | 3.55% |
| 2 | 8 | **hold-out** | 6.82% | 33.49% | **0.75%** | 6.98% | **0.25%** | 3.51% |
| 3 | 3 | exploration | 9.91% | 29.35% | 0.39% | 2.93% | 0.01% | 0.22% |
| 3 | 8 | exploration | 11.17% | 32.13% | 0.55% | 4.41% | 0.01% | 0.43% |
| 3 | 8 | **hold-out** | 11.19% | 32.10% | **0.54%** | 4.40% | **0.02%** | 0.43% |
| 4 | 3 | exploration | 13.18% | 52.73% | 2.15% | 17.24% | 0.23% | 4.00% |
| 4 | 8 | exploration | 14.97% | 58.28% | 2.87% | 23.00% | 0.31% | 5.08% |
| 4 | 8 | **hold-out** | 14.94% | 58.38% | **2.84%** | 22.92% | **0.29%** | 5.10% |

The hold-out agrees with the exploration throughout.

**"Likely worked" by what was varied** (hold-out, 8 sessions; in brackets with the one-fault rule off; table 3):

| | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|
| habit cut to 0.1 of chances | 2.04% (17.97%) | 2.85% (19.38%) | 2.08% (13.47%) | 10.54% (57.03%) |
| to 0.3 | 0.10% (6.40%) | 0.17% (7.13%) | 0.08% (3.46%) | 0.77% (26.48%) |
| to 0.5 | 0.00% (1.13%) | 0.00% (1.32%) | 0.00% (0.61%) | 0.04% (7.38%) |
| to 0.7 | 0.00% (0.04%) | 0.00% (0.07%) | 0.00% (0.04%) | 0.00% (0.78%) |
| 2 chances a session | 1.13% (3.09%) | 1.82% (5.30%) | 0.58% (0.95%) | 6.33% (14.61%) |
| 5 chances | 0.42% (7.56%) | 0.39% (7.57%) | 0.74% (3.96%) | 1.92% (25.36%) |
| 10 chances | 0.06% (8.51%) | 0.05% (8.06%) | 0.31% (8.28%) | 0.27% (28.78%) |
| a third of the chances in the trained setting | 0.79% (6.37%) | 1.10% (7.03%) | 0.62% (4.97%) | 3.98% (23.04%) |
| two thirds | 0.29% (6.40%) | 0.41% (6.92%) | 0.46% (3.82%) | 1.69% (22.80%) |
| the gain lasts 8 weeks | 1.07% (12.77%) | 1.51% (13.95%) | 0.65% (5.36%) | 2.82% (22.98%) |
| the gain lasts for good | 0.00% (0.00%) | 0.00% (0.00%) | 0.43% (3.44%) | 2.85% (22.85%) |
| highest cell | 13.05% (54.00%) | 20.60% (49.10%) | 6.50% (46.70%) | 39.75% (76.10%) |
| cells where nobody earned it | 156 of 192 (108) | 155 of 192 (106) | 253 of 384 (148) | 206 of 384 (20) |

- **Options 1 and 2 never credit a lesson that sticks.** In the simulator a second lesson adds nothing while the first one's gain still holds, so a label on it counts as false. For a habit that is almost gone that is a fact; for one that is only halved it is a choice (section 7). Those labels go only to lessons whose gain was lost.
- **Option 3 works better when the lesson does not spread:** 0.80% when it changes the trained setting only, 0.28% when it changes them all. Yet every label also asks for improvement in another setting.
- **As built, more recorded chances mean fewer labels.** With 2, 5 and 10 chances a session, today's rules give a true "Improved after lesson" to 13.91%, 4.99% and 1.50% of athletes. With the one-fault rule off it is 26.36%, 35.21% and 38.24%. More chances are more chances for the one slip.

**Weeks to the first true label** (hold-out; the week by which 10%, half and 90% of those who earned it had it; table 5; every combination of effect, chances and trained share is in table 4):

| | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|
| "Likely worked" | 27, **36**, 73 | 20, **23**, 55 | 11, **22**, 59 | 10, **19**, 37 |
| "Worked, replicated" | 47, **65**, 92 | 32, **39**, 71 | 13, **30**, 68 | 16, **20**, 43 |

"Improved after lesson" is given in week 7 to half of those who earn it under today's rules. Options 3 and 4 are quicker because the next lesson need not wait for a relapse.

### 3c. False labels for each lesson, and for each label given

As built, hold-out (option 0: exploration). Table 6 has the rest.

| option | no lesson works: false "Likely worked" for 1,000 lessons looked at | some work, some do nothing: false of those given | every lesson works: false of those given |
|---|---|---|---|
| 0 | 0.000 | none given | none given |
| 1 | 0.008 | 4 of 7,954 (0.05%) | 3 of 2,536 (0.12%) |
| 2 | 0.019 | 17 of 16,318 (0.10%) | 6 of 4,416 (0.14%) |
| 3 | 0.001 | 9 of 2,376 (0.38%) | 11 of 4,283 (0.26%) |
| 4 | 0.022 | 53 of 31,634 (0.17%) | 26 of 24,090 (0.11%) |

In these mixes nearly every label given was right. That is no promise for a gym: where no lesson works, every label is false, so it depends on how many lessons work, which nobody knows. A lesson that works can still have a false one: when it is given while an earlier gain already does all it could, crediting it would count one change twice.

### 3d. What blocks a second lesson, ranked

Today's rules with pieces switched off one at a time, in every pair, and all together: 12 cells of 1,000 athletes, two years (table 7). Deciding nothing. **When the lesson sticks** (to 0.1 or to 0.5), no switch and no pair gives a single true "Likely worked", for the reason in 3b; all eight off gives 41.24% and 21.43% false. So this ranking is only about a habit that comes back. True "Likely worked" when the lesson works and the habit comes back after 8 weeks:

| rank | switched off | truly earn "Likely worked" | false ones, of those taught |
|---|---|---|---|
| | nothing, or any other single piece | 0% | 0% to 0.70% |
| **1** | **the 8-session limit, alone** | **17.50%** | 0% |
| **2** | the limit and **the one-fault rule** | **61.82%** | 0% |
| 3 | the limit and the delayed re-check | 37.65% | 0.03% |
| 4 | the limit and the trend ceiling | 21.18% | 0% |
| 5 | the limit and the 84-day baseline | 17.50% | 0% |
| 6 | the limit and the no-overlap rule | 15.80% | **9.60%** |
| 7 | the limit and D23, or the limit and SIA-23 | 0% | 0% |
| | any pair without the limit | 0% | 0% to 1.93% |
| | all eight | 0% | **42.30%** |

- **"False" here means one gain credited twice.** Every lesson works in these 12 cells, so the column says nothing about drills that do nothing.
- **For a habit that comes back, the 8-session limit is the first lock.** No other single piece, and no pair without it, gives one true "Likely worked".
- **The one-fault rule is the second,** and the biggest once the limit is open.
- **Dropping D23, SIA-23 or the no-overlap rule does not help.** Without D23 or SIA-23, and with no limit, this untiring coach gives about 37 lessons an athlete, one straight after the other. The habit never comes back, so no second lesson can show anything (INFERRED from the lesson counts). Without the no-overlap rule one gain is credited twice.
- Lifting the limit was not a candidate. The bar's values were tested only up to 8 sessions (`SHADOW_LESSON_BAR_V2.md`, section 4). Options 1 and 2 start the count again after a relapse instead.

### 3e. One change at a time

False "Likely worked" (the cell with the highest rate, and that cell's bound) and reach, as built, at 8 sessions. These cells have effects of 0.1 and 0.5 only, so compare with the first row, not with 3b (table 8).

| changed | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|
| nothing | 0.02%; 0.09%; reach 1.55% | 0.06%; 0.15%; reach 2.42% | 0.02%; 0.09%; reach 0.65% | 0.10%; 0.21%; reach 7.92% |
| 1 session a week | 0.06%; 0.27%; 2.29% | 0.12%; 0.37%; 2.67% | 0%; 0.16%; 0.26% | 0.41%; 0.73%; 8.97% |
| start level 0.85 | 0%; 0.20%; 1.00% | 0%; 0.20%; 1.40% | 0%; 0.14%; 0.39% | 0%; 0.14%; 5.47% |
| trend 0.1 | 0%; 0.47%; 0% | 0%; 0.47%; 0% | 0%; 0.35%; 0% | 0.18%; 0.45%; 5.99% |
| the gain spreads by half | 0.06%; 0.28%; 0.16% | 0.06%; 0.29%; 0.21% | 0%; 0.14%; 0.66% | 0.20%; 0.44%; 1.16% |
| the snapshot saved once, never again | 0.05%; 0.23%; 0.00% | 0.05%; 0.23%; 0.00% | 0%; 0.14%; 0.64% | 0.26%; 0.52%; 5.88% |
| two habits, not three | | | | 0.07%; 0.30%; 3.86% |
| habits nearly in step | | | | 0.13%; 0.41%; 7.72% |
| half the gain carries over to the other habits | | | | 0.15%; 0.38%; 2.73% |

- **No cell went over 5% for either stronger label,** in any of the 28 runs, with the one-fault rule on or off, and no cell's bound did: the highest was 4.00%, in a cell with 65 athletes taught and no false label. Option 0 gave none.
- **"Improved after lesson" did,** as built: with one habit (options 0 to 2), at trend 0.1 (5 of 24 cells, highest 10.09%), with a snapshot saved once (4 of 32, 5.69%) and at start level 0.85 (1 of 16, 5.48%); in option 3 at trend 0.1 (1 of 24, 7.06%); in option 4 in every run (2 to 16 cells, highest 10.64%). Table 8 names the cells and gives the rule off.
- Some cells had few athletes taught (as few as 65 of 2,000), so a rate of 0 there says little.
- No made-up athlete with two habits earned "Worked, replicated".

## 4. What each option would mean

| option | what would change in the app | whose call | what it costs |
|---|---|---|---|
| **0. today** | nothing | | "Likely worked" stays as rare as in the test, where nobody earned it, and "Worked, replicated" out of reach |
| **1. again after a relapse** | the count of sessions since the tier (`sessionsSinceTier`, `pilot/lessonTestedRange.ts:202`) starts again once a passed lesson's label was taken back and the tier is reached again | AI call | small to build, but it needs saved take-backs, which nothing stores yet. In the test only lessons whose gain was lost earned the label. Half of those who do wait 36 weeks |
| **2. a fresh window** | as 1, and for that lesson the pattern and the baseline read only sessions from the one the relapse was found in | AI call | as 1, and the baseline window (`lessonBaselineWindows`, `lessonTestedRange.ts:124`) starts at the relapse, not 84 days back. Needs the relapse's session kept. The app also turns down a baseline under 9 sessions (`:23`, `:310`), and the simulation let one start on 7. So its reach in the app would be lower than shown, or its lessons would start later (INFERRED) |
| **3. across settings** | a standing, a baseline and a look for each setting of a habit | **owner's** | changes the standing a lesson is held to: today there is one for each habit, and D23 asks that it be `established`. The `established` tier asks for 3 settings (`pilot/learningPolicyApprovedV1.ts:54`) and one setting's standing can never have them, so that number goes, for this use |
| **4. across habits** | results from the same drill on different habits count too, beside repeats on one habit; no two lessons open at once | **owner's** | below |

**Which of the card's numbers option 2 touches: none.** The owner's card (OD-2026-10-17-027) names 3, 5 and 7 sessions, 80% or more of at least 8 chances, 2 or more settings, 14 or more days and a second coach's check. Option 2 keeps them all, and the tier's stricter code values too: 7 sessions, 12 chances, a 0.9 share, 28 days, 3 settings. They must be met inside the shorter window. It changes two things that are not on the card: the 84 days (`learningPolicyApprovedV1.ts:29`), and the baseline the lesson bar was tested with, an AI call. The ruling's record says that detail from the research report which is not on the card is "not his words" (`OWNER_DECISIONS.md:10621`). It does not name the 84 days among its examples, so putting them there is my reading, which App Overwatch's corrections share (8141169598).

**Option 3 also touches "2 or more settings".** The card asks that of a Pattern, the step below Established, and a standing in one setting has one (INFERRED).

**What option 4 costs:**
- **It changes what the label says.** Today it speaks about a lesson on one habit. It would speak about a drill, across habits.
- **It reverses call A.** The same lesson now means the same protocol version, and a protocol names one habit (`intervention_protocols.behaviour_key`). So "the same drill" would need a record that nothing holds today.
- **The label step refuses it.** A record of another habit is `RECORD_OUT_OF_SCOPE` (`pilot/lessonLabelStep.ts:207`, `:369`), and another protocol is `ANOTHER_LESSON` (`:240`). Both checks, and everything that hands records in, would take several habits.
- **The no-overlap rule widens** from one habit to all of an athlete's habits taught with that drill, so one lesson makes the others wait.
- **Its reach assumes an athlete with three confirmed habits that one drill can fix.** We have no data on how common that is. With two such habits reach falls by about half (3.86% against 7.92%, in 3e's cells).

## 5. Two findings for item 12, the lesson evaluator

1. **The 8-session count now has app code.** When the GO was written it had none. Since #3139 it is `sessionsSinceTier` and `STARTED_LONGER_AFTER_TIER_THAN_TESTED` (`pilot/lessonTestedRange.ts:202`, `:308`), asked by `pilot/lessonJudgement.ts:228`. The evaluator calls that; nothing in the app calls the evaluator. It counts as the simulation did: 8 sessions after the one that reached the tier pass, 9 do not. That is from reading both; no golden file holds the two together.
2. **One fault between the lesson's end and its look blocks every label** (`pilot/patterns/lessons.ts:860-866`), so the 23 and 46 of 18,000 in `SHADOW_LESSON_CONVERTER_DESIGN.md` 8c are upper bounds: those runs left that blocker out. How much it takes away is now measured on other cells: under today's rules true "Improved after lesson" falls from 33.27% to 6.80%.

More on that rule, which item 12 should know:
- I found no ruling that asks for it (searched `OWNER_DECISIONS.md` for "regress"). It came with the engine on 2026-08-14 (`e28d51660`), before the bar was approved.
- The approved bar has one rule for a fault that came back: 3 in a row, back inside the baseline range (`regressionAfterConsecutive`, `learningPolicyApprovedV1.ts:79`). The label step uses it after the look, to take a label back. The engine's rule does another job, before the look, and asks for far less: one fault.
- **It does protect something.** With it off, false "Improved after lesson" went over 5% of athletes a year in 29 of 444 cells under today's rules, at most 7.84%, against none and 4.06% with it on (exploration, table 2). The stronger labels stayed under 1% in the same test, for every option.
- The app now has a second guard the simulation lacks: the fault must be rarer in the trained setting after the lesson than before (`NO_IMPROVEMENT_IN_TRAINED_SETTING`, `patterns/lessons.ts:782`). So the "off" figures may overstate the harm of dropping the rule (INFERRED).

## 6. Recommendation, and the one question for the owner

**Recommended:**
1. **Keep today's rules.** Do not build options 1 to 4 now. They seldom label wrongly, but a label that between 0.5 and 3 made-up athletes in 100 earn, in a test where every lesson works, is not worth its cost.
2. **Say so on the page.** Wherever lesson labels are first shown, say: in our test with made-up athletes nobody earned "Likely worked" under the rules in force, so expect to see it almost never; "Worked, replicated" cannot be reached under them. Say too that this says nothing about the lesson. An AI call.
3. **Study the one-fault rule next,** in its own pre-registered run with new seeds. An AI call, for App Overwatch to queue.
   - *What it can do:* in the test, dropping the rule raised only "Improved after lesson", from 6.80% to 33.27%. The two stronger labels were never truly earned, with the rule on or off. "Likely worked" can be earned but almost never; "Worked, replicated" needs one of options 1 to 4, or a longer limit, as well. So run it with today's rules and with options 2 and 4.
   - *What caps it:* the bar. With the rule off, today's rules give "Improved after lesson" to 64.29%, 41.83%, 20.69% and 6.27% for a habit cut to 0.1, 0.3, 0.5 and 0.7 of chances (table 3). In the switch runs, dropping the trend ceiling as well lifts it from 62.70% to 85.70% for a habit cut to 0.1 for good (table 7).
   - *What to test:* the approved bar's own 3 in a row, and versions that read a whole session. 3 in a row has a known cost: used after the look at 2 chances a session and a fault share of 0.3, it took back 10.1% of labels that still held within 5 sessions and 32.9% within 20; at a share of 0.5, where a softer rule would matter most, 34.9% and 80.1% (`SHADOW_LESSON_CONVERTER_DESIGN.md`, 8c).
   - *What must decide:* "Improved after lesson" has to be a deciding label there, because dropping the rule outright failed on it. Include the trained-setting guard the app now has.
4. **Ask the owner one thing: what the label may mean.** That does not depend on the reach, so it can be ruled once. Nothing waits for the answer.

**Why not option 1, the plain fallback?** It seldom labels wrongly and is an AI call. But it rewards only lessons whose gain was lost, half of the athletes who earn it wait 36 weeks, and 0.54% earn it.

**Why ask about option 4 at all?**
- It credits lessons that stick as often as those that do not (2.85% and 2.82%). Option 3 also credits them, but less often (0.43%), and it changes a number of the tier.
- It has the most room if a better one-fault rule is found: 22.92% with that rule off, against 4.40% to 6.98% for the others. That is a ceiling. No rule that could be adopted has reached it.
- Repeating a result across habits is a recognised kind of evidence that a lesson works, with limits (section 8).

> **QUESTION FOR the owner:** When a drill fixes a habit for good, you can't fix that habit again to show the drill works. If the same drill then fixes a second habit in the same boxer, may the app say "Likely worked"?
>
> - **A (recommended): Yes.** The label would be about the drill. Coaches would note which lessons share a drill, and other habits taught with it would wait their turn. It would still be rare. Of made-up boxers with three such habits, about 3 in 100 earned it in two years over all the drill strengths we tried: about 1 in 10 when the drill nearly removed the habit, almost none when it halved it. Of the made-up boxers who had a lesson judged in a year, fewer than 1 in 100 got the label wrongly.
> - **B: No.** The drill stays at "Improved after lesson", however many of that boxer's habits it fixes.
>
> Nothing changes in the app yet either way. A yes is built only after we have studied another rule: today, one slip in the setting that was trained, before the lesson's check, takes its credit away.

### The numbers behind the question

All from made-up athletes. None is the chance that a label given in the gym is right.

- **Today's rules.** Neither stronger label was truly earned in the test, with the one-fault rule on or off. "Likely worked" can be earned but almost never; "Worked, replicated" cannot be reached without a rule change (section 1).
- **What a yes adds.** Good results on different habits count beside repeats on one habit. Two make "Likely worked", three make "Worked, replicated"; each lesson has its own time, no two at once, and its own delayed re-check. A habit where the drill showed no result does not count against it, as today.
- **What a no leaves.** Only repeats on the same habit count, as today. A habit that comes back did not earn the label in the test under today's rules either.
- **How often it showed,** in two years when every lesson works, for athletes with three habits the drill can fix: "Likely worked" for 10.54% if the drill cuts the habit to 1 chance in 10, 0.77% to 3 in 10, 0.04% to 5 in 10, and 2.84% over all strengths tried; "Worked, replicated" for 0.29%. Two habits instead of three, compared on the same groups: 3.86% against 7.92%, and nobody with two earned "Worked, replicated".
- **How often it was wrong,** of the athletes who had a lesson judged in a year, in the worst group of the main runs: a false "Likely worked" for 0.18% with today's one-fault rule (one-sided 95% upper bound 0.31%), and at most 0.86% with no such rule (1.10%). In the side runs, where one thing was changed, one group reached 0.41% with today's rule (0.73%). Each bound is for that one group.
- **The condition.** A yes is built only after the one-fault rule is settled (one slip in the trained setting between a lesson and its check, and the lesson gets no label), and only if false "Likely worked" and "Worked, replicated" labels stay under 5%.
- **Apart from that,** in athletes with three habits "Improved after lesson" is false for over 5% in 48 of the 984 groups, with today's one-fault rule. With one habit the highest is 4.48% in the main runs.

**Option 3 (counting each setting of one habit) is the owner's too.** It is not recommended: it earned "Likely worked" for 0.54% and "Worked, replicated" for 0.02%, less than option 4, and it gives up the tier's 3 settings.

Searched for an earlier answer, by subject and by other wordings (staggered, replicated, likely worked, different or second habit, same drill): `OWNER_DECISIONS.md` has the card itself (`:10611`) and nothing on two habits.

## 7. Limits

- **Synthetic athletes.** The levels, the noise, the trends, how faults come and go, how long a gain lasts and the time between habits are choices. No gym's data stands behind them.
- **A mean over cells is not a forecast.** Each cell counts the same, and nobody knows how common each kind of athlete is.
- **No data on two things that drive the result:** how many athletes have two or three confirmed habits at once, and how often one drill works on several.
- **An untiring coach.** Lessons start whenever the rules allow, nobody misses a session, delivery and review are always recorded, and the two coaches `established` needs are taken as met. A gym would see fewer lessons and fewer labels.
- **The app is now stricter than the simulation.** It also checks the time of day, coach calibration, improvement in the trained setting, a baseline of at least 9 sessions and no more than 2 coded sessions in any week. Each can only take labels away or make a lesson wait (INFERRED), so reach in the app would be lower. The simulation lets a lesson start on 7 sessions, so the 9 matter to every option, and most to option 2, whose baseline starts again at the relapse, and option 3, whose settings have shorter series.
- **Two choices of the simulator that shape the result.**
  - *Gains do not add up.* A second lesson on a habit the first still helps changes nothing: the larger gain counts (`research/sim/repeat_sim/season.py`, `_shifts`). For a habit cut to half that is a choice, because it could be cut again. A reviewer let gains add up in a small run of options 0 to 2, outside the registered runs, with a habit cut to half, and still saw no true "Likely worked" under any of them (#3214, comment 8232682719, C-06).
  - *An athlete can use all three settings from the first day,* and each chance's setting is drawn at random. So a habit is rarely confirmed late because a setting was missing, which is how the record in section 1 earns "Likely worked" (INFERRED from the shares drawn). With 2 chances a session a setting can go unseen for a while.
- **Not run:** a softer one-fault rule; three or more sessions a week; options 1 to 4 with a longer limit than 8; the bar's second way to take a label back (the effect rule failing at a follow-up), which would reopen the count somewhat more often in options 1 and 2; gains that fade slowly.
- **Not held to app code by a test:** the 8-session count and the take-back. They have hand-worked cases only.
- Identical draws on another operating system are not promised.

## 8. Outside source

One was opened for this document: Kratochwill and others (2010), *Single-case designs technical documentation*, version 1.0 (pilot), What Works Clearinghouse, <https://ies.ed.gov/ncee/WWC/Docs/ReferenceResources/wwc_scd.pdf>.

- **Across habits is a standard way.** "The multiple baseline design involves an effect replication option across participants, settings, or behaviors" (p. 7). The lesson then starts at a different time in each.
- **It suits what cannot be undone.** Where a change is unlikely to go back after the first lesson, it finds a staggered design more fitting than taking the lesson away again. Its example staggers across cases (p. 3).
- **It also looks at the habits not yet taught.** If they change when the first one is taught, the rating drops (p. 17). Option 4 checks that only in part: the second habit must still be `established` when its own lesson starts, so one that has dropped below the tier by then cannot be used.
- **It asks for three, and it counts failures.** At least three attempts to show an effect, at three different times (p. 15); its footnote 9 calls three a professional convention. Fewer than three shown effects it rates as no evidence, and three with one clear non-effect get a lower rating (p. 16).

So it supports counting other habits as evidence, not as proof, and our labels ask less than it does. "Likely worked" rests on two results. And a lesson that showed no result lowers no label, which is today's design for one habit too: the bar misses most lessons that work, so "no effect" is not read as failure (`SHADOW_LESSON_CONVERTER_DESIGN.md`, section 8). With option 4 it matters more, because one drill could show nothing on several habits and still carry the label for two (INFERRED).

It is a standard for research studies, not for a gym's records, and it does not speak about our rules. A newer edition exists (handbook 5.0, 2022); I did not open it, nor the 2022 review the plan names.

## 9. Reviews and how to re-run

**Reviews.** The rule and the code were reviewed before any run (#3126). Two reviewers with fresh context read this document: one worked out its numbers from the result files with a script of its own, the other attacked the conclusions. Two outside reviews followed (#3214, comments 8232163466 and 8232682719), then a second look by each (8233281911 and 8233367476), and this text has their fixes. What each found is in the pull request. The calls above are proposals until App Overwatch's reviewers agree.

**The tables:** `python -I research/sim/repeat_lesson_tables.py` writes `results/tables.md` again; `git diff` should show nothing.

**The runs:** the README's section on repeated lessons has the order. A new run needs an empty `results/` folder at `f1fcd8ec2`, because no file is written over. They were made with Python 3.14.6 on Windows 11. Compare the `results` part of each file; the header holds the time and the machine.
