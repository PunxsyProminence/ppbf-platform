-- A session's contact level, and each member's level in it (SP-14).
-- Lane SP14, PR SP14-1; plan docs/current/SP14_SESSION_CONTACT_PLAN.md,
-- OVERWATCH GO on PR #2410 (Q1 A, Q2 A, Q3 A).
--
-- WHAT IT ADDS. Two nullable columns, each with its check:
--   * pilot.session_run_athletes.contact_level -- the contact level one member
--     reached in that session, as the delivering coach records it at End
--     session. One per (run, athlete) presence row.
--   * pilot.session_script_runs.contact_level_reached -- the session's own
--     level, as the coach chose it.
-- Each holds a rung of the contact ladder
-- (src/server/pilot/contentImport/vocabularies.ts, contact_level) or null.
--
-- NULL MEANS NOT SET, never 'none'. "No contact" is a level a coach chooses;
-- a level nobody recorded must never read as one (OD-2026-12-02-005 item 6).
-- There is no default, and every existing row reads null.
--
-- WHY HERE AND NOT ON pilot.activity_log. D-SP14 named
-- activity_log.logged_contact_level. An activity_log row needs a sign-in
-- account (most athletes have none) and is the athlete-day attendance record
-- (CT-13). A presence mark is session detail, not attendance
-- (pilot_slice_postgres_session_run_athletes_migration.sql header). So the
-- level lives with the marks (App Overwatch's Placement A), and nothing here
-- touches attendance, floor hours or accounts.
--
-- NOT STORED, because the run already holds them: the minutes (started_at,
-- ended_at, paused_seconds), the class (class_id) and who saved
-- (delivered_by_account_id).
--
-- WHO WRITES is the module's rule, not this file's: the delivering coach, at
-- the finish, with P22 applied per member. Nothing here enforces it, as for
-- the marks themselves.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-session-run-contact-level-migration.mjs) opens
-- the transaction itself. Idempotent: each step reads the catalog first, so a
-- re-run (the `all` chain re-runs every migration on every dispatch) alters
-- neither table, both of which a live session writes to.

do $$
begin
  -- Fail loudly rather than installing half of it.
  if to_regclass('pilot.session_run_athletes') is null then
    raise exception 'pilot.session_run_athletes is missing: apply the session-run-athletes migration first';
  end if;
  -- The session-run-athletes runner accepts the marks table's columns in one
  -- order only: its own, then session-run-class's two, then this one. Adding
  -- this column before those two would leave an order that runner refuses on
  -- every later `all` run, so this waits for session-run-class.
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.session_run_athletes') and attname = 'register_class_id' and not attisdropped
  ) then
    raise exception 'pilot.session_run_athletes.register_class_id is missing: apply the session-run-class migration first';
  end if;
end $$;

-- LOCK ORDER: the runs table, then the marks table, the order the app takes
-- them in (sessionRunAthletes.ts locks the run row, then writes the mark;
-- sessionRunClass.ts "run, then the marks") and the session-run-class
-- migration alters them in. The other way round, a first apply holding the
-- marks table while it waits for a run row a coach's tap has locked would
-- deadlock with that tap's mark write, and the tap would be the one refused.

-- ---------------------------------------------------------------------------
-- 1. The session's own level.
do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.session_script_runs') and attname = 'contact_level_reached' and not attisdropped
  ) then
    alter table pilot.session_script_runs add column contact_level_reached text null;
    comment on column pilot.session_script_runs.contact_level_reached is
      'The contact level this session reached, as the delivering coach chose it at End session (SP-14). Null = not set, never none. The members'' own levels are on pilot.session_run_athletes.contact_level.';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_ssrun_contact_level_reached_check'
       and conrelid = to_regclass('pilot.session_script_runs')
  ) then
    alter table pilot.session_script_runs
      add constraint pilot_ssrun_contact_level_reached_check
      check (contact_level_reached in ('none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Each member's level in the session.
do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.session_run_athletes') and attname = 'contact_level' and not attisdropped
  ) then
    alter table pilot.session_run_athletes add column contact_level text null;
    comment on column pilot.session_run_athletes.contact_level is
      'The contact level this member reached in this session, as the delivering coach recorded it at End session (SP-14, moved here from activity_log by Placement A). Null = not set, never none. Session detail, not attendance.';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_session_run_athletes_contact_level_check'
       and conrelid = to_regclass('pilot.session_run_athletes')
  ) then
    alter table pilot.session_run_athletes
      add constraint pilot_session_run_athletes_contact_level_check
      check (contact_level in ('none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'));
  end if;
end $$;
