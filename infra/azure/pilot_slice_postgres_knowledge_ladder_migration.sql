-- SHADOW knowledge ladder storage (build item 13, migration only): the saved evaluations behind the knowledge projection's Pattern,
-- Finding and Validated Lesson columns (shadowReadModels.ts getShadowKnowledgeProjection), which later evaluation replaced which, and a
-- staff confirmation of a lesson. Nothing reads or writes them yet: writer item 14, confirmation action item 15, reader item 16.
-- RULINGS (OD-2026-12-20-004, AI calls under OD-2026-12-20-003): D1 the stored-bar tier path (patterns/fromStore.ts -> tiers.ts) is
-- the system of record; D3 lessons reuse the existing labels and intervention and outcome ids (execution_id, review_id), and the
-- confirmation table holds only the confirmation; D23 only `established`, under the bar in force and from a current snapshot, is
-- established in context for a lesson; D5 the lesson bar is unratified, so no lesson row can be written until one is in force;
-- OD-2026-12-20-001 (ruling C) a lesson worked only when the dual criterion and the Mann-Whitney + NAP test both find an effect.
-- NO NEW WORDS: each checked list is an existing one (learningPolicies.ts, patterns/inference/singleCase.ts, behaviour_observations).
-- APPEND-ONLY by a guard trigger on each table, as on behaviour_observations: no row is edited or deleted by hand. A correction is a
-- new snapshot plus a supersession naming the one it replaces; a snapshot is CURRENT while none names it as replaced. Rows go only
-- with the athlete, the gym or the intervention; a confirmer's account going sets their id to null. STAFF ONLY: ids, no names or text.
-- Additive: if-not-exists, create-or-replace, triggers dropped and created by name, no begin or commit. Runner: pilot:apply-knowledge-ladder.

create table if not exists pilot.knowledge_ladder_snapshots (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  snapshot_id uuid not null default gen_random_uuid(),
  athlete_id text not null,
  behaviour_key text not null,
  policy_kind text not null,                -- which evaluator: tiers.ts (pattern_formation) or lessons.ts (athlete_lesson)
  policy_id uuid not null,                  -- the bar it was judged by, in force when saved
  policy_version integer not null,
  calibration_policy_id uuid null,          -- the calibration bar, when one was in force
  calibration_policy_version integer null,
  evidence_cutoff timestamptz not null,     -- the evaluation's asOf: no evidence after it was read
  algorithm_version text not null,
  admitted_observation_ids uuid[] not null, -- the behaviour reports the evaluator admitted (behaviour_observations.observation_id)
  tier text null,                           -- a pattern: the highest tier met, or null
  intervention_id text null,                -- a lesson: intervention_executions.execution_id
  outcome_id text null,                     -- a lesson: intervention_outcome_reviews.review_id
  pattern_snapshot_id uuid null,            -- a lesson: the pattern snapshot it stands on
  lesson_label text null,                   -- a lesson: the label reached, or null
  ruling_c_verdict text null,               -- a lesson: ruling C's combined verdict and each test's own
  mann_whitney_nap_verdict text null,
  dual_criterion_verdict text null,
  evaluation jsonb not null,                -- the evaluator's whole result as returned: counts, reasons, both tests' numbers
  created_at timestamptz not null default now(),
  constraint pilot_knowledge_ladder_snapshots_pkey primary key (organization_id, snapshot_id),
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
  -- Ruling C: an effect only when both tests find one; a label only on an effect, standing on a pattern snapshot (the guard holds D23).
  constraint pilot_knowledge_ladder_snapshots_ruling_c_check
    check ((ruling_c_verdict = 'effect_supported') = (mann_whitney_nap_verdict = 'effect_supported' and dual_criterion_verdict = 'effect')
           and (lesson_label is null or (coalesce(ruling_c_verdict, '') = 'effect_supported' and pattern_snapshot_id is not null))),
  constraint pilot_knowledge_ladder_snapshots_record_check
    check (array_position(admitted_observation_ids, null) is null and algorithm_version ~ '^[^[:space:]]+$'
           and jsonb_typeof(evaluation) = 'object' and (calibration_policy_id is null) = (calibration_policy_version is null))
);

-- A subject's snapshots newest first (the reader's lookup, the athlete cascade's); an intervention's lesson rows (its cascade's).
create index if not exists idx_knowledge_ladder_snapshots_subject
  on pilot.knowledge_ladder_snapshots(organization_id, athlete_id, behaviour_key, policy_kind, created_at desc);
create index if not exists idx_knowledge_ladder_snapshots_intervention
  on pilot.knowledge_ladder_snapshots(organization_id, intervention_id) where intervention_id is not null;

-- One row per replaced snapshot, so each is replaced at most once; one new snapshot may replace several, which closes a fork.
create table if not exists pilot.knowledge_ladder_supersessions (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  superseded_snapshot_id uuid not null,
  superseding_snapshot_id uuid not null,
  recorded_at timestamptz not null default now(),
  constraint pilot_knowledge_ladder_supersessions_pkey primary key (organization_id, superseded_snapshot_id),
  constraint pilot_knowledge_ladder_supersessions_superseded_fk foreign key (organization_id, superseded_snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id) on delete cascade,
  constraint pilot_knowledge_ladder_supersessions_superseding_fk foreign key (organization_id, superseding_snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id) on delete cascade,
  constraint pilot_knowledge_ladder_supersessions_not_self_check check (superseded_snapshot_id <> superseding_snapshot_id)
);
create index if not exists idx_knowledge_ladder_supersessions_superseding
  on pilot.knowledge_ladder_supersessions(organization_id, superseding_snapshot_id);

-- D3: the confirmation and nothing else; the label, intervention and outcome are the confirmed snapshot's.
create table if not exists pilot.knowledge_ladder_lesson_confirmations (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  confirmation_id uuid not null default gen_random_uuid(),
  snapshot_id uuid not null,
  confirmed_by_account_id text null,
  confirmed_by_role text not null,
  confirmed_at timestamptz not null default now(),
  constraint pilot_knowledge_ladder_confirmations_pkey primary key (organization_id, confirmation_id),
  constraint pilot_knowledge_ladder_confirmations_snapshot_fk foreign key (organization_id, snapshot_id)
    references pilot.knowledge_ladder_snapshots(organization_id, snapshot_id) on delete cascade,
  constraint pilot_knowledge_ladder_confirmations_confirmer_fk foreign key (confirmed_by_account_id)
    references pilot.accounts(account_id) on delete set null,
  constraint pilot_knowledge_ladder_confirmations_once_key unique (organization_id, snapshot_id, confirmed_by_account_id),
  constraint pilot_knowledge_ladder_confirmations_role_check check (confirmed_by_role in ('coach', 'organization_admin', 'admin'))
);

-- One athlete's snapshots of one behaviour are written, replaced and confirmed one at a time: nothing lands on one being replaced.
create or replace function pilot.knowledge_ladder_lock(organization_id text, athlete_id text, behaviour_key text)
returns void
language sql
as $knowledge_ladder_lock$
  select pg_advisory_xact_lock(hashtextextended('pilot.knowledge_ladder|' || organization_id || '|' || athlete_id || '|' || behaviour_key, 0));
$knowledge_ladder_lock$;

create or replace function pilot.knowledge_ladder_snapshots_guard()
returns trigger
language plpgsql
as $knowledge_ladder_snapshots_guard$
declare
  standing pilot.knowledge_ladder_snapshots%rowtype;
begin
  if tg_op = 'DELETE' then
    -- Only as a consequence: the athlete's, the gym's or the intervention's delete.
    if pg_trigger_depth() = 1 then
      raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_DELETED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_IS_NOT_CHANGED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_append_only';
  end if;
  -- INSERT, at the database's time. A missing key is left to NOT NULL, an unknown kind to its check.
  new.created_at := now();
  if new.organization_id is null or new.athlete_id is null or new.behaviour_key is null or new.policy_id is null
     or new.policy_version is null or new.policy_kind is null or new.policy_kind not in ('pattern_formation', 'athlete_lesson') then
    return new;
  end if;
  if not exists (select 1 from pilot.athletes a
                  where a.organization_id = new.organization_id and a.athlete_id = new.athlete_id and a.deleted_at is null) then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_ATHLETE_OF_THIS_GYM' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_live_athlete';
  end if;
  -- This gym's bar of the row's own kind, at the version named, in force now; the same of a named calibration bar.
  if not exists (select 1 from pilot.learning_policies p
                  where p.organization_id = new.organization_id and p.policy_id = new.policy_id and p.policy_kind = new.policy_kind
                    and p.version = new.policy_version and p.status = 'active')
     or (new.calibration_policy_id is not null and new.calibration_policy_version is not null
         and not exists (select 1 from pilot.learning_policies p
                          where p.organization_id = new.organization_id and p.policy_id = new.calibration_policy_id
                            and p.policy_kind = 'observer_calibration' and p.version = new.calibration_policy_version
                            and p.status = 'active')) then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_BAR_IN_FORCE' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_bar_in_force';
  end if;
  -- A lesson's intervention is this athlete's, and its outcome review is of that intervention.
  if (new.intervention_id is not null
      and not exists (select 1 from pilot.intervention_executions e
                       where e.organization_id = new.organization_id and e.execution_id = new.intervention_id
                         and e.athlete_id = new.athlete_id))
     or (new.outcome_id is not null and new.intervention_id is not null
         and not exists (select 1 from pilot.intervention_outcome_reviews r
                          where r.organization_id = new.organization_id and r.review_id = new.outcome_id
                            and r.execution_id = new.intervention_id)) then
    raise exception 'KNOWLEDGE_LADDER_SNAPSHOT_OWN_INTERVENTION' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_own_intervention';
  end if;
  -- A lesson stands on this athlete's pattern of this behaviour; D23: a label only on a current `established` one, its bar in force.
  if new.pattern_snapshot_id is not null then
    perform pilot.knowledge_ladder_lock(new.organization_id, new.athlete_id, new.behaviour_key);
    select * into standing from pilot.knowledge_ladder_snapshots s
     where s.organization_id = new.organization_id and s.snapshot_id = new.pattern_snapshot_id;
    if not found or standing.policy_kind <> 'pattern_formation'
       or standing.athlete_id <> new.athlete_id or standing.behaviour_key <> new.behaviour_key
       or (new.lesson_label is not null
           and (standing.tier is distinct from 'established'
                or exists (select 1 from pilot.knowledge_ladder_supersessions x
                            where x.organization_id = standing.organization_id and x.superseded_snapshot_id = standing.snapshot_id)
                or not exists (select 1 from pilot.learning_policies p
                                where p.organization_id = standing.organization_id and p.policy_id = standing.policy_id
                                  and p.status = 'active'))) then
      raise exception 'KNOWLEDGE_LADDER_LESSON_STANDS_ON_AN_ESTABLISHED_PATTERN' using errcode = '23514', constraint = 'pilot_knowledge_ladder_snapshots_established_in_context';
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
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_DELETED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_IS_NOT_CHANGED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_append_only';
  end if;
  new.recorded_at := now();
  select * into earlier from pilot.knowledge_ladder_snapshots s
   where s.organization_id = new.organization_id and s.snapshot_id = new.superseded_snapshot_id;
  select * into later from pilot.knowledge_ladder_snapshots s
   where s.organization_id = new.organization_id and s.snapshot_id = new.superseding_snapshot_id;
  if earlier.snapshot_id is null or later.snapshot_id is null then
    return new; -- a snapshot that does not exist is the foreign key's to report
  end if;
  perform pilot.knowledge_ladder_lock(earlier.organization_id, earlier.athlete_id, earlier.behaviour_key);
  -- The same subject: athlete, behaviour, kind and, for a lesson, intervention.
  if (later.athlete_id, later.behaviour_key, later.policy_kind, later.intervention_id)
     is distinct from (earlier.athlete_id, earlier.behaviour_key, earlier.policy_kind, earlier.intervention_id) then
    raise exception 'KNOWLEDGE_LADDER_SUPERSESSION_SAME_SUBJECT' using errcode = '23514', constraint = 'pilot_knowledge_ladder_supersessions_same_subject';
  end if;
  -- The replacement was written no earlier and is itself current, so no chain loops.
  if later.created_at < earlier.created_at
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

create or replace function pilot.knowledge_ladder_lesson_confirmations_guard()
returns trigger
language plpgsql
as $knowledge_ladder_lesson_confirmations_guard$
declare
  lesson pilot.knowledge_ladder_snapshots%rowtype;
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'KNOWLEDGE_LADDER_CONFIRMATION_IS_NOT_DELETED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_confirmations_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- The one update: the confirmer's account going, by the foreign key's own set-null (deeper than 1); nothing else moves.
    if pg_trigger_depth() > 1 and new.confirmed_by_account_id is null
       and to_jsonb(new) - 'confirmed_by_account_id' = to_jsonb(old) - 'confirmed_by_account_id' then
      return new;
    end if;
    raise exception 'KNOWLEDGE_LADDER_CONFIRMATION_IS_NOT_CHANGED' using errcode = '23514', constraint = 'pilot_knowledge_ladder_confirmations_append_only';
  end if;
  new.confirmed_at := now();
  select * into lesson from pilot.knowledge_ladder_snapshots s
   where s.organization_id = new.organization_id and s.snapshot_id = new.snapshot_id;
  if lesson.snapshot_id is null then
    return new;
  end if;
  perform pilot.knowledge_ladder_lock(lesson.organization_id, lesson.athlete_id, lesson.behaviour_key);
  -- Only a lesson that reached a label, of a live athlete, while it is current.
  if lesson.policy_kind <> 'athlete_lesson' or lesson.lesson_label is null
     or not exists (select 1 from pilot.athletes a
                     where a.organization_id = lesson.organization_id and a.athlete_id = lesson.athlete_id and a.deleted_at is null)
     or exists (select 1 from pilot.knowledge_ladder_supersessions x
                 where x.organization_id = lesson.organization_id and x.superseded_snapshot_id = lesson.snapshot_id) then
    raise exception 'KNOWLEDGE_LADDER_CONFIRMS_A_CURRENT_LABELLED_LESSON' using errcode = '23514', constraint = 'pilot_knowledge_ladder_confirmations_current_lesson';
  end if;
  -- By active staff of this gym, in the role it records (a role outside the staff list is its check's to report).
  if new.confirmed_by_role in ('coach', 'organization_admin', 'admin') and (new.confirmed_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om join pilot.accounts acc on acc.account_id = om.account_id
     where om.account_id = new.confirmed_by_account_id and om.organization_id = new.organization_id and om.active_flag
       and om.role = new.confirmed_by_role and acc.active_flag and acc.deleted_at is null)) then
    raise exception 'KNOWLEDGE_LADDER_CONFIRMER_OF_THIS_GYM' using errcode = '23514', constraint = 'pilot_knowledge_ladder_confirmations_confirmer_of_this_gym';
  end if;
  return new;
end;
$knowledge_ladder_lesson_confirmations_guard$;

drop trigger if exists trg_knowledge_ladder_lesson_confirmations_guard on pilot.knowledge_ladder_lesson_confirmations;
create trigger trg_knowledge_ladder_lesson_confirmations_guard
  before insert or update or delete on pilot.knowledge_ladder_lesson_confirmations
  for each row execute function pilot.knowledge_ladder_lesson_confirmations_guard();
