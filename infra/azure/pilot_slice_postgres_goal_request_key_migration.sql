-- Goals: a request key, so one Create Goal entry makes one goal.
--
-- WHY (WORK ITEM A-013c, #3005 comment 8077473059). The server gives every new
-- goal a random goal_id (A-013), so when POST /api/pilot/goals saves a goal and
-- its answer is lost, a second send makes a second goal, and no read by the page
-- can rule that out (the first send may commit after the read). A request key
-- closes that: a caller makes one random id for one entry and sends the same id
-- on every retry of that entry, and a second send of that id returns the goal the
-- first one made instead of writing another. This is the request key
-- pilot.athlete_injuries already has
-- (pilot_slice_postgres_athlete_injury_request_key_migration.sql), with the same
-- limits, but unique per athlete, not per gym.
--
-- WHAT CHANGES. One column on pilot.goals:
--   request_key -- the id the caller sent with the POST that made this goal, or
--                  NULL when it sent none. Existing rows, and every goal made
--                  without a key, stay NULL, and nothing is compared for them.
-- One check: a key, when present, is not blank and at most 200 characters.
-- One partial unique index: a key names at most one goal of one athlete in one
-- organization. An update of a goal never changes its key.
--
-- LOCKS. Every apply, a re-run included, takes ACCESS EXCLUSIVE on pilot.goals
-- until it commits: reads and writes of goals wait. The runner gives up on a busy
-- lock with nothing applied, and tries again.
--
-- Requires pilot.goals (pilot_slice_postgres.sql).
--
-- Idempotent: add column if not exists; the check is added only when this table
-- has no check of that name, so a re-run (the `all` chain) does not re-scan the
-- table; create index if not exists. A same-named check or index with any other
-- definition is left for the runner's readiness check to refuse. Additive only:
-- nothing is dropped. No `begin;`/`commit;` here: the runner
-- (apps/web/scripts/pilot-apply-goal-request-key-migration.mjs) opens the
-- transaction.

alter table pilot.goals
  add column if not exists request_key text null;

do $pilot_goals_request_key_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_goals_request_key_check'
      and conrelid = to_regclass('pilot.goals')
  ) then
    alter table pilot.goals
      add constraint pilot_goals_request_key_check check (
        request_key is null or (length(btrim(request_key)) > 0 and length(request_key) <= 200)
      );
  end if;
end
$pilot_goals_request_key_check$;

create unique index if not exists pilot_goals_one_per_request_key
  on pilot.goals(organization_id, athlete_id, request_key)
  where request_key is not null;

comment on column pilot.goals.request_key is
  'Random id the caller sent for one Create Goal entry, or NULL when it sent none. Unique per athlete in an organization when set (pilot_goals_one_per_request_key): a repeated send returns the goal it made instead of writing a second one. Not changed by an update, and not sent to any reader.';
