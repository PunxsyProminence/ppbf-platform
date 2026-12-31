# Repeated lessons: tables

Made by `repeat_lesson_tables.py` from the result files beside it, after the runner's own check of every file. **Synthetic data; no rate here is a forecast for a gym, and nothing is adopted.** The rule, the cells and the words are in `PREREGISTRATION.md`.

Unless a table says otherwise: options 1 to 4 are the hold-out and option 0 the exploration, all at 8 sessions. "As built" and "off" are the one-fault rule; only "as built" decides. False rates are of athletes who had a lesson looked at in one year; reach is of all athletes, in two years.

## 1. The rule, for every option and delay

The worst cell is the one with the highest one-sided 95% bound. The result with the rule off decides nothing.

| option | delay | run | one-fault rule | result | deciding cells | cells at the cap | worst cell, `likely_worked` | worst cell, `worked_replicated` | mean reach, `improved_after` | mean reach, `likely_worked` | mean reach, `worked_replicated` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 3 | exploration | as built | never given | 444 | 0 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.00% | 0.00% |
| 0 | 3 | exploration | off | never given | 444 | 0 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 33.27% | 0.00% | 0.00% |
| 0 | 8 | exploration | as built | never given | 444 | 0 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.00% | 0.00% |
| 0 | 8 | exploration | off | holds | 444 | 0 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5000 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 33.27% | 0.00% | 0.00% |
| 1 | 3 | exploration | as built | holds | 444 | 0 | 2 of 5000 = 0.04%; bound 0.12%; 0.01% of all 15459 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.52% | 0.10% |
| 1 | 3 | exploration | off | holds | 444 | 0 | 7 of 5000 = 0.14%; bound 0.26%; 0.13% of all 5301 | 2 of 5000 = 0.04%; bound 0.12%; 0.04% of all 5089 | 33.27% | 6.31% | 2.86% |
| 1 | 8 | exploration | as built | holds | 444 | 0 | 2 of 5000 = 0.04%; bound 0.12%; 0.04% of all 5204 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.52% | 0.10% |
| 1 | 8 | exploration | off | holds | 444 | 0 | 13 of 5000 = 0.26%; bound 0.41%; 0.26% of all 5000 | 4 of 5000 = 0.08%; bound 0.18%; 0.08% of all 5000 | 33.28% | 6.31% | 2.86% |
| 2 | 3 | exploration | as built | holds | 444 | 0 | 4 of 5000 = 0.08%; bound 0.18%; 0.07% of all 5798 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.78% | 0.26% |
| 2 | 3 | exploration | off | holds | 444 | 0 | 18 of 5000 = 0.36%; bound 0.53%; 0.30% of all 6066 | 4 of 5000 = 0.08%; bound 0.18%; 0.08% of all 5000 | 33.27% | 6.91% | 3.55% |
| 2 | 8 | exploration | as built | holds | 444 | 0 | 5 of 5000 = 0.10%; bound 0.21%; 0.09% of all 5798 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5124 | 6.80% | 0.78% | 0.26% |
| 2 | 8 | exploration | off | holds | 444 | 0 | 25 of 5000 = 0.50%; bound 0.69%; 0.41% of all 6066 | 6 of 5000 = 0.12%; bound 0.23%; 0.12% of all 5000 | 33.28% | 6.91% | 3.55% |
| 3 | 3 | exploration | as built | holds | 636 | 0 | 1 of 5000 = 0.02%; bound 0.09%; 0.01% of all 6966 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5148 | 9.91% | 0.39% | 0.01% |
| 3 | 3 | exploration | off | holds | 636 | 0 | 5 of 5000 = 0.10%; bound 0.21%; 0.10% of all 5184 | 2 of 5000 = 0.04%; bound 0.12%; 0.04% of all 5184 | 29.35% | 2.93% | 0.22% |
| 3 | 8 | exploration | as built | holds | 636 | 0 | 3 of 5000 = 0.06%; bound 0.15%; 0.06% of all 5147 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5148 | 11.17% | 0.55% | 0.01% |
| 3 | 8 | exploration | off | holds | 636 | 0 | 11 of 5000 = 0.22%; bound 0.36%; 0.15% of all 7463 | 3 of 5000 = 0.06%; bound 0.15%; 0.06% of all 5184 | 32.13% | 4.41% | 0.43% |
| 4 | 3 | exploration | as built | holds | 984 | 0 | 3 of 5000 = 0.06%; bound 0.15%; 0.05% of all 6371 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5015 | 13.18% | 2.15% | 0.23% |
| 4 | 3 | exploration | off | holds | 984 | 0 | 20 of 5000 = 0.40%; bound 0.58%; 0.40% of all 5042 | 3 of 5000 = 0.06%; bound 0.15%; 0.06% of all 5038 | 52.73% | 17.24% | 4.00% |
| 4 | 8 | exploration | as built | holds | 984 | 0 | 6 of 5000 = 0.12%; bound 0.23%; 0.12% of all 5106 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5000 | 14.97% | 2.87% | 0.31% |
| 4 | 8 | exploration | off | holds | 984 | 0 | 43 of 5000 = 0.86%; bound 1.10%; 0.85% of all 5042 | 9 of 5000 = 0.18%; bound 0.31%; 0.18% of all 5042 | 58.28% | 23.00% | 5.08% |
| 1 | 8 | hold-out | as built | holds | 444 | 0 | 2 of 5000 = 0.04%; bound 0.12%; 0.02% of all 9663 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5123 | 6.82% | 0.54% | 0.11% |
| 1 | 8 | hold-out | off | holds | 444 | 0 | 11 of 5000 = 0.22%; bound 0.36%; 0.22% of all 5001 | 2 of 5000 = 0.04%; bound 0.12%; 0.04% of all 5044 | 33.49% | 6.39% | 2.90% |
| 2 | 8 | hold-out | as built | holds | 444 | 0 | 4 of 5000 = 0.08%; bound 0.18%; 0.07% of all 5812 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 6401 | 6.82% | 0.75% | 0.25% |
| 2 | 8 | hold-out | off | holds | 444 | 0 | 27 of 5000 = 0.54%; bound 0.74%; 0.45% of all 6038 | 3 of 5000 = 0.06%; bound 0.15%; 0.06% of all 5001 | 33.49% | 6.98% | 3.51% |
| 3 | 8 | hold-out | as built | holds | 636 | 0 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5000 | 0 of 5000 = 0.00%; bound 0.05%; 0.00% of all 5001 | 11.19% | 0.54% | 0.02% |
| 3 | 8 | hold-out | off | holds | 636 | 0 | 14 of 5000 = 0.28%; bound 0.43%; 0.19% of all 7504 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 5001 | 32.10% | 4.40% | 0.43% |
| 4 | 8 | hold-out | as built | holds | 984 | 0 | 9 of 5000 = 0.18%; bound 0.31%; 0.18% of all 5001 | 1 of 5000 = 0.02%; bound 0.09%; 0.02% of all 6176 | 14.94% | 2.84% | 0.29% |
| 4 | 8 | hold-out | off | holds | 984 | 0 | 38 of 5000 = 0.76%; bound 0.99%; 0.75% of all 5039 | 8 of 5000 = 0.16%; bound 0.28%; 0.16% of all 5041 | 58.38% | 22.92% | 5.10% |

## 2. The cell with the most false labels, by name

`improved_after` is not a deciding label: its false rates are shown because the one-fault rule guards it too. A row is left out when no cell had a false one.

| option | delay | run | one-fault rule | label | false | bound | cells over 5% | cell |
|---|---|---|---|---|---|---|---|---|
| 0 | 3 | exploration | as built | improved_after | 174 of 5000 = 3.48% | 3.93% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, waits True |
| 0 | 3 | exploration | off | improved_after | 282 of 5000 = 5.64% | 6.20% | 2 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 0 | 8 | exploration | as built | improved_after | 203 of 5000 = 4.06% | 4.54% | 0 of 444 | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 0 | 8 | exploration | off | improved_after | 392 of 5000 = 7.84% | 8.49% | 29 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 0 | 8 | exploration | off | likely_worked | 1 of 5000 = 0.02% | 0.09% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.1, lasts 56 |
| 1 | 3 | exploration | as built | improved_after | 174 of 5000 = 3.48% | 3.93% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, waits True |
| 1 | 3 | exploration | as built | likely_worked | 2 of 5000 = 0.04% | 0.12% | 0 of 444 | story goes_fast, chances 2, level 0.9, phi 0.6, trained 0.33, works none, waits True |
| 1 | 3 | exploration | off | improved_after | 282 of 5000 = 5.64% | 6.20% | 2 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 1 | 3 | exploration | off | likely_worked | 7 of 5000 = 0.14% | 0.26% | 0 of 444 | story steady, chances 10, level 0.9, phi 0.6, trained 0.33, works not_first, effect 0.1, lasts 56 |
| 1 | 3 | exploration | off | worked_replicated | 2 of 5000 = 0.04% | 0.12% | 0 of 444 | story steady, chances 2, level 0.9, phi 0.6, trained 0.33, works not_first, effect 0.1, lasts 56 |
| 1 | 8 | exploration | as built | improved_after | 203 of 5000 = 4.06% | 4.54% | 0 of 444 | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 1 | 8 | exploration | as built | likely_worked | 2 of 5000 = 0.04% | 0.12% | 0 of 444 | story goes_slow, chances 2, level 0.95, phi 0.0, trained 0.33, works none |
| 1 | 8 | exploration | off | improved_after | 392 of 5000 = 7.84% | 8.49% | 29 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 1 | 8 | exploration | off | likely_worked | 13 of 5000 = 0.26% | 0.41% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.5, lasts 56 |
| 1 | 8 | exploration | off | worked_replicated | 4 of 5000 = 0.08% | 0.18% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.5, lasts 56 |
| 2 | 3 | exploration | as built | improved_after | 174 of 5000 = 3.48% | 3.93% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, waits True |
| 2 | 3 | exploration | as built | likely_worked | 4 of 5000 = 0.08% | 0.18% | 0 of 444 | story steady, trend 0.05, chances 2, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 3 | exploration | off | improved_after | 282 of 5000 = 5.64% | 6.20% | 2 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 2 | 3 | exploration | off | likely_worked | 18 of 5000 = 0.36% | 0.53% | 0 of 444 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 3 | exploration | off | worked_replicated | 4 of 5000 = 0.08% | 0.18% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.1, lasts 56 |
| 2 | 8 | exploration | as built | improved_after | 203 of 5000 = 4.06% | 4.54% | 0 of 444 | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 2 | 8 | exploration | as built | likely_worked | 5 of 5000 = 0.10% | 0.21% | 0 of 444 | story steady, trend 0.05, chances 2, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 8 | exploration | off | improved_after | 392 of 5000 = 7.84% | 8.49% | 29 of 444 | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 2 | 8 | exploration | off | likely_worked | 25 of 5000 = 0.50% | 0.69% | 0 of 444 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 8 | exploration | off | worked_replicated | 6 of 5000 = 0.12% | 0.23% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.5, lasts 56 |
| 3 | 3 | exploration | as built | improved_after | 144 of 5000 = 2.88% | 3.30% | 0 of 636 | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none |
| 3 | 3 | exploration | as built | likely_worked | 1 of 5000 = 0.02% | 0.09% | 0 of 636 | story steady, trend 0.05, chances 2, level 0.9, phi 0.0, trained 0.33, works first, effect 0.1, spread 0.0 |
| 3 | 3 | exploration | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 636 | story steady, trend 0.05, chances 2, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.5, spread 0.0 |
| 3 | 3 | exploration | off | improved_after | 288 of 5000 = 5.76% | 6.33% | 9 of 636 | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.67, works none |
| 3 | 3 | exploration | off | likely_worked | 5 of 5000 = 0.10% | 0.21% | 0 of 636 | story coach_80, chances 10, level 0.9, phi 0.6, trained 0.33, works not_third, effect 0.1, spread 0.0 |
| 3 | 3 | exploration | off | worked_replicated | 2 of 5000 = 0.04% | 0.12% | 0 of 636 | story coach_80, chances 10, level 0.9, phi 0.6, trained 0.33, works not_third, effect 0.1, spread 0.0 |
| 3 | 8 | exploration | as built | improved_after | 223 of 5000 = 4.46% | 4.97% | 0 of 636 | story goes_slow, chances 2, level 0.95, phi 0.0, trained 0.33, works none |
| 3 | 8 | exploration | as built | likely_worked | 3 of 5000 = 0.06% | 0.15% | 0 of 636 | story goes_slow, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 3 | 8 | exploration | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 636 | story steady, trend 0.05, chances 2, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.5, spread 0.0 |
| 3 | 8 | exploration | off | improved_after | 453 of 5000 = 9.06% | 9.75% | 35 of 636 | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.67, works none |
| 3 | 8 | exploration | off | likely_worked | 11 of 5000 = 0.22% | 0.36% | 0 of 636 | story steady, trend 0.05, chances 10, level 0.9, phi 0.6, trained 0.33, works not_third, effect 0.1, spread 0.0 |
| 3 | 8 | exploration | off | worked_replicated | 3 of 5000 = 0.06% | 0.15% | 0 of 636 | story coach_80, chances 10, level 0.9, phi 0.6, trained 0.33, works not_third, effect 0.1, spread 0.0 |
| 4 | 3 | exploration | as built | improved_after | 233 of 5000 = 4.66% | 5.18% | 0 of 984 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12, waits True |
| 4 | 3 | exploration | as built | likely_worked | 3 of 5000 = 0.06% | 0.15% | 0 of 984 | story goes_fast, chances 2, level 0.95, phi 0.3, trained 0.33, works none, onset 12, together True, waits True |
| 4 | 3 | exploration | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 984 | story steady, trend 0.05, chances 2, level 0.95, phi 0.0, trained 0.33, works not_first, effect 0.1, onset 12 |
| 4 | 3 | exploration | off | improved_after | 387 of 5000 = 7.74% | 8.38% | 120 of 984 | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.33, works none, onset 12 |
| 4 | 3 | exploration | off | likely_worked | 20 of 5000 = 0.40% | 0.58% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, onset 12 |
| 4 | 3 | exploration | off | worked_replicated | 3 of 5000 = 0.06% | 0.15% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.1, onset 12 |
| 4 | 8 | exploration | as built | improved_after | 424 of 5000 = 8.48% | 9.15% | 49 of 984 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | 8 | exploration | as built | likely_worked | 6 of 5000 = 0.12% | 0.23% | 0 of 984 | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none, onset 12 |
| 4 | 8 | exploration | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 984 | story steady, chances 2, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.1, onset 12 |
| 4 | 8 | exploration | off | improved_after | 654 of 5000 = 13.08% | 13.88% | 216 of 984 | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.67, works none, onset 12 |
| 4 | 8 | exploration | off | likely_worked | 43 of 5000 = 0.86% | 1.10% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, onset 12 |
| 4 | 8 | exploration | off | worked_replicated | 9 of 5000 = 0.18% | 0.31% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.1, onset 12 |
| 1 | 8 | hold-out | as built | improved_after | 213 of 5000 = 4.26% | 4.76% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 1 | 8 | hold-out | as built | likely_worked | 2 of 5000 = 0.04% | 0.12% | 0 of 444 | story goes_fast, chances 2, level 0.9, phi 0.3, trained 0.33, works none |
| 1 | 8 | hold-out | off | improved_after | 355 of 5000 = 7.10% | 7.72% | 28 of 444 | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.67, works none |
| 1 | 8 | hold-out | off | likely_worked | 11 of 5000 = 0.22% | 0.36% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.5, lasts 56 |
| 1 | 8 | hold-out | off | worked_replicated | 2 of 5000 = 0.04% | 0.12% | 0 of 444 | story coach_80, chances 10, level 0.95, phi 0.0, trained 0.33, works not_first, effect 0.1, lasts 56 |
| 2 | 8 | hold-out | as built | improved_after | 213 of 5000 = 4.26% | 4.76% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 2 | 8 | hold-out | as built | likely_worked | 4 of 5000 = 0.08% | 0.18% | 0 of 444 | story steady, trend 0.05, chances 2, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 8 | hold-out | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 444 | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.67, works none |
| 2 | 8 | hold-out | off | improved_after | 355 of 5000 = 7.10% | 7.72% | 28 of 444 | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.67, works none |
| 2 | 8 | hold-out | off | likely_worked | 27 of 5000 = 0.54% | 0.74% | 0 of 444 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, lasts 56 |
| 2 | 8 | hold-out | off | worked_replicated | 3 of 5000 = 0.06% | 0.15% | 0 of 444 | story steady, chances 10, level 0.95, phi 0.6, trained 0.33, works not_first, effect 0.5, lasts 56 |
| 3 | 8 | hold-out | as built | improved_after | 224 of 5000 = 4.48% | 4.99% | 0 of 636 | story goes_slow, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 3 | 8 | hold-out | as built | likely_worked | 1 of 5000 = 0.02% | 0.09% | 0 of 636 | story steady, chances 2, level 0.9, phi 0.0, trained 0.33, works first, effect 0.1 |
| 3 | 8 | hold-out | off | improved_after | 452 of 5000 = 9.04% | 9.73% | 34 of 636 | story goes_fast, chances 10, level 0.95, phi 0.3, trained 0.67, works none |
| 3 | 8 | hold-out | off | likely_worked | 14 of 5000 = 0.28% | 0.43% | 0 of 636 | story steady, trend 0.05, chances 10, level 0.9, phi 0.6, trained 0.33, works first, effect 0.1, spread 0.0 |
| 3 | 8 | hold-out | off | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 636 | story steady, chances 10, level 0.9, phi 0.0, trained 0.33, works not_first, effect 0.1, spread 0.0 |
| 4 | 8 | hold-out | as built | improved_after | 435 of 5000 = 8.70% | 9.38% | 48 of 984 | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | 8 | hold-out | as built | likely_worked | 9 of 5000 = 0.18% | 0.31% | 0 of 984 | story goes_slow, chances 2, level 0.95, phi 0.3, trained 0.33, works none, onset 12 |
| 4 | 8 | hold-out | as built | worked_replicated | 1 of 5000 = 0.02% | 0.09% | 0 of 984 | story steady, trend 0.05, chances 2, level 0.9, phi 0.6, trained 0.33, works not_third, effect 0.1 |
| 4 | 8 | hold-out | off | improved_after | 661 of 5000 = 13.22% | 14.03% | 212 of 984 | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.67, works none, onset 12 |
| 4 | 8 | hold-out | off | likely_worked | 38 of 5000 = 0.76% | 0.99% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works first, effect 0.1, onset 12 |
| 4 | 8 | hold-out | off | worked_replicated | 8 of 5000 = 0.16% | 0.28% | 0 of 984 | story steady, trend 0.05, chances 10, level 0.95, phi 0.6, trained 0.33, works not_third, effect 0.1, onset 12 |

## 3. Reach, by what was varied

**`improved_after`, one-fault rule as built**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 6.80% | 6.82% | 6.82% | 11.19% | 14.94% |
| the highest cell |  | 50.35% | 49.05% | 49.05% | 62.00% | 87.20% |
| cells where nobody got it |  | 45 of 192 | 41 of 192 | 41 of 192 | 30 of 384 | 66 of 384 |
| effect | 0.1 | 21.02% | 21.00% | 21.00% | 35.17% | 43.65% |
| effect | 0.3 | 4.87% | 4.94% | 4.94% | 7.78% | 12.52% |
| effect | 0.5 | 1.15% | 1.16% | 1.16% | 1.63% | 3.14% |
| effect | 0.7 | 0.16% | 0.17% | 0.17% | 0.21% | 0.46% |
| lasts | 8 weeks | 6.79% | 6.83% | 6.83% | 12.63% | 14.92% |
| lasts | for good | 6.81% | 6.80% | 6.80% | 9.75% | 14.96% |
| chances | 2 | 13.91% | 13.75% | 13.75% | 13.94% | 28.51% |
| chances | 5 | 4.99% | 5.16% | 5.16% | 12.64% | 12.31% |
| chances | 10 | 1.50% | 1.54% | 1.54% | 7.00% | 4.00% |
| trained | 0.33 | 9.01% | 9.04% | 9.04% | 11.76% | 19.31% |
| trained | 0.67 | 4.60% | 4.60% | 4.60% | 10.63% | 10.58% |
| phi | 0.0 | 6.52% | 6.59% | 6.59% | 10.46% | 14.25% |
| phi | 0.6 | 7.08% | 7.04% | 7.04% | 11.92% | 15.63% |
| level | 0.9 | 6.69% | 6.74% | 6.74% | 11.15% | 14.81% |
| level | 0.95 | 6.91% | 6.89% | 6.89% | 11.24% | 15.07% |
| spread | 0.0 |  |  |  | 13.27% |  |
| spread | 1.0 |  |  |  | 9.12% |  |
| onset | 0 |  |  |  |  | 14.41% |
| onset | 12 |  |  |  |  | 15.47% |

**`improved_after`, one-fault rule off**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 33.27% | 33.49% | 33.49% | 32.10% | 58.38% |
| the highest cell |  | 73.75% | 73.25% | 73.25% | 93.90% | 98.20% |
| cells where nobody got it |  | 0 of 192 | 0 of 192 | 0 of 192 | 0 of 384 | 0 of 384 |
| effect | 0.1 | 64.29% | 64.44% | 64.44% | 68.07% | 94.39% |
| effect | 0.3 | 41.83% | 42.27% | 42.27% | 38.73% | 76.83% |
| effect | 0.5 | 20.69% | 20.95% | 20.96% | 17.09% | 46.56% |
| effect | 0.7 | 6.27% | 6.28% | 6.28% | 4.49% | 15.75% |
| lasts | 8 weeks | 33.29% | 33.49% | 33.50% | 34.72% | 58.35% |
| lasts | for good | 33.25% | 33.48% | 33.48% | 29.47% | 58.42% |
| chances | 2 | 26.36% | 26.53% | 26.54% | 19.06% | 46.48% |
| chances | 5 | 35.21% | 35.40% | 35.41% | 33.53% | 61.11% |
| chances | 10 | 38.24% | 38.52% | 38.52% | 43.70% | 67.55% |
| trained | 0.33 | 33.43% | 33.51% | 33.51% | 32.72% | 58.48% |
| trained | 0.67 | 33.11% | 33.46% | 33.47% | 31.47% | 58.28% |
| phi | 0.0 | 33.76% | 33.98% | 33.98% | 31.16% | 57.44% |
| phi | 0.6 | 32.78% | 32.99% | 32.99% | 33.03% | 59.32% |
| level | 0.9 | 31.77% | 31.99% | 32.00% | 31.03% | 55.85% |
| level | 0.95 | 34.77% | 34.98% | 34.98% | 33.16% | 60.92% |
| spread | 0.0 |  |  |  | 35.08% |  |
| spread | 1.0 |  |  |  | 29.11% |  |
| onset | 0 |  |  |  |  | 56.77% |
| onset | 12 |  |  |  |  | 59.99% |

**`likely_worked`, one-fault rule as built**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 0.00% | 0.54% | 0.75% | 0.54% | 2.84% |
| the highest cell |  | 0.00% | 13.05% | 20.60% | 6.50% | 39.75% |
| cells where nobody got it |  | 192 of 192 | 156 of 192 | 155 of 192 | 253 of 384 | 206 of 384 |
| effect | 0.1 | 0.00% | 2.04% | 2.85% | 2.08% | 10.54% |
| effect | 0.3 | 0.00% | 0.10% | 0.17% | 0.08% | 0.77% |
| effect | 0.5 | 0.00% | 0.00% | 0.00% | 0.00% | 0.04% |
| effect | 0.7 | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% |
| lasts | 8 weeks | 0.00% | 1.07% | 1.51% | 0.65% | 2.82% |
| lasts | for good | 0.00% | 0.00% | 0.00% | 0.43% | 2.85% |
| chances | 2 | 0.00% | 1.13% | 1.82% | 0.58% | 6.33% |
| chances | 5 | 0.00% | 0.42% | 0.39% | 0.74% | 1.92% |
| chances | 10 | 0.00% | 0.06% | 0.05% | 0.31% | 0.27% |
| trained | 0.33 | 0.00% | 0.79% | 1.10% | 0.62% | 3.98% |
| trained | 0.67 | 0.00% | 0.29% | 0.41% | 0.46% | 1.69% |
| phi | 0.0 | 0.00% | 0.53% | 0.73% | 0.48% | 2.72% |
| phi | 0.6 | 0.00% | 0.54% | 0.77% | 0.61% | 2.96% |
| level | 0.9 | 0.00% | 0.60% | 0.70% | 0.48% | 2.63% |
| level | 0.95 | 0.00% | 0.47% | 0.81% | 0.60% | 3.05% |
| spread | 0.0 |  |  |  | 0.80% |  |
| spread | 1.0 |  |  |  | 0.28% |  |
| onset | 0 |  |  |  |  | 2.48% |
| onset | 12 |  |  |  |  | 3.20% |

**`likely_worked`, one-fault rule off**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 0.00% | 6.39% | 6.98% | 4.40% | 22.92% |
| the highest cell |  | 0.00% | 54.00% | 49.10% | 46.70% | 76.10% |
| cells where nobody got it |  | 192 of 192 | 108 of 192 | 106 of 192 | 148 of 384 | 20 of 384 |
| effect | 0.1 | 0.00% | 17.97% | 19.38% | 13.47% | 57.03% |
| effect | 0.3 | 0.00% | 6.40% | 7.13% | 3.46% | 26.48% |
| effect | 0.5 | 0.00% | 1.13% | 1.32% | 0.61% | 7.38% |
| effect | 0.7 | 0.00% | 0.04% | 0.07% | 0.04% | 0.78% |
| lasts | 8 weeks | 0.00% | 12.77% | 13.95% | 5.36% | 22.98% |
| lasts | for good | 0.00% | 0.00% | 0.00% | 3.44% | 22.85% |
| chances | 2 | 0.00% | 3.09% | 5.30% | 0.95% | 14.61% |
| chances | 5 | 0.00% | 7.56% | 7.57% | 3.96% | 25.36% |
| chances | 10 | 0.00% | 8.51% | 8.06% | 8.28% | 28.78% |
| trained | 0.33 | 0.00% | 6.37% | 7.03% | 4.97% | 23.04% |
| trained | 0.67 | 0.00% | 6.40% | 6.92% | 3.82% | 22.80% |
| phi | 0.0 | 0.00% | 7.15% | 7.49% | 4.44% | 23.98% |
| phi | 0.6 | 0.00% | 5.62% | 6.47% | 4.35% | 21.86% |
| level | 0.9 | 0.00% | 6.47% | 6.55% | 4.31% | 21.50% |
| level | 0.95 | 0.00% | 6.30% | 7.40% | 4.48% | 24.34% |
| spread | 0.0 |  |  |  | 6.69% |  |
| spread | 1.0 |  |  |  | 2.10% |  |
| onset | 0 |  |  |  |  | 20.65% |
| onset | 12 |  |  |  |  | 25.18% |

**`worked_replicated`, one-fault rule as built**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 0.00% | 0.11% | 0.25% | 0.02% | 0.29% |
| the highest cell |  | 0.00% | 3.70% | 9.65% | 0.40% | 8.55% |
| cells where nobody got it |  | 192 of 192 | 169 of 192 | 169 of 192 | 337 of 384 | 291 of 384 |
| effect | 0.1 | 0.00% | 0.42% | 0.99% | 0.06% | 1.15% |
| effect | 0.3 | 0.00% | 0.01% | 0.01% | 0.00% | 0.03% |
| effect | 0.5 | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% |
| effect | 0.7 | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% |
| lasts | 8 weeks | 0.00% | 0.22% | 0.50% | 0.02% | 0.29% |
| lasts | for good | 0.00% | 0.00% | 0.00% | 0.01% | 0.30% |
| chances | 2 | 0.00% | 0.25% | 0.68% | 0.01% | 0.73% |
| chances | 5 | 0.00% | 0.07% | 0.07% | 0.03% | 0.14% |
| chances | 10 | 0.00% | 0.00% | 0.00% | 0.01% | 0.01% |
| trained | 0.33 | 0.00% | 0.17% | 0.38% | 0.02% | 0.44% |
| trained | 0.67 | 0.00% | 0.04% | 0.12% | 0.01% | 0.14% |
| phi | 0.0 | 0.00% | 0.09% | 0.23% | 0.01% | 0.28% |
| phi | 0.6 | 0.00% | 0.12% | 0.27% | 0.02% | 0.30% |
| level | 0.9 | 0.00% | 0.12% | 0.20% | 0.01% | 0.26% |
| level | 0.95 | 0.00% | 0.09% | 0.30% | 0.02% | 0.33% |
| spread | 0.0 |  |  |  | 0.02% |  |
| spread | 1.0 |  |  |  | 0.01% |  |
| onset | 0 |  |  |  |  | 0.19% |
| onset | 12 |  |  |  |  | 0.39% |

**`worked_replicated`, one-fault rule off**

|  |  | option 0 | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| every cell of row 3 |  | 0.00% | 2.90% | 3.51% | 0.43% | 5.10% |
| the highest cell |  | 0.00% | 39.10% | 33.95% | 9.65% | 31.05% |
| cells where nobody got it |  | 192 of 192 | 126 of 192 | 123 of 192 | 259 of 384 | 104 of 384 |
| effect | 0.1 | 0.00% | 9.40% | 11.39% | 1.53% | 15.73% |
| effect | 0.3 | 0.00% | 2.05% | 2.47% | 0.19% | 4.13% |
| effect | 0.5 | 0.00% | 0.16% | 0.19% | 0.01% | 0.53% |
| effect | 0.7 | 0.00% | 0.00% | 0.00% | 0.00% | 0.02% |
| lasts | 8 weeks | 0.00% | 5.81% | 7.03% | 0.50% | 5.10% |
| lasts | for good | 0.00% | 0.00% | 0.00% | 0.37% | 5.10% |
| chances | 2 | 0.00% | 0.90% | 2.90% | 0.03% | 2.70% |
| chances | 5 | 0.00% | 3.73% | 3.93% | 0.30% | 6.02% |
| chances | 10 | 0.00% | 4.07% | 3.71% | 0.97% | 6.59% |
| trained | 0.33 | 0.00% | 2.90% | 3.53% | 0.55% | 5.11% |
| trained | 0.67 | 0.00% | 2.90% | 3.50% | 0.31% | 5.10% |
| phi | 0.0 | 0.00% | 3.41% | 3.87% | 0.47% | 5.93% |
| phi | 0.6 | 0.00% | 2.39% | 3.16% | 0.39% | 4.27% |
| level | 0.9 | 0.00% | 2.55% | 2.95% | 0.49% | 5.43% |
| level | 0.95 | 0.00% | 3.25% | 4.08% | 0.38% | 4.78% |
| spread | 0.0 |  |  |  | 0.70% |  |
| spread | 1.0 |  |  |  | 0.16% |  |
| onset | 0 |  |  |  |  | 3.61% |
| onset | 12 |  |  |  |  | 6.60% |

## 4. Reach by effect, chances and trained share, with the middle week

`likely_worked`, the mean over the other values, and the week by which half of those who truly got it had it.

**One-fault rule as built** (option 0: never)

| share after the lesson | chances | trained share | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| 0.1 | 2 | 0.33 | 5.70% (week 38) | 9.28% (week 22) | 3.18% (week 26) | 29.45% (week 19) |
| 0.1 | 2 | 0.67 | 2.79% (week 36) | 4.34% (week 23) | 1.16% (week 58) | 16.82% (week 19) |
| 0.1 | 5 | 0.33 | 2.74% (week 35) | 2.68% (week 23) | 2.86% (week 14) | 12.44% (week 19) |
| 0.1 | 5 | 0.67 | 0.51% (week 32) | 0.38% (week 23) | 2.83% (week 20) | 2.42% (week 20) |
| 0.1 | 10 | 0.33 | 0.47% (week 29) | 0.37% (week 28) | 1.17% (week 21) | 2.01% (week 20) |
| 0.1 | 10 | 0.67 | 0.03% (week 27) | 0.03% (week 22) | 1.27% (week 14) | 0.12% (week 19) |
| 0.3 | 2 | 0.33 | 0.45% (week 29) | 0.73% (week 21) | 0.18% (week 29) | 3.17% (week 19) |
| 0.3 | 2 | 0.67 | 0.10% (week 29) | 0.17% (week 23) | 0.07% (week 52) | 0.90% (week 19) |
| 0.3 | 5 | 0.33 | 0.07% (week 27) | 0.09% (week 27) | 0.07% (week 11) | 0.49% (week 19) |
| 0.3 | 5 | 0.67 | 0.00% | 0.01% (week 19) | 0.13% (week 18) | 0.03% (week 20) |
| 0.3 | 10 | 0.33 | 0.00% | 0.00% | 0.01% (week 19) | 0.02% (week 19) |
| 0.3 | 10 | 0.67 | 0.00% | 0.00% | 0.04% (week 18) | 0.00% |
| 0.5 | 2 | 0.33 | 0.01% (week 29) | 0.02% (week 20) | 0.01% (week 22) | 0.21% (week 19) |
| 0.5 | 2 | 0.67 | 0.00% | 0.00% | 0.01% (week 37) | 0.04% (week 19) |
| 0.5 | 5 | 0.33 | 0.00% | 0.00% | 0.00% (week 13) | 0.01% (week 13) |
| 0.5 | 5 | 0.67 | 0.00% | 0.00% | 0.00% (week 22) | 0.00% (week 35) |
| 0.5 | 10 | 0.33 | 0.00% | 0.00% | 0.00% | 0.00% |
| 0.5 | 10 | 0.67 | 0.00% | 0.00% | 0.00% (week 11) | 0.00% |
| 0.7 | 2 | 0.33 | 0.00% | 0.00% | 0.00% | 0.01% (week 13) |
| 0.7 | 2 | 0.67 | 0.00% | 0.00% | 0.00% | 0.00% (week 10) |
| 0.7 | 5 | 0.33 | 0.00% | 0.00% | 0.00% | 0.00% |
| 0.7 | 5 | 0.67 | 0.00% | 0.00% | 0.00% | 0.00% |
| 0.7 | 10 | 0.33 | 0.00% | 0.00% | 0.00% | 0.00% |
| 0.7 | 10 | 0.67 | 0.00% | 0.00% | 0.00% | 0.00% |

**One-fault rule off** (option 0: never)

| share after the lesson | chances | trained share | option 1 | option 2 | option 3 | option 4 |
|---|---|---|---|---|---|---|
| 0.1 | 2 | 0.33 | 11.18% (week 44) | 18.99% (week 23) | 4.80% (week 26) | 48.34% (week 16) |
| 0.1 | 2 | 0.67 | 10.99% (week 43) | 18.20% (week 25) | 1.98% (week 57) | 46.38% (week 16) |
| 0.1 | 5 | 0.33 | 22.53% (week 40) | 21.74% (week 26) | 13.26% (week 13) | 64.46% (week 19) |
| 0.1 | 5 | 0.67 | 22.47% (week 41) | 21.51% (week 27) | 12.79% (week 22) | 64.03% (week 19) |
| 0.1 | 10 | 0.33 | 20.29% (week 40) | 18.07% (week 27) | 27.50% (week 16) | 59.22% (week 19) |
| 0.1 | 10 | 0.67 | 20.39% (week 40) | 17.76% (week 25) | 20.45% (week 16) | 59.74% (week 19) |
| 0.3 | 2 | 0.33 | 1.28% (week 33) | 2.55% (week 21) | 0.51% (week 28) | 10.07% (week 19) |
| 0.3 | 2 | 0.67 | 1.13% (week 32) | 2.28% (week 22) | 0.20% (week 54) | 9.68% (week 18) |
| 0.3 | 5 | 0.33 | 6.59% (week 35) | 7.35% (week 28) | 2.50% (week 13) | 29.96% (week 19) |
| 0.3 | 5 | 0.67 | 7.01% (week 36) | 7.76% (week 28) | 2.43% (week 22) | 29.60% (week 19) |
| 0.3 | 10 | 0.33 | 11.13% (week 39) | 11.47% (week 29) | 8.89% (week 12) | 39.87% (week 19) |
| 0.3 | 10 | 0.67 | 11.27% (week 39) | 11.39% (week 29) | 6.26% (week 15) | 39.75% (week 19) |
| 0.5 | 2 | 0.33 | 0.07% (week 27) | 0.19% (week 20) | 0.04% (week 21) | 1.21% (week 19) |
| 0.5 | 2 | 0.67 | 0.09% (week 27) | 0.20% (week 21) | 0.03% (week 46) | 1.13% (week 19) |
| 0.5 | 5 | 0.33 | 0.94% (week 29) | 1.08% (week 27) | 0.34% (week 13) | 6.78% (week 19) |
| 0.5 | 5 | 0.67 | 0.86% (week 28) | 0.99% (week 27) | 0.31% (week 23) | 6.84% (week 19) |
| 0.5 | 10 | 0.33 | 2.32% (week 30) | 2.69% (week 27) | 1.72% (week 12) | 14.26% (week 19) |
| 0.5 | 10 | 0.67 | 2.48% (week 30) | 2.77% (week 27) | 1.24% (week 13) | 14.04% (week 19) |
| 0.7 | 2 | 0.33 | 0.00% | 0.00% | 0.00% | 0.07% (week 13) |
| 0.7 | 2 | 0.67 | 0.00% | 0.00% | 0.00% | 0.04% (week 12) |
| 0.7 | 5 | 0.33 | 0.04% (week 35) | 0.07% (week 27) | 0.02% (week 10) | 0.60% (week 16) |
| 0.7 | 5 | 0.67 | 0.02% (week 27) | 0.04% (week 20) | 0.02% (week 24) | 0.60% (week 16) |
| 0.7 | 10 | 0.33 | 0.07% (week 27) | 0.16% (week 20) | 0.09% (week 10) | 1.67% (week 17) |
| 0.7 | 10 | 0.67 | 0.10% (week 27) | 0.16% (week 25) | 0.10% (week 11) | 1.72% (week 19) |

## 5. Weeks to the first true label

First / 10% / **half** / 90% / last, of the athletes of row 3 who truly got it.

| option | one-fault rule | `improved_after` | `likely_worked` | `worked_replicated` |
|---|---|---|---|---|
| 0 | as built | 7 / 7 / **7** / 27 / 104 | never | never |
| 0 | off | 7 / 7 / **7** / 31 / 104 | never | never |
| 1 | as built | 7 / 7 / **7** / 28 / 103 | 24 / 27 / **36** / 73 / 104 | 45 / 47 / **65** / 92 / 104 |
| 1 | off | 7 / 7 / **7** / 32 / 104 | 22 / 27 / **40** / 78 / 104 | 43 / 47 / **66** / 93 / 104 |
| 2 | as built | 7 / 7 / **7** / 28 / 103 | 18 / 20 / **23** / 55 / 104 | 31 / 32 / **39** / 71 / 103 |
| 2 | off | 7 / 7 / **7** / 32 / 104 | 14 / 19 / **27** / 68 / 104 | 29 / 31 / **44** / 84 / 104 |
| 3 | as built | 7 / 7 / **15** / 46 / 104 | 10 / 11 / **22** / 59 / 104 | 12 / 13 / **30** / 68 / 101 |
| 3 | off | 7 / 7 / **10** / 33 / 104 | 10 / 10 / **18** / 52 / 104 | 12 / 13 / **23** / 65 / 104 |
| 4 | as built | 7 / 7 / **11** / 29 / 104 | 10 / 10 / **19** / 37 / 104 | 12 / 16 / **20** / 43 / 95 |
| 4 | off | 7 / 7 / **10** / 27 / 104 | 10 / 10 / **19** / 43 / 104 | 12 / 17 / **22** / 62 / 104 |

## 6. False labels for each label given, and for each lesson looked at

In row 1 every label is false by definition, so there the last three columns are the ones to read.

| option | row of cells | one-fault rule | lessons looked at | false of `improved_after` given | false of `likely_worked` given | false of `worked_replicated` given | false `improved_after` for 1,000 lessons | false `likely_worked` for 1,000 lessons | false `worked_replicated` for 1,000 lessons |
|---|---|---|---|---|---|---|---|---|---|
| 0 | 1. no lesson does anything | as built | 1723947 | 5666 of 5666 = 100.00% | 0 of 0 | 0 of 0 | 3.287 | 0.000 | 0.000 |
| 0 | 1. no lesson does anything | off | 1723947 | 22501 of 22501 = 100.00% | 0 of 0 | 0 of 0 | 13.052 | 0.000 | 0.000 |
| 0 | 2. some work, some do nothing | as built | 1109571 | 214 of 137398 = 0.16% | 0 of 0 | 0 of 0 | 0.193 | 0.000 | 0.000 |
| 0 | 2. some work, some do nothing | off | 1109571 | 1455 of 349475 = 0.42% | 1 of 1 = 100.00% | 0 of 0 | 1.311 | 0.001 | 0.000 |
| 0 | 3. every lesson works | as built | 407106 | 123 of 26237 = 0.47% | 0 of 0 | 0 of 0 | 0.302 | 0.000 | 0.000 |
| 0 | 3. every lesson works | off | 407106 | 920 of 128676 = 0.71% | 1 of 1 = 100.00% | 0 of 0 | 2.260 | 0.002 | 0.000 |
| 1 | 1. no lesson does anything | as built | 1726648 | 5718 of 5718 = 100.00% | 14 of 14 = 100.00% | 0 of 0 | 3.312 | 0.008 | 0.000 |
| 1 | 1. no lesson does anything | off | 1732850 | 22403 of 22403 = 100.00% | 95 of 95 = 100.00% | 0 of 0 | 12.928 | 0.055 | 0.000 |
| 1 | 2. some work, some do nothing | as built | 1193145 | 245 of 155305 = 0.16% | 4 of 7954 = 0.05% | 0 of 356 = 0.00% | 0.205 | 0.003 | 0.000 |
| 1 | 2. some work, some do nothing | off | 1331409 | 1556 of 416858 = 0.37% | 146 of 42389 = 0.34% | 7 of 4787 = 0.15% | 1.169 | 0.110 | 0.005 |
| 1 | 3. every lesson works | as built | 424849 | 123 of 31737 = 0.39% | 3 of 2536 = 0.12% | 0 of 473 = 0.00% | 0.290 | 0.007 | 0.000 |
| 1 | 3. every lesson works | off | 520878 | 1103 of 193892 = 0.57% | 95 of 40818 = 0.23% | 26 of 16229 = 0.16% | 2.118 | 0.182 | 0.050 |
| 2 | 1. no lesson does anything | as built | 1727950 | 5740 of 5740 = 100.00% | 33 of 33 = 100.00% | 2 of 2 = 100.00% | 3.322 | 0.019 | 0.001 |
| 2 | 1. no lesson does anything | off | 1737303 | 22548 of 22548 = 100.00% | 186 of 186 = 100.00% | 4 of 4 = 100.00% | 12.979 | 0.107 | 0.002 |
| 2 | 2. some work, some do nothing | as built | 1212766 | 255 of 161003 = 0.16% | 17 of 16318 = 0.10% | 2 of 3031 = 0.07% | 0.210 | 0.014 | 0.002 |
| 2 | 2. some work, some do nothing | off | 1382428 | 1698 of 432014 = 0.39% | 292 of 64323 = 0.45% | 40 of 16212 = 0.25% | 1.228 | 0.211 | 0.029 |
| 2 | 3. every lesson works | as built | 425646 | 123 of 32177 = 0.38% | 6 of 4416 = 0.14% | 0 of 1515 = 0.00% | 0.289 | 0.014 | 0.000 |
| 2 | 3. every lesson works | off | 529704 | 1066 of 196412 = 0.54% | 90 of 53913 = 0.17% | 21 of 27054 = 0.08% | 2.012 | 0.170 | 0.040 |
| 3 | 1. no lesson does anything | as built | 2754998 | 7685 of 7685 = 100.00% | 3 of 3 = 100.00% | 0 of 0 | 2.789 | 0.001 | 0.000 |
| 3 | 1. no lesson does anything | off | 2754998 | 23846 of 23846 = 100.00% | 47 of 47 = 100.00% | 0 of 0 | 8.656 | 0.017 | 0.000 |
| 3 | 2. some work, some do nothing | as built | 3729275 | 1257 of 211483 = 0.59% | 9 of 2376 = 0.38% | 0 of 0 | 0.337 | 0.002 | 0.000 |
| 3 | 2. some work, some do nothing | off | 3729275 | 5278 of 539950 = 0.98% | 268 of 22112 = 1.21% | 12 of 12 = 100.00% | 1.415 | 0.072 | 0.003 |
| 3 | 3. every lesson works | as built | 1809741 | 632 of 98188 = 0.64% | 11 of 4283 = 0.26% | 0 of 118 = 0.00% | 0.349 | 0.006 | 0.000 |
| 3 | 3. every lesson works | off | 1809741 | 3521 of 319460 = 1.10% | 171 of 37240 = 0.46% | 3 of 3314 = 0.09% | 1.946 | 0.094 | 0.002 |
| 4 | 1. no lesson does anything | as built | 7509415 | 34209 of 34209 = 100.00% | 164 of 164 = 100.00% | 0 of 0 | 4.555 | 0.022 | 0.000 |
| 4 | 1. no lesson does anything | off | 7509415 | 109184 of 109184 = 100.00% | 904 of 904 = 100.00% | 5 of 5 = 100.00% | 14.540 | 0.120 | 0.001 |
| 4 | 2. some work, some do nothing | as built | 4897183 | 1151 of 387754 = 0.30% | 53 of 31634 = 0.17% | 2 of 2 = 100.00% | 0.235 | 0.011 | 0.000 |
| 4 | 2. some work, some do nothing | off | 4897183 | 8504 of 984344 = 0.86% | 1299 of 120975 = 1.07% | 126 of 126 = 100.00% | 1.737 | 0.265 | 0.026 |
| 4 | 3. every lesson works | as built | 2200728 | 563 of 149185 = 0.38% | 26 of 24090 = 0.11% | 0 of 2260 = 0.00% | 0.256 | 0.012 | 0.000 |
| 4 | 3. every lesson works | off | 2200728 | 4403 of 728594 = 0.60% | 467 of 215676 = 0.22% | 44 of 39241 = 0.11% | 2.001 | 0.212 | 0.020 |

## 7. What blocks a second lesson: today's rules with pieces switched off

Option 0 at 8 sessions, 4 cells of 1,000 athletes for each story, two years. In each story: true `likely_worked` / false `likely_worked` (of those taught) / true `worked_replicated` / true `improved_after` / lessons an athlete. Highest true `likely_worked` in the last story first.

| switched off | works and holds | works in part and holds | works, then comes back after 8 weeks |
|---|---|---|---|
| `limit` + `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 1.0 | 0.00% / 0.00% / 0.00% / 21.25% / 1.0 | 61.82% / 0.00% / 28.27% / 97.43% / 4.1 |
| `limit` + `probe` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 37.65% / 0.03% / 17.62% / 65.47% / 4.1 |
| `limit` + `trend` | 0.00% / 0.00% / 0.00% / 35.23% / 1.0 | 0.00% / 0.00% / 0.00% / 1.75% / 1.0 | 21.18% / 0.00% / 4.67% / 70.72% / 4.1 |
| `limit` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 17.50% / 0.00% / 3.50% / 65.47% / 4.1 |
| `limit` + `baseline` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 17.50% / 0.00% / 3.47% / 65.47% / 4.1 |
| `limit` + `overlap` | 0.00% / 1.10% / 0.00% / 28.78% / 1.1 | 0.00% / 0.13% / 0.00% / 1.50% / 1.9 | 15.80% / 9.60% / 2.93% / 65.15% / 4.9 |
| nothing | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `baseline` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `d23` | 0.00% / 0.00% / 0.00% / 28.78% / 2.0 | 0.00% / 0.00% / 0.00% / 1.50% / 2.0 | 0.00% / 0.00% / 0.00% / 29.28% / 2.0 |
| `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 1.0 | 0.00% / 0.00% / 0.00% / 21.25% / 1.0 | 0.00% / 0.00% / 0.00% / 64.10% / 1.0 |
| `probe` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `snapshot` | 0.00% / 0.00% / 0.00% / 28.78% / 2.0 | 0.00% / 0.00% / 0.00% / 1.50% / 2.0 | 0.00% / 0.00% / 0.00% / 29.28% / 2.0 |
| `trend` | 0.00% / 0.00% / 0.00% / 35.23% / 1.0 | 0.00% / 0.00% / 0.00% / 1.75% / 1.0 | 0.00% / 0.00% / 0.00% / 35.75% / 1.0 |
| `baseline` + `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 1.0 | 0.00% / 0.00% / 0.00% / 21.25% / 1.0 | 0.00% / 0.00% / 0.00% / 64.10% / 1.0 |
| `baseline` + `probe` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `baseline` + `trend` | 0.00% / 0.00% / 0.00% / 35.23% / 1.0 | 0.00% / 0.00% / 0.00% / 1.75% / 1.0 | 0.00% / 0.00% / 0.00% / 35.75% / 1.0 |
| `d23` + `baseline` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `d23` + `limit` | 0.00% / 0.00% / 0.00% / 28.78% / 36.6 | 0.00% / 0.00% / 0.00% / 1.50% / 36.6 | 0.00% / 0.00% / 0.00% / 29.28% / 36.6 |
| `d23` + `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 2.0 | 0.00% / 0.00% / 0.00% / 21.25% / 2.0 | 0.00% / 0.00% / 0.00% / 64.10% / 2.0 |
| `d23` + `probe` | 0.00% / 0.00% / 0.00% / 28.78% / 2.0 | 0.00% / 0.00% / 0.00% / 1.50% / 2.0 | 0.00% / 0.00% / 0.00% / 29.28% / 2.0 |
| `d23` + `snapshot` | 0.00% / 0.00% / 0.00% / 28.78% / 2.0 | 0.00% / 0.00% / 0.00% / 1.50% / 2.0 | 0.00% / 0.00% / 0.00% / 29.28% / 2.0 |
| `d23` + `trend` | 0.00% / 0.00% / 0.00% / 35.23% / 2.0 | 0.00% / 0.00% / 0.00% / 1.75% / 2.0 | 0.00% / 0.00% / 0.00% / 35.75% / 2.0 |
| `probe` + `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 1.0 | 0.00% / 0.00% / 0.00% / 21.25% / 1.0 | 0.00% / 0.00% / 0.00% / 64.10% / 1.0 |
| `snapshot` + `baseline` | 0.00% / 0.00% / 0.00% / 28.78% / 1.0 | 0.00% / 0.00% / 0.00% / 1.50% / 1.0 | 0.00% / 0.00% / 0.00% / 29.28% / 1.0 |
| `snapshot` + `limit` | 0.00% / 0.00% / 0.00% / 28.78% / 36.6 | 0.00% / 0.00% / 0.00% / 1.50% / 36.6 | 0.00% / 0.00% / 0.00% / 29.28% / 36.6 |
| `snapshot` + `one_fault` | 0.00% / 0.00% / 0.00% / 62.70% / 2.0 | 0.00% / 0.00% / 0.00% / 21.25% / 2.0 | 0.00% / 0.00% / 0.00% / 64.10% / 2.0 |
| `snapshot` + `probe` | 0.00% / 0.00% / 0.00% / 28.78% / 2.0 | 0.00% / 0.00% / 0.00% / 1.50% / 2.0 | 0.00% / 0.00% / 0.00% / 29.28% / 2.0 |
| `snapshot` + `trend` | 0.00% / 0.00% / 0.00% / 35.23% / 2.0 | 0.00% / 0.00% / 0.00% / 1.75% / 2.0 | 0.00% / 0.00% / 0.00% / 35.75% / 2.0 |
| `trend` + `one_fault` | 0.00% / 0.00% / 0.00% / 85.70% / 1.0 | 0.00% / 0.00% / 0.00% / 30.03% / 1.0 | 0.00% / 0.00% / 0.00% / 86.98% / 1.0 |
| `trend` + `probe` | 0.00% / 0.00% / 0.00% / 35.23% / 1.0 | 0.00% / 0.00% / 0.00% / 1.75% / 1.0 | 0.00% / 0.00% / 0.00% / 35.75% / 1.0 |
| `overlap` | 0.00% / 1.10% / 0.00% / 28.78% / 1.1 | 0.00% / 0.13% / 0.00% / 1.50% / 1.9 | 0.00% / 0.70% / 0.00% / 29.28% / 1.1 |
| `overlap` + `baseline` | 0.00% / 1.10% / 0.00% / 28.78% / 1.1 | 0.00% / 0.13% / 0.00% / 1.50% / 1.8 | 0.00% / 0.70% / 0.00% / 29.28% / 1.1 |
| `overlap` + `trend` | 0.00% / 1.18% / 0.00% / 35.23% / 1.1 | 0.00% / 0.20% / 0.00% / 1.75% / 1.9 | 0.00% / 0.80% / 0.00% / 35.75% / 1.1 |
| `d23` + `overlap` | 0.00% / 1.81% / 0.00% / 28.78% / 9.0 | 0.00% / 0.13% / 0.00% / 1.50% / 9.0 | 0.00% / 1.63% / 0.00% / 29.28% / 9.0 |
| `snapshot` + `overlap` | 0.00% / 1.81% / 0.00% / 28.78% / 9.0 | 0.00% / 0.13% / 0.00% / 1.50% / 9.0 | 0.00% / 1.63% / 0.00% / 29.28% / 9.0 |
| `overlap` + `probe` | 0.00% / 1.98% / 0.00% / 28.78% / 1.1 | 0.00% / 0.48% / 0.00% / 1.50% / 1.9 | 0.00% / 1.75% / 0.00% / 29.28% / 1.1 |
| `overlap` + `one_fault` | 0.00% / 2.45% / 0.00% / 62.70% / 1.1 | 0.00% / 1.90% / 0.00% / 21.25% / 1.9 | 0.00% / 1.93% / 0.00% / 64.10% / 1.1 |
| all eight | 0.00% / 41.24% / 0.00% / 85.70% / 65.9 | 0.00% / 21.43% / 0.00% / 30.03% / 66.0 | 0.00% / 42.30% / 0.00% / 86.98% / 66.0 |

## 8. Sensitivity: one change at a time

Reported, deciding nothing. False labels in the cells where no lesson works, as built: the cell with the highest rate, its bound, and the number of cells over 5%. Reach over the cells where every lesson works, whose shares after the lesson are 0.1 and 0.5 only, so compare it with the row "nothing" (the same cells of the main run), not with table 1.

| option | changed | cells | fewest taught in a cell | false `likely_worked` | false `worked_replicated` | reach `likely_worked`, as built | off | reach `worked_replicated`, as built | off | cells over 5% with the rule off, both labels | highest bound of any cell, both labels: as built / off |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | nothing | 32 | 5000 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.05% / 0.05% |
| 0 | per_week_1 | 32 | 693 | 0 of 1898 = 0.00%; bound 0.14%; 0 | 0 of 1898 = 0.00%; bound 0.14%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.39% / 0.39% |
| 0 | level_85 | 16 | 65 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 4.00% / 4.00% |
| 0 | trend_10 | 24 | 94 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 2.80% / 2.80% |
| 0 | spread_half | 32 | 444 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.61% / 0.61% |
| 0 | snapshot_kept | 32 | 430 | 0 of 1959 = 0.00%; bound 0.14%; 0 | 0 of 1959 = 0.00%; bound 0.14%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.63% / 0.63% |
| 1 | nothing | 32 | 5000 | 1 of 5000 = 0.02%; bound 0.09%; 0 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 1.55% | 8.46% | 0.37% | 3.87% | 0 | 0.09% / 0.15% |
| 1 | per_week_1 | 32 | 693 | 1 of 1645 = 0.06%; bound 0.27%; 0 | 0 of 1898 = 0.00%; bound 0.14%; 0 | 2.29% | 8.79% | 0.73% | 4.15% | 0 | 0.39% / 0.50% |
| 1 | level_85 | 16 | 65 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 1.00% | 2.73% | 0.15% | 0.39% | 0 | 4.00% / 4.00% |
| 1 | trend_10 | 24 | 94 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 2.80% / 2.80% |
| 1 | spread_half | 32 | 444 | 1 of 1604 = 0.06%; bound 0.28%; 0 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 0.16% | 2.26% | 0.01% | 0.67% | 0 | 0.61% / 0.71% |
| 1 | snapshot_kept | 32 | 430 | 1 of 1927 = 0.05%; bound 0.23%; 0 | 0 of 1959 = 0.00%; bound 0.14%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.63% / 0.63% |
| 2 | nothing | 32 | 5000 | 3 of 5000 = 0.06%; bound 0.15%; 0 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 2.42% | 9.99% | 0.99% | 5.37% | 0 | 0.15% / 0.31% |
| 2 | per_week_1 | 32 | 693 | 2 of 1645 = 0.12%; bound 0.37%; 0 | 0 of 1898 = 0.00%; bound 0.14%; 0 | 2.67% | 9.79% | 1.14% | 5.30% | 0 | 0.39% / 0.57% |
| 2 | level_85 | 16 | 65 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 0 of 1379 = 0.00%; bound 0.20%; 0 | 1.40% | 3.69% | 0.28% | 0.97% | 0 | 4.00% / 4.00% |
| 2 | trend_10 | 24 | 94 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0 of 572 = 0.00%; bound 0.47%; 0 | 0.00% | 0.01% | 0.00% | 0.00% | 0 | 2.80% / 2.80% |
| 2 | spread_half | 32 | 444 | 1 of 1568 = 0.06%; bound 0.29%; 0 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 0.21% | 2.44% | 0.02% | 0.77% | 0 | 0.61% / 0.61% |
| 2 | snapshot_kept | 32 | 430 | 1 of 1927 = 0.05%; bound 0.23%; 0 | 0 of 1959 = 0.00%; bound 0.14%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.63% / 0.69% |
| 3 | nothing | 32 | 5000 | 1 of 5000 = 0.02%; bound 0.09%; 0 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 0.65% | 3.89% | 0.02% | 0.44% | 0 | 0.09% / 0.18% |
| 3 | per_week_1 | 32 | 816 | 0 of 1667 = 0.00%; bound 0.16%; 0 | 0 of 1667 = 0.00%; bound 0.16%; 0 | 0.26% | 3.88% | 0.00% | 0.46% | 0 | 0.33% / 0.41% |
| 3 | level_85 | 16 | 574 | 0 of 1987 = 0.00%; bound 0.14%; 0 | 0 of 1987 = 0.00%; bound 0.14%; 0 | 0.39% | 3.23% | 0.01% | 0.28% | 0 | 0.47% / 0.47% |
| 3 | trend_10 | 24 | 307 | 0 of 763 = 0.00%; bound 0.35%; 0 | 0 of 763 = 0.00%; bound 0.35%; 0 | 0.00% | 0.00% | 0.00% | 0.00% | 0 | 0.87% / 0.87% |
| 3 | spread_half | 32 | 1305 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 0.66% | 4.44% | 0.01% | 0.44% | 0 | 0.21% / 0.46% |
| 3 | snapshot_kept | 32 | 1301 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 0.64% | 3.72% | 0.02% | 0.40% | 0 | 0.21% / 0.34% |
| 4 | nothing | 64 | 5000 | 5 of 5000 = 0.10%; bound 0.21%; 0 | 0 of 5000 = 0.00%; bound 0.05%; 0 | 7.92% | 30.76% | 1.04% | 7.22% | 0 | 0.21% / 0.58% |
| 4 | per_week_1 | 64 | 1318 | 8 of 1945 = 0.41%; bound 0.73%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 8.97% | 30.68% | 1.49% | 6.88% | 0 | 0.73% / 0.86% |
| 4 | level_85 | 32 | 206 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 0 of 1945 = 0.00%; bound 0.14%; 0 | 5.47% | 15.60% | 0.60% | 2.55% | 0 | 1.30% / 1.30% |
| 4 | trend_10 | 48 | 245 | 3 of 1676 = 0.18%; bound 0.45%; 0 | 0 of 1214 = 0.00%; bound 0.22%; 0 | 5.99% | 12.37% | 0.58% | 1.40% | 0 | 1.09% / 1.27% |
| 4 | spread_half | 64 | 940 | 4 of 1999 = 0.20%; bound 0.44%; 0 | 0 of 1999 = 0.00%; bound 0.14%; 0 | 1.16% | 10.15% | 0.03% | 1.39% | 0 | 0.44% / 0.73% |
| 4 | snapshot_kept | 64 | 974 | 5 of 1954 = 0.26%; bound 0.52%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 5.88% | 23.83% | 0.83% | 5.95% | 0 | 0.52% / 0.83% |
| 4 | two_behaviours | 64 | 738 | 1 of 1505 = 0.07%; bound 0.30%; 0 | 0 of 1999 = 0.00%; bound 0.14%; 0 | 3.86% | 17.43% | 0.00% | 0.00% | 0 | 0.37% / 0.61% |
| 4 | in_step | 64 | 857 | 2 of 1484 = 0.13%; bound 0.41%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 7.72% | 30.26% | 1.04% | 6.83% | 0 | 0.41% / 0.49% |
| 4 | carries_over | 64 | 985 | 3 of 1965 = 0.15%; bound 0.38%; 0 | 0 of 2000 = 0.00%; bound 0.14%; 0 | 2.73% | 11.54% | 0.26% | 2.37% | 0 | 0.38% / 1.05% |

### False `improved_after` in the same runs

Not a deciding label. Cells over 5% of athletes taught, by story, and the highest one.

| option | changed | one-fault rule | cells over 5% | by story | highest | cell |
|---|---|---|---|---|---|---|
| 0 | per_week_1 | as built | 0 of 32 |  | 65 of 1645 = 3.95% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 0 | per_week_1 | off | 8 of 32 | goes_fast: 7; steady, trend 0.05: 1 | 116 of 1709 = 6.79% | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.33, works none |
| 0 | level_85 | as built | 1 of 16 | goes_fast: 1 | 25 of 456 = 5.48% | story goes_fast, chances 2, level 0.85, phi 0.0, trained 0.33, works none |
| 0 | level_85 | off | 4 of 16 | goes_fast: 3; steady, trend 0.05: 1 | 33 of 311 = 10.61% | story goes_fast, chances 10, level 0.85, phi 0.6, trained 0.33, works none |
| 0 | trend_10 | as built | 5 of 24 | goes_fast: 4; goes_slow: 1 | 34 of 337 = 10.09% | story goes_fast, trend 0.1, chances 2, level 0.9, phi 0.6, trained 0.33, works none |
| 0 | trend_10 | off | 16 of 24 | goes_fast: 8; goes_slow: 6; steady, trend 0.1: 2 | 13 of 94 = 13.83% | story goes_fast, trend 0.1, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 0 | spread_half | as built | 0 of 32 |  | 67 of 1568 = 4.27% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none, spread 0.5 |
| 0 | spread_half | off | 8 of 32 | goes_fast: 8 | 50 of 615 = 8.13% | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none, spread 0.5 |
| 0 | snapshot_kept | as built | 4 of 32 | goes_fast: 4 | 60 of 1055 = 5.69% | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 0 | snapshot_kept | off | 10 of 32 | goes_fast: 8; goes_slow: 2 | 83 of 909 = 9.13% | story goes_fast, chances 10, level 0.9, phi 0.6, trained 0.33, works none |
| 1 | per_week_1 | as built | 0 of 32 |  | 65 of 1645 = 3.95% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 1 | per_week_1 | off | 8 of 32 | goes_fast: 7; steady, trend 0.05: 1 | 116 of 1709 = 6.79% | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.33, works none |
| 1 | level_85 | as built | 1 of 16 | goes_fast: 1 | 25 of 456 = 5.48% | story goes_fast, chances 2, level 0.85, phi 0.0, trained 0.33, works none |
| 1 | level_85 | off | 4 of 16 | goes_fast: 3; steady, trend 0.05: 1 | 33 of 311 = 10.61% | story goes_fast, chances 10, level 0.85, phi 0.6, trained 0.33, works none |
| 1 | trend_10 | as built | 5 of 24 | goes_fast: 4; goes_slow: 1 | 34 of 337 = 10.09% | story goes_fast, trend 0.1, chances 2, level 0.9, phi 0.6, trained 0.33, works none |
| 1 | trend_10 | off | 16 of 24 | goes_fast: 8; goes_slow: 6; steady, trend 0.1: 2 | 13 of 94 = 13.83% | story goes_fast, trend 0.1, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 1 | spread_half | as built | 0 of 32 |  | 67 of 1568 = 4.27% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none, spread 0.5 |
| 1 | spread_half | off | 8 of 32 | goes_fast: 8 | 50 of 615 = 8.13% | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none, spread 0.5 |
| 1 | snapshot_kept | as built | 4 of 32 | goes_fast: 4 | 60 of 1055 = 5.69% | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 1 | snapshot_kept | off | 10 of 32 | goes_fast: 8; goes_slow: 2 | 83 of 909 = 9.13% | story goes_fast, chances 10, level 0.9, phi 0.6, trained 0.33, works none |
| 2 | per_week_1 | as built | 0 of 32 |  | 65 of 1645 = 3.95% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 2 | per_week_1 | off | 8 of 32 | goes_fast: 7; steady, trend 0.05: 1 | 116 of 1709 = 6.79% | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.33, works none |
| 2 | level_85 | as built | 1 of 16 | goes_fast: 1 | 25 of 456 = 5.48% | story goes_fast, chances 2, level 0.85, phi 0.0, trained 0.33, works none |
| 2 | level_85 | off | 4 of 16 | goes_fast: 3; steady, trend 0.05: 1 | 33 of 311 = 10.61% | story goes_fast, chances 10, level 0.85, phi 0.6, trained 0.33, works none |
| 2 | trend_10 | as built | 5 of 24 | goes_fast: 4; goes_slow: 1 | 34 of 337 = 10.09% | story goes_fast, trend 0.1, chances 2, level 0.9, phi 0.6, trained 0.33, works none |
| 2 | trend_10 | off | 16 of 24 | goes_fast: 8; goes_slow: 6; steady, trend 0.1: 2 | 13 of 94 = 13.83% | story goes_fast, trend 0.1, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 2 | spread_half | as built | 0 of 32 |  | 67 of 1568 = 4.27% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none, spread 0.5 |
| 2 | spread_half | off | 8 of 32 | goes_fast: 8 | 50 of 615 = 8.13% | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none, spread 0.5 |
| 2 | snapshot_kept | as built | 4 of 32 | goes_fast: 4 | 60 of 1055 = 5.69% | story goes_fast, chances 2, level 0.9, phi 0.0, trained 0.33, works none |
| 2 | snapshot_kept | off | 10 of 32 | goes_fast: 8; goes_slow: 2 | 83 of 909 = 9.13% | story goes_fast, chances 10, level 0.9, phi 0.6, trained 0.33, works none |
| 3 | per_week_1 | as built | 0 of 32 |  | 26 of 1486 = 1.75% | story goes_slow, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 3 | per_week_1 | off | 7 of 32 | goes_fast: 4; goes_slow: 3 | 132 of 1633 = 8.08% | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 3 | level_85 | as built | 0 of 16 |  | 39 of 1218 = 3.20% | story goes_fast, chances 2, level 0.85, phi 0.0, trained 0.33, works none |
| 3 | level_85 | off | 3 of 16 | goes_fast: 2; goes_slow: 1 | 75 of 818 = 9.17% | story goes_fast, chances 10, level 0.85, phi 0.6, trained 0.33, works none |
| 3 | trend_10 | as built | 1 of 24 | goes_fast: 1 | 23 of 326 = 7.06% | story goes_fast, trend 0.1, chances 2, level 0.9, phi 0.6, trained 0.33, works none |
| 3 | trend_10 | off | 13 of 24 | goes_fast: 7; goes_slow: 6 | 48 of 432 = 11.11% | story goes_fast, trend 0.1, chances 10, level 0.9, phi 0.0, trained 0.33, works none |
| 3 | spread_half | as built | 0 of 32 |  | 81 of 1766 = 4.59% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, spread 0.5 |
| 3 | spread_half | off | 12 of 32 | goes_fast: 6; goes_slow: 6 | 121 of 1319 = 9.17% | story goes_fast, chances 10, level 0.9, phi 0.0, trained 0.33, works none, spread 0.5 |
| 3 | snapshot_kept | as built | 0 of 32 |  | 79 of 1777 = 4.45% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none |
| 3 | snapshot_kept | off | 12 of 32 | goes_fast: 6; goes_slow: 6 | 154 of 1394 = 11.05% | story goes_fast, chances 10, level 0.9, phi 0.6, trained 0.33, works none |
| 4 | per_week_1 | as built | 10 of 64 | goes_fast: 8; goes_slow: 2 | 154 of 1992 = 7.73% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none |
| 4 | per_week_1 | off | 32 of 64 | goes_fast: 16; goes_slow: 14; steady, trend 0.05: 2 | 243 of 1996 = 12.17% | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.33, works none |
| 4 | level_85 | as built | 2 of 32 | goes_fast: 2 | 72 of 1328 = 5.42% | story goes_fast, chances 2, level 0.85, phi 0.6, trained 0.33, works none |
| 4 | level_85 | off | 15 of 32 | goes_fast: 8; goes_slow: 5; steady, trend 0.05: 2 | 87 of 794 = 10.96% | story goes_fast, chances 10, level 0.85, phi 0.6, trained 0.33, works none |
| 4 | trend_10 | as built | 10 of 48 | goes_fast: 8; goes_slow: 2 | 60 of 698 = 8.60% | story goes_fast, trend 0.1, chances 2, level 0.9, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | trend_10 | off | 35 of 48 | goes_fast: 16; goes_slow: 15; steady, trend 0.1: 4 | 71 of 516 = 13.76% | story goes_fast, trend 0.1, chances 10, level 0.9, phi 0.6, trained 0.33, works none |
| 4 | spread_half | as built | 15 of 64 | goes_fast: 8; goes_slow: 7 | 179 of 1944 = 9.21% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none, spread 0.5, onset 12 |
| 4 | spread_half | off | 33 of 64 | goes_fast: 16; goes_slow: 16; steady, trend 0.05: 1 | 252 of 1932 = 13.04% | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.33, works none, spread 0.5, onset 12 |
| 4 | snapshot_kept | as built | 16 of 64 | goes_fast: 8; goes_slow: 8 | 208 of 1954 = 10.64% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | snapshot_kept | off | 34 of 64 | goes_fast: 16; goes_slow: 16; steady, trend 0.05: 2 | 301 of 1939 = 15.52% | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | two_behaviours | as built | 8 of 64 | goes_fast: 7; goes_slow: 1 | 140 of 1864 = 7.51% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
| 4 | two_behaviours | off | 30 of 64 | goes_fast: 16; goes_slow: 14 | 193 of 1838 = 10.50% | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.33, works none, onset 12 |
| 4 | in_step | as built | 11 of 64 | goes_fast: 8; goes_slow: 3 | 142 of 1783 = 7.96% | story goes_fast, chances 2, level 0.95, phi 0.6, trained 0.33, works none, onset 12, together True |
| 4 | in_step | off | 31 of 64 | goes_fast: 16; goes_slow: 15 | 216 of 1711 = 12.62% | story goes_fast, chances 10, level 0.95, phi 0.0, trained 0.33, works none, onset 12, together True |
| 4 | carries_over | as built | 12 of 64 | goes_fast: 8; goes_slow: 4 | 162 of 1980 = 8.18% | story goes_fast, chances 2, level 0.95, phi 0.0, trained 0.33, works none |
| 4 | carries_over | off | 32 of 64 | goes_fast: 16; goes_slow: 16 | 244 of 1934 = 12.62% | story goes_fast, chances 10, level 0.95, phi 0.6, trained 0.33, works none, onset 12 |
