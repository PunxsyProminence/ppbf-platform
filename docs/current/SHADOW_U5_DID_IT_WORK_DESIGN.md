# SHADOW screen U5: "Did it work" results (design only)

**Status: DESIGN. No code, no number ratified, nothing in force.** Screen U5 of the SHADOW hand-off of 2026-12-20 (build items 6, 14 and 17; ruling C, OD-2026-12-20-001; D4(a), OD-2026-12-20-004; D26). The hand-off says the screen need is inferred from those items and no screen spec existed; this is that spec. An AI design call under OD-2026-12-20-003 and OD-2026-12-20-008, to be checked by both review lanes and listed for Jason's end-of-build review.

"Did it work" is the queue's name for the screen. It is **not** used as on-screen wording, because nothing the app can show says an intervention worked.

**Decided (both AI reviewers agree).** `delivery=C`: the coach records the actual first day the work was delivered. `scope=A`: every rule-filed gap shows the section; gaps a coach filed by hand do not. Made under OD-2026-12-11-005, OD-2026-12-20-003 and OD-2026-12-20-008; not the owner's words. Provenance, on PR #2984: the ChatGPT review (comment 8007396389) picked delivery=C and scope=A; the Claude review (comment 8007383675) first picked delivery=A and, in a reconciliation round, replied "FINAL delivery=C"; App Overwatch's record of both is comment 8007415934.

Claim labels: OBSERVED (read on origin/main `8f825f033`, 2026-12-23), DRAFT (read from draft PR #2983 at head `ee38f0b29`, not merged, may change), INFERRED, UNVERIFIED.

## 1. What exists today (OBSERVED)

- `apps/web/src/server/pilot/gapOutcome.ts` (`assessGapOutcome`) is pure. Nothing under `apps/web/app` or `apps/web/src` calls it: no query, route, storage or screen. On main its outcome is always `unassessed`.
- **No lesson view and no knowledge-ladder view exists.** `evaluateValidatedAthleteLesson` (`patterns/lessons.ts:369`) is exported but has no caller outside the patterns module. The knowledge ladder has a migration and its database test, and no route or screen. `app/admin/learning-policies/page.tsx:75-77` describes the lesson bar's labels; it shows no athlete result. (Searched `apps/web/src` and `apps/web/app` by name; not proof that no other path does.)
- The bar in DRAFT #2983 covers only Rule 7 (`load_up_wellness_down`) gaps, on check-in energy (1-5, higher is better), exactly 5 readings before delivery and 5 after (OD-2026-12-23-001, in that PR). It is in force only after an organization admin ratifies it in the app, and no route stores that ratification yet.
- At 5 and 5, in the simulated conditions, about 92% of one-standard-deviation improvements were not detected at 0.96 (both D2 reviews; 1 SD power about 7.9%). The figure is for that size of change and those conditions only. The reviews are outside the repo.

## 2. Who sees it

**Staff only: coach and organization admin.** Athletes, guardians, volunteers, the platform owner and the board do not.

- Ruling: validated lessons and patterns about an athlete are staff only (OD-2026-10-17-022 item 2). No ruling found in `OWNER_DECISIONS.md` gives a family a gap outcome, and `gapOutcome.ts` states that nothing in it is read by a family.
- The page admits `coach` and `admin` (`app/coach/progression-intelligence/page.tsx:1203`; the client session calls an organization admin `admin`).
- **The data must not travel on an existing gap route.** `GET /api/pilot/progression/gaps` (`route.ts:20`) and `GET /api/pilot/progression/gap-justification` (`route.ts:29`) both admit `athlete` and `parent`. The build adds a separate staff-only route (section 7).
- A coach sees it only for an athlete they can already open (`assertActorCanAccessAthlete`), which also refuses the platform owner.

## 3. Where it sits

On `/coach/progression-intelligence`, inside each gap's card in "Progression Gaps" (`page.tsx:1622`), after the "Why?" panel (`:1680`) and before the two `RabbitHole` notes (`:1716`).

- Shown for every gap a rule filed (scope=A). A gap a coach filed by observation (`NOT_A_RULE_GAP`) shows nothing: there was never anything to compare.
- The screen cannot work out which gaps are rule gaps: `GET gaps` strips `detected_from` for staff too (`gaps/route.ts:44`). The new route returns items for rule gaps only. A card with no item shows nothing.
- The read runs when an athlete is loaded, under the page's existing stale-athlete guard, and again after a gap is confirmed or a start-day write gets a definite answer. Loading and failure show once, at the top of the "Progression Gaps" section, not per card.
- **A start-day change invalidates the result on screen.** The moment a save or clear begins, that gap's summary, checks and readings are removed and it shows "Reading...". That gap's start-day control stays disabled until the change's pending record (below) is cleared, not merely answered, so a second save cannot replace the version floor. A lost response does **not** settle it: the write may still be running, and a read made now can return the old day and the old verdict before it commits. So:
  1. With no answer, the client sends the **same** request again (same `request_id`, expected version and day) until it gets a definite answer: applied, already applied, or a version conflict (409 `START_DAY_VERSION_CONFLICT`). The verdict stays hidden. A timeout, a dropped connection or any 5xx, on the first send as on any other, is **no answer**: a gateway can time out before the server commits.
  A refusal (a 4xx that is not one of the two 409s) is also definite only when it answers the first send, **no re-send has been sent yet**, and it is one the write route returns only when nothing was applied (validation, access, ownership or eligibility). Once a re-send is out, only applied, already applied or a version conflict settle the change.
  2. Then it reads again. Only a read that started after the answer, and whose `start_day_version` for the gap is at least the acknowledged version, restores the result. A read with a lower version is discarded and the verdict stays hidden. Only the newest read of an athlete is applied.
  3. The retries and re-reads are bounded (the builder sets the bound and tests it). Past the bound, the gap shows "Couldn't confirm the change. Reload to check." and no verdict.
- **The pending change survives a reload, navigation and an athlete switch.** Before the first send, the client writes a record to `sessionStorage`. Who made the change is held only as an opaque tag: SHA-256 (SubtleCrypto) of an app-specific prefix plus `account_id` from `POST /api/pilot/auth/session`. The raw account id, which can be an email address (`saveQueue.ts:88-90`), is never stored, and neither it nor the tag is rendered or logged. There is **one record per gap**, keyed by that tag, the athlete and the gap, so a change on one gap cannot overwrite another's; every record for the athlete is resumed. It holds `request_id`, `gap_id`, expected version, the intended value (a date, or clear), the time sent and, once answered, the acknowledged version. No names, notes, readings or results. If the record cannot be written (or the tag cannot be computed), nothing is sent and the control says "This browser could not keep the change safely. Nothing was sent."
  - **No verdict is shown for an athlete until the account is known and that athlete's records have been read.**
  - On load, on coming back to the page, or on switching back to the athlete, a record with no definite answer is **resumed**: the same request is sent again (it counts as a re-send), the gap's verdict stays hidden and its start-day control stays disabled.
  - **The first send** carries the account the page confirmed when it loaded the athlete (tag and `made_by_account_id`), not a fresh ask at save time. A sign-in in another tab since then gets the 409, so one coach's typed day is never saved as another's.
  - **Before every re-send** the client asks who is signed in and compares the tag. A different account: the record is dropped and nothing is sent. No answer to that question (a timeout or an error): nothing is sent yet and the record stays. The body's `made_by_account_id` is taken from that live answer, and the server checks it again (7.3), because another tab can change the session while a send is on its way.
  - **A definite answer does not clear the record.** The client writes the acknowledged version into it: the returned `start_day_version` (from a version conflict, the current one; from a first-send refusal, the expected one). The record is cleared only when a read at or above that version **succeeds**. A reload in between reads with the same floor and sends nothing. (If that update cannot be written, the request is re-sent after a reload and answers `already_applied` or a version conflict.)
  - Otherwise the record is cleared **only** by (a) a **confirmed sign-out**: a person's or the gym tablet's idle sign-out that the server confirmed; or (b) a **different account**: a newly confirmed account whose tag differs from the record's (at a sign-in or any account check), or `409 SAVE_MADE_BY_ANOTHER_ACCOUNT`. A sign-in by the **same** account, for example after a session expiry, keeps the record and resumes it. **Not** on an expired session or a "nobody is signed in" answer, although `markSessionBoundary` marks that too, so the builder must not clear inside it; **not** wherever `clearRoleSession` runs (the role cache is also cleared on transient failures while the session is alive: `roleSession.ts:205-207`; `app/shadow/page.tsx:598-604, 629-634`); not on time, and not on the retry bound. A change that never settles keeps its verdict hidden in that tab until one of (a) or (b) or the tab closes.
  - Limit: the record is this tab's. Another tab, device or coach reading before the commit sees the day as stored at that moment, and the new one at its next read.
  - Limit: if the answer to a first-send refusal is lost, every re-send is refused and nothing settles; the verdict stays hidden and the control disabled until a confirmed sign-out, a different account or the tab closing, and reloading does not help.
- One summary line is always visible on a rule gap. A button, **"Show the readings check"** / **"Hide the readings check"**, opens the detail.
- It never changes the gap's status, the "Mark done" / "Defer" / "Reopen" controls, the order of the gaps, or any count. No page-level tally of results ("3 of 5 improved") is shown: with this much missed, a tally would read as a success rate.

Heading in the card (all states): **"Readings before and after"**

## 4. States and exact copy

The server gives `outcome` and `reasons` (DRAFT). `{b}` and `{a}` are the number of before and after readings. Only energy can be checked today.

**How the readings are chosen**, shown in the detail wherever readings are counted:

> Before: the last 5 energy check-ins before the start day, leaving out the 7 days that raised the gap. After: the first 5 after the start day. The start day itself is left out.

(`gapOutcome.ts`, DRAFT: the firing window is the 7 gym days ending on the evaluation day; readings between that window and the start day stay in "before".)

### 4.1 `improvement_supported`

> **Summary:** Energy check-ins were higher after. Both checks met their bar.
>
> **Detail:** This compares 5 check-ins before the start day with 5 after. It does not show why the readings changed, or that the change will last.

### 4.2 `no_improvement_shown`

This one outcome covers two cases. Choose by the reasons.

Neither check met its bar:

> **Summary:** No improvement shown by these readings.
>
> **Detail:** In simulations with this few readings, even meaningful improvements were often missed. This result does not establish that the athlete got worse. It is not a finding against the drill.

`SCD_TESTS_DISAGREE`:

> **Summary:** No improvement claimed. The two checks disagree.
>
> **Detail:** One check met its bar and the other did not, so the app claims nothing. In simulations with this few readings, even meaningful improvements were often missed. This result does not establish that the athlete got worse.

Note for the builder: in the code a disagreement is **not** an abstention. Ruling C runs, claims no improvement, and the outcome is `no_improvement_shown` with `SCD_TESTS_DISAGREE` (DRAFT; `assessRulingC`, `singleCase.ts:605`).

### 4.3 `unassessed` (nothing judged)

Every summary starts "Not assessed." so it cannot be read as a poor result. When more than one reason is present, the first matching row wins (so too little earlier history is said before waiting for later readings). `STRADDLING_POINT_EXCLUDED` is never the summary; it adds its note (below).

| Reason code | Summary | Detail |
| --- | --- | --- |
| `TOO_FEW_BASELINE_POINTS` | Not assessed. Too few earlier check-ins. | Needs 5 before the start day; there are {b}. The week that raised the gap and the start day are not counted. Waiting will not add more. |
| `TOO_FEW_AFTER_POINTS` | Not assessed. Not enough check-ins after the start day yet. | {a} of 5 so far. |
| `RULING_C_ABSTAINED` with `SCD_BASELINE_UNSTABLE` or `CDC_BASELINE_ALREADY_IMPROVING` | Not assessed. The earlier readings were already moving. | When the readings before the start day are already on the move, a later change cannot be told apart from it. |
| `RULING_C_ABSTAINED`, any other (`SCD_PHASE_TOO_SHORT`, `CDC_TOO_FEW_POINTS`, or none) | Not assessed. The checks could not judge these readings. | Nothing is claimed either way. |
| `NO_RATIFIED_V2_BAR` | Not assessed. The standard for judging this is not switched on. | An organization admin has to approve it. Approving it is not available in the app yet. (Drop the second sentence once the ratification route exists.) |
| `V2_BAR_REFUSED` | Not assessed. The approved standard does not apply here. | Nothing is claimed either way. |
| `NOT_DELIVERED` | Not assessed. No coach-recorded start day yet. | The comparison starts from the first day the work was actually done. |
| `DELIVERY_BEFORE_EVALUATION` | Not assessed. The start day is before the gap was checked. | Before and after cannot be separated. |
| `EVALUATION_DAY_UNKNOWN` | Not assessed. The day this gap was checked was not kept. | This applies to gaps filed before the app kept that day. |
| `UNREADABLE_DATA`, `DUPLICATE_DAY` | Not assessed. Some check-ins could not be read cleanly. | A reading has a day or value that cannot be used, or one day has two. Nothing was picked between them. |
| `NO_SUPPORTED_BASELINE_VARIANT`, `TARGET_MEASURE_NOT_IN_TRIGGER`, `EVENT_TRIGGERED`, `NO_REPEATED_MEASURE`, `NO_FIXED_DIRECTION` | Not assessed. This kind of gap is not covered. | Only "Load up, wellness down" gaps that were raised on energy can be checked today. |

Note added under any state when `STRADDLING_POINT_EXCLUDED` is present: "A check-in from the start day is left out."

### 4.4 Loading, failed, unknown

- Loading: "Reading..." with `role="status"`, once at section level.
- The request failed: "The before and after readings could not be read." with `role="status"`, once at section level. It never shows a state from an earlier athlete or an earlier read.
- An outcome or reason code the screen does not know: "Not assessed." and nothing else. Never fall back to a result.

### 4.5 Words the copy never uses

"worked", "didn't work", "failed", "regressed", "declined", "no effect", "ineffective", "proved", "caused". No state says the athlete got worse. The list covers every string a person can see on this screen (headings, buttons, sections 4 and 5, and the start-day control), not code identifiers or this document's own prose. The build pins it with a test over those strings.

## 5. Showing both checks

**Checks are shown only for 4.1 and 4.2.** When ruling C abstains, one check may still have an answer (a falling baseline stops Check 1 while Check 2 can say yes; a rising baseline does the reverse), and showing it would offer one test as a result. So on any abstention the server returns `checks: null`, and the screen shows the reason and the readings only. In every other `unassessed` state the checks did not run: show "Neither check was run."

| | Name on screen | What it is, in the detail | Its number |
| --- | --- | --- | --- |
| Mann-Whitney + NAP (`rulingC.singleCase`) | **Check 1: reading against reading** | "Compares every before reading with every after reading. To be met, enough of those pairs must favor the after reading, and an exact chance test must say a split that uneven is unlikely to be luck. It is not judged if the earlier readings were already moving steadily." | "{improvedPairs} of {totalPairs} before/after pairs favor the after reading (ties count half). Needs at least {needed}." |
| Conservative dual criterion (`rulingC.dualCriterion`) | **Check 2: against the earlier pattern** | "Carries the earlier average and the earlier trend forward, each raised by a small margin based on how much the earlier readings varied. To be met, enough after readings must be above both lines for that to be unlikely by chance, and the first three after readings must average higher than the last three before. It is not judged if the earlier readings were already improving." | "{pointsBeyondBothLines} of {afterPoints} after readings are above both the earlier average and the earlier trend, each with a small margin. Needs {pointsNeeded}, and a step up straight away." |

When `immediacy` is false, Check 2 adds: "The first three after-readings did not average higher than the last three before-readings."

Answer words, the same for both: **"Met its bar"** (`effect_supported`; `effect`) and **"Did not meet its bar"** (`no_effect_detected`; `no_effect`). "Did not meet its bar" can go with visibly higher readings, and the copy never says otherwise.

Under the two lines, the readings themselves: "Before: 2, 3, 2, 3, 2" and "After: 4, 4, 3, 4, 4", oldest first.

Not shown on screen: NAP, U, tau, p-values, line values, reason codes, policy version strings. `{totalPairs}`, `{afterPoints}`, `{needed}` and `{pointsNeeded}` come from the server; the screen holds no threshold.

Ruling C rules that both must agree, so the screen never offers either check alone as a result, and puts no control next to them to accept or override.

## 6. Lesson and ladder views

- **Today nothing shows, and U5 builds no new lesson or ladder screen.** There is no such view on main to add to (section 1). Draft #2986 (ladder reader: server only, staff only, switched off) and draft #2987 (ladder writer) add no page; the ladder page copy is screen U3's.
- Lessons abstain until a lesson bar is in force. The gap bar must never be applied to a lesson: #2983 gives each path its own scoped policy (DRAFT), and OD-2026-12-20-004 D4(a) shares the test, not the behaviour-specific transfer and retention rules.
- When a lesson or ladder view shows results, until a lesson bar is in force it shows: "Lessons are not being judged yet. No standard for them is switched on." and none of `improved_after`, `likely_worked` or `worked_replicated`. Their on-screen wording is that design's job, and must follow section 4.5.
- A gap result from this screen is never copied onto a lesson or a ladder rung.

## 7. What the server must supply

### 7.1 The results read

A new staff-only route, `GET /api/pilot/progression/gap-outcomes?athlete_id=...`:

- `requireRole(principal, ['coach', 'admin', 'organization_admin'])`, then `assertActorCanAccessAthlete`; organization from the session.
- Computed on read from stored rows. The read stores nothing.
- One item per rule-filed gap of that athlete, calling `assessGapOutcome(input, ratifiedBar)`:

| Input | Source | State |
| --- | --- | --- |
| `gapId`, `detectedFrom`, `detectionData` | `getAthleteGapDetectionSources` (`progression.ts:924`) | exists |
| `evaluationDay` | `detection_data.evaluated_on` (7.2); absent means `null` | build step 2 |
| `deliveredDay` | the coach-recorded start day (7.3); none means `null`, which reads "No coach-recorded start day yet." Never an assignment, completion or verification timestamp. | build step 3 |
| `readings` | `pilot.athlete_check_ins`, scoped by `organization_id` and `athlete_id`: `observedAt` is `checked_in_on::text`, `value` is `energy`; days after the gym's today are excluded (as `wellnessTrend.ts` does) | table exists; the query is the builder's |
| `ratifiedBar` | the organization's stored ratification; none means `null` | build step 4 |

Response item: `gap_id`, `outcome`, `reasons`, `measure`, `baseline`, `after` (values, oldest first), `evaluation_day`, `start_day`, `start_day_version` (0 until a first write; goes up by one on every applied set, change or clear), `start_day_changed`, `can_record_start_day` (true only when 7.3's write would accept this gap; `measure` alone cannot say, because a Rule 7 gap raised on soreness is also `energy`), `checks`. The day, its version and the verdict computed from them come from one read of the gap.

- `checks` is `null` unless ruling C ran **and did not abstain**: `rulingC: null`, `rulingC: 'abstains'` and an abstaining assessment all give `null` (the assessment object is not forwarded).
- Otherwise each check carries its verdict and: `improvedPairs`, `totalPairs`, `needed`; `pointsBeyondBothLines`, `afterPoints`, `pointsNeeded`, `immediacy`.
- **One judgement, one policy.** The route returns the judge's own output together with the thresholds the judge used (see "Depends on #2983"). It does not convert the bar a second time, judge a second time, or hold a threshold literal. `needed` is the returned `minimumNonoverlap` times `totalPairs`, rounded up to the next half pair with a small tolerance so floating-point error cannot add half a pair (a test pins 24 of 25 at 0.96); `pointsNeeded` is the smallest count whose one-tailed binomial tail is at or below the returned `alpha` (5 of 5 at 0.05, since 4 of 5 is 6/32).
- No account ids, names or policy internals.

### 7.2 The evaluation day, stamped by the server at confirm

No stored field holds it today, and without it every energy gap would read `EVALUATION_DAY_UNKNOWN`. In `POST /api/pilot/progression/gaps`, on the confirmed-suggestion branch, inside the per-athlete lock and after `assertSuggestionStillConfirmable` passes, the server writes `detection_data.evaluated_on` as the gym day.

- The day is captured by the server from one instant shared with the confirm re-check, so the stamp and the evidence cannot fall on two days across midnight (the re-check gains an as-of argument if it needs one).
- `detection_data` is sent by the client, so any client-sent `evaluated_on` is dropped on **every** path, hand-filed gaps included.
- No migration: the column exists. Gaps without the stamp pass `null`; nothing is back-filled and no cut-off date is inferred.
- Tests: a confirmed suggestion is stamped; a client-sent value is discarded on both paths.

### 7.3 The coach-recorded start day (new build item)

- **Stores**, per gap: `delivered_on` (a date), who recorded it (account id and role), when, `start_day_changed` (whether a recorded day has since been changed or cleared) and `start_day_version`; and, for **every** applied write, its `request_id` (unique within the organization) with the gap, the day and the resulting version, so an old retry is still recognized after later writes. One migration; the shape is the builder's. Organization-scoped with the gap.
- **Write route:** `POST /api/pilot/progression/gaps/start-day`, body `athlete_id`, `gap_id`, `day` (`YYYY-MM-DD`, or `null` to clear), `request_id` (a UUID the client makes, one per change), `expected_start_day_version` (the version it read) and `made_by_account_id` (**required** on this route). It answers with `gap_id`, `status` (`applied` or `already_applied`), `start_day` and `start_day_version`.
- **Written as the person who made it, or not at all:** after the role check and before anything is read or written, the route requires `made_by_account_id` to be a **non-empty string** (omitted, `null`, empty or any other type is refused), and one that is not the signed-in account is refused with `409 SAVE_MADE_BY_ANOTHER_ACCOUNT`, through `refuseSaveMadeByAnotherAccount` (`apps/web/src/server/pilot/queuedSaveAccount.ts`, field `SAVE_MADE_BY_FIELD`). The string check comes **before** that helper is called, because the helper returns early on `undefined` or `null` (`queuedSaveAccount.ts:36`). This 409 is **not** the version conflict: it settles nothing about the first send, and the client drops the record.
- **Idempotent, in this order, in one transaction:** lock the gap row (after the access and ownership checks below); if `request_id` is already recorded for this gap with the same day, answer `already_applied` with that write's original day and version and write nothing (the same id with a different gap or day is refused); if `expected_start_day_version` is not the current version, answer **409 `START_DAY_VERSION_CONFLICT`** with the current `start_day` and `start_day_version` and write nothing; otherwise validate and write.
- **Who may set it:** `requireRole(principal, ['coach', 'admin', 'organization_admin'])`, then `assertActorCanAccessAthlete`; organization from the session. Athletes and guardians can neither set nor read it; it is not added to any family response.
- **Which gap:** athlete access is not gap ownership. The server matches `organization_id`, `athlete_id` **and** `gap_id` on one row; a mismatch answers not found and writes nothing.
- **Eligibility, enforced by the write itself:** the gap is a Rule 7 (`load_up_wellness_down`) gap, raised on energy (`detection_data.energy_recent_avg` is a number), with a server-stamped evaluation day. Anything else is refused and writes nothing. Hiding the control is not the check.
- **Validation:** a real calendar day; not after the gym's today; not before the gap's evaluation day.
- **Atomic:** the day, the new version, the `request_id` and the audit row (actor, gap, old day, new day, request id; set, change or clear) commit in one transaction, or none of them does.
- **The control** (ships with the screen, step 5): inside the section on a gap whose item has `can_record_start_day`. Elsewhere it is not offered. A coach can correct or clear the day.
- **Copy:** label "First day the work was done", help "The day the athlete first did this work, not the day it was assigned.", button "Save start day", saved "Start day: {date}." (with " (changed)" after the date once a recorded day has been changed or cleared), cleared "Start day removed.", refusals "Pick a day that is not in the future." and "Pick a day on or after {date}, when this gap was checked.", conflict (409) "The start day was changed since this page read it. Check it and save again.", unsettled "Couldn't confirm the change. Reload to check.", not stored "This browser could not keep the change safely. Nothing was sent."

## 8. Accessibility (the app's existing conventions)

- Wrap the new section in `data-surface="kiosk"` (the one-attribute marker `components/KioskSurface.tsx` uses). That gives the 55px tap floor (`--tap`) and the 19.1px type floor (`--t-md`, `design-system/foundation/ppbf-foundation.css`); this page has no kiosk layout today, and a button class alone leaves `.t-body` at 14px. Converting the whole page is out of scope.
- **No colour-only meaning.** Every state is words. No green, red or amber, and no `badge--cleared` / `badge--restricted`: those are safety marks on this app. No tick or cross icons.
- The heading is an `h3` under the section's `h2`. Readings are text, not a chart.
- On an athlete switch the panels close and nothing from the previous athlete stays on screen.

Acceptance criteria for the build:

1. Rendered text contrast is at least 4.5:1, measured in a browser (use `--bone-100` to `--bone-300` on the card's `mat-leather`; not measured in this design).
2. Every control, the date field included, works by keyboard alone, in a sensible order.
3. Focus is visible on every control.
4. Every accessible name contains the visible label and begins with it: "Show the readings check: {gap}", changing to "Hide the readings check: {gap}", with `aria-expanded` as "Why?" has (`page.tsx:1636`).
5. "Reading...", the failure line and the save result are announced (`role="status"`).
6. Targets are at least 55px and text at least 19.1px.

## 9. Test plan for the build

1. Each row of section 4 from a fixture response, with its exact copy; an unknown code falls back to "Not assessed."
2. No string in any state contains a word from 4.5.
3. The new read and the start-day write refuse `athlete`, `parent`, `volunteer`, `board`, `platform_owner` and another organization's staff or athlete (non-staff and cross-organization callers); the existing gap routes' family responses are unchanged.
4. Both mixed abstention cases (falling baseline, rising baseline) return `checks: null` and show no check answer.
5. Disagreement renders 4.2's second copy with both answers; an abstention never renders as `no_improvement_shown`.
6. A stale or out-of-order response is never shown, for a previous athlete or for the same athlete: reads returning in the wrong order around a set, a change and a clear leave only the newest result.
7. Start-day write: a future day, a day before the evaluation day, a gap id that does not belong to the athlete or organization, and a direct write to an unsupported gap (another rule, not raised on energy, or no evaluation day) are refused and write nothing; set, change and clear each commit the day with its audit row, and a failed audit write leaves the day unchanged.
8. A lost write response: the old result is gone at once. A read that succeeds **before** the ambiguous write commits (returning the old version) does not restore it, for a correction and for clearing the date; the result returns only from a read made after a definite answer.
9. A re-send with the same `request_id` after the commit answers `already_applied`, with no second write, version step or audit row, including after a later write. Two concurrent sends of one id write once.
10. A stale `expected_start_day_version` answers 409 with the current state and writes nothing.
11. Past the retry bound: "Couldn't confirm the change. Reload to check." and no verdict.
12. Reload: the retries are exhausted, the page reloads, a read returns the old version, then the original write commits. No old verdict shows at any point; the same `request_id` is resumed and the result returns only from a later read. Covered for a correction and for a clear.
13. A first-send refusal delayed until a re-send is in flight does not settle the change.
14. A timeout and a 5xx on the first send leave the verdict hidden and are re-sent.
15. Switching athletes and back keeps the change pending. The record holds only the fields listed, with no raw account id; a confirmed sign-out and a different account clear it; a failed storage write sends nothing.
16. Coach A's change is pending; coach B signs in in another tab. The client's check drops the record and sends nothing; a re-send already on its way is refused with `SAVE_MADE_BY_ANOTHER_ACCOUNT`; nothing is written or audited under B. An omitted `made_by_account_id` and a `null` one are each refused: nothing is written and no audit row is added.
17. A reload after the acknowledgement and before a qualifying read: a lower-version response is still rejected, and the record is cleared only by a read at or above the acknowledged version.
18. A transient auth error clears the role cache (`clearRoleSession`) while a write is pending: the record survives, and the verdict stays hidden.
19. Two gaps of one athlete with pending changes: each keeps its own record, both are resumed after a reload, and neither overwrites the other.
20. The first send carries the account confirmed at athlete load: after another account signs in elsewhere, it is refused and nothing is written.
21. The start-day control stays disabled from the send until the gap's record is cleared.
22. The session expires while a write is uncommitted, the **same** coach signs in again, then the write commits late: the record survives the sign-in, the same request is resumed, and the old verdict never shows.
23. The criteria of section 8.
24. The displayed thresholds equal the ones the judge returned; no threshold literal in the route or the screen.

## 10. Build order

1. **#2983 merges** (outcome words, scoped policy).
2. **Evaluation-day stamp** at confirm (7.2).
3. **Start day:** a migration (the day, `start_day_changed`, `start_day_version` and the recorded request ids) and the authenticated, idempotent write, `POST /api/pilot/progression/gaps/start-day` (7.3). A new build item; no screen change.
4. **Ratification route** for the gap bar (a separate PR is in progress for the policy kind, per App Overwatch; not read here).
5. **Staff-only results route and the screen**, including the start-day control (7.1, sections 3 to 5 and 8).

The screen fails closed: with any earlier step missing, the item is "Not assessed" with its true reason. Judged results need all five.

### Depends on #2983

At head `8589ec48b` (read 2026-12-23, still draft), `judgeGapOutcome` returns, beside the assessment, `thresholds` taken from the converted policy it judged with (`minimumNonoverlap`, `dualCriterion.alpha` and others; `gapOutcomeVerdictPolicy.ts:110-120, 326-333`). `GapOutcome` in `gapOutcome.ts` does not carry them. This design requires, in #2983 or a small follow-up before step 5:

- the judged result keeps returning, beside the verdict, the thresholds of **the same** converted policy it judged with: `minimumNonoverlap` and the dual criterion's `alpha` (present at `8589ec48b`);
- `assessGapOutcome` passes them through on `GapOutcome`, `null` whenever no judgement ran.

Until it does, step 5 cannot show `{needed}` or `{pointsNeeded}` and is not to be built by converting the bar again in the route.

### Depends on #2981

Sign-out boundaries on every path come from draft #2981 (`markSessionBoundary` on all sign-outs; open, not merged). On main, not every sign-out marks one. Until #2981 merges, a record that a sign-out path did not clear is cleared by the account mismatch at the next check: nothing is re-sent under another account, and the server refuses it too (7.3).
