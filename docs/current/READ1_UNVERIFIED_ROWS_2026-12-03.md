# READ-1: the three UNVERIFIED rows, 2026-12-03

**Status: COMPLETE as a read-only measurement.** Lane READ-1 (admin@ cloud lane; Jason 2026-12-03 "b", started on "i want to get everything started that missing"). Source: `docs/current/MISSING_WORK_MEASUREMENT_2026-12-03.md`, part (c) C2 row 1 and the rows it names in part (a). Nothing is built, no database was read, no migration was applied, and no ruling is reversed.

Measured at `main` `bc88445` (the merge of #2389). Evidence level: CODE_READ. No pg suite was run here (no database), so a claim that a test passes means "the test exists and asserts it"; CI on main is what runs it. Labels: OBSERVED (read in code at `file:line`), INFERRED, UNVERIFIED.

| # | Row | Verdict |
|---|---|---|
| 1 | `profileDb.ts` display-name read | **DONE.** Not a live bug. The line numbers in the row are stale. |
| 2 | Events freeze, organization half | **DONE by test; no live bug found.** The measurement's "no test is named" is wrong: a test exists. One residual difference is noted, with a fix only if the test ever fails. |
| 3a | DOC-041 scorecard and evaluation forms | **NOT BUILT** (forms). Only a read-only panel exists. |
| 3b | W6-TRK follow-ups | **NOT BUILT:** the stored start id and the `(organization_id, issue_id)` index. The plan ids against the live database are **UNVERIFIED** (needs a read-only database check, Overwatch's). The four TRK-6b choices are listed below. |

---

## 1. `profileDb.ts` display-name read: DONE

The row (ACTIVE_WORK.md "Athlete-self paths that still read no deletion mark") names `profileDb.ts:288-292` and `onePercentClub.ts` `resolveActorDisplayName`. It says both display-name reads were still open on 2026-10-05.

- **`onePercentClub.ts`: closed.** `resolveActorDisplayName` reads the athlete with `and deleted_at is null` (`apps/web/src/server/pilot/onePercentClub.ts:156-159`) and falls to "An athlete" (`:161`). The staff-name read below it goes through `storedStaffNameSql`, which carries the deletion check (see next bullet).
- **`profileDb.ts`: closed.** Lines 288-292 are no longer a name read: today they sit inside `resolveRelationship`'s portrait-circle comment (`apps/web/src/server/pilot/profileDb.ts:270-292`). The name reads in the file are:
  - `getSubjectIdentity` (`profileDb.ts:169-225`). The account select ends with `and ${accountNotDeletedSql('a')}` (`:191`), with a comment saying why (`:183-190`). `accountNotDeletedSql` refuses an account whose `deleted_at` is set and an account whose athlete row has `deleted_at` set (`apps/web/src/server/pilot/deletedAthletes.ts:67-82`). The athlete read at `profileDb.ts:201-206` has no filter of its own, and needs none: it is reached only after the account read above returned a row, so an athlete row with a mark never gets there. The comment at `:189-190` says the same.
  - The staff name: `storedStaffNameSql` (`profileDb.ts:179`) ends with `and ${accountNotDeletedSql('sdn_ap')}` (`apps/web/src/server/pilot/staffDisplayNameRead.ts:55-57`).
  - `resolveRelationship`'s two athlete reads carry `and a.deleted_at is null` (`profileDb.ts:332`, `:354`).
- **Tests that pin it** (OBSERVED, not run here): `athleteSelfPathsDeletion.pg.test.ts:508-519` ("the deleted athlete (login left open) and the deleted login are nobody": `getSubjectIdentity` resolves `null` for both) and `deletionScopeB.pg.test.ts` (imports `getSubjectIdentity`, line 115). `onePercentClub.test.ts:396` covers the mark behind the login.

**Smallest fix: none.** The row can be marked closed. The PR that added the `Scope B` comments was not identified (`git log` on this checkout shows only #2332 for `profileDb.ts`). The row can close on the code and tests above.

## 2. Events freeze, organization half: DONE by test

The row (ACTIVE_WORK.md "The events freeze checks only the NEW parent set, and organization deletion order") says #1165 closed half (1) and half (2) is "the same trigger-order exposure on organization deletion that the new tables guard against, without the organization check (its tests show organization deletion still removes the events)".

What the code says:

- The freeze that runs on delete is `pilot.calibration_annotation_events_freeze` in `infra/azure/pilot_slice_postgres_calibration_annotations_migration.sql:359-399`. On DELETE it reads the parent set (`:377-390`) and raises `CALIBRATION_ANNOTATION_SET_SUBMITTED` when it is submitted (`:392-395`). It has no organization check. The comment at `:361-366` says that when a set, clip or footage is deleted "the parent row goes first and this lookup finds nothing".
- #1165's trigger is UPDATE-only (`infra/azure/pilot_slice_postgres_calibration_events_freeze_old_parent_migration.sql:70-73`, `before update`), and its header says deletion is untouched (`:27-37`).
- The newer body-point tables handle the organization case explicitly: "An organization deletion reaches this table by its own foreign key too, and Postgres may run that cascade before the sets' one; so a row whose organization is gone is let through first, whatever its set says" (`infra/azure/pilot_slice_postgres_calibration_body_points_migration.sql:262-266`).
- **A test exists for the organization deletion of the events table.** `apps/web/src/server/pilot/calibrationEventsFreezeOldParent.pg.test.ts:502-510` ("deleting a whole organization removes them"): it builds a submitted set with a punch and a defence, runs `delete from pilot.organizations`, and expects zero events. The sibling suites assert the same for the newer tables: `calibrationBodyPoints.pg.test.ts:1438`, `calibrationReceivedPunch.pg.test.ts:1010`, and `calibrationBodyPointRules.pg.test.ts` and `calibrationRemarkPass.pg.test.ts` carry organization deletes too. So the measurement's sentence "no test is named that closes (2)" was a search miss.

Verdict: **not a live bug on the code evidence, and the exposure is pinned by a test.** Left as a difference, not a defect: the older freeze has no organization guard where the newer tables do. The cascade order Postgres picks is an engine detail, so the test passing in CI is the evidence; this lane could not run it. UNVERIFIED here: a CI run of that suite on main (Overwatch can read it from the latest `pg` job).

**Smallest fix, only if that test ever fails:** a new migration (not an edit of the old function, per the header reason at `...old_parent_migration.sql:21-24`) that `create or replace`s a second delete-side function with the body-point migration's "organization gone, let it through" line, as in `calibration_body_points_migration.sql:262-266`. Not needed today; do not build it.

## 3a. DOC-041 scorecard and evaluation forms: NOT BUILT (forms)

The row (Backbone list item 6) says "measure before building".

- **Built:** the catalog data. `pilot.scorecard_items`, `scorecard_scales`, `scorecard_score_caps`, `scorecard_anchor_clip_specs`, `behavior_kpi_lists` and `behavior_kpis` exist (lane CAT; `apps/web/src/server/pilot/contentImport/datasets/assessmentCatalog.ts`, `specs/assessmentCatalog.ts`), and `behaviorKpis.ts` reads DOC-041's seven drill KPIs for the coach drill page.
- **Built, read only:** the "What to score" panel (`apps/web/app/coach/drills/page.tsx:397-415`) and `GET /api/pilot/coach/behavior-kpis`. The page comment at `:365` says it shows DOC-041's drill KPIs "side by side, read only".
- **Not found:** any form, page or route that records a score, an evaluation or an anchor-clip rating. Searched `apps/web/app/api/pilot` route names for scor/assess/protocol/evaluat (no match) and non-test files in `apps/web/src` and `apps/web/app` for `scorecard_items` and `scorecard_scales` (only the content-import dataset and spec reach them). `app/shadow/scout/page.tsx` and `app/coach/visualization/page.tsx` mention "scorecard" in text only (INFERRED from the match, not read line by line).
- **No table to write the scores to.** The CAT migration creates the definitions (items, scales, caps, gates) and no table of recorded scores. So a form needs a schema first: a new migration and a plan PR. The ruling that the non-contact cap of 3 is "data, enforced nowhere yet" is in the CAT row of ACTIVE_WORK.md.

**Smallest next step:** none to build now. A plan PR (Opus; a migration and children's data) naming the table of recorded scores, who may score (coach only is the pattern of the neighbouring records), and whether an athlete or guardian ever sees a score (Jason's; not ruled in `OWNER_DECISIONS.md`: searched "scorecard" and "evaluation form"; OD-2026-11-16-003 rules only which KPIs show side by side). This is a large item, not the ~350-line TRK-1 shape; do not fold it into TRK-1.

## 3b. W6-TRK follow-ups

The row names four things. State of each on main:

1. **A stored start id for re-starting after a partial re-date: NOT BUILT.** A start has no id. It is computed: the k-th block an athlete holds for a plan block, oldest first, `row_number() over (partition by d.source_track_block_id order by d.created_at, d.block_id)` (`apps/web/src/server/pilot/athletePlanProgress.ts:151`; `athletePlanAdvance.ts:119`). The header of `athletePlanProgress.ts:25-34` says the same. Nothing in the schema stores it: the TRK-1 migration adds only `source_track_block_id` (`infra/azure/pilot_slice_postgres_athlete_development_block_source_track_migration.sql`, plan section 9.4). Risk if left: a start's number depends on creation order, so re-starting a plan after a partial re-date makes a new start number that shifts nothing, but deleting or re-creating an earlier block would renumber later starts (INFERRED from the query; not reproduced). **Smallest fix:** add a nullable `start_id uuid` column on `pilot.athlete_development_blocks`, written once by `athleteTrackStart.ts` for all blocks of one start, and partition the two queries by it where set. A migration: Opus, and TRK-1 of the C2 list.
2. **The `(organization_id, issue_id)` index: NOT BUILT.** `pilot.athlete_track_session_progress` has a foreign key `(organization_id, issue_id)` to `pilot.workout_issues` (`infra/azure/pilot_slice_postgres_athlete_track_session_progress_migration.sql:94-95`) and exactly one index, on `(organization_id, block_session_id)` (`:100-101`). A delete on `workout_issues` therefore scans the progress table. **Smallest fix:** `create index if not exists idx_athlete_track_session_progress_by_issue on pilot.athlete_track_session_progress(organization_id, issue_id) where issue_id is not null;` in a new migration (the existing file's header says "no action, optional" at `:41`, so the foreign key does not need it to work; it only speeds a delete). Same migration PR as item 1.
3. **Plan ids in `startableTracks.ts` against the live database: UNVERIFIED.** The file lists six lineage ids (`apps/web/src/server/pilot/startableTracks.ts:35-42`: `trk_d104860a7eccef`, `trk_a5e16184502c0f`, `trk_c517c15740fb41`, `trk_2e224d9fc9f63c`, `trk_eaa2ecb5091bff`, `trk_89c3ba325a7e0d`). Checking them against `pilot.training_tracks.lineage_id` in staging or production is a database read and this lane never touches one. **Smallest check:** Overwatch (or a read-only workflow) runs `select lineage_id from pilot.training_tracks` for the current versions and compares the six. Plan section 9.3 (`W6-TRK_START_ATHLETE_ON_TRACK_PLAN.md:139`) already records that Block Templates has blank week counts and so is not startable until `weeks` is filled; whether that was filled is part of the same read.
4. **The four TRK-6b choices:** below.

### The four TRK-6b choices that wait on Jason, as the source states them

The count "four TRK-6b choices" appears in `docs/current/ACTIVE_WORK.md` row "Backbone list of what is left", item (6) (line 224), and in `MISSING_WORK_MEASUREMENT_2026-12-03.md:63` and `:244`. **Neither file lists the four.** They are written in one place: the body of PR #2276 (TRK-6b, merged as `c545216d`), heading "Choices the plan did not spell out (please say if any is wrong)". Read with the REST endpoint `repos/PunxsyProminence/ppbf-platform/pulls/2276`. The text, as the PR states it:

1. "**Re-date moves dates later only.** If the first remaining block already starts today or later, the call is refused (`REDATE_NOTHING_TO_MOVE`, nothing changes) rather than pulling a future plan earlier. The ruling says "falls behind" and "shifts the remaining blocks' targets by the same number of days"; it does not say whether a click may also move targets earlier. Pulling dates earlier is a one-line change if wanted."
2. "**The anchor is the first remaining block, whichever block is named.** "From today" is read as: that block starts today. The plan does not say which block the shift is measured from."
3. "**Open the next block first, complete this one second.** `setDevelopmentBlockStatus` takes no transaction, so the two status changes are two writes. A failure between them leaves two active blocks (overlap is allowed by the Overwatch ruling on #2268) rather than a plan with nothing active, and running the click again finishes it. I did not edit `setDevelopmentBlockStatus` to take a transaction, so that function and its callers are unchanged."
4. "**`setDevelopmentBlockStatus` writes no audit row today**, so the module writes the click's audit row itself (outside the two status writes). A direct status change from the existing development-blocks route is still not audited; that is as before and not changed here."

Where each is now in code (OBSERVED):

- Choice 1 stands: `REDATE_NOTHING_TO_MOVE` is thrown when nothing remains and when the first remaining block starts today or later (`athletePlanAdvance.ts:260`, `:265`).
- Choice 2 stands: the shift is `today` minus the first remaining block's `starts_on` (`athletePlanAdvance.ts:258-262`, `remaining[0]`), whichever block the click named.
- Choice 3 has been overtaken by the later fix W6-FIX (Codex on #2276, OVERWATCH on #2292): the module now "writes both status changes itself, on one transaction" under row locks, opening the next block first and completing this one second (`athletePlanAdvance.ts:30-47`). So the "two writes, not one transaction" wording is out of date; what is left to choose is only the order.
- Choice 4: the module writes its own audit row on each click (`writePilotAuditEvent` at `athletePlanAdvance.ts:217` and `:277`). Whether a direct status change by the existing development-blocks route should be audited is still open.

**Who has said what:** Overwatch merged #2276 on 2026-11-29 without answering the four ("OVERWATCH: TRK-6b merged on green CI", PR #2276 comments) and the PR's own evidence section says "whether the later-only rule (choice 1) and the first-remaining anchor (choice 2) are what Overwatch meant is not settled". No ruling for any of the four was found in `OWNER_DECISIONS.md` (searched "REDATE_NOTHING", "later only", "re-date", "redate" and "TRK-6b"; the only TRK-6b hit is the build-lane list at `OWNER_DECISIONS.md:1607`, and the other matches are unrelated). The MISSING-MEASURE measurement says Jason's choice; this lane records them as written and does not rank them. If the owner wants a one-line recommendation: choices 1 and 2 are product behaviour (Jason's); 3 and 4 are engineering and could be Overwatch's.

## What this measurement did not do

- It ran no test and read no database. Items 2 and 3b(3) each name the read that would settle them.
- It did not read the Scope B PR to name which PR closed row 1.
- The DOC-041 search is by route and table name; a form built under a different name would be missed. A lane building from this should repeat the search.
- ACTIVE_WORK.md was not edited (Overwatch writes rows at merge).
