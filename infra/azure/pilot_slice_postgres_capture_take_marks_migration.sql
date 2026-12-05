-- The take marks (lane PUNCH-1, PR 1a; plan PR #2390, GO'd there by App
-- Overwatch, comment 7397016946, with Q1 A: six angles; the frame size added
-- on App Overwatch's comment 7398079840, R1's technical half; the camera
-- height and the sync cue on comment 7398294454, Jason's "A: Add both now").
--
-- WHY. Training uses adults only (OD-2026-10-03-019 ruling 1: "Training uses
-- adult athletes only for now."), and a held-out test set has to keep every
-- take of one boxer out of training, not just some of them. Today nothing on a
-- take says who is in frame or whether everyone in it is an adult:
-- captureSessions.ts says "nothing here filters by age, because nothing here
-- knows who is in frame". The angle a phone filmed from is free text
-- (`video_sessions.camera_view`), so it cannot be counted; OD-2026-10-02-016
-- T7 A has coaches "pick the camera angle from a fixed list".
--
-- WHAT. It is ADDITIVE. One new table and eight nullable columns, with their
-- checks, foreign keys and indexes:
--
-- 1. pilot.teach_boxer_groups -- one row per boxer, per gym, NAMING NOBODY.
--    A server-minted id (a lowercase UUID, by check, so the key itself cannot
--    carry a name or an athlete id), the gym, a number (shown as "Boxer A",
--    "Boxer B", ... "Boxer AA"; the letter is derived from the number on
--    screen, never stored) and when it was made. There is no name, label, note, member,
--    participant or account column, and no free text at all: teaching footage
--    names nobody (OD-2026-09-28-006 ruling 2), and the restricted link to the
--    person filmed "is never a model input" (capture-participants migration
--    header). Nothing here reads, copies or references pilot.athletes or any
--    of the three restricted participant tables. The number is unique within a
--    gym and starts at 1.
--
-- 2. pilot.capture_takes.fighter_1_boxer_group_id and fighter_2_boxer_group_id
--    -- who is in frame on this take. A solo take is Fighter 1; a two-person
--    take has Fighter 1 and Fighter 2 (calibration/ontology.ts). Fighter 2
--    needs Fighter 1, and the two are different boxers. Each is a COMPOSITE
--    foreign key carrying organization_id, so a take in one gym cannot name
--    another gym's boxer. Default MATCH SIMPLE: a take with no boxer set (every
--    existing take) is not checked. ON DELETE RESTRICT: no code deletes a
--    boxer, and a boxer named on a take must not vanish from under it. A
--    take's own delete (for example through its session's ON DELETE CASCADE)
--    is never blocked by these keys.
--
-- 3. pilot.capture_takes.adults_only_confirmed_at -- when a coach confirmed
--    that everyone visible in this take is an adult; NULL is "not confirmed".
--    Who confirmed is written to the audit log by the server (PR 1b), not to
--    a column here.
--
-- 4. pilot.video_sessions.camera_angle -- the angle this file was filmed from,
--    one of 'front', 'front_45', 'side', 'rear_45', 'rear', 'overhead', or
--    NULL ("angle not picked"). Per file, because each phone is one angle.
--    camera_view (free text) is kept, unchanged, for the rows that hold it.
--
-- 5. pilot.video_sessions.frame_width_px and frame_height_px -- the size of
--    the picture in this file, in pixels, as the browser reads it from the
--    file (the video element's videoWidth and videoHeight) at upload. Both or
--    neither: NULL is "not recorded", and 0 or a negative size cannot be
--    stored, so an unknown size is never shown as 0. Each is at most 16384, a
--    bound against a garbage value (2^14, a little more than twice the
--    7680 px width of 8K), not a claim about any camera. Per file, because each phone in a grouped take
--    films at its own size, so a take has no single size. THERE IS NO FRAME
--    RATE COLUMN: the video element exposes no frame rate, only counts of the
--    frames it has played, and a rate is not estimated from those.
--
-- 6. pilot.video_sessions.camera_height -- how high this phone was, picked by
--    the coach from a short fixed list read against the boxer's body, so no
--    tape measure is needed: 'floor' (on the floor or below the knee),
--    'waist', 'chest', 'head' (about eye level), 'above_head' (raised above
--    the head and filming across, not down; looking straight down is the
--    'overhead' angle). NULL is "not recorded". Per file, like the angle.
--
-- 7. pilot.video_sessions.sync_cue_ms -- where the sync cue is in this file:
--    a grouped multi-phone take starts with one cue every camera sees and
--    hears (a glove slap on a pad), and the coach marks it in each angle. A
--    time in whole milliseconds from the start of the file, because the
--    browser gives a position as a time, and there is no frame rate to turn a
--    time into a frame number (point 5). NULL is "not marked". It is above 0:
--    a cue on the very first frame cannot be told from a recording that
--    started after the cue, and 0 must never stand in for "not marked". No
--    upper bound is set on purpose: no source gives a longest file, and the
--    integer's own limit (about 24.8 days) is far past any recording.
--
-- THESE MARKS GATE NOTHING. "Filming for teaching the ml should never be
-- restricted." (OD-2026-09-28-006 ruling 2.) Recording, attaching, cutting,
-- labelling and agreement read none of these columns and work the same
-- whether a take is marked or not. The governed export (item 8, a later PR)
-- reads them, to keep unconfirmed takes out of training. One more reader, by
-- name (OVERWATCH 7412772776, 7-Q4 A): the gold body-reading guard
-- (calibration-gold-body-points) refuses a gold record's body points from a
-- take not confirmed adults-only.
--
-- EXISTING ROWS. Nothing is backfilled, for the reason the capture-sessions
-- migration gives: "there is no honest value to backfill". Every existing take
-- reads as not confirmed and not grouped, and every existing file as angle not
-- picked, frame size and height not recorded and sync cue not marked, with
-- its typed camera_view as written. No existing query changes:
-- every column is nullable with no default, so an insert that does not name
-- them (createRecordingSession, advanceTake, the upload route) works the same.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-capture-take-marks-migration.mjs) opens the
-- transaction itself and sets lock_timeout. Idempotent: the `all` chain re-runs
-- every migration on every dispatch. Every change to an existing table is
-- behind a catalog guard read BEFORE altering (`add column if not exists` and
-- `create index if not exists` would each lock the table first and check
-- after), so a re-run of this SQL takes no lock on pilot.capture_takes or
-- pilot.video_sessions, and puts back any one piece that went missing. (The
-- runner's readiness check after it opens each table for a moment; see the
-- runner.)
--
-- DEPENDS ON pilot.capture_takes and pilot.video_sessions' capture columns
-- (capture-sessions).

do $$
begin
  if to_regclass('pilot.capture_takes') is null or to_regclass('pilot.video_sessions') is null then
    raise exception 'pilot.capture_takes or pilot.video_sessions is missing: apply the capture-sessions migration first';
  end if;
end
$$;

create table if not exists pilot.teach_boxer_groups (
  boxer_group_id text primary key,
  organization_id text not null,
  group_number integer not null,
  created_at timestamptz not null default now(),
  constraint teach_boxer_groups_id_is_uuid
    check (boxer_group_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  constraint teach_boxer_groups_number_positive check (group_number > 0),
  constraint teach_boxer_groups_number_unique unique (organization_id, group_number),
  -- Not redundant with the primary key: it is the target of the composite
  -- foreign keys below, which is what makes a cross-gym reference impossible.
  constraint teach_boxer_groups_org_scoped_unique unique (organization_id, boxer_group_id)
);

do $$
begin
  -- Columns. Each is read from the catalog first, so a re-run adds nothing.
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.capture_takes'::regclass and attname = 'fighter_1_boxer_group_id' and not attisdropped
  ) then
    alter table pilot.capture_takes add column fighter_1_boxer_group_id text null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.capture_takes'::regclass and attname = 'fighter_2_boxer_group_id' and not attisdropped
  ) then
    alter table pilot.capture_takes add column fighter_2_boxer_group_id text null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.capture_takes'::regclass and attname = 'adults_only_confirmed_at' and not attisdropped
  ) then
    alter table pilot.capture_takes add column adults_only_confirmed_at timestamptz null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.video_sessions'::regclass and attname = 'camera_angle' and not attisdropped
  ) then
    alter table pilot.video_sessions add column camera_angle text null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.video_sessions'::regclass and attname = 'frame_width_px' and not attisdropped
  ) then
    alter table pilot.video_sessions add column frame_width_px integer null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.video_sessions'::regclass and attname = 'frame_height_px' and not attisdropped
  ) then
    alter table pilot.video_sessions add column frame_height_px integer null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.video_sessions'::regclass and attname = 'camera_height' and not attisdropped
  ) then
    alter table pilot.video_sessions add column camera_height text null;
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.video_sessions'::regclass and attname = 'sync_cue_ms' and not attisdropped
  ) then
    alter table pilot.video_sessions add column sync_cue_ms integer null;
  end if;

  -- Checks.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.capture_takes'::regclass and conname = 'capture_takes_fighter_2_needs_fighter_1'
  ) then
    alter table pilot.capture_takes
      add constraint capture_takes_fighter_2_needs_fighter_1
      check (fighter_2_boxer_group_id is null or fighter_1_boxer_group_id is not null);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.capture_takes'::regclass and conname = 'capture_takes_fighters_distinct'
  ) then
    alter table pilot.capture_takes
      add constraint capture_takes_fighters_distinct
      check (fighter_2_boxer_group_id is null or fighter_2_boxer_group_id <> fighter_1_boxer_group_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.video_sessions'::regclass and conname = 'video_sessions_camera_angle_check'
  ) then
    alter table pilot.video_sessions
      add constraint video_sessions_camera_angle_check
      check (camera_angle is null or camera_angle in ('front', 'front_45', 'side', 'rear_45', 'rear', 'overhead'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.video_sessions'::regclass and conname = 'video_sessions_frame_size_check'
  ) then
    alter table pilot.video_sessions
      add constraint video_sessions_frame_size_check
      -- The second branch names both columns `is not null` on purpose: without
      -- it, one size and a NULL make the comparison NULL, and a CHECK passes on
      -- NULL, so one size alone would be stored.
      check (
        (frame_width_px is null and frame_height_px is null)
        or (
          frame_width_px is not null and frame_height_px is not null
          and frame_width_px >= 1 and frame_width_px <= 16384
          and frame_height_px >= 1 and frame_height_px <= 16384
        )
      );
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.video_sessions'::regclass and conname = 'video_sessions_camera_height_check'
  ) then
    alter table pilot.video_sessions
      add constraint video_sessions_camera_height_check
      check (camera_height is null or camera_height in ('floor', 'waist', 'chest', 'head', 'above_head'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.video_sessions'::regclass and conname = 'video_sessions_sync_cue_check'
  ) then
    alter table pilot.video_sessions
      add constraint video_sessions_sync_cue_check
      check (sync_cue_ms is null or sync_cue_ms > 0);
  end if;

  -- Foreign keys, each carrying the gym.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.capture_takes'::regclass and conname = 'capture_takes_fighter_1_boxer_group_fk'
  ) then
    alter table pilot.capture_takes
      add constraint capture_takes_fighter_1_boxer_group_fk
      foreign key (organization_id, fighter_1_boxer_group_id)
      references pilot.teach_boxer_groups(organization_id, boxer_group_id)
      on delete restrict;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.capture_takes'::regclass and conname = 'capture_takes_fighter_2_boxer_group_fk'
  ) then
    alter table pilot.capture_takes
      add constraint capture_takes_fighter_2_boxer_group_fk
      foreign key (organization_id, fighter_2_boxer_group_id)
      references pilot.teach_boxer_groups(organization_id, boxer_group_id)
      on delete restrict;
  end if;

  -- Indexes: the takes of one boxer (the hold-out and the export read takes by
  -- boxer), and what the restrict check looks takes up by.
  if to_regclass('pilot.idx_capture_takes_fighter_1_group') is null then
    create index idx_capture_takes_fighter_1_group
      on pilot.capture_takes(organization_id, fighter_1_boxer_group_id)
      where fighter_1_boxer_group_id is not null;
  end if;

  if to_regclass('pilot.idx_capture_takes_fighter_2_group') is null then
    create index idx_capture_takes_fighter_2_group
      on pilot.capture_takes(organization_id, fighter_2_boxer_group_id)
      where fighter_2_boxer_group_id is not null;
  end if;
end
$$;
