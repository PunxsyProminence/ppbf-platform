# PURGE-1 PR a plan: a purged person's name leaves partner notes and void reasons

Lane PURGE-1 (App Overwatch, 2026-12-11), from the AI release review of
8382707e. Read-only plan; nothing is built before "OVERWATCH: GO".
Checked at origin/main `1e1478a96f6ad0a131052f7f6d10d3a2d8114a55`.
Labels: OBSERVED (read in code, file:line), INFERRED, UNVERIFIED.

## Findings at origin/main

### R-A: partner note in `shadow_formula_observations.dimensions` is never scrubbed: CONFIRMED

- OBSERVED: the write. `apps/web/app/api/pilot/shadow/formulas/observations/route.ts:107-162`
  defines the adult's partner note: kind `sparring_partner_note` (`:123`), the
  trimmed name in `dimensions.partner`, 1 to 80 characters (`:124`, `:144-162`);
  stored at `:314-315`. Free text: it may name a minor.
- OBSERVED: the pain-note scrub to copy. `apps/web/scripts/pilot-cleanup-deleted-data.mjs:1197-1208`
  (inside `scrubGymNotes`, `:1160`, called for a purged child at `:1964` and a purged
  guardian at `:2212`): `btrim(left(regexp_replace(note, $2, '[name]', 'gi'), 500), E' \t\r\n')`,
  `where organization_id = $1 and note ~* $2`, pattern `namePattern(names, true)` (`:1166`),
  count `shadowGymPainNotesScrubbed`, reported as `pain_report_notes_names_scrubbed` /
  `would_scrub_pain_report_notes_names` in the log and the `data_purged` audit row (`shadowCountsFor`, `:2272-2282`).
- OBSERVED: the script names `shadow_formula_observations` nowhere (grep, 0 hits).
- OBSERVED: no trigger guards `pilot.shadow_formula_observations` (grep of `infra/azure/*.sql`:
  only indexes), so an UPDATE of `dimensions` needs no migration.

### R-A2: `sparring_exposure.void_reason` is never scrubbed: CONFIRMED

- OBSERVED: `infra/azure/pilot_slice_postgres_sparring_exposure_void_migration.sql:53-56` adds
  `void_reason` (1 to 500 characters, check at `:58-73`); written by
  `apps/web/src/server/pilot/sparringExposure.ts:485-489` (a gym admin's typed reason).
- OBSERVED: the purge script names `sparring_exposure` nowhere (grep, 0 hits).

### R-B: the void guard refuses any change to a voided row: CONFIRMED

- OBSERVED: `pilot_slice_postgres_sparring_exposure_void_migration.sql:93-97`: when
  `old.voided_at is not null`, any `to_jsonb(new) is distinct from to_jsonb(old)` raises
  `SPARRING_EXPOSURE_VOIDED`. `void_reason` is non-null only on voided rows (check `:58-73`),
  so every row the R-A2 scrub must change is a row the guard refuses.

None of the three is already fixed at origin/main.

## The fix (one PR)

All scrubs follow the pain-note rule exactly: same pattern (`namePattern(names, true)`, gym-wide,
the purged person's names), same match (`~* $2` in the purged person's organization only), same
replacement (`regexp_replace(..., $2, '[name]', 'gi')`), capped at the field's own limit and
edge-trimmed as the pain note is, and the same audit behaviour (a count per field, in the
dry-run `would_scrub_<field>_names` and real `<field>_names_scrubbed` keys of the log and the existing
`data_purged` audit row; no name in either). No second rule.

1. **R-A** (`scrubGymNotes`): when `pilot.shadow_formula_observations` exists,
   `update ... set dimensions = jsonb_set(dimensions, '{partner}', to_jsonb(btrim(left(regexp_replace(dimensions->>'partner', $2, '[name]', 'gi'), 80), E' \t\r\n')))
   where organization_id = $1 and observation_kind = 'sparring_partner_note' and dimensions->>'partner' ~* $2`.
   80 is the route's own limit. Only the `partner` key of a partner note changes; nothing else on
   the row. New count `shadowGymPartnerNotesScrubbed` -> `sparring_partner_notes`.
2. **R-A2** (`scrubGymNotes`): when the `void_reason` column exists,
   `update pilot.sparring_exposure set void_reason = btrim(left(regexp_replace(void_reason, $2, '[name]', 'gi'), 500), E' \t\r\n')
   where organization_id = $1 and void_reason ~* $2`, run inside the existing
   `withNameScrubPattern` (`:1389`), as the behaviour-key and behaviour-note scrubs are.
   New count `shadowGymVoidReasonsScrubbed` -> `sparring_void_reasons`.
   A scrubbed reason still meets the 1-to-500 check ("[name]" is never blank; the cap keeps 500).
3. **R-B** (new migration `pilot_slice_postgres_sparring_exposure_void_reason_scrub_migration.sql`,
   runner `pilot-apply-sparring-exposure-void-reason-scrub-migration.mjs`, slug
   `sparring-exposure-void-reason-scrub`): `create or replace` the guard function with one added
   admission on a voided row, the existing learning-loop pattern
   (`infra/azure/pilot_slice_postgres_learning_loop_migration.sql:80-85`, `:233-238`): allowed only
   when `pilot.name_scrub_pattern` is set for the transaction, `void_reason` becomes EXACTLY
   `btrim(left(regexp_replace(old.void_reason, <pattern>, '[name]', 'gi'), 500), E' \t\r\n')`, and
   `to_jsonb(new) - 'void_reason' = to_jsonb(old) - 'void_reason'`. Everything else is today's guard
   word for word: inserts arrive unvoided, the void changes nothing else, a void is never undone,
   no other column of a voided row moves, and a reason can only turn names into `[name]`.
   The runner pins `set local search_path to pg_catalog` before its readiness read, which checks
   the trigger as today and the function body for the three existing refusal markers plus
   `pilot.name_scrub_pattern`.
   Registration: `apps/web/package.json` (apply + test:migrations lines),
   `.github/workflows/apply-migrations.yml`, `migrationDispatchCoverage.test.ts` (shared add-a-line
   files; origin/main merged in before READY).
   Note for release (INFERRED from `:81` `create or replace`): re-applying the older
   `sparring-exposure-void` migration after this one would put back the stricter guard (the purge's
   void-reason scrub would then fail on voided rows, loudly, inside its savepoint). The new
   runner's readiness read detects that state. The old file is not edited.

**What does not change:** who may purge and when (retention windows, the blast-radius cap, the
savepoints), who reads partner notes (the observations GET: the athlete and their gym's staff)
and void reasons (staff history), every role, gate and consent rule, the audit row's existing
keys (two new count keys only, same shape), no new warning, no AI. Another gym's rows are never
matched (`organization_id = $1`). A live person's name stays.

## File allowlist

- `apps/web/scripts/pilot-cleanup-deleted-data.mjs`
- `infra/azure/pilot_slice_postgres_sparring_exposure_void_reason_scrub_migration.sql` (new)
- `apps/web/scripts/pilot-apply-sparring-exposure-void-reason-scrub-migration.mjs` (new) and its
  unit test
- `apps/web/src/server/pilot/gymNameScrubPurge.pg.test.ts` (extended)
- `apps/web/src/server/pilot/sparringExposureVoidReasonScrub.pg.test.ts` (new: the guard admits
  exactly the scrub and still refuses every other change to a voided row)
- shared registration lines: `apps/web/package.json`, `.github/workflows/apply-migrations.yml`,
  `apps/web/src/server/pilot/migrationDispatchCoverage.test.ts`
- this plan file

## Named test

`npm run test:migrations:gym-name-scrub-purge` (embedded Postgres only; never a shared database):
after the purge of the seeded child and guardian, no partner note and no void reason in the gym
names them, the live athlete's name stays, another gym's rows are untouched, the dry run counts and
changes nothing, and the `data_purged` row carries the two new counts and no name.
Negative control: the same suite against origin/main's purge script and schema fails (the partner
note and void reason still name the purged child). Also run: the new migration suite and the
runner unit test.

## Size

About 290 changed lines outside tests (purge script ~60, migration SQL ~80, runner ~140,
registrations ~10).

## Open PRs sharing a file

Re-checked 2026-12-12 with `gh api .../pulls?state=open`: none touches the purge script, the void
migration or the observations route. Shared add-a-line files only, merged at READY.

## Questions

None. Checked, not answered in (none needed): OWNER_DECISIONS.md (OD-2026-10-06-027, "Gym-wide"
name scrub), CLOUD_LANE_RULES.md, this brief's Overwatch ruling (follow the pain-note rule).

## Out of scope, reported (not fixed here)

OBSERVED, not in this brief's findings: `pilot.sparring_exposure` also holds `coach_note`,
`stop_reason` and `device_note` (`pilot_slice_postgres_sparring_exposure_and_load_migration.sql:75-85`),
and `pilot.sparring_incidents` holds `coach_note`, `follow_up_note` and `void_reason`
(`pilot_slice_postgres_sparring_incidents_migration.sql:117-138`); the purge scrubs none of them.
Left for Overwatch to brief; not touched in this PR.
