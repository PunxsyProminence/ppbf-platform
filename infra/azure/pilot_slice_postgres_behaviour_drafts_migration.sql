-- ALGO-POSE-SLICE-2 (issue #3005 comment 8111693134, GO 8112342087;
-- docs/current/SHADOW_POSE_LINK_DESIGN.md section 5.3): storage for pose DRAFTS.
--
-- A draft lists the chances in one clip, for one athlete and one behaviour, with
-- the pose model's reading of each. It counts for nothing: no tier reads it. A
-- coach's tap on a chance is that coach's own report in
-- pilot.behaviour_observations, which names the draft and the chance. No body
-- points are stored (DC-4). Nothing writes a draft yet (slices 3a to 4); consent,
-- the four locks, the video's hash and the role list are theirs to check.
--
-- Synthetic clips only: opening real film (slice 10) needs its own migration.
--
-- NO FOREIGN KEY on three columns, on purpose: athlete_id (the purge's anon_
-- token satisfies none); video_session_id (the purge deletes videos before it
-- reaches drafts); behaviour_observations.draft_id (outside the purge, an
-- athlete's drafts go before their reports, and a key would refuse the delete).
--
-- LOCKS, taken before anything else and none waited for: writes to organizations, accounts,
-- athletes and behaviour_keys (keys and a trigger), and everything on
-- behaviour_observations (two nullable columns, no rewrite). If one is busy this
-- fails at once with nothing applied, and the runner tries again; waiting for one
-- while holding another would block sign-ins or deadlock with an athlete's delete.
-- DEPENDS ON pilot.behaviour_observations (learning-loop). Idempotent. No
-- begin;/commit;: scripts/pilot-apply-behaviour-drafts-migration.mjs opens the
-- transaction and checks the result. The tables' names start with
-- behaviour_observations, so the public-surface denylist (privacyTiers.ts) covers them.

do $behaviour_drafts_prerequisite$
begin
  if to_regclass('pilot.behaviour_observations') is null then
    raise exception 'BEHAVIOUR_DRAFTS_NOT_READY: pilot.behaviour_observations does not exist -- apply the learning-loop migration first';
  end if;
end
$behaviour_drafts_prerequisite$;

lock table pilot.organizations, pilot.accounts, pilot.athletes, pilot.behaviour_keys in share row exclusive mode nowait;
lock table pilot.behaviour_observations in access exclusive mode nowait;

create table if not exists pilot.behaviour_observations_drafts (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  draft_id uuid not null default gen_random_uuid(),
  athlete_id text not null,
  behaviour_key text not null,
  -- This and the two hashes of the clip and the run file are null only once
  -- de-identified: other records tie them to the athlete.
  video_session_id text null,
  clip_sha256 text null,
  -- The rule's own id, whose last part is its version (poseDrafts/rules.ts).
  rule text not null,
  model_name text not null,
  model_sha256 text not null,
  model_precision text not null,
  model_runtime text not null,
  crop_from text not null,
  -- The chances changed on purpose for a test; empty when none were.
  altered integer[] not null,
  ontology_version text not null,
  run_file_sha256 text null,
  chances_from text not null,
  synthetic boolean not null,
  -- The gym's calendar day the clip was filmed.
  filmed_on date not null,
  -- In the reports' own form: a tap copies both unchanged.
  task_context_key text not null,
  task_constraint text not null,
  created_by_account_id text null references pilot.accounts(account_id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz null,
  stopped_at timestamptz null,
  withdrawn_at timestamptz null,
  deidentified_at timestamptz null,
  constraint pilot_behaviour_drafts_pkey primary key (organization_id, draft_id),
  constraint pilot_behaviour_drafts_key_fk foreign key (organization_id, behaviour_key)
    references pilot.behaviour_keys(organization_id, behaviour_key),
  constraint pilot_behaviour_drafts_source_check
    check (deidentified_at is not null
           or (video_session_id is not null and clip_sha256 is not null and run_file_sha256 is not null)),
  constraint pilot_behaviour_drafts_hashes_check
    check (clip_sha256 ~ '^[0-9a-f]{64}$' and model_sha256 ~ '^[0-9a-f]{64}$' and run_file_sha256 ~ '^[0-9a-f]{64}$'),
  constraint pilot_behaviour_drafts_rule_check check (rule ~ '^[a-z][a-z0-9-]{0,78}-[1-9][0-9]{0,3}$'),
  constraint pilot_behaviour_drafts_model_check
    check (length(btrim(model_name)) between 1 and 200 and length(btrim(model_runtime)) between 1 and 200
           and model_precision in ('fp32', 'fp16')),
  constraint pilot_behaviour_drafts_crop_check check (crop_from in ('truth', 'detector')),
  constraint pilot_behaviour_drafts_altered_check
    check (array_position(altered, null) is null and 1 <= all (altered)),
  constraint pilot_behaviour_drafts_ontology_check check (ontology_version ~ '^boxing-ontology-[0-9]+\.[0-9]+$'),
  constraint pilot_behaviour_drafts_synthetic_only_check check (synthetic = true and chances_from = 'generator'),
  -- For a context, the writer's ATTEMPT_CONTEXTS (behaviourObservations.ts); the guard checks a drill or block.
  constraint pilot_behaviour_drafts_context_check
    check (task_context_key ~ '^(drill|block):[^[:space:]]{1,200}$'
           or task_context_key in (
             'context:session', 'context:drill_assignment', 'context:assessment', 'context:film_study',
             'context:open_floor', 'context:technical_sparring', 'context:sparring_games',
             'context:sparring_drills', 'context:open_sparring')),
  constraint pilot_behaviour_drafts_constraint_check
    check (task_constraint in ('controlled', 'constrained_live', 'live')),
  constraint pilot_behaviour_drafts_deidentified_check
    check (deidentified_at is null or athlete_id ~ '^anon_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);

-- On a re-run, the same rule for the two tables this file makes.
lock table pilot.behaviour_observations_drafts in access exclusive mode nowait;

-- A second draft of one clip would count the same punches twice.
create unique index if not exists idx_behaviour_drafts_one_per_clip
  on pilot.behaviour_observations_drafts(organization_id, athlete_id, behaviour_key, clip_sha256)
  where withdrawn_at is null;

create table if not exists pilot.behaviour_observations_draft_chances (
  organization_id text not null,
  draft_id uuid not null,
  chance integer not null,
  start_ms integer not null,
  middle_ms integer not null,
  end_ms integer not null,
  reading text not null,
  constraint pilot_behaviour_draft_chances_pkey primary key (organization_id, draft_id, chance),
  constraint pilot_behaviour_draft_chances_draft_fk foreign key (organization_id, draft_id)
    references pilot.behaviour_observations_drafts(organization_id, draft_id) on delete cascade,
  constraint pilot_behaviour_draft_chances_chance_check check (chance >= 1),
  constraint pilot_behaviour_draft_chances_times_check
    check (start_ms >= 0 and middle_ms >= start_ms and end_ms >= middle_ms),
  constraint pilot_behaviour_draft_chances_reading_check check (reading in ('shown', 'not_shown', 'cannot_tell'))
);

lock table pilot.behaviour_observations_draft_chances in access exclusive mode nowait;

-- Both null on a report made without a draft, both set on one made from a draft. No back-fill.
alter table pilot.behaviour_observations add column if not exists draft_id uuid null;
alter table pilot.behaviour_observations add column if not exists draft_chance integer null;

do $behaviour_drafts_report_check$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = to_regclass('pilot.behaviour_observations')
       and conname = 'pilot_behaviour_observations_draft_pair_check'
  ) then
    alter table pilot.behaviour_observations
      add constraint pilot_behaviour_observations_draft_pair_check
      check ((draft_id is null) = (draft_chance is null));
  end if;
end
$behaviour_drafts_report_check$;

create index if not exists idx_behaviour_observations_draft
  on pilot.behaviour_observations(organization_id, draft_id) where draft_id is not null;

create or replace function pilot.behaviour_observations_drafts_guard()
returns trigger
language plpgsql
as $behaviour_drafts_guard$
begin
  if tg_op = 'DELETE' then
    -- Only as a consequence: the athlete follow trigger or a gym cascade.
    if pg_trigger_depth() = 1 then
      raise exception 'BEHAVIOUR_DRAFT_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_behaviour_drafts_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    -- Five updates only; in each, nothing else moves. (1) The maker's account
    -- going: the foreign key's own set-null action, which runs this deeper than 1.
    if pg_trigger_depth() > 1 and new.created_by_account_id is null
       and to_jsonb(new) - 'created_by_account_id' = to_jsonb(old) - 'created_by_account_id' then
      return new;
    end if;
    -- (2) to (4) happen once each, at the database's time when the row is taken,
    -- and never to a closed or withdrawn draft.
    if old.closed_at is null and old.withdrawn_at is null then
      -- (2) Closing. A stopped draft can still be closed.
      if new.closed_at is not null and to_jsonb(new) - 'closed_at' = to_jsonb(old) - 'closed_at' then
        new.closed_at := greatest(clock_timestamp(), old.created_at);
        return new;
      end if;
      -- (3) Stopping.
      if old.stopped_at is null and new.stopped_at is not null
         and to_jsonb(new) - 'stopped_at' = to_jsonb(old) - 'stopped_at' then
        new.stopped_at := greatest(clock_timestamp(), old.created_at);
        return new;
      end if;
      -- (4) Withdrawing, which frees the clip for another draft: only while no
      -- report names this one. A tap in flight holds the row, so this waits for it;
      -- only READ COMMITTED then sees that tap, so any other level is refused.
      if new.withdrawn_at is not null and to_jsonb(new) - 'withdrawn_at' = to_jsonb(old) - 'withdrawn_at' then
        if current_setting('transaction_isolation') <> 'read committed' then
          raise exception 'BEHAVIOUR_DRAFT_WITHDRAWAL_NEEDS_READ_COMMITTED'
            using errcode = '23514', constraint = 'pilot_behaviour_drafts_withdrawn_read_committed';
        end if;
        if exists (
          select 1 from pilot.behaviour_observations o
           where o.organization_id = old.organization_id and o.draft_id = old.draft_id
        ) then
          raise exception 'BEHAVIOUR_DRAFT_HAS_A_TAP'
            using errcode = '23514', constraint = 'pilot_behaviour_drafts_withdrawn_untapped';
        end if;
        new.withdrawn_at := greatest(clock_timestamp(), old.created_at);
        return new;
      end if;
    end if;
    -- (5) The purge's de-identification of a DELETED athlete's draft
    -- (scripts/pilot-cleanup-deleted-data.mjs), before it deletes the athlete:
    -- the athlete key becomes the purge's token, and the video id and both hashes go, once.
    if old.deidentified_at is null and new.deidentified_at is not null
       and new.video_session_id is null and new.clip_sha256 is null and new.run_file_sha256 is null
       and new.athlete_id ~ '^anon_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and not exists (
         select 1 from pilot.athletes a
          where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id
            and a.deleted_at is null)
       and to_jsonb(new) - array['athlete_id', 'video_session_id', 'clip_sha256', 'run_file_sha256', 'deidentified_at']
         = to_jsonb(old) - array['athlete_id', 'video_session_id', 'clip_sha256', 'run_file_sha256', 'deidentified_at'] then
      return new;
    end if;
    raise exception 'BEHAVIOUR_DRAFT_IS_NOT_CHANGED'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_append_only';
  end if;
  -- INSERT: an open draft, made now, for a live athlete of this gym, from that
  -- athlete's own Film Study video, by active staff, on an active behaviour name.
  new.created_at := now();
  if new.closed_at is not null or new.stopped_at is not null or new.withdrawn_at is not null then
    raise exception 'BEHAVIOUR_DRAFT_IS_BORN_OPEN'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_born_open';
  end if;
  -- Held until this commits, so a delete of the athlete waits and then takes the draft too.
  perform 1 from pilot.athletes a
    where a.organization_id = new.organization_id and a.athlete_id = new.athlete_id and a.deleted_at is null
      for key share;
  if not found or new.deidentified_at is not null or new.athlete_id like 'anon\_%' then
    raise exception 'BEHAVIOUR_DRAFT_ATHLETE_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_live_athlete';
  end if;
  -- A video with a take is teaching footage, never Film Study (videoDestination.ts).
  if not exists (
    select 1 from pilot.video_sessions v
     where v.organization_id = new.organization_id and v.video_session_id = new.video_session_id
       and v.athlete_id = new.athlete_id and v.capture_take_id is null
  ) then
    raise exception 'BEHAVIOUR_DRAFT_VIDEO_OF_THIS_ATHLETE'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_film_study_video';
  end if;
  if new.created_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts acc on acc.account_id = om.account_id
     where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and acc.active_flag and acc.deleted_at is null
  ) then
    raise exception 'BEHAVIOUR_DRAFT_MAKER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_maker_of_this_gym';
  end if;
  if not exists (
    select 1 from pilot.behaviour_keys k
     where k.organization_id = new.organization_id and k.behaviour_key = new.behaviour_key and k.status = 'active'
  ) then
    raise exception 'BEHAVIOUR_DRAFT_KEY_NOT_ACTIVE'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_active_key';
  end if;
  -- A drill is named by its lineage, as the reports name it.
  if (new.task_context_key like 'drill:%' and not exists (
        select 1 from pilot.drill_library d
         where d.organization_id = new.organization_id and 'drill:' || d.lineage_id = new.task_context_key))
     or (new.task_context_key like 'block:%' and not exists (
        select 1 from pilot.session_script_blocks b
         where b.organization_id = new.organization_id and 'block:' || b.block_id = new.task_context_key)) then
    raise exception 'BEHAVIOUR_DRAFT_CONTEXT_NOT_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_context_of_this_gym';
  end if;
  return new;
end;
$behaviour_drafts_guard$;

drop trigger if exists trg_behaviour_observations_drafts_guard on pilot.behaviour_observations_drafts;
create trigger trg_behaviour_observations_drafts_guard
  before insert or update or delete on pilot.behaviour_observations_drafts
  for each row execute function pilot.behaviour_observations_drafts_guard();

create or replace function pilot.behaviour_observations_draft_chances_guard()
returns trigger
language plpgsql
as $behaviour_draft_chances_guard$
begin
  if tg_op = 'DELETE' then
    -- Only with the draft, whose key cascades.
    if pg_trigger_depth() = 1 then
      raise exception 'BEHAVIOUR_DRAFT_CHANCE_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_behaviour_draft_chances_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'BEHAVIOUR_DRAFT_CHANCE_IS_NOT_CHANGED'
      using errcode = '23514', constraint = 'pilot_behaviour_draft_chances_append_only';
  end if;
  -- Written with the draft: its created_at is its transaction's now(), set above.
  if not exists (
    select 1 from pilot.behaviour_observations_drafts d
     where d.organization_id = new.organization_id and d.draft_id = new.draft_id and d.created_at = now()
  ) then
    raise exception 'BEHAVIOUR_DRAFT_CHANCES_COME_WITH_THE_DRAFT'
      using errcode = '23514', constraint = 'pilot_behaviour_draft_chances_with_draft';
  end if;
  return new;
end;
$behaviour_draft_chances_guard$;

drop trigger if exists trg_behaviour_observations_draft_chances_guard on pilot.behaviour_observations_draft_chances;
create trigger trg_behaviour_observations_draft_chances_guard
  before insert or update or delete on pilot.behaviour_observations_draft_chances
  for each row execute function pilot.behaviour_observations_draft_chances_guard();

-- A TAP on a draft's chance. A trigger of its own: the reports' guard is not
-- touched (it already refuses any later change to the two columns), and a report
-- with no draft passes straight through.
create or replace function pilot.behaviour_observations_draft_tap_guard()
returns trigger
language plpgsql
as $behaviour_draft_tap_guard$
declare
  draft pilot.behaviour_observations_drafts%rowtype;
begin
  if new.draft_id is null then
    return new;
  end if;
  -- Held for share until this report commits: a close, stop or withdrawal waits.
  select * into draft from pilot.behaviour_observations_drafts d
   where d.organization_id = new.organization_id and d.draft_id = new.draft_id
     for share;
  if not found
     or (draft.athlete_id, draft.behaviour_key, draft.task_context_key, draft.task_constraint)
        is distinct from (new.athlete_id, new.behaviour_key, new.task_context_key, new.task_constraint)
     or not exists (
       select 1 from pilot.behaviour_observations_draft_chances c
        where c.organization_id = new.organization_id and c.draft_id = new.draft_id and c.chance = new.draft_chance) then
    raise exception 'BEHAVIOUR_OBSERVATION_DRAFT_MISMATCH'
      using errcode = '23514', constraint = 'pilot_behaviour_observations_draft_chance';
  end if;
  if draft.closed_at is not null or draft.stopped_at is not null or draft.withdrawn_at is not null then
    raise exception 'BEHAVIOUR_OBSERVATION_DRAFT_NOT_OPEN'
      using errcode = '23514', constraint = 'pilot_behaviour_observations_draft_open';
  end if;
  -- The maker held the run file, so their reading is not blind (DC-7).
  if new.observer_account_id = draft.created_by_account_id then
    raise exception 'BEHAVIOUR_OBSERVATION_BY_THE_DRAFT_MAKER'
      using errcode = '23514', constraint = 'pilot_behaviour_observations_draft_not_maker';
  end if;
  return new;
end;
$behaviour_draft_tap_guard$;

drop trigger if exists trg_behaviour_observations_draft_tap_guard on pilot.behaviour_observations;
create trigger trg_behaviour_observations_draft_tap_guard
  before insert on pilot.behaviour_observations
  for each row execute function pilot.behaviour_observations_draft_tap_guard();

-- A draft still naming the athlete goes with the athlete row, as the reports and
-- windows do, and its chances with it; the purge de-identifies first.
create or replace function pilot.behaviour_observations_drafts_follow_athlete()
returns trigger
language plpgsql
as $behaviour_drafts_follow_athlete$
begin
  -- Any other level could miss a draft made since the delete's transaction began,
  -- and leave it naming the athlete with no row for the purge to find it by.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'BEHAVIOUR_DRAFT_ATHLETE_DELETE_NEEDS_READ_COMMITTED'
      using errcode = '23514', constraint = 'pilot_behaviour_drafts_follow_read_committed';
  end if;
  delete from pilot.behaviour_observations_drafts
   where organization_id = old.organization_id and athlete_id = old.athlete_id;
  return old;
end;
$behaviour_drafts_follow_athlete$;

-- Replaced, not dropped: a drop would lock out the roster's readers.
create or replace trigger pilot_behaviour_observations_drafts_follow_athlete
  before delete on pilot.athletes
  for each row execute function pilot.behaviour_observations_drafts_follow_athlete();
