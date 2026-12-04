-- Workout templates: a template's length (duration_minutes) and difficulty may be "not set"
-- (lane NOTSET, design-fix item P8).
--
-- WHY. Jason, 2026-12-04: "let get this in Workout templates showing "not set" for length and
-- difficulty." That changes OD-2026-11-17-001 ruling 3 ("The four fields stay required in the
-- import and the database") for these two fields only; session_type and intent stay required.
-- A template whose material gives no length or difficulty is stored with NULL there (App
-- Overwatch's reading, GO on PR #2437). The import and the screens follow in later PRs: they load
-- a blank as NULL and show NULL as "not set".
--
-- WHAT CHANGES, on pilot.workout_templates only:
--   1. difficulty: NOT NULL dropped, and its default 'intermediate' dropped. A template that says
--      nothing about difficulty has none; it is not "intermediate".
--   2. duration_minutes: NOT NULL dropped, and a default dropped if one is there (no migration
--      in this repository sets one).
--   3. pilot_workout_templates_difficulty_check and workout_templates_duration_minutes_check are
--      rewritten in the explicit "is null or ..." form this repo uses for every nullable checked
--      column, under the SAME names: the content import's vocabulary and bound lists
--      (contentImport/vocabularies.ts) and their pg test look the two checks up by name. The
--      allowed values do not change: beginner, intermediate, advanced, elite; 1 to 180 minutes.
--      Each is replaced only while it is EXACTLY the check the migrations before this one leave.
--      A same-named check that differs is kept as it is, and the runner's readiness then refuses
--      it and rolls everything back: a check nobody here wrote is reported, not overwritten.
--
-- WHAT DOES NOT CHANGE. No row is updated, backfilled or deleted. Every value already stored stays
-- as it is, the AI-drafted values of OD-2026-11-17-001 rulings 1 and 2 included, and so do their
-- labels. Every row that passed the old checks passes the new ones. session_type, intent, the item
-- table and the library index (organization_id, session_type, difficulty) are untouched.
--
-- ORDER. Runs after workout-template-details, which set the 1-180 duration check this one
-- rewrites; refuses to run before it. Re-running the older migrations afterwards changes nothing:
-- workout-templates-v2 adds its difficulty check only when the name is missing, and
-- workout-template-details drops the duration check only while it still reads ">= 15".
--
-- Idempotent, and this file takes no lock on a re-run: each NOT NULL and default is dropped only
-- while the catalog still shows it, each check is replaced only while it is the old one and added
-- only when missing, and each comment is written only when it differs.
-- No `begin;`/`commit;` here: the runner
-- (apps/web/scripts/pilot-apply-workout-template-not-set-migration.mjs) opens the transaction.

do $$
begin
  if to_regclass('pilot.workout_templates') is null then
    raise exception 'WORKOUT_TEMPLATE_NOT_SET_NOT_READY: pilot.workout_templates does not exist -- apply the workout-templates-v2 migration first';
  end if;
  if not exists (select 1 from pg_attribute
                 where attrelid = 'pilot.workout_templates'::regclass
                   and attname = 'details' and not attisdropped) then
    raise exception 'WORKOUT_TEMPLATE_NOT_SET_NOT_READY: pilot.workout_templates has no details column -- apply the workout-template-details migration first';
  end if;
end
$$;

-- Every step below runs only while the catalog shows it is still needed, so a re-run (every
-- release re-runs the `all` list) issues no ALTER and takes no lock on the table.
do $$
begin
  if exists (select 1 from pg_attribute
             where attrelid = 'pilot.workout_templates'::regclass
               and attname = 'difficulty' and not attisdropped and attnotnull) then
    alter table pilot.workout_templates alter column difficulty drop not null;
  end if;
  if exists (select 1 from pg_attribute
             where attrelid = 'pilot.workout_templates'::regclass
               and attname = 'difficulty' and not attisdropped and atthasdef) then
    alter table pilot.workout_templates alter column difficulty drop default;
  end if;
  if exists (select 1 from pg_attribute
             where attrelid = 'pilot.workout_templates'::regclass
               and attname = 'duration_minutes' and not attisdropped and attnotnull) then
    alter table pilot.workout_templates alter column duration_minutes drop not null;
  end if;
  if exists (select 1 from pg_attribute
             where attrelid = 'pilot.workout_templates'::regclass
               and attname = 'duration_minutes' and not attisdropped and atthasdef) then
    alter table pilot.workout_templates alter column duration_minutes drop default;
  end if;

  -- The old checks, as workout_templates_v2 :105-108 and workout_template_details :73-82 leave them.
  if exists (select 1 from pg_constraint
             where conname = 'pilot_workout_templates_difficulty_check'
               and conrelid = 'pilot.workout_templates'::regclass
               and pg_get_constraintdef(oid) =
                 'CHECK ((difficulty = ANY (ARRAY[''beginner''::text, ''intermediate''::text, ''advanced''::text, ''elite''::text])))') then
    alter table pilot.workout_templates drop constraint pilot_workout_templates_difficulty_check;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'pilot_workout_templates_difficulty_check'
                   and conrelid = 'pilot.workout_templates'::regclass) then
    alter table pilot.workout_templates add constraint pilot_workout_templates_difficulty_check
      check (difficulty is null or difficulty in ('beginner','intermediate','advanced','elite'));
  end if;

  if exists (select 1 from pg_constraint
             where conname = 'workout_templates_duration_minutes_check'
               and conrelid = 'pilot.workout_templates'::regclass
               and pg_get_constraintdef(oid) = 'CHECK (((duration_minutes >= 1) AND (duration_minutes <= 180)))') then
    alter table pilot.workout_templates drop constraint workout_templates_duration_minutes_check;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'workout_templates_duration_minutes_check'
                   and conrelid = 'pilot.workout_templates'::regclass) then
    alter table pilot.workout_templates add constraint workout_templates_duration_minutes_check
      check (duration_minutes is null or duration_minutes between 1 and 180);
  end if;
end
$$;

do $$
declare
  t constant regclass := 'pilot.workout_templates'::regclass;
  wanted_difficulty constant text :=
    'Who the template is pitched at: beginner, intermediate, advanced or elite. NULL means not set (Jason, 2026-12-04).';
  wanted_duration constant text :=
    'The session length, 1 to 180 minutes. NULL means not set (Jason, 2026-12-04).';
begin
  if col_description(t, (select attnum from pg_attribute where attrelid = t and attname = 'difficulty' and not attisdropped))
     is distinct from wanted_difficulty then
    execute format('comment on column pilot.workout_templates.difficulty is %L', wanted_difficulty);
  end if;
  if col_description(t, (select attnum from pg_attribute where attrelid = t and attname = 'duration_minutes' and not attisdropped))
     is distinct from wanted_duration then
    execute format('comment on column pilot.workout_templates.duration_minutes is %L', wanted_duration);
  end if;
end
$$;
