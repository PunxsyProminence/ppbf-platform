# The 48-session youth manual, one page per week: draft name to template id (lane Y48-1)

The 12 pages in `docs/content-review/y48-drafts/y48-templates-DRAFT.csv` (branch `overwatch/phase1-content-drafts`, commit `f2d64e29b33f8f5e640d9e6555698f566df763ed`, sha256 `dbfb787306f73e051f41081f65bc0162f68ba99c555243166c6da53cd7820d89`) are one per week of plan `trk_c517c15740fb41`.

Weeks 1, 5 and 9 are the plan's three committed pages, rewritten in place under their lineage ids: one new version each at load. Their names change from "— Weeks 1–4 / 5–8 / 9–12, Monday to Thursday" to "— Week 1 / 5 / 9, Monday to Thursday", so their ids no longer match the mint of their names; the import keeps an item's id when its name changes (`apps/web/src/server/pilot/contentImport/ids.ts`, lines 15-18), and no test checks every committed row's id against its name (searched for `MINT.template` and `hex14` over `apps/web`: only new rows and test fixtures are minted).

The other nine carry a `NEW-` placeholder in the drafts. Each gets the id every committed template has: `wtp_` and the first 14 hex characters of sha256 of its name (`ids.ts`, `MINT.template`; 159 of 159 committed lineage rows match it at main `cd02e535`). None of the nine ids or names is already a committed template. The plan days (`y48-plan-days-DRAFT.csv`, same commit) take their ids from this list.

| Week | Draft name | Template id | Page name |
|---|---|---|---|
| 1 | `wtp_43c793b8f90e77` (rewrite) | `wtp_43c793b8f90e77` | 48-Session Fully Scripted Youth Coaching Manual — Week 1, Monday to Thursday |
| 2 | `NEW-y48-week-2` | `wtp_81f0ab5581a3b3` | 48-Session Fully Scripted Youth Coaching Manual — Week 2, Monday to Thursday |
| 3 | `NEW-y48-week-3` | `wtp_2b7c8ac59ea433` | 48-Session Fully Scripted Youth Coaching Manual — Week 3, Monday to Thursday |
| 4 | `NEW-y48-week-4` | `wtp_8bfa845493a84f` | 48-Session Fully Scripted Youth Coaching Manual — Week 4, Monday to Thursday |
| 5 | `wtp_ed57bea28de0f7` (rewrite) | `wtp_ed57bea28de0f7` | 48-Session Fully Scripted Youth Coaching Manual — Week 5, Monday to Thursday |
| 6 | `NEW-y48-week-6` | `wtp_f217d6d136229b` | 48-Session Fully Scripted Youth Coaching Manual — Week 6, Monday to Thursday |
| 7 | `NEW-y48-week-7` | `wtp_bc55dbbcbf167d` | 48-Session Fully Scripted Youth Coaching Manual — Week 7, Monday to Thursday |
| 8 | `NEW-y48-week-8` | `wtp_b94816e33f8881` | 48-Session Fully Scripted Youth Coaching Manual — Week 8, Monday to Thursday |
| 9 | `wtp_d861f584584788` (rewrite) | `wtp_d861f584584788` | 48-Session Fully Scripted Youth Coaching Manual — Week 9, Monday to Thursday |
| 10 | `NEW-y48-week-10` | `wtp_710a694c45709c` | 48-Session Fully Scripted Youth Coaching Manual — Week 10, Monday to Thursday |
| 11 | `NEW-y48-week-11` | `wtp_fa12736d4b250c` | 48-Session Fully Scripted Youth Coaching Manual — Week 11, Monday to Thursday |
| 12 | `NEW-y48-week-12` | `wtp_2c8a405f33ba20` | 48-Session Fully Scripted Youth Coaching Manual — Week 12, Monday to Thursday |

Step ids are `wti_` and the first 14 hex of sha256 of `<template id>:<ordinal>` (`MINT.templateItem`; 911 of 911 committed steps match it at `cd02e535`), so the rewrites' steps 1 to 13 or 14 keep their ids and week 5's old step 14 has none.

## Nothing looks these pages up by name

Searched `apps/web` (`*.ts`, `*.tsx`, `*.mjs`, `*.json`) at `cd02e535` for the three old names ("Weeks 1–4", "Weeks 5–8", "Weeks 9–12" with "Monday"): they appear only in test comments. The page ids appear only in `typedLinesContent.test.ts` and `backbone-export-youth-recreational.test.ts`, by id; the plan itself is named by its track id in `src/server/pilot/startableTracks.ts:35`. The only name match on library rows in `workoutTemplates.ts` (lines 930 and 937) is on drills. The plan opens its days by `template_lineage_id` (`seed_track_block_sessions.csv`). The import's near-duplicate name check passes: `content:validate --dataset all` adds no name warning (the one new warning is that eleven pages share one `details` text: the block notes the brief keeps the same on purpose; week 5's also lists its moved step).
