-- Athlete intake amounts: an athlete's own numbers for one gym day (lane NUTRI-2, N2-3, migration M3).
--
-- Source: docs/current/NUTRI2_PLAN.md section 4.1 (M3) and section 2.1; the owner's "B" ruling of 2026-12-19 (OD-2026-12-19-001): calories and macros are
-- built into the app. App Overwatch: GO for N2-3 (M3 + M4).
--
-- WHAT THIS ADDS. One new table, pilot.athlete_intake_amounts: what an athlete typed for one gym day, as numbers: energy in kcal, protein, carbohydrate and
-- fat in grams, fluid in millilitres. Each is optional (null = not reported). It sits BESIDE the NUTRI-1 intake words table (PR 6b) (the words of NUTRI-1 PR 6b), which is
-- not altered and keeps its own "no numeric column" test. A row is a typed fact: nothing here computes, scores or compares it.
--
-- THE CHAIN. The same shape as the NUTRI-1 intake words table (PR 6b): a correction is a new row for the same athlete and day that points at the one it replaces, and the
-- original stays. At most one correction per row (a unique successor index) and one root per athlete and day (a unique partial index), so a day has one
-- chain with one newest row. The self key carries (organization_id, athlete_id, logged_on) so a correction cannot name another athlete's or another day's row.
--
-- BOUNDS ARE TYPING-SLIP BOUNDS, PROPOSED, NOT POLICY (the body-mass precedent): energy 0 to 20000 kcal, protein, carbohydrate and fat 0 to 2000 g, fluid 0 to
-- 20000 ml. They catch an extra zero; a coach decides what is a lot. NaN is refused by the checks.
--
-- DELETION. The athlete key is ON DELETE CASCADE, so deleting an athlete removes the athlete's rows. The self key is NO ACTION, as in 6b: the whole chain
-- goes in the one cascade statement.
--
-- NO READER YET. Nothing reads or writes this table in this change; the module and routes are N2-7. A guard test names every file that may mention it.
-- Additive: create table if not exists, catalog-guarded constraints, no drop, no begin or commit. The runner is pilot:apply-athlete-intake-amounts.

create table if not exists pilot.athlete_intake_amounts (
  organization_id text not null,
  amount_id text not null,
  athlete_id text not null,
  logged_on date not null,
  energy_kcal integer null,
  protein_g numeric(6,1) null,
  carbohydrate_g numeric(6,1) null,
  fat_g numeric(6,1) null,
  fluid_ml integer null,
  supersedes_amount_id text null,
  created_by_account_id text not null,
  created_at timestamptz not null
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_pk'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_pk
      primary key (organization_id, amount_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_athlete_day_key'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_athlete_day_key
      unique (organization_id, athlete_id, logged_on, amount_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_supersedes_fk'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_supersedes_fk
      foreign key (organization_id, athlete_id, logged_on, supersedes_amount_id)
      references pilot.athlete_intake_amounts (organization_id, athlete_id, logged_on, amount_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_not_self_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_not_self_check
      check (supersedes_amount_id is null or supersedes_amount_id <> amount_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_energy_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_energy_check
      check (energy_kcal is null or (energy_kcal >= 0 and energy_kcal <= 20000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_protein_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_protein_check
      check (protein_g is null or (protein_g >= 0 and protein_g <= 2000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_carbohydrate_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_carbohydrate_check
      check (carbohydrate_g is null or (carbohydrate_g >= 0 and carbohydrate_g <= 2000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_fat_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_fat_check
      check (fat_g is null or (fat_g >= 0 and fat_g <= 2000));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_intake_amounts_fluid_check'
      and conrelid = to_regclass('pilot.athlete_intake_amounts')
  ) then
    alter table pilot.athlete_intake_amounts
      add constraint pilot_athlete_intake_amounts_fluid_check
      check (fluid_ml is null or (fluid_ml >= 0 and fluid_ml <= 20000));
  end if;
end
$$;

-- At most one correction per row.
create unique index if not exists idx_athlete_intake_amounts_successor
  on pilot.athlete_intake_amounts (organization_id, supersedes_amount_id)
  where supersedes_amount_id is not null;

-- One first row per athlete and day, so a day has one chain.
create unique index if not exists idx_athlete_intake_amounts_day_root
  on pilot.athlete_intake_amounts (organization_id, athlete_id, logged_on)
  where supersedes_amount_id is null;

-- An athlete's days, and the athlete cascade's own lookup.
create index if not exists idx_athlete_intake_amounts_athlete
  on pilot.athlete_intake_amounts (organization_id, athlete_id, logged_on);

comment on table pilot.athlete_intake_amounts is
  'An athlete''s own numbers for one gym day: energy, protein, carbohydrate, fat and fluid, each optional (NUTRI-2 N2-3). A correction is a new row for the same athlete and day that points at the one it replaces; the original stays. A typed fact: nothing here scores, compares or alerts.';
