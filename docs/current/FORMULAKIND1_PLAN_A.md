STATUS: WAITING-FOR-OVERWATCH

# FORMULAKIND-1 PR a plan: no free-text observation reaches a formula result

Lane FORMULAKIND-1, from SPAR-3's question on #2596 (Overwatch answered A there).
Read-only plan. Nothing is built before "OVERWATCH: GO".
Every file:line below was re-read on origin/main at `d94cd2d`.

## Findings at origin/main

**F1, recovery_notes reaches a parent through a manual MVP-10 run. CONFIRMED (OBSERVED in code. SPAR-3 also OBSERVED it in pg. I have not re-run pg yet: the negative control below does that).**
- The sparring page writes the athlete's free text as `recovery_notes`, `dimensions: { notes }`: `apps/web/app/athlete/dashboard/sparring/page.tsx:240-248`.
- The observations POST accepts any kind with any string dimensions up to 300 characters: `apps/web/app/api/pilot/shadow/formulas/observations/route.ts:75-101`, `:294-296`.
- The results POST (coach, org admin, admin) runs `runStoredMvpFormula`, which reads the named ids with `getActiveFormulaObservationsByIds`: `apps/web/src/server/pilot/formulas/runner.ts:817-821`. That read excludes only `NEVER_FORMULA_INPUT_KINDS`, which is `['sparring_partner_note']`: `apps/web/src/server/pilot/formulas/repository.ts:388`, `:406`, `:412`.
- `case 'MVP-10'` has no kind check (`runner.ts:738-753`). By contrast, MVP-11 checks its kind at `runner.ts:756-758`.
- `snapshotProvenance` copies every input's `dimensions` into the result: `apps/web/src/server/pilot/formulas/engine.ts:94-104`, at line 103.
- The results GET admits `parent` (`apps/web/app/api/pilot/shadow/formulas/results/route.ts:57-59`) and returns stored provenance from `listActiveFormulaResults` (`repository.ts:624-651`, `:143`). That function excludes only MVP-09 for a parent (`results/route.ts:96`).

**F2, pain_report leaks the same way. CONFIRMED in code (OBSERVED; the brief had it INFERRED).**
- The athlete's pain report is written with `dimensions: { location, painType, injuryFlag }`: `apps/web/components/AthleteWorkspace.tsx:2922-2927`.
- The athlete's note goes separately and is never stored in dimensions (observations `route.ts:322-325`). So the leak is location and painType, which are health data.
- The same manual MVP-10 path applies.
- In the app, the location comes from a fixed select (`AthleteWorkspace.tsx:3760-3769`). The server does not constrain it, so a direct POST can carry up to 300 characters of free text.

**Auto-detection is unaffected. CONFIRMED (OBSERVED).**
- Detection matches only each requirement's `kinds`. MVP-10's are `punch_count`, `punch_landed` and `active_time` (`runner.ts:232-249`; `autoCalculation.ts:119-127`, `:145`, `:180`).
- No registered formula names `recovery_notes` or `pain_report`: neither appears in `formulas/registry.ts` or `runner.ts`. `types.ts:134-139` says "no registered formula consumes them".

## Other kinds whose dimensions hold free text

I grepped every writer: `saveFormulaObservation` callers, and every client that POSTs to `shadow/formulas/observations`.

| Kind | Writer and dimensions | Add? |
|---|---|---|
| `recovery_notes` | sparring page, `notes`: free text | **Yes**: it is the athlete's own free-text note (F1). |
| `pain_report` | AthleteWorkspace, `location`, `painType`: health detail, free text on the server side | **Yes**: a minor's pain detail, consumed by no formula (F2). |
| `sparring_partner_note` | sparring page, `partner` | Already blocked (SPAR-3 PR b). |
| `punch_attempted`, `punch_landed` | `punchType`, a typed union | No: a fixed vocabulary, not free text. |
| `contact_level`, `contact_rounds`, `punch_absorbed` | `opponentStance`, a typed union | No: a fixed vocabulary. |
| `punch_count`, `punch_landed`, `active_time`, `round_count` | `fieldKey`, `sessionTotal` constants | No: constants that formulas read. |
| `numeric` | check-in, `metricKey` constant (`checkInBaseline.ts:80`) | No: a constant. |
| `body_weight` | athleteBodyMass, no dimensions | No. |
| every other kind | no in-app writer sets string dimensions | No. |

**Residual (INFERRED, not fixed here).** The observations POST takes arbitrary string dimensions on every kind (`route.ts:75-101`). That includes kinds formulas do consume. So a hand-built API call by an athlete or staff member could put free text on, say, `punch_count`, and it would reach provenance. Blocking those kinds would break the formulas. Closing this needs a dimension allowlist in the observations route or in `snapshotProvenance`, and both are outside this lane's file allowlist. See Question 2.

## Fix (PR a)

1. `formulas/repository.ts:388`: change `NEVER_FORMULA_INPUT_KINDS` to `['sparring_partner_note', 'recovery_notes', 'pain_report']`, and update the comment above it with one line of reason per kind.
   - Both formula reads (`:412`, `:472`) already use the list. A manual run that names one of these ids therefore gets `OBSERVATION_NOT_FOUND`, which becomes the existing 404 (`results/route.ts:47`).
   - Detection is unchanged, because neither kind is a required kind.
   - `getActiveObservationsOfKindInWindow` (`:482`) takes one explicit kind from its callers, so it is not affected.
2. `runner.ts`: no change needed.
3. No migration. No change to roles, readers, formulas, detection or audit. No new warnings.

**Edge case from stored results (INFERRED, reported, not fixed).** `recalculateForSupersededObservation` (`runner.ts:838-913`) re-runs a stored result over its stored input ids. If a stored MVP-10 result had hand-named a `recovery_notes` or `pain_report` id, a later correction of a number in that result would now get `OBSERVATION_NOT_FOUND` at the re-run. The correction itself still saves, and the route reports "Results it corrects were not recalculated." (observations `route.ts:208-216`). This happens only where such stored rows exist.

## Stored results (report only; out of scope)

Yes, a stored-result code path can already hold such provenance:
- `listActiveFormulaResults` (`repository.ts:624-651`) returns stored `provenance` with no kind filter. It serves the results GET, and a linked parent can call that.
- `listLatestFormulaResultsPerOutput` (`repository.ts:828`) serves coach/athlete-intelligence (`athleteIntelligence.ts`) and `shadowCoachRecommendation.ts`.

Any MVP-10 row that a coach ran by hand over a `recovery_notes` or `pain_report` id stays readable after this fix. Overwatch's data check, which needs Jason's word for production, is the place for this.

## File allowlist (PR a)
- `apps/web/src/server/pilot/formulas/repository.ts`
- `apps/web/src/server/pilot/formulas/repository.test.ts`: a unit assertion on the list.
- the pg test (see Question 1)
- this plan doc

Collision check on 2026-12-11: none of these files is in any open PR.

## Named test and negative control
- **Test:** `npm run test:migrations:sparring-partner-note` (with option 1A). Its new describe block is "FORMULAKIND-1: no free-text kind reaches a formula result":
  - A minor with a linked parent has `recovery_notes` (marker text) and `pain_report` (marker location and type) in a sparring context.
  - A coach's manual MVP-10 run naming each kind's id gets 404.
  - Nothing is stored.
  - The linked parent's and the coach's results GET carry neither marker.
  - The auto-detected MVP-10 for the context is still stored and readable.
- **Negative control:** the same cases run with `repository.ts` from `origin/main`. They must fail: 200, and the marker appears in the parent's read.

## Size
About 10 changed source lines, about 120 test lines and the plan doc. Under 400.

## Questions

**QUESTION FOR App Overwatch: where does the pg case live?**
- **A (recommended).** Add a describe block to `apps/web/src/server/pilot/sparringPartnerNote.pg.test.ts`. That suite already tests `NEVER_FORMULA_INPUT_KINDS` with a minor, a linked parent and the results routes. It is already registered (`package.json:301`), so this adds no shared-file line.
- **B.** A new `formulas/formulaFreeTextKinds.pg.test.ts`. It needs a `package.json` script line and the `test:migrations` chain.

Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief, #2596 OVERWATCH comments.

**QUESTION FOR App Overwatch: the residual above (free text in the dimensions of a consumed kind, through a direct API call).**
- **A (recommended).** Out of this lane, recorded here. Overwatch decides on a follow-up lane, which would touch the observations route or `engine.ts`.
- **B.** Widen this lane's allowlist to `engine.ts` and keep only known dimension keys in `snapshotProvenance`. That changes what stored provenance holds for every formula.

Checked, not answered in: OWNER_DECISIONS.md, CLOUD_LANE_RULES.md, this brief, #2596 OVERWATCH comments.
