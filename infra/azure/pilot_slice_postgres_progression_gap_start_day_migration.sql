-- SHADOW U5 build step 3, part a: storage for a gap's coach-recorded start day (migration only, no route,
-- no screen). Design: docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md section 7.3 and section 10 step 3, the
-- AI-decided spec (OD-2026-12-11-005/-008, OD-2026-12-20-003/-008): "One migration; the shape is the
-- builder's." Nothing reads or writes these yet. The write route, POST /api/pilot/progression/gaps/start-day,
-- is part b; the results read and the screen are step 5.
--
-- STAFF ONLY, IDS ONLY. Athletes and guardians can neither set nor read the start day. No family read
-- selects these columns: passbook.ts names its gap columns one by one, and the pg test holds it to that.
--
-- WHAT THIS ADDS
-- 1. On pilot.progression_gaps, per gap (organization-scoped with the gap):
--      delivered_on                      the first day the athlete did the work; null = none recorded.
--                                        Never an assignment, completion or verification time.
--      start_day_recorded_by_account_id  who made the latest applied start-day write (set, change or clear)
--      start_day_recorded_by_role        their role: coach, admin or organization_admin
--      start_day_recorded_at             when
--      start_day_changed                 a recorded day has since been changed or cleared
--      start_day_version                 0 until a first write, then up by one on every applied write
--    pilot_progression_gaps_start_day_check keeps them coherent. Every existing row reads version 0,
--    unchanged, nothing recorded: constant defaults, so the add does not rewrite the table.
-- 2. pilot.progression_gap_start_day_attempts, one row per send (7.3 "Settlement"):
--    - an attempt is born pending, with the database's attempt_id and clock time (the guard sets both);
--    - only status and result_version ever change. The fingerprint (account_id, athlete_id, gap_id, day,
--      expected_start_day_version) and the row's identity (attempt_id, request_id, organization_id,
--      created_at) are written once;
--    - every status change starts from pending, so a closed row (applied, refused, expired) never
--      returns to pending and is closed once;
--    - result_version is set exactly when applied, and is expected_start_day_version + 1;
--    - at most one pending or applied row per (organization_id, request_id); refused and expired rows
--      stay beside a later attempt of the same request;
--    - keys onto the athlete and onto the gap, both on delete cascade (as the progression tables'
--      own, pilot_slice_postgres_progression_migration.sql:51, :57), so the athlete purge and a gap's
--      deletion take the attempts with them. The gap key carries the gym and the athlete, so an attempt
--      can name only a gap of its own gym and athlete.
-- 3. A unique index on pilot.progression_gaps (gap_id, organization_id, athlete_id), for that key.
--    gap_id is already the primary key, so no gap write can newly fail; nothing that writes gaps changes.
--
-- THE AUDIT ROW needs no table: pilot.audit_events already records progression gap writes, with the
-- actor's account id and role (progression.ts:1016-1025, event_type 'update', entity_type
-- 'progression_gap', entity_id the gap). The write route adds its row there, in the transaction that
-- applies the change: details carry the action (set, change or clear), the old day, the new day, the
-- request id and the athlete.
--
-- Account ids carry no foreign key, as audit_events.actor_account_id does not: a key would hold an
-- account's deletion back.
--
-- Additive and idempotent: add column / create if not exists, a catalog-guarded check, the function
-- create-or-replace, the trigger dropped and created by name. Nothing else is dropped and no row is
-- touched. No begin or commit: the runner, apps/web/scripts/pilot-apply-progression-gap-start-day-migration.mjs,
-- opens the transaction and checks the result. Refuses to run before the progression migration.

-- Locks, the athletes first, on every run (the runner gives the order and why): the athletes, for the
-- attempt table's athlete key; then, once it exists, the attempt table, whose trigger is dropped and created
-- again; then the gaps, those two without waiting (a busy one ends this attempt). Attempt before gap is the
-- start-day write's own order.
do $progression_gap_start_day_ready$
begin
  if to_regclass('pilot.progression_gaps') is null then
    raise exception 'PROGRESSION_GAP_START_DAY_NOT_READY: pilot.progression_gaps does not exist, apply the progression migration first';
  end if;
  lock table pilot.athletes in share row exclusive mode;
  if to_regclass('pilot.progression_gap_start_day_attempts') is not null then
    lock table pilot.progression_gap_start_day_attempts in access exclusive mode nowait;
  end if;
  lock table pilot.progression_gaps in access exclusive mode nowait;
end
$progression_gap_start_day_ready$;

alter table pilot.progression_gaps
  add column if not exists delivered_on date null,
  add column if not exists start_day_recorded_by_account_id text null,
  add column if not exists start_day_recorded_by_role text null,
  add column if not exists start_day_recorded_at timestamptz null,
  add column if not exists start_day_changed boolean not null default false,
  add column if not exists start_day_version integer not null default 0;

-- Catalog-guarded, so a re-run over a table that already has the columns still converges on the check.
-- A same-named check defined otherwise is not replaced here; the runner's readiness compares it with a
-- reference the same server builds from the runner's copy of this check, and refuses it.
do $progression_gaps_start_day_check$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_progression_gaps_start_day_check'
       and conrelid = to_regclass('pilot.progression_gaps')
  ) then
    alter table pilot.progression_gaps
      add constraint pilot_progression_gaps_start_day_check
      check (start_day_version >= 0
             and (start_day_version = 0) = (start_day_recorded_at is null)
             and (start_day_recorded_at is null) = (start_day_recorded_by_account_id is null)
             and (start_day_recorded_at is null) = (start_day_recorded_by_role is null)
             and (start_day_recorded_by_role is null
                  or start_day_recorded_by_role in ('coach', 'admin', 'organization_admin'))
             and (start_day_version > 0 or (delivered_on is null and not start_day_changed))
             and (not start_day_changed or start_day_version >= 2));
  end if;
end
$progression_gaps_start_day_check$;

create unique index if not exists pilot_progression_gaps_gap_athlete_scope
  on pilot.progression_gaps (gap_id, organization_id, athlete_id);

create table if not exists pilot.progression_gap_start_day_attempts (
  attempt_id uuid not null default gen_random_uuid(),         -- the database's: the guard assigns it
  request_id uuid not null,                                   -- the client's id for one change, kept across re-sends
  organization_id text not null,
  athlete_id text not null,
  gap_id text not null,
  account_id text not null,                                   -- the actor, as the audit row holds it
  day date null,                                              -- the day sent; null for a clear
  expected_start_day_version integer not null,                -- the version the client read
  status text not null default 'pending',
  result_version integer null,                                -- the gap's version once this send applied
  created_at timestamptz not null default clock_timestamp(),  -- the database clock: the guard sets it
  constraint pilot_progression_gap_start_day_attempts_pkey primary key (attempt_id),
  constraint pilot_progression_gap_start_day_attempts_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_progression_gap_start_day_attempts_gap_fk foreign key (gap_id, organization_id, athlete_id)
    references pilot.progression_gaps(gap_id, organization_id, athlete_id) on delete cascade,
  constraint pilot_progression_gap_start_day_attempts_status_check
    check (status in ('pending', 'applied', 'refused', 'expired')),
  constraint pilot_progression_gap_start_day_attempts_result_check
    check (expected_start_day_version >= 0
           and (status = 'applied') = (result_version is not null)
           and (result_version is null or result_version = expected_start_day_version + 1))
);

-- At most one open (pending) or applied attempt per request in a gym; a new pending row only once the
-- earlier one is closed.
create unique index if not exists pilot_progression_gap_start_day_attempts_one_open_per_request
  on pilot.progression_gap_start_day_attempts (organization_id, request_id)
  where status in ('pending', 'applied');
-- The expiry pass and the read's pending check: one athlete's pending attempts, oldest first.
create index if not exists idx_progression_gap_start_day_attempts_pending
  on pilot.progression_gap_start_day_attempts (organization_id, athlete_id, created_at)
  where status = 'pending';
-- The two keys' delete lookups (the athlete's, the gap's) and a gap's attempts.
create index if not exists idx_progression_gap_start_day_attempts_gap
  on pilot.progression_gap_start_day_attempts (organization_id, athlete_id, gap_id);

create or replace function pilot.progression_gap_start_day_attempts_guard()
returns trigger
language plpgsql
as $progression_gap_start_day_attempts_guard$
begin
  if tg_op = 'INSERT' then
    -- Born pending, with no result, under the database's id and clock. A missing status is NOT NULL's to report.
    if new.status <> 'pending' or new.result_version is not null then
      raise exception 'START_DAY_ATTEMPT_IS_BORN_PENDING' using errcode = '23514',
        constraint = 'pilot_progression_gap_start_day_attempts_born_pending';
    end if;
    new.attempt_id := gen_random_uuid();
    new.created_at := clock_timestamp();
    return new;
  end if;
  -- UPDATE: the fingerprint and the row's identity are written once; only status and result_version change.
  if (new.account_id, new.athlete_id, new.gap_id, new.day, new.expected_start_day_version,
      new.attempt_id, new.request_id, new.organization_id, new.created_at)
     is distinct from
     (old.account_id, old.athlete_id, old.gap_id, old.day, old.expected_start_day_version,
      old.attempt_id, old.request_id, old.organization_id, old.created_at) then
    raise exception 'START_DAY_ATTEMPT_FINGERPRINT_IS_FIXED' using errcode = '23514',
      constraint = 'pilot_progression_gap_start_day_attempts_fingerprint_fixed';
  end if;
  -- Every status change starts from pending: a closed row never returns to pending and is closed once.
  if old.status <> 'pending' and (new.status, new.result_version) is distinct from (old.status, old.result_version) then
    raise exception 'START_DAY_ATTEMPT_IS_CLOSED' using errcode = '23514',
      constraint = 'pilot_progression_gap_start_day_attempts_closed_once';
  end if;
  return new;
end;
$progression_gap_start_day_attempts_guard$;

drop trigger if exists trg_progression_gap_start_day_attempts_guard on pilot.progression_gap_start_day_attempts;
create trigger trg_progression_gap_start_day_attempts_guard
  before insert or update on pilot.progression_gap_start_day_attempts
  for each row execute function pilot.progression_gap_start_day_attempts_guard();
