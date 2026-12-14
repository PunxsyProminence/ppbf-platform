-- Sparring free text: the retention purge may take a purged person's name out
-- of a segment's notes and an incident's notes, and change nothing else.
--
-- WHY (lane PURGE-1 PR b; plan PR #2690, OVERWATCH GO 2026-12-12, Q1 A). When
-- a person is purged their name leaves every kept note in the gym
-- (OD-2026-10-06-027, "Gym-wide"), by the purge's existing rules
-- (scripts/pilot-cleanup-deleted-data.mjs scrubGymNotes). Six typed columns
-- were never reached: pilot.sparring_exposure coach_note, stop_reason and
-- device_note, and pilot.sparring_incidents coach_note, follow_up_note and
-- void_reason. Both tables' guards refuse those changes: a voided segment
-- takes only the void-reason scrub (sparring-exposure-void-reason-scrub), and
-- an incident's facts are fixed, its follow-up set once and a voided record
-- frozen (sparring-incidents). No owner rule keeps incident records unchanged
-- (checked in the plan); that rule is the build design of PR #2309.
--
-- WHAT CHANGES. Both guard functions are replaced; each keeps every rule it
-- had and gains ONE admission, used only while the purge sets its name
-- pattern for the transaction (pilot.name_scrub_pattern, the learning-loop
-- guards' setting):
--   * pilot.sparring_exposure_void_guard(), on a voided segment: void_reason
--     (as before), coach_note, stop_reason and device_note may each stay or
--     become EXACTLY what the pattern makes of the old text -- plain
--     regexp_replace for the three notes (no length check on them), the
--     pain-note expression for the reason; every other column stays.
--   * pilot.sparring_incidents_guard(): coach_note and follow_up_note may each
--     stay or become exactly left(regexp_replace(...), 2000) (their 2000
--     limit), void_reason exactly PR a's expression; every other column,
--     updated_at and every recorder included, stays, and updated_at is not
--     bumped (Q1 A).
-- A live segment already takes any change; it is untouched here.
-- Both bodies carry the marker SPARRING_FREE_TEXT_NAME_SCRUB, which the purge
-- and this runner read: the purge refuses before deleting anything while
-- either guard lacks it (re-applying an older migration puts one back).
--
-- WHAT DOES NOT CHANGE. No row, column, check or index; the triggers are the
-- same triggers. Who may record, follow up or void is untouched.
--
-- Requires sparring-incidents and sparring-exposure-void-reason-scrub; the
-- `all` chain runs both first. Idempotent: create or replace function; each
-- trigger is dropped and created. No `begin;`/`commit;`: the runner
-- (apps/web/scripts/pilot-apply-sparring-free-text-name-scrub-migration.mjs)
-- opens the transaction.

create or replace function pilot.sparring_exposure_void_guard() returns trigger
language plpgsql as $$
declare
  void_columns constant text[] := array['voided_at', 'voided_by_account_id', 'voided_by_role', 'void_reason'];
  scrub_columns constant text[] := array['void_reason', 'coach_note', 'stop_reason', 'device_note'];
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
    -- SPARRING_FREE_TEXT_NAME_SCRUB. The retention purge's name scrub
    -- (scrubGymNotes): each free-text column stays or becomes exactly what the
    -- purge's pattern makes of it; nothing else moves.
    if scrub_pattern <> ''
       and (to_jsonb(new) - scrub_columns) = (to_jsonb(old) - scrub_columns)
       and (new.void_reason is not distinct from old.void_reason
            or (old.void_reason is not null
                and new.void_reason = btrim(left(regexp_replace(old.void_reason, scrub_pattern, '[name]', 'gi'), 500), E' \t\r\n')))
       and (new.coach_note = old.coach_note
            or new.coach_note = regexp_replace(old.coach_note, scrub_pattern, '[name]', 'gi'))
       and (new.stop_reason is not distinct from old.stop_reason
            or new.stop_reason = regexp_replace(old.stop_reason, scrub_pattern, '[name]', 'gi'))
       and (new.device_note is not distinct from old.device_note
            or new.device_note = regexp_replace(old.device_note, scrub_pattern, '[name]', 'gi')) then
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

-- The incident guard: pilot_slice_postgres_sparring_incidents_migration.sql's,
-- word for word, with the one admission at the head of the UPDATE branch.
create or replace function pilot.sparring_incidents_guard() returns trigger
language plpgsql as $$
declare
  gym_today date := (clock_timestamp() at time zone 'America/New_York')::date;
  sparring_day date;
  scrub_pattern text := coalesce(current_setting('pilot.name_scrub_pattern', true), '');
  scrub_columns constant text[] := array['coach_note', 'follow_up_note', 'void_reason'];
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from pilot.sparring_exposure e
                where e.organization_id = old.organization_id and e.exposure_id = old.exposure_id) then
      raise exception 'SPARRING_INCIDENT_NOT_DELETABLE: a sparring incident is never deleted; a gym admin marks one entered in error';
    end if;
    return old;
  end if;

  select coalesce(e.session_date, a.occurred_on) into sparring_day
    from pilot.sparring_exposure e
    left join pilot.activity_log a
      on a.organization_id = e.organization_id and a.activity_id = e.activity_id
   where e.organization_id = new.organization_id and e.exposure_id = new.exposure_id;

  if tg_op = 'INSERT' then
    if new.voided_at is not null then
      raise exception 'SPARRING_INCIDENT_INSERT_VOIDED: an incident is recorded first and marked entered in error afterwards';
    end if;
  else
    -- SPARRING_FREE_TEXT_NAME_SCRUB. The retention purge's name scrub
    -- (scrubGymNotes): while the purge's pattern is set, coach_note,
    -- follow_up_note and void_reason may each stay or become EXACTLY what the
    -- pattern makes of the old text; every other column, updated_at and every
    -- recorder included, stays word for word. Returned without the updated_at
    -- bump below: nobody edited the record (OVERWATCH Q1 A on #2690).
    if scrub_pattern <> ''
       and to_jsonb(new) is distinct from to_jsonb(old)
       and (to_jsonb(new) - scrub_columns) = (to_jsonb(old) - scrub_columns)
       and (new.coach_note = old.coach_note
            or new.coach_note = left(regexp_replace(old.coach_note, scrub_pattern, '[name]', 'gi'), 2000))
       and (new.follow_up_note = old.follow_up_note
            or new.follow_up_note = left(regexp_replace(old.follow_up_note, scrub_pattern, '[name]', 'gi'), 2000))
       and (new.void_reason is not distinct from old.void_reason
            or (old.void_reason is not null
                and new.void_reason = btrim(left(regexp_replace(old.void_reason, scrub_pattern, '[name]', 'gi'), 500), E' \t\r\n'))) then
      return new;
    end if;
    if (new.organization_id, new.incident_id, new.exposure_id, new.incident_type, new.involved, new.body_area,
        new.coach_note, new.recorded_by_account_id, new.recorded_by_role, new.recorded_at)
       is distinct from
       (old.organization_id, old.incident_id, old.exposure_id, old.incident_type, old.involved, old.body_area,
        old.coach_note, old.recorded_by_account_id, old.recorded_by_role, old.recorded_at) then
      raise exception 'SPARRING_INCIDENT_FIXED_FIELDS: the facts of a sparring incident are not edited; mark it entered in error and record it again';
    end if;
    if old.voided_at is not null
       and (new.time_loss_from, new.time_loss_recorded_by_account_id, new.time_loss_recorded_at,
            new.fully_available_on, new.return_recorded_by_account_id, new.return_recorded_at,
            new.follow_up_note, new.follow_up_recorded_by_account_id, new.follow_up_recorded_at,
            new.usab_report_filed_on, new.usab_report_recorded_by_account_id, new.usab_report_recorded_at,
            new.voided_at, new.voided_by_account_id, new.voided_by_role, new.void_reason)
           is distinct from
           (old.time_loss_from, old.time_loss_recorded_by_account_id, old.time_loss_recorded_at,
            old.fully_available_on, old.return_recorded_by_account_id, old.return_recorded_at,
            old.follow_up_note, old.follow_up_recorded_by_account_id, old.follow_up_recorded_at,
            old.usab_report_filed_on, old.usab_report_recorded_by_account_id, old.usab_report_recorded_at,
            old.voided_at, old.voided_by_account_id, old.voided_by_role, old.void_reason) then
      raise exception 'SPARRING_INCIDENT_VOIDED: the record is marked entered in error and takes nothing more';
    end if;
    -- The UPDATE that marks a record entered in error changes nothing else:
    -- no follow-up fact rides on it (Codex review on PR #2311).
    if old.voided_at is null and new.voided_at is not null
       and (new.time_loss_from, new.time_loss_recorded_by_account_id, new.time_loss_recorded_at,
            new.fully_available_on, new.return_recorded_by_account_id, new.return_recorded_at,
            new.follow_up_note, new.follow_up_recorded_by_account_id, new.follow_up_recorded_at,
            new.usab_report_filed_on, new.usab_report_recorded_by_account_id, new.usab_report_recorded_at)
           is distinct from
           (old.time_loss_from, old.time_loss_recorded_by_account_id, old.time_loss_recorded_at,
            old.fully_available_on, old.return_recorded_by_account_id, old.return_recorded_at,
            old.follow_up_note, old.follow_up_recorded_by_account_id, old.follow_up_recorded_at,
            old.usab_report_filed_on, old.usab_report_recorded_by_account_id, old.usab_report_recorded_at) then
      raise exception 'SPARRING_INCIDENT_VOID_ONLY: marking a record entered in error changes nothing else; record a follow-up first';
    end if;
    -- Each follow-up group, once on file, never changes: not its fact, not its recorder.
    if (old.time_loss_from is not null
        and (new.time_loss_from, new.time_loss_recorded_by_account_id, new.time_loss_recorded_at)
            is distinct from (old.time_loss_from, old.time_loss_recorded_by_account_id, old.time_loss_recorded_at))
       or (old.fully_available_on is not null
        and (new.fully_available_on, new.return_recorded_by_account_id, new.return_recorded_at)
            is distinct from (old.fully_available_on, old.return_recorded_by_account_id, old.return_recorded_at))
       or (old.follow_up_note <> ''
        and (new.follow_up_note, new.follow_up_recorded_by_account_id, new.follow_up_recorded_at)
            is distinct from (old.follow_up_note, old.follow_up_recorded_by_account_id, old.follow_up_recorded_at))
       or (old.usab_report_filed_on is not null
        and (new.usab_report_filed_on, new.usab_report_recorded_by_account_id, new.usab_report_recorded_at)
            is distinct from
            (old.usab_report_filed_on, old.usab_report_recorded_by_account_id, old.usab_report_recorded_at)) then
      raise exception 'SPARRING_INCIDENT_SET_ONCE: that follow-up fact is already on file';
    end if;
  end if;

  if new.time_loss_from is not null
     and (tg_op = 'INSERT' or old.time_loss_from is null) then
    if new.time_loss_from <= sparring_day then
      raise exception 'SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1: the first day lost is after the sparring day (IOC 2020 day 1)';
    end if;
    -- Recorded on the sparring day, the first day lost can be tomorrow.
    if new.time_loss_from > gym_today + 1 then
      raise exception 'SPARRING_INCIDENT_DATE_IN_FUTURE: the first day lost cannot be later than tomorrow';
    end if;
  end if;
  if new.fully_available_on is not null
     and (tg_op = 'INSERT' or old.fully_available_on is null) then
    if new.fully_available_on < sparring_day then
      raise exception 'SPARRING_INCIDENT_RETURN_BEFORE_DAY: the return date is before the sparring day';
    end if;
    if new.fully_available_on > gym_today then
      raise exception 'SPARRING_INCIDENT_DATE_IN_FUTURE: a return cannot be dated after today';
    end if;
    -- Only a return on the sparring day or the next is 0 days lost (IOC); a
    -- later one needs the first day lost, so an unknown never reads as 0.
    if new.time_loss_from is null and new.fully_available_on > sparring_day + 1 then
      raise exception 'SPARRING_INCIDENT_DAY_1_MISSING: a return after the next day means days were lost; record the first day lost';
    end if;
  end if;
  if new.usab_report_filed_on is not null
     and (tg_op = 'INSERT' or old.usab_report_filed_on is null) then
    if new.usab_report_filed_on < sparring_day then
      raise exception 'SPARRING_INCIDENT_REPORT_BEFORE_DAY: the report date is before the sparring day';
    end if;
    if new.usab_report_filed_on > gym_today then
      raise exception 'SPARRING_INCIDENT_DATE_IN_FUTURE: a report cannot be dated after today';
    end if;
  end if;

  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_sparring_incidents_guard on pilot.sparring_incidents;
create trigger trg_sparring_incidents_guard
  before insert or update or delete on pilot.sparring_incidents
  for each row execute function pilot.sparring_incidents_guard();

