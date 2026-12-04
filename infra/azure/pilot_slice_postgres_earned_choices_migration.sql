-- The athlete's display choices on their earned page (lane FLOORCARD, FC-2a;
-- plan docs/current/FLOORCARD_PLAN.md section 3).
--
-- WHAT JASON RULED (2026-12-04, "C: Every user"; option B for athletes): a
-- read-only page of what the athlete has already earned, with display
-- choices, a locker finish and a pinned goal. App Overwatch's GO on the plan
-- (PR 2408): "FC-2a may build the finish list and the stored choice now";
-- what unlocks each finish is put to Jason (Q3) and is computed at read time
-- in FC-2b, never stored here.
--
-- WHAT THIS ADDS. Additive only: two new tables, nothing else touched.
--   1. pilot.athlete_earned_choices -- one row per athlete: the locker finish
--      they picked and the one own-words goal they pinned.
--   2. pilot.athlete_earned_item_display -- per earned item, whether the
--      athlete has it out on display or in the bag.
--
-- WHAT IS NOT HERE, ON PURPOSE. No points, score, rank, level or count
-- column (OD-2026-09-29-003 item 7). No copy of an award: the items stay in
-- the records that hold them (pilot.sessions, pilot.athlete_milestones,
-- pilot.recognitions, pilot.goals, pilot.one_percent_nominations), and a
-- choice is shown only while the item it names is live. An undone milestone's
-- choice is ignored at read time, not deleted, so a later real mark of the same
-- milestone shows with the choice the athlete made. No foreign key from a
-- choice to the item it names, for the same reason: the choice must survive
-- the item going and coming back. "You choose what is on display; you do not
-- choose what you have."
--
-- WHO WRITES. The athlete only, for their own record (FC-2b's route). A coach
-- or guardian reads the choices and never sets them. Nothing here names an
-- account.
--
-- Every row cascades with pilot.athletes, so the retention purge
-- (scripts/pilot-cleanup-deleted-data.mjs) deletes it with the athlete.
--
-- Idempotent: create if not exists, catalog-guarded constraints and comments.
-- A re-run changes nothing and takes no table lock (every release re-runs the
-- `all` list); earnedChoicesMigration.pg.test.ts reads pg_locks to show it.
-- No begin;/commit; here on purpose: the runner
-- (apps/web/scripts/pilot-apply-earned-choices-migration.mjs) opens the
-- transaction itself.

-- ---------------------------------------------------------------------------
-- 1. ONE ROW PER ATHLETE. No row means the defaults: the starting finish and
-- no pinned goal.
--
-- finish: the closed list of locker finishes in the design mock (plank,
-- canvas, hide, brass). Which of them an athlete may pick is computed at read
-- time from live awards (Q3, FC-2b), so a finish unlocked by a mark that is
-- later undone falls back to the starting finish on display while the stored
-- choice stays.
--
-- pinned_goal_id: one of the athlete's own own-words goals (pilot.goals,
-- goal_kind 'own_words'), checked by the write route. No foreign key: if that
-- goal goes, the pin shows nothing, and the read checks it.

create table if not exists pilot.athlete_earned_choices (
  organization_id text not null,
  athlete_id      text not null,
  finish          text not null default 'plank',
  pinned_goal_id  text null,
  updated_at      timestamptz not null default now(),
  constraint pilot_athlete_earned_choices_pkey primary key (organization_id, athlete_id),
  constraint pilot_athlete_earned_choices_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes (organization_id, athlete_id) on delete cascade
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_earned_choices_finish_check'
      and conrelid = to_regclass('pilot.athlete_earned_choices')
  ) then
    alter table pilot.athlete_earned_choices
      add constraint pilot_athlete_earned_choices_finish_check
      check (finish in ('plank', 'canvas', 'hide', 'brass'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_earned_choices_pinned_goal_check'
      and conrelid = to_regclass('pilot.athlete_earned_choices')
  ) then
    alter table pilot.athlete_earned_choices
      add constraint pilot_athlete_earned_choices_pinned_goal_check
      check (pinned_goal_id is null or char_length(pinned_goal_id) between 1 and 200);
  end if;
end
$$;

-- The comments, only when they differ: COMMENT ON locks the table (SHARE
-- UPDATE EXCLUSIVE), so an unguarded one would make every re-run wait on
-- maintenance there. The shape of the start-id migration's guarded comment.
do $$
declare
  t constant regclass := to_regclass('pilot.athlete_earned_choices');
  wanted_table constant text :=
    'The athlete''s own display choices on their earned page: the locker finish and one pinned own-words goal. No row = the starting finish and no pin. Written by the athlete only. No points, score, rank or count.';
  wanted_finish constant text :=
    'The locker finish the athlete picked: plank, canvas, hide or brass. Which ones they may pick is computed at read time from live awards; this is only the choice.';
  wanted_pin constant text :=
    'One of the athlete''s own own-words goals (pilot.goals). No foreign key: if the goal goes, the pin shows nothing.';
begin
  if obj_description(t, 'pg_class') is distinct from wanted_table then
    execute format('comment on table pilot.athlete_earned_choices is %L', wanted_table);
  end if;
  if col_description(t, (select attnum from pg_attribute where attrelid = t and attname = 'finish' and not attisdropped))
     is distinct from wanted_finish then
    execute format('comment on column pilot.athlete_earned_choices.finish is %L', wanted_finish);
  end if;
  if col_description(t, (select attnum from pg_attribute where attrelid = t and attname = 'pinned_goal_id' and not attisdropped))
     is distinct from wanted_pin then
    execute format('comment on column pilot.athlete_earned_choices.pinned_goal_id is %L', wanted_pin);
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 2. OUT ON DISPLAY, OR IN THE BAG, PER ITEM. Keyed by the kind of item and
-- the item's own key in the record that holds it:
--   session_seal      the seal's session count ('5', '13', ...)
--   milestone         pilot.athlete_milestones.milestone_key
--   recognition       pilot.recognitions.recognition_id
--   goal              pilot.goals.goal_id
--   one_percent_club  pilot.one_percent_nominations.nomination_id
-- No row for an item means the page's default for it (FC-2b decides it).

create table if not exists pilot.athlete_earned_item_display (
  organization_id text not null,
  athlete_id      text not null,
  item_kind       text not null,
  item_key        text not null,
  on_display      boolean not null,
  updated_at      timestamptz not null default now(),
  constraint pilot_athlete_earned_item_display_pkey
    primary key (organization_id, athlete_id, item_kind, item_key),
  constraint pilot_athlete_earned_item_display_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes (organization_id, athlete_id) on delete cascade
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_earned_item_display_kind_check'
      and conrelid = to_regclass('pilot.athlete_earned_item_display')
  ) then
    alter table pilot.athlete_earned_item_display
      add constraint pilot_athlete_earned_item_display_kind_check
      check (item_kind in ('session_seal', 'milestone', 'recognition', 'goal', 'one_percent_club'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_athlete_earned_item_display_key_check'
      and conrelid = to_regclass('pilot.athlete_earned_item_display')
  ) then
    alter table pilot.athlete_earned_item_display
      add constraint pilot_athlete_earned_item_display_key_check
      check (
        char_length(item_key) between 1 and 200
        and (item_kind <> 'session_seal' or item_key ~ '^[1-9][0-9]*$')
      );
  end if;
end
$$;

-- Its comment, only when it differs (as above).
do $$
declare
  wanted constant text :=
    'Per earned item, whether the athlete has it out on display (true) or in the bag (false). Keyed by kind and the item''s own key; no foreign key to the item. A choice never outlives its award: it is shown only while the item is live, and kept, not shown, while it is undone. Written by the athlete only.';
begin
  if obj_description(to_regclass('pilot.athlete_earned_item_display'), 'pg_class') is distinct from wanted then
    execute format('comment on table pilot.athlete_earned_item_display is %L', wanted);
  end if;
end
$$;
