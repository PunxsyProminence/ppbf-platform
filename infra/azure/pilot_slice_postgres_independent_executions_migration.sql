-- Independent execution marks (lane SKILL-1, PR SKILL-1a; CAP-F-013; plan
-- docs/current/SKILL1_PLAN.md; OVERWATCH GO on #2491 with Q1 A, Q2 A, Q3 B).
--
-- WHAT A ROW SAYS. A coach of the gym says that on `performed_on` this athlete
-- performed this drill on their own, without the coach's cue or help, and
-- names what that rests on: one of the athlete's sessions, one of their
-- training attempts, or a note alone. The coach decides; nothing computes,
-- suggests or awards a mark. There is no assistance scale, no score, no count,
-- no rank and no expiry here.
--
-- THE SKILL is the gym's own drill followed across versions (lineage_id, as
-- pilot.drill_home_safe_marks keys it; Q2 A). drill_id is the version the
-- coach picked, kept for its name as it was.
--
-- ONE LIVE MARK PER ATHLETE PER DRILL: the first time. A coach may withdraw a
-- mark made in error (Q3 B): the row stays, withdrawn_at / _by / _reason are
-- set once and never cleared, and every read leaves it out. After a withdrawal
-- the coach can mark the drill again. Nothing is ever deleted by hand.
--
-- STAFF ACCOUNT REFERENCES follow pilot.goal_links (GOAL-1a): nullable, with
-- ON DELETE SET NULL, so no account delete is ever blocked by a mark (the
-- retention purge hard-deletes guardian accounts today; any later staff purge
-- is covered too). The guard admits that set-null and nothing else from a
-- cascade.
--
-- THE EVIDENCE CASCADES. A session can be moved to another athlete
-- (entities.ts upsertSession sets athlete_id). A mark citing it must not then
-- block the retention purge of the session's new owner -- a child's data kept
-- past its window (SKILL-1a review). So a mark goes with the session or
-- attempt it rests on, as session_staff_notes and training_attempt_reviews
-- do. The reader re-checks that the evidence is still the athlete's.
--
-- DEPENDS ON pilot.organizations, pilot.accounts, pilot.organization_memberships,
-- pilot.athletes, pilot.drills (with lineage_id: drill-versioning),
-- pilot.sessions, pilot.training_attempts. Idempotent: if-not-exists
-- throughout, the guard is create-or-replace and the trigger is
-- dropped-and-created by name. No change to any existing table. No
-- begin;/commit; here: the runner opens the transaction.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'pilot' and table_name = 'drills' and column_name = 'lineage_id'
  ) or to_regclass('pilot.training_attempts') is null then
    raise exception 'INDEPENDENT_EXECUTIONS_NOT_READY: apply the drill-versioning and training-attempts migrations first';
  end if;
end
$$;

create table if not exists pilot.independent_executions (
  organization_id         text not null,
  mark_id                 uuid not null default gen_random_uuid(),
  athlete_id              text not null,
  lineage_id              text not null,
  drill_id                text not null,
  performed_on            date not null,
  evidence_kind           text not null,
  session_id              text null,
  attempt_id              text null,
  note                    text not null default '',
  marked_by_account_id    text null,
  marked_at               timestamptz not null default now(),
  withdrawn_at            timestamptz null,
  withdrawn_by_account_id text null,
  withdrawn_reason        text null,
  constraint pilot_independent_executions_pkey primary key (organization_id, mark_id),
  constraint pilot_independent_executions_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_independent_executions_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_independent_executions_drill_fk
    foreign key (organization_id, drill_id) references pilot.drills(organization_id, drill_id),
  constraint pilot_independent_executions_session_fk
    foreign key (organization_id, session_id) references pilot.sessions(organization_id, session_id) on delete cascade,
  constraint pilot_independent_executions_attempt_fk
    foreign key (organization_id, attempt_id) references pilot.training_attempts(organization_id, attempt_id) on delete cascade,
  constraint pilot_independent_executions_marked_by_fk
    foreign key (marked_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_independent_executions_withdrawn_by_fk
    foreign key (withdrawn_by_account_id) references pilot.accounts(account_id) on delete set null,
  -- The evidence names exactly what its kind says; a note alone is not empty
  -- (nor only spaces, tabs or line breaks).
  constraint pilot_independent_executions_evidence_check
    check ((evidence_kind = 'session' and session_id is not null and attempt_id is null)
        or (evidence_kind = 'attempt' and attempt_id is not null and session_id is null)
        or (evidence_kind = 'note' and session_id is null and attempt_id is null and btrim(note, E' \t\r\n') <> '')),
  -- The recognitions cap: a sentence, never a report.
  constraint pilot_independent_executions_note_check
    check (char_length(note) <= 140),
  -- A withdrawal carries its time and a short reason; a live mark carries neither.
  constraint pilot_independent_executions_withdrawn_check
    check ((withdrawn_at is null and withdrawn_reason is null and withdrawn_by_account_id is null)
        or (withdrawn_at is not null and withdrawn_reason is not null and btrim(withdrawn_reason, E' \t\r\n') <> '' and char_length(withdrawn_reason) <= 140))
);

-- One live mark per athlete per drill; it also serves the per-athlete read.
create unique index if not exists uq_independent_executions_live
  on pilot.independent_executions(organization_id, athlete_id, lineage_id)
  where withdrawn_at is null;

create or replace function pilot.independent_executions_guard()
returns trigger
language plpgsql
as $independent_executions_guard$
declare
  writer text;
begin
  if tg_op = 'DELETE' then
    -- A cascade (the athlete or the gym going) takes the row; a hand never does.
    if pg_trigger_depth() = 1 then
      raise exception 'INDEPENDENT_EXECUTION_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_independent_executions_no_delete';
    end if;
    return old;
  end if;

  -- From inside another trigger: only an account removal's set null.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    if (new.organization_id, new.mark_id, new.athlete_id, new.lineage_id, new.drill_id, new.performed_on,
        new.evidence_kind, new.session_id, new.attempt_id, new.note, new.marked_at, new.withdrawn_at, new.withdrawn_reason)
       is not distinct from
       (old.organization_id, old.mark_id, old.athlete_id, old.lineage_id, old.drill_id, old.performed_on,
        old.evidence_kind, old.session_id, old.attempt_id, old.note, old.marked_at, old.withdrawn_at, old.withdrawn_reason)
       and (new.marked_by_account_id is not distinct from old.marked_by_account_id or new.marked_by_account_id is null)
       and (new.withdrawn_by_account_id is not distinct from old.withdrawn_by_account_id or new.withdrawn_by_account_id is null) then
      return new;
    end if;
    raise exception 'INDEPENDENT_EXECUTION_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_independent_executions_cascade_detaches_only';
  end if;

  if tg_op = 'INSERT' then
    writer := new.marked_by_account_id;
    if new.withdrawn_at is not null or new.withdrawn_by_account_id is not null or new.withdrawn_reason is not null then
      raise exception 'INDEPENDENT_EXECUTION_IS_BORN_LIVE'
        using errcode = '23514', constraint = 'pilot_independent_executions_born_live';
    end if;
    -- The drill is this gym's, and lineage_id is that drill's.
    if not exists (
      select 1 from pilot.drills d
       where d.organization_id = new.organization_id and d.drill_id = new.drill_id
         and d.lineage_id = new.lineage_id
    ) then
      raise exception 'INDEPENDENT_EXECUTION_DRILL_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_independent_executions_drill_of_gym';
    end if;
    -- The evidence is this athlete's, in this gym.
    if (new.session_id is not null and not exists (
          select 1 from pilot.sessions s
           where s.organization_id = new.organization_id and s.session_id = new.session_id
             and s.athlete_id = new.athlete_id))
       or (new.attempt_id is not null and not exists (
          select 1 from pilot.training_attempts t
           where t.organization_id = new.organization_id and t.attempt_id = new.attempt_id
             and t.athlete_id = new.athlete_id)) then
      raise exception 'INDEPENDENT_EXECUTION_EVIDENCE_OF_THIS_ATHLETE'
        using errcode = '23514', constraint = 'pilot_independent_executions_evidence_of_athlete';
    end if;
    -- Not a day that has not happened yet: the gym's today (America/New_York,
    -- as family_support_records and athlete_physicals).
    if new.performed_on > (now() at time zone 'America/New_York')::date then
      raise exception 'INDEPENDENT_EXECUTION_NOT_IN_FUTURE'
        using errcode = '23514', constraint = 'pilot_independent_executions_not_future';
    end if;
    new.marked_at := now();
  else
    if old.withdrawn_at is not null then
      raise exception 'INDEPENDENT_EXECUTION_WITHDRAWAL_IS_FINAL'
        using errcode = '23514', constraint = 'pilot_independent_executions_withdrawal_final';
    end if;
    -- The only change after insert is the withdrawal itself.
    if new.withdrawn_at is null
       or (new.organization_id, new.mark_id, new.athlete_id, new.lineage_id, new.drill_id, new.performed_on,
           new.evidence_kind, new.session_id, new.attempt_id, new.note, new.marked_by_account_id, new.marked_at)
          is distinct from
          (old.organization_id, old.mark_id, old.athlete_id, old.lineage_id, old.drill_id, old.performed_on,
           old.evidence_kind, old.session_id, old.attempt_id, old.note, old.marked_by_account_id, old.marked_at) then
      raise exception 'INDEPENDENT_EXECUTION_IS_FIXED'
        using errcode = '23514', constraint = 'pilot_independent_executions_fixed';
    end if;
    writer := new.withdrawn_by_account_id;
    new.withdrawn_at := now();
  end if;

  -- The writer holds an active coach or gym-admin seat in this gym.
  if writer is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = writer and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and a.active_flag and a.deleted_at is null
  ) then
    raise exception 'INDEPENDENT_EXECUTION_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_independent_executions_writer_of_gym';
  end if;
  return new;
end;
$independent_executions_guard$;

drop trigger if exists trg_independent_executions_guard on pilot.independent_executions;
create trigger trg_independent_executions_guard
  before insert or update or delete on pilot.independent_executions
  for each row execute function pilot.independent_executions_guard();

comment on table pilot.independent_executions is
  'A coach''s mark that an athlete first performed a gym drill (lineage) on their own, without cue or help, with its evidence (CAP-F-013). Coach-decided; withdrawn rows are kept and left out of every read.';
