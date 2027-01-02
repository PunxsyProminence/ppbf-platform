-- ALGO-IMPROVE slice 14a (#3005: GO 8299302130; SHADOW_IMPROVE_DESIGN.md 7.2, "Issue the work"). Two things, both
-- empty until slice 14b writes them:
--   1. drill_assignments.demand_level: the level, A, B or C, of a single drill issued from the options screen. A
--      workout's step keeps its own level (workout_issue_steps.scale_level), so an assignment of a step has none.
--   2. improvement_issues: the one piece of work issued for an acceptance (an accepted outcome row of
--      improvement_drafts), with the limit rows shown and confirmed at issue. One row per acceptance: the primary key
--      is what makes a second issue impossible.
-- DELETED WITH THE ATHLETE, NOT DE-IDENTIFIED (8299302130, point 2). The record the final purge keeps is the
-- acceptance, under a token. A link is the acceptance's id, ids of rows that go with the athlete, and their limit rows;
-- who issued the work, when, and what was confirmed then go with it. Two keys take it: to athletes, because at the purge the acceptance
-- stays (the work goes too, and would take the link, but the link does not rest on that); and to the acceptance, because
-- a direct delete of an athlete removes their drafts first (pilot_improvement_drafts_follow_athlete). That key names the
-- gym and the row only: with the athlete in it, the purge could not put the token on the acceptance.
-- LOCKS: every existing table this changes or points to, NOWAIT, so a busy table fails at once with nothing applied
-- and scripts/pilot-apply-improvement-issue-migration.mjs tries again. Idempotent; the runner opens the transaction.
-- GOING BACK: an older release reads and writes neither, and an older purge deletes the link by its key.

do $improvement_issue_prerequisite$
begin
  if to_regclass('pilot.drill_assignments') is null or to_regclass('pilot.workout_issues') is null
     or to_regclass('pilot.improvement_drafts') is null then
    raise exception 'IMPROVEMENT_ISSUE_NOT_READY: apply the progression, workout-issues and improvement-drafts migrations first';
  end if;
end
$improvement_issue_prerequisite$;

lock table pilot.organizations, pilot.accounts, pilot.athletes, pilot.improvement_drafts, pilot.workout_issues
  in share row exclusive mode nowait;
lock table pilot.drill_assignments in access exclusive mode nowait;

alter table pilot.drill_assignments
  add column if not exists demand_level text null
    constraint pilot_drill_assignments_demand_level_check check (demand_level in ('A', 'B', 'C'));

create table if not exists pilot.improvement_issues (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  -- The acceptance: improvement_drafts.row_id of an accepted outcome.
  acceptance_id uuid not null,
  athlete_id text not null,
  -- What was issued: one of the two.
  assignment_id text null,
  workout_issue_id uuid null,
  issued_by_account_id text null references pilot.accounts(account_id) on delete set null,
  issued_at timestamptz not null default now(),
  -- Each limit's row in force when the work was issued, as on the acceptance; and what the coach confirmed then.
  limit_rows jsonb not null,
  confirmations jsonb not null default '[]'::jsonb,
  constraint pilot_improvement_issues_pkey primary key (organization_id, acceptance_id),
  constraint pilot_improvement_issues_acceptance_fk foreign key (organization_id, acceptance_id)
    references pilot.improvement_drafts(organization_id, row_id) on delete cascade,
  constraint pilot_improvement_issues_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_improvement_issues_assignment_fk foreign key (assignment_id)
    references pilot.drill_assignments(assignment_id) on delete cascade,
  constraint pilot_improvement_issues_workout_fk foreign key (organization_id, workout_issue_id)
    references pilot.workout_issues(organization_id, issue_id) on delete cascade,
  -- One piece of work answers one acceptance. A null is not a duplicate.
  constraint pilot_improvement_issues_one_per_assignment unique (assignment_id),
  constraint pilot_improvement_issues_one_per_workout unique (organization_id, workout_issue_id),
  constraint pilot_improvement_issues_one_work_check check (num_nonnulls(assignment_id, workout_issue_id) = 1),
  -- The shape of improvement_drafts.limit_rows: the five limits, each a row's id, not set, or not read.
  constraint pilot_improvement_issues_limit_rows_check check (
    jsonb_typeof(limit_rows) = 'object'
    and limit_rows ?& array['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision',
                            'highest_allowed_stage', 'max_hard_open_sessions_per_7_days']
    and limit_rows - array['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision',
                           'highest_allowed_stage', 'max_hard_open_sessions_per_7_days'] = '{}'::jsonb
    and not coalesce(limit_rows @? 'strict $.* ? (@.type() != "string" || !(@ like_regex "^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|not_set|not_read)$"))', true)),
  -- A list of {limit, answer}: one of the five limits, and the coach's answer, that the option fits it or does not
  -- (improvementLimits.ts FitConfirmation) or that they saw it had changed. Nothing else, so no words, no limit's value
  -- and no row id. The keys are looked for among the pairs: in strict mode exists(@.answer) on a missing key is unknown,
  -- not false, and would let the row in.
  constraint pilot_improvement_issues_confirmations_check check (
    jsonb_typeof(confirmations) = 'array'
    and not coalesce(confirmations @? 'strict $[*] ? (@.type() != "object" || !exists(@.keyvalue() ? (@.key == "limit")) || !exists(@.keyvalue() ? (@.key == "answer")))', true)
    and not coalesce(confirmations @? 'strict $[*].keyvalue() ? (@.value.type() != "string"
      || !((@.key == "limit" && (@.value == "heat_exposure_minutes_per_session" || @.value == "weight_cut_max_percent_body_weight"
              || @.value == "supervision" || @.value == "highest_allowed_stage" || @.value == "max_hard_open_sessions_per_7_days"))
        || (@.key == "answer" && (@.value == "fits" || @.value == "does_not_fit" || @.value == "confirmed"))))', true))
);

-- On a re-run, the same rule for the table this file makes.
lock table pilot.improvement_issues in access exclusive mode nowait;

-- What the athlete's cascade and the maker's set-null read.
create index if not exists idx_improvement_issues_athlete on pilot.improvement_issues(organization_id, athlete_id);
create index if not exists idx_improvement_issues_maker
  on pilot.improvement_issues(issued_by_account_id) where issued_by_account_id is not null;

create or replace function pilot.improvement_issues_guard() returns trigger language plpgsql
as $improvement_issues_guard$
begin
  if tg_op = 'DELETE' then
    -- Only as a consequence: the athlete, the acceptance, the work or the gym going.
    if pg_trigger_depth() = 1 then
      raise exception 'IMPROVEMENT_ISSUE_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_improvement_issues_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- Only the key's own set-null, when the account of whoever issued it goes.
    if pg_trigger_depth() > 1 and new.issued_by_account_id is null
       and to_jsonb(new) - 'issued_by_account_id' = to_jsonb(old) - 'issued_by_account_id' then
      return new;
    end if;
    raise exception 'IMPROVEMENT_ISSUE_IS_NOT_CHANGED'
      using errcode = '23514', constraint = 'pilot_improvement_issues_no_change';
  end if;
  new.issued_at := now();
  -- The athlete first, as the purge takes them: it waits for an issue being written and then takes that too, and an
  -- issue that waited for the purge finds no athlete.
  perform 1 from pilot.athletes a
    where a.organization_id = new.organization_id and a.athlete_id = new.athlete_id and a.deleted_at is null
      for key share;
  if not found then
    raise exception 'IMPROVEMENT_ISSUE_ATHLETE_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_improvement_issues_live_athlete';
  end if;
  -- Issued by active staff of this gym, with the roles improvement_drafts_guard asks of a list's maker.
  if not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts acc on acc.account_id = om.account_id
     where om.account_id = new.issued_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and acc.active_flag and acc.deleted_at is null
  ) then
    raise exception 'IMPROVEMENT_ISSUE_ISSUER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_improvement_issues_issuer_of_this_gym';
  end if;
  -- An acceptance of this athlete in this gym: not a list, not a closed one, not another athlete's, and never a purged
  -- one, whose athlete is a token. A drill is issued as an assignment, a workout as a workout.
  if not exists (
    select 1 from pilot.improvement_drafts a
     where a.organization_id = new.organization_id and a.row_id = new.acceptance_id and a.athlete_id = new.athlete_id
       and a.row_kind = 'outcome' and a.outcome = 'accepted'
       and a.option_kind = case when new.assignment_id is not null then 'drill' else 'workout' end) then
    raise exception 'IMPROVEMENT_ISSUE_ACCEPTANCE_OF_THIS_ATHLETE'
      using errcode = '23514', constraint = 'pilot_improvement_issues_acceptance_of_this_athlete';
  end if;
  if not exists (
       select 1 from pilot.drill_assignments w
        where w.assignment_id = new.assignment_id and w.organization_id = new.organization_id and w.athlete_id = new.athlete_id)
     and not exists (
       select 1 from pilot.workout_issues w
        where w.organization_id = new.organization_id and w.issue_id = new.workout_issue_id and w.athlete_id = new.athlete_id) then
    raise exception 'IMPROVEMENT_ISSUE_WORK_OF_THIS_ATHLETE'
      using errcode = '23514', constraint = 'pilot_improvement_issues_work_of_this_athlete';
  end if;
  -- A step of an issued workout is that workout's work, which answers the workout's acceptance.
  if exists (select 1 from pilot.workout_issue_steps s where s.assignment_id = new.assignment_id) then
    raise exception 'IMPROVEMENT_ISSUE_NOT_A_WORKOUT_STEP'
      using errcode = '23514', constraint = 'pilot_improvement_issues_not_a_workout_step';
  end if;
  -- One answer for each limit. A value that is not a list of them is the table's own check's to refuse.
  if (select count(c.pair -> 'limit') > count(distinct c.pair -> 'limit')
        from jsonb_array_elements(case when jsonb_typeof(new.confirmations) = 'array' then new.confirmations else '[]'::jsonb end) c(pair)) then
    raise exception 'IMPROVEMENT_ISSUE_ONE_ANSWER_FOR_EACH_LIMIT'
      using errcode = '23514', constraint = 'pilot_improvement_issues_one_answer_for_each_limit';
  end if;
  return new;
end;
$improvement_issues_guard$;

create or replace trigger trg_improvement_issues_guard
  before insert or update or delete on pilot.improvement_issues
  for each row execute function pilot.improvement_issues_guard();

comment on table pilot.improvement_issues is
  'The one piece of work issued for an accepted option (ALGO-IMPROVE slice 14): the acceptance, the assignment or the '
  'issued workout, and the limit rows shown and confirmed at issue. Staff only. Never edited; deleted with the athlete, '
  'not de-identified: the record that stays after a purge is the acceptance.';
comment on column pilot.drill_assignments.demand_level is
  'The level, A, B or C, of a single drill issued from the options screen (ALGO-IMPROVE slice 14). Null for all other work.';
