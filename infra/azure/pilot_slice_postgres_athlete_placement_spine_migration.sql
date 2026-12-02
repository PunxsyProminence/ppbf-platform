-- A placement on the Backbone spine, step two: every stored placement names a
-- spine stage, and the database holds each placement to its gym's stage
-- catalog (lane BB-1, PR BB-1c; SCHEMA_PROPOSAL P3; the plan is on PR #2308,
-- docs/current/BB-1_P3_P10_PLAN.md, GO'd there).
--
-- WHY. Migration A (athlete_placement_lane, BB-1a) made room for the spine's
-- keys and the code since BB-1b writes only them. Placements written before
-- BB-1b still hold the four adult keys, and nothing in the database ties a
-- placement to pilot.pathway_stages (pathway_catalog migration).
--
-- WHAT. pilot.athlete_pathway_stages only. Not the goal confirmations (their
-- check pins the fourteen goals to the four adult goal-set keys; a goals
-- catalog, P4, is FUTURE), not the minor allowances, not the lane.
--
-- 1. D2 (Jason, 2026-10-24): foundation becomes T1, intermediate T2,
--    advanced AM1, elite AM2, on every placement row, current and ended.
--    Only rows still holding an old key change, so a re-run changes nothing.
--    Nothing else in a row changes: not when it was set, not who set it, not
--    the note, not the chain of replaced rows.
--
-- 2. A foreign key (organization_id, stage_key) to pilot.pathway_stages. It
--    is added NOT VALID, so every existing row is kept whatever it names and
--    every new or changed row is checked. It is VALIDATED in the same run
--    once every row names a stage in its own gym's catalog: straight away
--    where the catalog is loaded, otherwise on the first re-run after it is
--    (this file is idempotent and the `all` list re-runs it). The same
--    pattern as content_stage_links (pathway_catalog migration, step 4).
--    NO ACTION on delete: a stage is never deleted (pathway_catalog_no_delete),
--    only retired (active_flag false), and a retired stage stays a valid key
--    for the placements that name it. The code refuses NEW placements on a
--    retired stage (adultPathway.ts); the database does not need to.
--
-- Migration A's shape check stays as it is, beside this key.
--
-- ORDER. Apply AFTER BB-1b is deployed. The code before BB-1b writes
-- 'foundation', which this key refuses (no catalog holds that key).
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-athlete-placement-spine-migration.mjs) opens
-- the transaction itself and sets lock_timeout. Idempotent: every statement
-- reads first and changes only what is not yet done, so a re-run of a
-- finished migration takes no write lock on either table (reads only).

do $$
begin
  if to_regclass('pilot.athlete_pathway_stages') is null then
    raise exception 'pilot.athlete_pathway_stages is missing: apply the athlete-pathway migration first';
  end if;
  if to_regclass('pilot.pathway_stages') is null then
    raise exception 'pilot.pathway_stages is missing: apply the pathway-catalog migration first';
  end if;
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.athlete_pathway_stages') and attname = 'lane' and not attisdropped
  ) then
    raise exception 'pilot.athlete_pathway_stages has no lane: apply the athlete-placement-lane migration first';
  end if;
end $$;

do $$
begin
  -- (1) D2.
  if exists (
    select 1 from pilot.athlete_pathway_stages
     where stage_key in ('foundation', 'intermediate', 'advanced', 'elite')
  ) then
    update pilot.athlete_pathway_stages
       set stage_key = case stage_key
                         when 'foundation' then 'T1'
                         when 'intermediate' then 'T2'
                         when 'advanced' then 'AM1'
                         when 'elite' then 'AM2'
                       end
     where stage_key in ('foundation', 'intermediate', 'advanced', 'elite');
  end if;

  -- (2) The key, NOT VALID.
  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_athlete_pathway_stages_stage_fkey'
       and conrelid = to_regclass('pilot.athlete_pathway_stages')
  ) then
    alter table pilot.athlete_pathway_stages
      add constraint pilot_athlete_pathway_stages_stage_fkey
      foreign key (organization_id, stage_key) references pilot.pathway_stages (organization_id, stage_key)
      not valid;
  end if;

  -- (2) Validated once every row names a stage of its own gym's catalog.
  if exists (
    select 1 from pg_constraint
     where conname = 'pilot_athlete_pathway_stages_stage_fkey'
       and conrelid = to_regclass('pilot.athlete_pathway_stages')
       and not convalidated
  ) and not exists (
    select 1 from pilot.athlete_pathway_stages p
     where not exists (
       select 1 from pilot.pathway_stages s
        where s.organization_id = p.organization_id and s.stage_key = p.stage_key
     )
  ) then
    alter table pilot.athlete_pathway_stages validate constraint pilot_athlete_pathway_stages_stage_fkey;
  end if;
end $$;
