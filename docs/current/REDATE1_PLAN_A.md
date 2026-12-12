# REDATE-1 PR a plan: re-sending an original track start after a re-date writes nothing (17C-F6 = 23E-F1)

Lane REDATE-1. This is a plan only, and nothing is built until "OVERWATCH: GO". It was checked at origin/main `3cd9009`.

## The finding, confirmed at origin/main

17C-F6 (= 23E-F1), from REVIEW-3P: "After a redate, repeating the original start writes a second full set" of blocks.

**CONFIRMED** (OBSERVED in the code):

- `apps/web/src/server/pilot/athleteTrackStart.ts:252-262`: the repeat check looks for each plan block on `starts_on = <planned day>`, which is the block's day as it is now.
- `apps/web/src/server/pilot/athleteTrackStart.ts:267` and `:287`: if every block matches, the start already exists. If only some match, the request is refused with `TRACK_START_CHANGED`. If none match, it falls through and writes a whole new set (`:294-338`).
- `apps/web/src/server/pilot/athletePlanAdvance.ts:268-275`: "Re-date the rest from today" moves `starts_on`/`ends_on` on every draft or active block. The block edit (`athleteDevelopmentBlocks.ts:522-523`) can move them too.
- So if the whole start is re-dated (block one still draft or active), re-sending the original day finds no match and writes a second set of N draft blocks. The existing pg test already shows this in its last step: `athleteTrackStart.pg.test.ts:451-457` ("None of it matching is a new start, as before") moves every block by 7 days, re-sends the original day, and expects `created: true` and 6 blocks. I ran it at origin/main and it passes, so the second set is written.
- No re-date case of the real `redateRestFromToday` is tested together with a re-sent start. (`athleteTrackStart.pg.test.ts:382` covers "a different start day is a new start" with no re-date in between.)

Nothing that has merged since fb5bbcdd fixes it.

## How the original day is known after a re-date: it is not, today, so this needs a new column (a migration)

- **Existing columns.** `pilot.athlete_development_blocks` has `starts_on`/`ends_on` (moved by the re-date and the block edit), `start_id` (an id, not a day, from `pilot_slice_postgres_athlete_plan_start_id_migration.sql`), `created_at` (a timestamp of the write, not the coach's day) and `source_track_block_id`. None of them keeps the coach's start day.
- **Audit rows.** The start's audit row stores field names and counts only, with no date (`athleteTrackStart.ts:335-357`). The re-date's row stores `fields: ['starts_on','ends_on']` and no shift (`athletePlanAdvance.ts:277-289`). Neither can rebuild the day, and adding a date to an audit row would change what that row means.
- **New column.** This adds `pilot.athlete_development_blocks.start_day date null`: the day the coach sent when the start was made. `athleteTrackStart.ts` writes it once, the same value on every block of one start, next to `start_id`. Nothing else writes it. The re-date updates only `starts_on, ends_on, updated_at`, and the block edit's patch does not name it. It is null on hand-written blocks and on blocks started before the column exists. It is a day and nothing else, and nothing derives load, readiness or "behind" from it.

## The fix

All of it is in `athleteTrackStart.ts`, inside the existing transaction and after the existing advisory lock (`:246`), so two concurrent repeats still serialize.

1. **New first check: the original day.** Read this athlete's blocks with `start_day = startsOn` whose `source_track_block_id` is one of the current version's plan blocks, grouped by `start_id`.
   - If one start holds every plan block once, it is the same start. The server returns that start's blocks as they are now (re-dated dates and current status) with `created: false`, and writes no block and no audit row. This is the ruling.
   - If a start was found with that original day but some of its plan blocks are gone (deleted), it is refused with `TRACK_START_CHANGED` and nothing is written, the same refusal as today's partial date match. (Build note, from reviewer 1: this is wider than today. A start with a block deleted AND the rest re-dated used to match nothing by date, so it was written again as a second set. It is now refused, with nothing written, until the coach clears the rest of that start.)
2. **Then the existing check, unchanged: current dates** (`:248-292`). It still covers:
   - re-sending the re-dated current day (today that returns the existing start, and it still does);
   - every start made before the column (null `start_day`), which keeps today's behaviour.
3. **A day that was never this start's day stays a new start**, as today. Neither check matches, so a full new start is written, now with its own `start_day`.
4. **The insert** writes `start_day = startsOn` on each block. The start's audit row `fields` list gains `'start_day'`, because that list names the fields written. No date goes into the audit row, and the row's meaning, event type, entity and actor are unchanged.
5. **The module comment** "ONE START PER (ATHLETE, TRACK, START DATE)" (`:48-56`) is rewritten to say a re-sent original day is the same start (REDATE-1, App Overwatch's ruling replaces "none matching is a new one" for that case).

### Edge cases, stated

- **Block one completed, the rest re-dated, the original day re-sent.** Today this is refused with `TRACK_START_CHANGED` (test `:431-449`). After the fix, the original-day check finds the whole start, so it returns the existing start and writes nothing. That is the ruling's "same start", and still nothing is written.
- **Re-dated twice (A, then B, then C), with B re-sent.** B is neither the original nor the current day, so it is a new start. The ruling covers the original day only. Covering B would need a history of days, which is out of scope.
- **The track edited (a new version) between start and re-send.** Unchanged and not this finding. Both checks match only the current version's plan blocks, as the date match does today (`:252-262`).
- **Two starts on the same original day.** These cannot both be written after the fix: the second is matched by the first. A legacy pair (null `start_day`) still falls to the date check.
- **Starts made before the migration that were already re-dated.** Their original day is unknown and cannot be rebuilt (see above), so they keep today's behaviour. See the question below.

## Migration (needed, per the section above)

- `infra/azure/pilot_slice_postgres_athlete_plan_start_day_migration.sql` adds one nullable `date` column with no default, no backfill, no index and no constraint. It has the readiness guard first (the blocks table and `start_id` exist). The add is catalog-guarded so a re-run takes no lock (the FU-1 pattern, as in `pilot_slice_postgres_athlete_plan_start_id_migration.sql:28-35`), and it has a column comment.
- `apps/web/scripts/pilot-apply-athlete-plan-start-day-migration.mjs` is the runner, shaped like the start-id runner: one transaction, `set local lock_timeout = '10s'`, and **`set local search_path to pg_catalog` before its readiness read** (the brief's rule). The readiness read checks the column is a nullable `date` with no default.
- The shared add-a-line files: `apps/web/package.json` (`pilot:apply-athlete-plan-start-day`, `test:migrations:athlete-plan-start-day`) and `.github/workflows/apply-migrations.yml` (the choice, the `all` chain after `athlete-plan-start-id`, and the case list). origin/main is merged in before READY.
- `migrationDispatchCoverage.test.ts`: from my reading, it derives the list from the workflow and needs no line. I will check this at build time and add one if it does need it.
- The whole-schema order comes from the workflow (`apps/web/scripts/lib/full-schema.mjs`), so `athleteTrackStart.pg.test.ts` gets the column with no change to the harness.

MIGRATIONS: athlete-plan-start-day (`pilot_slice_postgres_athlete_plan_start_day_migration.sql`). Not applied by this lane.

## File allowlist (PR a, the only PR)

- `apps/web/src/server/pilot/athleteTrackStart.ts`
- `apps/web/src/server/pilot/athleteTrackStart.pg.test.ts`
- `infra/azure/pilot_slice_postgres_athlete_plan_start_day_migration.sql` (new)
- `apps/web/scripts/pilot-apply-athlete-plan-start-day-migration.mjs` (new), with its runner test `apps/web/scripts/pilot-apply-athlete-plan-start-day-migration.test.ts` (new)
- `apps/web/src/server/pilot/athletePlanStartDayMigration.pg.test.ts` (new)
- shared: `apps/web/package.json`, `.github/workflows/apply-migrations.yml`, and `migrationDispatchCoverage.test.ts` only if it needs a line
- `docs/current/REDATE1_PLAN_A.md` (this plan)

These are not touched: the track-start route `app/api/pilot/coach/class-plans/start/route.ts` (its answer shape is unchanged), `athletePlanAdvance.ts`, `athleteDevelopmentBlocks.ts`, and every role, gate and reader. No open PR holds any of these files. I checked every open PR's files. The only overlap is SCHED-1 #2597's own migration, which touches the shared workflow and package.json lines (the registration-file exception).

## Tests

**The named pass/fail test**, in `athleteTrackStart.pg.test.ts`: `REDATE-1 17C-F6: after a re-date, re-sending the original start day returns the existing start and writes nothing`. It does the following:

- starts on a past day;
- re-dates with the real `redateRestFromToday`;
- re-sends the original day and expects `created: false`, the same block ids with the moved dates, still N blocks, and no new audit row;
- re-sends the current (re-dated) day, which also writes nothing;
- sends a day never used, which is a new start (2N blocks), with its own `start_day`.

Run with: `cd apps/web && npm run test:migrations:athlete-track-start` (the whole suite).

**Negative control:** the same test run against origin/main's `athleteTrackStart.ts` fails, because it writes a second set.

Tests that change because the ruling replaces what they pin:

- `:451-457`: the last step "None of it matching is a new start" becomes "every block moved, original day re-sent: the same start, nothing written". A brand-new day still writes a new start.
- `:431-449`: block one completed and the rest moved is no longer `TRACK_START_CHANGED`; it is the same start. The refusal is kept and tested on a start with a block deleted.
- `:463-476` ("two different starts"): it tampers with `created_at` only, which no longer separates starts that share a `start_id` and `start_day`. It is adjusted so block two really comes from another start (a different `start_id` and `start_day`). The date-check refusal it pins stays.

The migration's pg test (apply, re-apply with no lock, readiness, and the runner's search_path pin) and the runner unit test are shaped like the start-id pair.

## Size

About 200 changed lines outside tests:

- `athleteTrackStart.ts`: about +60/-15
- SQL: about 70
- runner: about 110
- shared registration lines: about 6

Tests are extra. The bulk is the migration runner, which follows the existing pattern.

## Rules kept

- Who may start or re-date a track is unchanged.
- A real new start on a new day still works.
- No new warnings, no AI, and no role, gate, reader, consent or audit meaning change.
- `start_day` is never shown to a family or an athlete. The family read is untouched.

## QUESTION FOR App Overwatch: should the migration fill `start_day` on blocks started before it?

Options (recommended first):

- **A. No backfill (recommended).** Starts made before the column keep today's match on current dates, so one of those starts that is re-dated later is still exposed to this finding. This follows the start-id migration's own precedent ("Nothing is backfilled and no existing row changes", `pilot_slice_postgres_athlete_plan_start_id_migration.sql:14-16`). The review calls the case narrow.
- **B. Backfill from today's dates.** For each start that has a `start_id`, set `start_day` to block one's current `starts_on`. A start that has not been re-dated yet is then protected against a later re-date. For a start already re-dated, this records the re-dated day, which was a real day of that start but not its original. It changes existing rows (an UPDATE under the runner's lock), and the readiness and pg test grow to match.

Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (re-date and track-start entries, including the TRK-6b choices, item 9), `docs/current/CLOUD_LANE_RULES.md`, this lane's brief, and `pilot_slice_postgres_athlete_plan_start_id_migration.sql`. No OVERWATCH comment exists yet on this PR.
