# BODYMASS-1 plan: body weight entry and correction

App Overwatch wave 3 brief (2026-12-13), lane BODYMASS-1. Plan only; nothing is
built until `OVERWATCH: GO`. Checked at origin/main `721ae84`. Paths are under
`apps/web`. Labels: OBSERVED (read in code), INFERRED.

Governing ruling: OD-2026-10-04-029 (the athlete or their coach may correct a
mistyped weight; the original stays on record). Also read: OD-2026-10-04-006,
-016, OD-2026-10-12-016 (any coach of the gym reads a youth's weight). None of
the three findings is already ruled or already fixed.

## Findings at origin/main

### 19A-F4: a sparring weight of 0 is accepted, ignored and cannot be corrected. CONFIRMED.

- OBSERVED: the sparring page sends any typed number as `body_weight`
  (`app/athlete/dashboard/sparring/page.tsx:236-237`, `:1038`; the input has
  `min={0}`, `:1431`), with no range check before sending (`:1000-1025` checks
  rounds, punch totals and minutes only).
- OBSERVED: the observations route accepts any finite value
  (`app/api/pilot/shadow/formulas/observations/route.ts:299-302`); nothing there
  checks a `body_weight` range.
- OBSERVED: the flag leaves it out (`src/server/pilot/athleteBodyMass.ts:172`,
  `raw <= 0`), and so does the correction list (`:265`, `raw <= 0`), so a stored
  0 is never offered for correction. (`correctBodyMass` itself, `:441-517`, has no
  value check on the stored entry; the list is the blocker.)
- OBSERVED: the check-in already refuses 0 (`bodyMassInputError`, `:83-87`).

Fix:
1. Sparring page: before sending, a typed weight of 0 or below is refused in the
   page's own status line (as rounds and minutes are, `:1003`, `:1023`), with the
   text other out-of-range weights get: `bodyMassInputError(value, 'kg')`
   (exported from `athleteBodyMass.ts`, no new sentence). Nothing is sent, so the
   rest of the entry is not half-saved.
2. Observations route: a `body_weight` with a non-null value of 0 or below is
   refused, 400, with the same text, before any gate or store runs. Covers a
   caller that is not the page.
3. `summarizeBodyMass`: the correction list keeps a stored finite value of 0 or
   below (the flag still leaves it out, unchanged). Nothing is deleted; the
   correction supersedes it as any other.

Scope note (Question 1): only 0 and below is refused on the sparring path, since
only those cannot be corrected today. 1-19 kg and over 250 kg stay accepted
there and stay correctable, as today.

### 19A-F5: a coach cannot correct a first out-of-range weight when there is no in-range one in the lookback. CONFIRMED.

- OBSERVED: `summarizeBodyMass` returns the correction list even when no
  in-range weigh-in exists (`:275-286`, `empty` carries `correctable_entries`).
- OBSERVED: the coach route throws it away: `readable()` answers
  `body_mass: null, can_correct: false` whenever `latest` is null
  (`app/api/pilot/coach/athlete-body-mass/route.ts`, `readable`, first line).
- OBSERVED: the coach screen does the same: `parseCoachBodyMass` returns null
  without `latest` (`components/CoachWorkspace.tsx:852-864`), so no "Correct" is
  shown.
- OBSERVED: the athlete's own route already sends the list without `latest`
  (`app/api/pilot/athlete/check-in/body-mass/route.ts`, `ownLatest`), and the
  athlete panel shows it (`components/AthleteCheckInPanel.tsx:660-667`). So the
  gap is the coach's half only.

Fix: the coach route answers the summary when `latest` OR a correctable entry
exists, and `can_correct` on the correction list and `canCorrectBodyMass` alone,
as today. The coach screen keeps the summary when `latest` is null but entries
are listed: no "Body mass: ... lb" line and no flag (there is no weigh-in to
compare), just the existing correction list and its existing label.

Why this is safe:
- The read's gates are unchanged and still run first, in order: role (coach,
  organization admin, admin), `assertActorCanAccessAthlete`, then
  `bodyMassVisibleTo` (the youth rule). A reader refused by any of them gets the
  same answer as today.
- The extra rows shown are ones the same reader may already read: the summary's
  list is built from the same scoped query (`organization_id`, `athlete_id`,
  `body_weight`, 30 days) as `latest`.
- The correction itself is decided by `correctBodyMass` on its own: role
  athlete or coach, the access gate, the 8-day window, the input range
  (`bodyMassInputError` in the route), one successor per entry. None of these
  looked at `latest`; nothing about who may correct, or when, changes.
- `can_correct` is still false for the organization admin (`canCorrectBodyMass`),
  so the admin sees the list without a "Correct" button, as today.
- The flag is unchanged: it is computed from in-range weigh-ins only.

### 19A-F7: correcting a weight retires stored formula results and does not calculate them again. CONFIRMED.

- OBSERVED: `correctBodyMass` (`athleteBodyMass.ts:441-517`) saves a superseding
  observation and writes the audit row; it runs no calculation.
- OBSERVED: a result whose input is superseded drops out of every reader
  (`formulas/repository.ts:829-830`, and the `successor` exclusions at
  `:417`, `:476`, `:516`, `:652`).
- OBSERVED: a weight entered through the observations route (the sparring form)
  runs `recalculateForSupersededObservation` when it supersedes, then
  `autoCalculateForObservationContext` for its context, each in its own
  try/catch, and a failure answers the stored entry with
  `calculation: { failed: true, ... }` (`observations/route.ts:536-612`).
- INFERRED from `runner.ts:149-153` and `FORMULA_INPUT_REQUIREMENTS`: the only
  stored results a `body_weight` can feed are MVP-12 rows made through the manual
  results route; auto-detection never picks `body_weight`. So the re-run usually
  finds nothing, and the fix is still the same two calls.

Fix: after the correction is stored and audited, `correctBodyMass` runs the same
two steps the observations route runs, in the same order, for the athlete's own
organization and the corrected entry's context, under
`canTriggerStoredCalculation(actor.role)` (athlete and coach are both on that
list today). Each step's failure is caught and logged (step and observation id,
no values), and the answer carries `calculation_failed: true`. The correction
stands either way; the audit row is unchanged.

Both correction routes pass `calculation_failed` through. The shared screen
helper (`components/BodyMassCorrection.tsx`, `postBodyMassCorrection`) adds one
sentence after the success sentence when it is true: "Its results could not be
calculated." (the brief's words). Coach panel and athlete panel both use this
helper, so `AthleteCheckInPanel.tsx` (ATHWS-1's file) is not edited.

## Allowlist (one PR)

- `src/server/pilot/athleteBodyMass.ts`
- `app/api/pilot/coach/athlete-body-mass/route.ts`
- `app/api/pilot/athlete/check-in/body-mass/route.ts`
- `app/api/pilot/shadow/formulas/observations/route.ts` (the route the sparring
  weight is written through; 19A-F4 item 2)
- `app/athlete/dashboard/sparring/page.tsx` (19A-F4 item 1)
- `components/CoachWorkspace.tsx` (19A-F5 screen half)
- `components/BodyMassCorrection.tsx` (19A-F7 sentence)
- tests: new `src/server/pilot/bodyMass1.test.ts`; additions to
  `src/server/pilot/athleteBodyMass.test.ts`,
  `app/api/pilot/coach/athlete-body-mass/route.test.ts`,
  `app/api/pilot/athlete/check-in/body-mass/route.test.ts`,
  `components/coachWellnessCheckIn.test.tsx` as needed.

The brief names "athleteBodyMass.ts, its routes and tests". The last four
non-test files above are outside that literal list; each is the only place its
finding can be fixed (see each finding). Question 2 asks for that to be
confirmed. Open PRs checked 2026-12-13 (#2719, #2718, #2717, #2716, #2557,
#2556, #2555, #2554, #2553, #2479, #2408, #2364): none touches any file above.
No wave-3 section names any of them; ATHWS-1 owns `AthleteCheckInPanel.tsx`,
which this PR does not edit.

## Not changed

No role, gate, reader, consent rule or audit row changes meaning. No migration.
No new outgoing message, no AI. No new warning beyond the brief's sentence for
19A-F7. The flag rule, the 8-day window and who may correct are unchanged.

## Test and size

Named pass/fail test: `npx jest src/server/pilot/bodyMass1.test.ts` (from
`apps/web`). Cases: a sparring-path weight of 0 is refused by the observations
route with `bodyMassInputError`'s text and nothing is stored; a stored 0 is in
the correction list and can be corrected; a coach with only an out-of-range
entry in the lookback gets the list and `can_correct: true`, while an
organization admin gets `can_correct: false` and a refused reader gets
`body_mass: null`; a correction runs the recalculation and detection; a failing
recalculation leaves the correction stored and answers `calculation_failed:
true`. Negative control: the same cases run against origin/main's source and
fail; the build PR records the output.

Size: about 130 changed lines outside tests, one PR.

## Questions

QUESTION FOR App Overwatch 1: on the sparring path, refuse only a weight of 0 or
below, or every weight outside 20-250 kg?
- A (recommended): only 0 or below. Plain: refuse what cannot be fixed today;
  a 700-for-70 slip stays accepted and correctable as now. Cost: the refusal
  text says "from 20 to 250 kg" while 5 kg is still accepted there.
- B: refuse the whole 20-250 kg range, as the check-in does. Plain: the text
  matches the rule. Cost: a refusal on the sparring form the brief did not name.
Checked, not answered in: OD-2026-10-04-006, -016, -029, OD-2026-10-12-016,
docs/current/CLOUD_LANE_RULES.md, the wave-3 brief.

QUESTION FOR App Overwatch 2: may this PR edit the four files outside
"athleteBodyMass.ts, its routes and tests" named in the allowlist?
- A (recommended): yes, each only for its finding as described above.
- B: no; drop 19A-F4 items 1-2 and the screen halves of 19A-F5 and 19A-F7.
Checked, not answered in: the wave-3 brief, docs/current/CLOUD_LANE_RULES.md.

QUESTION FOR App Overwatch 3: `postBodyMassCorrection` answers a lost reply
(fetch throws) with "The correction was not saved. Try again."
(`components/BodyMassCorrection.tsx:62-64`), which the brief's "Every lane" rule
says must never happen. Fix it here?
- A (recommended): yes: say it is not known whether it saved, read the summary
  again, and show what it shows (about 30 lines, same file and its two callers'
  existing read-again). Adds `components/AthleteCheckInPanel.tsx` only if its
  existing re-read cannot be reached from the helper; if so, a QUESTION first.
- B: no; leave it for another lane and record it as found.
Checked, not answered in: the wave-3 brief, OD-2026-10-04-029.

## Overwatch's answers (OVERWATCH: GO on #2725, 2026-12-13)

- Q1: A, in words that are true there: "Enter a weight above 0." (not the
  20-250 kg text). A 700-for-70 slip stays accepted and correctable.
- Q2: A, each file only for its finding.
- Q3: A. ATHWS-1 (#2720) holds `AthleteCheckInPanel.tsx`; it was not needed:
  the shared helper reads again by the same route, and the athlete panel
  already accepts the read it hands back.
- Check recorded: a sparring log waiting to be sent, with a weight the server
  refuses, is not lost (bodyMass1.page.test.tsx). The page keeps no stored
  outbox (no browser storage on that page); a waiting log is the page's
  in-memory retry. This page refuses 0 or below before sending; if the server
  refuses a weight anyway, the page says the weight was not saved and why,
  keeps every box, and a fixed (or cleared) weight finishes the same entry, so
  nothing already on record is sent twice.
- Check recorded: the coach's list for an athlete whose only weight is out of
  range reaches the same readers as a weight does today, minors included
  (bodyMass1.test.ts, "reaches the out-of-range list exactly as they reach an
  in-range weight", for every role).

Built as planned, with one addition found while testing: an organization
admin reading an athlete whose only weight is out of range gets a list with
no "Correct" (can_correct false); the coach screen shows nothing for that, as
before, and never "could not be loaded".
