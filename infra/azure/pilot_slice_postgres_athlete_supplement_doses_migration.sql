-- Athlete supplement doses: the amount an athlete typed, and the range a coach sets (lane NUTRI-2, N2-3, migration M4).
--
-- Source: docs/current/NUTRI2_PLAN.md sections 2.1, 2.5 and 4.1 (M4); the owner's "B" ruling of 2026-12-19 (OD-2026-12-19-001): the Long Road dose is a
-- rule. App Overwatch: GO for N2-3 (M3 + M4).
--
-- WHAT THIS ADDS. Two new tables:
--
--   pilot.athlete_supplement_dose_amounts   the amount an athlete typed for one supplement use (pilot.athlete_supplement_uses, NUTRI-1 PR 6a): amount,
--                                           unit (g, mg, mmol, g_per_kg, mg_per_kg), per (dose or day) and whether it is split. It points at the use by a
--                                           composite key that carries the athlete, so a dose cannot name another athlete's use.
--   pilot.athlete_supplement_dose_ranges    the range a COACH sets for one athlete and one Long Road row (long_road_pick), with a reason: low and high with
--                                           unit and per. Append-only; the newest row by range_seq is in force; a row with no range clears it.
--
-- 6a's table is NOT altered and keeps its "no numeric column" test; the number lives here, beside it.
--
-- THE CHAIN (dose amounts). A correction is a new row for the same athlete and use that points at the one it replaces; the original stays. One correction per
-- row and one first row per use (unique indexes), as in 6a and 6b.
--
-- BOUNDS ARE TYPING-SLIP BOUNDS, PROPOSED, NOT POLICY: an amount or a range end 0 to 100000 in any unit (numeric(9,3)); NaN is refused by the checks. Whether a
-- dose is within a Long Road row's range is the module's check (N2-7), not this file's.
--
-- DELETION. Both athlete keys and the use key are ON DELETE CASCADE (the use key would otherwise depend on which cascade runs first); the self key is NO ACTION
-- as in 6a and 6b: the whole chain goes in the one cascade statement.
--
-- NO READER YET. Nothing reads or writes these tables in this change (the module and routes are N2-6b and N2-7). Additive: create table if not exists,
-- catalog-guarded constraints, no drop, no begin or commit. The runner is pilot:apply-athlete-supplement-doses.

create table if not exists pilot.athlete_supplement_dose_amounts (
  organization_id text not null,
  dose_id text not null,
  athlete_id text not null,
  use_id text not null,
  amount numeric(9,3) not null,
  unit text not null,
  per text not null,
  split boolean not null,
  supersedes_dose_id text null,
  created_by_account_id text not null,
  created_at timestamptz not null
);

create table if not exists pilot.athlete_supplement_dose_ranges (
  organization_id text not null,
  range_id text not null,
  athlete_id text not null,
  long_road_pick text not null,
  range_low numeric(9,3) null,
  range_high numeric(9,3) null,
  unit text null,
  per text null,
  reason text not null,
  set_by_account_id text not null,
  set_by_role text not null,
  set_at timestamptz not null,
  range_seq bigint generated always as identity
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs is not
-- replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_pk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_pk
      primary key (organization_id, dose_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_use_dose_key'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_use_dose_key
      unique (organization_id, athlete_id, use_id, dose_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_use_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_use_fk
      foreign key (organization_id, athlete_id, use_id)
      references pilot.athlete_supplement_uses (organization_id, athlete_id, use_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_supersedes_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_supersedes_fk
      foreign key (organization_id, athlete_id, use_id, supersedes_dose_id)
      references pilot.athlete_supplement_dose_amounts (organization_id, athlete_id, use_id, dose_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_not_self_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_not_self_check
      check (supersedes_dose_id is null or supersedes_dose_id <> dose_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_amount_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_amount_check
      check (amount >= 0 and amount <= 100000);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_unit_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_unit_check
      check (unit in ('g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_amounts_per_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_amounts')
  ) then
    alter table pilot.athlete_supplement_dose_amounts
      add constraint pilot_athlete_supplement_dose_amounts_per_check
      check (per in ('dose', 'day'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_pk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_pk
      primary key (organization_id, range_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_pick_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_pick_check
      check (char_length(btrim(long_road_pick)) >= 1 and char_length(long_road_pick) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_range_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_range_check
      check ((range_low is null) = (range_high is null) and (range_low is null or (range_low >= 0 and range_high <= 100000 and range_low <= range_high)));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_unit_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_unit_check
      check ((unit is null) = (range_low is null) and (unit is null or unit in ('g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg')));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_per_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_per_check
      check ((per is null) = (range_low is null) and (per is null or per in ('dose', 'day')));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_reason_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_reason_check
      check (char_length(btrim(reason)) >= 1 and char_length(reason) <= 500);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_dose_ranges_role_check'
      and conrelid = to_regclass('pilot.athlete_supplement_dose_ranges')
  ) then
    alter table pilot.athlete_supplement_dose_ranges
      add constraint pilot_athlete_supplement_dose_ranges_role_check
      check (set_by_role in ('coach', 'organization_admin', 'admin'));
  end if;
end
$$;

-- At most one correction per row.
create unique index if not exists idx_athlete_supplement_dose_amounts_successor
  on pilot.athlete_supplement_dose_amounts (organization_id, supersedes_dose_id)
  where supersedes_dose_id is not null;

-- One first row per supplement use, so a use has one chain.
create unique index if not exists idx_athlete_supplement_dose_amounts_use_root
  on pilot.athlete_supplement_dose_amounts (organization_id, athlete_id, use_id)
  where supersedes_dose_id is null;

-- An athlete's doses by use, and the athlete cascade's own lookup.
create index if not exists idx_athlete_supplement_dose_amounts_athlete
  on pilot.athlete_supplement_dose_amounts (organization_id, athlete_id, use_id);

-- The range in force for each athlete and Long Road row (newest first), and the athlete cascade's own lookup.
create index if not exists idx_athlete_supplement_dose_ranges_seq
  on pilot.athlete_supplement_dose_ranges (organization_id, athlete_id, long_road_pick, range_seq desc);

comment on table pilot.athlete_supplement_dose_amounts is
  'The amount an athlete typed for one supplement use: amount, unit, per dose or day, and whether it is split (NUTRI-2 N2-3). A correction is a new row that points at the one it replaces; the original stays. A typed fact: this table does not judge it.';

comment on table pilot.athlete_supplement_dose_ranges is
  'The range a coach sets for one athlete and one Long Road row, with a reason (NUTRI-2 N2-3). Append-only; the newest row by range_seq is in force; a row with no low and high clears it. For a minor it is the only range checked.';
