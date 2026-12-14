-- The "handled" mark on a family barrier report (pilot.barrier_report_handled_marks):
-- lane COACHNEED-1, PR b (the table; its module, route and the coach's button
-- are PR c).
--
-- WHY. Review finding 23B-F5: a family's barrier report stayed in the coach's
-- "Needs you now" count after it was handled, because nothing could say it was.
-- Overwatch's answer on #2602 (A): a new table on the reached-out marks'
-- pattern (pilot_slice_postgres_athlete_reached_out_marks_migration.sql): who
-- and when only, no free text, a guard limited to barrier note types. The undo
-- and history rules were approved as written in #2629's plan (OVERWATCH: GO,
-- comment 7630899003).
--
-- WHO AND WHEN, NOTHING ELSE, FOR ANY AGE. A barrier report is a guardian
-- describing home circumstances about a child, often a minor, so this table
-- adds no words of its own: no note, reason or channel column. The only words
-- are a fixed role and a fixed end kind, and the two account columns must name
-- a real account (foreign keys), so they cannot hold a sentence either.
-- barrierReportHandledMarksSchemaOwnership.test.ts pins the column list.
--
-- ONE CURRENT MARK PER REPORT, EVERY ENDED MARK KEPT. Each mark is its own row
-- (mark_id). The partial unique index below allows one uncleared mark per
-- report. A mark is gym-wide: one mark for the report, not one per coach. It
-- stops being current in one way only, a take-back ('taken_back'), and its row
-- stays with cleared_at and who took it back (cleared_by_account_id). Marking
-- the report again afterwards is a new row. A report does not recur, so there
-- is no 'replaced' end here (the reached-out marks have one for an athlete who
-- stops coming twice).
--
-- ONLY A BARRIER REPORT CAN BE MARKED. pilot.coach_observations is a shared bus
-- (several writers, note_type unconstrained text; intake.ts coachObservationNoteTypesForReader).
-- The guard refuses a mark whose report row, matched on (organization_id,
-- note_id, athlete_id), is not 'home_barrier' or 'transportation_barrier' at
-- the moment of the mark (BARRIER_NOTE_TYPES, intake.ts). It does not watch
-- the report row afterwards: this file adds nothing to pilot.coach_observations.
--
-- STAFF IDS STAY UNTIL THE REPORT GOES; A DELETED ACCOUNT'S ID GOES AT ONCE.
-- Both account columns reference pilot.accounts ON DELETE SET NULL, as on the
-- reached-out marks, so an account delete is not held up: the mark keeps its
-- time and role but no longer names the account. marked_by_account_id is
-- nullable only for that; the guard refuses a mark that does not name who made
-- it.
--
-- THE MARK GOES WITH ITS REPORT. The report foreign key is ON DELETE CASCADE, so
-- deleting the report (or its athlete, whose delete cascades to the report)
-- takes its marks. The gym's own foreign key cascades too, as a backstop: a gym
-- cannot be deleted while its reports stand (pilot.coach_observations'
-- organization foreign key has no cascade).
--
-- THE GUARD (trg_barrier_report_handled_marks_guard) holds the rules at the
-- database, not only in the module: a new mark names who made it, starts
-- current, takes the database's time, and is on a barrier report; the one
-- change a mark takes is its end (a take-back), once, naming who, at the
-- database's time; nothing undoes or relabels an end; and a mark is not
-- deleted on its own (it goes with its report). The account foreign keys' own
-- SET NULL is the one other update. The runner refuses any other trigger or
-- rule on this table. Two gaps, as on the reached-out marks: TRUNCATE is not
-- guarded (no app code truncates a pilot table), and the guard knows a report
-- or account is gone only by its key.
--
-- WHO MAY WRITE AND READ is the module's rule (PR c), not this file's: the
-- staff who read the report today (DECISION_LOOP_ROLES and
-- assertActorCanAccessAthlete). This file only refuses a mark made in any other
-- role. Families never read a barrier report back (passbook.ts excludes both
-- barrier types), so nothing here reaches them.
--
-- DEPENDS ON pilot.organizations, pilot.accounts, pilot.coach_observations and
-- its unique index uq_pilot_coach_observations_org_note_athlete (the
-- family-message-reads migration), which the report foreign key needs. The do
-- block below refuses to run without them.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-barrier-report-handled-marks-migration.mjs)
-- opens the transaction itself. Idempotent: create ... if not exists.

do $barrier_report_handled_marks_ready$
begin
  if to_regclass('pilot.organizations') is null
     or to_regclass('pilot.accounts') is null
     or to_regclass('pilot.coach_observations') is null
     or to_regclass('pilot.uq_pilot_coach_observations_org_note_athlete') is null then
    raise exception 'BARRIER_REPORT_HANDLED_MARKS_NOT_READY: apply the base schema and the family-message-reads migration first';
  end if;
end
$barrier_report_handled_marks_ready$;

create table if not exists pilot.barrier_report_handled_marks (
  organization_id        text not null references pilot.organizations(organization_id) on delete cascade,
  mark_id                uuid not null,
  note_id                uuid not null,
  athlete_id             text not null,
  marked_by_account_id   text null,
  marked_by_role         text not null
    constraint pilot_barrier_report_handled_marks_role_check check (marked_by_role in ('coach', 'organization_admin', 'admin')),
  marked_at              timestamptz not null default clock_timestamp(),
  cleared_at             timestamptz null,
  cleared_by_account_id  text null,
  cleared_kind           text null
    constraint pilot_barrier_report_handled_marks_cleared_kind_check check (cleared_kind in ('taken_back')),
  primary key (organization_id, mark_id),
  -- Only an ended mark names who ended it (and that name, too, goes when the
  -- account is deleted), and an ended mark, and only an ended mark, says how.
  constraint pilot_barrier_report_handled_marks_clear_check
    check ((cleared_by_account_id is null or cleared_at is not null)
           and (cleared_at is null) = (cleared_kind is null)),
  constraint pilot_barrier_report_handled_marks_report_fk
    foreign key (organization_id, note_id, athlete_id)
    references pilot.coach_observations(organization_id, note_id, athlete_id)
    on delete cascade,
  constraint pilot_barrier_report_handled_marks_marked_by_fk
    foreign key (marked_by_account_id)
    references pilot.accounts(account_id)
    on delete set null,
  constraint pilot_barrier_report_handled_marks_cleared_by_fk
    foreign key (cleared_by_account_id)
    references pilot.accounts(account_id)
    on delete set null
);

-- One current (uncleared) mark per report. It is also the read path: a gym's
-- current marks, by report.
create unique index if not exists uq_barrier_report_handled_marks_current
  on pilot.barrier_report_handled_marks(organization_id, note_id)
  where cleared_at is null;

create or replace function pilot.barrier_report_handled_marks_guard()
returns trigger
language plpgsql
as $barrier_report_handled_marks_guard$
begin
  if tg_op = 'DELETE' then
    -- Only once the mark's report row is gone: the report's delete (or its
    -- athlete's, which cascades to it), by cascade.
    if exists (
      select 1 from pilot.coach_observations co
       where co.organization_id = old.organization_id and co.note_id = old.note_id
    ) then
      raise exception 'BARRIER_REPORT_HANDLED_MARK_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_barrier_report_handled_marks_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- (1) An account's delete: the foreign keys' SET NULL. A name goes NULL only
    -- once its account row is gone; nothing else moves.
    if (new.marked_by_account_id is not distinct from old.marked_by_account_id
        or (new.marked_by_account_id is null
            and not exists (select 1 from pilot.accounts x where x.account_id = old.marked_by_account_id)))
       and (new.cleared_by_account_id is not distinct from old.cleared_by_account_id
        or (new.cleared_by_account_id is null
            and not exists (select 1 from pilot.accounts x where x.account_id = old.cleared_by_account_id)))
       and to_jsonb(new) - array['marked_by_account_id', 'cleared_by_account_id']
         = to_jsonb(old) - array['marked_by_account_id', 'cleared_by_account_id'] then
      return new;
    end if;
    -- (2) The take-back, once, naming who, at the database's time; nothing else
    -- moves. The kind's CHECK refuses any other word.
    if old.cleared_at is null and new.cleared_at is not null and new.cleared_by_account_id is not null
       and new.cleared_kind is not null
       and to_jsonb(new) - array['cleared_at', 'cleared_by_account_id', 'cleared_kind']
         = to_jsonb(old) - array['cleared_at', 'cleared_by_account_id', 'cleared_kind'] then
      new.cleared_at := greatest(clock_timestamp(), old.marked_at);
      return new;
    end if;
    raise exception 'BARRIER_REPORT_HANDLED_MARK_IS_NOT_CHANGED'
      using errcode = '23514', constraint = 'pilot_barrier_report_handled_marks_append_only';
  end if;
  -- INSERT: a current mark that names who made it, on a barrier report, at the
  -- database's time.
  if new.marked_by_account_id is null then
    raise exception 'BARRIER_REPORT_HANDLED_MARK_NAMES_WHO'
      using errcode = '23514', constraint = 'pilot_barrier_report_handled_marks_names_who';
  end if;
  if new.cleared_at is not null or new.cleared_by_account_id is not null or new.cleared_kind is not null then
    raise exception 'BARRIER_REPORT_HANDLED_MARK_STARTS_CURRENT'
      using errcode = '23514', constraint = 'pilot_barrier_report_handled_marks_starts_current';
  end if;
  if not exists (
    select 1 from pilot.coach_observations co
     where co.organization_id = new.organization_id and co.note_id = new.note_id and co.athlete_id = new.athlete_id
       and co.note_type in ('home_barrier', 'transportation_barrier')
  ) then
    raise exception 'BARRIER_REPORT_HANDLED_MARK_ON_A_BARRIER_REPORT'
      using errcode = '23514', constraint = 'pilot_barrier_report_handled_marks_barrier_only';
  end if;
  new.marked_at := clock_timestamp();
  return new;
end;
$barrier_report_handled_marks_guard$;

drop trigger if exists trg_barrier_report_handled_marks_guard on pilot.barrier_report_handled_marks;
create trigger trg_barrier_report_handled_marks_guard
  before insert or update or delete on pilot.barrier_report_handled_marks
  for each row execute function pilot.barrier_report_handled_marks_guard();

comment on table pilot.barrier_report_handled_marks is
  'Who on the staff marked a family barrier report handled, and when (23B-F5; Overwatch A on #2602, GO on #2629). One current mark per report, gym-wide; a mark ends only by a take-back (cleared_at, cleared_by_account_id, cleared_kind), keeps its row, and marking again is a new row. Only a home_barrier or transportation_barrier report can be marked. No note or free text for any age. An account''s delete clears its id here. Staff only. Lane COACHNEED-1, PR b.';
