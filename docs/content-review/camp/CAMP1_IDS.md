# Eight-week camp: draft name to id (lane CAMP-1)

The camp drafts (`docs/content-review/camp-drafts/camp-*-DRAFT.csv` on branch `overwatch/phase1-content-drafts`, commit `4cf06d9fcd70777bba5465f65397aba407059ad0`, and the workouts session's corrected copies named in `CAMP1_REVIEW.md`) write each new page and drill with a `new:` placeholder. Each gets the id the content importer mints (`contentImport/ids.ts`, `MINT`): a page `'wtp_' + first 14 hex of sha256(name)`, a drill `'drl_' + first 14 hex of sha256(discipline + ':' + name)`. Renaming one changes its id.

## The 19 pages

| # | Draft name | Template id | Page name | Plan days |
|---|---|---|---|---|
| 1 | `new:camp-d1-wk1` | `wtp_d965c3e8b300a5` | Eight-week camp — Day 1 — Aerobic base / Skill acquisition (week 1) | 1: week 1 Day 1 |
| 2 | `new:camp-d1-wk2` | `wtp_48cc724a1f156c` | Eight-week camp — Day 1 — Buffering / Skill acquisition (week 2) | 1: week 2 Day 1 |
| 3 | `new:camp-d1-wk3-6` | `wtp_138c9303388f12` | Eight-week camp — Day 1 — HIIT / Skill sharpening (weeks 3 and 6) | 2: week 3 Day 1, week 6 Day 1 |
| 4 | `new:camp-d1-wk4-5-7` | `wtp_cab1866257f7c6` | Eight-week camp — Day 1 — Speed endurance / Skill sharpening (weeks 4, 5 and 7) | 3: week 4 Day 1, week 5 Day 1, week 7 Day 1 |
| 5 | `new:camp-d2-wk1-2` | `wtp_bc317f14c880d9` | Eight-week camp — Day 2 — Strength A / Constrained live (weeks 1 and 2) | 2: week 1 Day 2, week 2 Day 2 |
| 6 | `new:camp-d2-wk3-7` | `wtp_8ba57eef012922` | Eight-week camp — Day 2 — Strength A / Tactical live (weeks 3 to 7) | 5: week 3 Day 2, week 4 Day 2, week 5 Day 2, week 6 Day 2, week 7 Day 2 |
| 7 | `new:camp-d3` | `wtp_a17754a392a3b2` | Eight-week camp — Day 3 — Recovery / Light skill (weeks 1 to 7) | 7: week 1 Day 3, week 2 Day 3, week 3 Day 3, week 4 Day 3, week 5 Day 3, week 6 Day 3, week 7 Day 3 |
| 8 | `new:camp-d4-wk1-4` | `wtp_583ad018ccd5a5` | Eight-week camp — Day 4 — Buffering / Strength B (weeks 1 to 4) | 4: week 1 Day 4, week 2 Day 4, week 3 Day 4, week 4 Day 4 |
| 9 | `new:camp-d4-wk5-6` | `wtp_99da235b7b650d` | Eight-week camp — Day 4 — Speed endurance / Strength B (weeks 5 and 6) | 2: week 5 Day 4, week 6 Day 4 |
| 10 | `new:camp-d5` | `wtp_e4f283a353a62f` | Eight-week camp — Day 5 — Primer: sharp skill (weeks 1 to 7) | 7: week 1 Day 5, week 2 Day 5, week 3 Day 5, week 4 Day 5, week 5 Day 5, week 6 Day 5, week 7 Day 5 |
| 11 | `new:camp-d6-sparring` | `wtp_00341d6779d8a3` | Eight-week camp — Day 6 — Sparring (weeks 1 to 4 and 7) | 5: week 1 Day 6, week 2 Day 6, week 3 Day 6, week 4 Day 6, week 7 Day 6 |
| 12 | `new:camp-d6-compsim` | `wtp_f84dd525569400` | Eight-week camp — Day 6 — Competition simulation (weeks 5 and 6) | 2: week 5 Day 6, week 6 Day 6 |
| 13 | `new:camp-d7` | `wtp_139e12d5ddd3c4` | Eight-week camp — Day 7 — Rest / Film review and weekly review (weeks 1 to 7 and 5 days out) | 8: week 1 Day 7, week 2 Day 7, week 3 Day 7, week 4 Day 7, week 5 Day 7, week 6 Day 7, week 7 Day 7, week 8 5 days out |
| 14 | `new:camp-11-days-out` | `wtp_d73185e2f7d8b8` | Eight-week camp — 11 days out — Short intense conditioning / Strength (week 7, Day 4) | 1: week 7 Day 4 |
| 15 | `new:camp-7-days-out` | `wtp_6ac2062d547071` | Eight-week camp — 7 days out — Movement rounds / Pads (week 8, 7 days out) | 1: week 8 7 days out |
| 16 | `new:camp-6-days-out` | `wtp_04a930e185b4b4` | Eight-week camp — 6 days out — Strength / Pads (week 8, 6 days out) | 1: week 8 6 days out |
| 17 | `new:camp-4-and-3-days-out` | `wtp_aa7a1b3eb97990` | Eight-week camp — 4 and 3 days out — Very short, very sharp (week 8, 4 and 3 days out) | 2: week 8 4 days out, week 8 3 days out |
| 18 | `new:camp-2-days-out` | `wtp_b60f8ac7591265` | Eight-week camp — 2 days out — Weigh-in day: light movement (week 8, 2 days out) | 1: week 8 2 days out |
| 19 | rewrite in place (a new version at load) | `wtp_c0c9286e8bc870` | Eight-week camp — Competition-day warm-up, 35–40 min | 1: week 8 1 (bout day) |

## The 28 new drills

| # | Draft name | Drill id | Drill name | Contact |
|---|---|---|---|---|
| 1 | `new:drl-hiit-warm-up-builds-to-target-pace` | `drl_324c0817a5dc04` | HIIT Warm-Up: Easy, Progressive Builds, Efforts at Target Pace | none |
| 2 | `new:drl-warm-up-robustness-circuit-cervical-shoulder-thoracic` | `drl_a5e4111f7751a7` | Warm-Up With Robustness Circuit: Standard, Cervical, Shoulder, Thoracic | none |
| 3 | `new:drl-signature-sequences-speed-pads-bag` | `drl_97a8551d02514a` | Signature Sequences at Speed on Pads and Bag | light_technical |
| 4 | `new:drl-bag-rounds-scored-constraint` | `drl_fe0d7a5fcbb5c2` | Bag Rounds With a Scored Constraint | none |
| 5 | `new:drl-speed-endurance-warm-up-builds-to-full-speed` | `drl_9d68fb48b16cec` | Speed Endurance Warm-Up: Progressive Builds to Full Speed | none |
| 6 | `new:drl-speed-endurance-maximal-short-efforts` | `drl_8b4b85973b9c41` | Speed Endurance: Maximal Short Efforts | none |
| 7 | `new:drl-speed-endurance-efforts-above-test-speed` | `drl_b9870b306de67f` | Speed Endurance: Efforts Above Test Speed | none |
| 8 | `new:drl-isolated-solutions-low-intensity` | `drl_ed23bc43895ed8` | Isolated Solutions: Each Solution Drilled Separately at Low Intensity | light_technical |
| 9 | `new:drl-low-intensity-refinement-shadow-pads` | `drl_a0a401c1a1f9b0` | Low-Intensity Refinement: The Week's Item in Shadow and on Pads | light_technical |
| 10 | `new:drl-warm-up-standard-shoulder-cervical` | `drl_943bd2ab36b53f` | Warm-Up as Standard, Plus Shoulder-Specific and Cervical Work | none |
| 11 | `new:drl-robustness-cuff-scapular-thoracic-cervical-grip` | `drl_ccd7e2b04e7743` | Robustness: Cuff, Scapular, Thoracic, Cervical, Grip | none |
| 12 | `new:drl-competition-warm-up-rehearsal-wraps-movement-joint-prep` | `drl_6a0330c66453e7` | Competition Warm-Up Rehearsal: Wraps, General Movement, Joint Prep, Cervical Pre-Activation | light_technical |
| 13 | `new:drl-competition-warm-up-rehearsal-gloves-activation-routine` | `drl_0241c0c5b4dcdc` | Competition Warm-Up Rehearsal: Gloves, Activation, Pre-Performance Routine, Physical Activation | none |
| 14 | `new:drl-structured-debrief-at-the-break` | `drl_a5db6a80e4690e` | Structured Debrief at the Break | none |
| 15 | `new:drl-live-rounds-new-partner-bout-scenario` | `drl_8f398ebafd4d12` | Live Rounds: New Partner, a Bout Scenario Imposed | open_sparring |
| 16 | `new:drl-technical-rounds-on-what-failed` | `drl_74a68492b7bf0a` | Technical Rounds on What Failed | controlled_sparring |
| 17 | `new:drl-cool-down-recovery-nutrition-screen-log` | `drl_5146fb0b88c856` | Cool-Down and Recovery: Active Recovery, Mobility, Nutrition, Symptom Screen, Log | none |
| 18 | `new:drl-weekly-review-sheet` | `drl_5a4c1a9ba01995` | Weekly Review Sheet: Load, Sparring, Body, Decisions | none |
| 19 | `new:drl-movement-rounds-technical-sparring` | `drl_a0e03a5e15e78a` | Movement Rounds: Stage 3 Technical Sparring, Movement Only | controlled_sparring |
| 20 | `new:drl-skipping-shadow-footwork` | `drl_a9ff103e1c4043` | Skipping, Shadow, Footwork | none |
| 21 | `new:drl-wraps-checked-light-general-movement` | `drl_eeac123517a684` | Wraps Checked, Then Light General Movement | none |
| 22 | `new:drl-joint-prep-mobility-cervical-pre-activation` | `drl_e8c9827199d786` | Joint Prep and Mobility With Cervical Pre-Activation | light_technical |
| 23 | `new:drl-rest-breathe-gloves-on` | `drl_8fd6aaa8793cdc` | Rest, Breathe, Gloves On | none |
| 24 | `new:drl-short-sharp-activation-hands-feet` | `drl_b973b99ecca62f` | Short Sharp Activation: Fast Hands, Footwork Bursts | none |
| 25 | `new:drl-pre-performance-routine` | `drl_85f6341c624a21` | Pre-Performance Routine: Breathing, Cue Words, Imagery of the First Exchange | none |
| 26 | `new:drl-physical-activation-then-vaseline-mouthguard` | `drl_190554e0eba627` | Physical Activation to Raise Heart Rate and Temperature, Then Vaseline and Mouthguard | none |
| 27 | `new:drl-ring-walk` | `drl_0011ad94ece33f` | Ring Walk | none |
| 28 | `new:drl-weigh-in-fight-week-food-rehearsal` | `drl_874a49f4131634` | Weigh-In and Fight-Week Food Rehearsal | none |

The six Block Templates drills the camp links keep the ids BT-1 put on main (#2836): `drl_408f3d03aa64d9`, `drl_ddf04b03dfd01d`, `drl_def93d4f91bf72`, `drl_d09e5ee3ccf948`, `drl_b88470c1caa36b` and `drl_bced4f4097a90f`. No seed drill is edited.
