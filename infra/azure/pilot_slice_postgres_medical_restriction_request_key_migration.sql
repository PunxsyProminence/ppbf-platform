-- Medical restrictions: a request key, so one restriction entry records one restriction.
--
-- WHY (OD-2026-11-19-009 row "Failed saves", the save-failure file's P3; lane
-- SAVEFAIL-P3). The staff Medical restrictions panel records a restriction with
-- one POST to /api/pilot/coach/medical-restrictions (action 'record'). The server
-- gives every record a new random restriction_id and writes its audit row in the
-- same transaction (medicalRestrictions.ts recordMedicalRestriction), so when that
-- POST gets no clear answer (the gym's wifi drops) and the coach presses Save
-- again, a restriction that had already landed is recorded twice, with two audit
-- rows. A request key closes that: the panel makes one random id for one entry and
-- sends the same id on every press of that entry, and a second send of that id
-- returns the restriction the first one recorded instead of writing another. This
-- is the request key pilot.athlete_injuries, pilot.session_staff_notes and
-- pilot.intervention_executions already have
-- (pilot_slice_postgres_athlete_injury_request_key_migration.sql), with the same
-- limits.
--
-- WHAT CHANGES. One column on pilot.medical_restrictions:
--   request_key -- the id the caller's panel sent with the POST that recorded
--                  this restriction, or NULL when it sent none. Existing rows,
--                  and every restriction a caller without a key records, stay
--                  NULL, and nothing is compared for them.
-- One check: a key, when present, is not blank and at most 200 characters.
-- One partial unique index: a key names at most one restriction in an
-- organization. The app's release date, LBC date and void writes leave the key as it is.
--
-- Requires pilot.medical_restrictions
-- (pilot_slice_postgres_medical_restrictions_migration.sql); the `all` chain runs
-- it first.
--
-- Idempotent: add column if not exists; the check is added only when this table
-- has no check of that name, so a re-run (the `all` chain) does not re-scan the
-- table under an exclusive lock; create index if not exists. A same-named check
-- or index with any other definition is left for the runner's readiness check to
-- refuse. Additive only: nothing is dropped. No `begin;`/`commit;` here: the
-- runner (apps/web/scripts/pilot-apply-medical-restriction-request-key-migration.mjs)
-- opens the transaction.

alter table pilot.medical_restrictions
  add column if not exists request_key text null;

do $pilot_medical_restrictions_request_key_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_medical_restrictions_request_key_check'
      and conrelid = to_regclass('pilot.medical_restrictions')
  ) then
    alter table pilot.medical_restrictions
      add constraint pilot_medical_restrictions_request_key_check check (
        request_key is null or (length(btrim(request_key)) > 0 and length(request_key) <= 200)
      );
  end if;
end
$pilot_medical_restrictions_request_key_check$;

create unique index if not exists pilot_medical_restrictions_one_per_request_key
  on pilot.medical_restrictions(organization_id, request_key)
  where request_key is not null;

comment on column pilot.medical_restrictions.request_key is
  'Random id the caller''s panel sent for one restriction entry, or NULL when it sent none. Unique per organization when set (pilot_medical_restrictions_one_per_request_key): a repeated send returns the restriction it recorded instead of writing a second one. The app''s release date, LBC date and void writes leave it as it is.';
