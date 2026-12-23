# SHADOW screen U5: "Did it work" results (design only)

**Status: DESIGN. No code, no number ratified, nothing in force.** Screen U5 of the SHADOW hand-off of 2026-12-20 (build items 6, 14 and 17; ruling C, OD-2026-12-20-001; D4(a), OD-2026-12-20-004; D26). The hand-off says the screen need is inferred from those items and no screen spec existed; this is that spec. An AI design call under OD-2026-12-20-003 and OD-2026-12-20-008, to be checked by both review lanes and listed for Jason's end-of-build review.

"Did it work" is the queue's name for the screen. It is **not** used as on-screen wording, because nothing the app can show says an intervention worked.

Claim labels: OBSERVED (read on origin/main `8f825f033`, 2026-12-23), DRAFT (read from draft PR #2983 at head `ee38f0b29`, not merged, may change), INFERRED, UNVERIFIED.

## 1. What exists today (OBSERVED)

- `apps/web/src/server/pilot/gapOutcome.ts` (`assessGapOutcome`) is pure. Nothing under `apps/web/app` or `apps/web/src` calls it: no query, route, storage or screen. On main its outcome is always `unassessed`.
- **No lesson view and no knowledge-ladder view exists.** `evaluateValidatedAthleteLesson` (`patterns/lessons.ts:369`) is exported but has no caller outside the patterns module. The knowledge ladder has a migration and its database test, and no route or screen. `app/admin/learning-policies/page.tsx:75-77` describes the lesson bar's labels; it shows no athlete result. (Searched `apps/web/src` and `apps/web/app` by name; not proof that no other path does.)
- The bar in DRAFT #2983 covers only Rule 7 (`load_up_wellness_down`) gaps, on check-in energy (1-5, higher is better), exactly 5 readings before delivery and 5 after (OD-2026-12-23-001, in that PR). It is in force only after an organization admin ratifies it in the app, and no route stores that ratification yet.
- At 5 and 5 the check misses most real improvements: at 0.96, about 92% of simulated one-standard-deviation improvements are not detected (both D2 reviews; 1 SD power about 7.9%). The reviews are outside the repo.

## 2. Who sees it

**Staff only: coach and organization admin.** Athletes, guardians, volunteers, the platform owner and the board do not.

- Ruling: validated lessons and patterns about an athlete are staff only (OD-2026-10-17-022 item 2). No ruling found in `OWNER_DECISIONS.md` gives a family a gap outcome, and `gapOutcome.ts` states that nothing in it is read by a family.
- The page admits `coach` and `admin` (`app/coach/progression-intelligence/page.tsx:1203`; the client session calls an organization admin `admin`).
- **The data must not travel on an existing gap route.** `GET /api/pilot/progression/gaps` (`route.ts:20`) and `GET /api/pilot/progression/gap-justification` (`route.ts:29`) both admit `athlete` and `parent`. The build adds a separate staff-only route (section 7).
- A coach sees it only for an athlete they can already open (`assertActorCanAccessAthlete`), which also refuses the platform owner.

## 3. Where it sits

On `/coach/progression-intelligence`, inside each gap's card in "Progression Gaps" (`page.tsx:1622`), after the "Why?" panel (`:1680`) and before the two `RabbitHole` notes (`:1716`).

- Shown only for a gap a rule filed. A gap a coach filed by observation (`NOT_A_RULE_GAP`) shows nothing: there was never anything to compare.
- One summary line is always visible on a rule gap. A button, **"Show the readings check"** / **"Hide the readings check"**, opens the detail.
- It never changes the gap's status, the "Mark done" / "Defer" / "Reopen" controls, the order of the gaps, or any count. No page-level tally of results ("3 of 5 improved") is shown: with this much missed, a tally would read as a success rate.

Heading in the card (all states): **"Readings before and after"**

## 4. States and exact copy

The server gives `outcome` and `reasons` (DRAFT). `{m}` is the measure in words ("Energy"). `{b}` and `{a}` are the number of before and after readings.

### 4.1 `improvement_supported`

> **Summary:** Energy check-ins were higher after. Both checks show it.
>
> **Detail:** This compares 5 check-ins before delivery with 5 after. It does not show what caused the change, or that it will last.

### 4.2 `no_improvement_shown`

This one outcome covers two cases. Choose by the reasons.

Neither check shows improvement:

> **Summary:** No improvement shown by these readings.
>
> **Detail:** With 5 check-ins before and 5 after, this check misses most real improvements. This result does not show that the athlete got worse, and it is not a finding against the drill.

`SCD_TESTS_DISAGREE` (one check shows improvement, the other does not):

> **Summary:** No improvement claimed. The two checks disagree.
>
> **Detail:** One check shows higher readings afterwards and the other does not, so the app claims nothing. With this few check-ins, most real improvements are not shown. This result does not show that the athlete got worse.

Note for the builder: in the code a disagreement is **not** an abstention. Ruling C runs, claims no effect, and the outcome is `no_improvement_shown` with `SCD_TESTS_DISAGREE` (DRAFT; `assessRulingC`, `singleCase.ts:605`).

### 4.3 `unassessed` (nothing judged)

Every summary starts "Not assessed." so it cannot be read as a poor result. When more than one reason is present, the first matching row wins. `STRADDLING_POINT_EXCLUDED` is never the summary; it adds its note (below).

| Reason code | Summary | Detail |
| --- | --- | --- |
| `TOO_FEW_BASELINE_POINTS`, `TOO_FEW_AFTER_POINTS` | Not assessed. Not enough check-ins yet. | Needs 5 before and 5 after. So far: {b} before, {a} after. |
| `RULING_C_ABSTAINED` with `SCD_BASELINE_UNSTABLE` or `CDC_BASELINE_ALREADY_IMPROVING` | Not assessed. The earlier readings were already moving. | When the readings before delivery are already on the move, a later change cannot be told apart from it. |
| `RULING_C_ABSTAINED`, any other (`SCD_PHASE_TOO_SHORT`, `CDC_TOO_FEW_POINTS`, or none) | Not assessed. The checks could not judge these readings. | Nothing is claimed either way. |
| `NO_RATIFIED_V2_BAR` | Not assessed. The standard for judging this is not switched on. | An organization admin has to approve it first. The readings are collected either way. |
| `V2_BAR_REFUSED` | Not assessed. The approved standard does not apply here. | Nothing is claimed either way. |
| `NOT_DELIVERED` | Not assessed. No delivery is recorded yet. | The comparison starts from the day the work was actually done. |
| `DELIVERY_BEFORE_EVALUATION` | Not assessed. The work is dated before the gap was checked. | Before and after cannot be separated. |
| `EVALUATION_DAY_UNKNOWN` | Not assessed. The day this gap was checked was not kept. | This applies to older gaps. |
| `UNREADABLE_DATA`, `DUPLICATE_DAY` | Not assessed. Some check-ins could not be read cleanly. | A reading has a day or value that cannot be used, or one day has two. Nothing was picked between them. |
| `NO_SUPPORTED_BASELINE_VARIANT`, `TARGET_MEASURE_NOT_IN_TRIGGER`, `EVENT_TRIGGERED`, `NO_REPEATED_MEASURE`, `NO_FIXED_DIRECTION` | Not assessed. This kind of gap is not covered. | Only "Load up, wellness down" gaps that were raised on energy can be checked today. |

Note added under any state when `STRADDLING_POINT_EXCLUDED` is present: "A check-in from the delivery day is left out."

### 4.4 Loading, unreadable, unknown

- Loading: "Reading..."
- The request failed: "The before and after readings could not be read." with `role="status"`. It never shows a state from an earlier athlete or an earlier read.
- An outcome or reason code the screen does not know: "Not assessed." and nothing else. Never fall back to a result.

### 4.5 Words the copy never uses

"worked", "didn't work", "failed", "regressed", "declined", "no effect", "ineffective", "proved", "caused". No state says the athlete got worse. The build pins this with a test over every string in this section.

## 5. Showing both checks

Shown in the detail for 4.1 and 4.2, and for `RULING_C_ABSTAINED`. In every other state the checks did not run: show "Neither check was run." and no numbers.

Each check is one line: a plain name, its answer in words, one number.

| | Name on screen | Its number |
| --- | --- | --- |
| Mann-Whitney + NAP (`rulingC.singleCase`) | **Check 1: reading against reading** | "{improvedPairs} of 25 before/after pairs favor the after reading (ties count half). Needs at least {needed}." |
| Conservative dual criterion (`rulingC.dualCriterion`) | **Check 2: against the earlier pattern** | "{pointsBeyondBothLines} of 5 after readings are above where the earlier pattern pointed." When immediacy is false, add: "No step up straight away." |

Answer words, the same for both:

- "Shows improvement" (`effect_supported`; `effect`)
- "Does not show improvement" (`no_effect_detected`; `no_effect`)
- "Could not judge: earlier readings already moving" (`baseline_unstable`; `baseline_already_improving`)
- "Could not judge: too few readings" (`insufficient_evidence`; `too_few_points`)

A check that could not judge shows no number. Under the two lines, the readings themselves: "Before: 2, 3, 2, 3, 2" and "After: 4, 4, 3, 4, 4", oldest first.

Not shown on screen: NAP, U, tau, p-values, trend lines, reason codes, policy version strings. `{needed}` comes from the ratified bar through the server; the screen holds no threshold.

Ruling C rules that both must agree, so the screen never offers either check alone as a result, and puts no control next to them to accept or override.

## 6. Lesson and ladder views

- **Today nothing shows, and U5 builds no new lesson or ladder screen.** There is no such view to add to (section 1).
- Lessons abstain until a lesson bar is in force. The gap bar must never be applied to a lesson: #2983 gives each path its own scoped policy (DRAFT), and OD-2026-12-20-004 D4(a) shares the test, not the behaviour-specific transfer and retention rules.
- When a lesson or ladder view is built, until then it shows: "Lessons are not being judged yet. No standard for them is switched on." and none of `improved_after`, `likely_worked` or `worked_replicated`. Their on-screen wording is that later design's job, and must follow section 4.5.
- A gap result from this screen is never copied onto a lesson or a ladder rung.

## 7. What the server must supply (the item 17 caller)

A new staff-only read, `GET /api/pilot/progression/gap-outcomes?athlete_id=...`:

- `requireRole(principal, ['coach', 'admin', 'organization_admin'])`, then `assertActorCanAccessAthlete`; organization from the session.
- Computed on read from stored rows. Nothing new is stored.
- One item per rule-filed gap of that athlete, calling `assessGapOutcome(input, ratifiedBar)`:

| Input | Source | State |
| --- | --- | --- |
| `gapId`, `detectedFrom`, `detectionData` | `getAthleteGapDetectionSources` (`progression.ts:924`) | exists |
| `evaluationDay` | the day the rule was evaluated on the confirmed evidence | **gap.** No such field was found in `detection_data`. #2975 (merged 2026-12-23) re-derives evidence at confirm, so for gaps confirmed after it is deployed the confirm gym day is that day; earlier gaps pass `null`. Storing the day at confirm is safer than a cut-off date. Never the newest reading's day. |
| `deliveredDay` | the gym day the intervention was actually delivered | **gap.** No rule in code says what counts (question 1). Until one does, pass `null`: the screen reads "No delivery is recorded yet." |
| `readings` | the athlete's check-in energy, one per gym day | exists (check-ins); the query is the builder's |
| `ratifiedBar` | the organization's stored ratification | **gap.** #2983 adds the approved set; no route stores a ratification. Until then pass `null`. |

Response item: `gap_id`, `outcome`, `reasons`, `measure`, `baseline`, `after` (values, oldest first), `checks` (null unless ruling C ran; else each check's verdict, `improvedPairs`, `totalPairs`, `needed`, `pointsBeyondBothLines`, `afterPoints`, `immediacy`). `needed` is the bar's `minimumNonoverlap` times `totalPairs`, rounded up to the next half pair, computed on the server. No account ids, names or policy internals.

Build order: #2983 merges first (the outcome words and `checks` depend on it). The screen can ship before ratification and delivery exist: every item is then "Not assessed" with its true reason.

## 8. Accessibility (the app's existing conventions)

- **Tap floor 55px** (`--tap`, `design-system/foundation/ppbf-foundation.css:64`). This page has no kiosk layout today, so the new button uses `btn btn--ghost btn--kiosk`. Converting the whole page is out of scope.
- **Text at least 19.1px** (`--t-md`, the kiosk minimum in the same file) for every new string, including the readings lines.
- **Contrast:** `--bone-100` to `--bone-300` on the card's `mat-leather`, as the card does now; no dimmer ink for any result. INFERRED to pass as the existing card does; not measured here.
- **No colour-only meaning.** Every state is words. No green, red or amber, and no `badge--cleared` / `badge--restricted`: those are safety marks on this app. No tick or cross icons.
- The button carries `aria-expanded` as "Why?" does (`page.tsx:1636`) and an `aria-label` naming the gap, so several cards are told apart. The heading is an `h3` under the section's `h2`. Readings are text, not a chart.
- On an athlete switch the panels close and nothing from the previous athlete stays on screen, as the page does for other reads.

## 9. Test plan for the build PR

1. Each row of section 4 from a fixture response, with its exact copy; an unknown code falls back to "Not assessed."
2. No string in any state contains a word from 4.5.
3. `athlete` and `parent` are refused by the new route, and the existing gap routes' family responses are unchanged.
4. Disagreement renders 4.2's second copy with both answers; an abstention never renders as `no_improvement_shown`.
5. The button meets the tap floor and reports `aria-expanded`.

## 10. Open choices

Neither goes to Jason: OD-2026-12-11-005, OD-2026-12-20-003 and OD-2026-12-20-008 leave design and SHADOW algorithm decisions to two AI reviewers. Both are for the reviewers of this design. Nothing here loosens minors' safety or privacy.

**1. What counts as "delivered" for a gap's intervention?** It sets where "before" ends.

- **A (recommended):** the gym day of the first drill completion a coach has verified, on an assignment linked to that gap (`verification_status`, `progression.ts:207`).
- B: the first logged completion that is not disputed, verified or not.
- C: no delivery until a coach records a "delivered on" day on the gap (a new control and storage).
- Not offered: the day the drill was assigned. The reconciled D8 anchors on actual delivery.

Plain English: the app has to know when the athlete actually started the work before it can compare check-ins. A trusts only what a coach has checked, so some gaps will wait longer. B fills sooner on the athlete's own say-so. C is the most exact and the most work for coaches. Under A or B, a gap a coach handles without a drill stays "Not assessed".

**2. Where does a rule gap that can never be checked show?**

- **A (recommended):** one "Not assessed. This kind of gap is not covered." line on every rule-filed gap.
- B: show the section only on "Load up, wellness down" gaps.

Plain English: A tells coaches why most gaps have no answer; B is quieter but leaves them guessing whether something is missing.
