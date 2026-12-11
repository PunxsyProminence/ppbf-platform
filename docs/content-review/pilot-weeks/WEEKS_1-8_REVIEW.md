# 8-Week Non-Contact Boxing Pilot: rewritten workouts, Weeks 1 to 8 review sheet

Status: AI-APPROVED DRAFT. On 2026-12-11 Jason said he would let AI approve everything and review it all at the end of the build (relayed by App Overwatch, REPORTED; record `AI-APPROVALS-2026-12-11.md` is not in the repository). Jason's own review is still to come. The seed load into production waits for his word. The seed rows are in the pull request; Overwatch runs the seed load only on Jason's word after he approves.

How to answer at the end of the build: for each workout, reply with its number and one of **Approve**, **Change: ...** or **Hold**; the AI approval stands until then. "Approve all" is fine for a whole week. Overwatch relays the words to the lane, which applies them.

How to read it:
- Every workout is an AI draft (the coach notes start "AI draft — coach to edit."): written with ChatGPT, then checked by script by the review lane (REPORTED; the review lane's report is not in the repository). Not yet read by Jason.
- Source of the text: branch `overwatch/pilot-content-drafts`, commit `0eb8437451cb8941a66e05ec092fa481a5ea76a8`, files `docs/content-review/pilot-weeks/drafts/pilot-weeks1-8-templates-DRAFT.csv` (sha256 starts `00d02a05f250c44b`) and `pilot-weeks1-8-items-DRAFT.csv` (sha256 starts `eceeed51925412fe`). The draft files are not committed here.
- Each workout is 45 minutes (D-OQ12). The 8-week pilot stays non-contact (Jason 2026-10-24): every step is contact none or light technical, the same as its drill.
- Each workout becomes a NEW VERSION of the one it replaces; the old version is kept (OD-2026-09-29-005). Drill text is not changed here.
- A step's scale level is the drill's easier (A) or as-designed (B) level, a starting preference a coach can override. No workout uses C.
- Friday: all 8 weeks share ONE Friday Protocol workout. It is shown at the end and is NOT in the seed rows: see CONFLICT there.
- Two changes to the drill list worth a look: Week 6 Thursday adds a refresher drill that today's version does not have; Week 8 Thursday uses one drill twice (a 2-minute baseline, then a 7-minute test).

---

## Week 1

### 1. Week 1 Monday

**What it trains:** Establish stance width, balanced weight, chin position and high guard. By the end the athlete should independently find a recognizable boxing stance and hold it for 10 seconds while breathing normally.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for weight centered between the feet and soft knees; keep the chin tucked with eyes level; introduce shadow jabs only after the athlete demonstrates a stable stance.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1; arm circles for 1; finish with 2 minutes of easy straight-line footwork. |
| 2 | footwork | Stance width and weight distribution with static holds (`drl_65b9bb5fb0ae72`) | 9 | none | A | Use 1 minute to demonstrate taped stance marks then 3 x 2-minute sets with 1-minute breaks; repeat 10-second holds and check that weight stays between both feet. |
| 3 | head_movement | Neck mobility and chin tuck position with mirror work (`drl_16474d27ad2e2b`) | 7 | none | A | Use 2 minutes for easy neck turns and nods then 2 x 2-minute mirror sets separated by 1 minute; keep the eyes level during short chin-tuck holds. |
| 4 | defense | High guard positioning and elbow placement with partner checks (`drl_89000197ac8ac9`) | 8 | light_technical | A | Demonstrate for 1 minute then give each partner 3 minutes holding guard with 1 minute to switch; check one hand or elbow position per short hold. |
| 5 | punch_integration | Breath control during static holds (`drl_f8bc17e2f1477a`) | 8 | none | A | Run 3 x 2-minute sets with 1-minute breaks; alternate short stance holds and resets while checking that shoulders stay relaxed during exhalation. |
| 6 | punch_integration | Optional punch introduction: straight punches in shadow boxing (Week 1) (`drl_44d4c0b52f4dbd`) | 5 | none | A | Only if position is established: 2 x 2-minute sets of slow single shadow jabs with 1-minute recovery; freeze after each jab or return to the static breathing drill. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly with a longer exhale and finish by asking the athlete to identify their most reliable stance checkpoint. |

Total 45 minutes. Lineage `wtp_cf6970627be24f`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 2. Week 1 Tuesday

**What it trains:** Reinforce Monday's position through repeated forward and backward steps, small slips and guard recoveries. By the end the athlete should finish five consecutive movement-and-reset repetitions without crossing the feet or losing guard.

**Coach notes:** AI draft — coach to edit. Get set first. Check that the correct foot initiates each step; watch for both hands returning after movement; do not increase speed until the athlete can stop in stance.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Build from walking to easy forward-back footwork; check that athletes can stop without bringing their feet together. |
| 2 | footwork | Stance transitions (forward-back) through slow stepping (`drl_248b0c4e9b65bb`) | 9 | none | A | Demonstrate for 1 minute then use 3 x 2-minute sets with 1-minute breaks; lead foot initiates forward movement and rear foot initiates backward movement. |
| 3 | head_movement | Slip left-right from centerline with wall drill (`drl_b7fefd1d00bf64`) | 8 | none | A | Use 3 x 2-minute sets with 1-minute breaks; call left or right and require a pause off the tape line followed by a balanced return. |
| 4 | defense | Guard recovery to high position after movement (`drl_f06b8bfcc4e803`) | 8 | none | A | Use 3 x 2-minute sets with 1-minute breaks; alternate a single step and loose arm movement while checking the named hand on every reset. |
| 5 | punch_integration | Exhale timing on defensive shifts (`drl_f11ebd617116c5`) | 8 | none | A | Run 3 x 2-minute sets with 1-minute breaks; cue a short exhale on each slow backward step followed by a calm breath in once stance is restored. |
| 6 | punch_integration | Optional punch introduction: straight punches in shadow boxing (Week 1) (`drl_44d4c0b52f4dbd`) | 4 | none | A | Use 2 x 1-minute jab sets with 1 minute of recovery and 1 minute of checking; freeze after every jab and return to exhale-step work if position breaks. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk and settle breathing; ask which foot moves first when stepping backward. |

Total 45 minutes. Lineage `wtp_ea4de084d2b7b1`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 3. Week 1 Wednesday

**What it trains:** Apply positional control to coach-called movement and non-contact defensive sequences. By the end the athlete should recognize the call, select the correct action and reset in stance before responding again.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for athletes moving before the call; check the base after each sequence; use Observe-Decide-Execute-Reset rather than rewarding the fastest response.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Progress from walking and arm circles to straight-line shadow footwork with a deliberate stop on the coach's signal. |
| 2 | footwork | Stance hold during coach combinations with 3-step sequences (`drl_166bb3f59507ae`) | 9 | none | B | Demonstrate for 1 minute then use 3 x 2-minute sets with 1-minute breaks; begin with single calls and progress to forward-back-side sequences only when freezes remain balanced. |
| 3 | head_movement | Slip-return-reset under call with partner feed (`drl_fb2e0145f160f4`) | 8 | none | A | Give each partner 3 minutes defending with 1 minute for demonstration and 1 minute to switch; pre-call the side and use very slow feeds that stop short. |
| 4 | defense | Guard during multi-step defense patterns (`drl_bae5f9fe620c2e`) | 8 | none | A | Use 3 x 2-minute sets with 1-minute breaks; call two-part defensive patterns slowly and check guard after each part before the next action. |
| 5 | punch_integration | Breath with 2-3 action sequences (`drl_055c716f79cb4f`) | 8 | none | B | Use 3 x 2-minute sets with 1-minute breaks; call two or three non-punching actions and listen for one short exhale per action and a calm inhale at reset. |
| 6 | punch_integration | Optional punch introduction: straight punches in shadow boxing (Week 1) (`drl_44d4c0b52f4dbd`) | 4 | none | A | Use 2 x 1-minute sets with 1 minute of recovery and 1 minute of review; permit a single shadow jab only on the call from a verified stance or return to movement-and-breath sequences. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk and settle breathing; ask the athlete to explain when resetting is preferable to immediately acting again. |

Total 45 minutes. Lineage `wtp_bdd47675cf7287`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 4. Week 1 Thursday

**What it trains:** Maintain stance, head movement, guard and breathing across repeated two-minute efforts. By the end the athlete should complete the final controlled round without deterioration in foot spacing or guard recovery compared with the first round.

**Coach notes:** AI draft — coach to edit. Get set first. Compare early-round and late-round stance; identify whether guard height or breathing deteriorates first; reduce movement speed rather than accepting broken position.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Increase movement gradually from walking to controlled forward-back footwork; establish the fresh stance standard before repeated work. |
| 2 | footwork | Position during extended drill sets with 2-minute rounds (`drl_6e7f02beb67617`) | 9 | none | A | Use 1 minute for a fresh position check then 3 x 2-minute rounds with 1-minute breaks; call freezes throughout and compare foot spacing in rounds one and three. |
| 3 | head_movement | Continuous slip-return cycles for endurance (`drl_d4fcaf8feca2db`) | 8 | none | A | Use 3 x 2-minute rounds with 1-minute breaks; maintain slow alternating slips with a short stance hold after every return. |
| 4 | defense | Guard height through fatigue with extended rounds (`drl_a092995ff57bef`) | 8 | none | A | Use 3 x 2-minute rounds with 1-minute breaks; call frequent guard checks during slow steps and slips and record the first guard drop. |
| 5 | punch_integration | Consistent breathing under repeated 4-5 action flows (`drl_db6eb00e2893f6`) | 8 | none | A | Use 3 x 2-minute rounds with 1-minute breaks; repeat a slow step-slip-return-guard-shift flow and cue each exhale without increasing pace. |
| 6 | punch_integration | Optional punch introduction: straight punches in shadow boxing (Week 1) (`drl_44d4c0b52f4dbd`) | 4 | none | A | Use 2 x 1-minute sets with 1 minute of recovery and 1 minute of assessment; permit shadow jabs only while late-session stance matches the fresh standard or return to the breathing flow. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk and settle breathing; tell the athlete which positional standard first deteriorated during repeated work. |

Total 45 minutes. Lineage `wtp_fa0957f2d3df40`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 2

### 5. Week 2 Monday

**What it trains:** Advance from static positional control to directional stepping and deliberate stopping. By the end the athlete should complete five consecutive directional steps with balanced stops that require no corrective recovery step.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for the trailing foot restoring stance width; check that momentum stops without an extra step; introduce shadow hooks only after clean stops and movement control are demonstrated.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of straight-line footwork emphasizing a balanced stop. |
| 2 | footwork | Step-stop-check in all directions with coach verification (`drl_80d84e68fc04c3`) | 9 | none | B | Demonstrate for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; progress through forward-back and lateral steps before diagonals while checking stance width at every stop. |
| 3 | head_movement | Slip-return-freeze mechanic with partner observation (`drl_989a9ccf4d20d5`) | 8 | light_technical | A | Demonstrate for 1 minute; allow 3 minutes per partner with 1 minute to switch; use slow slips to one side per athlete and have the observer check whether both feet remain fixed during the freeze. |
| 4 | defense | Pivot-guard reset combinations (`drl_75f1fbf4b9b6e7`) | 8 | none | A | Complete 3 x 2-minute sets with 1-minute breaks; perform a single lead-foot pivot followed by a freeze and check that both gloves return to guard at the new angle. |
| 5 | punch_integration | Exhale-freeze at movement end (`drl_2c47bf50f3319c`) | 8 | none | B | Run 3 x 2-minute sets with 1-minute breaks; cue the short exhale precisely when the moving feet stop and require a calm inhale before the next step. |
| 6 | punch_integration | Optional punch introduction: hook mechanics in shadow boxing (Week 2) (`drl_47c74661807ae5`) | 4 | none | A | Use 1 minute to verify clean stops and movement control then 2 x 1-minute slow lead-hook sets with 1-minute recovery; shadow only from a freeze and immediately return to exhale-freeze stepping if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk the marked line for 3 minutes with a longer exhale than inhale while releasing unnecessary tension from the legs. |

Total 45 minutes. Lineage `wtp_3d74a55428befe`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 6. Week 2 Tuesday

**What it trains:** Reinforce controlled transitions through repeated pivots, rolls and defensive hand movements. By the end the athlete should complete five consecutive movement sequences while finishing balanced and facing the target.

**Coach notes:** AI draft — coach to edit. Get set first. Watch that pivots finish facing the target; check that rolls finish with eyes up and guard restored; prevent defensive hand movements from pulling the athlete out of stance.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; perform controlled arm circles for 1 minute; spend 2 minutes on forward-back shadow footwork with quiet foot placement. |
| 2 | footwork | Pivot stepping with squared finish through repeated angles (`drl_e1d122595da5f1`) | 9 | none | B | Demonstrate both pivot directions for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; repeat small angles on the lead and rear foot and finish facing the target without crossing the feet. |
| 3 | head_movement | Roll-under-return-stop sequences with tempo control (`drl_97147e99cea1e7`) | 8 | none | B | Run 3 x 2-minute sets with 1-minute breaks; roll beneath an imagined hook at a steady tempo and stop upright in stance with eyes level before starting the next roll. |
| 4 | defense | Parry-catch-hold combinations (`drl_8271fab3abbf1c`) | 8 | light_technical | A | Explain the catch and return for 1 minute; give each partner 3 minutes defending with 1 minute to switch; use pre-called slow light jabs and hold each catch without reaching away from stance. |
| 5 | punch_integration | Breath-hold at stop points (`drl_a9e9c8e7a2519c`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; breathe normally during directional steps and use only a brief comfortable breath pause at the balanced stop before exhaling and moving again. |
| 6 | punch_integration | Optional punch introduction: hook mechanics in shadow boxing (Week 2) (`drl_47c74661807ae5`) | 4 | none | A | Spend 1 minute confirming repeatable clean stops and movement control then use 2 x 1-minute lead-hook practice sets with 1-minute rest; require guard recovery after every shadow hook and immediately revert to non-punching stop work if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly along a straight line for 3 minutes and let breathing settle without holding the breath at the end of each stride. |

Total 45 minutes. Lineage `wtp_d8f361c63410ba`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 7. Week 2 Wednesday

**What it trains:** Apply clean stopping mechanics to coach-called direction changes and controlled partner feeds. By the end the athlete should respond correctly to four of five called sequences and finish each response in usable stance.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for anticipation before the direction call; check that feet never cross during changes; require a completed defensive reset before the next partner feed.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Use 1 minute walking; 1 minute jogging in place; 1 minute arm circles; finish with 2 minutes of straight-line footwork while responding to a simple stop signal. |
| 2 | footwork | Direction change on call with 4-6 step combinations (`drl_e07eed95574f39`) | 9 | none | B | Rehearse the direction calls for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; begin with four-step sequences and extend toward six only while direction changes and final stops remain clean. |
| 3 | head_movement | Slip-roll combos under live feed with partner pressure (`drl_3137281f565d1e`) | 8 | light_technical | A | Spend 1 minute establishing feeder instructions; allow 3 minutes per defender with 1 minute to change roles; pre-call slip or roll against stationary slow feeds and require a complete stop in stance before the next feed. |
| 4 | defense | Guard through pivot-step-reset chains (`drl_2ae484acae2fb7`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; call pivot-step-reset chains in changing directions and check that the rear glove stays at the jaw throughout each chain. |
| 5 | punch_integration | Breath with stop points in 3-4 action flows (`drl_ad47e3f2a65147`) | 8 | none | B | Use 3 x 2-minute sets with 1-minute breaks; call three- or four-action non-punching sequences with designated stop points and require breathing to match actions rather than anticipating the next call. |
| 6 | punch_integration | Optional punch introduction: hook mechanics in shadow boxing (Week 2) (`drl_47c74661807ae5`) | 4 | none | A | Allow 1 minute to verify controlled responses and clean stops then 2 x 1-minute single shadow lead-hook sets with 1-minute recovery; punch only after the coach confirms the freeze and immediately return to non-punching sequences if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Use 3 minutes of easy straight-line walking with measured exhalations to return from reactive work to an unhurried breathing rhythm. |

Total 45 minutes. Lineage `wtp_7fae0e467ff5aa`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 8. Week 2 Thursday

**What it trains:** Maintain clean stops and defensive organization through extended movement rounds and repeated effort. By the end the athlete should demonstrate the same stopping quality during the final three-minute round as during the first.

**Coach notes:** AI draft — coach to edit. Get set first. Compare stopping distance and stance width across rounds; identify when head movement begins to drift; maintain calm breathing during each recovery before movement resumes.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; circle the arms for 1 minute; spend 2 minutes on controlled shadow footwork establishing the fresh movement standard. |
| 2 | footwork | Clean stops during flow drills with continuous 3-minute rounds (`drl_9a7d4a896bd9b9`) | 10 | none | B | Complete 3 x 3-minute movement rounds with two 30-second recoveries; call unpredictable stops and compare final-round balance and stopping distance with the first round. |
| 3 | head_movement | Head movement chains without drift through extended sequences (`drl_07b7cfec78e65f`) | 8 | none | B | Run 3 x 2-minute sets with 1-minute breaks; repeat slip-slip-roll chains and watch whether the head returns to centre and the feet remain on their original marks. |
| 4 | defense | Defensive integrity through movement combos (`drl_1f477ccb45843a`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; mix steps and pivots with slips and rolls while checking whether the athlete restores defensive shape between actions as effort accumulates. |
| 5 | punch_integration | Stop-reset breathing under fatigue with repeated effort cycles (`drl_b4b28995635fa1`) | 7 | none | B | Perform 1 minute of reset rehearsal then 6 cycles of 30 seconds controlled movement and 30 seconds stopped recovery; require posture and calm exhalation to return before restarting each cycle. |
| 6 | punch_integration | Optional punch introduction: hook mechanics in shadow boxing (Week 2) (`drl_47c74661807ae5`) | 4 | none | A | Use 1 minute to compare late-session control with the fresh standard then 2 x 1-minute slow shadow lead-hook sets with 1-minute recovery; immediately substitute breathing-reset work if clean stops are not demonstrated or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk easily for 3 minutes with extended exhalation and progressively relax the shoulders after sustained defensive work. |

Total 45 minutes. Lineage `wtp_3d6e094c504fb9`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 3

### 9. Week 3 Monday

**What it trains:** Build on clean stopping mechanics by requiring a verified set position before offensive action. By the end the athlete should complete five consecutive preparation sequences without initiating a punch before the coach approves the set.

**Coach notes:** AI draft — coach to edit. Get set first. Check feet and guard before approving offensive action; watch for forward weight transfer without falling over the lead leg; introduce uppercuts only after consistent setting before punching is demonstrated.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; use 2 minutes of straight-line footwork ending each movement in a deliberate set. |
| 2 | footwork | Set-check-punch footwork with coach approval for each punch (`drl_e18c98d4d8a79d`) | 9 | none | B | Demonstrate the approval sequence for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; require step-set-approval before one earned shadow punch and use set checks without punching whenever approval is withheld. |
| 3 | head_movement | Defensive set position before counter with partner-fed single attacks (`drl_2bc36663440bcc`) | 8 | light_technical | A | Explain the partner feed for 1 minute; give each defender 3 minutes with 1 minute to change roles; pre-call the attack side and allow one earned mitt counter only after feet and guard and eyes are restored or reset without countering. |
| 4 | defense | Load-shift-punch from set stance (`drl_c08aba5603edbb`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; check balanced loading before one earned straight shadow punch and require the same stance on return or practise weight transfer without punching if control is not established. |
| 5 | punch_integration | Pause-verify-execute breathing (`drl_1bb75a746b9006`) | 8 | none | B | Run 3 x 2-minute sets with 1-minute breaks; pause for a calm inhale and verify feet and guard before exhaling on one earned shadow punch or a controlled step when punches are not earned. |
| 6 | punch_integration | Optional punch introduction: uppercut mechanics in shadow boxing or light controlled introduction (Week 3) (`drl_f9bd51a246ea63`) | 4 | none | A | Spend 1 minute verifying consistent setting before punching then complete 2 x 1-minute static lead-uppercut sets with 1-minute recovery; shadow only and freeze at the finish or immediately return to non-punching set-and-breath work if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Use 3 minutes of slow straight-line walking with prolonged exhalation to release tension accumulated during deliberate stance holds. |

Total 45 minutes. Lineage `wtp_384fff166cd68c`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 10. Week 3 Tuesday

**What it trains:** Reinforce the set-check-punch sequence through repeated stance holds, defensive counters and controlled weight transfer. By the end the athlete should complete five consecutive earned offensive sequences with the starting stance restored after each.

**Coach notes:** AI draft — coach to edit. Get set first. Watch that the athlete completes each stance check before attacking; verify rear-foot loading before weight transfer; require the deliberate preparatory breath without shoulder elevation.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Dynamic Mobility for Hips, Upper Back and Shoulders (`drl_40f93d01bd4b69`) | 5 | none | B | Spend 2 minutes on controlled dynamic hip mobility; 2 minutes on thoracic rotation; 1 minute on shoulder mobility while maintaining relaxed posture. |
| 2 | footwork | Stance check before multi-punch with timed holds (`drl_c2ebf0ee081771`) | 9 | none | B | Demonstrate the hold-punch-hold sequence for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; hold stance for 3 seconds before each approved short combination of earned shadow punches or repeat the hold and reset without punching if approval is withheld. |
| 3 | head_movement | Defense-set-counter sequences through repeated cycles (`drl_62a6b727b9d473`) | 8 | light_technical | B | Review feeding and role duties for 1 minute; allow 3 minutes per defender with 1 minute to switch; repeat defense-set-counter cycles with one earned mitt counter or reset and prevent the feeder from restarting before the set is visible. |
| 4 | defense | Set position for power transfer with load verification (`drl_61f70e344129a1`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; verify rear-foot loading on the pad before each approved straight shadow punch and check that weight returns to the starting distribution or use load-shift repetitions without punches when needed. |
| 5 | punch_integration | Deliberate breath before punch initiation (`drl_eb11ff26841455`) | 8 | none | B | Use 3 x 2-minute sets with 1-minute breaks; repeat set-inhale-action-return cycles and require a short exhale on the earned shadow punch or substitute a step when punching control is absent. |
| 6 | punch_integration | Optional punch introduction: uppercut mechanics in shadow boxing or light controlled introduction (Week 3) (`drl_f9bd51a246ea63`) | 4 | none | A | Use 1 minute to verify repeated set-check-punch control then 2 x 1-minute static shadow lead-uppercut sets with 1-minute recovery; check that the athlete returns to guard and immediately resume load-and-set work without punches if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk comfortably for 3 minutes with slow exhalations and allow the hands and forearms to relax after repeated guard recovery. |

Total 45 minutes. Lineage `wtp_f3044ebd171ebc`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 11. Week 3 Wednesday

**What it trains:** Apply preparation discipline to coach-called offensive opportunities and changing defensive feeds. By the end the athlete should correctly choose whether to counter or reset on four of five opportunities without punching from an unset position.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for premature counters after defense; verify that longer combinations finish at the original set standard; reward choosing to reset when the athlete has not recovered position.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of straight-line shadow footwork using a controlled set on the coach's signal. |
| 2 | footwork | Position verification during combo work with coach-called 2-4 punch sequences (`drl_a275f9fb6f9811`) | 9 | none | B | Explain the position verification rule for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; call two to four earned shadow punches only after stance verification and shorten or remove punches when the athlete cannot restore the set. |
| 3 | head_movement | Defense-verify-counter under pressure with partner escalation (`drl_08964a9e5da8b4`) | 8 | light_technical | B | Establish single-feed conditions for 1 minute; give each defender 3 minutes with 1 minute to switch; progress to quicker or two-part light feeds only after controlled single-feed responses and permit one earned mitt counter from a verified set or reset without punching. |
| 4 | defense | Set standard in offensive chains (`drl_2e88d61ccab1ed`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; call short earned shadow combinations and check whether feet and guard and chin finish at the original set standard or rehearse the set and reset without punches if that standard fails. |
| 5 | punch_integration | Set-breathe-punch timing in combination flows (`drl_4a85860cb53e1c`) | 8 | none | B | Run 3 x 2-minute sets with 1-minute breaks; require an established set and preparatory inhale before each called combination and an exhale on every earned shadow punch or rehearse the same timing with non-punching movements when control is insufficient. |
| 6 | punch_integration | Optional punch introduction: uppercut mechanics in shadow boxing or light controlled introduction (Week 3) (`drl_f9bd51a246ea63`) | 4 | none | A | Allow 1 minute to confirm correct offensive decisions and consistent setting then 2 x 1-minute called single shadow lead-uppercut sets with 1-minute recovery; immediately revert to set-and-reset rehearsal if control is not earned or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk a straight line for 3 minutes while extending the exhale and returning from coach-called decision work to relaxed movement. |

Total 45 minutes. Lineage `wtp_33f6ca0b7eef2f`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 12. Week 3 Thursday

**What it trains:** Maintain preparation discipline during faster combinations and repeated effort. By the end the athlete should preserve the same set-before-punch standard during fatigued counter checks and the final continuous shadowboxing flow as during fresh work.

**Coach notes:** AI draft — coach to edit. Get set first. Compare fresh and fatigued counter preparation; watch for skipped sets as combination calls accelerate; reduce tempo whenever breathing or position deteriorates rather than rewarding additional punches.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Dynamic Mobility for Hips, Upper Back and Shoulders (`drl_40f93d01bd4b69`) | 5 | none | B | Use 2 minutes of dynamic hip preparation; 2 minutes of controlled upper-back turns; 1 minute of shoulder movement while establishing the comfortable movement range for repeated work. |
| 2 | footwork | Set discipline during speed work with rapid but controlled combos (`drl_3c101d81e1d371`) | 9 | none | B | Establish the set standard for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; increase the frequency of earned shadow combination calls only while each set is restored and replace punching with set-reset rehearsal whenever the athlete loses control. |
| 3 | head_movement | Consistent set checks in counter scenarios under fatigue (`drl_56ad4892501e40`) | 10 | light_technical | B | Explain the comparison for 1 minute; perform 1 minute of recovered defense-set-counter checks per athlete; spend 3 minutes on continuous non-punching stance movement; repeat the same partner check for 1 minute per athlete; use the remaining 2 minutes for role changes and comparison of fresh and fatigued sets; counter to the held mitt only when earned. |
| 4 | defense | Position quality before every punch through extended rounds (`drl_5be76200976f7b`) | 7 | none | B | Complete 2 x 3-minute shadow rounds with 1-minute recovery; require a visible set before every earned punch and immediately substitute stance-and-guard resets if the athlete starts punching before position is established. |
| 5 | punch_integration | Set-breathe-punch under cardio stress with 2-minute continuous flows (`drl_6a469dc081920c`) | 7 | none | B | Complete 2 x 2-minute continuous set-breathe-punch flows with 1-minute recovery and 2 minutes of final technical checking; maintain the set before every earned shadow punch group and substitute controlled steps and breathing resets whenever punching quality deteriorates. |
| 6 | punch_integration | Optional punch introduction: uppercut mechanics in shadow boxing or light controlled introduction (Week 3) (`drl_f9bd51a246ea63`) | 4 | none | A | Spend 1 minute assessing late-session set quality then 2 x 1-minute static shadow lead-uppercut sets with 1-minute recovery; immediately replace punches with controlled set-and-breath repetitions if consistent control is not demonstrated or stance breaks or the athlete rushes without setting or stops responding to cues. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly for 3 minutes using extended exhalations until the breathing rhythm settles following the continuous technical flows. |

Total 45 minutes. Lineage `wtp_7b6f797329d91b`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 4

### 13. Week 4 Monday

**What it trains:** Build on Week 3 preparation discipline by maintaining stance during punch delivery and recovery. By the end the athlete should complete five consecutive single punches with balanced weight transfer and the original stance and guard restored after each.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for feet moving unnecessarily during punch delivery; check that the head does not travel beyond the supporting base; permit earned punches only and remove them immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of controlled boxing footwork while keeping the head supported between the feet. |
| 2 | footwork | Punch delivery while preserving stance structure (`drl_49c71b45d2097d`) | 10 | none | B | Spend 2 minutes demonstrating stance and punch recovery on taped foot marks then complete 3 x 2-minute sets with 1-minute breaks; call individual earned shadow punches and check that foot placement and balanced weight are restored after every return. |
| 3 | head_movement | Slip-counter without position loss using partner verification (`drl_93b6b459d53b7b`) | 9 | none | A | Explain the stop-short feed and verification procedure for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute for feedback; pre-call the slip side and permit one earned mitt counter before the partner checks feet and guard and chin. |
| 4 | defense | Target work with stance freeze after each punch (`drl_4f85b148d496cc`) | 9 | none | B | Demonstrate the target freeze for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; use single earned punches on a bag or held mitt and require a balanced freeze immediately after each hand returns to guard. |
| 5 | punch_integration | Exhale-punch-reset breathing cycle (`drl_995c01024b7fd1`) | 9 | none | B | Rehearse the breathing rhythm for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; exhale on each earned shadow punch and inhale during the return without beginning another punch before stance is restored. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk the marked line for 3 minutes with an extended exhale while releasing tension from the shoulders after repeated punch recovery. |

Total 45 minutes. Lineage `wtp_9e5cb1bf803a77`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 14. Week 4 Tuesday

**What it trains:** Reinforce positional integrity through repeated controlled target contact and immediate recovery checks. By the end the athlete should complete five consecutive target punches with balanced loading before impact and an accurate self-assessment after recovery.

**Coach notes:** AI draft — coach to edit. Get set first. Check weight distribution before and after target contact; listen for accurate athlete self-assessment; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Dynamic Mobility for Hips, Upper Back and Shoulders (`drl_40f93d01bd4b69`) | 5 | none | B | Spend 2 minutes on controlled hip mobility; 2 minutes on upper-back rotation; 1 minute on shoulder mobility to prepare for balanced punching without excessive torso movement. |
| 2 | footwork | Post-punch recovery with immediate position assessment (`drl_f2ae3305eecbd3`) | 10 | none | B | Use 2 minutes to establish the target distance and assessment procedure then complete 3 x 2-minute sets with 1-minute breaks; after each earned single target punch have the athlete name the condition of their feet and guard and eyes before the coach confirms or corrects it. |
| 3 | head_movement | Defense-counter-hold combinations through repetition (`drl_93e4dd386a5d09`) | 9 | none | B | Review partner responsibilities for 1 minute; give each defender 3 minutes with 1 minute to change roles and 1 minute for corrections; repeat defense-counter-hold against stop-short feeds and restore the counter only when the defensive hold is clean. |
| 4 | defense | Weight distribution through punch contact with load checks (`drl_6a6ba18e74cd8c`) | 9 | none | B | Spend 1 minute checking the taped stance and rear-foot pad then complete 3 x 2-minute sets with 1-minute breaks; verify balanced loading before each controlled target punch and check that weight returns between the feet afterward without the athlete leaning onto the target. |
| 5 | punch_integration | Breath-punch-return timing with controlled pacing (`drl_933367020418fa`) | 9 | none | B | Establish the coach's clap rhythm for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; coordinate the preparatory inhale and earned punch exhale with a completed return before the next clap and slow the rhythm when recovery falls behind. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly along a straight marked line for 3 minutes and allow breathing and hand tension to settle following controlled target contact. |

Total 45 minutes. Lineage `wtp_3f6573472c50c7`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 15. Week 4 Wednesday

**What it trains:** Apply positional discipline to coach-called target combinations and unscripted defensive feeds. By the end the athlete should complete four of five called combinations with usable stance throughout and correctly choose whether to counter or reset following defense.

**Coach notes:** AI draft — coach to edit. Get set first. Identify the punch within each combination where position first deteriorates; watch for counters attempted without a usable opening; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; circle the arms for 1 minute; use 2 minutes of directional shadow footwork with a deliberate reset on each coach signal. |
| 2 | footwork | Position maintenance during target combos with coach-called 3-5 punch sequences on mitts (`drl_9851444d9d672e`) | 10 | none | B | Allow 1 minute to demonstrate the mitt sequence; give each athlete 4 minutes with a trained holder and 1 minute to change roles or stations; begin with three earned punches and extend toward five only when the athlete finishes every called sequence in stance. |
| 3 | head_movement | Live defense-counter-position check under partner feed (`drl_4e41b10b1ff929`) | 9 | none | B | Explain unscripted stop-short feeds for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute to review decisions; vary single-feed side and timing and require the athlete to select one earned mitt counter or a reset before checking position. |
| 4 | defense | Stance through offensive chains with continuous position verification (`drl_8a98f90d1aae77`) | 9 | none | B | Demonstrate the position checkpoints for 1 minute then complete 3 x 2-minute target sets with 1-minute breaks; call short offensive chains and identify the exact link where stance changes rather than checking only the finished combination. |
| 5 | punch_integration | Full action breathing with position holds (`drl_3b3138da14a69c`) | 9 | none | B | Spend 1 minute rehearsing the combination-and-hold pattern then complete 3 x 2-minute sets with 1-minute breaks; exhale on each earned punch and hold recovered position through a calm inhale before beginning the next action. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Use 3 minutes of unhurried straight-line walking with extended exhalation to settle breathing after variable combination calls. |

Total 45 minutes. Lineage `wtp_65439423f35fe1`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 16. Week 4 Thursday

**What it trains:** Maintain positional integrity through extended mitt rounds and repeated offensive sequences under fatigue. By the end the athlete should demonstrate comparable stance recovery during the fresh and fatigued counter checks and retain guard and balance during the final offensive flow.

**Coach notes:** AI draft — coach to edit. Get set first. Compare early and late-round stance recovery; identify whether foot placement or guard return deteriorates first; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Begin with 2 minutes of easy rope skipping or boxer bounce then continue for 3 minutes around the floor at a steady rhythm with quiet landings and relaxed shoulders. |
| 2 | footwork | Positional discipline during extended rounds with 3-minute continuous mitt work (`drl_9355e97d01bc0e`) | 10 | none | B | Establish the mitt-round standard for 1 minute; complete one 3-minute continuous round per athlete with 1 minute to rotate trained holders or stations; use the final 2 minutes for breathing recovery and stance checks while comparing early and late-round foot placement. |
| 3 | head_movement | Consistent stance recovery in counter work under fatigue (`drl_a00981153c82f6`) | 9 | none | B | Establish a recovered baseline with 1 minute of defense-counter work per athlete; complete 3 minutes of continuous non-punching stance movement; repeat the same stop-short feed and earned mitt-counter check for 1 minute per athlete; use 2 minutes for role changes and comparison of recovery before and after the effort block. |
| 4 | defense | Position quality through volume punching with high-repetition sequences (`drl_0b1820269d1cab`) | 9 | none | B | Spend 1 minute establishing the bag-work posture then complete 3 x 2-minute sets with 1-minute breaks; build repetitions using earned punches while keeping the feet beneath the body and require a position reset at the first sign of leaning onto the bag. |
| 5 | punch_integration | Position-first standard under cardio load with extended combination flows (`drl_3e601393f0859c`) | 9 | none | B | Complete 2 x 4-minute controlled combination flows with 1-minute recovery; maintain a visible stance reset between groups of earned punches and reduce the action rate before breathing demand causes positional deterioration. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk easily for 3 minutes using progressively relaxed exhalation after the extended offensive flows. |

Total 45 minutes. Lineage `wtp_17da22ddb29563`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 5

### 17. Week 5 Monday

**What it trains:** Shift the emphasis from offensive integration to composure during incoming pressure. By the end the athlete should complete five consecutive measured defensive responses without panic steps or unnecessary shoulder tension and select a counter only from recovered position.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for retreat steps becoming longer or faster than the partner's advance; check for loose shoulders and continuous breathing; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes on measured forward-back footwork without increasing shoulder tension. |
| 2 | footwork | Retreat footwork without panic steps using measured backward movement (`drl_c03f5a5387fef1`) | 10 | none | B | Demonstrate the measured retreat for 1 minute; give each athlete 4 minutes retreating against a walking partner with 1 minute to exchange roles; require one rear-foot-led step per partner advance and a complete balanced stop whenever the partner stops. |
| 3 | head_movement | Relaxed head movement under slow feed with partner progression (`drl_f86bf508c9ed7f`) | 9 | none | B | Establish slow stop-short feeding for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute for feedback; use unannounced single feeds and require a small head movement followed by a relaxed return before the next feed. |
| 4 | defense | Breathing through incoming volume with controlled inhale-exhale cycles (`drl_8d011b7f8363d1`) | 9 | light_technical | B | Explain the breathing and light-touch standard for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute for corrections; establish calm single-touch responses before building toward a steady run of light technical touches with an exhale on each arrival. |
| 5 | punch_integration | See-decide-counter without rushing (`drl_e0a2911de03a1f`) | 9 | none | B | Explain the decision sequence for 1 minute; give each defender 3 minutes with 1 minute to change roles and 1 minute to review choices; defend a slow stop-short feed and recover position before choosing one earned stop-short counter or a calm reset. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk a straight marked line for 3 minutes with a longer exhale than inhale and deliberately release jaw tension after incoming-pressure drills. |

Total 45 minutes. Lineage `wtp_9b58dd36ed3de0`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 18. Week 5 Tuesday

**What it trains:** Reinforce calm defensive movement through progressively faster lateral work and controlled partner feeds. By the end the athlete should maintain balanced footwork and small defensive adjustments through two successive increases in feeding tempo without losing breathing rhythm.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for crossed feet during lateral direction changes; check that defensive movements remain small as the feed quickens; increase tempo only while the athlete maintains steady breathing and relaxed guard recovery.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Use 2 minutes of relaxed skipping or boxer bounce followed by 3 minutes moving around the floor at a consistent rhythm without raising the shoulders as cadence increases. |
| 2 | footwork | Calm lateral movement under pressure through side-to-side flow drills (`drl_9bdfbd473dc228`) | 10 | none | B | Demonstrate lateral mirroring for 1 minute; allocate 4 minutes per athlete with 1 minute to switch the leader; establish a steady pace before increasing partner speed and then direction-change frequency while preserving stance width. |
| 3 | head_movement | Continuous head movement with controlled tempo against partner feeds (`drl_18ad51de202998`) | 9 | none | B | Set the feeding rhythm for 1 minute; give each defender 3 minutes with 1 minute for role exchange and 1 minute to compare tempo quality; progress from slow continuous stop-short singles toward paired feeds only while head movement remains compact and breathing stays rhythmic. |
| 4 | defense | Composed guard adjustments with deliberate positioning (`drl_4a9018cbe21dbc`) | 9 | none | B | Demonstrate small guard adjustments for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute for feedback; show unnamed targets with stop-short punches and increase frequency only while the athlete covers each line without reaching and returns both hands home. |
| 5 | punch_integration | Steady breathing during defensive flow with rhythm maintenance (`drl_49d3280f9912bd`) | 9 | none | B | Establish a defensive breathing rhythm for 1 minute then complete 3 x 2-minute shadow sets with 1-minute breaks; increase movement cadence by one controlled increment per set only while exhalation remains synchronized with slips and steps and guard adjustments. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Spend 3 minutes walking slowly and extending the exhale while allowing the faster defensive rhythm to return to a comfortable resting cadence. |

Total 45 minutes. Lineage `wtp_ca3a759965b70e`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 19. Week 5 Wednesday

**What it trains:** Apply composure to coach-called attack patterns and changing spatial pressure. By the end the athlete should select an appropriate defensive movement and controlled reset or earned counter on four of five scenarios without becoming trapped near the marked boundary.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for unnecessary retreat when a lateral exit is available; check that counter selection follows recognition of an opening; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of shadow footwork alternating retreat and lateral movement on simple calls. |
| 2 | footwork | Composed defense during live drill work with coach-called attack sequences (`drl_9dc8b5c81e03e4`) | 10 | light_technical | B | Spend 1 minute establishing the called attack patterns and light-touch limits; give each defender 4 minutes with 1 minute to switch; use short coach-called sequences and require the athlete to solve pressure with footwork first and guard second before resetting facing the partner. |
| 3 | head_movement | Relaxed counters from defense under increasing partner pressure (`drl_e495a9def1d069`) | 9 | none | B | Explain the stop-short counter conditions for 1 minute; give each defender 3 minutes with 1 minute to exchange roles and 1 minute to review response quality; increase feed frequency only while the athlete recovers shape and selects an earned relaxed counter or reset without rushing. |
| 4 | defense | Calm footwork during pressure scenarios with spatial awareness (`drl_11c347a25d9617`) | 9 | none | B | Demonstrate the marked-area boundaries for 1 minute; allow 3 minutes per defender with 1 minute to switch and 1 minute for scenario feedback; start near different edges against walking pressure and require a lateral step or angle before the athlete reaches the boundary. |
| 5 | punch_integration | Defensive breathing with decision-making windows (`drl_4a209e8e7cd9ec`) | 9 | none | B | Explain the decision window for 1 minute; allocate 3 minutes per defender with 1 minute to switch and 1 minute to review decisions; exhale during stop-short defensive feeds and use the feeder's pause to breathe in and choose a reset or reposition or exit before the next attack. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly along the marked line for 3 minutes and use extended exhalation to settle after repeated defensive decisions near boundaries. |

Total 45 minutes. Lineage `wtp_527f1449cd956f`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 20. Week 5 Thursday

**What it trains:** Maintain measured defensive responses and steady breathing through extended high-volume feeds and accumulated fatigue. By the end the athlete should complete the final defensive cycle with the same compact movement and deliberate decision-making demonstrated early in the session.

**Coach notes:** AI draft — coach to edit. Get set first. Compare early and late defensive movement for unnecessary tension; identify whether breathing or footwork deteriorates first; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Begin with 2 minutes of easy rope skipping or stationary boxer bounce then spend 3 minutes moving around the floor while maintaining a sustainable rhythm for the extended defensive rounds. |
| 2 | footwork | Composure during extended defense rounds with 3-minute high-volume feeds (`drl_b48b377e96a343`) | 10 | light_technical | B | Establish the feeding volume and light-touch standard for 1 minute; complete one 3-minute defensive round per athlete with 1 minute to change roles; use the final 2 minutes for recovery and feedback on whether footwork remains measured as feed frequency increases. |
| 3 | head_movement | Calm counter selection under fatigue with measured offensive responses (`drl_a44d9edc222c13`) | 9 | none | B | Review the counter-or-reset options for 1 minute; give each defender 3 minutes with 1 minute to switch and 1 minute for decision feedback; after the extended defense round use stop-short feeds and require the fatigued athlete to recover shape before selecting one measured earned counter or a reset. |
| 4 | defense | Relaxed movement quality through volume defense with continuous 2-minute cycles (`drl_91f86714f57d30`) | 9 | light_technical | B | Alternate 4 x 2-minute defensive cycles with 20-second role changes between cycles so each athlete defends twice; maintain continuous light technical feeding and compare the size and relaxation of defensive movements during each athlete's first and second cycles. |
| 5 | punch_integration | Composed breathing under sustained pressure with extended defensive scenarios (`drl_5590822eb50ace`) | 9 | none | B | Explain the sustained-pressure scenario for 1 minute; allow 3 minutes per defender with 1 minute to exchange roles and 1 minute to assess breathing; use continuous walking pressure and stop-short feeds while checking that late-scenario exhales remain controlled and the shoulders stay relaxed. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk the marked line for 3 minutes with gradually lengthened exhalations and allow breathing to settle after the high-volume defensive work. |

Total 45 minutes. Lineage `wtp_5a7345ebcdcd9f`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 6

### 21. Week 6 Monday

**What it trains:** Build on positional control and defensive composure by organizing actions into identifiable beginning, middle and end phases. By the end the athlete should complete five consecutive planned sequences in the correct order with a balanced finish and a visible transition between defense and offense.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for omitted actions between the start and finish; require visible recovery before offensive action; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes on controlled footwork with deliberate starting and finishing positions. |
| 2 | footwork | Planned footwork sequences with defined start-middle-end structure (`drl_7a34dfdf933016`) | 10 | none | B | Spend 2 minutes demonstrating a marked start-middle-end pattern then complete 3 x 2-minute sets with 1-minute breaks; use step-in then lateral step then pivot-out and require a balanced freeze on the designated finishing mark before walking back. |
| 3 | head_movement | Defense-to-offense transitions with clear phase separation (`drl_7a4ff70fc0fe8c`) | 9 | none | B | Explain the three phases for 1 minute; give each defender 3 minutes with 1 minute to exchange roles and 1 minute for feedback; use stop-short single feeds and require visible recovery between the slip and the earned stop-short counter or reset. |
| 4 | defense | Organized 2-3 punch combinations with deliberate sequencing (`drl_0d245008a3bc3a`) | 9 | none | B | Demonstrate a two-punch combination and its exit for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; progress to three earned shadow punches followed by a named defensive action or exit only when every repetition has a clear finish. |
| 5 | punch_integration | Breath marking between action phases (`drl_d99734578fa40b`) | 9 | none | B | Rehearse the breathing marks for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; use defense then earned shadow combination then exit as separate phases and require a controlled breath between phases without losing stance. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk the marked line for 3 minutes with extended exhalation and allow the breathing rhythm to settle after the deliberately separated action phases. |

Total 45 minutes. Lineage `wtp_347517fe8ee3ff`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 22. Week 6 Tuesday

**What it trains:** Reinforce tactical organization through repeated footwork patterns, linked defensive counters and defined entry-exit sequences. By the end the athlete should repeat the same planned chain five times without changing its order, losing position or omitting its finish.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for footwork drifting between repeated patterns; check that every defensive chain finishes at its intended exit; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Dynamic Mobility for Hips, Upper Back and Shoulders (`drl_40f93d01bd4b69`) | 5 | none | B | Spend 2 minutes on dynamic hip mobility; 2 minutes on upper-back rotation; 1 minute on controlled shoulder mobility while preparing for repeated turning and directional changes. |
| 2 | footwork | Combo footwork patterns through repeated 3-4 step sequences (`drl_e536331dccd8bd`) | 10 | none | B | Demonstrate the four-step pattern for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; repeat step-in then step-back then pivot then step-out at a consistent pace and correct any progressive change in foot spacing or finishing location. |
| 3 | head_movement | Linked head movement-counter chains with smooth transitions (`drl_fd8ab0a761b558`) | 9 | none | B | Explain the matching feed and counter chain for 1 minute; give each defender 3 minutes with 1 minute to switch and 1 minute to assess transitions; repeat slip-counter-slip-counter with every punch stopping short and stance recovered before the next link. |
| 4 | defense | Defensive sequence organization with defined entry-exit points (`drl_ed932ad70b5cd6`) | 9 | none | B | Mark the entry and exit positions for 1 minute; allow 3 minutes per defender with 1 minute to change roles and 1 minute to review the finish; repeat a planned slip-guard-reset-lateral-exit sequence against stop-short feeds without changing the order or exit location. |
| 5 | punch_integration | Phrased breathing with action groupings (`drl_0190c8c74acccc`) | 9 | none | B | Explain the action phrase for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; repeat an earned shadow jab-cross followed by a slip as one phrase and take a controlled breath in at the finish before beginning the same phrase again. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk slowly along a straight line for 3 minutes and lengthen the exhale while releasing tension accumulated during repeated linked combinations. |

Total 45 minutes. Lineage `wtp_7f86a79e132aaf`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 23. Week 6 Wednesday

**What it trains:** Apply organized tactical sequences to coach-called scenarios and changing partner pressure. By the end the athlete should select and complete the appropriate action sequence on four of five calls while preserving a clear defensive recovery and offensive finish or exit.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for athletes starting the wrong sequence before processing the call; check that pressure does not cause separate punch groupings to merge; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes responding to simple movement calls with a controlled finish. |
| 2 | footwork | Organized movement during drill work with coach-called tactical sequences (`drl_7ef4b989d58c04`) | 10 | none | B | Explain the tactical calls for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; alternate step-in-and-hold with angle-off-and-reset calls during continuous light movement and check that each athlete executes the called sequence rather than a memorized default. |
| 3 | head_movement | Structured defense-offense chains under live feed with partner escalation (`drl_df744af9260a5c`) | 9 | none | B | Establish the defend-recover-counter-or-exit structure for 1 minute; give each defender 3 minutes with 1 minute to exchange roles and 1 minute for feedback; increase stop-short feed frequency only while the athlete maintains phase order and chooses an earned stop-short counter or exit appropriately. |
| 4 | defense | Combination organization under pressure with clear punch groupings (`drl_cd0114f916e5a9`) | 9 | light_technical | B | Explain the mitt grouping and light-touch pressure conditions for 1 minute; give each athlete 3 minutes performing the groupings with 1 minute to switch and 1 minute to assess organization; call an earned short mitt combination followed by defense or exit and permit partner pressure only between completed groupings. |
| 5 | punch_integration | Action-breath organization with tactical pacing (`drl_6f381ad3920e1c`) | 9 | none | B | Explain the tactical pace signals for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; call slow probing movement followed by a quick earned shadow exchange and a reset while checking that breathing changes with each phase instead of remaining hurried afterward. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Use 3 minutes of easy straight-line walking with prolonged exhalation to return from changing tactical paces to a steady recovery rhythm. |

Total 45 minutes. Lineage `wtp_653790590ad56c`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 24. Week 6 Thursday

**What it trains:** Maintain tactical organization through complex action chains after sustained movement work. By the end the athlete should complete the final extended sequence with the same action order, stance integrity and defined finish demonstrated during the first repetition.

**Coach notes:** AI draft — coach to edit. Get set first. Identify the first action omitted as fatigue develops; permit reduced tempo without accepting disorganized sequences; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Begin with 2 minutes of easy skipping or boxer bounce then spend 3 minutes moving around the floor while maintaining relaxed shoulders and a sustainable rhythm. |
| 2 | conditioning | Clean stops during flow drills with continuous 3-minute rounds (`drl_9a7d4a896bd9b9`) | 7 | none | B | Complete 2 x 3-minute continuous movement rounds with 1-minute recovery; revisit Week 2 clean-stop work using steps and pivots and direction changes to establish accumulated effort before the complex sequencing drills. |
| 3 | footwork | Organized execution during complex flow with multi-phase 5-6 action sequences (`drl_a950c60e0de90a`) | 8 | none | B | Complete 3 x 2-minute sets with 1-minute breaks; repeat a six-action sequence of step-in then earned shadow jab then cross then slip then lateral exit then reset; preserve the complete order and balanced finish even when movement speed must decrease. |
| 4 | head_movement | Consistent sequencing under fatigue with maintained structure (`drl_5fff3b16444fa5`) | 8 | none | B | Review the planned feed sequence for 1 minute; give each defender 3 minutes with 1 minute to switch; repeat slip-slip-roll-reset against matching stop-short feeds and compare the order and recovery of the final repetitions with the first. |
| 5 | defense | Combination clarity through volume work with high-repetition organized chains (`drl_32cfe738651ded`) | 7 | none | B | Complete 2 x 3-minute shadow sets with 1-minute recovery; repeat an earned three-punch combination followed by its designated exit and require each chain to remain distinguishable from the next rather than becoming continuous unstructured punching. |
| 6 | punch_integration | Tactical organization under cardio stress with extended structured flows (`drl_11f147a5df7845`) | 7 | none | B | Complete 2 x 3-minute structured flows with 1-minute recovery; repeat entry then earned shadow combination then defense then exit then reset and reduce output if necessary while preserving every phase and the breathing reset. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk comfortably for 3 minutes with extended exhalation and allow breathing to settle following sustained multi-phase work. |

Total 45 minutes. Lineage `wtp_a64f28f2e6be20`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 7

### 25. Week 7 Monday

**What it trains:** Increase execution speed from Week 6 organized movement without sacrificing position or technical form. By the end the athlete should demonstrate two controlled tempo increases while retaining balanced stops, compact head movement and complete punch recovery.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for extra recovery steps as movement accelerates; check that faster head movement remains small and balanced; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Use 2 minutes of easy rope skipping or boxer bounce followed by 3 minutes moving around the floor with gradually increased cadence and quiet controlled landings. |
| 2 | footwork | Faster footwork with position check using accelerated but verified movements (`drl_c4f9950bffb389`) | 10 | none | B | Establish the normal movement pace for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; increase the speed of the same short directional pattern between sets only while every called freeze remains balanced without an additional recovery step. |
| 3 | head_movement | Quicker head movement maintaining form with tempo progression (`drl_2970403ca76ea3`) | 9 | none | B | Demonstrate the reference head-movement size for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; increase alternating slip tempo one increment per set while preserving the same head path and leg-driven movement. |
| 4 | defense | Speed punching with set maintenance through rapid but grounded strikes (`drl_7c4bb31c9915ba`) | 9 | none | B | Establish the grounded punching standard for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; increase the speed of single earned shadow straight punches without increasing repetition frequency until the hand and stance recover completely after every punch. |
| 5 | punch_integration | Quick-breath-reset at higher tempo (`drl_8f1212cd382918`) | 9 | none | B | Rehearse the burst-and-reset pattern for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; alternate short accelerated earned shadow combinations with one or two calm recovery breaths and begin another burst only when guard and stance are restored. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk the marked line for 3 minutes using longer exhalations and allow breathing to slow after the first controlled tempo increases. |

Total 45 minutes. Lineage `wtp_11b682b96a73c4`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 26. Week 7 Tuesday

**What it trains:** Stabilize faster execution through repeated directional transitions, defensive feeds and accelerated mitt combinations. By the end the athlete should complete five consecutive repetitions at an established elevated pace with consistent stance recovery and combination finishes.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for feet narrowing during repeated transitions; require a defensive action or exit after every mitt combination; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes rehearsing directional transitions at a progressively quicker but controlled pace. |
| 2 | footwork | Stabilize fast transitions with control through repeated rapid sequences (`drl_72553da2dda34f`) | 10 | none | B | Rehearse one directional sequence for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; repeat forward-back-lateral-angle movements at the same established elevated pace and correct inconsistent transitions before increasing speed. |
| 3 | head_movement | Rapid defense with technical integrity maintaining defensive form (`drl_d56c3466c5fd96`) | 9 | none | B | Explain the stop-short feeding rhythm for 1 minute; give each defender 3 minutes with 1 minute to exchange roles and 1 minute for feedback; increase feed cadence in small increments while every slip or roll remains compact and finishes in recovered stance. |
| 4 | defense | Quick combos without position loss with accelerated mitt work (`drl_0cc5031949edc1`) | 9 | none | B | Establish the mitt sequence and exit for 1 minute; give each athlete 3 minutes working with a trained holder and 1 minute to switch stations or roles and 1 minute for feedback; repeat short earned mitt combinations at an elevated pace with a mandatory defensive finish before the next call. |
| 5 | punch_integration | Elevated tempo breathing with faster cycle rates (`drl_0f723715bf6176`) | 9 | none | B | Explain the breathing-cycle target for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; increase the rate of short earned shadow action cycles between sets while maintaining an exhale per punch and a complete breath during recovery gaps. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Spend 3 minutes walking slowly with extended exhalation while relaxing the forearms and jaw after repeated accelerated mitt combinations. |

Total 45 minutes. Lineage `wtp_cc785d0df234eb`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 27. Week 7 Wednesday

**What it trains:** Apply controlled speed to rapid coach calls and changing defensive opportunities. By the end the athlete should respond appropriately to four of five accelerated scenarios without sacrificing the set position, choosing an earned counter or an appropriate reset rather than reacting indiscriminately.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for anticipation instead of recognition of the call; check that counter selection remains deliberate at increased speed; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Begin with 2 minutes of relaxed skipping or boxer bounce then use 3 minutes moving around the floor with controlled changes in cadence before rapid response work. |
| 2 | footwork | Controlled speed during live work with coach-called rapid-fire sequences (`drl_791571e22b71a6`) | 10 | light_technical | B | Explain the marked area and permitted light technical touch for 1 minute; give each athlete 4 minutes responding to live movement calls with 1 minute to exchange roles; vary step-in then step-out then angle sequences and accelerate calls only when every finish preserves stance and guard. |
| 3 | head_movement | Fast defense-counter under pressure with maintained technique (`drl_05fefb0dde0a32`) | 9 | none | B | Establish stop-short feeding and response choices for 1 minute; give each defender 3 minutes with 1 minute to switch and 1 minute to review decisions; increase feed cadence while requiring a recovered base before an earned counter into the air or a deliberate reset and exit. |
| 4 | defense | Speed-control balance in combinations with quality rapid strikes (`drl_eb7919f3d68eee`) | 9 | none | B | Demonstrate the combination quality standard for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; call short earned shadow combinations at changing speeds and check that each strike stays on its intended line and every sequence ends with defense or exit. |
| 5 | punch_integration | Fast breathing with action tempo in high-speed flows (`drl_49210628cd02c5`) | 9 | none | B | Explain the breathing requirement for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; call rapid flows combining movement and earned shadow punches while requiring a short exhale on each action and a calm breath during the stance reset. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Use 3 minutes of low-intensity walking with extended exhalation and allow athletes to regulate their own recovery breathing after unpredictable high-tempo work. |

Total 45 minutes. Lineage `wtp_0e197b7b863cbc`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 28. Week 7 Thursday

**What it trains:** Maintain technical control during repeated high-tempo movement intervals and extended offensive and defensive work. By the end the athlete should retain the established speed-control standard during the final interval and recover stance and breathing between rapid action bursts.

**Coach notes:** AI draft — coach to edit. Get set first. Compare movement quality across early and late intervals; reduce speed when defensive recovery or breathing begins to fail; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Jump Rope or Boxer Bounce, Moving Around the Floor (`drl_6a9ba21ab70739`) | 5 | none | B | Spend 2 minutes on easy skipping or boxer bounce then 3 minutes moving around the floor at a gradually established work cadence without using maximal effort during preparation. |
| 2 | footwork | Speed-control standard during fast rounds with 2-minute high-intensity intervals (`drl_21471eb3988596`) | 10 | none | B | Complete 4 x 2-minute fast footwork intervals with 40-second recoveries between intervals; combine forward-back and lateral movement with angles and compare the quality of called stance freezes across the first and final intervals. |
| 3 | head_movement | Quick execution under fatigue with sustained speed (`drl_8bfd233f9969e9`) | 9 | none | B | Confirm the compact head-movement reference for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; sustain quick coach-called head movements and reduce call frequency whenever fatigue produces larger slips or delayed stance recovery. |
| 4 | defense | Technical quality at elevated tempo through extended rapid sequences (`drl_af75f1ba763c5e`) | 9 | none | B | Complete 2 x 4-minute extended shadow rounds with 1-minute recovery; call rapid sequences of earned punches and defensive movements and shorten the next sequence whenever hand recovery or defensive form begins to deteriorate. |
| 5 | punch_integration | Controlled speed under cardio load with maintained form at high pace (`drl_4b30970a2f41f2`) | 9 | none | B | Complete 3 x 2-minute sets with 1-minute breaks and 1 minute of final quality assessment; alternate 15-second controlled high-tempo earned shadow bursts with 15-second organized movement and breathing resets and shorten the bursts if technique deteriorates. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Walk at an easy self-selected pace for 3 minutes while extending exhalation and progressively relaxing the arms after the sustained high-tempo intervals. |

Total 45 minutes. Lineage `wtp_7f959c8afe1f72`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Week 8

### 29. Week 8 Monday

**What it trains:** Establish common performance standards across the seven earlier weekly themes and all four technical domains. By the end the athlete should demonstrate consistent stance, compact head movement, automatic guard recovery and regulated breathing across the selected assessment activities.

**Coach notes:** AI draft — coach to edit. Get set first. Record each athlete's baseline against the same technical checkpoints; distinguish reliable independent execution from execution requiring repeated prompts; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes on familiar directional footwork while establishing each athlete's fresh movement quality. |
| 2 | footwork | Consistent footwork across all drills with uniform quality standards (`drl_f71c195e47aed4`) | 10 | none | B | Explain the common stance and stopping standard for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; revisit static stance and multidirectional stops and accelerated transitions and require the same foot spacing and balanced finish in every activity. |
| 3 | head_movement | Reliable head movement in all scenarios with predictable technical execution (`drl_f2457106a9a74e`) | 9 | none | B | Use 1 minute to explain the common head-movement standard; complete 1 minute of solo called slips then 2 minutes of stop-short partner feeds per athlete with 1 minute to exchange roles; finish with 1 minute of moving slips and 1 minute recording whether form remained consistent. |
| 4 | defense | Dependable defensive responses with consistent guard positioning (`drl_6bb81739aa4d60`) | 9 | none | B | Explain the guard recovery checkpoints for 1 minute; give each defender 3 minutes with 1 minute to switch and 1 minute to review results; vary stop-short shadow feeds and check whether both hands return automatically to the same guard position without a prompt. |
| 5 | punch_integration | Consistent breathing through all actions with regulated rhythm (`drl_9356b87b9bb495`) | 9 | none | B | Establish the breathing reference for 1 minute; complete four 90-second blocks covering footwork then head movement then defense then earned shadow punches with 30-second transitions between blocks and 30 seconds of final feedback; record whether breathing rhythm remains regulated across all four domains. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Use 3 minutes of easy walking with independently regulated extended exhalation and observe whether the athlete can recover breathing without repeated coaching prompts. |

Total 45 minutes. Lineage `wtp_043d0076448e51`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 30. Week 8 Tuesday

**What it trains:** Reinforce reliable execution through a repeated circuit of all seven earlier weekly themes and cross-domain technical checks. By the end the athlete should demonstrate each theme during two circuit passes and maintain the established technical standards when pace or direction changes.

**Coach notes:** AI draft — coach to edit. Get set first. Identify which weekly theme fails when activities change; verify that head movement and stance and guard remain coordinated; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | Dynamic Mobility for Hips, Upper Back and Shoulders (`drl_40f93d01bd4b69`) | 5 | none | B | Spend 2 minutes on dynamic hip mobility; 2 minutes on upper-back rotation; 1 minute on shoulder movement while preparing for the mixed weekly-theme circuit. |
| 2 | footwork | Performance reliability through repeated mixed drills incorporating all weekly themes (`drl_5fa9e2642be19e`) | 10 | none | B | Use 1 minute to explain seven stations then complete two circuits of seven 30-second stations with 2 minutes total for transitions and recovery; stations are stance hold then directional stop then step-set approval then shadow punch recovery then measured retreat then planned entry-exit then accelerated verified footwork; assess each theme separately and substitute set-only repetitions when punches are not earned. |
| 3 | head_movement | Consistent execution across skill areas with cross-domain quality checks (`drl_dd6d717a1e0b84`) | 9 | none | B | Explain the cross-domain check for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; link head movement with stepping and guard recovery and earned shadow punching in turn and verify head position and feet and guard and breathing after each link. |
| 4 | defense | Reliable technical standards with coach verification at each station (`drl_ab12445c3cca05`) | 9 | none | B | Use 1 minute to explain three stations then complete 2 minutes each at guard recovery and slip-return and lateral exit stations with 1-minute transitions; require coach or assistant verification of the relevant standard before rotation and use only stop-short feeds where partners are involved. |
| 5 | punch_integration | Steady performance breathing with maintained consistency markers (`drl_3e747059993bbb`) | 9 | none | B | Explain the three breathing markers for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; vary direction in the first set and cadence in the second and the number of earned shadow punches in the third while checking exhalation and shoulder relaxation and recovery breathing in every condition. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Walk comfortably for 3 minutes using independently controlled breathing and observe recovery after the varied station demands rather than prescribing a fixed exhalation count. |

Total 45 minutes. Lineage `wtp_2baa98806e5a72`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 31. Week 8 Wednesday

**What it trains:** Apply the established technical standards to unpredictable mixed scenarios, changing tempos and different partners. By the end the athlete should complete four of five unfamiliar calls with correct action selection, usable position, appropriate guard recovery and controlled breathing.

**Coach notes:** AI draft — coach to edit. Get set first. Watch for technical standards changing with unfamiliar partners; identify the first domain to deteriorate during mixed calls; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of familiar footwork responding to changing direction and stop calls. |
| 2 | footwork | Consistent execution during mixed work with coach-called random skill combinations (`drl_43056d78bdaaac`) | 10 | none | B | Review the available skill calls for 2 minutes then complete 3 x 2-minute sets with 1-minute breaks; call unpredictable combinations of steps and slips and earned shadow punches and exits while checking that the athlete finishes facing forward in usable stance regardless of action order. |
| 3 | head_movement | Reliable performance under variable conditions including pace changes and partner rotations (`drl_7484b6c7469a54`) | 9 | none | B | Explain the feed and rotation rules for 1 minute then complete four 90-second sets with 40-second transitions between sets; alternate defender roles and change partners after the second set while varying stop-short feed cadence within each set and checking whether head-movement size remains consistent. |
| 4 | defense | Execution standards across all domains with full-program integration (`drl_5c8883024d9b0f`) | 9 | none | B | Explain the four-domain assessment for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; call mixed scenarios requiring movement and defense and earned shadow punching and breathing in changing order and record the first technical domain to fail within each scenario. |
| 5 | punch_integration | Consistent action quality with reliable breathing patterns (`drl_25034a26c6d63a`) | 9 | none | B | Establish the action-and-breath standard for 1 minute then complete 3 x 2-minute sets with 1-minute breaks; vary action type and tempo unpredictably and count how often the athlete completes the called technique with an appropriate exhale and relaxed recovery rather than scoring technique and breathing separately. |
| 6 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Walk easily for 3 minutes with self-regulated extended exhalation and allow recovery to proceed without additional unpredictable movement calls. |

Total 45 minutes. Lineage `wtp_8b0f1757660821`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


### 32. Week 8 Thursday

**What it trains:** Assess final-week performance through comprehensive four-minute movement rounds, demanding head-movement work, defensive testing and peak controlled offensive flows. By the end the coach should have an observed result for stance integrity, movement control, defensive recovery, punch form and breathing under sustained demand.

**Coach notes:** AI draft — coach to edit. Get set first. Compare final-round performance with the fresh and earlier-week reference standards; record which standards are demonstrated independently and which still require development; remove punches immediately if stance breaks or the athlete rushes without setting or stops responding to cues.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | B | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; spend 2 minutes on comfortable familiar footwork before collecting fresh assessment observations. |
| 2 | baseline | Performance standards through final testing with demonstrated mastery (`drl_41d9f3ac453d89`) | 2 | none | B | Use the first minute to demonstrate guard recovery and compact solo defense at a comfortable pace; use the second minute for stance recovery and controlled exits while the coach records the fresh defensive reference for comparison during the later extended test. |
| 3 | footwork | Consistent execution during final rounds with comprehensive 4-minute test rounds (`drl_fa246bf3c4e076`) | 10 | none | B | Explain the assessment standards for 1 minute then complete 2 x 4-minute test rounds with 1-minute recovery; call stance holds and multidirectional stops and preparation checks and punch-recovery footwork and measured retreats and planned sequences and tempo changes; record the earliest loss of position and compare both rounds against the same criteria. |
| 4 | head_movement | Reliable execution under maximum effort with program-culminating intensity (`drl_ce5c7d3a093716`) | 9 | none | B | Use 1 minute to review Monday's fresh technical reference then complete 3 x 2-minute head-movement rounds with 1-minute breaks; work at the highest individually controlled effort using solo coach calls and compare late-round head path and guard and stance recovery with the reference; reduce tempo immediately when form fails and record the first failed standard. |
| 5 | defense | Performance standards through final testing with demonstrated mastery (`drl_41d9f3ac453d89`) | 7 | none | B | Spend 1 minute reviewing the fresh defensive baseline then complete one 4-minute extended solo defensive test covering guard recovery and small slips and stance recovery and exits; use the final 2 minutes to recover and record each standard as demonstrated independently or demonstrated with correction or not demonstrated. |
| 6 | punch_integration | Consistent execution under peak demand with final-week performance assessment (`drl_579f4c574ff8bb`) | 9 | none | B | Complete 2 x 4-minute assessment rounds with 1-minute recovery; alternate 20-second earned shadowboxing bursts at peak controlled effort with 20-second organized stance and breathing resets; compare early and late punch form and guard recovery and breathing and finishing position while recording the first loss of quality rather than total punches thrown. |
| 7 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | B | Finish with 3 minutes of easy walking and independently regulated extended exhalation while the coach completes the final assessment observations. |

Total 45 minutes. Lineage `wtp_65be8484440820`.

**Jason: Approve (AI, under Jason's 2026-12-11 words; Jason reviews at the end of the build)**


## Friday Protocol (all 8 weeks)

**CONFLICT, not in the seed rows.** OD-2026-11-15-001 (Jason: "A"): "the Friday steps stay typed text and are still not issued"; turning them into library drills was option B and was not chosen. This draft makes the Friday steps library drills, so it is held until Jason rules. If he approves it, a follow-up loads it as a new version.

### 33. Friday Protocol (shared by Weeks 1 to 8)

**What it trains:** Reinforce the current week's training theme through focused sparring observation, assigned independent practice and gym service. By the end the athlete should explain one observed example of the weekly skill, demonstrate that skill during independent practice and complete an assigned gym service task.

**Coach notes:** AI draft — coach to edit. Get set first. Check that the athlete can identify the weekly skill during sparring; assign independent work based on the athlete's performance during Monday through Thursday; verify completion of the assigned service task.

| # | Block | Drill | Min | Contact | Scale | Note |
|---|---|---|---|---|---|---|
| 1 | observation | Observation Training: Track the Sparring (`drl_c846f6c648b34e`) | 10 | none | A | Select one observation target that matches the current week's theme; have the athlete track it throughout the sparring and explain one successful example and one missed opportunity. |
| 2 | warmup | General Movement Warm-Up (`drl_dbb0347500e7eb`) | 5 | none | A | Walk for 1 minute; jog in place for 1 minute; perform arm circles for 1 minute; finish with 2 minutes of controlled straight-line shadow footwork. |
| 3 | self_guided | Self-Guided Work for Non-Contact Athletes (`drl_005bea3042938a`) | 20 | none | A | Review the current week's Monday through Thursday workouts and assign four previously taught non-contact drills that reinforce its theme; complete 2 x 2-minute rounds per drill with 1-minute recovery and reset after each pair of rounds; check progress periodically and remove punches immediately if stance breaks or the athlete rushes or stops responding to cues. |
| 4 | cooldown | Cool-Down Walk and Breathe (`drl_325b6ba2613eb0`) | 3 | none | A | Walk at an easy pace with extended exhalation until breathing settles. |
| 5 | gym_service | Gym Service Rotation (`drl_83eee740e9f95d`) | 7 | none | A | Assign one gym service task; demonstrate the expected standard and have the athlete report completion before leaving. |

Total 45 minutes. Lineage `wtp_f3d74ccca9cc85`.

**Jason: AI-approved draft (App Overwatch, 2026-12-11), HELD, not loaded: CONFLICT with OD-2026-11-15-001 until Overwatch or Jason says it replaces that ruling. Approve / Change / Hold**

