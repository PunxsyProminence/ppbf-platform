-- Athlete nutrition targets, meal plans and sleep targets (lane NUTRI-2, N2-1).
--
-- Source: docs/current/NUTRI2_PLAN.md sections 2.1, 2.4 and 4.1 (migration M1); the owner's "B" ruling of 2026-12-19 (OD-2026-12-19-001,
-- docs/current/OWNER_DECISIONS.md) builds targets into the app for the nutrition and recovery log. App Overwatch: GO for NUTRI-2.
--
-- WHAT THIS ADDS. Three new tables, each one athlete's COACH-SET value in one gym, append-only with history kept:
--
--   pilot.athlete_nutrition_targets  one target per kind: energy (kcal a day), protein, carbohydrate and fat (g per kg a day),
--                                    fluid (ml a day), as a value_min and value_max (either may be null; both null = cleared),
--                                    how it was set (coach_entered, or equation_helper: the coach used the helper and
--                                    only the resulting number is stored), a source_key naming where the number's basis
--                                    comes from, and the coach's reason.
--   pilot.athlete_meal_plans         a coach's meal plan as text for a date range. No AI drafting (OD-2026-12-16-005). plan_text null
--                                    = the plan was withdrawn (cleared). The plan in force is the NEWEST row (plan_seq); its dates say
--                                    when it applies and are shown with it: nothing here picks a plan by whether its range holds today.
--   pilot.athlete_sleep_targets      a sleep target as min_hours and max_hours (both null = cleared), with its source and reason.
--
-- THE ROW IN FORCE is the newest by an identity column (target_seq, plan_seq: the limit_seq pattern of
-- pilot.athlete_minor_limits), never by a timestamp, so two rows written in the same instant still have one order.
-- Nothing is updated or deleted; a change or a clear is a new row.
--
-- BOUNDS are typing-slip bounds only (the body-mass precedent), PROPOSED, not policy: a coach who types 500000 kcal or
-- 90 hours of sleep is refused; nothing here says what a good target is. Energy and fluid up to 20000, the g-per-kg kinds up to 50,
-- sleep hours between 0 and 24.
--
-- TENANCY AND DELETION. (organization_id, athlete_id) -> pilot.athletes, on delete cascade: the rows go with the athlete at the
-- retention purge and cannot name another gym's athlete (OD-2026-10-06-023 ruling 5: body-mass and medical class).
--
-- WHAT THIS DOES NOT DO. No app code reads or writes these tables: the module and routes are plan PRs N2-6a and N2-11, after this is
-- applied in production (a guard test fails any source file that names a table). Nothing already stored is touched; the NUTRI-1
-- tables are not altered. Who may set a target (a coach or the organization admin) is the module's rule, not this file's.
--
-- GOING BACK. Additive: a go-back is a code revert and the tables stay. Dropping them would be a later, separate migration.
--
-- Idempotent: create table if not exists, if-not-exists indexes, catalog-guarded constraints, no drop and no alter of an existing value.
-- No begin;/commit; here on purpose (the runner is apps/web/scripts/pilot-apply-athlete-nutrition-targets-migration.mjs).

create table if not exists pilot.athlete_nutrition_targets (
  organization_id text not null,
  target_id text not null,
  athlete_id text not null,
  kind text not null,
  value_min numeric(9,3) null,
  value_max numeric(9,3) null,
  method text not null,
  source_key text not null,
  reason text null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  target_seq bigint generated always as identity
);

create table if not exists pilot.athlete_meal_plans (
  organization_id text not null,
  plan_id text not null,
  athlete_id text not null,
  plan_text text null,
  starts_on date not null,
  ends_on date null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  plan_seq bigint generated always as identity
);

create table if not exists pilot.athlete_sleep_targets (
  organization_id text not null,
  target_id text not null,
  athlete_id text not null,
  min_hours numeric(3,1) null,
  max_hours numeric(3,1) null,
  source_key text not null,
  reason text null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  target_seq bigint generated always as identity
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_pk'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_pk
      primary key (organization_id, target_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_kind_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_kind_check
      check (kind in ('energy_kcal_day', 'protein_g_kg_day', 'carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_method_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_method_check
      check (method in ('coach_entered', 'equation_helper'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_source_key_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_source_key_check
      check (char_length(btrim(source_key)) >= 1 and char_length(source_key) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_reason_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_reason_check
      check (reason is null or char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_values_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_values_check
      check (
        (value_min is null or (value_min >= 0 and value_min <= case when kind in ('energy_kcal_day', 'fluid_ml_day') then 20000 else 50 end))
        and (value_max is null or (value_max >= 0 and value_max <= case when kind in ('energy_kcal_day', 'fluid_ml_day') then 20000 else 50 end))
        and (value_min is null or value_max is null or value_min <= value_max)
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_nutrition_targets_role_check'
      and conrelid = to_regclass('pilot.athlete_nutrition_targets')
  ) then
    alter table pilot.athlete_nutrition_targets
      add constraint pilot_athlete_nutrition_targets_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_meal_plans_pk'
      and conrelid = to_regclass('pilot.athlete_meal_plans')
  ) then
    alter table pilot.athlete_meal_plans
      add constraint pilot_athlete_meal_plans_pk
      primary key (organization_id, plan_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_meal_plans_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_meal_plans')
  ) then
    alter table pilot.athlete_meal_plans
      add constraint pilot_athlete_meal_plans_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_meal_plans_text_check'
      and conrelid = to_regclass('pilot.athlete_meal_plans')
  ) then
    alter table pilot.athlete_meal_plans
      add constraint pilot_athlete_meal_plans_text_check
      check (plan_text is null or (char_length(btrim(plan_text)) >= 1 and char_length(plan_text) <= 4000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_meal_plans_dates_check'
      and conrelid = to_regclass('pilot.athlete_meal_plans')
  ) then
    alter table pilot.athlete_meal_plans
      add constraint pilot_athlete_meal_plans_dates_check
      check (ends_on is null or ends_on >= starts_on);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_meal_plans_role_check'
      and conrelid = to_regclass('pilot.athlete_meal_plans')
  ) then
    alter table pilot.athlete_meal_plans
      add constraint pilot_athlete_meal_plans_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_pk'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_pk
      primary key (organization_id, target_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_hours_check'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_hours_check
      check (
        (min_hours is null and max_hours is null)
        or (min_hours is not null and max_hours is not null and min_hours >= 0 and max_hours <= 24 and min_hours <= max_hours)
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_source_key_check'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_source_key_check
      check (char_length(btrim(source_key)) >= 1 and char_length(source_key) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_reason_check'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_reason_check
      check (reason is null or char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_sleep_targets_role_check'
      and conrelid = to_regclass('pilot.athlete_sleep_targets')
  ) then
    alter table pilot.athlete_sleep_targets
      add constraint pilot_athlete_sleep_targets_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;
end
$$;

-- The row in force for each kind (newest first), and the athlete cascade's own lookup.
create index if not exists idx_athlete_nutrition_targets_athlete_kind_seq
  on pilot.athlete_nutrition_targets (organization_id, athlete_id, kind, target_seq desc);

-- A coach's plans for one athlete, newest first, and the athlete cascade's own lookup.
create index if not exists idx_athlete_meal_plans_athlete_seq
  on pilot.athlete_meal_plans (organization_id, athlete_id, plan_seq desc);

-- The sleep target in force (newest first), and the athlete cascade's own lookup.
create index if not exists idx_athlete_sleep_targets_athlete_seq
  on pilot.athlete_sleep_targets (organization_id, athlete_id, target_seq desc);

comment on table pilot.athlete_nutrition_targets is
  'A coach-set nutrition target for one athlete and kind, append-only; the newest row per kind (target_seq) is in force; both values null clears it (NUTRI-2 N2-1, OD-2026-12-19-001).';

comment on table pilot.athlete_meal_plans is
  'A coach-written meal plan for one athlete and a date range, as text, append-only; the newest row (plan_seq) is the plan in force and its dates are shown with it; plan_text null withdraws the plan (NUTRI-2 N2-1). No AI drafting.';

comment on table pilot.athlete_sleep_targets is
  'A coach-set sleep target for one athlete as hours a night (min and max), append-only; the newest row (target_seq) is in force; both null clears it (NUTRI-2 N2-1).';
