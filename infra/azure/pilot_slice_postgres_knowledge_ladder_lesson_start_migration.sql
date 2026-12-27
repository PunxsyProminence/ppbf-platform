-- SHADOW knowledge ladder: which pattern snapshot a lesson stands on (WORK ITEM ALGO-SIA23-RULE, audit finding SIA-23).
--
-- THE RULING (App Overwatch, 2026-12-24, issue comment 8036829339, answer 6): "A lesson stands on the pattern snapshot current when
-- its intervention began, not on later saves." Before this file the insert guard let a label stand only on the snapshot that D23
-- counts when the lesson row is written. A lesson that works makes the pattern lapse, so the next save took away what its label
-- needed.
--
-- THE RULE. The snapshot current when an intervention began is the newest pattern snapshot of its athlete and behaviour saved at or
-- before its actual_start.
--   * Saved is created_at (no longer for display only, as knowledge-ladder's comments call it): the guard sets it from the database
--     clock under the subject lock, so no writer chooses it. Newest is
--     ladder_sequence, as in D23. What replaces a snapshot is always written later, so the newest one then was not yet replaced.
--   * actual_start only, never planned_start (patterns/fromLedger.ts). With no start, or one still to come, there is no answer yet:
--     a snapshot saved before a future start would still change it.
--   * Every lesson row that names a pattern snapshot names that one. A label also needs it `established`, with its pattern bar and
--     its calibration bar still in force when the label is written: the ruling moves which snapshot counts, not D23's "under the
--     bar in force" (OD-2026-12-20-004, call 6).
--
-- WHAT IT DOES NOT CATCH.
--   * It compares two clocks: created_at is the database's, actual_start the web server's or a time the coach typed. A start within
--     that difference of a save can fall on the other side of it, and a database clock set back could date a later save before a
--     start that has passed.
--   * It is checked when the lesson row is written. A start edited afterwards leaves the stored row as it was; whoever confirms a
--     lesson asks the two functions again.
--   * A lesson row may name no pattern snapshot. That does not say whether one was current. Such a row cannot carry a label
--     (pilot_knowledge_ladder_snapshots_ruling_c_check).
--
-- THE CONFIRMATION STEP (item 15) uses pilot.knowledge_ladder_established_when_begun, not the D23 function as knowledge-ladder's
-- comments say: asked "does it count now", a lesson that worked would lose its pattern again.
--
-- WHERE. Two functions, for the lesson evaluator to call too, and a trigger of its own that holds every writer to them. They read
-- the table, replaced snapshots included. The insert guard is replaced by the same guard without its "current now" clause; nothing
-- else in it changes (knowledgeLadderLessonStart.pg.test.ts compares the two). pilot.knowledge_ladder_established_in_context stays
-- as it is: it still says which snapshot counts now, for the reader.
--
-- NO HOLD IS LIFTED (D2, D5). The table's lesson hold check stands, so no row carries a label yet; the label rule here is what
-- applies once a later item removes it. No table, column, check, index or row changes.
--
-- RE-RUNNING knowledge-ladder alone puts its guard back, "current now" clause included. This file's trigger stays, so both rules
-- then apply: a label the ruling allows can be refused, none it refuses is let through. Run this migration again after it (the
-- `all` order does).
--
-- Idempotent: create or replace, the trigger dropped and created by name, no begin or commit. Refuses to run before
-- knowledge-ladder. Runner: pilot:apply-knowledge-ladder-lesson-start.

do $knowledge_ladder_lesson_start_prerequisite$
begin
  if to_regclass('pilot.knowledge_ladder_snapshots') is null
     or to_regprocedure('pilot.knowledge_ladder_lock(text, text, text)') is null then
    raise exception 'KNOWLEDGE_LADDER_LESSON_START_NOT_READY: the knowledge ladder does not exist -- apply the knowledge-ladder migration first';
  end if;
end;
$knowledge_ladder_lesson_start_prerequisite$;

-- The pattern snapshot current when this intervention began, or null: none was saved by then, or its start is not known yet.
create or replace function pilot.knowledge_ladder_snapshot_when_begun(gym text, intervention text)
returns uuid
language sql
stable
as $knowledge_ladder_snapshot_when_begun$
  select s.snapshot_id
    from pilot.intervention_executions e
    join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
    join pilot.knowledge_ladder_snapshots s on s.organization_id = e.organization_id and s.athlete_id = e.athlete_id
     and s.behaviour_key = p.behaviour_key and s.policy_kind = 'pattern_formation' and s.created_at <= e.actual_start
   where e.organization_id = $1 and e.execution_id = $2 and e.actual_start <= statement_timestamp()
   order by s.ladder_sequence desc
   limit 1;
$knowledge_ladder_snapshot_when_begun$;

-- Whether a lesson of this intervention may carry a label, as far as its pattern goes: the snapshot above is `established`, and both
-- bars it was judged by are in force now.
create or replace function pilot.knowledge_ladder_established_when_begun(gym text, intervention text)
returns boolean
language sql
stable
as $knowledge_ladder_established_when_begun$
  select exists (
    select 1 from pilot.knowledge_ladder_snapshots s
     where s.organization_id = $1 and s.snapshot_id = pilot.knowledge_ladder_snapshot_when_begun($1, $2) and s.tier = 'established'
       and exists (select 1 from pilot.learning_policies p
                    where p.organization_id = s.organization_id and p.policy_id = s.policy_id and p.status = 'active')
       and exists (select 1 from pilot.learning_policies p
                    where p.organization_id = s.organization_id and p.policy_id = s.calibration_policy_id and p.status = 'active'));
$knowledge_ladder_established_when_begun$;

-- knowledge-ladder's insert guard, without the clause that asked for a snapshot current now.
create or replace function pilot.knowledge_ladder_snapshots_guard()
returns trigger
language plpgsql
as $knowledge_ladder_snapshots_guard$
declare
  standing pilot.knowledge_ladder_snapshots%rowtype;
begin
  if tg_op = 'DELETE' then
    -- Only as the cascade of a parent row that is actually gone: the gym, the athlete, the intervention or its review.
    if pg_trigger_depth() > 1 and (
         not exists (select 1 from pilot.organizations o where o.organization_id = old.organization_id)
         or not exists (select 1 from pilot.athletes a where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id)
         or (old.intervention_id is not null and not exists (select 1 from pilot.intervention_executions e
              where e.organization_id = old.organization_id and e.execution_id = old.intervention_id))
         or (old.outcome_id is not null and not exists (select 1 from pilot.intervention_outcome_reviews r
              where r.organization_id = old.organization_id and r.review_id = old.outcome_id))) then
      return old;
    end if;
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_DELETED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_no_delete';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_CHANGED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_append_only';
  end if;
  -- INSERT, under READ COMMITTED, the database's id and its order. The id is never the writer's (it reads it back with RETURNING),
  -- so a snapshot that a cascade took away cannot come back under its id as another subject and inherit its supersession. A missing
  -- key is left to NOT NULL, an unknown kind to its check. Every row the checks rely on is held FOR SHARE to commit, so a
  -- ratification, an athlete's soft delete or an execution's correction waits for this insert.
  perform pilot.knowledge_ladder_read_committed('pilot_knowledge_ladder_snapshots_read_committed');
  new.snapshot_id := gen_random_uuid();
  if new.organization_id is null or new.athlete_id is null or new.behaviour_key is null or new.policy_id is null
     or new.policy_version is null or new.policy_kind is null or new.policy_kind not in ('pattern_formation', 'athlete_lesson') then
    return new;
  end if;
  perform pilot.knowledge_ladder_lock(new.organization_id, new.athlete_id, new.behaviour_key);
  -- The order of writing, drawn once the subject lock is held (the identity default was drawn before it, when an insert that
  -- waited here could have taken an earlier number than the one it waited for): a snapshot written after another of its subject
  -- always has the larger ladder_sequence. created_at is the clock time at that point: which snapshot was current at a start is read from it.
  new.ladder_sequence := nextval(pg_get_serial_sequence('pilot.knowledge_ladder_snapshots', 'ladder_sequence'));
  new.created_at := clock_timestamp();
  if new.evidence_cutoff > now() then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_CUTOFF_IN_THE_FUTURE' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_cutoff_not_future';
  end if;
  perform 1 from pilot.athletes a
   where a.organization_id = new.organization_id and a.athlete_id = new.athlete_id and a.deleted_at is null for share;
  if not found then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_ATHLETE_OF_THIS_GYM' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_live_athlete';
  end if;
  -- This gym's bar of the row's own kind, at the version named, in force now; the same of a named calibration bar.
  perform 1 from pilot.learning_policies p
   where p.organization_id = new.organization_id and p.policy_id = new.policy_id and p.policy_kind = new.policy_kind
     and p.version = new.policy_version and p.status = 'active' for share;
  if not found then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_BAR_IN_FORCE' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_bar_in_force';
  end if;
  if new.calibration_policy_id is not null and new.calibration_policy_version is not null then
    perform 1 from pilot.learning_policies p
     where p.organization_id = new.organization_id and p.policy_id = new.calibration_policy_id and p.policy_kind = 'observer_calibration'
       and p.version = new.calibration_policy_version and p.status = 'active' for share;
    if not found then
      raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_BAR_IN_FORCE' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_bar_in_force';
    end if;
  end if;
  -- The admitted reports, this athlete's and behaviour's only, held FOR UPDATE to commit, one at a time in a fixed order after the
  -- athlete and the bars. A revision's insert key-share-locks the report it replaces (its supersedes key), so it waits for this
  -- insert, and this insert waits for an open revision and then sees it below (READ COMMITTED: each statement here reads afresh).
  -- Row locks live on the rows, not in the server's shared lock table, so any number of reports costs no lock memory and no cap is
  -- needed; the subject lock is the transaction's only advisory lock. A new report that is not a revision (another coach's report
  -- or tap of the same moment) does not touch these rows and is not held back. An id of another subject is not locked here and is
  -- refused below without waiting for it. Updates of these rows and this insert wait for each other: an observer's account going
  -- (its set-null on their reports) and the retention purge's name scrub, which rewrites the note of any report in the gym that
  -- names a purged person, live athletes' reports included, and holds them to the end of its one transaction
  -- (pilot-cleanup-deleted-data.mjs scrubGymNotes). So an insert can wait for a whole purge, and each can lock some of the other's
  -- rows first: PostgreSQL then breaks the deadlock (40P01, after deadlock_timeout) and the loser rolls back. This insert rolls back
  -- whole. The purge, the only place an account is hard-deleted today (its purge_account step), rolls back to its savepoint for
  -- that person and goes on; an account deletion run in a transaction of its own would roll back whole and is for its caller to
  -- retry. The writer (item 14) retries the whole ladder transaction on 40P01 or 55P03.
  perform 1 from pilot.behaviour_observations o
   where o.organization_id = new.organization_id and o.athlete_id = new.athlete_id and o.behaviour_key = new.behaviour_key
     and o.observation_id = any(new.admitted_observation_ids)
   order by o.observation_id
     for update;
  -- Every admitted report is this gym's, about this athlete and behaviour, observed no later than the cutoff (admitObservations),
  -- and not one its observer has since revised (listBehaviourReadingsForEvaluation reads only the latest revision).
  if exists (select 1 from unnest(new.admitted_observation_ids) as admitted(observation_id)
              where admitted.observation_id is not null and not exists (select 1 from pilot.behaviour_observations o
                                 where o.organization_id = new.organization_id and o.observation_id = admitted.observation_id
                                   and o.athlete_id = new.athlete_id and o.behaviour_key = new.behaviour_key
                                   and o.observed_at <= new.evidence_cutoff
                                   and not exists (select 1 from pilot.behaviour_observations r
                                                    where r.organization_id = o.organization_id
                                                      and r.supersedes_observation_id = o.observation_id))) then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_ADMITTED_EVIDENCE' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_admitted_evidence';
  end if;
  -- A lesson's intervention is this athlete's and targets this behaviour (lessons.ts admitIntervention), and its outcome review is
  -- of that intervention. A label stands only on the execution in force and the active review.
  if new.intervention_id is not null then
    perform 1 from pilot.intervention_executions e
      join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
     where e.organization_id = new.organization_id and e.execution_id = new.intervention_id and e.athlete_id = new.athlete_id
       and p.behaviour_key = new.behaviour_key and (new.lesson_label is null or e.status <> 'superseded') for share of e;
    if not found then
      raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_OWN_INTERVENTION' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_own_intervention';
    end if;
    if new.outcome_id is not null then
      perform 1 from pilot.intervention_outcome_reviews r
       where r.organization_id = new.organization_id and r.review_id = new.outcome_id and r.execution_id = new.intervention_id
         and (new.lesson_label is null or r.status = 'active') for share;
      if not found then
        raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_OWN_INTERVENTION' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_own_intervention';
      end if;
    end if;
  end if;
  -- A lesson stands on this athlete's pattern of this behaviour. Which one, and whether a label may stand on it, is decided by
  -- knowledge_ladder_lesson_start_guard, which fires after this.
  if new.pattern_snapshot_id is not null then
    select * into standing from pilot.knowledge_ladder_snapshots s
     where s.organization_id = new.organization_id and s.snapshot_id = new.pattern_snapshot_id;
    if standing.snapshot_id is null or standing.policy_kind <> 'pattern_formation'
       or standing.athlete_id <> new.athlete_id or standing.behaviour_key <> new.behaviour_key then
      raise exception 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_AN_ESTABLISHED_PATTERN'
        using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_established_in_context';
    end if;
  end if;
  return new;
end;
$knowledge_ladder_snapshots_guard$;

-- BEFORE triggers of one event fire in alphabetical order by name (PostgreSQL manual, Overview of Trigger Behavior), so this one
-- runs after trg_knowledge_ladder_snapshots_guard: the subject lock is held, so no snapshot of this subject lands meanwhile, and the
-- execution is held for share, so its start cannot change under the check.
create or replace function pilot.knowledge_ladder_lesson_start_guard()
returns trigger
language plpgsql
as $knowledge_ladder_lesson_start_guard$
begin
  if new.policy_kind is distinct from 'athlete_lesson' or new.intervention_id is null or new.pattern_snapshot_id is null then
    return new; -- a shape the table's own checks judge, or a lesson that names no pattern
  end if;
  if new.pattern_snapshot_id is distinct from pilot.knowledge_ladder_snapshot_when_begun(new.organization_id, new.intervention_id) then
    raise exception 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_THE_PATTERN_WHEN_IT_BEGAN'
      using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_current_when_begun';
  end if;
  if new.lesson_label is not null then
    -- Held to commit, so a ratification waits for this insert.
    perform 1 from pilot.learning_policies p
      join pilot.knowledge_ladder_snapshots s on s.organization_id = p.organization_id and p.policy_id in (s.policy_id, s.calibration_policy_id)
     where s.organization_id = new.organization_id and s.snapshot_id = new.pattern_snapshot_id for share of p;
    if not pilot.knowledge_ladder_established_when_begun(new.organization_id, new.intervention_id) then
      raise exception 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_AN_ESTABLISHED_PATTERN'
        using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_established_when_begun';
    end if;
  end if;
  return new;
end;
$knowledge_ladder_lesson_start_guard$;

drop trigger if exists trg_knowledge_ladder_snapshots_lesson_start on pilot.knowledge_ladder_snapshots;
create trigger trg_knowledge_ladder_snapshots_lesson_start
  before insert on pilot.knowledge_ladder_snapshots
  for each row execute function pilot.knowledge_ladder_lesson_start_guard();
