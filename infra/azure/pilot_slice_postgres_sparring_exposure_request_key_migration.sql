-- Sparring exposure: a request key, so one segment entry records one segment.
--
-- WHY (OD-2026-11-19-009 row "Failed saves", the save-failure file's P3; lane
-- SAVEFAIL-P3). The coach Sparring Exposure screen records a segment with one
-- POST to /api/pilot/coach/sparring-exposure. The server gives every entry a new
-- random exposure_id and, when the entry names no segment number, the next number
-- for that athlete on that day (sparringExposure.ts recordSparringExposure), so
-- when that POST gets no clear answer (the gym's wifi drops) and the coach presses
-- Save again, a segment that had already landed is recorded twice, as two rounds.
-- A request key closes that: the screen makes one random id for one entry and
-- sends the same id on every press of that entry, and a second send of that id
-- returns the segment the first one recorded instead of writing another. This is
-- the request key pilot.athlete_injuries, pilot.medical_restrictions,
-- pilot.session_staff_notes and pilot.intervention_executions already have
-- (pilot_slice_postgres_medical_restriction_request_key_migration.sql), with the
-- same limits.
--
-- WHAT CHANGES. One column on pilot.sparring_exposure:
--   request_key -- the id the caller's screen sent with the POST that recorded
--                  this segment, or NULL when it sent none. Existing rows, and
--                  every segment a caller without a key records, stay NULL, and
--                  nothing is compared for them.
-- One check: a key, when present, is not blank and at most 200 characters.
-- One partial unique index: a key names at most one segment in an organization.
-- No app write changes a segment after it is recorded, so the key stays as sent.
--
-- Requires pilot.sparring_exposure
-- (pilot_slice_postgres_sparring_exposure_and_load_migration.sql); the `all`
-- chain runs it first.
--
-- Idempotent: add column if not exists; the check is added only when this table
-- has no check of that name, so a re-run (the `all` chain) does not re-scan the
-- table under an exclusive lock; create index if not exists. A same-named check
-- or index with any other definition is left for the runner's readiness check to
-- refuse. Additive only: nothing is dropped. No `begin;`/`commit;` here: the
-- runner (apps/web/scripts/pilot-apply-sparring-exposure-request-key-migration.mjs)
-- opens the transaction.

alter table pilot.sparring_exposure
  add column if not exists request_key text null;

do $pilot_sparring_exposure_request_key_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_sparring_exposure_request_key_check'
      and conrelid = to_regclass('pilot.sparring_exposure')
  ) then
    alter table pilot.sparring_exposure
      add constraint pilot_sparring_exposure_request_key_check check (
        request_key is null or (length(btrim(request_key)) > 0 and length(request_key) <= 200)
      );
  end if;
end
$pilot_sparring_exposure_request_key_check$;

create unique index if not exists pilot_sparring_exposure_one_per_request_key
  on pilot.sparring_exposure(organization_id, request_key)
  where request_key is not null;

comment on column pilot.sparring_exposure.request_key is
  'Random id the caller''s screen sent for one segment entry, or NULL when it sent none. Unique per organization when set (pilot_sparring_exposure_one_per_request_key): a repeated send returns the segment it recorded instead of writing a second one.';
