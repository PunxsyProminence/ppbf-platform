-- SHADOW knowledge ladder storage (build item 13, migration only): the saved evaluations behind the knowledge projection's Pattern,
-- Finding and Validated Lesson columns (shadowReadModels.ts getShadowKnowledgeProjection), and which later evaluation replaced which.
-- Nothing reads or writes them yet: writer item 14, reader item 16. Staff lesson confirmations return with item 15 (App Overwatch
-- split, round 2 of #2967), which will reuse pilot.knowledge_ladder_established_in_context.
-- RULINGS (OD-2026-12-20-004, AI calls under OD-2026-12-20-003): D1 the stored-bar tier path (patterns/fromStore.ts -> tiers.ts) is
-- the system of record; D3 lessons reuse the existing labels and intervention and outcome ids (execution_id, review_id); D23 only
-- `established`, under the bars in force and from a current snapshot, is established in context for a lesson; D5 a snapshot needs a
-- bar of its own kind in force; D2 verdict test C abstains until the v2 lesson bar is approved and ratified, so until item 15 lands
-- it no lesson row carries a label or a ruling C verdict other than an abstention (the lesson hold check); OD-2026-12-20-001
-- (ruling C) a lesson worked only when the dual criterion and the Mann-Whitney + NAP test both find an effect.
-- NO NEW WORDS OR NUMBERS: each checked list is an existing one (learningPolicies.ts, patterns/inference/singleCase.ts).
-- APPEND-ONLY by a guard trigger on each table: no row is edited, none is deleted except by the cascade of a parent row that is gone
-- (the gym, the athlete, the intervention or its review; for a supersession, the replaced snapshot), and a table with rows is never
-- truncated (outside READ COMMITTED, never). A correction is a new snapshot plus a supersession naming the one it replaces, both
-- already written; a snapshot is CURRENT while none names it. The database assigns every snapshot_id, ladder_sequence (the order
-- of writing) and created_at (for display). Rows are written only under READ COMMITTED, and one transaction writes the rows of one
-- subject (gym, athlete, behaviour) only.
-- STAFF ONLY, ids only. Rows are deleted with the athlete, not de-identified. Additive: if-not-exists, create-or-replace, triggers
-- dropped and created by name, no begin or commit. Runner: pilot:apply-knowledge-ladder.

create table if not exists pilot.knowledge_ladder_snapshots (
  organization_id text not null,
  snapshot_id uuid not null default gen_random_uuid(), -- always the database's: the guard assigns it (writers read it back)
  athlete_id text not null,
  behaviour_key text not null,
  policy_kind text not null,                -- which evaluator: tiers.ts (pattern_formation) or lessons.ts (athlete_lesson)
  policy_id uuid not null,                  -- the bar it was judged by, in force when saved
  policy_version integer not null,
  calibration_policy_id uuid null,          -- the calibration bar, when one was in force
  calibration_policy_version integer null,
  evidence_cutoff timestamptz not null,     -- the evaluation's asOf: no evidence after it was read
  algorithm_version text not null,
  admitted_observation_ids uuid[] not null, -- this athlete's reports of this behaviour the evaluator admitted (behaviour_observations)
  tier text null,                           -- a pattern: the highest tier met, or null
  intervention_id text null,                -- a lesson: intervention_executions.execution_id
  outcome_id text null,                     -- a lesson: intervention_outcome_reviews.review_id
  pattern_snapshot_id uuid null,            -- a lesson: the pattern snapshot it stands on
  lesson_label text null,                   -- a lesson: the label reached, or null
  ruling_c_verdict text null,               -- a lesson: ruling C's combined verdict and each test's own
  mann_whitney_nap_verdict text null,
  dual_criterion_verdict text null,
  evaluation jsonb not null,                -- the evaluator's result: ids and reason codes only (item 14's writer keeps it so)
  created_at timestamptz not null default now(), -- for display: the guard sets the clock time once it holds the subject lock
  -- The order of writing: the guard draws it under the subject lock, one number at a time (a session caching several could hand
  -- out an older one after another session's newer), never wrapping. The runner's readiness checks the sequence stays so.
  ladder_sequence bigint generated always as identity (increment by 1 cache 1 no cycle),
  constraint pilot_knowledge_ladder_snapshots_pkey primary key (organization_id, snapshot_id),
  constraint pilot_knowledge_ladder_snapshots_organization_fk foreign key (organization_id)
    references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_knowledge_ladder_snapshots_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_knowledge_ladder_snapshots_key_fk foreign key (organization_id, behaviour_key)
    references pilot.behaviour_keys(organization_id, behaviour_key),
  constraint pilot_knowledge_ladder_snapshots_policy_fk foreign key (organization_id, policy_id)
    references pilot.learning_policies(organization_id, policy_id),
  constraint pilot_knowledge_ladder_snapshots_calibration_fk foreign key (organization_id, calibration_policy_id)
    references pilot.learning_policies(organization_id, policy_id),
  constraint pilot_knowledge_ladder_snapshots_intervention_fk foreign key (organization_id, intervention_id)
    references pilot.intervention_executions(organization_id, execution_id) on delete cascade,
  constraint pilot_knowledge_ladder_snapshots_outcome_fk foreign key (organization_id, outcome_id)
    references pilot.intervention_outcome_reviews(organization_id, review_id) on delete cascade,
  constraint pilot_knowledge_ladder_snapshots_pattern_fk foreign key (organization_id, pattern_snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id),
  constraint pilot_knowledge_ladder_snapshots_kind_check check (policy_kind in ('pattern_formation', 'athlete_lesson')),
  constraint pilot_knowledge_ladder_snapshots_tier_check check (tier in ('emerging', 'pattern', 'established')),
  constraint pilot_knowledge_ladder_snapshots_label_check
    check (lesson_label in ('improved_after', 'likely_worked', 'worked_replicated')),
  constraint pilot_knowledge_ladder_snapshots_verdicts_check
    check (ruling_c_verdict in ('effect_supported', 'no_effect_detected', 'insufficient_evidence', 'baseline_unstable')
           and mann_whitney_nap_verdict in ('effect_supported', 'no_effect_detected', 'insufficient_evidence', 'baseline_unstable')
           and dual_criterion_verdict in ('effect', 'no_effect', 'too_few_points', 'baseline_already_improving')),
  -- A pattern row carries no lesson field; a lesson row has no tier, names its intervention, and keeps the verdicts together or none.
  constraint pilot_knowledge_ladder_snapshots_shape_check
    check (case policy_kind
             when 'pattern_formation' then intervention_id is null and outcome_id is null and pattern_snapshot_id is null
               and lesson_label is null and ruling_c_verdict is null and mann_whitney_nap_verdict is null and dual_criterion_verdict is null
             else tier is null and intervention_id is not null and (ruling_c_verdict is null) = (mann_whitney_nap_verdict is null)
               and (ruling_c_verdict is null) = (dual_criterion_verdict is null)
           end),
  -- Ruling C exactly as assessRulingC combines the two (singleCase.ts): either abstaining first, then an unusable baseline, then an
  -- effect only when both find one, else none. A label only on that effect, standing on a pattern snapshot, with a reviewed outcome.
  constraint pilot_knowledge_ladder_snapshots_ruling_c_check
    check (ruling_c_verdict = case
             when mann_whitney_nap_verdict = 'insufficient_evidence' or dual_criterion_verdict = 'too_few_points' then 'insufficient_evidence'
             when mann_whitney_nap_verdict = 'baseline_unstable' or dual_criterion_verdict = 'baseline_already_improving' then 'baseline_unstable'
             when mann_whitney_nap_verdict = 'effect_supported' and dual_criterion_verdict = 'effect' then 'effect_supported'
             else 'no_effect_detected' end
           and (lesson_label is null or (coalesce(ruling_c_verdict, '') = 'effect_supported' and pattern_snapshot_id is not null
                                         and outcome_id is not null))),
  -- D2 and D5, executable: verdict test C abstains until the v2 lesson bar is approved and ratified, so until then a lesson row
  -- carries no label and ruling C's verdict is none or an abstention (singleCase.ts: insufficient_evidence or baseline_unstable).
  -- Item 15 removes this check when it lands the v2 bar (the label rules above then apply).
  constraint pilot_knowledge_ladder_snapshots_lesson_hold_check
    check (lesson_label is null and (ruling_c_verdict is null or ruling_c_verdict in ('insufficient_evidence', 'baseline_unstable'))),
  -- tiers.ts: with no calibration bar nothing counts, and a tier counts admitted reports; so a tier needs both.
  constraint pilot_knowledge_ladder_snapshots_tier_evidence_check
    check (tier is null or (calibration_policy_id is not null and cardinality(admitted_observation_ids) > 0)),
  constraint pilot_knowledge_ladder_snapshots_record_check
    check (array_position(admitted_observation_ids, null) is null and algorithm_version ~ '^[^[:space:]]+$'
           and jsonb_typeof(evaluation) = 'object' and (calibration_policy_id is null) = (calibration_policy_version is null))
);

-- A subject's snapshots newest first (the reader's and D23's lookup, the athlete cascade's); an intervention's, a review's and a
-- pattern snapshot's lesson rows (each foreign key's delete check looks them up).
create index if not exists idx_knowledge_ladder_snapshots_subject
  on pilot.knowledge_ladder_snapshots(organization_id, athlete_id, behaviour_key, policy_kind, ladder_sequence desc);
create index if not exists idx_knowledge_ladder_snapshots_intervention
  on pilot.knowledge_ladder_snapshots(organization_id, intervention_id) where intervention_id is not null;
create index if not exists idx_knowledge_ladder_snapshots_outcome
  on pilot.knowledge_ladder_snapshots(organization_id, outcome_id) where outcome_id is not null;
create index if not exists idx_knowledge_ladder_snapshots_pattern
  on pilot.knowledge_ladder_snapshots(organization_id, pattern_snapshot_id) where pattern_snapshot_id is not null;

-- One row per replaced snapshot, so each is replaced at most once; one new snapshot may replace several, which closes a fork. The
-- replacing side does not cascade: a replacement cannot be deleted while what it replaced still stands. Its check runs at commit,
-- because an athlete's cascade may delete the replacement before what it replaced, and an immediate check would refuse that delete.
-- Deferral never lets a row in early: the guard refuses a supersession whose replacement does not already exist.
create table if not exists pilot.knowledge_ladder_supersessions (
  organization_id text not null,
  superseded_snapshot_id uuid not null,
  superseding_snapshot_id uuid not null,
  recorded_at timestamptz not null default now(),
  constraint pilot_knowledge_ladder_supersessions_pkey primary key (organization_id, superseded_snapshot_id),
  constraint pilot_knowledge_ladder_supersessions_organization_fk foreign key (organization_id)
    references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_knowledge_ladder_supersessions_superseded_fk foreign key (organization_id, superseded_snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id) on delete cascade,
  constraint pilot_knowledge_ladder_supersessions_superseding_fk foreign key (organization_id, superseding_snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id) on delete no action deferrable initially deferred,
  constraint pilot_knowledge_ladder_supersessions_not_self_check check (superseded_snapshot_id <> superseding_snapshot_id)
);
create index if not exists idx_knowledge_ladder_supersessions_superseding
  on pilot.knowledge_ladder_supersessions(organization_id, superseding_snapshot_id);

-- One athlete's snapshots of one behaviour are written and replaced one at a time: nothing lands on one being replaced. ONE SUBJECT
-- PER TRANSACTION: the first ladder write of a transaction records its subject (transaction-local, so it goes with the transaction,
-- or with a savepoint rolled back, exactly as the lock does), and a write of another subject in it is refused. So no ladder
-- transaction holds one subject's locks while it waits for another's, and two of them cannot wait on each other.
create or replace function pilot.knowledge_ladder_lock(organization_id text, athlete_id text, behaviour_key text)
returns void
language plpgsql
as $knowledge_ladder_lock$
declare
  subject text := jsonb_build_array(organization_id, athlete_id, behaviour_key)::text;
begin
  if coalesce(current_setting('pilot.knowledge_ladder_subject', true), '') not in ('', subject) then
    raise exception 'KNOWLEDGE_LADDER_ONE_SUBJECT_PER_TRANSACTION' using errcode = '23514', constraint = 'pilot_knowledge_ladder_one_subject_per_transaction';
  end if;
  perform set_config('pilot.knowledge_ladder_subject', subject, true);
  perform pg_advisory_xact_lock(hashtextextended('pilot.knowledge_ladder|' || organization_id || '|' || athlete_id || '|' || behaviour_key, 0));
end;
$knowledge_ladder_lock$;

-- Every write to these tables reads what is current at that moment: under READ COMMITTED each statement after a lock sees every row
-- committed before it. REPEATABLE READ and SERIALIZABLE keep reading the transaction's first snapshot, so a check made after the
-- subject lock could miss a supersession or a revision committed meanwhile. There, every insert and truncate is refused.
create or replace function pilot.knowledge_ladder_read_committed(refusal text)
returns void
language plpgsql
as $knowledge_ladder_read_committed$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'KNOWLEDGE_LADDER_NEEDS_READ_COMMITTED' using errcode = '23514', constraint = refusal;
  end if;
end;
$knowledge_ladder_read_committed$;

-- D23, in one place (item 15 reuses it at confirmation): the pattern snapshot exists in this gym, is `established`, is not replaced,
-- its pattern bar and its calibration bar are both still in force, and no newer unreplaced pattern snapshot of the same athlete and
-- behaviour exists (a fork leaves the older one out of context). "Newer" is the later ladder_sequence (the order of writing).
create or replace function pilot.knowledge_ladder_established_in_context(gym text, pattern_snapshot uuid)
returns boolean
language sql
stable
as $knowledge_ladder_established_in_context$
  select exists (
    select 1 from pilot.knowledge_ladder_snapshots s
     where s.organization_id = $1 and s.snapshot_id = $2 and s.policy_kind = 'pattern_formation' and s.tier = 'established'
       and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                        where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
       and exists (select 1 from pilot.learning_policies p
                    where p.organization_id = s.organization_id and p.policy_id = s.policy_id and p.status = 'active')
       and exists (select 1 from pilot.learning_policies p
                    where p.organization_id = s.organization_id and p.policy_id = s.calibration_policy_id and p.status = 'active')
       and not exists (select 1 from pilot.knowledge_ladder_snapshots o
                        where o.organization_id = s.organization_id and o.athlete_id = s.athlete_id and o.behaviour_key = s.behaviour_key
                          and o.policy_kind = 'pattern_formation' and o.ladder_sequence > s.ladder_sequence
                          and not exists (select 1 from pilot.knowledge_ladder_supersessions y
                                           where y.organization_id = o.organization_id and y.superseded_snapshot_id = o.snapshot_id)));
$knowledge_ladder_established_in_context$;

create or replace function pilot.knowledge_ladder_snapshots_guard()
returns trigger
language plpgsql
as $knowledge_ladder_snapshots_guard$
declare
  standing pilot.knowledge_ladder_snapshots%rowtype;
  episode_lock bigint;
  episode_locks bigint[];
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
  -- always has the larger ladder_sequence. created_at is the clock time at that point, for display only.
  new.ladder_sequence := nextval(pg_get_serial_sequence('pilot.knowledge_ladder_snapshots', 'ladder_sequence'));
  new.created_at := clock_timestamp();
  -- The admitted reports' episodes, locked exactly as a report or its revision locks its episode (behaviourObservations.ts
  -- lockEpisode, and the learning loop's guard), one at a time in a fixed order after the subject lock: any new report in an
  -- admitted episode (a revision, or another coach's report or tap of the same moment) waits for this insert to commit, and this
  -- insert waits for an open one and then sees it. Only this subject's episodes (an episode is one athlete's and behaviour's; an id
  -- of another is refused below without waiting for it), so the episodes two ladder transactions lock never overlap unless they
  -- share the subject lock, which they meet first. The report path takes no lock this guard holds before its episode lock (only
  -- FOR SHARE on marks and windows, which this guard never locks), and a report's transaction takes one episode, so neither order
  -- can deadlock. A transaction that wrote a report and then a ladder row could, so a writer never does both in one; nor does a
  -- transaction holding an episode then lock an athlete, bar, execution or review row more strongly than key-share. At most 256
  -- episodes, an engineering cap on lock memory, not a bar: each lock takes a slot in the server's lock table, which every
  -- connection shares (sized max_locks_per_transaction, 64 by default, times the connections). 256 is 4 connections' default
  -- share; past it the insert is refused whole, and no report is dropped to fit.
  select coalesce(array_agg(distinct hashtextextended('pilot.behaviour_observations|' || o.organization_id || '|' || o.episode_id, 0)
                            order by hashtextextended('pilot.behaviour_observations|' || o.organization_id || '|' || o.episode_id, 0)), '{}')
    into episode_locks
    from pilot.behaviour_observations o
   where o.organization_id = new.organization_id and o.athlete_id = new.athlete_id and o.behaviour_key = new.behaviour_key
     and o.observation_id = any(new.admitted_observation_ids);
  if cardinality(episode_locks) > 256 then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_EPISODE_LOCK_CAP' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_episode_lock_cap';
  end if;
  foreach episode_lock in array episode_locks loop
    perform pg_advisory_xact_lock(episode_lock);
  end loop;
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
  -- A lesson stands on this athlete's pattern of this behaviour; a label only where D23 holds.
  if new.pattern_snapshot_id is not null then
    select * into standing from pilot.knowledge_ladder_snapshots s
     where s.organization_id = new.organization_id and s.snapshot_id = new.pattern_snapshot_id;
    if standing.snapshot_id is not null and new.lesson_label is not null then
      perform 1 from pilot.learning_policies p
       where p.organization_id = standing.organization_id and p.policy_id in (standing.policy_id, standing.calibration_policy_id) for share;
    end if;
    if standing.snapshot_id is null or standing.policy_kind <> 'pattern_formation'
       or standing.athlete_id <> new.athlete_id or standing.behaviour_key <> new.behaviour_key
       or (new.lesson_label is not null
           and not pilot.knowledge_ladder_established_in_context(new.organization_id, new.pattern_snapshot_id)) then
      raise exception 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_AN_ESTABLISHED_PATTERN'
        using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_established_in_context';
    end if;
  end if;
  return new;
end;
$knowledge_ladder_snapshots_guard$;

drop trigger if exists trg_knowledge_ladder_snapshots_guard on pilot.knowledge_ladder_snapshots;
create trigger trg_knowledge_ladder_snapshots_guard
  before insert or update or delete on pilot.knowledge_ladder_snapshots
  for each row execute function pilot.knowledge_ladder_snapshots_guard();

create or replace function pilot.knowledge_ladder_supersessions_guard()
returns trigger
language plpgsql
as $knowledge_ladder_supersessions_guard$
declare
  earlier pilot.knowledge_ladder_snapshots%rowtype;
  later pilot.knowledge_ladder_snapshots%rowtype;
  earlier_lineage text;
  later_lineage text;
begin
  if tg_op = 'DELETE' then
    -- Only as the cascade of the gym or of the replaced snapshot, once it is actually gone.
    if pg_trigger_depth() > 1 and (
         not exists (select 1 from pilot.organizations o where o.organization_id = old.organization_id)
         or not exists (select 1 from pilot.knowledge_ladder_snapshots s
                         where s.organization_id = old.organization_id and s.snapshot_id = old.superseded_snapshot_id)) then
      return old;
    end if;
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_DELETED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_no_delete';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_CHANGED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_append_only';
  end if;
  -- INSERT, under READ COMMITTED: the checks below, made after the subject lock, then see every supersession committed before it.
  perform pilot.knowledge_ladder_read_committed('pilot_knowledge_ladder_supersessions_read_committed');
  if new.organization_id is null or new.superseded_snapshot_id is null or new.superseding_snapshot_id is null then
    return new; -- a missing key is NOT NULL's to report
  end if;
  -- Both snapshots must already exist. The replacing key is checked only at commit, so without this a supersession written before its
  -- replacement would skip every check below, and the row would then refuse the athlete's purge at every commit.
  select * into earlier from pilot.knowledge_ladder_snapshots s
   where s.organization_id = new.organization_id and s.snapshot_id = new.superseded_snapshot_id;
  if earlier.snapshot_id is null then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_SNAPSHOT_NOT_WRITTEN' using errcode = '23503', constraint = 'pilot_knowledge_ladder_supersessions_superseded_fk';
  end if;
  select * into later from pilot.knowledge_ladder_snapshots s
   where s.organization_id = new.organization_id and s.snapshot_id = new.superseding_snapshot_id;
  if later.snapshot_id is null then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_SNAPSHOT_NOT_WRITTEN' using errcode = '23503', constraint = 'pilot_knowledge_ladder_supersessions_superseding_fk';
  end if;
  perform pilot.knowledge_ladder_lock(earlier.organization_id, earlier.athlete_id, earlier.behaviour_key);
  new.recorded_at := clock_timestamp();
  -- The same subject: athlete, behaviour, kind and, for a lesson, the intervention's lineage, so a re-evaluation on a corrected
  -- execution (interventionExecutions.ts: a new execution_id in the same lineage) replaces the old lesson.
  select e.lineage_id into earlier_lineage from pilot.intervention_executions e
   where e.organization_id = earlier.organization_id and e.execution_id = earlier.intervention_id;
  select e.lineage_id into later_lineage from pilot.intervention_executions e
   where e.organization_id = later.organization_id and e.execution_id = later.intervention_id;
  if (later.athlete_id, later.behaviour_key, later.policy_kind) is distinct from (earlier.athlete_id, earlier.behaviour_key, earlier.policy_kind)
     or later_lineage is distinct from earlier_lineage then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_SAME_SUBJECT' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_same_subject';
  end if;
  -- The replacement was written later (ladder_sequence) and is itself current, so no chain loops.
  if later.ladder_sequence <= earlier.ladder_sequence
     or exists (select 1 from pilot.knowledge_ladder_supersessions x
                 where x.organization_id = new.organization_id and x.superseded_snapshot_id = new.superseding_snapshot_id) then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_BY_A_CURRENT_LATER_SNAPSHOT' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_current_later';
  end if;
  return new;
end;
$knowledge_ladder_supersessions_guard$;

drop trigger if exists trg_knowledge_ladder_supersessions_guard on pilot.knowledge_ladder_supersessions;
create trigger trg_knowledge_ladder_supersessions_guard
  before insert or update or delete on pilot.knowledge_ladder_supersessions
  for each row execute function pilot.knowledge_ladder_supersessions_guard();

-- TRUNCATE fires no row trigger. A table with rows is never truncated; an empty one loses nothing (test harnesses cascade-truncate
-- pilot.organizations, which reaches these tables). Emptiness is read only under READ COMMITTED, where the read sees every row
-- committed before the truncate's lock; REPEATABLE READ and SERIALIZABLE read an older snapshot, so there it is always refused.
create or replace function pilot.knowledge_ladder_truncate_guard()
returns trigger
language plpgsql
as $knowledge_ladder_truncate_guard$
begin
  perform pilot.knowledge_ladder_read_committed('pilot_' || tg_table_name || '_no_truncate');
  if (tg_table_name = 'knowledge_ladder_snapshots' and exists (select 1 from pilot.knowledge_ladder_snapshots))
     or (tg_table_name = 'knowledge_ladder_supersessions' and exists (select 1 from pilot.knowledge_ladder_supersessions)) then
    raise exception 'KNOWLEDGE_LADDER_IS_NOT_TRUNCATED' using errcode = '23514', constraint = 'pilot_' || tg_table_name || '_no_truncate';
  end if;
  return null;
end;
$knowledge_ladder_truncate_guard$;

drop trigger if exists trg_knowledge_ladder_snapshots_no_truncate on pilot.knowledge_ladder_snapshots;
create trigger trg_knowledge_ladder_snapshots_no_truncate
  before truncate on pilot.knowledge_ladder_snapshots
  for each statement execute function pilot.knowledge_ladder_truncate_guard();
drop trigger if exists trg_knowledge_ladder_supersessions_no_truncate on pilot.knowledge_ladder_supersessions;
create trigger trg_knowledge_ladder_supersessions_no_truncate
  before truncate on pilot.knowledge_ladder_supersessions
  for each statement execute function pilot.knowledge_ladder_truncate_guard();
