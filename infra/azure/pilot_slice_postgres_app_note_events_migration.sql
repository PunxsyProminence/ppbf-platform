-- App note events (pilot.app_note_events). Backbone schema proposal P14 as
-- SP-4 (docs/backbone/SCHEMA_PROPOSAL.md P14, DATA_MODEL.md "Notes"; PK-01 in
-- docs/current/OWNER_DECISIONS.md). Lane BB-2, PR BB2-5 (plan PR #2309,
-- OVERWATCH GO 2026-12-02; Q3 A).
--
-- WHAT A ROW IS. One showing of one app note to one member of staff: which
-- note (the nine keys of the Backbone spine's app_notes), which member it is
-- about, the save it rode on (a sparring segment, a sparring incident, a bout,
-- a drill assignment, a workout issue or a session's end), whether it showed in full or as a
-- badge, when and to whom -- and, when someone taps "seen", who and when (no
-- reason asked).
--
-- WHY IT IS STORED. PK-01: a note shows in full once per member per rolling 7
-- days, then as a badge. The app reads the last full showing of that note for
-- that member from this table. Notes inform and never block: nothing here, and
-- nothing that reads it, refuses a save.
--
-- WHO WRITES. The app writes a row when it shows a note to the staff member
-- saving (coach, organization_admin, admin; plan PR #2309 "Permissions"). Only
-- the "seen" pair moves afterwards, once. A row is never deleted directly; it
-- goes with its member.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-app-note-events-migration.mjs) opens the
-- transaction itself. Idempotent: create ... if not exists, and every check is
-- dropped and added again on each run, so a re-run restores its exact
-- definition (a check weakened under the same name does not survive).

create table if not exists pilot.app_note_events (
  organization_id       text not null references pilot.organizations(organization_id) on delete cascade,
  event_id              uuid not null,
  note_key              text not null,
  athlete_id            text not null,
  source_kind           text not null,
  source_id             text not null,
  display               text not null,
  shown_at              timestamptz not null default clock_timestamp(),
  shown_to_account_id   text not null,
  seen_by_account_id    text null,
  seen_at               timestamptz null,
  primary key (organization_id, event_id),
  constraint pilot_app_note_events_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id)
    on delete cascade
);

alter table pilot.app_note_events
  drop constraint if exists pilot_app_note_events_key_check,
  drop constraint if exists pilot_app_note_events_source_kind_check,
  drop constraint if exists pilot_app_note_events_source_id_check,
  drop constraint if exists pilot_app_note_events_display_check,
  drop constraint if exists pilot_app_note_events_shown_to_check,
  drop constraint if exists pilot_app_note_events_seen_check;

alter table pilot.app_note_events
  -- The nine keys of the Backbone spine's app_notes.
  add constraint pilot_app_note_events_key_check check (
    note_key in (
      'no_current_physical', 'under_8_contact', 'not_covered_usab', 'usab_pairing', 'masters_check',
      'pro_override_docs', 'usab_incident_report', 'usab_medical_restriction', 'concussion_information'
    )
  ),
  -- drill_assignment and workout_issue (lane BB2-FU, PR FU-3; plan PR #2379,
  -- OVERWATCH Q2 A and Q3 A): a sparring-level drill a coach assigns (Coach
  -- Cards and progression assignments write pilot.drill_assignments; the
  -- source id is its assignment_id) and a sparring-level workout a coach issues
  -- (pilot.workout_issues; the source id is its issue_id). Widened HERE, in
  -- place, because this file drops and re-adds every check on each run: a
  -- later file widening it would have this one put the narrow check back at
  -- the next release.
  -- session_run (SP-14; lane SP14, PR SP14-1; plan PR #2410, OVERWATCH GO):
  -- a session ended with a member at controlled or open sparring and no
  -- sparring segment for that member that day; the source id is the run_id
  -- (pilot.session_script_runs). Widened here, in place, for the same reason.
  add constraint pilot_app_note_events_source_kind_check check (
    source_kind in ('sparring_exposure', 'sparring_incident', 'bout_record', 'drill_assignment', 'workout_issue', 'session_run')
  ),
  add constraint pilot_app_note_events_source_id_check check (length(btrim(source_id)) between 1 and 200),
  add constraint pilot_app_note_events_display_check check (display in ('full', 'badge')),
  -- A showing and a "seen" each name a person: a blank id is never a who.
  add constraint pilot_app_note_events_shown_to_check check (length(btrim(shown_to_account_id)) between 1 and 200),
  -- "Seen" comes whole, never before the note was shown.
  add constraint pilot_app_note_events_seen_check check (
    (seen_by_account_id is null and seen_at is null)
    or (seen_by_account_id is not null and length(btrim(seen_by_account_id)) between 1 and 200
        and seen_at is not null and seen_at >= shown_at)
  );

-- The PK-01 lookup: the last full showing of a note for a member.
create index if not exists idx_app_note_events_member_note
  on pilot.app_note_events(organization_id, athlete_id, note_key, shown_at);

-- THE GUARD. A showing is fixed once written; only "seen" moves, once, from
-- empty to set. Nothing is recorded already seen. A row is never deleted while
-- its member exists (in the member's cascade that delete is already visible
-- here). The database stamps both times itself: shown_at when the row is
-- written, seen_at when the tap is. A showing dated later would read as a
-- recent full showing and turn the next full note into a badge (PK-01), and a
-- tap dated earlier would not be when it happened.
create or replace function pilot.app_note_events_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from pilot.athletes a
                where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id) then
      raise exception 'APP_NOTE_EVENT_NOT_DELETABLE: a note showing is never deleted';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.seen_by_account_id is not null or new.seen_at is not null then
      raise exception 'APP_NOTE_EVENT_INSERT_SEEN: a note is shown first and marked seen afterwards';
    end if;
    new.shown_at := clock_timestamp();
  else
    if (new.organization_id, new.event_id, new.note_key, new.athlete_id, new.source_kind, new.source_id,
        new.display, new.shown_at, new.shown_to_account_id)
       is distinct from
       (old.organization_id, old.event_id, old.note_key, old.athlete_id, old.source_kind, old.source_id,
        old.display, old.shown_at, old.shown_to_account_id) then
      raise exception 'APP_NOTE_EVENT_FIXED_FIELDS: a note showing is not edited';
    end if;
    if old.seen_by_account_id is not null
       and (new.seen_by_account_id, new.seen_at) is distinct from (old.seen_by_account_id, old.seen_at) then
      raise exception 'APP_NOTE_EVENT_SET_ONCE: the note is already marked seen';
    end if;
    if old.seen_by_account_id is null and (new.seen_by_account_id is not null or new.seen_at is not null) then
      new.seen_at := clock_timestamp();
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_app_note_events_guard on pilot.app_note_events;
create trigger trg_app_note_events_guard
  before insert or update or delete on pilot.app_note_events
  for each row execute function pilot.app_note_events_guard();

comment on table pilot.app_note_events is
  'Backbone P14 note showings (PK-01: full once per member per rolling 7 days, then a badge). Notes inform and never block. Fixed once written; seen by/at set once; never deleted directly.';
