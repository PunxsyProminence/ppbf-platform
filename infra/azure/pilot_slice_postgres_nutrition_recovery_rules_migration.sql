-- Nutrition and recovery rule settings: the gym's defaults and each athlete's overrides (lane NUTRI-2, N2-2a).
--
-- Source: docs/current/NUTRI2_PLAN.md sections 2.2, 2.3, 4.1 (migration M2) and 4.3; the owner's "B" ruling of 2026-12-19
-- (OD-2026-12-19-001): bands, alerts and readiness and hold inputs are built into the app, set by coaches. App Overwatch: GO for N2-2.
--
-- WHAT THIS ADDS. Two new tables of COACH-SET rule settings, one row per setting, append-only with history kept:
--
--   pilot.nutrition_recovery_gym_rule_settings      a gym's default for one rule: organization_id, rule_key, enabled, a threshold
--                                                   (null when the rule has none), min_days (null when not used), drafts_hold
--                                                   (the rule may offer to DRAFT a training hold; the app never places one itself),
--                                                   a source_key naming where the band comes from, the coach's reason, who and when.
--   pilot.nutrition_recovery_athlete_rule_settings  the same columns plus athlete_id: one athlete's override of the gym default.
--
-- TWO TABLES, ON PURPOSE (lane B's note on the plan): a gym's setting has no athlete, and one table with a null athlete_id could
-- not carry the composite key to pilot.athletes or a key that is unique per athlete. So no key or index here runs over a null.
-- An athlete's row in force for a rule wins over the gym's row in force for it; that is the module's rule (N2-6b), not this file's.
-- AN ATHLETE'S OVERRIDE CAN BE REMOVED (lane B): a row whose enabled, threshold, min_days and drafts_hold are ALL null means "no override: follow
-- the gym's setting". Without it the only way back would be to copy the gym's values into an athlete row, which then stops following later gym changes.
-- (The gym table's enabled and drafts_hold stay required: a gym default is always a real setting.)
--
-- THE ROW IN FORCE for a (gym or athlete) and rule_key is the newest by the identity column setting_seq (the limit_seq pattern of
-- pilot.athlete_minor_limits), never a timestamp: two rows written in one instant still have one order. Nothing is updated or
-- deleted; changing a setting, or switching a rule off, is a new row.
--
-- rule_key is checked for SHAPE only (lower-case words and underscores), not against a list: the keys are the rules module's
-- (docs/current/NUTRI2_PLAN.md 4.3, PROPOSED) and a new rule must not need a migration. threshold and min_days carry typing-slip
-- bounds only (0 to 100000; 1 to 60 days), PROPOSED, not policy.
--
-- TENANCY AND DELETION. A gym setting keys to pilot.organizations; an athlete setting keys (organization_id, athlete_id) to
-- pilot.athletes. Both ON DELETE CASCADE.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes these tables: the module and routes are plan PR N2-6b, after this is applied in
-- production (a guard test fails any source file that names a table). Nothing already stored is touched. Who may set a rule (a coach
-- or the organization admin) is the module's rule.
--
-- GOING BACK. Additive: a go-back is a code revert and the tables stay.
--
-- Idempotent: create table if not exists, if-not-exists indexes, catalog-guarded constraints, no drop and no alter of an existing value.
-- No begin;/commit; here on purpose (the runner is apps/web/scripts/pilot-apply-nutrition-recovery-rules-migration.mjs).

create table if not exists pilot.nutrition_recovery_gym_rule_settings (
  organization_id text not null,
  setting_id text not null,
  rule_key text not null,
  enabled boolean not null,
  threshold numeric(9,3) null,
  min_days integer null,
  drafts_hold boolean not null,
  source_key text not null,
  reason text null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  setting_seq bigint generated always as identity
);

create table if not exists pilot.nutrition_recovery_athlete_rule_settings (
  organization_id text not null,
  setting_id text not null,
  athlete_id text not null,
  rule_key text not null,
  enabled boolean null,
  threshold numeric(9,3) null,
  min_days integer null,
  drafts_hold boolean null,
  source_key text not null,
  reason text null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  setting_seq bigint generated always as identity
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_pk'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_pk
      primary key (organization_id, setting_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_org_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_org_fk
      foreign key (organization_id)
      references pilot.organizations (organization_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_rule_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_rule_key_check
      check (rule_key ~ '^[a-z][a-z0-9_]{2,59}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_threshold_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_threshold_check
      check (threshold is null or (threshold >= 0 and threshold <= 100000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_min_days_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_min_days_check
      check (min_days is null or (min_days >= 1 and min_days <= 60));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_source_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_source_key_check
      check (char_length(btrim(source_key)) >= 1 and char_length(source_key) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_reason_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_reason_check
      check (reason is null or char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_gym_rule_settings_role_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_gym_rule_settings
      add constraint pilot_nutrition_recovery_gym_rule_settings_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_pk'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_pk
      primary key (organization_id, setting_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_org_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_org_fk
      foreign key (organization_id)
      references pilot.organizations (organization_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_athlete_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_rule_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_rule_key_check
      check (rule_key ~ '^[a-z][a-z0-9_]{2,59}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_threshold_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_threshold_check
      check (threshold is null or (threshold >= 0 and threshold <= 100000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_min_days_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_min_days_check
      check (min_days is null or (min_days >= 1 and min_days <= 60));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_source_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_source_key_check
      check (char_length(btrim(source_key)) >= 1 and char_length(source_key) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_reason_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_reason_check
      check (reason is null or char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_role_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_athlete_rule_settings_inherit_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings')
  ) then
    alter table pilot.nutrition_recovery_athlete_rule_settings
      add constraint pilot_nutrition_recovery_athlete_rule_settings_inherit_check
      check (
        (enabled is null and threshold is null and min_days is null and drafts_hold is null)
        or (enabled is not null and drafts_hold is not null)
      );
  end if;
end
$$;

-- The row in force for each rule (newest first).
create index if not exists idx_nutrition_recovery_gym_rule_settings_seq
  on pilot.nutrition_recovery_gym_rule_settings (organization_id, rule_key, setting_seq desc);

-- The row in force for each athlete and rule (newest first), and the athlete cascade's own lookup.
create index if not exists idx_nutrition_recovery_athlete_rule_settings_seq
  on pilot.nutrition_recovery_athlete_rule_settings (organization_id, athlete_id, rule_key, setting_seq desc);

comment on table pilot.nutrition_recovery_gym_rule_settings is
  'A gym''s default for one nutrition and recovery rule, append-only; the newest row per rule (setting_seq) is in force (NUTRI-2 N2-2a).';

comment on table pilot.nutrition_recovery_athlete_rule_settings is
  'One athlete''s override of a nutrition and recovery rule, append-only; the newest row per athlete and rule (setting_seq) is in force and wins over the gym''s; a row whose enabled, threshold, min_days and drafts_hold are all null removes the override, so the athlete follows the gym''s setting again (NUTRI-2 N2-2a).';
