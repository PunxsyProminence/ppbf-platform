-- The governed export's log: storage only (lane PUNCH-1, PR 8a; item 8 design
-- comment 7412497158, OVERWATCH GO comment 7412772776 with 8-Q1 A; 8a-Q1 A
-- asked in comment 7431753367).
--
-- WHY. Body points "leave the app only through a governed export that the
-- organization admin runs while signed in" (OD-2026-12-03-016). The export
-- (8b) returns a manifest once; this is what stays behind: when it ran, the
-- hash of what it returned, and which takes and files went out, so the list
-- can say "footage withdrawn since" and a trained version can be retired
-- (OD-2026-10-02-016 T5 A).
--
-- WHAT. Two new tables, each with its keys and one guard trigger. It alters no
-- existing table and writes no row. Nothing writes either table until 8b.
--
-- 1. pilot.teach_training_exports -- one row per export: the gym, when, the
--    manifest's SHA-256, its ontology versions (0.4 and 0.5 only) and its
--    frame preparation. No account column (8-Q1 A): who ran it is the audit
--    row's actor, as the take marks' adults-only confirmation does. An INSERT
--    is refused unless exported_at is now(), so the log cannot be back-dated
--    (8a-Q2 A). An UPDATE is refused; a DELETE is refused while the gym exists
--    (7-Q3 A's form, which the GO applies here), so the gym's cascade passes.
--
--    frame_preparation_version is held at null (8a-Q1 A): no frames are
--    prepared today, and the GO's ready gating rests on that. The PR that
--    approves preparing frames drops this check under its own GO. The check
--    is one named constraint, with its own readiness entry.
--
-- 2. pilot.teach_training_export_items -- one row per file that went out: the
--    export, an export-local file number and take number, the split, and the
--    take and file ids. Those two ids go null when the take or the file is
--    deleted (8-Q1 A): ON DELETE SET NULL (<the id>), the column-list form of
--    calibration-received-punch, so the key keeps the gym and the row stays.
--    The guard refuses every UPDATE but exactly that: one or both ids cleared,
--    each only once the row it named is gone, nothing else changed. A DELETE
--    is refused while the export exists, so the export's cascade passes.
--    An INSERT is refused unless its export was written in this same
--    transaction (exported_at = now(), 8a-Q2 A, 7a's form), and unless it
--    names a file of the gym and that file's own take, neither null (8a-Q3 A):
--    so after a file is deleted the log still says which take went into
--    training. The ids go null only later, through the keys' set-null; the
--    columns stay nullable for that. One file once per export: a unique index
--    on (gym, export, file), whose nulls, the ones a deletion leaves, are
--    distinct.
--
-- DELETION STILL WORKS, AND MUST: deleting a gym removes both tables' rows;
-- deleting a take or a file clears its id and keeps the item. Nothing here
-- points at a person, so no person's deletion reaches these tables.
--
-- KNOWN LIMITS:
--   - A TRUNCATE (by the owner, or by a role granted it) passes both guards,
--     which fire on rows, and readiness does not read grants (the
--     calibration-gold-body-points header gives why no TRUNCATE guard is
--     added).
--   - Deleting a take that a file still names fails today, before it reaches
--     these keys: pilot.video_sessions' own key to the take nulls the whole
--     key (composite-set-null-scope, "NOT HERE"). That is not this file's.
--
-- Idempotent (calibration-gold-body-points' form): the tables by `create
-- table if not exists`, the functions by `create or replace`, and every key,
-- check, trigger and index behind a catalog read BEFORE it is added, so a
-- re-run of this SQL takes no lock on the gyms, the takes or the files (nor on
-- these two), and puts back any one piece that went missing. A trigger there
-- in an older shape is not replaced; readiness, which pins its events, then
-- refuses it, so a re-run fails closed. The first apply takes a SHARE ROW
-- EXCLUSIVE lock on each table a new key points at, for the moment it takes
-- to add a key to an empty table.
--
-- DEPENDS ON capture-sessions (pilot.capture_takes, its key
-- capture_takes_org_scoped_unique) and calibration-projects (the key
-- pilot_video_sessions_org_video_uq on pilot.video_sessions).
--
-- No begin/commit here: pilot-apply-teach-training-exports-migration.mjs wraps
-- the file and its readiness check in one transaction, with lock_timeout set
-- right after BEGIN.

do $teach_training_exports$
begin
  if to_regclass('pilot.capture_takes') is null
     or to_regclass('pilot.video_sessions') is null
     or not exists (
       select 1 from pg_constraint
        where conrelid = to_regclass('pilot.capture_takes') and conname = 'capture_takes_org_scoped_unique'
     )
     or not exists (
       select 1 from pg_constraint
        where conrelid = to_regclass('pilot.video_sessions') and conname = 'pilot_video_sessions_org_video_uq'
     ) then
    raise exception 'pilot.capture_takes, pilot.video_sessions or their gym-scoped keys are missing: apply the capture-sessions and calibration-projects migrations first';
  end if;
end
$teach_training_exports$;

create table if not exists pilot.teach_training_exports (
  training_export_id text not null,
  organization_id text not null,
  exported_at timestamptz not null default now(),
  manifest_sha256 text not null,
  ontology_versions text[] not null,
  frame_preparation_version text null
);

create table if not exists pilot.teach_training_export_items (
  organization_id text not null,
  training_export_id text not null,
  file_key integer not null,
  take_key integer not null,
  capture_take_id text null,
  video_session_id text null,
  split text not null
);

-- The log's guard: an export is final.
create or replace function pilot.teach_training_exports_guard()
returns trigger
language plpgsql
as $teach_training_exports_guard$
begin
  -- Written now: now() is the transaction's start.
  if tg_op = 'INSERT' then
    if new.exported_at is distinct from now() then
      raise exception 'TEACH_TRAINING_EXPORT_NOT_WRITTEN_NOW'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    raise exception 'TEACH_TRAINING_EXPORT_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE: refused only while the gym exists, so the gym's cascade passes.
  if exists (select 1 from pilot.organizations where organization_id = old.organization_id) then
    raise exception 'TEACH_TRAINING_EXPORT_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$teach_training_exports_guard$;

-- The item's guard. The only UPDATE admitted is the one a take's or a file's
-- deletion makes through its key: that id, and only that, set to null, once
-- the row it named is gone.
create or replace function pilot.teach_training_export_items_guard()
returns trigger
language plpgsql
as $teach_training_export_items_guard$
begin
  -- INSERT: only beside its export, written in this same transaction.
  if tg_op = 'INSERT' then
    if not exists (
      select 1 from pilot.teach_training_exports
       where organization_id = new.organization_id and training_export_id = new.training_export_id
         and exported_at = now()
    ) then
      raise exception 'TEACH_TRAINING_EXPORT_ITEM_EXPORT_NOT_WRITTEN_NOW'
        using errcode = 'check_violation';
    end if;
    -- It names a file of this gym and that file's own take (8a-Q3 A): not a
    -- file alone, a take alone, neither, nor a Film Study file, which has no
    -- take. A null id equals nothing, so an item missing either id finds no
    -- file and is refused. FOR SHARE: a file being moved to another take in an
    -- open transaction is waited for, then read as moved, so the item cannot
    -- go in beside it naming the old take.
    if not exists (
      select 1 from pilot.video_sessions
       where organization_id = new.organization_id and video_session_id = new.video_session_id
         and capture_take_id = new.capture_take_id
         for share
    ) then
      raise exception 'TEACH_TRAINING_EXPORT_ITEM_NOT_A_TEACHING_FILE'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - 'capture_take_id' - 'video_session_id') = (to_jsonb(old) - 'capture_take_id' - 'video_session_id')
       and (new.capture_take_id is distinct from old.capture_take_id
            or new.video_session_id is distinct from old.video_session_id)
       and (new.capture_take_id is not distinct from old.capture_take_id
            or (new.capture_take_id is null
                and not exists (
                  select 1 from pilot.capture_takes
                   where organization_id = old.organization_id and capture_take_id = old.capture_take_id
                )))
       and (new.video_session_id is not distinct from old.video_session_id
            or (new.video_session_id is null
                and not exists (
                  select 1 from pilot.video_sessions
                   where organization_id = old.organization_id and video_session_id = old.video_session_id
                )))
    then
      return new;
    end if;
    raise exception 'TEACH_TRAINING_EXPORT_ITEM_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE: refused only while the export exists, so its cascade passes.
  if exists (
    select 1 from pilot.teach_training_exports
     where organization_id = old.organization_id and training_export_id = old.training_export_id
  ) then
    raise exception 'TEACH_TRAINING_EXPORT_ITEM_IS_FINAL'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$teach_training_export_items_guard$;

do $teach_training_exports$
begin
  -- The log.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_pkey'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_pkey primary key (training_export_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_id_is_uuid'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_id_is_uuid
      check (training_export_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  end if;

  -- The target of the items' key, so an item cannot name another gym's export.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_org_scoped_unique'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_org_scoped_unique unique (organization_id, training_export_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_organization_fk'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_organization_fk
      foreign key (organization_id) references pilot.organizations(organization_id)
      on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_manifest_sha256_check'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_manifest_sha256_check check (manifest_sha256 ~ '^[0-9a-f]{64}$');
  end if;

  -- A plain list from 1 of at least one version, each 0.4 or 0.5: the
  -- versions whose sets carry body points (ontology.ts). Repeats are admitted.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_ontology_versions_check'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_ontology_versions_check
      check (cardinality(ontology_versions) > 0
             and array_ndims(ontology_versions) = 1 and array_lower(ontology_versions, 1) = 1
             and ontology_versions <@ array['boxing-ontology-0.4', 'boxing-ontology-0.5']::text[]);
  end if;

  -- 8a-Q1 A: no frames are prepared until a later PR, under its own GO, drops this.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_exports'::regclass and conname = 'teach_training_exports_no_frame_preparation'
  ) then
    alter table pilot.teach_training_exports
      add constraint teach_training_exports_no_frame_preparation check (frame_preparation_version is null);
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'pilot.teach_training_exports'::regclass
       and tgname = 'teach_training_exports_guard' and not tgisinternal
  ) then
    create trigger teach_training_exports_guard
      before insert or update or delete on pilot.teach_training_exports
      for each row
      execute function pilot.teach_training_exports_guard();
  end if;

  -- The items: one per file, keyed to the export, each key carrying the gym.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_pkey'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_pkey primary key (organization_id, training_export_id, file_key);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_file_key_positive'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_file_key_positive check (file_key > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_take_key_positive'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_take_key_positive check (take_key > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_split_check'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_split_check check (split in ('train', 'validation', 'test'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_export_fk'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_export_fk
      foreign key (organization_id, training_export_id)
      references pilot.teach_training_exports(organization_id, training_export_id)
      on delete cascade;
  end if;

  -- 8-Q1 A: the take and the file, each cleared on its deletion, the row kept.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_capture_take_fk'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_capture_take_fk
      foreign key (organization_id, capture_take_id)
      references pilot.capture_takes(organization_id, capture_take_id)
      on delete set null (capture_take_id);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.teach_training_export_items'::regclass and conname = 'teach_training_export_items_video_session_fk'
  ) then
    alter table pilot.teach_training_export_items
      add constraint teach_training_export_items_video_session_fk
      foreign key (organization_id, video_session_id)
      references pilot.video_sessions(organization_id, video_session_id)
      on delete set null (video_session_id);
  end if;

  -- What each key's delete action looks items up by.
  if to_regclass('pilot.idx_teach_training_export_items_capture_take') is null then
    create index idx_teach_training_export_items_capture_take
      on pilot.teach_training_export_items(organization_id, capture_take_id)
      where capture_take_id is not null;
  end if;

  if to_regclass('pilot.idx_teach_training_export_items_video_session') is null then
    create index idx_teach_training_export_items_video_session
      on pilot.teach_training_export_items(organization_id, video_session_id)
      where video_session_id is not null;
  end if;

  -- One file once per export; the nulls a deletion leaves are distinct.
  if to_regclass('pilot.teach_training_export_items_one_file_per_export') is null then
    create unique index teach_training_export_items_one_file_per_export
      on pilot.teach_training_export_items(organization_id, training_export_id, video_session_id);
  end if;

  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'pilot.teach_training_export_items'::regclass
       and tgname = 'teach_training_export_items_guard' and not tgisinternal
  ) then
    create trigger teach_training_export_items_guard
      before insert or update or delete on pilot.teach_training_export_items
      for each row
      execute function pilot.teach_training_export_items_guard();
  end if;
end
$teach_training_exports$;
