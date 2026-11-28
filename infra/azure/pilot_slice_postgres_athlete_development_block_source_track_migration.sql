-- Athlete development block -> the training-track block it was started from
-- (SCHEMA_PROPOSAL P17, SP-9; DATA_MODEL s4 item 4; lane W6-TRK step TRK-1).
--
-- WHAT THIS IS: one nullable column on pilot.athlete_development_blocks and a
-- composite foreign key into pilot.track_blocks. This is the per-athlete half
-- of P17 that the training-tracks migration left out on purpose ("it comes
-- with the lane that starts an athlete on a track, since nothing would write
-- it yet"). The write path is TRK-2; this migration adds no behavior.
--
-- NULL IS THE ORDINARY CASE. Every block that exists today, and every block a
-- coach writes by hand, has no source track block. Nothing is backfilled and
-- no existing row, constraint or index changes.
--
-- A BLOCK, NOT A PLAN FOR ANYONE, STAYS TRUE. This column records where a
-- coach's plan came from. Nothing in this platform may derive a load, a
-- readiness figure, an adherence figure or a restriction from it; the block
-- table's own refusal list (athleteDevelopmentBlocks.ts) applies unchanged.
--
-- THE VERSION IS PINNED BY THE KEY. track_blocks is keyed
-- (organization_id, track_block_id) and a new track version re-mints every
-- block under new ids while the old rows stay (training-tracks migration,
-- header: ONE UNIT, VERSIONED). So this reference names the exact block row
-- the athlete was started on, and a later version of the track cannot change
-- what it points at.
--
-- TENANCY IS A DATABASE FACT. The foreign key is composite
-- (organization_id, source_track_block_id), so a block cannot point at
-- another gym's track block. Not "should not": cannot. Same shape the
-- competition-target migration used for its two targets.
--
-- ON DELETE IS DELIBERATELY THE DEFAULT (no action), NOT CASCADE AND NOT SET
-- NULL, for the reason the competition-target migration gives: the coach's
-- plan is the valuable record, so deleting a track block must not delete it,
-- and must not silently make it look as if it never had a source. No module
-- deletes a track block today (a replaced version is superseded, never
-- removed), so this restricts nothing that exists; a future delete path fails
-- loudly here and whoever adds it decides what happens to the plans, in the
-- open. Both tables already cascade from pilot.organizations; the test shows
-- that cascade still reaches both sides with this key in place (a whole-gym
-- delete is not a supported operation today, because accounts and athletes
-- do not cascade, and this migration does not change that).
--
-- Idempotent like every migration in this directory: add column if not
-- exists, the constraint guarded by a catalogue lookup (there is no
-- `add constraint if not exists`), `create index if not exists`. No
-- begin;/commit; here -- the runner
-- (apps/web/scripts/pilot-apply-athlete-development-block-source-track-migration.mjs)
-- opens the transaction itself.
--
-- DEPENDS ON pilot.athlete_development_blocks and pilot.track_blocks
-- (the training-tracks migration).

do $$
begin
  if to_regclass('pilot.athlete_development_blocks') is null then
    raise exception 'ADB_SOURCE_TRACK_NOT_READY: pilot.athlete_development_blocks does not exist -- apply the athlete-development-blocks migration first';
  end if;
  if to_regclass('pilot.track_blocks') is null then
    raise exception 'ADB_SOURCE_TRACK_NOT_READY: pilot.track_blocks does not exist -- apply the training-tracks migration first';
  end if;
end;
$$;

alter table pilot.athlete_development_blocks
  add column if not exists source_track_block_id text null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'pilot.athlete_development_blocks'::regclass
      and conname = 'pilot_athlete_development_blocks_source_track_block_fk'
  ) then
    alter table pilot.athlete_development_blocks
      add constraint pilot_athlete_development_blocks_source_track_block_fk
      foreign key (organization_id, source_track_block_id)
      references pilot.track_blocks(organization_id, track_block_id);
  end if;
end
$$;

-- "Which of this gym's blocks were started from this track block" -- the read
-- the start path does to find what it already wrote for an athlete, and the
-- one a coach screen does to name a block's source. Partial, because most
-- blocks carry no source.
create index if not exists idx_athlete_development_blocks_by_source_track_block
  on pilot.athlete_development_blocks(organization_id, source_track_block_id)
  where source_track_block_id is not null;

comment on column pilot.athlete_development_blocks.source_track_block_id is
  'Optional. The training-track block (pilot.track_blocks, a specific track VERSION) this block was started from, in the same organization. Says where a coach''s plan came from and nothing else: no load, readiness or adherence is derived from it. Null is the ordinary case.';
