-- The coach's marks on a started training plan (lane W6-TRK, TRK-4;
-- docs/current/W6-TRK_START_ATHLETE_ON_TRACK_PLAN.md section 9).
--
-- WHAT THIS IS: one row per (athlete's development block, track block session)
-- saying the coach marked that session DONE or SKIPPED, on which day, and who
-- marked it. An athlete moves through a started plan in order, so "next
-- session" is the first session in plan order with no row here; the place in
-- the plan is DERIVED from these rows and is stored nowhere else.
--
-- A COACH'S STATEMENT, NOTHING INFERRED. OVERWATCH (PR 2268, O-DONE A): the
-- coach's own mark, `done` or `skipped`, with the date and who marked it, an
-- optional issued-workout id, and no free text. Nothing reads this from what
-- was issued, attended or logged. The same doctrine as
-- pilot.session_block_links (a human says a session served a block).
--
-- NOTHING IS COUNTED OR JUDGED. No percent complete, no "behind", no
-- adherence figure is stored or derivable beyond the rows themselves, and the
-- coach's view is facts only (Jason, 2026-11-28, "A: Facts only"). A skipped
-- session counts as passed: it is a coach's statement that this one is not
-- coming back.
--
-- NO FREE TEXT, ON PURPOSE. A reason for a skip could name an injury, a
-- medical hold or a family matter about a child. There is no column for one,
-- so none can be stored here; a restricted athlete's sparring-level day is
-- simply marked skipped, and the contact gate (OD-2026-11-10-002) stays on the
-- issue path where it already is.
--
-- KEYED BY THE DEVELOPMENT BLOCK, NOT THE ATHLETE. The athlete's block, not
-- the athlete, is the unit a start writes (TRK-2), so an athlete started twice
-- on the same plan has two sets of marks that never share a row. The block
-- carries the athlete, so the marks leave with the block, and with the athlete
-- by the block's own cascade.
--
-- WHAT THE KEYS PROVE AND WHAT THEY DO NOT.
--   * (organization_id, block_id) -> athlete_development_blocks, ON DELETE
--     CASCADE: a mark cannot name another gym's block and cannot outlive it.
--   * (organization_id, block_session_id) -> track_block_sessions, no action:
--     a mark cannot name another gym's session, and a session a mark points at
--     cannot be deleted. No module deletes a track session (a replaced track
--     version is superseded, never removed), so this restricts nothing today.
--   * (organization_id, issue_id) -> workout_issues, no action, optional.
--   Two things a foreign key cannot say, and which the write path (TRK-5)
--   checks and its tests prove: that the session belongs to the plan the
--   block was started from, and that an issue named on a mark was issued to
--   the same athlete as the block.
--
-- Idempotent like every migration in this directory. No begin;/commit; here --
-- the runner
-- (apps/web/scripts/pilot-apply-athlete-track-session-progress-migration.mjs)
-- opens the transaction itself.
--
-- DEPENDS ON pilot.athlete_development_blocks, pilot.track_block_sessions
-- (training-tracks) and pilot.workout_issues.

do $$
begin
  if to_regclass('pilot.athlete_development_blocks') is null then
    raise exception 'ATHLETE_TRACK_PROGRESS_NOT_READY: pilot.athlete_development_blocks does not exist -- apply the athlete-development-blocks migration first';
  end if;
  if to_regclass('pilot.track_block_sessions') is null then
    raise exception 'ATHLETE_TRACK_PROGRESS_NOT_READY: pilot.track_block_sessions does not exist -- apply the training-tracks migration first';
  end if;
  if to_regclass('pilot.workout_issues') is null then
    raise exception 'ATHLETE_TRACK_PROGRESS_NOT_READY: pilot.workout_issues does not exist -- apply the workout-issues migration first';
  end if;
end;
$$;

create table if not exists pilot.athlete_track_session_progress (
  organization_id        text not null references pilot.organizations(organization_id) on delete cascade,
  block_id               text not null,
  block_session_id       text not null,
  state                  text not null,
  -- The day the coach says it happened or was passed over (a calendar day the
  -- coach states, never derived from a clock here).
  marked_on              date not null,
  marked_by_account_id   text not null references pilot.accounts(account_id),
  -- Optional: the issued workout the coach had in mind. A reference for the
  -- coach to follow, never read as proof that the session was done.
  issue_id               uuid null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint pilot_athlete_track_session_progress_pkey
    primary key (organization_id, block_id, block_session_id),
  constraint pilot_athlete_track_session_progress_state_check
    check (state in ('done', 'skipped')),
  constraint pilot_athlete_track_session_progress_block_fk
    foreign key (organization_id, block_id)
    references pilot.athlete_development_blocks(organization_id, block_id) on delete cascade,
  constraint pilot_athlete_track_session_progress_session_fk
    foreign key (organization_id, block_session_id)
    references pilot.track_block_sessions(organization_id, block_session_id),
  constraint pilot_athlete_track_session_progress_issue_fk
    foreign key (organization_id, issue_id)
    references pilot.workout_issues(organization_id, issue_id)
);

-- Supports the foreign key into track_block_sessions (a delete there looks
-- here) and "which blocks have a mark on this session".
create index if not exists idx_athlete_track_session_progress_by_session
  on pilot.athlete_track_session_progress(organization_id, block_session_id);

comment on table pilot.athlete_track_session_progress is
  'The coach''s done or skipped mark on one session of a started training plan, per athlete development block (SCHEMA_PROPOSAL P17, lane W6-TRK). A coach''s statement, nothing inferred; no free text; nothing is counted or judged. The athlete''s place in the plan is derived from these rows (the first session in plan order with none).';

comment on column pilot.athlete_track_session_progress.state is
  'done or skipped, as the coach marked it. Skipped counts as passed. Never inferred from issued workouts, attendance or logs.';

comment on column pilot.athlete_track_session_progress.marked_on is
  'The calendar day the coach states for the mark. Not a timestamp and not derived.';

comment on column pilot.athlete_track_session_progress.issue_id is
  'Optional reference to an issued workout (pilot.workout_issues) for the coach to follow. Not proof that the session was done.';
