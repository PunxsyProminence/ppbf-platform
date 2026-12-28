# Item 8c findings: the wellness flag and its variants

Synthetic data only. Line numbers without a folder are files in this folder. App lines are on `main` at `f3fb5546`.

## What was asked

How often does today's wellness flag go up for athletes who did not change, how often does it find athletes who
did, and does any of 44 other settings beat it on the rule fixed before the run (`PREREGISTRATION.md:37-41`,
`:53-61`)? Today's rule is: energy or soreness, at least 2 check-ins on each side, a fall of 1.0 point
(`PREREGISTRATION.md:39-41`).

## What the tables show

Today's rule, each figure a mean over cells unless it says otherwise (`tables.md:11`):

| measure | today's rule |
|---|---|
| unchanged athletes flagged at least once in 12 weeks (27 cells) | 94.8% |
| the same, worst cell | 100.0% |
| watched days of unchanged athletes with the flag up | 16.0% |
| changed athletes flagged within 14 days (243 cells) | 81.7% |
| unchanged athletes flagged within 14 days, so what chance alone gives | 51.3% |

- The 94.8% is a mean. By cell it runs from 44.2% (5 check-ins a week, phi 0.0, 0.7 points per SD, `tables.md:128`)
  to 100.0% (`tables.md:106-136`).
- The 81.7% includes flags that would have come by chance (`PREREGISTRATION.md`, "Measures").
- No setting beat today's rule by the test fixed before the run. One, either item, 3+ check-ins, 0.75 points, was
  worse on all four means: falsely flagged 96.9% against 94.8%, flag up on 17.8% of watched days against 16.0%, found
  79.5% against 81.7%, and 55.5% by chance against 51.3% (`tables.md:11`, `:15`); both had a worst cell of 100.0%.
  With either item and 2+ check-ins, changing only the cut trades finding against false flags. At 0.75 points: 90.0% found, 67.7% by chance (`tables.md:10`). At 2.0
  points: 21.4% found, 7.4% by chance, 30.0% falsely flagged in 12 weeks (`tables.md:14`).
- With 2 check-ins a week, 36.1% of unchanged athletes' days had too few check-ins to read; with 3, 12.4%; with 5,
  0.3% (`tables.md:142-144`).

**Result: nothing proposed.** No variant beat today's rule, so no hold-out was run (`selection.json:10-13`,
`PREREGISTRATION.md:71-74`).

## What it means for the app's rule

The rule is in `apps/web/src/server/pilot/wellnessTrend.ts:37-48` and `:123-154`, set by the owner in
OD-2026-10-04-015. **Finding:** in this simulation the flag alone went up within 12 weeks for 94.8% of athletes
with no change, on average over the cells.

That is the flag's own rate. It is not how often a coach sees a card: in the app the flag speaks only with a load
jump, as Rule 7, and in the card for a load comparison that is waiting on ratings
(`PREREGISTRATION.md:117-118`; `apps/web/src/server/pilot/progressionSuggestions.ts:452-471`;
`apps/web/src/server/pilot/suggestionBoard.ts:123`). Item 8d looks at
Rule 7.

This file proposes no change. App Overwatch routes it.

## What it does not prove

- Nothing about any real athlete or gym. The centre, spreads, phi and check-in rates are choices, not readings of
  gym data (`PREREGISTRATION.md:108-109`).
- "Nothing proposed" does not mean 1.0 point is the best cut. 35 of the 44 variants could never be proposed under
  the rule (`PREREGISTRATION.md:63-67`).
- No acceptable false-flag rate has been ruled, and this run does not supply one (`PREREGISTRATION.md:60-61`).
- It cannot say whether energy or soreness is the better item: both are simulated alike
  (`PREREGISTRATION.md:110-111`).
- Energy and soreness were drawn independently. If real answers move together, the false-flag rates of "either item"
  would be lower (`PREREGISTRATION.md:100`).
- Short records and slow slides were not simulated. Every athlete had 35 full days of history, and a change was a
  lasting step (`PREREGISTRATION.md:112-116`).
