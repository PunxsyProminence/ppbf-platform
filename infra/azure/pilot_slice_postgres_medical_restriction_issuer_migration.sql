-- A fourth source for a USA Boxing medical restriction: a 30-day medical
-- suspension USA Boxing places on an athlete found in an unsanctioned event
-- (lane BB2-FU, PR FU-1; plan PR #2379, GO'd there).
--
-- WHY. pilot.medical_restrictions.source admits 'ringside_affidavit',
-- 'training_knockout_or_concussion' and 'other' (P22, medical-restrictions
-- migration). Until now a suspension issued by USA Boxing for an unsanctioned
-- event was recorded as 'other' with a note (plan PR #2309). The facts, applied
-- by OD-2026-12-02-005 item 1 from
-- docs/research/claude-science/2026-12-02-usab-design-items-validation.md item 8:
-- USA Boxing places athletes found in an unsanctioned event "on a 30-day
-- medical suspension" (USA Boxing Sanction Manual 2023, p.8).
--
-- WHAT. One check on one table, widened: pilot_medical_restrictions_source_check
-- admits 'usab_unsanctioned_event' as well as the three it admits today. Every
-- value it accepted before is still accepted, so no existing row can fail it.
-- No row changes: a row's source is fixed after insert (P22's guard trigger),
-- so a restriction recorded as 'other' stays 'other' with its note.
--
-- WHAT IT DOES NOT DO. It computes no end date from the 30 days and pre-fills
-- nothing: a coach still chooses the source and enters the dates (OD-2026-11-17-009,
-- OW25-36 A). It adds no gate: P22's gate reads every unvoided restriction the
-- same way, whatever its source. The words a coach sees for the new source come
-- in a later code PR (FU-4); until then the route refuses the value.
--
-- THE NAME IS KEPT, ON PURPOSE. The repository's usual widening gives the
-- replacement a new name (pilot-verify-schema.mjs). Here that would break the
-- next release: the `all` chain re-runs P22's runner, whose readiness counts
-- its ten constraints by name, pilot_medical_restrictions_source_check among
-- them. P22's own SQL creates the table `if not exists`, so its re-run never
-- puts the three-value check back over this one.
--
-- A LATER SOURCE IS ADDED HERE, NOT IN A LATER FILE. The `all` chain re-runs
-- this migration on every release, and its drop runs whenever the check is not
-- exactly the four-source one. A later file widening this check under the same
-- name would be narrowed back by this file on the next release, and that
-- release would fail once a row uses the added source. So a fifth source goes
-- into this file's list and the runner's SOURCE_CHECK_DEFINITION together, as
-- FU-3 does for the app-note-events save kinds.
--
-- NEVER ONE ALTER WITH BOTH. The drop and the add are separate ALTER
-- statements, never `alter table ... drop constraint X, add constraint X ...`:
-- pilot-verify-schema.mjs splits the SQL on semicolons and, within one piece,
-- reads an add before a drop, so that form would leave the verifier expecting
-- no source check at all.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-medical-restriction-issuer-migration.mjs) opens
-- the transaction itself and sets lock_timeout. Idempotent: each statement
-- reads the catalog before it alters, so a re-run over the four-source check
-- changes nothing and takes no lock on the table.

do $$
begin
  if to_regclass('pilot.medical_restrictions') is null then
    raise exception 'pilot.medical_restrictions is missing: apply the medical-restrictions migration first';
  end if;
end $$;

-- The check goes when it is not already the four-value one.
do $$
begin
  if exists (
    select 1 from pg_constraint
     where conname = 'pilot_medical_restrictions_source_check'
       and conrelid = to_regclass('pilot.medical_restrictions')
       and pg_get_constraintdef(oid) is distinct from
         'CHECK ((source = ANY (ARRAY[''ringside_affidavit''::text, ''training_knockout_or_concussion''::text, ''other''::text, ''usab_unsanctioned_event''::text])))'
  ) then
    alter table pilot.medical_restrictions drop constraint pilot_medical_restrictions_source_check;
  end if;
end $$;

-- The four-value check takes its place, under the same name.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_medical_restrictions_source_check'
       and conrelid = to_regclass('pilot.medical_restrictions')
  ) then
    alter table pilot.medical_restrictions
      add constraint pilot_medical_restrictions_source_check
      check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other', 'usab_unsanctioned_event'));
  end if;
end $$;
