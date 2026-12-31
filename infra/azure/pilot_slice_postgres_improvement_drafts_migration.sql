-- ALGO-IMPROVE-S12-DRAFTS PR a (#3005: GO 8252841291; SHADOW_IMPROVE_DESIGN.md 7.2, "Options shown",
-- "Accept, once" and Deletion). pilot.improvement_drafts keeps the lists of options a coach asked for: a
-- first row (asked), the list as gathered, and at most one outcome (accepted or closed, slice 13) pointing
-- to it. Nothing writes a row yet. APPEND-ONLY: the guard refuses every change but those it names.
-- NO PERSON'S WORDS: no drill or workout name (a reader takes it from the stored version) and no limit row
-- id, which the audit log keeps beside the athlete's: those live only in limit_rows, which the purge empties.
-- A reason is a code (slice 13 names them). NO KEY on athlete_id (the purge's anon_ token satisfies none; the
-- trigger on pilot.athletes deletes a draft still naming the athlete) or on an option (a library row can go,
-- and pilot-duplicate-reference-drills.mjs refuses any key into drill_library but its own id): the guard
-- checks an option against this gym's library. DAYS are the gym's (gymTime.ts), set here.
-- LOCKS: every existing table a new key or trigger points to, NOWAIT, so a busy table fails at once with
-- nothing applied and scripts/pilot-apply-improvement-drafts-migration.mjs tries again. Idempotent; the
-- runner opens the transaction. GOING BACK: no older release reads or writes the table, and an older purge
-- leaves its drafts to the trigger on pilot.athletes, which deletes them.

do $improvement_drafts_prerequisite$
begin
  if to_regclass('pilot.behaviour_keys') is null or to_regclass('pilot.drill_scale_levels') is null or to_regclass('pilot.workout_templates') is null
     or to_regclass('pilot.pilot_progression_gaps_gap_athlete_scope') is null or to_regclass('pilot.idx_shadow_decisions_org_decision') is null then
    raise exception 'IMPROVEMENT_DRAFTS_NOT_READY: apply the learning-loop, drill-library-v3, workout-templates-v2, '
      'progression-gap-start-day and intervention-executions migrations first';
  end if;
end
$improvement_drafts_prerequisite$;

lock table pilot.organizations, pilot.accounts, pilot.athletes, pilot.behaviour_keys, pilot.progression_gaps,
  pilot.shadow_decisions in share row exclusive mode nowait;

-- The gym's calendar day at an instant, as gymTime.ts gymDayIso gives it.
create or replace function pilot.improvement_drafts_gym_day(at_instant timestamptz) returns date language sql stable strict
as $improvement_drafts_gym_day$ select (at_instant at time zone 'America/New_York')::date $improvement_drafts_gym_day$;

create table if not exists pilot.improvement_drafts (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  row_id uuid not null default gen_random_uuid(),
  -- The first row's row_id: on the first row, its own.
  draft_id uuid not null,
  row_kind text not null,
  athlete_id text not null,
  created_by_account_id text null references pilot.accounts(account_id) on delete set null,
  created_at timestamptz not null default now(),
  request_key text null,
  -- Each limit's name, mapped to the row in force, 'not_set' or 'not_read'. Emptied by the purge.
  limit_rows jsonb null,
  deidentified_at timestamptz null,
  -- On the first row.
  target_kind text null,
  behaviour_key text null,
  gap_id text null,
  harder_lineage text null,
  harder_version integer null,
  harder_level text null,
  asked_on date null,
  target_chosen_on date null,
  algorithm_version text null,
  ordering text null,
  list jsonb null,
  -- On an outcome.
  outcome text null,
  option_kind text null,
  option_lineage text null,
  option_version integer null,
  option_demand_level text null,
  -- A drill's: the higher of its level and the demand level's; a workout's: its items' highest (design 6, 7.2).
  option_contact_level text null,
  option_from_full_list boolean null,
  closed_as text null,
  reason text null,
  confirmations jsonb null,
  without_7_day_number boolean null,
  decided_on date null,
  decision_id uuid null,
  constraint pilot_improvement_drafts_pkey primary key (organization_id, row_id),
  constraint pilot_improvement_drafts_row_athlete_key unique (organization_id, row_id, athlete_id),
  -- A later row is on its draft's athlete, and one statement moves every row of a draft.
  constraint pilot_improvement_drafts_draft_fk foreign key (organization_id, draft_id, athlete_id)
    references pilot.improvement_drafts(organization_id, row_id, athlete_id),
  constraint pilot_improvement_drafts_key_fk foreign key (organization_id, behaviour_key)
    references pilot.behaviour_keys(organization_id, behaviour_key),
  constraint pilot_improvement_drafts_gap_fk foreign key (gap_id, organization_id, athlete_id)
    references pilot.progression_gaps(gap_id, organization_id, athlete_id) on delete set null (gap_id),
  constraint pilot_improvement_drafts_decision_fk foreign key (organization_id, decision_id)
    references pilot.shadow_decisions(organization_id, decision_id) on delete set null (decision_id),
  -- Every rule below names IS NOT NULL wherever a null would let it pass.
  constraint pilot_improvement_drafts_kind_check check (row_kind in ('asked', 'outcome')),
  constraint pilot_improvement_drafts_first_row_check check ((row_kind = 'asked') = (draft_id = row_id)),
  constraint pilot_improvement_drafts_request_key_check
    check (request_key is null or length(btrim(request_key)) between 1 and 200),
  constraint pilot_improvement_drafts_asked_check check (row_kind <> 'asked' or (
    target_kind is not null and target_kind in ('behaviour', 'energy')
    and (behaviour_key is not null) = (target_kind = 'behaviour')
    and ((harder_lineage is null and harder_version is null and harder_level is null)
         or (harder_lineage is not null and harder_version is not null and harder_level is not null
             and harder_version >= 1 and harder_level in ('A', 'B', 'C')))
    and asked_on is not null and target_chosen_on is not null and target_chosen_on <= asked_on
    and algorithm_version is not null and algorithm_version ~ '^[^[:space:]]{1,64}$'
    and ordering is not null and ordering = 'unordered'
    and list is not null and jsonb_typeof(list) = 'object'
    and outcome is null and option_kind is null and option_lineage is null and option_version is null
    and option_demand_level is null and option_contact_level is null and option_from_full_list is null
    and closed_as is null and reason is null and confirmations is null and without_7_day_number is null
    and decided_on is null and decision_id is null)),
  constraint pilot_improvement_drafts_outcome_check check (row_kind <> 'outcome' or (
    outcome is not null and decided_on is not null
    and target_kind is null and behaviour_key is null and gap_id is null and harder_lineage is null
    and harder_version is null and harder_level is null and asked_on is null and target_chosen_on is null
    and algorithm_version is null and ordering is null and list is null
    and (reason is null or reason ~ '^[a-z][a-z0-9_]{0,63}$')
    and ((outcome = 'accepted' and closed_as is null
          and option_kind is not null and option_lineage is not null and option_version is not null
          and option_contact_level is not null and option_from_full_list is not null and confirmations is not null
          and option_version >= 1 and length(btrim(option_lineage)) between 1 and 200
          and option_contact_level in ('none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring')
          and jsonb_typeof(confirmations) = 'array'
          and ((option_kind = 'drill' and option_demand_level is not null and option_demand_level in ('A', 'B', 'C'))
               or (option_kind = 'workout' and option_demand_level is null and not option_from_full_list)))
         or (outcome = 'closed' and closed_as is not null and closed_as in ('none', 'something_else')
             and option_kind is null and option_lineage is null and option_version is null
             and option_demand_level is null and option_contact_level is null and option_from_full_list is null
             and confirmations is null and without_7_day_number is null and decision_id is null)))),
  -- The bytes of the list's text. The writer turns this one into its fixed message.
  constraint pilot_improvement_drafts_list_size_check check (list is null or octet_length(list::text) <= 1048576),
  -- No words: a list holds ids, codes and days. These keys at any depth, and any text with white space in it
  -- (Unicode's White_Space), are refused, so a sentence under a new key is too (8254524891, item 2).
  constraint pilot_improvement_drafts_no_words_check check (
    (list is null or not coalesce(list @? '$.** ? (exists(@.name) || exists(@.words) || exists(@.freeText) || exists(@.condition_text)
      || exists(@.stopRules) || exists(@.universalStopRules) || exists(@.coachSet) || exists(@.limitId) || exists(@.limit_id)
      || exists(@.cap_id) || (@.type() == "string" && @ like_regex "[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]"))', true))
    and (confirmations is null or not coalesce(confirmations @? '$.** ? (exists(@.name) || exists(@.words) || exists(@.freeText) || exists(@.condition_text)
      || exists(@.stopRules) || exists(@.universalStopRules) || exists(@.coachSet) || exists(@.limitId) || exists(@.limit_id)
      || exists(@.cap_id) || (@.type() == "string" && @ like_regex "[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]"))', true))),
  -- Every limit in force on the first row and on an acceptance; a close checks none (7.2), so it may hold them.
  constraint pilot_improvement_drafts_limit_rows_check check (
    case when deidentified_at is not null then limit_rows is null
         when row_kind = 'asked' or outcome = 'accepted' then limit_rows is not null
         else true end
    and (limit_rows is null or (
      jsonb_typeof(limit_rows) = 'object'
      and limit_rows ?& array['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision',
                              'highest_allowed_stage', 'max_hard_open_sessions_per_7_days']
      and limit_rows - array['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision',
                             'highest_allowed_stage', 'max_hard_open_sessions_per_7_days'] = '{}'::jsonb
      and not coalesce(limit_rows @? 'strict $.* ? (@.type() != "string" || !(@ like_regex "^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|not_set|not_read)$"))', true)))),
  constraint pilot_improvement_drafts_deidentified_check check (deidentified_at is null or (
    athlete_id ~ '^anon_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and request_key is null and gap_id is null and decision_id is null))
);

-- On a re-run, the same rule for the table this file makes.
lock table pilot.improvement_drafts in access exclusive mode nowait;

create unique index if not exists pilot_improvement_drafts_one_outcome
  on pilot.improvement_drafts(organization_id, draft_id) where row_kind = 'outcome';
create unique index if not exists pilot_improvement_drafts_one_per_request_key
  on pilot.improvement_drafts(organization_id, request_key) where request_key is not null;
-- Also what the self-key's checks use: one athlete's rows are few.
create index if not exists idx_improvement_drafts_athlete on pilot.improvement_drafts(organization_id, athlete_id);
-- What each set-null key reads when its maker, gap or decision goes.
create index if not exists idx_improvement_drafts_maker
  on pilot.improvement_drafts(created_by_account_id) where created_by_account_id is not null;
create index if not exists idx_improvement_drafts_gap
  on pilot.improvement_drafts(gap_id, organization_id, athlete_id) where gap_id is not null;
create index if not exists idx_improvement_drafts_decision
  on pilot.improvement_drafts(organization_id, decision_id) where decision_id is not null;

create or replace function pilot.improvement_drafts_guard() returns trigger language plpgsql
as $improvement_drafts_guard$
begin
  if tg_op = 'DELETE' then
    -- Only as a consequence: the trigger on pilot.athletes, or a gym's cascade.
    if pg_trigger_depth() = 1 then
      raise exception 'IMPROVEMENT_DRAFT_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_improvement_drafts_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- (1) A key's own set-null (depth > 1): the maker, the gap or the decision going, nothing else moving.
    if pg_trigger_depth() > 1
       and (new.created_by_account_id is null or new.created_by_account_id = old.created_by_account_id)
       and (new.gap_id is null or new.gap_id = old.gap_id)
       and (new.decision_id is null or new.decision_id = old.decision_id)
       and to_jsonb(new) - array['created_by_account_id', 'gap_id', 'decision_id']
         = to_jsonb(old) - array['created_by_account_id', 'gap_id', 'decision_id'] then
      return new;
    end if;
    -- (2) Once, the purge's de-identification of a DELETED athlete's rows (pilot-cleanup-deleted-data.mjs),
    -- before it deletes the athlete: a token, the limit rows, the request key, the gap and the decision gone, and
    -- the time cut to the day, as the purge does for chat rows: an outcome's time is its decision's audit row's.
    if old.deidentified_at is null and new.deidentified_at is not null
       and new.limit_rows is null and new.request_key is null and new.gap_id is null and new.decision_id is null
       and new.created_at = date_trunc('day', old.created_at)
       and new.athlete_id ~ '^anon_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and not exists (
         select 1 from pilot.athletes a
          where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id and a.deleted_at is null)
       and to_jsonb(new) - array['athlete_id', 'limit_rows', 'request_key', 'gap_id', 'decision_id', 'deidentified_at', 'created_at']
         = to_jsonb(old) - array['athlete_id', 'limit_rows', 'request_key', 'gap_id', 'decision_id', 'deidentified_at', 'created_at'] then
      return new;
    end if;
    raise exception 'IMPROVEMENT_DRAFT_IS_NOT_CHANGED'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_append_only';
  end if;
  -- INSERT: made now, for a live athlete of this gym (so never born de-identified: that needs a token), by
  -- its active staff. The lock is held until this commits, so a delete of the athlete waits, then takes it.
  new.created_at := now();
  perform 1 from pilot.athletes a
    where a.organization_id = new.organization_id and a.athlete_id = new.athlete_id and a.deleted_at is null
      for key share;
  if not found then
    raise exception 'IMPROVEMENT_DRAFT_ATHLETE_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_live_athlete';
  end if;
  -- The roles of the SHADOW recommendation routes (shadowRoleSets.ts DECISION_LOOP_ROLES).
  if not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts acc on acc.account_id = om.account_id
     where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and acc.active_flag and acc.deleted_at is null
  ) then
    raise exception 'IMPROVEMENT_DRAFT_MAKER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_maker_of_this_gym';
  end if;
  if new.row_kind = 'asked' then
    new.draft_id := coalesce(new.draft_id, new.row_id);
    new.asked_on := pilot.improvement_drafts_gym_day(new.created_at);
    new.target_chosen_on := new.asked_on;
    if new.harder_lineage is not null and not exists (
      select 1 from pilot.drill_library d
        join pilot.drill_scale_levels s on s.organization_id = d.organization_id and s.drill_id = d.drill_id
       where d.organization_id = new.organization_id and d.lineage_id = new.harder_lineage
         and d.version = new.harder_version and s.scale_level = new.harder_level
    ) then
      raise exception 'IMPROVEMENT_DRAFT_OPTION_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_improvement_drafts_option_of_this_gym';
    end if;
    return new;
  end if;
  new.decided_on := pilot.improvement_drafts_gym_day(new.created_at);
  -- A first row of this athlete: never a de-identified one, whose athlete is a token no live row has.
  perform 1 from pilot.improvement_drafts f
   where f.organization_id = new.organization_id and f.row_id = new.draft_id and f.athlete_id = new.athlete_id
     and f.row_kind = 'asked';
  if not found then
    raise exception 'IMPROVEMENT_DRAFT_LATER_ROW_NAMES_A_DRAFT'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_later_row';
  end if;
  -- A drill version of this gym's library at a level it has (slice 9's rule, 8225826256), or a template version.
  if (new.option_kind = 'drill' and not exists (
        select 1 from pilot.drill_library d
          join pilot.drill_scale_levels s on s.organization_id = d.organization_id and s.drill_id = d.drill_id
         where d.organization_id = new.organization_id and d.lineage_id = new.option_lineage
           and d.version = new.option_version and s.scale_level = new.option_demand_level))
     or (new.option_kind = 'workout' and not exists (
        select 1 from pilot.workout_templates t
         where t.organization_id = new.organization_id and t.lineage_id = new.option_lineage
           and t.version = new.option_version)) then
    raise exception 'IMPROVEMENT_DRAFT_OPTION_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_option_of_this_gym';
  end if;
  -- An acceptance names its decision when written; the key may empty it later.
  if new.outcome = 'accepted' and new.decision_id is null then
    raise exception 'IMPROVEMENT_DRAFT_ACCEPTANCE_NAMES_ITS_DECISION'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_acceptance_decision';
  end if;
  if new.decision_id is not null and not exists (
    select 1 from pilot.shadow_decisions sd
     where sd.organization_id = new.organization_id and sd.decision_id = new.decision_id
       and sd.athlete_id = new.athlete_id
  ) then
    raise exception 'IMPROVEMENT_DRAFT_DECISION_OF_THIS_ATHLETE'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_decision_of_this_athlete';
  end if;
  return new;
end;
$improvement_drafts_guard$;

create or replace trigger trg_improvement_drafts_guard
  before insert or update or delete on pilot.improvement_drafts
  for each row execute function pilot.improvement_drafts_guard();

-- A draft still naming the athlete goes with the athlete row; the purge de-identifies first.
create or replace function pilot.improvement_drafts_follow_athlete() returns trigger language plpgsql
as $improvement_drafts_follow_athlete$
begin
  -- Any other level could miss a draft made since the transaction began, leaving it naming no athlete row.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'IMPROVEMENT_DRAFT_ATHLETE_DELETE_NEEDS_READ_COMMITTED'
      using errcode = '23514', constraint = 'pilot_improvement_drafts_follow_read_committed';
  end if;
  delete from pilot.improvement_drafts
   where organization_id = old.organization_id and athlete_id = old.athlete_id;
  return old;
end;
$improvement_drafts_follow_athlete$;

-- Replaced, not dropped: a drop would lock out the roster's readers.
create or replace trigger pilot_improvement_drafts_follow_athlete
  before delete on pilot.athletes
  for each row execute function pilot.improvement_drafts_follow_athlete();

comment on table pilot.improvement_drafts is
  'Lists of options a coach asked for (ALGO-IMPROVE slice 12): a first row and at most one outcome; staff only. It '
  'refuses the known name and word keys, limit row ids under their known keys and any text with a space in it. The '
  'full list is this gym''s drill library: an accepted drill is a drill_library version at a level it has. A drill '
  'the gym made by hand is hand-picked work, like a workout from the full template list, never an acceptance (slices '
  '13 and 15). The purge gives the athlete a token, empties limit_rows, request_key, gap_id and decision_id, and '
  'cuts created_at to the day.';
