# Item 8c pre-registration: the wellness flag and its variants (to be merged before any run)

Synthetic data only. Research, not policy: a variant this proposes is a PROPOSAL. The 1.0 point, the 2
check-ins and "energy or soreness" are the owner's ruling (OD-2026-10-04-015). Nothing here changes it.

This is run (b) of the simulation plan, "wellness-flag variants including the cut". "The cut" is read as
the flag's 1.0-point cut-off. That reading is INFERRED (App Overwatch, comment 8097482222 on issue 3013).

**Seen before writing this:** item 8b's published files, in which Rule 7's energy half fired within 12
weeks on 88% to 96% of athletes with no change and a load jump always present (`exploration_rtm.json`:
3 readings a week, whole answers 1-5, no trend, no lag); and how long this code takes. No false-flag or
detection rate from this generator has been looked at.

## What is simulated

- **Athlete:** energy and soreness are two independent AR(1) processes over calendar days, unit variance,
  centred on 3 of 5, rounded to whole answers 1-5. Phi is the correlation, before rounding,
  between two readings 7/3 days apart, the spacing of items 8a and 8b.
- **Check-ins:** each day has the same chance of one check-in; both items are answered.
- **Reading:** 35 days of history, then the flag is read once a day. The day's row comes from
  `day_windows.py` and the flag's own twin, `wellness_trend.py`, checks today's settings on every row.
- **Unchanged athletes** are watched for 84 days. **Changed athletes** get a lasting shift for the worse on
  the first watched day and are watched for 14 days.

## Cells

| factor | values |
|---|---|
| check-ins a week | 2, 3, 5 |
| phi | 0, 0.3, 0.6 |
| scale points per latent SD | 0.7, 1.0, 1.3 |
| what changed (changed athletes only) | energy, soreness, both |
| by how many points, before rounding | 0.5, 1.0, 1.5 |

27 unchanged cells of 20,000 athletes; 243 changed cells of 2,000.

## Variants

Drop needed 0.75, **1.0**, 1.25, 1.5 or 2.0 points; at least **2**, 3 or 4 check-ins on each side; raised by
**either item**, energy only or soreness only. 45 in all; today's rule is in bold. Every variant is scored
on the same athletes.

## Measures

- **Falsely flagged:** the share of unchanged athletes flagged on at least one of the 84 days.
- **Found:** the share of changed athletes flagged on at least one of the first 14 days. This includes flags
  that would have come by chance, so that rate is printed beside it.
- **Days flagged:** the share of all watched days of unchanged athletes on which the flag is up.
- **By chance:** the share of unchanged athletes flagged on at least one of the first 14 days.
- Also reported, deciding nothing: found within 7 days, share of days with too few check-ins to read, and a
  paired 95% interval for found minus today's rule.

## The rule

1. A variant **beats today's rule** when, in every one of the 27 unchanged cells, its falsely-flagged rate,
   its days flagged and its by-chance rate are all no higher than today's, and its mean found rate over the
   243 changed cells is higher. Whole counts on the same athletes are compared, not intervals.
2. Among those, the highest mean found rate is proposed; then the lowest worst false rate; then the order
   listed in `run_c.VARIANTS`.
3. If none beats it, the result is **nothing proposed**, and the table of trade-offs is the result. This is
   the likely outcome. No acceptable false-flag rate has been ruled, and this run does not supply one.

**What the rule cannot do.** 35 of the 44 variants can never be proposed: with a drop of 1.0 or more they flag
only athletes and days that today's rule flags too, so they never find more. "Either item, 2+, 0.75" flags
everything today's rule flags, so it could pass only on an exact tie. That leaves the eight other variants at
0.75. So "nothing proposed" does not mean that 1.0 is the best cut, and a stricter cut can only appear in the
table of trade-offs.

A result file is read only if it holds every cell above once and no other, with all its athletes and days.

**Hold-out, once,** and only if something is proposed. `selection.json` is committed first, and must be what the rule
picks from `exploration.json`. The same cells
run on the hold-out seed. The pick is CONFIRMED if it beats today's rule there by point 1, and otherwise
FAILED, with nothing proposed and no second hold-out.

## Seeds

Each chunk of 500 athletes is seeded with the first 8 bytes, big-endian, of
`sha256("<master>|<split>|<cell key>|<chunk>")`, as in items 8a and 8b.

A trial run (`--tiny`, and the tests) uses a master seed and split names of its own, so it never shows an
athlete of the real run or of the hold-out.

| split | master seed |
|---|---|
| `benchmark` (times only) | 2026122700 |
| `exploration` | 2026122701 |
| `holdout` | 2026122702 |
| `tiny-exploration`, `tiny-holdout` (trials) | 2026122703 |

## Design calls (AI calls under OD-2026-12-11-005 and OD-2026-12-20-003)

Each needs two AI reviewers to agree. Their answers are in the pull request that adds this file.

| call | picked | other options |
|---|---|---|
| how a variant is judged | it must beat today's rule outright (App Overwatch, Q4 A) | a set highest false rate, which no ruling gives |
| what "falsely flagged" means | flagged at least once in 84 days, with days flagged and by-chance flags as further bars, because the first may be near its ceiling in many cells (item 8b, above) | the 84-day rate alone; days flagged alone |
| what "found" means | flagged within 14 days, two of the flag's own 7-day windows | within 7 days; ever |
| link between energy and soreness | independent | correlated, which would lower the false rate of "either item", so one item would find today's false-flag bars harder to meet |
| what changes | energy, soreness and both, weighing the same | both only, which would hide what is lost by dropping an item |
| mean over cells | every cell weighs the same | weights by how common each case is, which nobody has measured |
| check-in days | the same chance every day | fixed training days, which make the counts steadier |
| values of phi, spread, check-ins, effects and variants | the tables above; phi over the same range as in items 8a and 8b (0 to 0.6) and their 1 point per SD, the rest around them | wider or finer grids |

## Assumptions to read the numbers by

- The centre, spreads, phi and check-in rates are choices, not readings of any gym's data. Recheck once real
  check-ins exist.
- Energy and soreness are simulated alike, so this run cannot say which single item is better. If a one-item
  variant is picked, the result reads "one item only, which one is not determined".
- Every athlete has 35 full days of history, so the minimum is in practice a test of the recent 7 days. Athletes
  with short records are not simulated.
- A pass by point 1 can be a matter of chance where true rates are equal. The hold-out is the only guard.
- Answers stop at 1 and 5, so a shift moves the average answer by less than its size, most at 1.3 points per SD.
- The change is a step that lasts. Slow slides are not simulated.
- In the app this flag speaks only with a load jump, as Rule 7, and in the card for a load comparison that is
  waiting on ratings (`suggestionBoard.ts`). So these rates are the flag's own, not how often a coach sees a card.
- Bit-identical series on another operating system are not promised (`synth.py`).

## Changed since the approved plan (comment 8097215045 on issue 3013)

Before any run: what changes is now a factor of its own, so 243 changed cells of 2,000 athletes, not 81 of
5,000. Without it, a one-item variant could not be compared fairly with "either item". The
rule also gained two bars, days flagged and by-chance flags, so that it is harder to pass, not easier.
