-- A placement on the Backbone spine, step one: the lane, and room for the
-- spine's stage keys (lane BB-1, PR BB-1a; SCHEMA_PROPOSAL P3; the plan is
-- on PR #2308, docs/current/BB-1_P3_P10_PLAN.md, GO'd there).
--
-- WHY. pilot.athlete_pathway_stages only accepts the four adult stage keys
-- (pilot_athlete_pathway_stages_stage_check, athlete_pathway migration), and
-- it has no lane. Jason ruled the 18-stage spine replaces the four adult
-- stages (D1) and asked for a non-contact lane across every stage (P3). The
-- spine's stage keys live in pilot.pathway_stages (pathway_catalog migration).
--
-- WHAT. One relaxed check and one new column on pilot.athlete_pathway_stages.
-- Nothing else is touched: not the goal confirmations, not the minor
-- allowances, not any existing row's stage.
--
-- 1. The four-key check goes, and a shape check takes its place: a stage key
--    is one of the four adult keys (every row written so far, and every row
--    today's code writes) or has the catalog's own key shape, letters then
--    digits (pilot_pathway_stages_key_check). So the database still refuses
--    a key nobody could mean. Which spine stages exist is the catalog's
--    business: migration B (BB-1c) maps the four adult keys onto the spine
--    (D2: foundation T1, intermediate T2, advanced AM1, elite AM2) and adds a
--    foreign key to pilot.pathway_stages. The key cannot come in this file:
--    today's code writes 'foundation', which no catalog holds. This shape
--    check STAYS, unchanged, beside that key: the `all` chain re-runs this
--    file after BB-1c exists, and a check BB-1c dropped or narrowed would be
--    re-added here (an exclusive lock on every dispatch) or refused by this
--    runner's readiness, which reads the exact definition.
--
-- 2. lane: 'standard' or 'non_contact', not null, default 'standard', set by
--    a coach (P3). Every existing row reads 'standard': the non-contact lane
--    did not exist before this file, so no placement was ever in it. The lane
--    is stored here; the coach screen shows and sets it from BB-1b on.
--    Nothing reads it to limit contact (no new gate).
--    The vocabulary is pilot.training_tracks.lane's (training_tracks
--    migration).
--
-- COMPATIBLE WITH THE CODE ON MAIN. Today's adultPathway.ts writes only the
-- four adult keys and names no lane, and both still work: the shape check
-- admits the four keys and the lane defaults.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-athlete-placement-lane-migration.mjs) opens
-- the transaction itself and sets lock_timeout. Idempotent: every statement
-- reads the catalog before it alters, and the comment is written only when it
-- differs, so a re-run of the `all` chain takes no lock on the table.

do $$
begin
  if to_regclass('pilot.athlete_pathway_stages') is null then
    raise exception 'pilot.athlete_pathway_stages is missing: apply the athlete-pathway migration first';
  end if;
end $$;

do $$
begin
  -- (1) The four-key check goes.
  if exists (
    select 1 from pg_constraint
     where conname = 'pilot_athlete_pathway_stages_stage_check'
       and conrelid = to_regclass('pilot.athlete_pathway_stages')
  ) then
    alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_stage_check;
  end if;

  -- (1) The shape check takes its place.
  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_athlete_pathway_stages_stage_key_shape_check'
       and conrelid = to_regclass('pilot.athlete_pathway_stages')
  ) then
    alter table pilot.athlete_pathway_stages
      add constraint pilot_athlete_pathway_stages_stage_key_shape_check
      check (stage_key in ('foundation', 'intermediate', 'advanced', 'elite') or stage_key ~ '^[A-Z]+[0-9]+$');
  end if;

  -- (2) The lane. A constant default: existing rows read it without a rewrite.
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.athlete_pathway_stages') and attname = 'lane' and not attisdropped
  ) then
    alter table pilot.athlete_pathway_stages add column lane text not null default 'standard';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_athlete_pathway_stages_lane_check'
       and conrelid = to_regclass('pilot.athlete_pathway_stages')
  ) then
    alter table pilot.athlete_pathway_stages
      add constraint pilot_athlete_pathway_stages_lane_check
      check (lane in ('standard', 'non_contact'));
  end if;
end $$;

do $$
declare
  wanted constant text := 'The lane a coach placed this athlete in (Backbone P3): standard, or non_contact, the Backbone''s non-contact lane, in which contact stays at none or light_technical at any stage. NOT ENFORCED: nothing reads this column to limit contact. Every placement made before the lane existed reads standard.';
begin
  if col_description(
       to_regclass('pilot.athlete_pathway_stages'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.athlete_pathway_stages') and attname = 'lane' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.athlete_pathway_stages.lane is %L', wanted);
  end if;
end $$;
