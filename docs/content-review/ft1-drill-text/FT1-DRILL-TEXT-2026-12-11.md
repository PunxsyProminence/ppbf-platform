# FT1 drill text, 131 drills: AI draft and AI approval (2026-12-11)

Every one of the 131 pilot drills now has its own target line and its own purpose. Before, 131 drills shared 8 target lines, and every purpose was one of four stock sentences plus a weekday sentence.

Nothing is loaded. A content lane puts this into the seed files; App Overwatch merges and loads.

## What changes

| Field | Drills | What was wrong | Now |
|---|---|---|---|
| target_behavior | 131 | 8 lines shared by the whole library | One line per drill: what the coach can see when it is right |
| purpose | 131 | Stock sentence plus weekday | Why a coach picks this drill and the fault it deals with |
| what_good_looks_like | 28 | "not create more it" | "not create more of it". Nothing else in the field changes |
| standard_setup, execution | 3 | The three optional punch drills had one-line fragments | Real setup and steps, in shadow only |

Not changed: names, setup and steps of the other 128 drills, levels, stop rules, cues, contact levels. common_errors and corrections stay blank (OD-2026-12-02-017).

## Approval

Approved by AI. Jason, 2026-12-11, in REVIEW-3P: "we bookmarked, and i am going to let AI finsih an approve everything, ill review everything at the end of the build". He reviews it at the end of the build.

This covers `ft1-drill-text-DRAFT.csv` exactly: 296 field changes, sha256 dbc66ad9d2964402cea1c20822ab6659fe7f22b55310201b2aa39d67df916cb6. Any edit to the file needs a new check.

## How it was checked

- Four Claude writers drafted from each drill's own steps, faults, levels and stop rules. REVIEW-3P wrote the three optional punch drills and read all 131.
- Two fresh Claude checkers read all 131 against the drills and found 10 lines to correct in 9 drills. One of them then checked the three optional punch drills and found 2 more wordings. All were corrected.
- A script confirmed: no line used twice, length limits, no new numbers, no equipment the drill does not list, and no contact word in a no-contact drill except to say there is none.
- ChatGPT opinion: pending. Claude in Chrome was disconnected.
- Not checked: how it reads on the gym floor. Only a coach running the drills can tell.

## For the lane that loads it

- Source rows: apps/web/seed-data/drill-library/seed_drill_library.csv, matched on drill_id. `old_text` in the CSV is main at 1e1478a9; stop if it no longer matches.
- Each changed drill becomes a new version and the old one is kept (OD-2026-09-29-005 R2).
- Label each changed field INFERRED with a `draft` entry naming the lane and this file, so coaches and admins see the AI-draft mark. On main the target_behavior and purpose labels of all 131 say OBSERVED, and so do the setup and steps labels of the three optional punch drills; that is not true of the new text.
- For the 28 "what good looks like" rows, keep the existing label and sources and note the one-word correction.
- Loading into the app is a separate step: App Overwatch runs the seed load.

## Points for a coach, none of them blocking

- **2.8 Breath-hold at stop points:** the steps ask for a brief breath-hold at each stop, while "what good looks like" says breathing should lower tension. The hold is in the drill's own name and in steps Jason approved (OD-2026-11-14-001), so it stays, described as brief and at the stop only.
- **3 optional, uppercut:** the source also says "or light controlled introduction" and never says what that is. The drill is contact level none, so the new steps are shadow only. The drill's name and level B still carry the source words.
- **7.9 rapid-fire sequences:** the steps say "the light, technical touch the coach sets" and do not say what it is. The new text does not add to it.
- **7.3 Speed punching with set maintenance:** filed under defense, but it is solo punching in the air. The category is unchanged.
- **1.2 chin tuck:** "what bad looks like" reads "chin up (film from the side, every session, for four weeks)". The filming part is a coaching tip, and the drill's setup has a mirror, not a camera. Unchanged.

## The text

### Week 1

**1.1 Stance width and weight distribution with static holds** (`drl_65b9bb5fb0ae72`, Monday, contact: none)

- Target: Stands still across the floor line in stance with width, weight near 50/50, soft knees and a light rear heel
- Purpose: Sets the stance from scratch on every rep, using tape on the floor so width and the rear-foot angle can be seen. Fixes feet that cross, narrow or square up, and a chin that lifts.

**1.2 Neck mobility and chin tuck position with mirror work** (`drl_16474d27ad2e2b`, Monday, contact: none)

- Target: Holds a chin tuck in stance with eyes level, looking through the top of the eye sockets
- Purpose: Lets the athlete see the chin in a mirror and set it again from scratch on each rep, after easy neck movement. Fixes the chin that lifts during the hold, which the coach sees in profile.

**1.3 High guard positioning and elbow placement with partner checks** (`drl_89000197ac8ac9`, Monday, contact: light_technical)

- Target: Holds lead hand at cheek or eyebrow height, rear hand at the jaw and elbows in through light glove checks
- Purpose: Pairs athletes so a checker can test the guard with light glove checks and name one thing that moved. Builds a guard that stays in place when touched; the checker checks and does not push or compete.

**1.4 Breath control during static holds** (`drl_f8bc17e2f1477a`, Monday, contact: none)

- Target: Breathes slowly and quietly through a still stance hold with the shoulders down
- Purpose: Teaches calm breathing while the athlete stands still in stance, before any movement is added. The coach watches shoulders and chest and cues a breath out when the breath stops or the shoulders climb.
- What good looks like: one missing word added.

**1.5 Stance transitions (forward-back) through slow stepping** (`drl_248b0c4e9b65bb`, Tuesday, contact: none)

- Target: Steps slowly forward lead foot first and back rear foot first along a line, stopping in stance each time
- Purpose: Builds clean forward and back stepping on one straight floor line, with a stop in stance after every step. Aimed at feet that cross, drift or bounce, which the coach sees from the side.

**1.6 Slip left-right from centerline with wall drill** (`drl_b7fefd1d00bf64`, Tuesday, contact: none)

- Target: Slips left and right from the legs and trunk, then returns the head to the wall line in stance
- Purpose: Uses a vertical tape line on a wall as the centerline so athlete and coach can see how far the head travels. Fixes slips that grow big and returns that do not finish back on the line in stance.

**1.7 Guard recovery to high position after movement** (`drl_f06b8bfcc4e803`, Tuesday, contact: none)

- Target: Brings both hands straight back to the high guard at every stop without being told
- Purpose: Trains the hands to return to the guard on their own after the athlete moves, turns or swings the arms loose. Fixes hands that stay low after a stop or come back only when the coach speaks.

**1.8 Exhale timing on defensive shifts** (`drl_f11ebd617116c5`, Tuesday, contact: none)

- Target: Breathes out short through each named defensive shift and in calmly on return to stance, shoulders down
- Purpose: Ties the exhale to one named defensive shift at a time: a small slip, a step back or a guard shift. Aimed at held breath and shoulders that rise when the athlete moves to defend.
- What good looks like: one missing word added.

**1.9 Stance hold during coach combinations with 3-step sequences** (`drl_166bb3f59507ae`, Wednesday, contact: none)

- Target: Freezes in stance at the end of a coach-called 3-step sequence with width, weight and feet set
- Purpose: Checks whether the stance survives several steps in different directions by stopping the athlete at the end of each sequence. Catches feet that cross, narrow or square up, and athletes who rush the sequence instead of holding the freeze.

**1.10 Slip-return-reset under call with partner feed** (`drl_fb2e0145f160f4`, Wednesday, contact: none)

- Target: Slips to the called side, returns to center and resets in stance with guard up and eyes on the feeder
- Purpose: Adds a feeder who sends a slow straight that stops short, so the athlete slips on a call and is ready again before the next one. The feeder never touches. Fixes big slips and late resets.

**1.11 Guard during multi-step defense patterns** (`drl_bae5f9fe620c2e`, Wednesday, contact: none)

- Target: Keeps the guard high through a called pattern of steps and slips, then freezes with hands in place
- Purpose: Checks the guard while the feet and head are busy with a few called defensive moves. Fixes hands that drop during the movement; the coach checks the guard when the athlete freezes at the end.

**1.12 Breath with 2-3 action sequences** (`drl_055c716f79cb4f`, Wednesday, contact: none)

- Target: Breathes out short on each called step, slip or guard shift and in calmly back in stance
- Purpose: Ties the breath to a short called string of two or three actions with no punches. Fixes the breath that stops or the shoulders that rise once the coach links moves together.
- What good looks like: one missing word added.

**1.13 Position during extended drill sets with 2-minute rounds** (`drl_6e7f02beb67617`, Thursday, contact: none)

- Target: Arrives in stance at every called freeze late in a 2-minute round as cleanly as early
- Purpose: Shows what breaks first in the stance and stepping work as 2-minute rounds go on, using called freezes as checks. Slower is fine; a broken stance is not, and the round stops if the athlete cannot re-set.

**1.14 Continuous slip-return cycles for endurance** (`drl_d4fcaf8feca2db`, Thursday, contact: none)

- Target: Slips left and right in a steady rhythm, keeping slips small and landing every return in stance with guard up
- Purpose: Puts slip and return into one continuous rhythm for the time set, with a called freeze to check. Shows whether slips stay small and returns stay clean as the work goes on.

**1.15 Guard height through fatigue with extended rounds** (`drl_a092995ff57bef`, Thursday, contact: none)

- Target: Keeps lead hand at cheek or eyebrow height and rear hand at the jaw late in extended rounds of movement
- Purpose: Finds when the guard starts to drop as rounds go on while athletes step, slip and work patterns. The coach calls guard checks and notes the first drop. No partner is involved.

**1.16 Consistent breathing under repeated 4-5 action flows** (`drl_db6eb00e2893f6`, Thursday, contact: none)

- Target: Breathes out short on each action and in calmly between flows, with the same pattern on every repeat
- Purpose: Keeps the breathing pattern steady across repeated flows of four or five steps, slips and guard shifts, with no punches. Aimed at breath that becomes held, shallow or panicky as the repeats go on.
- What good looks like: one missing word added.

**1 optional Optional punch introduction: straight punches in shadow boxing (Week 1)** (`drl_44d4c0b52f4dbd`, optional, contact: none)

- Target: Shadows jab and rear straight from a set stance and returns to guard on the same line
- Purpose: An optional add-on for athletes who have earned it through stance control, adding straight punches in shadow only, with no partner and no contact. Keeps the stance set before each punch and the hand coming back to guard.
- Setup: Open floor, each athlete in stance with room to punch in the air; no partner and no target. Offer it only to athletes who have already shown they can hold their position. The coach stands where the feet and both hands can be seen.
- Steps: Coach gives the cue "Get set first." and the athlete sets stance and guard. / Athlete throws one jab in the air: straight from the guard, elbow following the hand, and back faster than it went out. / Athlete sets again, then throws one rear straight: the rear foot pivots, the hip turns before the shoulder, the weight moves onto the lead foot without falling forward, and the hand comes straight back to guard. / Athlete is set in stance before every straight; the coach gives one short cue when it slips. / Coach takes the punches out and goes back to stance work when the stance breaks, the athlete rushes, or cues stop working. Continue for the time the session plan sets.

### Week 2

**2.1 Step-stop-check in all directions with coach verification** (`drl_80d84e68fc04c3`, Monday, contact: none)

- Target: Takes one step in a called direction and stops dead in stance until the coach checks
- Purpose: Teaches a deliberate stop after every step, in all directions including diagonals, with the coach checking feet, width and balance before the next step. Fixes drift, sway and extra steps after the stop.

**2.2 Slip-return-freeze mechanic with partner observation** (`drl_989a9ccf4d20d5`, Monday, contact: light_technical)

- Target: Slips to one side, returns to center and freezes still in stance with guard up for the observer to check
- Purpose: Adds an observing partner who watches head, feet and guard and names one thing. Builds a slip that ends in a still freeze, and fixes drift or an extra step. Any touch is a light glove touch.

**2.3 Pivot-guard reset combinations** (`drl_75f1fbf4b9b6e7`, Monday, contact: none)

- Target: Pivots on the lead foot, stops facing the new line in stance and resets the guard
- Purpose: Joins pivots and steps into short called combinations with a guard and stance reset after each part. Fixes pivots that end square or collapsed and guards that drop at the reset.

**2.4 Exhale-freeze at movement end** (`drl_2c47bf50f3319c`, Monday, contact: none)

- Target: Freezes in stance at the end of each step with one short exhale and a calm inhale, shoulders down
- Purpose: Pins the exhale to the end of a step so the breath lands on the stop. Aimed at breath held at the freeze and shoulders that rise, in steps the coach sets.
- What good looks like: one missing word added.

**2.5 Pivot stepping with squared finish through repeated angles** (`drl_e1d122595da5f1`, Tuesday, contact: none)

- Target: Pivots on the lead foot and then the rear foot, finishing each pivot in stance lined up with the target
- Purpose: Repeats pivots through several angles on both feet so each one ends in stance facing the target line. Fixes pivots that leave the athlete square, crossed or off balance. The work is on the feet.

**2.6 Roll-under-return-stop sequences with tempo control** (`drl_97147e99cea1e7`, Tuesday, contact: none)

- Target: Rolls under an imagined hook by bending the knees, then stops still in stance with the guard up
- Purpose: Teaches the roll alone with no partner, led by the knees and set to the coach's tempo. Fixes rolls that turn into a big dive or need extra balance steps to come up.

**2.7 Parry-catch-hold combinations** (`drl_8271fab3abbf1c`, Tuesday, contact: light_technical)

- Target: Catches or parries a slow jab and holds that position in stance with the other hand in guard
- Purpose: Teaches catching a slow jab with the rear glove or parrying it with a small turn of the glove, then returning to guard. Fixes catches that pull the athlete out of stance or drop the other hand. The feeder stays slow and light.

**2.8 Breath-hold at stop points** (`drl_a9e9c8e7a2519c`, Tuesday, contact: none)

- Target: Takes a calm breath in and holds it briefly at each stop, breathing normally while moving
- Purpose: Teaches a short breath-hold that belongs to the stop only and is used to check stance, with normal breathing during the steps. Fixes a hold that spills into the movement and shoulders that rise.
- What good looks like: one missing word added.

**2.9 Direction change on call with 4-6 step combinations** (`drl_e07eed95574f39`, Wednesday, contact: none)

- Target: Changes direction on each call through a 4-6 step combination without crossing the feet, ending in a clean stop
- Purpose: Builds direction changes on the coach's call without resetting between calls. Fixes crossed feet, drift and over-stepping, and athletes who rush the calls and give up position for speed.

**2.10 Slip-roll combos under live feed with partner pressure** (`drl_3137281f565d1e`, Wednesday, contact: light_technical)

- Target: Slips straights and rolls under hooks from a slow walking feeder, then stops clean in stance
- Purpose: Puts slips and rolls against a feeder walking forward with slow, light straights and hooks. Builds the smallest move that works and a clean stop. Fixes backing straight out or freezing in a shell. Any touch is a light glove touch.

**2.11 Guard through pivot-step-reset chains** (`drl_2ae484acae2fb7`, Wednesday, contact: none)

- Target: Holds the guard through a chain of pivots and steps and resets facing the target line
- Purpose: Tests the guard while the athlete turns and steps away from a start spot, then resets to face the target. Fixes hands that drop and posture that collapses on a pivot.

**2.12 Breath with stop points in 3-4 action flows** (`drl_ad47e3f2a65147`, Wednesday, contact: none)

- Target: Breathes out short on each action of a called flow and in calmly in stance at each stop point
- Purpose: Matches breath to a called flow of three or four steps, pivots and slips, with the calm inhale saved for the stop point. Fixes breath held through the actions.
- What good looks like: one missing word added.

**2.13 Clean stops during flow drills with continuous 3-minute rounds** (`drl_9a7d4a896bd9b9`, Thursday, contact: none)

- Target: Stops clean in stance on every call during continuous 3-minute flow rounds, with no drift or extra step
- Purpose: Tests stops under sustained movement of steps, pivots and direction changes in long rounds. The coach notes what breaks first. Fixes drift, extra steps and crossed feet at the stop as the round goes on.

**2.14 Head movement chains without drift through extended sequences** (`drl_07b7cfec78e65f`, Thursday, contact: none)

- Target: Brings the head back to center after each slip or roll with the feet staying on the spot
- Purpose: Chains slips and rolls through longer sequences on a tape cross to show when drift off the spot, or bigger movements, first appear. The work is the repeated chain, not a single slip.

**2.15 Defensive integrity through movement combos** (`drl_1f477ccb45843a`, Thursday, contact: none)

- Target: Finishes each step, pivot, slip and roll back in stance with the guard high before the next
- Purpose: Mixes steps, pivots, slips and rolls in coach-called combos to check that the defense stays together. Fixes moves that end out of shape, with the guard down or the stance broken.

**2.16 Stop-reset breathing under fatigue with repeated effort cycles** (`drl_b4b28995635fa1`, Thursday, contact: none)

- Target: Resets posture, breath and eyes at every called stop, breathing out first and recovering calmly
- Purpose: Coaches the recovery between bursts as closely as the burst itself. Athletes work repeated cycles of movement and called stops, with a few calm breaths at each stop. Fixes breathing that turns panicky at the stops.
- What good looks like: one missing word added.

**2 optional Optional punch introduction: hook mechanics in shadow boxing (Week 2)** (`drl_47c74661807ae5`, optional, contact: none)

- Target: Shadows the hook with elbow and forearm on line, lead foot pivoting and weight going to the rear foot
- Purpose: An optional add-on for athletes who have shown clean stops and movement control, adding hook work in shadow only, with no partner and no contact. Keeps balance on the stops and the hand coming back through the guard.
- Setup: Open floor, each athlete in stance with room to punch in the air; no partner and no target. Offer it only to athletes who have already shown clean stops and controlled movement. The coach stands where the lead foot and the lead elbow can be seen.
- Steps: Coach gives the cue "Get set first." and the athlete sets stance and guard. / Athlete throws one lead hook in the air: elbow at roughly 90 degrees, forearm parallel to the floor, lead foot pivoting, weight moving to the rear foot. / Athlete brings the hand back through the guard and is balanced in stance before the next one. / Coach checks the elbow, the forearm, the pivot and the balance, and gives one short cue. / Coach takes the hook out and goes back to clean-stop work when the athlete loses balance on stops, keeps drifting after movement, or does not recover position. Continue for the time the session plan sets.

### Week 3

**3.1 Set-check-punch footwork with coach approval for each punch** (`drl_e18c98d4d8a79d`, Monday, contact: none)

- Target: Steps, stops in stance, sets, waits for the coach's approval, then throws one shadow punch
- Purpose: Makes the athlete earn each punch by showing a set after a step and getting the coach's approval first. Targets throwing straight off a step or before approval, and feet crossing or squaring up on the stop.

**3.2 Defensive set position before counter with partner-fed single attacks** (`drl_2bc36663440bcc`, Monday, contact: light_technical)

- Target: Defends one feed, recovers feet, guard and eyes, then counters to the held mitt or resets
- Purpose: Teaches the athlete to recover position after a defense before choosing to counter, so a defense does not turn into an automatic reply from a broken base. One single feed at a time, with the feeder waiting for the set.

**3.3 Load-shift-punch from set stance** (`drl_c08aba5603edbb`, Monday, contact: none)

- Target: Loads with soft knees near 50/50, shifts weight forward with one straight punch, then freezes in the same set
- Purpose: Teaches how weight goes forward with a straight punch without the athlete falling forward, starting from a checked set across a tape line. Fits the athlete who rushes the load or throws before setting.

**3.4 Pause-verify-execute breathing** (`drl_1bb75a746b9006`, Monday, contact: none)

- Target: Pauses on a calm breath in, checks the set, then throws one earned shadow punch or steps on the exhale
- Purpose: Teaches the athlete to stop and check the set before any punch, using the breath in to settle. Deals with throwing with no check, holding the breath through the action and shoulders that rise and stay up.
- What good looks like: one missing word added.

**3.5 Stance check before multi-punch with timed holds** (`drl_c2ebf0ee081771`, Tuesday, contact: none)

- Target: Holds stance still across the line, passes the coach's check, then throws a short multi-punch and returns to it
- Purpose: Uses a timed hold as the check before each multi-punch, so the coach can read width, weight, knees, rear heel and guard. Aimed at feet too narrow, squaring up and weight stuck on the front foot.

**3.6 Defense-set-counter sequences through repeated cycles** (`drl_62a6b727b9d473`, Tuesday, contact: light_technical)

- Target: Repeats defend, set, then counter or reset in steady cycles, with every counter coming from a set
- Purpose: Builds the defense-set-counter order through many repeats, with roles swapping on the coach's call. Each cycle is one feed, a set, then a counter or reset, and it catches countering before the set or from a broken base.

**3.7 Set position for power transfer with load verification** (`drl_61f70e344129a1`, Tuesday, contact: none)

- Target: Verifies the rear-foot load near 50/50, then throws one straight punch in shadow without falling forward
- Purpose: Uses a pad under the rear foot and a coach load check so the athlete can feel loading before a straight punch. Aimed at throwing before the load is verified and at falling forward as the weight transfers.

**3.8 Deliberate breath before punch initiation** (`drl_eb11ff26841455`, Tuesday, contact: none)

- Target: Sets, takes one deliberate breath in with shoulders down, then starts one earned punch or a step on the exhale
- Purpose: Builds the habit of one deliberate breath before every punch, repeated for the time the session plan sets. Aimed at the athlete who skips the breath, holds it through the punch or lets the shoulders rise.
- What good looks like: one missing word added.

**3.9 Position verification during combo work with coach-called 2-4 punch sequences** (`drl_a275f9fb6f9811`, Wednesday, contact: none)

- Target: Finishes each called 2-4 punch sequence in stance and holds it until the coach verifies feet, guard and chin
- Purpose: Has the coach verify position before each call and again at each finish of a 2-4 punch sequence. Deals with throwing before the position is set and with finishing leaning, with the rear hand dropped or the feet narrow.

**3.10 Defense-verify-counter under pressure with partner escalation** (`drl_08964a9e5da8b4`, Wednesday, contact: light_technical)

- Target: Defends every feed, sets feet, guard and eyes, then counters once after the final attack
- Purpose: Shows whether defend-then-set holds when the feeds get quicker or double up. Builds waiting for the last attack and setting before countering, which fixes the athlete who fires back between attacks as the pace climbs.

**3.11 Set standard in offensive chains** (`drl_2e88d61ccab1ed`, Wednesday, contact: none)

- Target: Holds the same feet, weight, guard, chin and eyes before the called chain and again at its finish
- Purpose: Holds a shadow chain to one standard at both ends, so the coach can name the link where the set breaks. Fits the athlete who starts a chain before setting or finishes it off the standard.

**3.12 Set-breathe-punch timing in combination flows** (`drl_4a85860cb53e1c`, Wednesday, contact: none)

- Target: Sets, breathes in once, then throws a shadow combination with a short exhale on each punch
- Purpose: Puts one breath between the set and a whole combination flow, so the order is set, breath, punches and never a punch first. The athlete breathes out short on every punch and re-sets before the next call.
- What good looks like: one missing word added.

**3.13 Set discipline during speed work with rapid but controlled combos** (`drl_3c101d81e1d371`, Thursday, contact: none)

- Target: Finishes each rapid but controlled combination back in a set stance before the next call comes
- Purpose: Keeps the set from being traded for speed when the calls come fast. The coach slows the calls when sets are skipped and speeds them up only while the sets hold, which answers rushing and off-balance finishes.

**3.14 Consistent set checks in counter scenarios under fatigue** (`drl_56ad4892501e40`, Thursday, contact: light_technical)

- Target: Sets feet, guard and eyes before each counter in the tired check just as in the fresh check
- Purpose: Runs the defense-set-counter check fresh, then again after the fatigue block, so the coach sees what breaks first when the athlete is tired. Targets the set disappearing, with counters from a broken base or dead shells.

**3.15 Position quality before every punch through extended rounds** (`drl_5be76200976f7b`, Thursday, contact: none)

- Target: Shows feet, guard and chin set before every punch, from the first punch of the round to the last
- Purpose: Checks that position before a punch survives an extended round, when stance tends to slip late. The coach watches the late part of the round for the first break and gives one short cue.

**3.16 Set-breathe-punch under cardio stress with 2-minute continuous flows** (`drl_6a469dc081920c`, Thursday, contact: none)

- Target: Keeps setting before each punch group through a 2-minute flow while breathing out on the punches
- Purpose: Tests set and breath together across a 2-minute flow as breathing gets harder. Answers the athlete who stops setting or holds the breath when tired, and a flow that turns into rushing on flat feet.
- What good looks like: one missing word added.

**3 optional Optional punch introduction: uppercut mechanics in shadow boxing or light controlled introduction (Week 3)** (`drl_f9bd51a246ea63`, optional, contact: none)

- Target: Throws each shadow uppercut from a set, knees loading, rising through the target and returning on the same path
- Purpose: Introduces the uppercut only to athletes who have earned it by setting before every punch. Builds loading with the knees and the elbow traveling under, and catches throwing without a set or rushing the preparation.
- Setup: Open floor, each athlete in stance with room to punch in the air; no partner and no target. Offer it only to athletes who already set before every punch. The coach stands where the knees and the punching hand can be seen.
- Steps: Coach gives the cue "Get set first." and the athlete sets stance and guard. / Athlete throws one lead uppercut in the air: knees bend to load, the body rises through the punch, the elbow travels under. / Athlete brings the hand back on the same path and sets again, then throws one rear uppercut the same way. / Coach checks that every uppercut starts from a set and that the load is not rushed, and gives one short cue. / Coach takes the uppercut out and goes back to setting when the athlete throws without setting, rushes the load, or skips position checks. Continue for the time the session plan sets.

### Week 4

**4.1 Punch delivery while preserving stance structure** (`drl_49c71b45d2097d`, Monday, contact: none)

- Target: Throws one punch in shadow, brings the hand back faster than it went out, then freezes on the lines
- Purpose: Introduces punching while keeping the stance structure, using taped lines and a freeze after each punch so the coach can check feet, weight and guard. Fits leaning, a dropped rear hand and narrowing feet.

**4.2 Slip-counter without position loss using partner verification** (`drl_93b6b459d53b7b`, Monday, contact: none)

- Target: Slips a single straight, counters once, freezes, and takes the feeder's spoken check of feet, guard and chin
- Purpose: Adds a partner who verifies position out loud after each slip and counter, saying good or the one thing that slipped. Catches countering from a broken base and over-slipping.

**4.3 Target work with stance freeze after each punch** (`drl_4f85b148d496cc`, Monday, contact: none)

- Target: Freezes in stance as the punch returns, with feet, weight, guard and eyes on the target
- Purpose: Sets a freeze after every punch to a bag or still mitt, so the coach can read the stance before the next punch. Catches leaning, a dropped rear hand, narrowing feet, eyes off the target and pushing into it.

**4.4 Exhale-punch-reset breathing cycle** (`drl_995c01024b7fd1`, Monday, contact: none)

- Target: Exhales on one shadow punch, resets to stance, and breathes in during the reset at a steady rhythm
- Purpose: Builds a steady exhale-punch-reset cycle, one punch per cycle, with the breath in taken during the reset. Catches holding the breath on the punch and a reset that stops returning to stance.
- What good looks like: one missing word added.

**4.5 Post-punch recovery with immediate position assessment** (`drl_f2ae3305eecbd3`, Tuesday, contact: none)

- Target: Returns the hand to guard and feet under the body straight after the punch, then assesses position out loud
- Purpose: Teaches the athlete to recover straight after the punch and name what is right or wrong with the position before the next one. Fixes skipped assessments, pushing the bag and leaning.

**4.6 Defense-counter-hold combinations through repetition** (`drl_93e4dd386a5d09`, Tuesday, contact: none)

- Target: Defends, counters to the held mitt, then holds stance until feet, guard and eyes are checked
- Purpose: Repeats defense, counter, hold for the time the session plan sets, with roles swapping, so the hold becomes the habit after each counter. Catches counters from a broken base, over-slipping and shelling up.

**4.7 Weight distribution through punch contact with load checks** (`drl_6a6ba18e74cd8c`, Tuesday, contact: none)

- Target: Moves weight forward through the punch without falling forward, then returns near 50/50 with soft knees, light rear heel
- Purpose: Checks the load before and after each punch on a target, with a pad under the rear foot so loading can be felt. Aimed at skipped load checks, pushing the target and leaning into it.

**4.8 Breath-punch-return timing with controlled pacing** (`drl_933367020418fa`, Tuesday, contact: none)

- Target: Exhales on the punch, returns to stance, breathes in on the return, then waits for the coach's pace
- Purpose: Sets the order breath, punch, return at a pace the coach calls or claps, so the next punch waits until the return is complete. Fits the athlete who races the pace and trades position for speed.
- What good looks like: one missing word added.

**4.9 Position maintenance during target combos with coach-called 3-5 punch sequences on mitts** (`drl_9851444d9d672e`, Wednesday, contact: none)

- Target: Throws each called 3-5 punch sequence on the mitts and finishes in stance with feet under and guard back
- Purpose: Has a holder call 3-5 punch sequences on mitts and wait to call again until position is back. Targets reaching or leaning to the mitts, finishing square, and flurrying with no finish in stance.

**4.10 Live defense-counter-position check under partner feed** (`drl_4e41b10b1ff929`, Wednesday, contact: none)

- Target: Defends an unscripted feed, then counters to the held mitt or resets, and checks position before the next feed
- Purpose: Gives the athlete live single feeds that vary in side and timing, so the choice between counter and reset is the athlete's own. Aimed at counters thrown from habit or urgency instead of a real window.

**4.11 Stance through offensive chains with continuous position verification** (`drl_8a98f90d1aae77`, Wednesday, contact: none)

- Target: Throws the called chain on the target and finishes in stance, with no link breaking position
- Purpose: Has the coach or holder verify stance during a whole chain on the target and name the link where it broke. Targets leaning, a dropped rear hand and narrowing feet, with a tape line marking where the feet start.

**4.12 Full action breathing with position holds** (`drl_3b3138da14a69c`, Wednesday, contact: none)

- Target: Breathes out a short exhale on each punch of a combination, then holds position at the end while breathing in
- Purpose: Adds a position hold after a full combination on the target, and the next action waits until hold and breath are both settled. The athlete breathes out on each punch. Catches held breath and a lost hold.
- What good looks like: one missing word added.

**4.13 Positional discipline during extended rounds with 3-minute continuous mitt work** (`drl_9355e97d01bc0e`, Thursday, contact: none)

- Target: Punches and moves through a 3-minute mitt round, finishing every action in stance with the guard still working
- Purpose: Holds the stance standard through a 3-minute mitt round with a holder, including resets and exits, not only finishing punches. The coach watches the late round for what breaks first: stance, guard or blind resets.

**4.14 Consistent stance recovery in counter work under fatigue** (`drl_a00981153c82f6`, Thursday, contact: none)

- Target: Recovers to stance after each counter and before the next feed, matching the fresh check when tired
- Purpose: Compares recovery after the counter in a fatigued check with a fresh check, so the coach sees the first thing that breaks. Tests whether stance is back before the next feed once the athlete is tired.

**4.15 Position quality through volume punching with high-repetition sequences** (`drl_0b1820269d1cab`, Thursday, contact: none)

- Target: Keeps feet under the body and the hand returning to guard on the last punches as on the first
- Purpose: Holds stance through a high-repetition sequence on the bag, or in shadow, as the volume builds. Catches leaning on or pushing the bag and a stance that collapses late, where speed may drop but the stance may not.

**4.16 Position-first standard under cardio load with extended combination flows** (`drl_3e601393f0859c`, Thursday, contact: none)

- Target: Returns to position before each combination in an extended flow, breathing out with each punch
- Purpose: Keeps position first across an extended combination flow as the cardio load builds. Answers rushing and starting a combination from a broken stance, with the coach giving short breath and position reminders.

### Week 5

**5.1 Retreat footwork without panic steps using measured backward movement** (`drl_c03f5a5387fef1`, Monday, contact: none)

- Target: Answers each partner step with one measured step back, rear foot first, feet never crossing, eyes on the partner
- Purpose: Teaches backing up calmly along a line against slow forward pressure. Targets panic steps, meaning several quick steps back or bouncing off both feet, and backing up without looking.

**5.2 Relaxed head movement under slow feed with partner progression** (`drl_f86bf508c9ed7f`, Monday, contact: none)

- Target: Moves the head just off the line of a slow feed and returns to center in stance, staying loose
- Purpose: Introduces head movement against slow single feeds that stop short, with loose shoulders and steady breathing. Fits the athlete whose shoulders rise, breath is held or head movement grows large. The coach progresses the feed only while the athlete stays relaxed.

**5.3 Breathing through incoming volume with controlled inhale-exhale cycles** (`drl_8d011b7f8363d1`, Monday, contact: light_technical)

- Target: Breathes out as each light touch arrives and in during the gaps, with shoulders down and jaw loose
- Purpose: Practices breathing under a steady run of light touches while keeping stance and guard. Targets the athlete who holds the breath or lets the shoulders climb and stay tight as the touches keep coming.
- What good looks like: one missing word added.

**5.4 See-decide-counter without rushing** (`drl_e0a2911de03a1f`, Monday, contact: none)

- Target: Makes one small defense, recovers stance, breath and eyes, then counters or resets only after seeing what is open
- Purpose: Teaches the pause between defending and answering: see, then decide. Fits the athlete who counters every time whatever the picture, or freezes after the defense. A calm reset counts as a good answer.

**5.5 Calm lateral movement under pressure through side-to-side flow drills** (`drl_9bdfbd473dc228`, Tuesday, contact: none)

- Target: Mirrors the partner with lateral steps, near foot first, feet never crossing, holding stance on each change of direction
- Purpose: Builds calm side-to-side footwork along a line against a partner who sets the pressure without touching. Fits the athlete who crosses the feet, over-steps or chases the partner's speed when direction changes.

**5.6 Continuous head movement with controlled tempo against partner feeds** (`drl_18ad51de202998`, Tuesday, contact: none)

- Target: Moves the head just off the line and back for each feed at the set tempo, with stance steady underneath
- Purpose: Builds continuous head movement that keeps pace with a feeder instead of running ahead of it. Use it for an athlete whose movement grows big and fast once feeds keep coming; the coach raises tempo only while it stays controlled.

**5.7 Composed guard adjustments with deliberate positioning** (`drl_4a9018cbe21dbc`, Tuesday, contact: none)

- Target: Moves the guard just enough to cover the shown line, then returns the hands to home guard with elbows in
- Purpose: Teaches small, deliberate guard adjustments against slow shown punches, then back to the home guard. Targets reaching hands and flared elbows, and the habit of shelling up without watching the feeder.

**5.8 Steady breathing during defensive flow with rhythm maintenance** (`drl_49d3280f9912bd`, Tuesday, contact: none)

- Target: Breathes out on each defensive action and in during the gaps, staying on the movement rhythm
- Purpose: Ties breathing to a steady run of defensive actions done in shadow. Fits the athlete who holds the breath or lets it drift off the rhythm as the flow gets quicker or longer.
- What good looks like: one missing word added.

**5.9 Composed defense during live drill work with coach-called attack sequences** (`drl_9dc8b5c81e03e4`, Wednesday, contact: light_technical)

- Target: Steps off the line or out of range first, guard up, and ends each called sequence set facing the partner
- Purpose: Uses coach-called attack sequences with light touches to make the feet do the defending first. Targets the athlete who guesses the attack, rushes, crosses the feet or turns away blind to escape.

**5.10 Relaxed counters from defense under increasing partner pressure** (`drl_e495a9def1d069`, Wednesday, contact: none)

- Target: Counters relaxed, loose until the punch and breathing out with it, only when open, as partner pressure rises
- Purpose: Keeps counters loose while the feeder adds pressure step by step. Fits the athlete whose counters turn arm-only, breath held or falling in as pressure rises, and who counters every defense whatever the picture.

**5.11 Calm footwork during pressure scenarios with spatial awareness** (`drl_11c347a25d9617`, Wednesday, contact: none)

- Target: Steps sideways or angles off before reaching the edge, then finishes each escape in stance facing the partner
- Purpose: Teaches an athlete to handle a partner walking forward inside a marked area without panicking or backing straight onto an edge. Use it when a fighter gives up stance or turns away to escape pressure.

**5.12 Defensive breathing with decision-making windows** (`drl_4a209e8e7cd9ec`, Wednesday, contact: none)

- Target: Breathes out while defending, takes one controlled breath in when the feeder pauses, then chooses reset, step or exit
- Purpose: Gives the athlete a pause in the feeding to breathe and make a choice instead of rushing. Fits a fighter who freezes or hurries once the attacks stop, and trains the breath and the decision together.
- What good looks like: one missing word added.

**5.13 Composure during extended defense rounds with 3-minute high-volume feeds** (`drl_b48b377e96a343`, Thursday, contact: light_technical)

- Target: Keeps stepping off the line and resets in stance after each burst, with late footwork matching early footwork
- Purpose: Builds footwork that survives a 3-minute round of high-volume light touches. Aims at the point where tiredness turns steps into crossed or flat feet or blind backing, and the reset after each burst disappears.

**5.14 Calm counter selection under fatigue with measured offensive responses** (`drl_a44d9edc222c13`, Thursday, contact: none)

- Target: Defends, recovers shape, then picks one measured counter or a reset while tired, without automatic or wild replies
- Purpose: Tests counter choice when the athlete is already tired. Fits the fighter whose tiredness turns every defense into an automatic reply, and shows that a reset from good position is a fair answer.

**5.15 Relaxed movement quality through volume defense with continuous 2-minute cycles** (`drl_91f86714f57d30`, Thursday, contact: light_technical)

- Target: Keeps foot, head and guard movements small and loose, with late movement in the cycle matching early movement
- Purpose: Keeps defending relaxed through continuous 2-minute cycles of light touches. Targets movement that turns tight and big, with shoulders up and flat feet, and the reset after actions that disappears as the cycle goes on.

**5.16 Composed breathing under sustained pressure with extended defensive scenarios** (`drl_5590822eb50ace`, Thursday, contact: none)

- Target: Keeps shoulders down and breath steady through a long pressure scenario, as steady late as early
- Purpose: Holds breathing steady through sustained no-touch pressure, such as a partner pressing forward or work near an edge. Fits the athlete whose breath goes shallow or held late, and who then rushes, freezes or backs straight out.
- What good looks like: one missing word added.

### Week 6

**6.1 Planned footwork sequences with defined start-middle-end structure** (`drl_7a34dfdf933016`, Monday, contact: none)

- Target: Runs a planned footwork sequence in order, start to end, and freezes in stance on the end mark
- Purpose: Teaches footwork as a plan with a start, a middle and an end on marked spots. Targets extra steps, crossed feet, drifting off the mark and rushing the sequence at the cost of stance.

**6.2 Defense-to-offense transitions with clear phase separation** (`drl_7a4ff70fc0fe8c`, Monday, contact: none)

- Target: Defends with the head, shows a visible return to stance, breath and eyes, then counters or resets
- Purpose: Separates defense, recovery and offense into three clear phases with a short pause between them. Fits the athlete who blurs defense and counter into one rushed action or counters from a broken base.

**6.3 Organized 2-3 punch combinations with deliberate sequencing** (`drl_0d245008a3bc3a`, Monday, contact: none)

- Target: Throws a 2-3 punch combination in the set order, then finishes with the named defense or exit in stance
- Purpose: Teaches a combination as a planned unit with a clear end action, in shadow. Targets the habit of adding punches past the plan or finishing standing still, crossed, square, tall or blind.

**6.4 Breath marking between action phases** (`drl_d99734578fa40b`, Monday, contact: none)

- Target: Breathes out sharply with each action and marks every phase change with one controlled breath
- Purpose: Uses the breath as the marker between phases of a planned shadow sequence. Fits the athlete whose phases run together with no clear beginning or end, or who holds the breath through a phase.
- What good looks like: one missing word added.

**6.5 Combo footwork patterns through repeated 3-4 step sequences** (`drl_e536331dccd8bd`, Tuesday, contact: none)

- Target: Repeats a 3-4 step footwork pattern with the same steps, order, pace and finish every time, feet never crossing
- Purpose: Builds a repeatable footwork pattern by repetition, without stopping to re-think. Targets steps that drop out or change order, feet that cross or drift, and speeding through at the cost of stance.

**6.6 Linked head movement-counter chains with smooth transitions** (`drl_fd8ab0a761b558`, Tuesday, contact: none)

- Target: Links head movement and counters that stop short, in order, back in stance shape before each new link
- Purpose: Chains head movement and counters into a smooth flow without a flurry. Targets counters thrown from a broken base or before the head movement has finished, and chains that lose stance shape between links.

**6.7 Defensive sequence organization with defined entry-exit points** (`drl_ed932ad70b5cd6`, Tuesday, contact: none)

- Target: Runs planned defensive actions in order from the entry mark to the named exit spot, ending set facing the feeder
- Purpose: Teaches a defensive sequence with a defined start and finish against stop-short attacks. Targets skipped or reordered actions and random or blind exits, with crossed feet or eyes off the feeder.

**6.8 Phrased breathing with action groupings** (`drl_0190c8c74acccc`, Tuesday, contact: none)

- Target: Breathes out sharply on each action in a phrase, then one controlled breath in, in stance, before the next
- Purpose: Links breathing to a named group of actions, a short combination plus a defensive move, done in shadow. Fits the athlete who holds the breath inside the phrase or lets actions run on with no end.
- What good looks like: one missing word added.

**6.9 Organized movement during drill work with coach-called tactical sequences** (`drl_7ef4b989d58c04`, Wednesday, contact: none)

- Target: Answers each coach call straight away with the named movement sequence, finishing on a clear spot in stance
- Purpose: Builds organized movement that responds to calls instead of guessing. Targets the athlete who moves before the call, wanders between calls, or ends a sequence in drift or crossed feet.

**6.10 Structured defense-offense chains under live feed with partner escalation** (`drl_df744af9260a5c`, Wednesday, contact: none)

- Target: Defends with the head, recovers, then counters or exits in that order as the feeder escalates step by step
- Purpose: Holds the defend, recover, then counter or exit order while the feeder escalates. Targets freezing, leaving blind or countering into a covered line, and the feeder who starts competing instead of feeding.

**6.11 Combination organization under pressure with clear punch groupings** (`drl_cd0114f916e5a9`, Wednesday, contact: light_technical)

- Target: Throws the called grouping to the mitts as one clear unit, then finishes with a defense or exit
- Purpose: Keeps punch groupings organized while the partner presses with light touches between them. Targets punches that spill past the called group, standing to admire the finish, and a stance that breaks under pressure.

**6.12 Action-breath organization with tactical pacing** (`drl_6f381ad3920e1c`, Wednesday, contact: none)

- Target: Matches the breath to the called pace: steady when slow, sharp exhales when quick, a calm breath at each reset
- Purpose: Practices changing breathing as the coach changes the pace in called shadow scenarios. Fits the athlete who holds the breath, goes shallow or speeds up emotionally instead of following the called pace.
- What good looks like: one missing word added.

**6.13 Organized execution during complex flow with multi-phase 5-6 action sequences** (`drl_a950c60e0de90a`, Thursday, contact: none)

- Target: Runs a 5-6 action sequence in order with stance held between actions, ending set on its spot even when tired
- Purpose: Keeps a long multi-phase shadow sequence intact late in the session. Targets tiredness that drops phases, scrambles the order or crosses the feet, and the reset at the end that disappears. Speed may drop; structure should not.

**6.14 Consistent sequencing under fatigue with maintained structure** (`drl_5fff3b16444fa5`, Thursday, contact: none)

- Target: Repeats a head-movement sequence in the same order and size late as early, ending each in stance
- Purpose: Holds a named head-movement sequence together when the athlete is tired. Targets head movement that grows big or goes out of order, and the return to stance that disappears at the end of the sequence.

**6.15 Combination clarity through volume work with high-repetition organized chains** (`drl_32cfe738651ded`, Thursday, contact: none)

- Target: Repeats one chain many times, every punch clear, finishing each repeat with a defense or exit in stance
- Purpose: High-repetition shadow work on one chain, so clarity holds as volume builds. Targets punches that blur together, extra punches that creep in, a finish that vanishes, and a stance that breaks with tiredness. Slower is fine.

**6.16 Tactical organization under cardio stress with extended structured flows** (`drl_11f147a5df7845`, Thursday, contact: none)

- Target: Runs the same structured flow in order and ends each pass set, even as breathing gets hard and output drops
- Purpose: Keeps a structured shadow flow, such as enter, combination, defend, exit, reset, organized when the athlete is already working hard. Targets a scrambled order or lost finish, and flailing just to stay busy.

### Week 7

**7.1 Faster footwork with position check using accelerated but verified movements** (`drl_c4f9950bffb389`, Monday, contact: none)

- Target: Steps a footwork pattern a little faster each time and freezes in clean stance, feet uncrossed, guard up, eyes forward
- Purpose: Raises footwork speed only as far as the freeze stays clean. Use it for athletes who cross the feet, narrow the base, lift the chin or lose the hands to get speed, working on a tape line.

**7.2 Quicker head movement maintaining form with tempo progression** (`drl_2970403ca76ea3`, Monday, contact: none)

- Target: Moves the head a small distance off the line and back from legs and trunk, guard and eyes steady
- Purpose: Lets a coach raise the speed of head movement a step at a time without the movement growing. Use it when athletes get big, panicky or drop the guard once the tempo goes up.

**7.3 Speed punching with set maintenance through rapid but grounded strikes** (`drl_7c4bb31c9915ba`, Monday, contact: none)

- Target: Throws single fast straight punches in the air, snaps each back to guard, freezes with base, guard and eyes intact
- Purpose: Builds fast single punches that never pull the athlete out of position. Use it for athletes who lean, drop the rear hand, reset blind or narrow the feet when they speed up, with a freeze after every punch.

**7.4 Quick-breath-reset at higher tempo** (`drl_8f1212cd382918`, Monday, contact: none)

- Target: Throws a short shadow burst exhaling on each punch, then resets stance, guard, eyes and breath before the next
- Purpose: Teaches a quick breath reset between fast bursts. Use it for athletes who go into the next burst before they have recovered, since the coach starts each burst only when the reset is visible.
- What good looks like: one missing word added.

**7.5 Stabilize fast transitions with control through repeated rapid sequences** (`drl_72553da2dda34f`, Tuesday, contact: none)

- Target: Repeats one short sequence of direction changes at a faster pace, feet uncrossed, and finishes in stance
- Purpose: Settles a single set sequence of direction changes at speed by repeating it unchanged. Use it when athletes cross, drift or over-step at transitions, or let the hips turn away when the pace rises.

**7.6 Rapid defense with technical integrity maintaining defensive form** (`drl_d56c3466c5fd96`, Tuesday, contact: none)

- Target: Answers each shadowed straight feed with one small slip or roll and is back in shape before the next
- Purpose: Keeps defense small as the feeds speed up. Use it for defenders whose slips and rolls turn into over-slips or a dead shell at pace, with the feeder's punches stopping well short and never touching.

**7.7 Quick combos without position loss with accelerated mitt work** (`drl_0cc5031949edc1`, Tuesday, contact: none)

- Target: Lands each punch of a called combination on its mitt, then ends in a defensive action or exit
- Purpose: Builds fast combinations that finish safely. Use it for athletes who throw quickly and then end crossed, square, tall or blind, because the holder only speeds up the calls while the athlete keeps position.

**7.8 Elevated tempo breathing with faster cycle rates** (`drl_0f723715bf6176`, Tuesday, contact: none)

- Target: Pairs a short sharp exhale with every punch as the cycle rate rises, jaw loose and shoulders down
- Purpose: Keeps breathing working as the shadowboxing gets faster. Use it for athletes who hold their breath through cycles or let the shoulders climb and tighten, with one breath check each round for jaw and shoulders.
- What good looks like: one missing word added.

**7.9 Controlled speed during live work with coach-called rapid-fire sequences** (`drl_791571e22b71a6`, Wednesday, contact: light_technical)

- Target: Answers each called footwork sequence at once and finishes in stance, balanced, guard up, facing the partner
- Purpose: Practices fast footwork against a live partner, with quicker recognition of the call rather than rushed feet. Use it for athletes who finish tall, hands dropped or turned away when calls speed up.

**7.10 Fast defense-counter under pressure with maintained technique** (`drl_05fefb0dde0a32`, Wednesday, contact: none)

- Target: Makes one small defense, recovers shape, then counters into the air only from a solid base, or resets and exits
- Purpose: Teaches a defender to counter only when the picture is open, not by habit after every defense. Use it when athletes fire back from a broken base or never choose to reset when a reset is the better answer.

**7.11 Speed-control balance in combinations with quality rapid strikes** (`drl_eb7919f3d68eee`, Wednesday, contact: none)

- Target: Throws a called combination fast in the air, strikes on line and back to guard, ending in defense or exit
- Purpose: Balances speed with strike quality in called combinations. Use it for athletes whose strikes get sloppy at speed or who finish standing still, since the coach only calls quicker while quality and the finish hold.

**7.12 Fast breathing with action tempo in high-speed flows** (`drl_49210628cd02c5`, Wednesday, contact: none)

- Target: Breathes out sharply on each action of a called high-speed flow and takes one calm breath between flows
- Purpose: Ties breathing to the tempo of coach-called flows of punches and movement. Use it when athletes hold their breath through fast actions, with a short sharp exhale on each action and one calm breath and a stance reset between flows.
- What good looks like: one missing word added.

**7.13 Speed-control standard during fast rounds with 2-minute high-intensity intervals** (`drl_21471eb3988596`, Thursday, contact: none)

- Target: Lands in stance at every coach freeze through a full 2-minute interval, feet uncrossed, even as speed drops
- Purpose: Checks that fast footwork survives a long hard interval. Use it for athletes whose feet cross, go flat or turn blind late in a round, when speed is kept but position is lost.

**7.14 Quick execution under fatigue with sustained speed** (`drl_8bfd233f9969e9`, Thursday, contact: none)

- Target: Keeps head movement small and quick late in the round, guard up and stance recovered after each movement
- Purpose: Tests head movement when the athlete is tired. Use it when movements turn big, slow to recover or lose the guard late in a round, and compare with the early round to see what fails first.

**7.15 Technical quality at elevated tempo through extended rapid sequences** (`drl_af75f1ba763c5e`, Thursday, contact: none)

- Target: Answers called sequences of punches and small defenses in the air, ending each in stance with the guard up
- Purpose: Keeps shadowboxed punches and defenses sharp through a long, fast set with few breaks. Use it when stance collapses, the guard is abandoned or resets go blind as the set runs on.

**7.16 Controlled speed under cardio load with maintained form at high pace** (`drl_4b30970a2f41f2`, Thursday, contact: none)

- Target: Keeps stance, guard and punch form recognizable in fast bursts, exhaling on each punch, back in stance after each
- Purpose: Holds punch form together while the pace stays high under workload. Use it for athletes whose form falls apart late in a round, with the coach shortening the burst or lengthening the reset when it does.

### Week 8

**8.1 Consistent footwork across all drills with uniform quality standards** (`drl_f71c195e47aed4`, Monday, contact: none)

- Target: Meets one footwork standard in every drill, feet never crossing, finishing each movement in stance
- Purpose: Applies one uniform footwork standard to every drill from earlier sessions, not only the favorite ones. Use it to spot which drill falls short, and repeat it until it passes twice.

**8.2 Reliable head movement in all scenarios with predictable technical execution** (`drl_f2457106a9a74e`, Monday, contact: none)

- Target: Shows the same small head movement from legs and trunk in every scenario: solo, against a shadow feed, moving
- Purpose: Holds head movement to one standard across different settings. Use it when it looks fine solo but turns big and panicky against a stop-short feed or while the athlete is moving.

**8.3 Dependable defensive responses with consistent guard positioning** (`drl_6bb81739aa4d60`, Monday, contact: none)

- Target: Returns the guard to the same place after every defensive response: lead hand at cheek, rear hand at jaw
- Purpose: Makes the guard come back to one position without being told. Use it for defenders whose response ends in a dead shell or whose hands land somewhere different each time, against shadowed feeds that stop short.

**8.4 Consistent breathing through all actions with regulated rhythm** (`drl_9356b87b9bb495`, Monday, contact: none)

- Target: Exhales on every action and breathes in the gaps, with the same rhythm in footwork, head movement, defense and punching
- Purpose: Builds one breathing rhythm across all kinds of action. Use it when breathing is held, shallow or rushed in one type of action but fine in another, with the coach listening for the change.
- What good looks like: one missing word added.

**8.5 Performance reliability through repeated mixed drills incorporating all weekly themes** (`drl_5fa9e2642be19e`, Tuesday, contact: none)

- Target: Works a circuit of footwork drills, one per earlier theme, with the same quality on the second pass
- Purpose: Checks that each earlier footwork theme still shows when the athlete moves through them in a circuit. Use it to find which theme slips on repeat passes, then work that drill alone.

**8.6 Consistent execution across skill areas with cross-domain quality checks** (`drl_dd6d717a1e0b84`, Tuesday, contact: none)

- Target: Links head movement with a step, guard reset, punch and breath, passing the check on head, feet, guard and breath
- Purpose: Checks head movement against the other skill areas in the same rep. Use it for athletes whose head movement costs them the feet or the guard, with a quick check after each link.

**8.7 Reliable technical standards with coach verification at each station** (`drl_ab12445c3cca05`, Tuesday, contact: none)

- Target: Meets each station's defensive standard, verified by the station coach, each defense ending back in shape, guard up
- Purpose: Spreads defensive standards across stations so a coach can verify each one before the athlete moves on. Use it when the same defense is good at one station and slips at another.

**8.8 Steady performance breathing with maintained consistency markers** (`drl_3e747059993bbb`, Tuesday, contact: none)

- Target: Shows the same breathing markers in every condition: exhale on action, shoulders down, a calm breath to recover
- Purpose: Makes breathing steady when the coach changes pace, direction or number of punches. Use it for athletes whose breath is held or shoulders rise and tighten as soon as conditions change, checked against three named markers.
- What good looks like: one missing word added.

**8.9 Consistent execution during mixed work with coach-called random skill combinations** (`drl_43056d78bdaaac`, Wednesday, contact: none)

- Target: Answers random called combinations at once, finishing in stance facing forward with the guard up
- Purpose: Checks footwork when the calls are random and mixed with other skills. Use it for athletes whose feet cross or freeze while the hands work, or who finish tall or turned away, or start guessing the next call.

**8.10 Reliable performance under variable conditions including pace changes and partner rotations** (`drl_7484b6c7469a54`, Wednesday, contact: none)

- Target: Keeps head movement small and balanced through pace changes and with each new feeder, back in stance after each
- Purpose: Checks that head movement does not change when the pace changes or a new partner arrives. Use it for athletes who go big and panicky with a new feeder or a faster call.

**8.11 Execution standards across all domains with full-program integration** (`drl_5c8883024d9b0f`, Wednesday, contact: none)

- Target: Answers each mixed scenario of move, defend, punch and breathe, finishing in stance with the guard up
- Purpose: Joins movement, defense, punching and breathing into one called scenario. Use it for athletes who hold one standard at a time but finish crossed, square, tall or blind once all four are asked together.

**8.12 Consistent action quality with reliable breathing patterns** (`drl_25034a26c6d63a`, Wednesday, contact: none)

- Target: Answers mixed, unpredictable calls with clean technique and a short sharp exhale on each punch, shoulders down between actions
- Purpose: Checks that breathing and punch quality stay together when the calls cannot be predicted. Use it for athletes who hold the breath or lose form as breathing rushes.
- What good looks like: one missing word added.

**8.13 Consistent execution during final rounds with comprehensive 4-minute test rounds** (`drl_fa246bf3c4e076`, Thursday, contact: none)

- Target: Keeps footwork late in a 4-minute test round the same as early, with stance unbroken and exits ending in stance
- Purpose: Tests footwork across a full 4-minute round at the end of the program. Use it to find the first thing that fails when the athlete tires, such as feet crossing, blind turns or finishing square.

**8.14 Reliable execution under maximum effort with program-culminating intensity** (`drl_ce5c7d3a093716`, Thursday, contact: none)

- Target: Keeps head movement small and recovering to stance at maximum effort, matching how it looked fresh
- Purpose: Tests head movement at maximum effort at the end of the program. Use it to see what fails first when effort is highest, whether a dead shell, an early guess or no reset.

**8.15 Performance standards through final testing with demonstrated mastery** (`drl_41d9f3ac453d89`, Thursday, contact: none)

- Target: Shows guard, small defense, recovery and exit first fresh, then again in the extended test round
- Purpose: Serves as a check of defensive standards at the end of the program. Use it to find which standard fails first when the athlete is tired, marking each as shown or not shown.

**8.16 Consistent execution under peak demand with final-week performance assessment** (`drl_579f4c574ff8bb`, Thursday, contact: none)

- Target: Keeps stance, punch form and breathing recognizable in peak-effort bursts and returns to stance after each burst
- Purpose: Assesses form and breathing at the hardest effort. Use it when you need to see the earliest sign of decline for each athlete, with the coach checking the same points early and late in the round.

