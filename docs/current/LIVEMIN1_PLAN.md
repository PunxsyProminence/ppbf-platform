# LIVEMIN-1 plan: a plan step with no set minutes never shows or counts as 5 minutes

Lane LIVEMIN-1 (App build lane, wave 5, 2026-12-14). Plan only; nothing is built before "OVERWATCH: GO".
Read at origin/main `8b62a91c3990bb528232b770014d2e4a522ec084`. Paths are under `apps/web` unless they start with `infra/`.
Labels: OBSERVED (read in code at that sha, file:line), INFERRED, UNVERIFIED.

## 1. The fault, confirmed at origin/main

- OBSERVED `src/server/pilot/sessionScriptAuthoring.ts:75`: `export const DEFAULT_STEP_MINUTES = 5;`
- OBSERVED `src/server/pilot/sessionScriptAuthoring.ts:207`: a template step with `duration_minutes === null` that is not inside another step ends at `offset += step.duration_minutes ?? DEFAULT_STEP_MINUTES`, so it is saved as a 5 minute window and every later step starts 5 minutes on.
- OBSERVED `infra/azure/pilot_slice_postgres_workout_templates_v2_migration.sql:96-99` (`pilot_wti_no_contact_volume`): a template step above `light_technical` always has no minutes. So every live step made from a workout, not inside another step, is saved as 5 minutes today.
- OBSERVED the table has no way to say "not set": `infra/azure/pilot_slice_postgres_session_scripts_migration.sql:75-76,97` (`start_offset_min`/`end_offset_min` not null, `pilot_ssb_window` end > start).
- OBSERVED the TV counts it down: `src/server/pilot/gymTvs.ts:738` `seconds_to_scheduled_end = max(0, end_offset_min*60 - elapsed)`; `components/WallDisplay.tsx:289-298` reads it, `:1159-1172` shows it as "scheduled".
- Ruling it breaks: OD-2026-11-17-002 ruling 3, "Timers, issuing and any preset never read them; a coach sets contact volume in person."

## 2. Every reader of start_offset_min / end_offset_min, and what each shows for a step that is not set

"Unset plan" = a plan that holds at least one step that is not set. Live = contact level `conditioned`, `controlled_sparring` or `open_sparring` (above `light_technical`, `src/server/pilot/contentImport/vocabularies.ts:42`).

| Reader (OBSERVED file:line) | Today | After | PR |
|---|---|---|---|
| `src/server/pilot/sessionScriptAuthoring.ts:200-226` `blocksFromTemplateSteps` | 5 min placeholder | same placeholder offsets, plus `minutes_set: false` on a step with no minutes not inside another step | a |
| `src/server/pilot/sessionScriptAuthoring.ts:286-293,318` create: `lastEnd`, `statedLength` | stated length = max(workout length, last end incl. placeholders) | unset plan: stated length is the workout's own (`statedLength(template.duration_minutes, 0)`, same 10-300 rule); `WORKOUT_TEMPLATE_TOO_LONG` keeps counting placeholders (the table still needs valid offsets) | a |
| `src/server/pilot/sessionScriptAuthoring.ts:327-345` create insert | no mark | writes `minutes_set` | a |
| `src/server/pilot/sessionScriptAuthoring.ts:699-707` editor edit merge | takes typed minutes | an edit sets the mark when its minutes differ from what is stored, or when it carries `set_minutes: true` (the editor sends that when the coach types into a not-set step, PR b) | a |
| `src/server/pilot/sessionScriptAuthoring.ts:718-734` copy add | copies text, minutes from editor | carries the source block's mark (or set when the add carries `set_minutes: true`) | a |
| `src/server/pilot/sessionScriptAuthoring.ts:710,735-748` drill / text add | coach-placed | set (default true) | a |
| `src/server/pilot/sessionScriptAuthoring.ts:750-766` `moved`, `minutesChanged`, `totalMinutes` | recomputes length from last end | while the plan after the edit is still an unset plan, `totalMinutes` stays the stored value | a |
| `src/server/pilot/sessionScriptAuthoring.ts:777-789,814-823,848-869` insertNew / update / new-version copy | no mark | each carries `minutes_set` (update sets it; new-version `insert ... select` copies it or the edit's value) | a |
| `src/server/pilot/sessionScriptRendering.ts:37-50` `renderingFromBlocks` (coach text copy; re-rendered by `sessionScriptAuthoring.ts:239-251`, import `contentImport/datasets/sessionScripts.ts:100`) | "0-5 min  Sparring" | unset plan: each line shows the step's own length ("12 min"), a not-set step "You set the time" (live) or "No set time"; a plan with every step set is unchanged. Import passes `minutes_set: true` | a |
| `src/server/pilot/sessionScripts.ts:72-73,108` `SessionScriptBlockRow`, `BLOCK_FIELDS` (the plan read every screen uses) | no mark | gains `minutes_set` | a |
| `src/server/pilot/sessionScripts.ts:269-290` `coveredMinutes` | no non-test caller (OBSERVED grep) | unchanged | - |
| `src/server/pilot/sessionScriptProjection.ts:66-77,120-131` reader projection (athletes, families) | offsets only | gains `minutes_set` only; no label, words or contact added | a |
| `src/server/pilot/gymTvs.ts:513-595,712-740` TV read | countdown on every block | `GYM_TV_BLOCK_FIELDS` gains `minutes_set` and nothing else; `seconds_to_scheduled_end` is `null` when the current step or any earlier step is not set | a |
| `components/WallDisplay.tsx:231-299` `pickBlock`/`pickLiveSession` | parses offsets | parses `minutes_set` (missing reads as set); a null countdown already hides "scheduled" (`:289-298`, `:1159`, `:1170`) | a |
| `components/WallDisplay.tsx:1211-1213` TV strip | "0–5 min" | unset plan: own length "12 min"; not-set step "No set time" (Q2) | a |
| `app/api/pilot/session-scripts/route.ts:127-160` body checks | - | edit and copy-add accept an optional boolean `set_minutes`; no role or gate line touched | a |
| `app/coach/session-scripts/page.tsx:102-104` `blockWindow` (plan page) | "0-5 min" | as the text copy | b |
| `components/SessionScriptLiveDelivery.tsx:1703,1777,1977` class screen | "0-5 min" | as the text copy | b |
| `app/coach/session-scripts/SessionScriptEditor.tsx:196-203,318-360` editor | shows 0 / 5 | a not-set step shows empty minute fields and "You set the time"/"No set time"; typing minutes sends `set_minutes: true` | b |
| `scripts/backbone-export-youth-recreational.mjs:158,192,504` | exports offsets | unchanged; see Q4 | - |
| `src/server/pilot/contentImport/datasets/sessionScripts.ts:90-102`, `specs/sessionScripts.ts:103-126`, `vocabularies.ts:315` | import | unchanged; an imported plan states its minutes, so its rows take the column default (set) | - |

Readers of `session_script_blocks` that do not read the offsets (OBSERVED grep): `drillLibraryEdit.ts:422`, `sessionRunClass.ts:538`, `sessionScriptRuns.ts:391,542,617,768`, `behaviourObservations.ts:316,328`, `contentImport/lineage.ts:97`, `contentImport/referenceSetsDb.ts:66`. Unchanged.

The words "You set the time", "No set time" and the own-length form live in one pure helper in the existing `src/lib/sessionScriptWords.ts` (already client-safe; no new shared file, so no `PG_SUITE_DEPENDENCIES` entry).

## 3. Migration (PR a)

- `infra/azure/pilot_slice_postgres_session_script_block_minutes_set_migration.sql`: `alter table pilot.session_script_blocks add column if not exists minutes_set boolean not null default true;` with a comment citing OD-2026-11-17-002. Additive, safe to run twice. Every existing row reads set.
- Runner `apps/web/scripts/pilot-apply-session-script-block-minutes-set-migration.mjs`, registered like `session-run-blocks-done` (`apps/web/package.json:676,759`; `.github/workflows/apply-migrations.yml:314,512,524`).
- PR a's code reads and writes the column unconditionally: **it needs the migration applied before it is deployed.** The PR says so in its body. I never run it.

## 4. Plans already made (changed by nobody)

No existing row is changed. A 5 in the table cannot be told from a 5 a coach typed. Read-only count App Overwatch can run to decide:

```sql
select b.organization_id, count(*) as live_five_minute_steps_from_a_workout
  from pilot.session_script_blocks b
  join pilot.session_scripts s on s.organization_id = b.organization_id and s.script_id = b.script_id
 where s.source_document like 'Workout template: %'
   and b.what_to_explain like 'From the template: %'
   and b.contact_level in ('conditioned', 'controlled_sparring', 'open_sparring')
   and b.end_offset_min - b.start_offset_min = 5
 group by b.organization_id;
```

INFERRED: since `pilot_wti_no_contact_volume` forbids minutes on a live template step, such a row is the placeholder unless a coach typed 5 later or the step sat inside a 5 minute step. A new version keeps `source_document` (`sessionScriptAuthoring.ts:830-843`), so later versions are counted too.

## 5. Tests shown failing on main first

Unit (`src/server/pilot/sessionScriptAuthoring.test.ts`, `sessionScriptRendering` cases there, `components/wallSessionStrip.test.tsx`, `components/wallClocks.test.tsx`):
1. `blocksFromTemplateSteps`: a top-level `controlled_sparring` step with no minutes is `minutes_set: false`; a step with minutes, and a no-minutes step inside a set step, are `true`. Main: field absent, fails.
2. `renderingFromBlocks` of that plan has no "0-5 min"/"5-" range; it reads "You set the time" for the live step and own lengths for the others. Main: fails.
3. The TV strip shows "No set time" and own lengths; no "scheduled" countdown when the read gives null. Main: fails.

Real database (`src/server/pilot/sessionScriptAuthoring.pg.test.ts`, `src/server/pilot/gymTvs.pg.test.ts`, migration suite):
4. Make a plan from a workout with a live step with no minutes: the row is `minutes_set = false`; stated length is the workout's. Start a run, put it on a TV: `seconds_to_scheduled_end` is null for that step and for the step after it, a number for a set step before it. Main source on the migrated database: the row reads true and the TV gives 300 seconds, fails.
5. Editor save: a title-only edit keeps the mark; new minutes, or `set_minutes: true`, set it. New version (after a run) and a copied step carry the mark. Main: fails (no mark).
6. Migration runs twice cleanly; existing rows read true.

Negative control recorded in the build PR: tests 1-5 run against origin/main's source, red, then green on the branch.

## 6. Split, allowlist, size

**PR a** (this PR's build, after GO): the migration and runner; `src/server/pilot/sessionScriptAuthoring.ts`, `sessionScriptRendering.ts`, `sessionScripts.ts`, `sessionScriptProjection.ts`, `gymTvs.ts`, `src/lib/sessionScriptWords.ts`, `components/WallDisplay.tsx`, `app/api/pilot/session-scripts/route.ts`, `apps/web/package.json` and `.github/workflows/apply-migrations.yml` (registration lines only); tests above. About 300 changed lines outside tests.

**PR b** (its own draft and plan, after PR a merges and main holds #2735): `app/coach/session-scripts/page.tsx`, `components/SessionScriptLiveDelivery.tsx`, `app/coach/session-scripts/SessionScriptEditor.tsx`, their tests. About 120 lines. Existing button and text classes only.

Collisions, checked 2026-12-14 against all 19 open PRs: only #2735 (`components/SessionScriptLiveDelivery.tsx`, PR b's file, hence the wait) and #2553-#2557 (`apps/web/package.json`, a registration file: lines added, both sides kept).

## 7. Every lane, added

- No new request and no new read. The plan read and the TV read each select one more column of rows they already read; the editor save compares minutes it already has. Nothing new is taken off a screen while a read runs or when it fails.
- No list kept on screen after a failed read gains a count, badge or "nothing needs you" line from this change.
- No new write path: the editor save keeps its present lost-reply handling.

## 8. Who can read what

Unchanged. No `requireRole`, `requirePageRole`, `RoleSessionGate` or `allowedRoles` line is touched. Athletes and families gain only the mark on offsets they already see; the TV field list gains only `minutes_set`.
