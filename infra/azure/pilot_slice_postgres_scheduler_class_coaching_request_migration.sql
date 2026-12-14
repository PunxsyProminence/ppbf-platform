-- A class booked by approving a 1:1 coaching request names that request
-- (SCHED-1 PR c, 22B-F1; App Overwatch on #2597, Q3 = A, comment 7625727246).
--
-- WHY. Approving a coaching request books a private session: a capacity-1 class
-- with the assigned coach and the approved athlete's registration
-- (apps/web/src/server/pilot/schedulerDb.ts approveCoachingRequestWithSession).
-- Without a mark it is an ordinary class: another family could book onto it and
-- be promoted into it, any coach could cover it, and the public wall would list
-- it. The owner policy (2026-08-14) makes a private adult-to-minor arrangement
-- the org admin's call, with the named coach, so the session must stay limited
-- to the approved athlete and the approved coach. This file adds the mark and
-- nothing else; the scheduler reads it (register_class and cover_class refuse a
-- marked class, a family sees one only for its own athlete, the signed-out
-- public wall leaves it off).
--
-- WHAT. ADDITIVE: one nullable column and one partial unique index on
-- pilot.scheduler_classes. No backfill: every class already scheduled reads as
-- an ordinary class.
--
-- 1. pilot.scheduler_classes.coaching_request_id -- the coaching request whose
--    approval booked this class, or null. No default: a default would mark
--    classes nobody booked by approval.
--
--    NO FOREIGN KEY, on purpose. The mark must outlive its request: a set-null
--    key would turn the private session back into an open class when the
--    request row goes (an athlete's deletion cascades to their requests), and a
--    cascading key would delete the class and its attendance history with it.
--    The approval writes the class and the request's approval in one
--    transaction, so the id always named a real request of the same gym when
--    it was written.
--
-- 2. A partial UNIQUE index on (organization_id, coaching_request_id) where
--    coaching_request_id is not null: one request books at most one session,
--    whatever the app does, and "the session of this request" is an index read.
--
-- DEPENDS ON pilot.scheduler_classes (scheduler-tables).
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-scheduler-class-coaching-request-migration.mjs)
-- opens the transaction itself and sets lock_timeout. Idempotent: every
-- statement guards itself, because the `all` chain re-runs every migration on
-- every dispatch. The guards read the catalog BEFORE altering, and the column
-- comment is written only when it differs, so a re-run takes no lock on
-- pilot.scheduler_classes (the form of
-- pilot_slice_postgres_scheduler_class_plan_migration.sql).

do $$
begin
  -- Fail loudly rather than installing half of it.
  if to_regclass('pilot.scheduler_classes') is null then
    raise exception 'pilot.scheduler_classes is missing: apply the scheduler-tables migration first';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- The request a private session was booked by.
do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.scheduler_classes') and attname = 'coaching_request_id' and not attisdropped
  ) then
    alter table pilot.scheduler_classes add column coaching_request_id text null;
  end if;

  if to_regclass('pilot.pilot_scheduler_classes_coaching_request') is null then
    create unique index pilot_scheduler_classes_coaching_request
      on pilot.scheduler_classes(organization_id, coaching_request_id)
      where coaching_request_id is not null;
  end if;
end $$;

-- The column's comment, written only when it differs (`comment on column` takes
-- a SHARE UPDATE EXCLUSIVE lock on the class table; see the class-plan
-- migration).
do $$
declare
  wanted constant text := 'The coaching request whose approval booked this class as a private session (SCHED-1 22B-F1), or null for an ordinary class. A marked class takes no register_class and no cover_class, is shown to a family only for its own athlete, and is left off the signed-out public wall. No foreign key: the mark outlives its request.';
begin
  if col_description(
       to_regclass('pilot.scheduler_classes'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.scheduler_classes') and attname = 'coaching_request_id' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.scheduler_classes.coaching_request_id is %L', wanted);
  end if;
end $$;
