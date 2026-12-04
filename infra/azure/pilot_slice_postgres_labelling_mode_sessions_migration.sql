-- Labelling-mode sessions: storage only (lane PUNCH-1, PR 4a-m; plan PR #2390,
-- item 4 design comment 7411059591, OVERWATCH GO comment 7411334502).
--
-- A labelling session is an ordinary row in pilot.session_tokens, carried in
-- the same cookie, with sign_in_method = 'labelling_pin'. It lets a coach or
-- an organization admin hand the shared tablet to the next labeller with a
-- PIN, for labelling and nothing else (OD-2026-10-03-001 H1 to H8). This file
-- only makes such a row possible. Nothing writes one until PR 4a-1, and that
-- PR also makes every existing session check refuse one (the default deny).
--
-- What it adds:
--   1. sign_in_method also admits 'labelling_pin'. The check keeps its name.
--   2. labelling_mode_id: one id per labelling mode, shared by every row a
--      switch of labeller mints in that mode. Set exactly when the method is
--      'labelling_pin'.
--   3. A labelling row starts no later than now and ends at most 60 minutes
--      after it starts. This is per row: no row can be stretched past an
--      hour from its own start, or started in the future. It does NOT hold
--      a mode to the hour from the mode's first row. That is the code's job
--      in 4a-1: a switch copies the live row's end time onto the new row in
--      the same statement (H7: a switch keeps the end time, no renewal).
--   4. One unrevoked row per mode: one labeller at a time on the tablet.
--   5. A labelling row is stored under a key of its own: token_hash begins
--      'labelling:' (OVERWATCH 7412771225, 4a-m-Q2 A). Every build older
--      than PR 4a-1 looks a session up by the plain hash, by equality, so it
--      can never find a labelling row. The default deny therefore holds
--      through a revert of 4a-1 or a rollback past it, with no manual step.
--
-- Additive. Changes no existing row: every existing session keeps its method
-- and gets a null labelling_mode_id, which all five new rules admit, and no
-- existing insert names the new column.
--
-- Idempotent: the `all` chain re-runs every migration on every dispatch.
-- Every change is behind a catalog guard read BEFORE altering (`add column if
-- not exists`, `create index if not exists` and `comment on` would each lock
-- the table first), so a re-run of this SQL takes no lock on
-- pilot.session_tokens, and puts back any one piece that went missing. (The
-- runner's readiness check after it opens the table for a moment; see the
-- runner.)
--
-- APPLY BEFORE DEPLOYING PR 4a-1. Its code reads and writes
-- labelling_mode_id, so code deployed ahead of this migration fails every
-- labelling-mode request (and nothing else).
--
-- No begin/commit here: pilot-apply-labelling-mode-sessions-migration.mjs
-- wraps the file and its readiness checks in one transaction, with
-- lock_timeout set right after BEGIN.

do $labelling_mode_sessions$
declare
  wanted text[] := array['magic_link', 'password', 'pin', 'microsoft', 'labelling_pin'];
  method_def text;
begin
  if to_regclass('pilot.session_tokens') is null then
    raise exception 'pilot.session_tokens is missing: apply the base schema first';
  end if;

  -- 1. The method check, widened under the same name. The shape of the
  -- drill-long-road-label migration: leave it when it already names every
  -- method, otherwise drop and re-add. This check has always been named (the
  -- base schema and the parent-password migration both name it), so it is
  -- found by name: the pairing check below also mentions sign_in_method and
  -- must not be taken for it. The parent-password migration adds it only
  -- when no check of this name exists, so its re-run leaves the wider one.
  select pg_get_constraintdef(c.oid) into method_def
    from pg_constraint c
   where c.conrelid = 'pilot.session_tokens'::regclass
     and c.conname = 'pilot_session_tokens_sign_in_method_check'
     and c.contype = 'c';

  if method_def is null
     or exists (select 1 from unnest(wanted) as value where strpos(method_def, quote_literal(value)) = 0) then
    alter table pilot.session_tokens drop constraint if exists pilot_session_tokens_sign_in_method_check;
    alter table pilot.session_tokens add constraint pilot_session_tokens_sign_in_method_check
      check (sign_in_method is null or sign_in_method in ('magic_link', 'password', 'pin', 'microsoft', 'labelling_pin'));
  end if;
  -- The column's comment is left to the parent-password migration, which
  -- rewrites it on every run of the `all` chain; the mode id's comment
  -- below names 'labelling_pin'.

  -- 2. The mode id. Read from the catalog first, so a re-run adds nothing.
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'pilot.session_tokens'::regclass and attname = 'labelling_mode_id' and not attisdropped
  ) then
    alter table pilot.session_tokens add column labelling_mode_id uuid null;
    comment on column pilot.session_tokens.labelling_mode_id is
      'Set exactly when sign_in_method = labelling_pin (a labelling-only session on a shared tablet, PUNCH-1 item 4): the labelling mode this row belongs to. Every row a switch of labeller mints in one mode carries the same id, and the code copies the same end time onto it. Null on every other session.';
  end if;

  -- 3. A mode id exactly when the row is a labelling session. Written so a
  -- null method counts as "not a labelling session": a bare
  -- (sign_in_method = 'labelling_pin') would be null there, and a check
  -- passes on null.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.session_tokens'::regclass
       and conname = 'pilot_session_tokens_labelling_mode_pair_check'
  ) then
    alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_mode_pair_check
      check ((labelling_mode_id is not null) = (sign_in_method is not null and sign_in_method = 'labelling_pin'));
  end if;

  -- 4. A labelling row starts no later than now and lasts at most 60 minutes
  -- from its own start (H7). now() here is the writing transaction's start,
  -- the same clock as created_at's default: 4a-1 takes both times from the
  -- database, never from the app's clock.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.session_tokens'::regclass
       and conname = 'pilot_session_tokens_labelling_hour_check'
  ) then
    alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_hour_check
      check (labelling_mode_id is null or (created_at <= now() and expires_at <= created_at + interval '60 minutes'));
  end if;

  -- 5. A labelling row's own key (4a-m-Q2 A): a build older than 4a-1
  -- hashes the cookie and compares by equality, so it never matches a key
  -- that begins 'labelling:'.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'pilot.session_tokens'::regclass
       and conname = 'pilot_session_tokens_labelling_token_key_check'
  ) then
    alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_token_key_check
      check (labelling_mode_id is null or token_hash like 'labelling:%');
  end if;

  -- 6. One labeller at a time per mode: at most one unrevoked row per mode
  -- id. A switch revokes the current row and mints the next in one
  -- transaction.
  if to_regclass('pilot.idx_pilot_session_tokens_labelling_mode_live') is null then
    create unique index idx_pilot_session_tokens_labelling_mode_live
      on pilot.session_tokens (labelling_mode_id)
      where labelling_mode_id is not null and revoked_at is null;
  end if;
end
$labelling_mode_sessions$;
