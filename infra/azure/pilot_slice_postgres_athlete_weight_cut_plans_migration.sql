-- Athlete weight-cut plans: a coach's plan for one athlete's weigh-in (lane NUTRI-2, N2-4, migration M5).
--
-- Source: docs/current/NUTRI2_PLAN.md sections 2.1, 4.1 (M5) and 5; the owner's "B" ruling of 2026-12-19 (OD-2026-12-19-001): weight-cut tactics are built into
-- the app, set by coaches. App Overwatch: GO for N2-4 (M5, no exception_id).
--
-- WHAT THIS ADDS. One new table, pilot.athlete_weight_cut_plans: a COACH-set plan for one athlete: the weigh-in date and time, the start date and weight,
-- the target weight, the weekly descent ceiling (percent of body mass a week), optionally an acute-loss term (a percent over a number of hours) and an
-- optional minimum weight with where it came from. Append-only, history kept.
--
-- THE CHAIN. A plan changes by a new row that points at the row it replaces (same athlete), and the original stays; a status of draft, active, ended or
-- cancelled is itself a row. At most one correction per row (a unique successor index). An athlete may have several plans over time, so there is no
-- one-per-athlete index; the newest row of a chain is the one in force, and plan_seq (identity) orders rows written in the same instant.
--
-- NO exception_id, NO YOUTH PATH. The youth exception tables (M7) and M5's exception_id column come only from N2-9b, after the owner answers Question 3. Until then
-- the writer (N2-9a) refuses every athlete under 18 or with no date of birth. This file adds nothing a minor's plan could use.
--
-- BOUNDS ARE TYPING-SLIP BOUNDS, PROPOSED, NOT POLICY (the body-mass precedent, athleteBodyMass.ts: 20 to 250 kg): weights 20 to 250 kg (numeric(5,1)), a weekly
-- ceiling above 0 and at most 10 percent, an acute loss above 0 and at most 20 percent over 1 to 168 hours, both or neither of the acute pair, and a minimum weight
-- with its source (1 to 120 characters) both or neither. The module decides what is a lot; whether the target is below a minimum is a rule (N2-8a), not a check here.
-- NaN is refused by the checks. A target above the start weight is storable (a regain plan); this file does not decide which plans are wanted.
--
-- DELETION. The athlete key is ON DELETE CASCADE; the self key is NO ACTION (as in 6a, 6b and M3/M4): a chain goes in the one cascade statement.
--
-- NO READER YET. Nothing reads or writes this table in this change; the module and routes are N2-9a. A guard test names every file that may mention it.
-- Additive: create table if not exists, catalog-guarded constraints, no drop, no begin or commit. The runner is pilot:apply-athlete-weight-cut-plans.

create table if not exists pilot.athlete_weight_cut_plans (
  organization_id text not null,
  plan_id text not null,
  athlete_id text not null,
  weigh_in_at timestamptz not null,
  start_on date not null,
  start_weight_kg numeric(5,1) not null,
  target_weight_kg numeric(5,1) not null,
  descent_ceiling_pct_week numeric(4,2) not null,
  acute_loss_pct numeric(4,2) null,
  acute_window_hours integer null,
  minimum_weight_kg numeric(5,1) null,
  minimum_weight_source text null,
  status text not null,
  supersedes_plan_id text null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  plan_seq bigint generated always as identity
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_pk'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_pk
      primary key (organization_id, plan_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_athlete_plan_key'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_athlete_plan_key
      unique (organization_id, athlete_id, plan_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_supersedes_fk'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_supersedes_fk
      foreign key (organization_id, athlete_id, supersedes_plan_id)
      references pilot.athlete_weight_cut_plans (organization_id, athlete_id, plan_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_not_self_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_not_self_check
      check (supersedes_plan_id is null or supersedes_plan_id <> plan_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_weights_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_weights_check
      check (start_weight_kg >= 20 and start_weight_kg <= 250 and target_weight_kg >= 20 and target_weight_kg <= 250);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_descent_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_descent_check
      check (descent_ceiling_pct_week > 0 and descent_ceiling_pct_week <= 10);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_acute_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_acute_check
      check ((acute_loss_pct is null) = (acute_window_hours is null) and (acute_loss_pct is null or (acute_loss_pct > 0 and acute_loss_pct <= 20 and acute_window_hours >= 1 and acute_window_hours <= 168)));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_minimum_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_minimum_check
      check ((minimum_weight_kg is null) = (minimum_weight_source is null) and (minimum_weight_kg is null or (minimum_weight_kg >= 20 and minimum_weight_kg <= 250 and char_length(btrim(minimum_weight_source)) >= 1 and char_length(minimum_weight_source) <= 120)));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_status_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_status_check
      check (status in ('draft', 'active', 'ended', 'cancelled'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_weight_cut_plans_role_check'
      and conrelid = to_regclass('pilot.athlete_weight_cut_plans')
  ) then
    alter table pilot.athlete_weight_cut_plans
      add constraint pilot_athlete_weight_cut_plans_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;
end
$$;

-- At most one correction per row.
create unique index if not exists idx_athlete_weight_cut_plans_successor
  on pilot.athlete_weight_cut_plans (organization_id, supersedes_plan_id)
  where supersedes_plan_id is not null;

-- An athlete's plan rows newest first, and the athlete cascade's own lookup.
create index if not exists idx_athlete_weight_cut_plans_athlete_seq
  on pilot.athlete_weight_cut_plans (organization_id, athlete_id, plan_seq desc);

comment on table pilot.athlete_weight_cut_plans is
  'A coach''s weight-cut plan for one athlete: weigh-in, start and target weight, weekly descent ceiling, optional acute-loss and minimum-weight terms (NUTRI-2 N2-4). A change is a new row that points at the one it replaces; the original stays. No exception_id and no youth path until the owner answers Question 3.';
