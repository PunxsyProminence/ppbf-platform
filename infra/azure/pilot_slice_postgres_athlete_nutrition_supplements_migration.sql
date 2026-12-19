-- Athlete supplement uses: the supplements half of the food and supplements log (lane NUTRI-1, PR 6a).
--
-- Source: docs/current/NUTRI1_PLAN.md sections 2.1 and 4.1 and docs/current/NUTRI1_PR6_10_PLAN.md
-- section 2 (plan GO, App Overwatch on #2858: build 6a first, migration only). The owner's rule
-- (Stop_Rules): words only, nothing calculated, no dose or calorie number is stored or compared.
--
-- WHAT THIS ADDS. One new table, pilot.athlete_supplement_uses: one product used over one date or a run of
-- dates, as the athlete wrote it. Every column is text, a date, a time or a key; there is no numeric column.
--
--   product              what the person wrote, 1-120 characters, not only spaces (the one required field)
--   batch_number         0-80 characters; blank is legal and is kept as written
--   started_on           the date it began (a gym day; the writer sets it, no default is invented here)
--   ended_on             null while still taking; never before started_on
--   dose_text            0-120 characters, as entered, never parsed
--   timing               before, during, after or other; null when not given
--   note                 0-300 characters
--   long_road_pick       0-120 characters: the Long Road list name the person picked, null for a typed product
--   supersedes_use_id    the entry this one corrects, null for a first entry
--   created_by_account_id, created_at   who wrote it and when (the writer sets them; no default)
--
-- A CORRECTION is a new row that points at the one it replaces; the original stays (OD-2026-12-16-005
-- ruling 1). The chain is enforced here, not left to the module:
--   * primary key (organization_id, use_id);
--   * a second key (organization_id, athlete_id, use_id), the target of the correction key below;
--   * at most one successor: a unique index on (organization_id, supersedes_use_id) where it is not null;
--   * a correction keeps the athlete and cannot cross gyms: a composite self key
--     (organization_id, athlete_id, supersedes_use_id) -> (organization_id, athlete_id, use_id). It is
--     NO ACTION on purpose (not RESTRICT): deleting an athlete removes the whole chain in one statement
--     through the athlete key, and the check runs at the end of that statement. A first entry has a null
--     supersedes_use_id, so the key does not apply to it (MATCH SIMPLE);
--   * an entry cannot correct itself (check).
--
-- TENANCY AND DELETION. (organization_id, athlete_id) -> pilot.athletes, on delete cascade: the entries go
-- with the athlete at the retention purge and cannot name another gym's athlete.
--
-- WHAT THIS DOES NOT DO. No app code reads or writes this table: the module and routes are plan PR 7,
-- after this is applied in production (a guard test fails any source file that names the table). It
-- adds no warning, band, target or default. Nothing already stored is touched. The intake half
-- (pilot.athlete_intake_logs) is PR 6b, its own migration.
--
-- GOING BACK. Additive: a go-back is a code revert and the table stays. Dropping it would be a later,
-- separate migration, after no code reads it.
--
-- Idempotent: create table if not exists, if-not-exists indexes, catalog-guarded constraints, no drop and
-- no alter of an existing value. No begin;/commit; here on purpose, matching this repo's
-- runner-opens-the-transaction convention (the runner is
-- apps/web/scripts/pilot-apply-athlete-nutrition-supplements-migration.mjs).

create table if not exists pilot.athlete_supplement_uses (
  organization_id text not null,
  use_id text not null,
  athlete_id text not null,
  product text not null,
  batch_number text null,
  started_on date not null,
  ended_on date null,
  dose_text text null,
  timing text null,
  note text null,
  long_road_pick text null,
  supersedes_use_id text null,
  created_by_account_id text not null,
  created_at timestamptz not null
);

-- Every key and check is added separately from the table, catalog-guarded, so a re-run over a table that
-- already exists without one of them still converges on having it. A same-named constraint that differs
-- is not replaced here (that would take a drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_pk'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_pk
      primary key (organization_id, use_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_athlete_use_key'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_athlete_use_key
      unique (organization_id, athlete_id, use_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_athlete_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_athlete_fk
      foreign key (organization_id, athlete_id)
      references pilot.athletes (organization_id, athlete_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_supersedes_fk'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_supersedes_fk
      foreign key (organization_id, athlete_id, supersedes_use_id)
      references pilot.athlete_supplement_uses (organization_id, athlete_id, use_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_product_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_product_check
      check (char_length(btrim(product)) >= 1 and char_length(product) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_batch_number_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_batch_number_check
      check (batch_number is null or char_length(batch_number) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_dates_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_dates_check
      check (ended_on is null or ended_on >= started_on);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_dose_text_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_dose_text_check
      check (dose_text is null or char_length(dose_text) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_timing_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_timing_check
      check (timing is null or timing in ('before', 'during', 'after', 'other'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_note_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_note_check
      check (note is null or char_length(note) <= 300);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_long_road_pick_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_long_road_pick_check
      check (long_road_pick is null or char_length(long_road_pick) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_supplement_uses_not_self_check'
      and conrelid = to_regclass('pilot.athlete_supplement_uses')
  ) then
    alter table pilot.athlete_supplement_uses
      add constraint pilot_athlete_supplement_uses_not_self_check
      check (supersedes_use_id is null or supersedes_use_id <> use_id);
  end if;
end
$$;

-- At most one successor per entry (the precedent is idx_shadow_formula_observations_supersedes).
create unique index if not exists idx_athlete_supplement_uses_successor
  on pilot.athlete_supplement_uses (organization_id, supersedes_use_id)
  where supersedes_use_id is not null;

-- The read path (one athlete's entries by date), and the athlete cascade's own lookup.
create index if not exists idx_athlete_supplement_uses_athlete
  on pilot.athlete_supplement_uses (organization_id, athlete_id, started_on);

comment on table pilot.athlete_supplement_uses is
  'An athlete''s own supplement entries, in their own words (NUTRI-1). Words and dates only: no dose number, no calories, never compared with the Long Road table. A correction is a new row that points at the one it replaces; the original stays.';

comment on column pilot.athlete_supplement_uses.product is
  'What the person wrote, 1-120 characters. The one required field.';

comment on column pilot.athlete_supplement_uses.dose_text is
  'As entered, any words. Never parsed, never numeric, never compared with the Long Road table.';

comment on column pilot.athlete_supplement_uses.supersedes_use_id is
  'The entry this one corrects; NULL for a first entry. At most one correction per entry, same athlete, same gym.';
