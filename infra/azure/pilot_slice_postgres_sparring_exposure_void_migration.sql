-- Sparring exposure: a wrong segment can be marked entered in error (void).
--
-- WHY (lane SPAR-3 PR a, outside review round 22 finding 22F-F5; plan PR #2587,
-- OVERWATCH GO 2026-12-11, Q1 A). A sparring segment could only be recorded:
-- one typed for the wrong member, the wrong day or the wrong type stayed on
-- file and in every count the coach-set cap is compared against
-- (sparringExposure.ts countHardOrOpenSparringDays). Incidents and bouts
-- already have a void (pilot_slice_postgres_sparring_incidents_migration.sql,
-- pilot_slice_postgres_bout_records_migration.sql); this gives a segment the
-- same one.
--
-- WHAT CHANGES. Four nullable columns on pilot.sparring_exposure, the
-- incidents' own:
--   voided_at             when the segment was marked entered in error;
--   voided_by_account_id  who marked it;
--   voided_by_role        their role, a gym admin's (organization_admin or
--                         admin) and nothing else;
--   void_reason           why, 1 to 500 characters, never blank.
-- One check: all four NULL, or all four set as above
-- (pilot_sparring_exposure_void_check, the text of
-- pilot_sparring_incidents_void_check).
-- One guard trigger: a segment is recorded first and voided afterwards (an
-- insert never arrives voided); the UPDATE that voids changes nothing else; a
-- voided segment takes no other change, so a void is set once and is never
-- undone. The row is kept: a voided segment stays on file and in the staff
-- history, marked; only the counts leave it out (sparringExposure.ts).
--
-- WHAT DOES NOT CHANGE. No existing row is rewritten: every segment on file
-- reads not voided (all four NULL), which is true. Nothing is dropped. A
-- segment's delete is untouched: segments still go with their athlete,
-- activity or gym by the existing cascades, and no app path deletes one. A
-- void raises and retracts no flag (Q2.3 A): the clearance and hold near
-- misses are raised once, when a segment saves.
--
-- A LATER MIGRATION NOTE. The guard compares the whole row, so a later
-- migration that backfills or rewrites a column (an UPDATE over existing
-- rows) is refused on voided segments: such a backfill skips voided rows
-- (where voided_at is null) or replaces this guard first. Today nothing
-- updates a segment but the void itself, and no foreign key sets a column of
-- this table to null or a default.
--
-- Requires pilot.sparring_exposure
-- (pilot_slice_postgres_sparring_exposure_and_load_migration.sql); the `all`
-- chain runs it first.
--
-- Idempotent: add column if not exists; the check is added only when this
-- table has no check of that name, so a re-run does not re-scan the table under
-- an exclusive lock; create or replace function; the trigger is dropped and
-- created (it holds no data). A same-named check with any other definition is
-- left for the runner's readiness check to refuse. No `begin;`/`commit;` here:
-- the runner (apps/web/scripts/pilot-apply-sparring-exposure-void-migration.mjs)
-- opens the transaction.

alter table pilot.sparring_exposure add column if not exists voided_at timestamptz null;
alter table pilot.sparring_exposure add column if not exists voided_by_account_id text null;
alter table pilot.sparring_exposure add column if not exists voided_by_role text null;
alter table pilot.sparring_exposure add column if not exists void_reason text null;

do $pilot_sparring_exposure_void_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_sparring_exposure_void_check'
      and conrelid = to_regclass('pilot.sparring_exposure')
  ) then
    alter table pilot.sparring_exposure
      add constraint pilot_sparring_exposure_void_check check (
        (voided_at is null and voided_by_account_id is null and voided_by_role is null and void_reason is null)
        or (voided_at is not null
          and voided_by_account_id is not null
          and coalesce(voided_by_role in ('organization_admin', 'admin'), false)
          and void_reason is not null
          and length(btrim(void_reason)) between 1 and 500)
      );
  end if;
end
$pilot_sparring_exposure_void_check$;

-- THE GUARD. Compares whole rows through jsonb, so a column a later migration
-- adds is covered without editing this function.
create or replace function pilot.sparring_exposure_void_guard() returns trigger
language plpgsql as $$
declare
  void_columns constant text[] := array['voided_at', 'voided_by_account_id', 'voided_by_role', 'void_reason'];
begin
  if tg_op = 'INSERT' then
    if new.voided_at is not null then
      raise exception 'SPARRING_EXPOSURE_INSERT_VOIDED: a segment is recorded first and marked entered in error afterwards';
    end if;
    return new;
  end if;

  if old.voided_at is not null then
    if to_jsonb(new) is distinct from to_jsonb(old) then
      raise exception 'SPARRING_EXPOSURE_VOIDED: the segment is marked entered in error and takes nothing more';
    end if;
    return new;
  end if;

  -- The UPDATE that marks a segment entered in error changes nothing else.
  if new.voided_at is not null
     and (to_jsonb(new) - void_columns) is distinct from (to_jsonb(old) - void_columns) then
    raise exception 'SPARRING_EXPOSURE_VOID_ONLY: marking a segment entered in error changes nothing else';
  end if;
  return new;
end
$$;

drop trigger if exists pilot_sparring_exposure_void_guard on pilot.sparring_exposure;
create trigger pilot_sparring_exposure_void_guard
  before insert or update on pilot.sparring_exposure
  for each row execute function pilot.sparring_exposure_void_guard();

comment on column pilot.sparring_exposure.voided_at is
  'When a gym admin marked this segment entered in error; NULL = not voided. A voided segment stays on file and is left out of every count (sparringExposure.ts). Set once, never undone (pilot_sparring_exposure_void_guard).';
comment on column pilot.sparring_exposure.void_reason is
  'Why the segment was marked entered in error, 1 to 500 characters; NULL when not voided.';
