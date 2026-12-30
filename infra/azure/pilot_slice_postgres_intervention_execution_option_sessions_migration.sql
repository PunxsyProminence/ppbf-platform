-- Intervention executions: which option the work was, and each delivered session with its day.
--
-- WHY. An episode (docs/current/SHADOW_IMPROVE_DESIGN.md, section 4.1) is one option worked on for
-- one target, with readings either side. Today an execution records neither which drill or workout
-- it was nor when its sessions were: actual_exposure holds a count of sessions and no days, so two
-- sessions on one day cannot be told from one, and "after" cannot start at the last session. Design
-- section 7.2 ("Deliver") and slice 9 of section 10 add both, as fields of their own on the row
-- (App Overwatch, #3005 comment 8225826256: six columns on the row, no new table).
--
-- WHAT CHANGES. Six columns on pilot.intervention_executions, every one NULL for every row today and
-- for every row nobody records them on. Missing stays missing: nothing here fills a day or a count.
--   option_kind            -- 'drill' (a pilot.drill_library version) or 'workout' (a
--                             pilot.workout_templates version). Nutrition has no version and is
--                             not recorded.
--   option_lineage_id      -- the lineage of that drill or template.
--   option_version         -- its version, from 1.
--   option_demand_level    -- A, B or C for a drill; none for a workout, whose steps carry their own.
--   option_recorded_on     -- the gym day the option was written on the execution.
--   delivered_session_days -- one gym day per delivered session: two sessions on one day are two
--                             entries.
-- Three checks:
--   the option is all there or not there at all, with a drill at A, B or C and a workout at none;
--   a day list is one-dimensional, not empty, and holds no NULL;
--   every day (the recorded one too) is a real day, written YYYY-MM-DD: no infinity, no BC
--   date, no five-digit year;
--   work recorded as not delivered holds no session days (#3189 cannot read such a row).
-- No foreign key names the drill or template: one pair of columns points into two tables, and a
-- library drill row can be deleted (apps/web/scripts/pilot-duplicate-reference-drills.mjs). The
-- writer checks the option against this organization's rows. No index: nothing reads by option yet.
--
-- A CORRECTION CARRIES THEM. A correction writes a new version row naming its columns
-- (interventionExecutions.ts correctExecution), and names these six when this table has them. A
-- deleted athlete's rows go with the ledger's own rule: the row cascades with the athlete.
--
-- Requires pilot.intervention_executions (pilot_slice_postgres_intervention_executions_migration.sql);
-- the `all` chain runs it first.
--
-- Idempotent and lock-free on a re-run: the columns (with their comments) are added only when one of
-- them is missing, and each check only when this table has no check of that name, so a second run
-- (the `all` chain) takes no lock on this table and does not re-scan it. (The runner's readiness
-- check then takes only a reader's lock, to print each check.) A same-named column or check with any
-- other definition is left for the runner's readiness check to refuse. Additive only: nothing is
-- dropped, nothing is updated. No `begin;`/`commit;` here: the runner
-- (apps/web/scripts/pilot-apply-intervention-execution-option-sessions-migration.mjs) opens the
-- transaction.

do $pilot_intervention_executions_option_sessions_columns$
begin
  if exists (
    select 1
    from unnest(array['option_kind', 'option_lineage_id', 'option_version', 'option_demand_level',
                      'option_recorded_on', 'delivered_session_days']) as wanted(name)
    where not exists (
      select 1 from pg_attribute a
      where a.attrelid = to_regclass('pilot.intervention_executions')
        and a.attname = wanted.name and not a.attisdropped
    )
  ) then
    alter table pilot.intervention_executions
      add column if not exists option_kind text null,
      add column if not exists option_lineage_id text null,
      add column if not exists option_version integer null,
      add column if not exists option_demand_level text null,
      add column if not exists option_recorded_on date null,
      add column if not exists delivered_session_days date[] null;
    -- Here, not on every run: a comment takes a lock on the table too.
    comment on column pilot.intervention_executions.option_kind is
      'Which option the work was: drill (a pilot.drill_library version) or workout (a pilot.workout_templates version). NULL when not recorded.';
    comment on column pilot.intervention_executions.option_lineage_id is
      'The lineage of the recorded drill or template. NULL exactly when option_kind is.';
    comment on column pilot.intervention_executions.option_version is
      'The version of the recorded drill or template, from 1. NULL exactly when option_kind is.';
    comment on column pilot.intervention_executions.option_demand_level is
      'A, B or C for a recorded drill; NULL for a workout and when no option is recorded.';
    comment on column pilot.intervention_executions.option_recorded_on is
      'The gym day the option was written on the execution. NULL exactly when option_kind is.';
    comment on column pilot.intervention_executions.delivered_session_days is
      'One gym day per delivered session; two sessions on one day are two entries. NULL when not recorded, and always NULL when adherence is not_delivered.';
  end if;
end
$pilot_intervention_executions_option_sessions_columns$;

-- Every branch is written so that no part of it can be NULL: a check that evaluates to NULL passes.
do $pilot_intervention_executions_option_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_intervention_executions_option_check'
      and conrelid = to_regclass('pilot.intervention_executions')
  ) then
    alter table pilot.intervention_executions
      add constraint pilot_intervention_executions_option_check check (
        case
          when option_kind is null then
            option_lineage_id is null and option_version is null
            and option_demand_level is null and option_recorded_on is null
          else
            option_lineage_id is not null and option_lineage_id ~ '[^[:space:]]'
            and option_version is not null and option_version >= 1
            and option_recorded_on is not null
            and option_recorded_on between '0001-01-01' and '9999-12-31'
            and case option_kind
                  when 'drill' then option_demand_level is not null and option_demand_level in ('A', 'B', 'C')
                  when 'workout' then option_demand_level is null
                  else false
                end
        end
      );
  end if;
end
$pilot_intervention_executions_option_check$;

do $pilot_intervention_executions_session_days_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_intervention_executions_session_days_check'
      and conrelid = to_regclass('pilot.intervention_executions')
  ) then
    alter table pilot.intervention_executions
      add constraint pilot_intervention_executions_session_days_check check (
        case
          when delivered_session_days is null then true
          when array_ndims(delivered_session_days) is distinct from 1 then false
          when array_position(delivered_session_days, null) is not null then false
          else '0001-01-01'::date <= all(delivered_session_days) and '9999-12-31'::date >= all(delivered_session_days)
        end
      );
  end if;
end
$pilot_intervention_executions_session_days_check$;

do $pilot_intervention_executions_not_delivered_days_check$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_intervention_executions_not_delivered_days_check'
      and conrelid = to_regclass('pilot.intervention_executions')
  ) then
    alter table pilot.intervention_executions
      add constraint pilot_intervention_executions_not_delivered_days_check check (
        adherence <> 'not_delivered' or delivered_session_days is null
      );
  end if;
end
$pilot_intervention_executions_not_delivered_days_check$;
