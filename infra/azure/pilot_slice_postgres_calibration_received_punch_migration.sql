-- Calibration received punch (pilot.calibration_annotation_events) -- a third
-- event class, received_punch: one event per contact a fighter TOOK, recorded
-- on that fighter's own body (OD-2026-12-02-005 item 5, App Overwatch's call
-- A: "one receiver-side event per contact"; OD-2026-10-03-006, Jason "1 and
-- 3": a separate event for the person hit). Plan PR #2350, step RP-1b.
--
-- STACKED ON calibration-annotations (the events table) and on
-- calibration-body-points and calibration-body-point-rules as edited for
-- boxing-ontology-0.5 (plan PR #2350, RP-1a); the runner refuses a database
-- whose body-point guards do not know 0.5. To those rules a received punch is
-- an event like any other, so nothing of theirs is redefined here: it always
-- has a contact time, so its middle moment is contact, and a 0.5 set needs its
-- stance type, three moments and 0.4's 23 points like any event.
--
-- ONLY A boxing-ontology-0.5 SET HOLDS ONE. Old studies finish on old labels
-- (OD-2026-10-02-008 4A): a 0.4 study labelled without the class must not gain
-- it midway. A set holding an event cannot change vocabulary
-- (calibration-body-point-rules), so a received punch cannot be carried into
-- another version afterwards either.
--
-- THE ROW. actor_track is the receiver; their body points are on this event.
--   * contact_result: one of the four results that made contact (clean,
--     glancing, guard, non-target) -- RECEIVED_CONTACT_RESULTS in ontology.ts.
--     A miss stays on the punch; "probably touched" is the event's certainty,
--     not uncertain_contact.
--   * contact_zone: where it landed, any CONTACT_ZONES value but 'none' --
--     RECEIVED_CONTACT_ZONES. A blocked shot driven into the head is
--     guard_contact with zone head.
--   * contact_ms: required.
--   * hand, hand role, punch type, target zone, defence type, combination,
--     counter and defends: null. stance and peak are refused for every 0.5
--     event by calibration-body-point-rules.
--
-- THE LINK. received_from_event_id names the puncher's event when both are
-- labelled (item 5). Unlinked is allowed: the puncher may be out of frame.
--   * Its key includes annotation_set_id, as counter and defends do, so the
--     link never leaves one annotator's set.
--   * ON DELETE SET NULL (received_from_event_id), the column-list form also
--     used by session-run-class and scheduler-class-plan: deleting the punch
--     clears the link and keeps the received event, because the contact still
--     happened. The whole-key form would null organization_id too and fail.
--   * The linked event is a punch that made contact (one of the four
--     results), by the other fighter (a different actor_track).
--   * At most one received event per punch (a partial unique index).
--   * While linked, the punch cannot become a miss or uncertain, another
--     class, or the receiver's own punch.
--   * The two contact results need not match (#2350, Overwatch answer A): the
--     screen pre-fills the receiver's from the punch, and the coach may change
--     it.
--
-- RE-RUN. Every statement is idempotent. The column, key and index are added
-- only if missing, the two CHECKs are dropped and made again, and the guard is
-- replaced. Nothing here redefines a function or constraint another migration
-- makes on a re-run: the event_class CHECK and the shape CHECK replaced here
-- are inline in calibration-annotations' `create table if not exists`, which a
-- re-run of that file never touches.
--
-- NOT HERE: who may write (the events route and requireAnnotator, unchanged);
-- counts (computed from these rows, never stored; plan PR #2350, RP-4); any
-- athlete identity (a received event names a fighter track, never a person;
-- OD-2026-09-28-006).

-- ---------------------------------------------------------------------------
-- The link column.
-- ---------------------------------------------------------------------------
alter table pilot.calibration_annotation_events
  add column if not exists received_from_event_id text null;

-- ---------------------------------------------------------------------------
-- The class vocabulary: exactly EVENT_CLASSES_0_5 in ontology.ts. It replaces
-- 0.1's two-class CHECK, which calibration-annotations made inline, so under a
-- name PostgreSQL chose: that one is dropped by its default name or by its
-- exact definition, and no other CHECK is touched.
-- ---------------------------------------------------------------------------
do $$
declare
  stale record;
begin
  for stale in
    select conname
      from pg_constraint
     where conrelid = 'pilot.calibration_annotation_events'::regclass
       and contype = 'c'
       and (conname = 'calibration_annotation_events_event_class_check'
         or pg_get_constraintdef(oid) like 'CHECK ((event_class = ANY (ARRAY[''punch''::text, ''defense''::text])))%')
  loop
    execute format('alter table pilot.calibration_annotation_events drop constraint %I', stale.conname);
  end loop;
end
$$;

-- Dropped and added in separate statements, so pilot-verify-schema sees the
-- add as the constraint's last word.
alter table pilot.calibration_annotation_events
  drop constraint if exists pilot_calibration_events_class_vocab;
alter table pilot.calibration_annotation_events
  add constraint pilot_calibration_events_class_vocab
    check (event_class in ('punch', 'defense', 'received_punch'));

-- ---------------------------------------------------------------------------
-- THE SHAPE OF THE ROW SAYS WHICH KIND OF CLAIM IT IS. The punch and defence
-- branches are calibration-annotations' own, word for word, plus "carries no
-- link"; the third branch is the received punch.
-- ---------------------------------------------------------------------------
alter table pilot.calibration_annotation_events
  drop constraint if exists pilot_calibration_events_class_shape;
alter table pilot.calibration_annotation_events
  add constraint pilot_calibration_events_class_shape check (
    (event_class = 'punch'
      and punch_type is not null
      and physical_hand is not null
      and hand_role is not null
      and target_zone is not null
      and contact_result is not null
      and defense_type is null
      and defends_against_event_id is null
      and received_from_event_id is null)
    or (event_class = 'defense'
      and defense_type is not null
      and punch_type is null
      and target_zone is null
      and contact_result is null
      and contact_zone is null
      and combination_group is null
      and sequence_order is null
      and counter_against_event_id is null
      and received_from_event_id is null)
    or (event_class = 'received_punch'
      -- "in" is null, not false, on a null, and a CHECK passes on null: each
      -- list needs its own "is not null".
      and contact_result is not null
      and contact_result in ('clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact')
      and contact_zone is not null
      and contact_zone in ('head', 'torso', 'glove', 'forearm', 'arm', 'non_target', 'unknown')
      and contact_ms is not null
      and physical_hand is null
      and hand_role is null
      and punch_type is null
      and target_zone is null
      and defense_type is null
      and combination_group is null
      and sequence_order is null
      and counter_against_event_id is null
      and defends_against_event_id is null)
  );

-- ---------------------------------------------------------------------------
-- The link stays inside one annotator's set, and deleting the punch clears it.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.calibration_annotation_events'::regclass
       and conname = 'pilot_calibration_events_received_from_fk'
  ) then
    alter table pilot.calibration_annotation_events
      add constraint pilot_calibration_events_received_from_fk
      foreign key (organization_id, annotation_set_id, received_from_event_id)
      references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id)
      on delete set null (received_from_event_id);
  end if;
end
$$;

-- One received event per punch. Also the index the key's delete action uses.
create unique index if not exists idx_calibration_events_one_received_per_punch
  on pilot.calibration_annotation_events(organization_id, annotation_set_id, received_from_event_id)
  where received_from_event_id is not null;

-- ---------------------------------------------------------------------------
-- The guard: the version, the link, and the punch a link names.
--
-- Row locks keep two writers honest. Linking takes FOR SHARE on the punch, so
-- a concurrent change to that punch waits for the link to commit (and is then
-- refused), and a link waits for a concurrent change to the punch (and then
-- checks the punch as changed). The same FOR SHARE on the set holds off a
-- concurrent change of vocabulary.
-- ---------------------------------------------------------------------------
create or replace function pilot.calibration_received_punch_guard()
returns trigger
language plpgsql
as $pilot_calibration_received_punch_guard$
declare
  parent_version text;
  linked_class text;
  linked_result text;
  linked_actor text;
begin
  -- Only a 0.5 set holds a received punch: judged on every write of one,
  -- including a move to another set. The one row allowed past without its
  -- set is an update that moves nothing, whose set is already gone: a cascade
  -- from the clip, the footage or the organization removing it.
  if new.event_class = 'received_punch' then
    select ontology_version into parent_version
      from pilot.calibration_annotation_sets
     where organization_id = new.organization_id
       and annotation_set_id = new.annotation_set_id
       for share;
    if (found and parent_version is distinct from 'boxing-ontology-0.5')
       or (not found
         and (tg_op = 'INSERT'
           or new.organization_id is distinct from old.organization_id
           or new.annotation_set_id is distinct from old.annotation_set_id))
    then
      raise exception 'CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION'
        using errcode = 'check_violation';
    end if;
  end if;

  -- The link names a punch that made contact, by the other fighter.
  if new.received_from_event_id is not null then
    select event_class, contact_result, actor_track
      into linked_class, linked_result, linked_actor
      from pilot.calibration_annotation_events
     where organization_id = new.organization_id
       and annotation_set_id = new.annotation_set_id
       and event_id = new.received_from_event_id
       for share;
    -- Not found is refused here, not left to the foreign key: the key is
    -- checked at the end of the statement, so a link to the row itself, or to
    -- a row the same statement writes later, would pass it unjudged.
    if not found then
      raise exception 'CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET'
        using errcode = 'foreign_key_violation';
    end if;
    if linked_class is distinct from 'punch'
       or linked_result is null
       or linked_result not in ('clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact')
    then
      raise exception 'CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH'
        using errcode = 'check_violation';
    end if;
    if linked_actor = new.actor_track then
      raise exception 'CALIBRATION_RECEIVED_FROM_SAME_FIGHTER'
        using errcode = 'check_violation';
    end if;
  end if;

  -- A punch a received event names keeps what made the link true.
  if tg_op = 'UPDATE'
     and old.event_class = 'punch'
     and (new.event_class is distinct from old.event_class
       or new.contact_result is distinct from old.contact_result
       or new.actor_track is distinct from old.actor_track)
     and exists (
       select 1
         from pilot.calibration_annotation_events received
        where received.organization_id = old.organization_id
          and received.annotation_set_id = old.annotation_set_id
          and received.received_from_event_id = old.event_id
          and (new.event_class is distinct from 'punch'
            or new.contact_result is null
            or new.contact_result not in ('clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact')
            or received.actor_track = new.actor_track))
  then
    raise exception 'CALIBRATION_PUNCH_HAS_RECEIVED_EVENT'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$pilot_calibration_received_punch_guard$;

drop trigger if exists pilot_calibration_events_received_punch_guard
  on pilot.calibration_annotation_events;
create trigger pilot_calibration_events_received_punch_guard
  before insert or update on pilot.calibration_annotation_events
  for each row
  execute function pilot.calibration_received_punch_guard();
