-- Which issued workout belongs to which session of which plan start (lane
-- PLANPROG-1b, findings 26D-F3 and 26D-F4; docs/current/PLANPROG1_PLAN_A.md,
-- "Fix per finding", F3 + F4). Migration only: nothing reads or writes this
-- table yet. The write (a POST on the existing progress route) and the plan
-- read's use of it are a later pull request.
--
-- WHAT THIS IS: one row per (athlete's development block, track block session)
-- naming the workout issued for it. Today that link is kept only in the coach
-- screen's page state, so a reload loses it (26D-F3), and it is keyed by the
-- session alone, so two starts of one plan share it (26D-F4).
--
-- KEYED BY THE DEVELOPMENT BLOCK, as the marks are
-- (pilot.athlete_track_session_progress): a start writes its own blocks, so an
-- athlete started twice on one plan has two rows for one session, never shared.
--
-- A LINK, NOTHING INFERRED. A row says a workout was issued for the session.
-- It is not a mark: it does not say the session was done, and nothing may count
-- or judge it. Ids and a time only; there is no free-text column.
--
-- WHAT THE KEYS PROVE AND WHAT THEY DO NOT.
--   * (organization_id, block_id) -> athlete_development_blocks, ON DELETE
--     CASCADE: a row cannot name another gym's block and leaves with its block,
--     and so with the athlete.
--   * (organization_id, issue_id) -> workout_issues, ON DELETE CASCADE: a row
--     cannot name another gym's issue and leaves with its issue. Not "no
--     action", as the marks table's key first was (athlete-track-progress-
--     issue-fk changed it): an athlete's delete cascades to the
--     blocks and to the issues, PostgreSQL fires the two in the order of their
--     trigger names (which end in object ids), and with the issues first a
--     no-action key refuses the whole delete, the retention purge included.
--   No key covers block_session_id: the approved plan names two foreign keys,
--   the block's and the issue's. The write path must check that the session
--   belongs to the plan the block was started from, and that the issue is this
--   athlete's and for this session's template.
--
-- LOCKS. Only the first apply locks other tables: creating the two keys needs
-- SHARE ROW EXCLUSIVE on the blocks and on the issues (reads go on, writes
-- wait). The blocks lock may wait, holding nothing; the issues lock is NOWAIT,
-- so this never waits while it holds a lock and cannot deadlock with an athlete
-- delete that cascades through both. A busy issues table ends the attempt with
-- nothing applied and the runner tries again. A re-run finds the table and the
-- index and takes no lock that a read or a row write waits for.
--
-- Additive and idempotent; drops nothing and touches no row. No begin;/commit;
-- here: the runner
-- (apps/web/scripts/pilot-apply-athlete-track-session-issues-migration.mjs)
-- opens the transaction and checks the result.
--
-- DEPENDS ON pilot.athlete_development_blocks and pilot.workout_issues.

do $$
begin
  if to_regclass('pilot.athlete_development_blocks') is null then
    raise exception 'ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: pilot.athlete_development_blocks does not exist -- apply the athlete-development-blocks migration first';
  end if;
  if to_regclass('pilot.workout_issues') is null then
    raise exception 'ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: pilot.workout_issues does not exist -- apply the workout-issues migration first';
  end if;
  if to_regclass('pilot.athlete_track_session_issues') is null then
    lock table pilot.athlete_development_blocks in share row exclusive mode;
    lock table pilot.workout_issues in share row exclusive mode nowait;
  end if;
end;
$$;

create table if not exists pilot.athlete_track_session_issues (
  organization_id   text not null,
  block_id          text not null,
  block_session_id  text not null,
  issue_id          uuid not null,
  issued_at         timestamptz not null default now(),
  constraint pilot_athlete_track_session_issues_pkey
    primary key (organization_id, block_id, block_session_id),
  constraint pilot_athlete_track_session_issues_block_fk
    foreign key (organization_id, block_id)
    references pilot.athlete_development_blocks(organization_id, block_id) on delete cascade,
  constraint pilot_athlete_track_session_issues_issue_fk
    foreign key (organization_id, issue_id)
    references pilot.workout_issues(organization_id, issue_id) on delete cascade
);

-- Under the issue key, so a delete on workout_issues does not scan this table
-- (the marks table gained the same index later, athlete-plan-start-id). Only
-- when missing, because `create index if not exists` locks the table before it
-- looks. The early return keeps `create index` at the start of a statement,
-- where pilot-verify-schema.mjs reads it.
do $$
begin
  if to_regclass('pilot.idx_athlete_track_session_issues_by_issue') is not null then
    return;
  end if;
  create index if not exists idx_athlete_track_session_issues_by_issue
    on pilot.athlete_track_session_issues(organization_id, issue_id);
end;
$$;

comment on table pilot.athlete_track_session_issues is
  'The workout issued for one session of a started training plan, per athlete development block, so two starts of one plan never share a link (lane PLANPROG-1b). A link only: not a mark, not proof that the session was done; no free text; nothing is counted or judged.';

comment on column pilot.athlete_track_session_issues.issued_at is
  'When the workout was issued for this session. Defaults to the database clock, because the link is written right after the issue; pilot.workout_issues.issued_at stays the issue''s own record.';
