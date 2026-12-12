-- Sparring exposure: the retention purge may take a purged person's name out
-- of a voided segment's reason, and change nothing else.
--
-- WHY (lane PURGE-1 PR a, release review findings R-A2 and R-B; plan PR #2668,
-- OVERWATCH GO 2026-12-12). A void reason is typed by a gym admin and can name
-- a child. When a person is purged, their name leaves every kept note in the
-- gym (OD-2026-10-06-027, "Gym-wide"), the pain-note way
-- (scripts/pilot-cleanup-deleted-data.mjs scrubGymNotes). But a reason exists
-- only on a voided segment, and the void guard
-- (pilot_slice_postgres_sparring_exposure_void_migration.sql) refuses every
-- change to a voided segment, so the scrub could never run.
--
-- WHAT CHANGES. pilot.sparring_exposure_void_guard() is replaced with today's
-- guard plus ONE admission on a voided segment, the learning-loop guards' own
-- (pilot_slice_postgres_learning_loop_migration.sql, behaviour_keys_guard):
-- the purge sets its name pattern for the transaction
-- (pilot.name_scrub_pattern), and void_reason may become EXACTLY
--   btrim(left(regexp_replace(old.void_reason, <pattern>, '[name]', 'gi'), 500), E' \t\r\n')
-- -- the pain-note scrub's expression -- with every other column unchanged.
-- So the one admitted change can only turn names into [name]. With no pattern
-- set, or any other column moving, or any other reason, the segment is refused
-- as before (SPARRING_EXPOSURE_VOIDED). Everything else is the guard as it was:
-- an insert never arrives voided; the void changes nothing else; a void is never
-- undone.
--
-- WHAT DOES NOT CHANGE. No row is rewritten; no column, check or index
-- changes; the trigger is the same trigger. Who may void (the check and the
-- app) is untouched.
--
-- RE-APPLY ORDER. The older sparring-exposure-void migration also does
-- `create or replace` on this function: applied after this one, it puts back
-- the guard without the admission. The purge then refuses before deleting
-- anything (SPARRING_VOID_REASON_SCRUB_NOT_READY) until this migration is
-- applied again; this runner's readiness read checks the admission is there.
--
-- Requires pilot.sparring_exposure and its void columns
-- (pilot_slice_postgres_sparring_exposure_void_migration.sql); the `all`
-- chain runs that first.
--
-- Idempotent: create or replace function; the trigger is dropped and created
-- (it holds no data). No `begin;`/`commit;` here: the runner
-- (apps/web/scripts/pilot-apply-sparring-exposure-void-reason-scrub-migration.mjs)
-- opens the transaction.

create or replace function pilot.sparring_exposure_void_guard() returns trigger
language plpgsql as $$
declare
  void_columns constant text[] := array['voided_at', 'voided_by_account_id', 'voided_by_role', 'void_reason'];
  scrub_pattern text := coalesce(current_setting('pilot.name_scrub_pattern', true), '');
begin
  if tg_op = 'INSERT' then
    if new.voided_at is not null then
      raise exception 'SPARRING_EXPOSURE_INSERT_VOIDED: a segment is recorded first and marked entered in error afterwards';
    end if;
    return new;
  end if;

  if old.voided_at is not null then
    if to_jsonb(new) is not distinct from to_jsonb(old) then
      return new;
    end if;
    -- The retention purge's name scrub (scrubGymNotes): the reason becomes
    -- exactly what the purge's pattern makes of it; nothing else moves.
    if scrub_pattern <> ''
       and old.void_reason is not null
       and new.void_reason is not distinct from
         btrim(left(regexp_replace(old.void_reason, scrub_pattern, '[name]', 'gi'), 500), E' \t\r\n')
       and (to_jsonb(new) - 'void_reason') = (to_jsonb(old) - 'void_reason') then
      return new;
    end if;
    raise exception 'SPARRING_EXPOSURE_VOIDED: the segment is marked entered in error and takes nothing more';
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
