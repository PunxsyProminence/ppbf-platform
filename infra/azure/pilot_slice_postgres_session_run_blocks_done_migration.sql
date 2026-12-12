-- Which blocks of the plan a finished session actually did (RUNS-1, REVIEW-3P 26C-F2).
--
-- WHY. A finished run kept only a number the coach typed at End Session
-- (pilot.session_script_runs.blocks_completed), not which blocks -- and so not
-- which drills, since each block names its drill. Skipping a block is normal,
-- so the count alone could not say what was taught.
--
-- pilot.session_run_blocks_done -- one row per (run, block) the coach left
-- ticked when finishing. Written once, by the finish step, in the same
-- transaction that settles the run (sessionScriptRuns.ts settleRun); nothing
-- updates or deletes a row afterwards, so a settled run stays as it was
-- recorded. A run with no rows here is either a run whose blocks were not
-- stated (a plain session, an older client, a run closed by the idle sweep:
-- its blocks_completed is whatever was typed, or null) or one where the coach
-- unticked every block (blocks_completed = 0). A typed 0 from an older client
-- reads the same; no reader tells the two apart today.
--
-- NO ATHLETE COLUMN. This is the gym's record of what was taught, not a
-- child's record.
--
-- REMOVAL. Both foreign keys cascade, so a row never blocks the removal of its
-- run or its block (a run is removed only by its organization's or its
-- script's removal cascading; a block only by its script's or organization's;
-- no code deletes either directly -- RUNS-1 PR b, Overwatch check 1).
--
-- DEPENDS ON pilot.session_script_runs and pilot.session_script_blocks
-- (session-scripts migration; run-state for the settled states),
-- pilot.organizations.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-session-run-blocks-done-migration.mjs) opens
-- the transaction itself. Idempotent: every statement guards itself, because
-- the `all` chain re-runs every migration on every dispatch.

do $$
begin
  -- Fail loudly rather than installing half of it.
  if to_regclass('pilot.session_script_runs') is null then
    raise exception 'pilot.session_script_runs is missing: apply the session-scripts migration first';
  end if;
  if to_regclass('pilot.session_script_blocks') is null then
    raise exception 'pilot.session_script_blocks is missing: apply the session-scripts migration first';
  end if;
end $$;

create table if not exists pilot.session_run_blocks_done (
  organization_id  text not null references pilot.organizations(organization_id) on delete cascade,
  run_id           text not null,
  block_id         text not null,
  constraint pilot_session_run_blocks_done_pkey primary key (organization_id, run_id, block_id),
  constraint pilot_session_run_blocks_done_run_fk
    foreign key (organization_id, run_id)
    references pilot.session_script_runs(organization_id, run_id)
    on delete cascade,
  constraint pilot_session_run_blocks_done_block_fk
    foreign key (organization_id, block_id)
    references pilot.session_script_blocks(organization_id, block_id)
    on delete cascade
);

-- The block foreign key's cascade looks rows up by (organization_id, block_id).
create index if not exists idx_session_run_blocks_done_block
  on pilot.session_run_blocks_done(organization_id, block_id);

comment on table pilot.session_run_blocks_done is
  'A block of the plan that a finished session run did, as the coach left it ticked at End Session (RUNS-1, 26C-F2). Written only by the finish step, in the transaction that settles the run; never updated or deleted after. No rows: the blocks were not stated, or every block was unticked (blocks_completed = 0). No athlete column.';
