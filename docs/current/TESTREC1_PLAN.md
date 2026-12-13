# TESTREC-1 plan (read-only; nothing is built)

Lane TESTREC-1, started by App Overwatch 2026-12-12. Read on `origin/main` at `6cd0b92`.
D1 and D11 are AI decisions (two Claude reviewers who ran nothing) made under Jason's words of 2026-12-11, "i am going to let AI finsih an approve everything, ill review everything at the end of the build". They are not Jason's own rulings.
Rulings checked: `docs/current/OWNER_DECISIONS.md` for test/assessment/request/close: nothing rules on closing a data-collection request or on recording the imported tests. OD-2026-10-04-020 (jump tests, both CMJ and broad jump) is about the PPBF jump protocols and is not reversed.

## Findings at origin/main

| Finding | Cited | At origin/main | Verdict |
|---|---|---|---|
| D11 (5D-F3, Q-DC-2): the route takes the result id from a coach; no screen closes a request | `data-collection-requests/route.ts:153-228` | PATCH `:153-227` takes `request_id`, `media_ref`, `resulting_assessment_id`, checks the athlete gate and that the assessment is this athlete's (`:190-203`), then `captureDataCollectionRequest` (`assessmentProtocols.ts:245-264`, status open to captured with the time and account stamped together) and writes an audit row (`action: 'capture'`). `app/coach/assessments/page.tsx:36-38` says "Read-only: saving a jump here does not close a request". `grep data-collection-requests` finds only that page (GET) | CONFIRMED |
| D11 edge, found while reading | same | PATCH checks the assessment is the athlete's but not that it is of the request's protocol, so a coach could tie a jump to a skill-rating request. The stored record would then say something false | NEW, fixed in PR a |
| D1 (28A-F1): coaches cannot record the imported physical tests; history reads only PPBF protocols | `assessmentResults.ts:569-572` | The cited lines are the doc comment and the `a.protocol_id = any($3)` filter of `listAthleteAssessmentHistory` (`PPBF_PROTOCOL_IDS`), at `:553-595` today. The only writers are the PPBF jump, shuttle, timed, skill-rating and mobility ones. The imported rows are `seed-data/assessment-catalog/seed_assessment_protocols.csv` (PP-T01 to PP-T46); `grep PP-T` over `app/` and `src/` finds only the import specs | CONFIRMED (line numbers moved) |

UNVERIFIED: whether the content import has loaded the PP-T rows into any gym's database (I touch no database). PR b's writer will refuse a protocol the gym has no active row for.

## PR a: D11, "Close request" (this lane's first PR)

- On `/coach/assessments`, each open request row gets a **Close request** button. It opens a short list of this athlete's saved results of the request's own protocol (date and value). The coach picks one and confirms. The page sends `PATCH /api/pilot/data-collection-requests {request_id, resulting_assessment_id}`, then reads the requests again. Nothing is closed automatically: no guessing which result matches (D11's reason).
- A row with no saved result of its protocol offers no button and says "Save the result first." (no control that does nothing). Requests with no protocol id on them cannot be tied to a result and show the same line.
- Server: PATCH also refuses a `resulting_assessment_id` whose protocol id or version differs from the request's, when the request names one (400, same wording style as the existing check). `getDataCollectionRequestAthleteId` also returns the request's protocol id and version.
- Unchanged: roles (`QUEUE_ROLES`), the per-athlete gate, the organization gate, the person-only request rule, the capture SQL, the audit row (`action: 'capture'`), who reads the queue. The route inventory is unchanged (no new route). No migration. No opening or declining screen (out of scope per D11).
- Copy changes: the page header comment's "Read-only" line is rewritten.

MIGRATIONS: NONE

### File allowlist (PR a)
1. `apps/web/app/coach/assessments/page.tsx`
2. `apps/web/app/coach/assessments/page.test.tsx`
3. `apps/web/app/api/pilot/data-collection-requests/route.ts`
4. `apps/web/app/api/pilot/data-collection-requests/route.test.ts`
5. `apps/web/src/server/pilot/assessmentProtocols.ts` (`getDataCollectionRequestAthleteId` returns the protocol id and version)
6. `apps/web/src/server/pilot/assessmentProtocols.pg.test.ts` only if its callers need the new fields
7. `docs/current/TESTREC1_PLAN.md` (this plan)

Open PRs checked with `gh api` at `6cd0b92`: #2557 to #2553 (dependabot), #2479, #2408, #2364 (plans). None touches these files.

### Named test (PR a)
`cd apps/web && npx jest app/coach/assessments/page.test.tsx app/api/pilot/data-collection-requests/route.test.ts -t "close request"`
Cases: the button sends exactly the picked result id; the list offers only this athlete's results of the request's protocol; no result means no button; a mismatched protocol is refused with nothing captured; an already-closed request is refused; a coach outside the athlete's care is refused (existing gate). Negative control: the same cases run against `origin/main`'s source and are recorded as failing in the PR.

### Size (PR a)
About 150 changed lines outside tests (page about 110, route about 20, store about 10); under the 400 limit.

## PR b: D1, record the imported physical tests (own PR, own plan and GO, after PR a merges)

Units are set from each row's `protocol_summary` text. A test goes in only if it gives one number and the text states its unit. Proposed:

| Protocol | Unit | Where the text says it |
|---|---|---|
| PP-T17 Sum of 7 skinfolds | mm | "Track the raw sum in mm" |
| PP-T22 Drop jump RSI | m/s | "(using height/contact-time in m/s)" |
| PP-T29 30-15 IFT (VIFT) | km/h | "starting at 8 km·h⁻¹ ... VIFT, the velocity of the last completed stage" |

Left out, with the reason:
- PP-T10, T13, T18, T19, T28: named by D1 (pass/fail or several numbers).
- PP-T16 body mass: its own module (D1).
- PP-T01, T02 rubrics; T35 to T46 other, questionnaire or wellness kinds: reference only (D1).
- PP-T03 to T08: already recorded by the mobility module (`mobilityTests.ts`, cm and degrees, left and right); a second writer would split one history.
- PP-T20 CMJ: already recorded as `ppbf-jump-cmj-height` (cm); a second writer would split one history. Overwatch may overrule at GO.
- PP-T09: observation, no number. T11 calf raise: reps, but one number per leg, so several. T12, T27 cervical: several directions and sides. T14, T15: no unit in the text. T21: two jumps and a difference. T23, T24: lead and rear arm, or distance or velocity with no unit. T25, T26: several options, load units not fixed. T30, T31: the text states no output unit. T32, T33, T34: several numbers or derived. T39: several ranges.

Shape (planned, to be restated in PR b's plan): a pilot.assessments row with the protocol id and version, `result {value, unit}`, no free text; a unit table in one server module, with a test that every listed unit matches the text of its seed row; a POST kind in the existing coach assessments route behind the same roles and gate; the coach read lists these results; the athlete and guardian reads do not change. Allowlist, size and test are set in PR b's own plan.
