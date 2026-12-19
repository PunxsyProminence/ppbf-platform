-- Nutrition and recovery alerts, what was done about them, and the rule-run log (lane NUTRI-2, N2-2b).
--
-- Source: docs/current/NUTRI2_PLAN.md sections 2.2, 2.3, 4.1 (migration M6) and 4.3; the owner's "B" ruling of 2026-12-19
-- (OD-2026-12-19-001): alerts and readiness and hold inputs are built into the app. App Overwatch: GO for N2-2.
--
-- WHAT THIS ADDS. Three new tables, all append-only:
--
--   pilot.nutrition_recovery_alerts         one alert per athlete, rule and window end (so at most one per gym day: a re-run does not raise it
--                                           twice): the rule_key, the observed value, the threshold it was outside, the unit, the window,
--                                           the source_key of the band, WHICH setting set the band (a gym setting or an athlete setting, by a
--                                           real key to the M2 tables, never both) and when it was raised. An alert states a fact (a value outside a band);
--                                           it never names a condition.
--   pilot.nutrition_recovery_alert_actions  what a coach did about an alert: acknowledged, overridden (a reason is REQUIRED) or hold_placed
--                                           (the id of the hold the coach placed through the existing hold path, required for exactly that action).
--                                           The app never places a hold itself. Newest by action_seq.
--   pilot.nutrition_recovery_rule_runs      the loud-failure log: one row per rules run for one athlete, with a status of ok or failed
--                                           (a failed run names an error class), so a screen can say "Alerts could not be checked".
--
-- RUNS AFTER nutrition-recovery-rules (N2-2a): the alerts' setting keys point at its two tables, so this slug is listed after it in the
-- workflow's order. Nothing is updated or deleted; a correction or a later action is a new row.
--
-- bounds are typing-slip bounds only, PROPOSED, not policy: values within plus or minus 999999999 (which also refuses NaN).
-- rule_key is checked for SHAPE only, as in the settings tables.
--
-- TENANCY AND DELETION. (organization_id, athlete_id) -> pilot.athletes ON DELETE CASCADE on alerts and rule runs; an action cascades with its alert.
-- The alerts' two setting keys are DEFERRABLE INITIALLY DEFERRED for the same reason (lane B): deleting an athlete cascades to that athlete's settings (N2-2a)
-- and to that athlete's alerts, and which cascade runs first depends on trigger order; a deferred check is made at commit, when both are gone, so
-- the purge does not depend on that order. (A cascade test that has an alert citing its own athlete's setting passes either way on PostgreSQL 18, so
-- this is a guard against an order that test cannot show, not a fix for an observed failure.)
-- An action's hold_id points at pilot.training_holds (organization_id, hold_id), DEFERRABLE INITIALLY DEFERRED: holds are never deleted except with
-- their athlete, and in that cascade the athlete's alerts, their actions and their holds all go in one transaction. A plain NO ACTION check fired
-- when the hold was deleted, before the cascade had removed the action, and made deleting an athlete (the retention purge) fail; a deferred check
-- is made at commit, when both are gone (found by this migration's own cascade test). That the hold is the SAME athlete's is the module's check
-- (N2-8b); the holds table keys on (organization_id, hold_id) only and is not changed here.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes these tables: the rules module and routes are plan PRs N2-8a and N2-8b, after this is
-- applied in production (a guard test fails any source file that names a table). Nothing already stored is touched. A parent reads none of these
-- tables here (a parent reads amount, plan and dose alerts only through the N2-13 reader, behind a switch that ships off).
--
-- GOING BACK. Additive: a go-back is a code revert and the tables stay.
--
-- Idempotent: create table if not exists, if-not-exists indexes, catalog-guarded constraints, no drop and no alter of an existing value.
-- No begin;/commit; here on purpose (the runner is apps/web/scripts/pilot-apply-nutrition-recovery-alerts-migration.mjs).

create table if not exists pilot.nutrition_recovery_alerts (
  organization_id text not null,
  alert_id text not null,
  athlete_id text not null,
  rule_key text not null,
  observed_value numeric(12,3) not null,
  threshold_value numeric(12,3) null,
  unit text not null,
  window_start date not null,
  window_end date not null,
  source_key text not null,
  gym_setting_id text null,
  athlete_setting_id text null,
  raised_at timestamptz not null
);

create table if not exists pilot.nutrition_recovery_alert_actions (
  organization_id text not null,
  action_id text not null,
  alert_id text not null,
  action text not null,
  reason text null,
  hold_id text null,
  acted_by_account_id text not null,
  acted_by_role text not null,
  acted_at timestamptz not null,
  action_seq bigint generated always as identity
);

create table if not exists pilot.nutrition_recovery_rule_runs (
  organization_id text not null,
  run_id text not null,
  athlete_id text not null,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  status text not null,
  error_class text null,
  run_seq bigint generated always as identity
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_pk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_pk
      primary key (organization_id, alert_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_athlete_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_gym_setting_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_gym_setting_fk
      foreign key (organization_id, gym_setting_id)
      references pilot.nutrition_recovery_gym_rule_settings (organization_id, setting_id)
      deferrable initially deferred;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_athlete_setting_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_athlete_setting_fk
      foreign key (organization_id, athlete_setting_id)
      references pilot.nutrition_recovery_athlete_rule_settings (organization_id, setting_id)
      deferrable initially deferred;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_rule_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_rule_key_check
      check (rule_key ~ '^[a-z][a-z0-9_]{2,59}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_values_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_values_check
      check (observed_value between -999999999 and 999999999 and (threshold_value is null or threshold_value between -999999999 and 999999999));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_unit_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_unit_check
      check (char_length(btrim(unit)) >= 1 and char_length(unit) <= 40);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_window_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_window_check
      check (window_end >= window_start);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_source_key_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_source_key_check
      check (char_length(btrim(source_key)) >= 1 and char_length(source_key) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alerts_one_setting_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alerts')
  ) then
    alter table pilot.nutrition_recovery_alerts
      add constraint pilot_nutrition_recovery_alerts_one_setting_check
      check (gym_setting_id is null or athlete_setting_id is null);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_pk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_pk
      primary key (organization_id, action_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_alert_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_alert_fk
      foreign key (organization_id, alert_id)
      references pilot.nutrition_recovery_alerts (organization_id, alert_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_hold_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_hold_fk
      foreign key (organization_id, hold_id)
      references pilot.training_holds (organization_id, hold_id)
      deferrable initially deferred;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_action_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_action_check
      check (action in ('acknowledged', 'overridden', 'hold_placed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_reason_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_reason_check
      check (reason is null or char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_override_reason_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_override_reason_check
      check (action <> 'overridden' or (reason is not null and char_length(btrim(reason)) >= 1));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_hold_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_hold_check
      check ((action = 'hold_placed') = (hold_id is not null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_alert_actions_role_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_alert_actions')
  ) then
    alter table pilot.nutrition_recovery_alert_actions
      add constraint pilot_nutrition_recovery_alert_actions_role_check
      check (acted_by_role in ('coach', 'organization_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_rule_runs_pk'
      and conrelid = to_regclass('pilot.nutrition_recovery_rule_runs')
  ) then
    alter table pilot.nutrition_recovery_rule_runs
      add constraint pilot_nutrition_recovery_rule_runs_pk
      primary key (organization_id, run_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_rule_runs_athlete_fk'
      and conrelid = to_regclass('pilot.nutrition_recovery_rule_runs')
  ) then
    alter table pilot.nutrition_recovery_rule_runs
      add constraint pilot_nutrition_recovery_rule_runs_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_rule_runs_status_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_rule_runs')
  ) then
    alter table pilot.nutrition_recovery_rule_runs
      add constraint pilot_nutrition_recovery_rule_runs_status_check
      check (status in ('ok', 'failed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_rule_runs_error_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_rule_runs')
  ) then
    alter table pilot.nutrition_recovery_rule_runs
      add constraint pilot_nutrition_recovery_rule_runs_error_check
      check ((status = 'ok' and error_class is null) or (status = 'failed' and error_class is not null and char_length(btrim(error_class)) >= 1 and char_length(error_class) <= 80));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_nutrition_recovery_rule_runs_time_check'
      and conrelid = to_regclass('pilot.nutrition_recovery_rule_runs')
  ) then
    alter table pilot.nutrition_recovery_rule_runs
      add constraint pilot_nutrition_recovery_rule_runs_time_check
      check (finished_at >= started_at);
  end if;
end
$$;

-- One alert per athlete, rule and window end: raising it again is idempotent.
create unique index if not exists idx_nutrition_recovery_alerts_athlete_rule_day
  on pilot.nutrition_recovery_alerts (organization_id, athlete_id, rule_key, window_end);

-- One athlete's alerts newest first, and the athlete cascade's own lookup.
create index if not exists idx_nutrition_recovery_alerts_athlete_raised
  on pilot.nutrition_recovery_alerts (organization_id, athlete_id, raised_at desc);

-- An alert's actions newest first, and the alert cascade's own lookup.
create index if not exists idx_nutrition_recovery_alert_actions_alert_seq
  on pilot.nutrition_recovery_alert_actions (organization_id, alert_id, action_seq desc);

-- An athlete's runs newest first (is the latest run a failure?), and the athlete cascade's own lookup.
create index if not exists idx_nutrition_recovery_rule_runs_athlete_seq
  on pilot.nutrition_recovery_rule_runs (organization_id, athlete_id, run_seq desc);

comment on table pilot.nutrition_recovery_alerts is
  'An alert the nutrition and recovery rules raised for one athlete: a value outside a band, with the band''s source and the setting that set it; at most one per athlete, rule and window end (NUTRI-2 N2-2b). Never names a condition.';

comment on table pilot.nutrition_recovery_alert_actions is
  'What a coach did about an alert: acknowledged, overridden (with a reason) or hold_placed (with the id of the hold the coach placed through the existing path), append-only (NUTRI-2 N2-2b). The app never places a hold itself.';

comment on table pilot.nutrition_recovery_rule_runs is
  'One run of the nutrition and recovery rules for one athlete, ok or failed with an error class: the loud-failure log, append-only (NUTRI-2 N2-2b). A failed run is shown as ''Alerts could not be checked''.';
