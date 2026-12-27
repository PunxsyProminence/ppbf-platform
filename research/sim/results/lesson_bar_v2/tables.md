# Lesson bar v2: tables

Made by `lesson_bar_tables.py` from the result files beside it. Synthetic data; nothing here is approved.

## Every candidate that held, exploration

|  | baseline | floor | ceiling | worst false-effect rate | 95% upper | adjusted upper | holds | power, lags 5 and 8 | unstable, no effect |
|---|---|---|---|---|---|---|---|---|---|
| **pick** | record | 0.96 | 0.2 | 4.32% | 4.52% | 4.73% | yes | 31.94% | 20.66% |
|  | record | 0.98 | 0.9 | 3.34% | 3.52% | 3.70% | yes | 29.40% | 2.38% |
|  | record | 0.98 | 0.8 | 3.34% | 3.52% | 3.70% | yes | 29.40% | 2.38% |
|  | record | 0.98 | 0.7 | 3.34% | 3.52% | 3.70% | yes | 29.40% | 2.38% |
|  | record | 0.98 | 0.6 | 3.34% | 3.52% | 3.70% | yes | 29.40% | 2.43% |
|  | record | 0.98 | 0.5 | 3.33% | 3.51% | 3.69% | yes | 29.37% | 2.67% |
|  | record | 0.98 | 0.4 | 3.28% | 3.46% | 3.64% | yes | 29.00% | 4.02% |
|  | record | 0.98 | 0.3 | 2.97% | 3.14% | 3.32% | yes | 27.38% | 8.56% |
|  | record | 0.98 | 0.2 | 2.36% | 2.52% | 2.67% | yes | 22.95% | 20.66% |
|  | fresh_5 | 0.96 | 0.2 | 4.59% | 4.80% | 4.99% | yes | 22.70% | 36.54% |
|  | last_5 | 0.98 | 0.3 | 3.68% | 3.87% | 4.06% | yes | 21.80% | 29.51% |
|  | fresh_5 | 0.98 | 0.3 | 3.68% | 3.87% | 4.04% | yes | 21.80% | 31.36% |
|  | last_5 | 0.98 | 0.2 | 3.39% | 3.57% | 3.76% | yes | 19.61% | 34.28% |
|  | fresh_5 | 0.98 | 0.2 | 3.34% | 3.52% | 3.69% | yes | 19.61% | 36.54% |

## No floor and no ceiling (reference), exploration

|  | baseline | floor | ceiling | worst false-effect rate | 95% upper | adjusted upper | holds | power, lags 5 and 8 | unstable, no effect |
|---|---|---|---|---|---|---|---|---|---|
| OPEN | record | none | none | 21.78% | 22.19% | 22.59% | no | 57.70% | 2.38% |
| OPEN | last_5 | none | none | 16.50% | 16.87% | 17.23% | no | 48.51% | 2.78% |
| OPEN | fresh_5 | none | none | 16.50% | 16.87% | 17.19% | no | 48.51% | 3.18% |

## Two pairs from item 8b (reference), exploration

|  | baseline | floor | ceiling | worst false-effect rate | 95% upper | adjusted upper | holds | power, lags 5 and 8 | unstable, no effect |
|---|---|---|---|---|---|---|---|---|---|
|  | record | 0.88 | 0.2 | 11.71% | 12.03% | 12.35% | no | 46.81% | 20.66% |
|  | record | 0.96 | 0.9 | 5.93% | 6.17% | 6.40% | no | 40.04% | 2.38% |

## The pick on the hold-out, run once

Confirmed: **True**

|  | baseline | floor | ceiling | worst false-effect rate | 95% upper | adjusted upper | holds | power, lags 5 and 8 | unstable, no effect |
|---|---|---|---|---|---|---|---|---|---|
| **pick** | record | 0.96 | 0.2 | 4.46% | 4.66% | 4.87% | yes | 32.01% | 20.64% |

## The pick on the hold-out, by factor (every lag)

| factor | value | worst false-effect rate | mean power | lowest power | highest power | mean unstable, no effect | mean unstable, real effect |
|---|---|---|---|---|---|---|---|
| after | 5 | 4.46% | 32.90% | 7.36% | 64.66% | 20.64% | 20.64% |
| after | 6 | 3.98% | 30.80% | 4.54% | 65.14% | 20.64% | 20.64% |
| after | 7 | 3.25% | 28.76% | 2.76% | 64.72% | 20.64% | 20.64% |
| after | 8 | 2.77% | 27.74% | 2.18% | 66.00% | 20.64% | 20.64% |
| after | 9 | 2.63% | 27.18% | 1.34% | 67.00% | 20.64% | 20.64% |
| after | 10 | 2.33% | 26.35% | 1.08% | 67.48% | 20.64% | 20.64% |
| lag | 0 | 2.21% | 23.32% | 1.08% | 49.64% | 28.69% | 28.58% |
| lag | 3 | 3.04% | 28.47% | 1.26% | 58.42% | 21.26% | 21.30% |
| lag | 5 | 3.54% | 30.63% | 1.22% | 61.46% | 17.49% | 17.50% |
| lag | 8 | 4.46% | 33.40% | 1.60% | 67.48% | 15.10% | 15.18% |
| chances | 2 | 1.04% | 14.39% | 1.08% | 43.36% | 7.88% | 7.93% |
| chances | 10 | 4.46% | 43.52% | 20.54% | 67.48% | 33.40% | 33.34% |
| level | 0.9 | 4.46% | 26.91% | 1.08% | 63.78% | 21.14% | 21.12% |
| level | 0.95 | 1.34% | 31.00% | 1.52% | 67.48% | 20.13% | 20.16% |
| phi | 0.0 | 1.93% | 28.27% | 1.08% | 67.48% | 18.29% | 18.26% |
| phi | 0.3 | 3.23% | 28.94% | 1.82% | 64.18% | 20.35% | 20.34% |
| phi | 0.6 | 4.46% | 29.66% | 2.94% | 59.04% | 23.27% | 23.32% |
| trend | 0.0 | 0.72% | 19.78% | 1.08% | 44.62% | 19.51% | 19.46% |
| trend | 0.02 | 1.69% | 28.11% | 3.90% | 55.02% | 20.22% | 20.31% |
| trend | 0.05 | 4.46% | 38.97% | 10.26% | 67.48% | 22.18% | 22.15% |

## What ties do to the pick's ceiling (no-effect baselines, exploration)

| chances | baselines | lessons | flat | refused by the engine's tau-a | by tau-b |
|---|---|---|---|---|---|
| 2 | tied | 2880000 | 389163 | 227338 (7.89%) | 1170054 (40.63%) |
| 10 | tied | 2880000 | 5245 | 938064 (32.57%) | 1311820 (45.55%) |

## Sensitivity, at the pick (reported, deciding nothing)

Effect rates over the change's cells, and the 95% bounds of the highest one. `falls_to` rows have a real effect, so they give power. Any look: an effect at any look from 5 to 12 after points, in one cell.

| change | cells | lowest | mean | highest | its 95% upper | cells above 5% | any look, highest | its 95% lower | its 95% upper |
|---|---|---|---|---|---|---|---|---|---|
| base | 192 | 0.00% | 0.24% | 3.50% | 3.69% | 0 | 4.67% | 4.47% | 4.88% |
| chances_5 | 96 | 0.00% | 0.20% | 1.95% | 2.09% | 0 | 2.50% | 2.36% | 2.66% |
| sd_half | 192 | 0.00% | 0.03% | 0.57% | 0.65% | 0 | 0.69% | 0.62% | 0.78% |
| level_85 | 96 | 0.00% | 1.05% | 6.96% | 7.21% | 5 | 9.59% | 9.30% | 9.88% |
| trend_10 | 96 | 0.01% | 2.36% | 11.12% | 11.43% | 14 | 15.90% | 15.54% | 16.26% |
| per_week_1 | 192 | 0.00% | 0.26% | 3.72% | 3.91% | 0 | 4.85% | 4.64% | 5.06% |
| per_week_3 | 192 | 0.00% | 0.33% | 4.95% | 5.17% | 0 | 6.38% | 6.15% | 6.63% |
| observer_80 | 192 | 0.01% | 6.19% | 22.26% | 22.68% | 90 | 29.93% | 29.48% | 30.38% |
| observer_60 | 192 | 1.17% | 26.67% | 59.55% | 60.03% | 139 | 64.24% | 63.77% | 64.71% |
| falls_to_70 | 192 | 0.02% | 10.33% | 36.12% | 37.46% |  | 43.66% | 42.29% | 45.04% |
| falls_to_20 | 192 | 26.32% | 57.31% | 79.46% | 80.56% |  | 82.00% | 80.91% | 83.04% |

## Change of coach

| run | cells | same coach at or below 5% | pushed above 5% | worst, same coach | worst, changed coach | largest rise | reading |
|---|---|---|---|---|---|---|---|
| coach_change_60 | 192 | 192 | 139 | 3.50% | 59.55% | 59.26% | keep |
| coach_change_80 | 192 | 192 | 90 | 3.50% | 22.26% | 19.69% | keep |

## The pick beside two other holders (looked at afterwards, not part of the rule)

The same baseline. Highest false-effect rate in each change, and mean power in the `falls_to` columns.

| floor | ceiling | base | chances_5 | sd_half | level_85 | trend_10 | per_week_1 | per_week_3 | observer_80 | observer_60 | falls_to_70 | falls_to_20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.96 | 0.2 | 3.50% | 1.95% | 0.57% | 6.96% | 11.12% | 3.72% | 4.95% | 22.26% | 59.55% | 10.33% | 57.31% |
| 0.98 | 0.6 | 2.79% | 1.08% | 0.29% | 6.06% | 10.69% | 3.30% | 3.42% | 20.78% | 66.03% | 9.23% | 66.18% |
| 0.98 | 0.2 | 1.97% | 0.83% | 0.21% | 4.06% | 6.83% | 2.25% | 2.48% | 14.22% | 45.53% | 6.42% | 49.34% |

The same three, counting an effect at any look from 5 to 12 after points: the highest cell in each change.

| floor | ceiling | base | chances_5 | sd_half | level_85 | trend_10 | per_week_1 | per_week_3 | observer_80 | observer_60 | falls_to_70 | falls_to_20 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.96 | 0.2 | 4.67% | 2.50% | 0.69% | 9.59% | 15.90% | 4.85% | 6.38% | 29.93% | 64.24% | 43.66% | 82.00% |
| 0.98 | 0.6 | 3.52% | 1.38% | 0.35% | 7.89% | 14.97% | 3.91% | 4.44% | 27.47% | 73.96% | 51.70% | 95.66% |
| 0.98 | 0.2 | 2.48% | 1.07% | 0.25% | 5.29% | 9.56% | 2.69% | 3.23% | 18.82% | 53.23% | 34.50% | 73.68% |

The same three on the hold-out. Only the pick was tested there; the other two rows are for information.

|  | baseline | floor | ceiling | worst false-effect rate | 95% upper | adjusted upper | holds | power, lags 5 and 8 | unstable, no effect |
|---|---|---|---|---|---|---|---|---|---|
|  | record | 0.96 | 0.2 | 4.46% | 4.66% | 4.87% | yes | 32.01% | 20.64% |
|  | record | 0.98 | 0.6 | 3.47% | 3.66% | 3.84% | yes | 29.39% | 2.42% |
|  | record | 0.98 | 0.2 | 2.48% | 2.64% | 2.80% | yes | 22.99% | 20.64% |
