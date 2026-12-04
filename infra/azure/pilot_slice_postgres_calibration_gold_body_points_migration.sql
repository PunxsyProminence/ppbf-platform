-- Gold body points and held-out boxers: storage only (lane PUNCH-1, PR 7a;
-- plan PR #2390, item 7 design comment 7412496660, OVERWATCH GO comment
-- 7412772776 with 7-Q1 to 7-Q4 all A).
--
-- WHY. "Coach-marked body points, adults only, may become gold reference
-- records with a locked held-out test set" (OD-2026-12-03-016). A gold record
-- (calibration-gold) carries an adjudicated reading; nothing yet says whose
-- body points it took, and nothing holds a boxer out of training.
--
-- WHAT. Two new tables, each with its keys and one guard trigger. It alters no
-- existing table and writes no row. Nothing writes either table until PR 7b-1.
--
-- 1. pilot.teach_heldout_boxer_groups -- one row holds one boxer (a numbered
--    group from capture-take-marks, which names nobody) out of training, in
--    one gym: the gym, the boxer, and when. No name, free-text or account
--    column; who held the boxer out goes to the audit row, as the take marks'
--    adults-only confirmation does. ONCE OUT, ALWAYS OUT (7-Q3 A): an UPDATE is
--    refused, and a DELETE is refused while the gym and the boxer both still
--    exist. Deleting either removes the row, so every cascade passes, and the
--    boxer table holds no key to a person, so no person's deletion is blocked.
--
-- 2. pilot.calibration_gold_body_readings -- whose body points a gold record
--    took: one row per record, pointing at one side's event, whose body points
--    are already frozen with its submitted set (7-Q2 A: point to it, no copy).
--    An INSERT is refused unless
--      - the record is 'gold' and was promoted in this same transaction
--        (promoted_at = now()), so a reading is chosen as part of promotion;
--      - the adjudication's resolution allows that side (7-Q1 A): accept_a
--        allows a, accept_b allows b, agreement allows either, and every other
--        resolution allows none;
--      - the set and the event are that side's in the adjudication;
--      - the set is submitted under boxing-ontology-0.4 or 0.5, whose
--        submission needs every event's body points complete;
--      - the take the record's footage came from is confirmed adults-only
--        (7-Q4 A). That refusal says only "not confirmed adults-only".
--    An UPDATE is refused. A DELETE is refused while the gym, the record and
--    the event all still exist; deleting any of them removes the row.
--
-- DELETION STILL WORKS, AND MUST (the calibration-gold header): each guard
-- refuses a DELETE only while every row the key points at still exists. In a
-- cascade one of them is already gone when the guard looks, in whatever order
-- PostgreSQL runs the cascades: the body-moments guard's form
-- (calibration-body-points).
--
-- KNOWN LIMITS (PR 7a review):
--   - TRUNCATE passes both guards, which fire on rows. It needs the table's
--     owner or the TRUNCATE privilege, no runtime file issues one, and
--     readiness cannot see that one happened. No TRUNCATE guard is added: it
--     would refuse `truncate pilot.organizations ... cascade`, which
--     rehomeTestLogin.pg.test.ts runs.
--   - "Promoted in this transaction" rests on promoted_at being written only by
--     promotion. The gold freeze holds the provenance columns, not promoted_at
--     or promoted_by_account_id, so re-stamping an earlier promotion's
--     promoted_at with now() meets the rule. gold.ts promotes only from
--     'candidate'; a direct writer could. This migration alters no existing
--     table, so it leaves that open.
--
-- Idempotent (capture-take-marks' form): the tables by `create table if not
-- exists`, the functions by `create or replace`, and every key, check, trigger
-- and index behind a catalog read BEFORE it is added, so a re-run of this SQL
-- takes no lock on the gold records, the events or the boxer table (nor on
-- these two), and puts back any one piece that went missing. The first apply
-- takes a SHARE ROW EXCLUSIVE lock on each table a new key points at, for the
-- moment it takes to add a key to an empty table.
--
-- DEPENDS ON calibration-gold (and the annotations and adjudication migrations
-- under it) and capture-take-marks.
--
-- No begin/commit here: pilot-apply-calibration-gold-body-points-migration.mjs
-- wraps the file and its readiness check in one transaction, with lock_timeout
-- set right after BEGIN.

do $calibration_gold_body_points$
begin
  if to_regclass('pilot.calibration_gold_records') is null
     or to_regclass('pilot.calibration_annotation_events') is null
     or to_regclass('pilot.teach_boxer_groups') is null then
    raise exception 'pilot.calibration_gold_records, pilot.calibration_annotation_events or pilot.teach_boxer_groups is missing: apply the calibration-gold and capture-take-marks migrations first';
  end if;
end
$calibration_gold_body_points$;

create table if not exists pilot.teach_heldout_boxer_groups (
  organization_id text not null,
  boxer_group_id text not null,
  held_out_at timestamptz not null default now()
);

create table if not exists pilot.calibration_gold_body_readings (
  organization_id text not null,
  gold_record_id text not null,
  from_set text not null,
  annotation_set_id text not null,
  source_event_id text not null,
  created_at timestamptz not null default now()
);

-- The held-out guard. 7-Q3 A: a held-out boxer is never put back.
create or replace function pilot.teach_heldout_boxer_groups_guard()
returns trigger
language plpgsql
as $teach_heldout_boxer_groups_guard$
begin
  if tg_op = 'UPDATE' then
    raise exception 'TEACH_HELDOUT_BOXER_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE: refused only while the gym and the boxer both still exist, so a
  -- cascade from either passes.
  if exists (select 1 from pilot.organizations where organization_id = old.organization_id)
     and exists (
       select 1 from pilot.teach_boxer_groups
        where organization_id = old.organization_id and boxer_group_id = old.boxer_group_id
     )
  then
    raise exception 'TEACH_HELDOUT_BOXER_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$teach_heldout_boxer_groups_guard$;

-- The reading's guard. Every INSERT refusal is a check_violation; an UPDATE or
-- a DELETE refusal is a restrict_violation, the calibration freezes' code.
create or replace function pilot.calibration_gold_body_readings_guard()
returns trigger
language plpgsql
as $calibration_gold_body_readings_guard$
declare
  record_state text;
  record_promoted_at timestamptz;
  resolution text;
  side_set text;
  side_event text;
  set_status text;
  set_version text;
  confirmed_at timestamptz;
begin
  if tg_op = 'UPDATE' then
    raise exception 'CALIBRATION_GOLD_BODY_READING_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'DELETE' then
    if exists (select 1 from pilot.organizations where organization_id = old.organization_id)
       and exists (
         select 1 from pilot.calibration_gold_records
          where organization_id = old.organization_id and gold_record_id = old.gold_record_id
       )
       and exists (
         select 1 from pilot.calibration_annotation_events
          where organization_id = old.organization_id
            and annotation_set_id = old.annotation_set_id
            and event_id = old.source_event_id
       )
    then
      raise exception 'CALIBRATION_GOLD_BODY_READING_IS_FINAL'
        using errcode = 'restrict_violation';
    end if;
    return old;
  end if;

  select g.governance_state, g.promoted_at, a.resolution_type,
         case new.from_set when 'a' then a.annotation_set_id_a when 'b' then a.annotation_set_id_b end,
         case new.from_set when 'a' then a.source_event_id_a when 'b' then a.source_event_id_b end,
         t.adults_only_confirmed_at
    into record_state, record_promoted_at, resolution, side_set, side_event, confirmed_at
    from pilot.calibration_gold_records g
    join pilot.calibration_adjudications a
      on a.organization_id = g.organization_id and a.adjudication_id = g.adjudication_id
    left join pilot.video_sessions v
      on v.organization_id = g.organization_id and v.video_session_id = g.video_session_id
    left join pilot.capture_takes t
      on t.organization_id = v.organization_id and t.capture_take_id = v.capture_take_id
   where g.organization_id = new.organization_id and g.gold_record_id = new.gold_record_id;

  -- Promoted in this transaction: now() is the transaction's start, the time
  -- promotion writes.
  if record_state is distinct from 'gold' or record_promoted_at is distinct from now() then
    raise exception 'CALIBRATION_GOLD_BODY_READING_NOT_PROMOTED_NOW'
      using errcode = 'check_violation';
  end if;

  if not coalesce(
       (resolution = 'accept_a' and new.from_set = 'a')
       or (resolution = 'accept_b' and new.from_set = 'b')
       or (resolution = 'agreement' and new.from_set in ('a', 'b')),
       false)
  then
    raise exception 'CALIBRATION_GOLD_BODY_READING_SIDE_NOT_ACCEPTED'
      using errcode = 'check_violation';
  end if;

  if new.annotation_set_id is distinct from side_set or new.source_event_id is distinct from side_event then
    raise exception 'CALIBRATION_GOLD_BODY_READING_NOT_THAT_SIDE'
      using errcode = 'check_violation';
  end if;

  select status, ontology_version into set_status, set_version
    from pilot.calibration_annotation_sets
   where organization_id = new.organization_id and annotation_set_id = new.annotation_set_id;
  -- A set's version is never null, so a found set is judged on both.
  if set_status is distinct from 'submitted'
     or set_version not in ('boxing-ontology-0.4', 'boxing-ontology-0.5')
  then
    raise exception 'CALIBRATION_GOLD_BODY_READING_SET_NOT_SUBMITTED_WITH_BODY_POINTS'
      using errcode = 'check_violation';
  end if;

  if confirmed_at is null then
    raise exception 'not confirmed adults-only'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$calibration_gold_body_readings_guard$;

do $calibration_gold_body_points$
begin
  -- The held-out boxers: one row per boxer, keyed to the gym and to the boxer.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_heldout_boxer_groups'::regclass and conname = 'teach_heldout_boxer_groups_pkey'
  ) then
    alter table pilot.teach_heldout_boxer_groups
      add constraint teach_heldout_boxer_groups_pkey primary key (organization_id, boxer_group_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_heldout_boxer_groups'::regclass and conname = 'teach_heldout_boxer_groups_organization_fk'
  ) then
    alter table pilot.teach_heldout_boxer_groups
      add constraint teach_heldout_boxer_groups_organization_fk
      foreign key (organization_id) references pilot.organizations(organization_id)
      on delete cascade;
  end if;

  -- Carries the gym, so a gym cannot hold out another gym's boxer. The
  -- capture-take-marks runner admits this key into the boxer table by name.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_heldout_boxer_groups'::regclass and conname = 'teach_heldout_boxer_groups_boxer_group_fk'
  ) then
    alter table pilot.teach_heldout_boxer_groups
      add constraint teach_heldout_boxer_groups_boxer_group_fk
      foreign key (organization_id, boxer_group_id)
      references pilot.teach_boxer_groups(organization_id, boxer_group_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'pilot.teach_heldout_boxer_groups'::regclass
       and tgname = 'teach_heldout_boxer_groups_guard' and not tgisinternal
  ) then
    create trigger teach_heldout_boxer_groups_guard
      before update or delete on pilot.teach_heldout_boxer_groups
      for each row
      execute function pilot.teach_heldout_boxer_groups_guard();
  end if;

  -- The readings: one per gold record, a or b, keyed to the record and to the
  -- event, each carrying the gym.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_gold_body_readings'::regclass
       and conname = 'pilot_calibration_gold_body_readings_pkey'
  ) then
    alter table pilot.calibration_gold_body_readings
      add constraint pilot_calibration_gold_body_readings_pkey primary key (organization_id, gold_record_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_gold_body_readings'::regclass
       and conname = 'pilot_calibration_gold_body_readings_from_set_check'
  ) then
    alter table pilot.calibration_gold_body_readings
      add constraint pilot_calibration_gold_body_readings_from_set_check check (from_set in ('a', 'b'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_gold_body_readings'::regclass
       and conname = 'pilot_calibration_gold_body_readings_organization_fk'
  ) then
    alter table pilot.calibration_gold_body_readings
      add constraint pilot_calibration_gold_body_readings_organization_fk
      foreign key (organization_id) references pilot.organizations(organization_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_gold_body_readings'::regclass
       and conname = 'pilot_calibration_gold_body_readings_record_fk'
  ) then
    alter table pilot.calibration_gold_body_readings
      add constraint pilot_calibration_gold_body_readings_record_fk
      foreign key (organization_id, gold_record_id)
      references pilot.calibration_gold_records(organization_id, gold_record_id)
      on delete cascade;
  end if;

  -- To the events' set key (pilot_calibration_events_set_key), so the event
  -- is in the set this row names.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_gold_body_readings'::regclass
       and conname = 'pilot_calibration_gold_body_readings_event_fk'
  ) then
    alter table pilot.calibration_gold_body_readings
      add constraint pilot_calibration_gold_body_readings_event_fk
      foreign key (organization_id, annotation_set_id, source_event_id)
      references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id)
      on delete cascade;
  end if;

  -- What the event key's cascade looks readings up by.
  if to_regclass('pilot.idx_calibration_gold_body_readings_event') is null then
    create index idx_calibration_gold_body_readings_event
      on pilot.calibration_gold_body_readings(organization_id, annotation_set_id, source_event_id);
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'pilot.calibration_gold_body_readings'::regclass
       and tgname = 'pilot_calibration_gold_body_readings_guard' and not tgisinternal
  ) then
    create trigger pilot_calibration_gold_body_readings_guard
      before insert or update or delete on pilot.calibration_gold_body_readings
      for each row
      execute function pilot.calibration_gold_body_readings_guard();
  end if;
end
$calibration_gold_body_points$;
