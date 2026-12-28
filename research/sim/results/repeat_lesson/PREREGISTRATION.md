# Repeated lessons: pre-registration (written and merged before any run)

Synthetic data only. Research, not policy: an option that holds here is a PROPOSAL, and running it adopts nothing. Options 3 and 4 are
the owner's to adopt. So is option 2 if it changes a number on the owner's card (7 sessions, 80%, 2 or more settings). As run here it
does not: the tier's own bar stays, over a shorter window (App Overwatch, issue 3013 comments 8140853768 and 8141169598).

**The question.** The stronger labels need 2 and 3 staggered lessons with a delayed re-check (`likely_worked`, `worked_replicated`:
`learningPolicyApprovedV1.ts`, `labels`). Today a lesson that works removes the fault the next one would need. Which rule makes those
labels reachable without false ones?

**Seen before writing this:** hand-made series with no random numbers (PLAN, comment 8140783833); the relay's own runs (comment
8140874290); how long the code takes; the share of athletes who get a lesson at all (from which the cap was chosen); and tests on
made-up seeds, which show that each option's labels can occur in one easy cell. No false-label rate and no reach from this simulator has
been looked at.

## The options

Each option is run with a lesson allowed at most 3, and at most 8, sessions after the count begins.

| option | the count begins | the pattern and the baseline read | a second lesson |
|---|---|---|---|
| 0. today | the first time the tier is reached | the last 84 days | the same behaviour |
| 1. again after a true relapse | also when the tier is reached after a passed lesson was **taken back** | the last 84 days | the same behaviour |
| 2. a relapse with a fresh window | as 1 | only sessions from the one the take-back was found in | the same behaviour |
| 3. staggered across settings | the first time each setting's tier is reached | that setting's own chances | another setting of the behaviour |
| 4. staggered across behaviours | the first time each behaviour's tier is reached | the last 84 days | another behaviour, the same drill |

- **Taken back:** 3 faults in a row since the look, in any setting, each in a session back inside the baseline range or worse. A clear
  chance breaks the run. This is the approved bar's rule (`regressionAfterConsecutive`) as pull request #3125 reads it. The next lesson
  ends the watch. **The bar's other half is left out:** a label is also taken back when the effect rule fails at a follow-up in week 1,
  4 or 12. With it, options 1 and 2 would reopen the count somewhat more often than here.
- **Every option keeps** D23 with the tier's bar, the snapshot saved by the start (SIA-23; here one is saved after every session), no
  two lessons open at once (call B; across settings and behaviours too), the v2 values, and one look after 5 sessions.
- **The tier's bar is `established`:** 7 sessions, 12 chances, a 0.9 share, 28 days, 3 settings, not 2 misses running. Option 3 cannot
  keep the 3 settings: its standing is one setting's. That number is one more thing adopting option 3 would change.
- **In options 3 and 4 a repeat on the same setting or behaviour still counts** when today's rules allow it.

## One athlete

- **A session:** the fault's log-odds are a start level, AR(1) noise (SD 1), less a trend toward better, less a step while a lesson
  works. Each chance is a separate draw, in one of three settings: the trained one, and two that share the rest.
- **The coach** starts a lesson right after a session whenever the rules allow, on the count that runs out first, and tries again until
  the year ends. When two counts run out together, the first setting or behaviour goes first. In some cells the coach **waits** instead,
  to the last session the limit allows, or 5 sessions sooner for each other setting or behaviour also waiting: the lesson bar's own runs
  had more false effects at longer waits (`SHADOW_LESSON_BAR_V2.md`, section 4).
- **A lesson** ends the day it starts. Delivery, the coach's review ("match"), coaches, calibration and times of day are taken as met,
  except that a lesson with different coaches before and after is blocked.
- **Behaviours in option 4:** three, coded from the same day or 12 sessions apart, their noise correlated 0.5. An athlete with three
  such faults is an assumption: we have no data on how common that is.

## The cells

Two sessions a week, start level 0.90 or 0.95. All combinations of the values in a row:

| row | values | cells |
|---|---|---|
| **1. no lesson does anything** | 2, 10 chances a session; noise correlation 0, 0.3, 0.6; 7 stories (below). A coach who starts at once: the trained setting has 1/3 or 2/3 of the chances. A coach who waits: 1/3 | 252 |
| **2. some lessons work and some do nothing** | 2, 10 chances; noise correlation 0, 0.6; only the first works, all but the first, or all but the third; to a share of 0.1 or 0.5; trained setting 1/3; and four settings of the rest: plain, trend 0.05, the colleague who records 80%, a coach who waits | 192 |
| **3. every lesson works** | 2, 5, 10 chances; noise correlation 0, 0.6; to a share of 0.7, 0.5, 0.3, 0.1; for good or for 8 weeks; trained setting 1/3 or 2/3 | 192 |

- **Which lesson is "the first"** is the first one given in options 0 to 2, and the first setting or behaviour in options 3 and 4. In
  row 2 a gain lasts 8 weeks in options 0 to 2 and for good in options 3 and 4.
- **Option 3** runs rows 2 and 3 twice: the gain spreads to the other settings in full, or not at all. In the other options it always
  spreads.
- **Option 4** runs every row twice, its behaviours coded from the same day or 12 sessions apart. It also has the two comes-and-goes
  stories with all three behaviours gone **at the same time** (24 cells for a coach who starts at once and 24 for one who waits, before
  doubling).

So 444 cells decide for options 0 to 2, 636 for option 3 and 984 for option 4.

**The seven stories:**
- a steady fault, with a trend toward better of 0, 0.02 or 0.05 SD a session;
- a fault that comes and goes by itself: on average 12 sessions there and 6 away, or 30 and 10. Away, its share is 0.1;
- the same two coaches, who trade places: a colleague who records 80%, or 60%, of the faults shown takes 20% of the sessions, but 80%
  from a lesson's start to its look. The app's coach check cannot see this (`SHADOW_LESSON_BAR_V2.md`, section 6).

**Size:** in each cell of rows 1 and 2, athletes are made for one year until 5,000 of them had a lesson looked at; row 3 has 2,000
athletes for two years. (With a fixed number of athletes, some cells had too few lessons to judge.)

**The cap:** a chunk of 100 stops after 30,000 athletes, 300 for each one it needs, so a cell stops at 1,500,000. A cell that stops
short is CANNOT TELL, whatever its rate: it can neither let an option hold nor fail it. It is reported with its athletes drawn. The cap
is only there so that no command runs without end, and must not decide a result by itself. In trials on the development seed, options 0,
3 and 4 at both delays, the rarest deciding cell needed about 62 athletes for each one taught (option 0 at 8 sessions, a coach who
waits, the colleague who records 60%). That is a fifth of the cap.

## The rule

1. **A label is false when any lesson behind it did nothing.** A lesson did nothing when the fault, where the lesson is measured, was no
   lower for it in any session up to its look. That includes a lesson given while an earlier gain already does all it could: crediting
   it would count one change twice. An athlete counts once for each label.
2. **The rate** is athletes with a false label, divided by athletes who had at least one lesson looked at in the year. An athlete
   without a lesson can get no label, and would only make the rate look lower. The rate over all athletes is reported beside it.
3. **An option HOLDS at a delay** when, in every cell of rows 1 and 2, and for both `likely_worked` and `worked_replicated`, the upper
   bound is at or below **5%**: the one-sided 95% Wilson bound (z 1.645). With 5,000 athletes taught, that allows 224 (4.48%) false, the
   same number as the exact binomial bound.
   **The bound is not divided by the number of cells.** An option holds only when every cell passes. If some cell's true rate is over
   5%, the option can hold wrongly only if that very cell passes, and the bound lets that happen at most 5% of the time, however many
   cells there are. That is for one option at one delay. Holding in the exploration, at either of two delays, can be wrong up to 10% of
   the time for one option, and more often over all options. A wrong CONFIRMED needs a second wrong pass, on new athletes (rule 6): at
   most 0.5% for one option and 2.5% for all five.
   Otherwise:
   - it **FAILS** when the rate seen in some cell is over 5%. That is what was seen, not proof that the true rate is over 5%: with this
     many cells, true rates just under 5% will often read FAILS;
   - else the result is **CANNOT TELL**: the rates seen are inside the limit, but too close to it, or a cell reached the cap. There is
     no second try with more athletes.
   - An option under which no athlete in any cell gets `likely_worked` is **NEVER GIVEN**, whatever its false labels: a label nobody
     gets proves nothing. That is known beforehand for option 0 at 3 sessions: a look takes 5, so there is no time for a second lesson.
     Option 0 at 8 sessions has no time for a third, so it can hold but never gives `worked_replicated`, and the result says so. An
     option that holds while its true reach (below) is nil is reported as exactly that.
4. **Each option is judged alone.** They need different athletes, so no option is ranked against another. Between an option's two delays
   that hold, the one with the higher mean reach of `likely_worked` over row 3 is picked; on a tie, 3 sessions.
5. **The engine as built decides.** One fault in the trained setting after a lesson ends blocks every label (`patterns/lessons.ts`).
   Every figure is also given with that rule off. Those decide nothing.
6. **Hold-out, once for each option picked:** the same cells on the hold-out seed, and the same rule 3. It holds again: CONFIRMED. If
   not, it is reported as failed, or as "cannot tell" by the same words, with no second try.
7. **If nothing holds, or nothing is confirmed,** the result is option 0: say plainly that these labels are not reached. If option 0
   itself fails, the document says so: that would be a finding about today's rules, read with the caution in rule 3.

**Reach** is the share of athletes who ever get the label **truly** (rule 1) in two years, by effect, chances and trained share, with
the weeks it took. "Never" is written as never. False labels in row 3 are reported too, and so are false labels for each label given and
each lesson looked at. A mean over these cells is not a forecast for a gym.

## What blocks a second lesson: the switches

Option 0 at 8 sessions, with each piece switched off alone, in every pair, and all together (38 sets). 12 cells: 2 and 10 chances, both
levels, noise correlation 0.3, a third of the chances in the trained setting, and three stories: works and holds (0.1), works in part
(0.5), works then relapses (0.1, 8 weeks). 1,000 athletes, two years. Reported, deciding nothing.

`d23`: no standing needed at the start, once the tier has been reached. `snapshot`: once `established` is saved, none is saved again.
`limit`: no 8-session limit. `overlap`: call B off. `baseline`: only sessions since the last look, at least 5. `trend`: the 0.2 ceiling
off (the dual criterion's own screen stays). `probe`: no delayed re-check. `one_fault`: as in rule 5.

## Sensitivity: reported, never changing a pick

After `selection.json` is committed, for every option at its picked delay (8 if it did not hold), 2,000 athletes a cell. One change at a
time: 1 session a week; start level 0.85; trend 0.1; the gain spreads by half to other settings; the snapshot saved once and never
again; and for option 4: two behaviours, behaviours nearly in step (0.9, and they come and go together), and half of the gain carried
over to the other behaviours. Each has the steady story (trend 0 and 0.05), both comes-and-goes stories, and every lesson working to 0.5
or 0.1, for good or for 8 weeks; 2 and 10 chances; both start levels; noise correlation 0 and 0.6; a third of the chances in the trained
setting. Where the change is on that list, it replaces the value. Three sessions a week stays unsupported, as in the lesson bar.

## Seeds

Each chunk of 100 athletes is seeded with the first 8 bytes, big-endian, of `sha256("<master>|<split>|<cell key>|<chunk>")`. Each
athlete then has a seed drawn from it, so options and delays with the same cells see the same athletes until their lessons differ.
`switches` uses the exploration master with its own split name.

| split | master seed |
|---|---|
| `exploration` | 2026122811 |
| `holdout` | 2026122812 |
| `sensitivity` | 2026122813 |
| `benchmark` (times only) | 2026122810 |
| `tiny` (trying a command) | 2026122814 |

Development, before this file: 2026122890, for times and for the share of athletes who get a lesson.

## Checks

- The whole suite under `research/sim` must pass before every run. A run refuses on uncommitted code, records HEAD and the hashes of the
  code, and is made once. A file is read only when it holds exactly its cells, each once and in full, from the same code, and the counts
  in each cell agree. A cell of row 3 must have exactly its 2,000 athletes; only a cell of rows 1 and 2 may stop at the cap. A command
  takes its file's name before it runs, so two copies cannot both make it, and no file is written over.
- **The counts that must agree,** in each cell and under both one-fault rules. All are whole numbers, none below 0.
  - No more taught than athletes, and lessons only where someone was taught. `likely_worked` is never given on an athlete's first
    lesson, nor `worked_replicated` on the first or second, and an athlete's second `improved_after` takes a second lesson. So there
    must be enough lessons for the labels given.
  - No cell drew more than 300 athletes for each one it needs. Each chunk at the cap drew exactly that many and lacks at least one
    taught; every other chunk is full.
  - For each label: its athletes are those with a true one, a false one or both. There are at least as many true labels as athletes with
    one, and none without; the same for false ones. The weeks add up to the athletes with a true one.
  - Whoever has a label has the weaker ones too, truly if it is true, and no later. A false `worked_replicated` is also a false
    `likely_worked`. A lesson that did nothing makes any `likely_worked` it earns false as well.
  - Nor has a stronger label more repeats (labels given beyond an athlete's first) than the weaker one, in all or among the true
    ones; `worked_replicated` has no more false ones than `likely_worked`. `improved_after` and `likely_worked` are not compared on false repeats.
  - `likely_worked` labels are no more than the repeated `improved_after` ones, in all and among the true ones. A stronger label has no more
    athletes with a false one, nor with both a true and a false one, than the weaker.
  - Within the cell's season: no first true label before the week of the 10th session or after that of the last one, no more lessons or
    labels than it has room for (option 0 reaches the tier once: at most 1 + delay//5 with its limit and the overlap rule on), and, with the overlap rule on,
    a stronger label's first true one at least two or five weeks after the weaker's.
    Where no lesson does anything, nothing is true.
  - For options 0, 3 and 4, with the one-fault rule off: the same lessons, no fewer labels at any level, and no fewer true
    `improved_after`. When the rule is off already, both counts are identical.
  - With the overlap rule on, lessons are looked at in the order they start, so also: whoever has `likely_worked` got it once more than
    `worked_replicated`, in all and truly; `likely_worked` has no fewer athletes with no false one; and, for options 0, 3 and 4, with the
    one-fault rule off no athlete's first true `improved_after` comes later.
  - A record holds exactly the two one-fault rules, each with exactly the fields counted, and whole-number weeks.
  - The check takes every chunk of 100 athletes as full, so the registered sizes are multiples of 100 (a smaller size is one chunk).
  - Both one-fault rules saw the same athletes, the same number of them taught, and the same chunks at the cap.
- `golden/lesson_repeat.json` holds the twins to the real lesson engine and label step; `golden/lesson_start.json` to the real SQL. The
  verdict's short way is checked against the whole twin for the first athlete of each chunk.
- **Not held to app code:** the 8-session count, which has none, and the take-back, which is not on main. Hand-worked cases only.

## Limits to read the numbers by

- The levels, the noise, the stories, the trade of places and the time between behaviours are choices, not readings of any gym's data.
- Chances in a session are independent given its odds. Nobody misses a session.
- Row 2 has no comes-and-goes stories and no gain to a share of 0.7.
- A lesson works at once and in full, and stops at once. Real learning may fade slowly.
- `established` needs two coaches with 3 sessions each. That is taken as met, so more lessons start here than in a gym.
- A coach who teaches again straight after a pass ends the watch on it. If that lesson fails, options 1 and 2 never reopen the count, so
  this coach is not always the one with the most tries.
- At 2 chances a session and a third of them in the trained setting, option 3's settings often have no chance in a session.
- Option 3's settings follow one noise series, and option 4's reach is for an athlete who has the faults.
- Bit-identical draws on another operating system are not promised (`ppbf_sim/synth.py`).

## Changed since the accepted plan (comment 8140783833)

All before any run: a relapse is a take-back, not any lapse of the tier; a label is false when **any** lesson behind it did nothing,
with cells for that; options are not ranked against each other; the trained setting's share is a factor, and reach is given with the
one-fault rule off; the rate is over athletes who were taught; cells with a coach who waits; each deciding cell has 5,000 athletes who
were taught, not 10,000 athletes, with a cap on the athletes drawn; a lesson on top of a gain that already does it all counts as having
done nothing; the tier's 3 settings are checked; more cells where one lesson works and another does not; the coach story is two coaches
trading places. The first four were accepted in comment 8141169598; the rate, the waiting coach, the 5,000 and a cap in 8141488140. The
bound is no longer divided by cells x 2 labels: comment 8142174990. The rest came from the two reviews before the first push. Fix round
1 (comment 8144298855) changed no option, cell, seed or rule: result files are checked and reserved more strictly (see Checks), both
labels and the seed of each split are held by tests, and `benchmark` says its figure is a floor. Fix round 2 (comment 8146096844) again
changed no option, cell, seed or rule: it completed the list of counts that must agree (see Checks), and no file can be written over on
any system. Fix round 3 (comment 8147231216) again changed no option, cell, seed or rule of the design: it added the rules on repeated
labels and, after that, the other count rules of comment 8148295719 to that list (see Checks). Fix round 4 (comment 8154345807) added the four that hold only with the overlap rule on. Option 0 runs at both delays, as the GO asked.
