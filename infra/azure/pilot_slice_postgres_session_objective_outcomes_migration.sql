-- Session objective outcomes (lane OUTCOME-1, PR OUTCOME-1a; CAP-D-012; plan
-- docs/current/OUTCOME1_PLAN.md; OVERWATCH GO on #2504, question 1 answered A).
--
-- WHAT A ROW SAYS. A coach of the gym says what one delivered session did for
-- one objective it addressed: met, partly met, not met, or not judged, with an
-- optional note in their own words on what was achieved and how the group
-- responded. The coach states it. Nothing computes, suggests or defaults an
-- outcome: there is no score, no count, no percentage and no derived column
-- here, and an outcome never moves the objective's own status.
--
-- IT SITS BESIDE THE OBJECTIVE LINK AND DOES NOT CHANGE IT. A row may be
-- written only while pilot.session_run_block_objective_links holds the
-- (run, objective) pair on the same block: "addressed" stays the link's
-- meaning. The row is NOT keyed to the link row, so unlinking does not delete
-- what a coach wrote; the rows stay and are read only while the link stands,
-- and linking again brings them back (OVERWATCH on #2504, question 1: A).
--
-- ONLY ON A SETTLED RUN: run_state null (a run older than live-run tracking),
-- completed or abandoned, the same rule as the session picker
-- (sessionBlockLinks.ts listSelectableRuns). The run's own close-out columns
-- are never written here.
--
-- APPEND-ONLY. A changed mind is a new dated row; nothing a coach wrote is
-- overwritten (036a section 5, D1, owner 2026-08-28). The guard refuses every
-- UPDATE and DELETE made by hand. It admits the foreign-key cascades (the
-- run, the objective or the gym going) and the account removal's set null,
-- and nothing else.
--
-- THE RECORDING ACCOUNT follows pilot.goal_links (GOAL-1a): nullable, ON
-- DELETE SET NULL, so no account purge is ever blocked by an outcome.
--
-- STAFF ONLY. A coach's own session note is staff only (OD-2026-10-10-003
-- ruling 3); this table is read only by the staff routes that already read
-- the objective links, gated on the block.
--
-- DEPENDS ON pilot.organizations, pilot.accounts,
-- pilot.organization_memberships, pilot.session_script_runs (run_state:
-- session-run-state), pilot.athlete_development_block_objectives, and
-- pilot.session_run_block_objective_links (session-objective-link).
--
-- THE OBJECTIVE KEY IS THE OBJECTIVES TABLE'S OWN PRIMARY KEY, not the
-- (organization_id, objective_id, block_id) unique index the objective link
-- uses. Referencing that index would make it load-bearing for this table too,
-- so it could no longer be dropped or rebuilt on its own (#2504 reviewer B:
-- the session-objective-link suite drops it). That the objective is on
-- block_id is held instead at insert: the guard requires the standing link on
-- (run, objective, block_id), and the link's own key requires the objective to
-- be on that block.
-- Idempotent: if-not-exists throughout, the guard is create-or-replace and
-- the trigger is dropped-and-created by name. No change to any existing
-- table. No begin;/commit; here: the runner opens the transaction.

do $$
begin
  if to_regclass('pilot.session_run_block_objective_links') is null
     or not exists (
       select 1 from information_schema.columns
       where table_schema = 'pilot' and table_name = 'session_script_runs' and column_name = 'run_state'
     ) then
    raise exception 'SESSION_OBJECTIVE_OUTCOMES_NOT_READY: apply the session-run-state and session-objective-link migrations first';
  end if;
end
$$;

create table if not exists pilot.session_run_objective_outcomes (
  organization_id        text not null,
  outcome_id             uuid not null default gen_random_uuid(),
  run_id                 text not null,
  objective_id           text not null,
  -- The objective's own block, as the objective link names it: the guard
  -- finds the standing link by it, and the block read selects by it.
  block_id               text not null,
  outcome                text not null,
  note                   text not null default '',
  recorded_by_account_id text null,
  recorded_at            timestamptz not null default now(),
  constraint pilot_srun_obj_outcomes_pkey primary key (organization_id, outcome_id),
  constraint pilot_srun_obj_outcomes_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_srun_obj_outcomes_run_fk
    foreign key (organization_id, run_id)
    references pilot.session_script_runs(organization_id, run_id) on delete cascade,
  constraint pilot_srun_obj_outcomes_objective_fk
    foreign key (organization_id, objective_id)
    references pilot.athlete_development_block_objectives(organization_id, objective_id)
    on delete cascade,
  constraint pilot_srun_obj_outcomes_recorded_by_fk
    foreign key (recorded_by_account_id) references pilot.accounts(account_id) on delete set null,
  -- Four words the coach picks from. No default: "no outcome recorded" is the
  -- absence of a row, never a value this table invents.
  constraint pilot_srun_obj_outcomes_outcome_check
    check (outcome in ('met', 'partly_met', 'not_met', 'not_judged')),
  -- The session staff note cap (sessionStaffNotes.ts STAFF_NOTE_MAX).
  constraint pilot_srun_obj_outcomes_note_check
    check (char_length(note) <= 2000)
);

-- The read: one block's outcomes, per session and objective, newest first.
create index if not exists idx_srun_obj_outcomes_by_block
  on pilot.session_run_objective_outcomes(organization_id, block_id, run_id, objective_id, recorded_at desc);

-- The two cascades: a run or an objective going takes its outcomes.
create index if not exists idx_srun_obj_outcomes_by_run
  on pilot.session_run_objective_outcomes(organization_id, run_id);

create index if not exists idx_srun_obj_outcomes_by_objective
  on pilot.session_run_objective_outcomes(organization_id, objective_id, recorded_at desc);

create or replace function pilot.session_run_objective_outcomes_guard()
returns trigger
language plpgsql
as $session_run_objective_outcomes_guard$
begin
  if tg_op = 'DELETE' then
    -- A cascade (the run, the objective or the gym going) takes the row; a
    -- hand never does.
    if pg_trigger_depth() = 1 then
      raise exception 'SESSION_OBJECTIVE_OUTCOME_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_srun_obj_outcomes_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- From inside another trigger: only an account removal's set null.
    if pg_trigger_depth() > 1
       and (new.organization_id, new.outcome_id, new.run_id, new.objective_id, new.block_id,
            new.outcome, new.note, new.recorded_at)
           is not distinct from
           (old.organization_id, old.outcome_id, old.run_id, old.objective_id, old.block_id,
            old.outcome, old.note, old.recorded_at)
       and (new.recorded_by_account_id is not distinct from old.recorded_by_account_id
            or new.recorded_by_account_id is null) then
      return new;
    end if;
    raise exception 'SESSION_OBJECTIVE_OUTCOME_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_srun_obj_outcomes_fixed';
  end if;

  -- INSERT. The coach says the session addressed this objective, on this block.
  if not exists (
    select 1 from pilot.session_run_block_objective_links l
     where l.organization_id = new.organization_id and l.run_id = new.run_id
       and l.objective_id = new.objective_id and l.block_id = new.block_id
  ) then
    raise exception 'SESSION_OBJECTIVE_OUTCOME_NEEDS_LINK'
      using errcode = '23514', constraint = 'pilot_srun_obj_outcomes_needs_link';
  end if;

  -- The session has happened: settled, never live.
  if not exists (
    select 1 from pilot.session_script_runs r
     where r.organization_id = new.organization_id and r.run_id = new.run_id
       and (r.run_state is null or r.run_state in ('completed', 'abandoned'))
  ) then
    raise exception 'SESSION_OBJECTIVE_OUTCOME_RUN_SETTLED'
      using errcode = '23514', constraint = 'pilot_srun_obj_outcomes_run_settled';
  end if;

  -- The writer holds an active coach or gym-admin seat in this gym
  -- (DEVELOPMENT_BLOCK_WRITE_ROLES, as hasBlockWriteMembership asks).
  if new.recorded_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = new.recorded_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and a.active_flag and a.deleted_at is null
  ) then
    raise exception 'SESSION_OBJECTIVE_OUTCOME_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_srun_obj_outcomes_writer_of_gym';
  end if;

  new.recorded_at := now();
  return new;
end;
$session_run_objective_outcomes_guard$;

drop trigger if exists trg_session_run_objective_outcomes_guard on pilot.session_run_objective_outcomes;
create trigger trg_session_run_objective_outcomes_guard
  before insert or update or delete on pilot.session_run_objective_outcomes
  for each row execute function pilot.session_run_objective_outcomes_guard();

comment on table pilot.session_run_objective_outcomes is
  'A coach''s statement of what a delivered session did for one objective it addressed: met, partly met, not met or not judged, with an optional note (CAP-D-012). Append-only; written and read only while the objective link stands; staff only. Nothing here is counted, scored or derived, and it never moves the objective''s status.';

comment on column pilot.session_run_objective_outcomes.block_id is
  'The objective''s own block, as the objective link names it. The guard requires the standing objective link on (run, objective, block_id), and that link''s own key holds that the objective is on this block. Never set independently.';
