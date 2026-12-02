-- Sparring hard incidents (pilot.sparring_incidents) and the mouthpiece field
-- on a sparring segment (pilot.sparring_exposure.mouthpiece_worn). Backbone
-- schema proposal P20, approved 2026-10-25 (D-X01; docs/backbone/
-- SCHEMA_PROPOSAL.md P20, DATA_MODEL.md "Hard incidents"). Lane BB-2, PR BB2-1
-- (plan PR #2309, OVERWATCH GO 2026-12-02).
--
-- WHAT A ROW IS. One hard incident on one sparring segment: its type (H1
-- harder than agreed, H2 knockdown or count, H3 stopped for the head or
-- suspected concussion, H4 first-aid injury, H5 etiquette breach, H6 gear
-- failure), who was involved (the athlete, the partner, or both), the body
-- area for an injury, the coach's note, and -- at follow-up -- the dates that
-- give the days lost, a follow-up note, and the date a USA Boxing report was
-- filed. Round, partner, stopped_early and stop_reason are NOT copied here:
-- they live on the segment row this incident points at.
--
-- BODY AREA. The 20 body areas of the IOC 2020 consensus statement, Table 4
-- (Bahr et al., Br J Sports Med 2020;54:372-389; checked word for word in
-- docs/research/claude-science/2026-12-02-usab-design-items-validation.md item
-- 11). "multiple_regions" is ONE injury crossing two or more regions; several
-- injuries from one event are separate rows (IOC p.380). Null = not an injury,
-- or not recorded yet.
--
-- DAYS LOST ARE NEVER STORED OR TYPED (OD-2026-12-02-005 item 3). Two dates
-- are stored and the count is read from them (IOC p.379: counted from the day
-- after onset that the athlete cannot take part, "day 1", through the day
-- before full availability; a same- or next-day return is 0 days):
--   * time_loss_from      the first day the athlete could not train (day 1),
--                         always after the sparring day;
--   * fully_available_on  the day the athlete was fully available again.
-- Read as: fully_available_on set -> fully_available_on - time_loss_from days,
-- or 0 when time_loss_from is null (no day was lost; the guard allows that only
-- for a return on the sparring day or the next day); time_loss_from set and no
-- return date -> "still out" (right-censored, IOC); neither -> "not recorded",
-- never 0.
--
-- NEVER HOLDS A SAVE. Nothing here refuses a sparring entry. The notes an
-- incident brings (usab_incident_report on H2-H4, concussion_information on
-- H3) are shown by the app; they block nothing.
--
-- WHO WRITES (plan PR #2309, permissions approved by OVERWATCH). The member's
-- coach or a gym admin records an incident and its follow-up. The incident's
-- facts (body area included) are fixed once written. Each follow-up fact --
-- the first day lost, the return, the follow-up note, the USA Boxing report --
-- carries its own recorder and time, is set once with them, and is never
-- edited in place (P22's guard pattern), so a later follow-up never
-- overwrites who recorded an earlier one. A gym admin (organization_admin or
-- admin) may mark a record entered in error, with a required reason; the row
-- is kept, never deleted.
--
-- mouthpiece_worn (yes | no | unknown) sits beside headgear_worn (D-X01).
-- Existing segments read 'unknown', which is true: nobody recorded it. The
-- FUTURE note for a head or face injury logged without a mouthpiece or
-- headgear is OUT for now (OD-2026-12-02-005 item 3); this only records it.
--
-- pilot.medical_restrictions.linked_incident_id (P22) is text with no foreign
-- key; it can now hold this table's incident_id. That column is not changed.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-sparring-incidents-migration.mjs) opens the
-- transaction itself. Idempotent: create/add ... if not exists; named
-- constraints added only when absent.

do $$
begin
  if to_regclass('pilot.sparring_exposure') is null then
    raise exception 'SPARRING_INCIDENTS_REQUIRES_SPARRING_EXPOSURE: apply sparring-exposure first';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'pilot' and table_name = 'sparring_exposure' and column_name = 'session_date'
  ) then
    raise exception 'SPARRING_INCIDENTS_REQUIRES_SESSION_DATE: apply sparring-exposure-session-date first';
  end if;
end
$$;

alter table pilot.sparring_exposure add column if not exists mouthpiece_worn text not null default 'unknown';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'pilot_sparring_exposure_mouthpiece_check'
                 and conrelid = 'pilot.sparring_exposure'::regclass) then
    alter table pilot.sparring_exposure add constraint pilot_sparring_exposure_mouthpiece_check
      check (mouthpiece_worn in ('yes', 'no', 'unknown'));
  end if;
end
$$;

comment on column pilot.sparring_exposure.mouthpiece_worn is
  'yes | no | unknown (Backbone P20, D-X01). Rows written before this column read unknown: not recorded, never yes.';

create table if not exists pilot.sparring_incidents (
  organization_id                     text not null references pilot.organizations(organization_id) on delete cascade,
  incident_id                         uuid not null,
  exposure_id                         text not null,
  incident_type                       text not null
    constraint pilot_sparring_incidents_type_check check (
      incident_type in (
        'H1_harder_than_agreed',
        'H2_knockdown_or_count',
        'H3_stopped_head_or_suspected_concussion',
        'H4_first_aid_injury',
        'H5_etiquette_breach',
        'H6_gear_failure'
      )
    ),
  involved                            text not null
    constraint pilot_sparring_incidents_involved_check check (involved in ('athlete', 'partner', 'both')),
  body_area                           text null
    constraint pilot_sparring_incidents_body_area_check check (
      body_area is null or body_area in (
        'head', 'neck', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand',
        'chest', 'thoracic_spine', 'lumbosacral', 'abdomen', 'hip_groin', 'thigh',
        'knee', 'lower_leg', 'ankle', 'foot', 'region_unspecified', 'multiple_regions'
      )
    ),
  coach_note                          text not null default ''
    constraint pilot_sparring_incidents_coach_note_check check (length(coach_note) <= 2000),
  time_loss_from                      date null,
  time_loss_recorded_by_account_id    text null,
  time_loss_recorded_at               timestamptz null,
  fully_available_on                  date null,
  return_recorded_by_account_id       text null,
  return_recorded_at                  timestamptz null,
  follow_up_note                      text not null default ''
    constraint pilot_sparring_incidents_follow_up_note_check check (length(follow_up_note) <= 2000),
  follow_up_recorded_by_account_id    text null,
  follow_up_recorded_at               timestamptz null,
  usab_report_filed_on                date null,
  usab_report_recorded_by_account_id  text null,
  usab_report_recorded_at             timestamptz null,
  recorded_by_account_id              text not null,
  recorded_by_role                    text not null,
  recorded_at                         timestamptz not null default clock_timestamp(),
  voided_at                           timestamptz null,
  voided_by_account_id                text null,
  voided_by_role                      text null,
  void_reason                         text null,
  updated_at                          timestamptz not null default clock_timestamp(),
  primary key (organization_id, incident_id),
  -- Same gym as the segment, proven structurally. Cascade like every other
  -- child of a segment: when the segment goes (its athlete or its activity is
  -- removed), its incidents go with it. A direct delete is refused by the
  -- guard below.
  constraint pilot_sparring_incidents_exposure_fk
    foreign key (organization_id, exposure_id)
    references pilot.sparring_exposure(organization_id, exposure_id)
    on delete cascade,
  constraint pilot_sparring_incidents_recorded_role_check check (
    recorded_by_role in ('coach', 'organization_admin', 'admin')
  ),
  -- At least one day lost when both dates are on file; a return with no day
  -- lost is recorded with time_loss_from left null.
  constraint pilot_sparring_incidents_time_loss_check check (
    time_loss_from is null or fully_available_on is null or fully_available_on > time_loss_from
  ),
  -- Each follow-up fact comes with its own recorder and time, or none of them.
  constraint pilot_sparring_incidents_time_loss_signed_check check (
    (time_loss_from is null and time_loss_recorded_by_account_id is null and time_loss_recorded_at is null)
    or (time_loss_from is not null and time_loss_recorded_by_account_id is not null
        and time_loss_recorded_at is not null)
  ),
  constraint pilot_sparring_incidents_return_signed_check check (
    (fully_available_on is null and return_recorded_by_account_id is null and return_recorded_at is null)
    or (fully_available_on is not null and return_recorded_by_account_id is not null
        and return_recorded_at is not null)
  ),
  constraint pilot_sparring_incidents_follow_up_check check (
    (follow_up_note = '' and follow_up_recorded_by_account_id is null and follow_up_recorded_at is null)
    or (follow_up_note <> '' and follow_up_recorded_by_account_id is not null and follow_up_recorded_at is not null)
  ),
  constraint pilot_sparring_incidents_report_check check (
    (usab_report_filed_on is null and usab_report_recorded_by_account_id is null and usab_report_recorded_at is null)
    or (usab_report_filed_on is not null and usab_report_recorded_by_account_id is not null
        and usab_report_recorded_at is not null)
  ),
  constraint pilot_sparring_incidents_void_check check (
    (voided_at is null and voided_by_account_id is null and voided_by_role is null and void_reason is null)
    or (voided_at is not null
      and voided_by_account_id is not null
      and coalesce(voided_by_role in ('organization_admin', 'admin'), false)
      and void_reason is not null
      and length(btrim(void_reason)) between 1 and 500)
  )
);

create index if not exists idx_sparring_incidents_exposure
  on pilot.sparring_incidents(organization_id, exposure_id);

-- THE GUARD. Dates are checked against the segment's own sparring day (its
-- session_date, or its activity's occurred_on) and the gym's today
-- (America/New_York, as P22). Facts are fixed once written; each follow-up
-- fact is set once with its recorder; a voided record takes nothing more; a row is never deleted
-- directly; it goes only with its segment (in that cascade the segment's
-- delete is already visible here). A gym is never deleted around it: a gym
-- with athletes cannot be deleted (pilot.athletes' organization key has no
-- cascade), and a segment always has an athlete.
create or replace function pilot.sparring_incidents_guard() returns trigger
language plpgsql as $$
declare
  gym_today date := (clock_timestamp() at time zone 'America/New_York')::date;
  sparring_day date;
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

comment on table pilot.sparring_incidents is
  'Backbone P20 hard incidents on a sparring segment (H1-H6). Never holds a save. Days lost are read from time_loss_from and fully_available_on (IOC 2020), never stored or typed; no dates and no return = not recorded, never 0.';
