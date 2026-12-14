-- Whether a plan step's minutes were set (lane LIVEMIN-1, PR a; OVERWATCH GO
-- on #2747).
--
-- pilot.session_script_blocks.minutes_set: one boolean, not null, default
-- true. False means the step's minutes are NOT KNOWN: its start_offset_min and
-- end_offset_min hold a placeholder only because the table needs a window
-- (pilot_ssb_window). Every reader treats such a step as having no set time,
-- and the clock of every step after it as unknown.
--
-- WHY. A plan made from a workout gave a step with no minutes of its own 5
-- minutes (sessionScriptAuthoring.ts DEFAULT_STEP_MINUTES). A live step (above
-- light_technical) never has minutes in a workout (pilot_wti_no_contact_volume),
-- so every sparring step showed 5 minutes on the class screen, the plan page,
-- the coach's text copy and the gym TV, and the TV counted it down. Live steps
-- are blank on purpose: "Timers, issuing and any preset never read them; a
-- coach sets contact volume in person" (OD-2026-11-17-002, ruling 3).
--
-- WHO WRITES FALSE. Only making a plan from a workout, for a step with no
-- minutes that is not inside a step whose minutes are set. Copying a step and
-- saving a new version carry the mark; an editor save sets it when the coach
-- changes a step's length or types its minutes. Everything else (the importer,
-- a drill or text block a coach places) takes the default: set.
--
-- NO EXISTING ROW CHANGES. Every row written before this reads true: a 5 in the
-- table cannot be told from a 5 a coach typed (App build lane ruling on #2747;
-- docs/current/LIVEMIN1_PLAN.md section 4 gives the read-only count).
--
-- A constant default on add column is a catalog change in PostgreSQL 11 and
-- later: no table rewrite.
--
-- A RE-RUN TAKES NO LOCK. The `all` chain re-runs this file on every release,
-- and `add column if not exists` takes its table lock BEFORE it looks. The
-- change below reads the catalog first and returns when the column is there
-- (the FU-1 pattern, #2380, as the athlete-plan-start-day migration does). The
-- guard RETURNS early rather than wrapping its statement in `if ... then`, so
-- the alter table begins a statement of its own: the pre-deploy schema check
-- (apps/web/scripts/pilot-verify-schema.mjs) splits a file on `;` and reads
-- only a statement that STARTS with `alter table`.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-session-script-block-minutes-set-migration.mjs)
-- opens the transaction and sets its lock timeout.
--
-- DEPENDS ON pilot.session_script_blocks (the session-scripts migration).

do $$
begin
  if to_regclass('pilot.session_script_blocks') is null then
    raise exception 'SESSION_SCRIPT_BLOCK_MINUTES_SET_NOT_READY: pilot.session_script_blocks does not exist -- apply the session-scripts migration first';
  end if;
end;
$$;

-- The mark, only when it is missing. Every existing row reads true.
do $$
begin
  if exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('pilot.session_script_blocks')
       and attname = 'minutes_set' and not attisdropped
  ) then
    return;
  end if;
  alter table pilot.session_script_blocks
    add column if not exists minutes_set boolean not null default true;
end;
$$;

-- Its comment, only when it differs (COMMENT ON takes a lock on the table too).
do $$
declare
  wanted constant text := 'False when the step''s minutes are not known: its offsets are a placeholder the table needs, and no reader shows them, counts them down or places later steps by them (OD-2026-11-17-002 ruling 3). Written false only when a plan is made from a workout step with no minutes; copy and new version carry it; an editor save that changes the step''s length or types its minutes sets it. True on every row written before the column.';
begin
  if col_description(
       to_regclass('pilot.session_script_blocks'),
       (select attnum from pg_attribute
         where attrelid = to_regclass('pilot.session_script_blocks') and attname = 'minutes_set' and not attisdropped)
     ) is distinct from wanted then
    execute format('comment on column pilot.session_script_blocks.minutes_set is %L', wanted);
  end if;
end;
$$;
