-- Athlete injuries: a request key, so one Record injury entry records one injury.
--
-- WHY (OD-2026-11-19-009 row "Failed saves", the save-failure file's P3; lane
-- SAVEFAIL-P3). The coach's Athlete Safety page records an injury with one POST
-- to /api/pilot/coach/injuries (action 'record'). The server gives every record a
-- new random injury_id (athleteInjuries.ts recordInjury), so when that POST gets
-- no clear answer (the gym's wifi drops) and the coach presses Record injury
-- again, a record that had already landed is recorded twice. A request key closes
-- that: the page makes one random id for one entry and sends the same id on every
-- press of that entry, and a second send of that id returns the injury the first
-- one recorded instead of writing another. This is the request key
-- pilot.session_staff_notes and pilot.intervention_executions already have
-- (pilot_slice_postgres_session_staff_note_request_key_migration.sql), with the
-- same limits.
--
-- WHAT CHANGES. One column on pilot.athlete_injuries:
--   request_key -- the id the caller's page sent with the POST that recorded
--                  this injury, or NULL when it sent none. Existing rows, and
--                  every injury a caller without a key records, stay NULL, and
--                  nothing is compared for them.
-- One check: a key, when present, is not blank and at most 200 characters.
-- One partial unique index: a key names at most one injury in an organization.
-- An edit or an entered-in-error mark never changes the key.
--
-- Requires pilot.athlete_injuries
-- (pilot_slice_postgres_athlete_injuries_migration.sql); the `all` chain runs it
-- first.
--
-- Idempotent: add column if not exists; the check is added only when this table
-- has no check of that name, so a re-run (the `all` chain) does not re-scan the
-- table under an exclusive lock; create index if not exists. A same-named check
-- or index with any other definition is left for the runner's readiness check to
-- refuse. Additive only: nothing is dropped. No `begin;`/`commit;` here: the
-- runner (apps/web/scripts/pilot-apply-athlete-injury-request-key-migration.mjs)
-- opens the transaction.

alter table pilot.athlete_injuries
  add column if not exists request_key text null;

do $pilot_athlete_injuries_request_key_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_injuries_request_key_check'
      and conrelid = to_regclass('pilot.athlete_injuries')
  ) then
    alter table pilot.athlete_injuries
      add constraint pilot_athlete_injuries_request_key_check check (
        request_key is null or (length(btrim(request_key)) > 0 and length(request_key) <= 200)
      );
  end if;
end
$pilot_athlete_injuries_request_key_check$;

create unique index if not exists pilot_athlete_injuries_one_per_request_key
  on pilot.athlete_injuries(organization_id, request_key)
  where request_key is not null;

comment on column pilot.athlete_injuries.request_key is
  'Random id the caller''s page sent for one Record injury entry, or NULL when it sent none. Unique per organization when set (pilot_athlete_injuries_one_per_request_key): a repeated send returns the injury it recorded instead of writing a second one. Not changed by an edit or an entered-in-error mark.';
