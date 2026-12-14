# Phase 1 pages, batches 2 to 5: draft name to template id (lane P1CONTENT-1, PR d)

The 15 new pages in `docs/content-review/phase1-drafts/phase1-batch{2..5}-*-DRAFT.csv` (branch `overwatch/phase1-content-drafts`, commit `05d6d830d78d0753fc76fa0a1b9845425d4d2547`) carry a `NEW-` placeholder. Each gets the id every committed template has: `wtp_` and the first 14 hex characters of sha256 of its name (`apps/web/src/server/pilot/contentImport/ids.ts`, `MINT.template`; all 144 committed templates match it at main `9c28f4c`). None of the 15 ids or names is already a committed template. The day map (`phase1-plan-days-MAP-DRAFT.csv`, same commit) uses the same `NEW-` names; the plan-days PR (#2749) takes its ids from this list.

| Batch | Draft name | Template id | Page name |
|---|---|---|---|
| 2 | `NEW-morning-mobility-10` | `wtp_f56ec03e8566f4` | Phase 1 — Foundation / Novice — Morning mobility, 10 minutes |
| 2 | `NEW-mobility-and-neck-25` | `wtp_5d852e1b01bd44` | Phase 1 — Foundation / Novice — Mobility and neck, 25 minutes |
| 2 | `NEW-boxing-skill-slip-and-hook` | `wtp_2a46bb0b7f2b98` | Phase 1 — Foundation / Novice — Boxing skill session, slip and lead hook, 90 minutes |
| 2 | `NEW-boxing-skill-rear-hook-and-uppercut` | `wtp_98ea97d14080c3` | Phase 1 — Foundation / Novice — Boxing skill session, rear hook and uppercut, 90 minutes |
| 3 | `NEW-strength-upper-explosive-70` | `wtp_13859f719dd656` | Phase 1 — Foundation / Novice — Strength session, upper explosive, 70 minutes |
| 3 | `NEW-restoration-40` | `wtp_42fb02a15e1899` | Phase 1 — Foundation / Novice — Restoration, 40 minutes |
| 3 | `NEW-sprints-40` | `wtp_df6a83de907263` | Phase 1 — Foundation / Novice — Conditioning session, sprints, 40 minutes |
| 4 | `NEW-easy-run-40` | `wtp_3fddf4d7eaf797` | Phase 1 — Foundation / Novice — Easy run, 30 to 40 minutes |
| 5 | `NEW-boxing-skill-defend-then-answer` | `wtp_ebc31b98ac5c5f` | Phase 1 — Foundation / Novice — Boxing skill session, defend then answer, 90 minutes |
| 5 | `NEW-boxing-skill-body-and-feints` | `wtp_2b55206c7f8e1d` | Phase 1 — Foundation / Novice — Boxing skill session, body shots and feints, 90 minutes |
| 5 | `NEW-boxing-skill-longer-combinations` | `wtp_b07ddcabcb0af1` | Phase 1 — Foundation / Novice — Boxing skill session, longer combinations, 90 minutes |
| 5 | `NEW-boxing-skill-counterpunching` | `wtp_c4ec35325a9042` | Phase 1 — Foundation / Novice — Boxing skill session, counterpunching, 90 minutes |
| 5 | `NEW-boxing-skill-distance` | `wtp_4d757fca541c2b` | Phase 1 — Foundation / Novice — Boxing skill session, distance, 90 minutes |
| 5 | `NEW-boxing-skill-ring-control` | `wtp_0ee1b32c5dfe03` | Phase 1 — Foundation / Novice — Boxing skill session, ring control, 90 minutes |
| 5 | `NEW-boxing-skill-pivots-and-angles` | `wtp_9271c7076030f2` | Phase 1 — Foundation / Novice — Boxing skill session, pivots and angles, 90 minutes |

The other 9 pages of these batches keep the ids they already have (rewrites, one new version each at load).
