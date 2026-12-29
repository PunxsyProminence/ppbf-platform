-- One gym's side of a login: the yearly purge may take a guardian's login off
-- what they wrote and read in ONE gym, and change nothing else.
--
-- WHY (docs/current/GYM2_PLAN.md 1c; OD-2026-12-28-002). A gym that deletes a
-- guardian whose login another gym still uses puts its guardian record on a
-- closed login of its own, and the purge deletes that one a year later. What
-- the person wrote and read in that gym still names the login that lives on.
-- In an ordinary purge the account row goes, and the foreign keys clear those
-- rows: on delete set null for a writer, on delete cascade for a read mark.
-- For a login that lives on, the purge must do the same to that gym's rows
-- itself, and four guards refuse it: they take such a change only from inside
-- another trigger, which is how a foreign key's own action arrives.
--
-- WHAT CHANGES. Four guard functions are replaced. Each keeps every rule it
-- had and gains ONE admission, used only while the transaction setting
-- pilot.one_gym_login_purge names the row's own gym AND login. Its value is
-- the text of a two-item JSON list, gym first:
--   select set_config('pilot.one_gym_login_purge',
--                     jsonb_build_array(<organization_id>, <account_id>)::text, true);
--   * pilot.family_message_reads_guard(), pilot.family_thread_reads_guard():
--     that login's read marks in that gym may be deleted.
--   * pilot.family_thread_posts_guard(): author_account_id may go from that
--     login to null in that gym; every other column stays.
--   * pilot.family_goals_guard(): created_by_account_id and
--     updated_by_account_id may each stay, or go from that login to null in
--     that gym; every other column stays, updated_at included.
-- JSON, not two values joined by a mark, so no gym and login can be written so
-- as to read as another pair. The value is compared as text and never parsed,
-- so a wrong one is refused as if nothing were set.
-- Each body carries the marker ONE_GYM_LOGIN_PURGE for this runner, and for the
-- purge to check before it relies on the admission.
--
-- WHY THESE FOUR. They are the guarded tables a person whose only role in the
-- gym is parent can have rows in. The other guarded tables that name an account
-- take rows only from staff; oneGymLoginPurge.pg.test.ts lists them. Replies
-- to a gym message (family_message_replies) already let the author be cleared.
--
-- WHAT DOES NOT CHANGE. No row, column, check, index or trigger. Nothing sets
-- this value yet: the purge learns to in its own change. No code in app or src
-- may set it (the same test).
--
-- Requires family-message-reads, family-goals and family-threads; the `all`
-- chain runs them first. Re-applying one of those puts its older guard back,
-- and this one must follow. Idempotent: create or replace function. No
-- `begin;`/`commit;`: the runner
-- (apps/web/scripts/pilot-apply-one-gym-login-purge-migration.mjs) opens the
-- transaction.

-- pilot_slice_postgres_family_message_reads_migration.sql's, word for word, with the one
-- admission.
create or replace function pilot.family_message_reads_guard()
returns trigger
language plpgsql
as $family_message_reads_guard$
begin
  if tg_op = 'DELETE' then
    -- ONE_GYM_LOGIN_PURGE: the purge clears this login's marks in this gym.
    if pg_trigger_depth() = 1
       and coalesce(current_setting('pilot.one_gym_login_purge', true), '')
           <> jsonb_build_array(old.organization_id, old.reader_account_id)::text then
      raise exception 'FAMILY_MESSAGE_READ_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_family_message_reads_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Missing keys are left to NOT NULL, so they are not reported as a wrong note.
    if new.organization_id is null or new.note_id is null then
      return new;
    end if;
    if not exists (
      select 1 from pilot.coach_observations co
       where co.organization_id = new.organization_id
         and co.note_id = new.note_id
         and co.note_type = 'parent_message'
    ) then
      raise exception 'FAMILY_MESSAGE_READ_NOT_OF_A_PARENT_MESSAGE'
        using errcode = '23514', constraint = 'pilot_family_message_reads_parent_message';
    end if;
    return new;
  end if;

  -- UPDATE: never. The first read is the record (Q-B A).
  raise exception 'FAMILY_MESSAGE_READ_IS_NOT_CHANGED'
    using errcode = '23514', constraint = 'pilot_family_message_reads_first_read_kept';
end;
$family_message_reads_guard$;

-- pilot_slice_postgres_family_threads_migration.sql's, word for word, with the one
-- admission.
create or replace function pilot.family_thread_posts_guard()
returns trigger
language plpgsql
as $family_thread_posts_guard$
declare
  opening record;
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'FAMILY_THREAD_POST_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_family_thread_posts_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Missing keys are left to NOT NULL, and a role outside the list to the
    -- role check, so each is reported by its own name.
    if new.organization_id is null or new.post_id is null or new.thread_id is null
       or new.athlete_id is null or new.author_role is null
       or new.author_role not in ('parent', 'coach', 'organization_admin', 'admin') then
      return new;
    end if;
    new.created_at := clock_timestamp();
    -- Every post is written by someone. Only the account's removal, later,
    -- may take the author away (D-9).
    if new.author_account_id is null then
      raise exception 'FAMILY_THREAD_POST_NEEDS_AN_AUTHOR'
        using errcode = '23514', constraint = 'pilot_family_thread_posts_author_required';
    end if;

    if new.author_role = 'parent' then
      -- A guardian of THIS child in this gym, on a live account (the same
      -- join as guardianAccess.ts; the 18 rule is the application's).
      if not exists (
        select 1 from pilot.parents p
          join pilot.guardian_links gl
            on gl.organization_id = p.organization_id and gl.parent_id = p.parent_id
          join pilot.accounts a on a.account_id = p.account_id
         where p.organization_id = new.organization_id and p.account_id = new.author_account_id
           and gl.athlete_id = new.athlete_id
           and a.active_flag and a.deleted_at is null
      ) then
        raise exception 'FAMILY_THREAD_POST_GUARDIAN_OF_THIS_CHILD'
          using errcode = '23514', constraint = 'pilot_family_thread_posts_guardian_of_child';
      end if;
    elsif not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.author_account_id and om.organization_id = new.organization_id
         and om.active_flag and om.role = new.author_role
         and a.active_flag and a.deleted_at is null
    ) then
      raise exception 'FAMILY_THREAD_POST_STAFF_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_family_thread_posts_staff_of_this_gym';
    end if;

    -- An opening post: the opening check has already said it is a guardian's.
    if new.post_id = new.thread_id then
      return new;
    end if;

    -- The thread, about this child, already stored. Not left to the thread
    -- foreign key: that looks only at the end of the statement, after this
    -- guard has passed rows the rules below were never applied to.
    select p.thread_id, p.author_account_id
      into opening
      from pilot.family_thread_posts p
     where p.organization_id = new.organization_id and p.post_id = new.thread_id
       and p.athlete_id = new.athlete_id;
    if not found then
      raise exception 'FAMILY_THREAD_POST_THREAD_NOT_FOUND'
        using errcode = '23503', constraint = 'pilot_family_thread_posts_thread_fk';
    end if;
    if opening.thread_id <> new.thread_id then
      raise exception 'FAMILY_THREAD_POST_UNDER_AN_OPENING_POST'
        using errcode = '23514', constraint = 'pilot_family_thread_posts_under_opening';
    end if;
    -- A guardian writes again only in the thread they opened (Q2 A). A thread
    -- whose opener's account has gone takes no more guardian posts.
    if new.author_role = 'parent'
       and (opening.author_account_id is null or opening.author_account_id <> new.author_account_id) then
      raise exception 'FAMILY_THREAD_POST_GUARDIAN_OWN_THREAD_ONLY'
        using errcode = '23514', constraint = 'pilot_family_thread_posts_own_thread';
    end if;
    return new;
  end if;

  -- ONE_GYM_LOGIN_PURGE: the purge takes this login's name off its post in this
  -- gym, and nothing else moves.
  if old.author_account_id is not null and new.author_account_id is null
     and coalesce(current_setting('pilot.one_gym_login_purge', true), '')
         = jsonb_build_array(old.organization_id, old.author_account_id)::text
     and to_jsonb(new) - 'author_account_id' = to_jsonb(old) - 'author_account_id' then
    return new;
  end if;

  -- UPDATE: only the author's removal.
  if new.organization_id is distinct from old.organization_id
     or new.post_id is distinct from old.post_id
     or new.thread_id is distinct from old.thread_id
     or new.athlete_id is distinct from old.athlete_id
     or new.author_role is distinct from old.author_role
     or new.post_text is distinct from old.post_text
     or new.created_at is distinct from old.created_at
     or (new.author_account_id is distinct from old.author_account_id
         and (new.author_account_id is not null or pg_trigger_depth() = 1))
  then
    raise exception 'FAMILY_THREAD_POST_IS_APPEND_ONLY'
      using errcode = '23514', constraint = 'pilot_family_thread_posts_append_only';
  end if;
  return new;
end;
$family_thread_posts_guard$;

-- pilot_slice_postgres_family_threads_migration.sql's, word for word, with the one
-- admission.
create or replace function pilot.family_thread_reads_guard()
returns trigger
language plpgsql
as $family_thread_reads_guard$
declare
  post record;
begin
  if tg_op = 'DELETE' then
    -- ONE_GYM_LOGIN_PURGE: the purge clears this login's marks in this gym.
    if pg_trigger_depth() = 1
       and coalesce(current_setting('pilot.one_gym_login_purge', true), '')
           <> jsonb_build_array(old.organization_id, old.reader_account_id)::text then
      raise exception 'FAMILY_THREAD_READ_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_family_thread_reads_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.organization_id is null or new.post_id is null or new.reader_account_id is null
       or new.reader_role is null
       or new.reader_role not in ('parent', 'coach', 'organization_admin', 'admin') then
      return new;
    end if;
    new.first_read_at := clock_timestamp();

    select p.author_role, p.athlete_id, o.author_account_id as opener_account_id
      into post
      from pilot.family_thread_posts p
      join pilot.family_thread_posts o
        on o.organization_id = p.organization_id and o.post_id = p.thread_id
     where p.organization_id = new.organization_id and p.post_id = new.post_id;
    -- The post already stored; not left to the foreign key (see the posts guard).
    if not found then
      raise exception 'FAMILY_THREAD_READ_POST_NOT_FOUND'
        using errcode = '23503', constraint = 'pilot_family_thread_reads_post_fk';
    end if;

    if new.reader_role = 'parent' then
      -- The guardian who opened the thread, reading what staff wrote in it,
      -- while still a guardian of the child on a live account.
      if post.author_role = 'parent' or post.opener_account_id is distinct from new.reader_account_id then
        raise exception 'FAMILY_THREAD_READ_GUARDIAN_READS_STAFF_IN_OWN_THREAD'
          using errcode = '23514', constraint = 'pilot_family_thread_reads_guardian_own_thread';
      end if;
      if not exists (
        select 1 from pilot.parents pa
          join pilot.guardian_links gl
            on gl.organization_id = pa.organization_id and gl.parent_id = pa.parent_id
          join pilot.accounts a on a.account_id = pa.account_id
         where pa.organization_id = new.organization_id and pa.account_id = new.reader_account_id
           and gl.athlete_id = post.athlete_id
           and a.active_flag and a.deleted_at is null
      ) then
        raise exception 'FAMILY_THREAD_READ_GUARDIAN_OF_THIS_CHILD'
          using errcode = '23514', constraint = 'pilot_family_thread_reads_guardian_of_child';
      end if;
      return new;
    end if;

    -- Staff, reading what a guardian wrote, through an active seat here.
    if post.author_role <> 'parent' then
      raise exception 'FAMILY_THREAD_READ_STAFF_READS_GUARDIAN_POSTS'
        using errcode = '23514', constraint = 'pilot_family_thread_reads_staff_reads_guardian';
    end if;
    if not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.reader_account_id and om.organization_id = new.organization_id
         and om.active_flag and om.role = new.reader_role
         and a.active_flag and a.deleted_at is null
    ) then
      raise exception 'FAMILY_THREAD_READER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_family_thread_reads_reader_of_this_gym';
    end if;
    return new;
  end if;

  -- UPDATE: never. The first read is the record.
  raise exception 'FAMILY_THREAD_READ_IS_NOT_CHANGED'
    using errcode = '23514', constraint = 'pilot_family_thread_reads_first_read_kept';
end;
$family_thread_reads_guard$;

-- pilot_slice_postgres_family_goals_migration.sql's, word for word, with the one
-- admission.
create or replace function pilot.family_goals_guard()
returns trigger
language plpgsql
as $family_goals_guard$
declare
  one_gym_login text := coalesce(current_setting('pilot.one_gym_login_purge', true), '');
  writer_columns constant text[] := array['created_by_account_id', 'updated_by_account_id'];
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'FAMILY_GOAL_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_family_goals_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- A goal nobody wrote would be no guardian's and look like staff's.
    if new.created_by_account_id is null then
      raise exception 'FAMILY_GOAL_NAMES_ITS_AUTHOR'
        using errcode = '23514', constraint = 'pilot_family_goals_author_named';
    end if;
    -- The author holds that role in this gym, through an active seat on a
    -- live account. A role outside the allowed list is left to the role
    -- check, which names itself.
    if new.created_by_role in ('parent', 'coach', 'organization_admin', 'admin') and not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
         and om.active_flag and om.role = new.created_by_role
         and a.active_flag and a.deleted_at is null
    ) then
      raise exception 'FAMILY_GOAL_WRITER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_family_goals_writer_of_this_gym';
    end if;
    -- Born unedited: the first editor is whoever first changes it.
    if new.updated_by_account_id is not null or new.updated_by_role is not null then
      raise exception 'FAMILY_GOAL_IS_BORN_UNEDITED'
        using errcode = '23514', constraint = 'pilot_family_goals_born_unedited';
    end if;
    new.created_at := now();
    new.updated_at := now();
    if new.completed_at is not null then
      new.completed_at := now();
    end if;
    if new.retired_at is not null then
      new.retired_at := now();
    end if;
    return new;
  end if;

  -- UPDATE from inside another trigger: only the account-removal set null of
  -- a writer column passes; nothing else changes that way.
  if pg_trigger_depth() > 1 then
    if (new.organization_id, new.goal_id, new.athlete_id, new.title, new.support_action, new.target_date,
        new.state, new.completed_at, new.retired_at, new.created_by_role, new.updated_by_role,
        new.created_at, new.updated_at)
       is not distinct from
       (old.organization_id, old.goal_id, old.athlete_id, old.title, old.support_action, old.target_date,
        old.state, old.completed_at, old.retired_at, old.created_by_role, old.updated_by_role,
        old.created_at, old.updated_at)
       and (new.created_by_account_id is not distinct from old.created_by_account_id or new.created_by_account_id is null)
       and (new.updated_by_account_id is not distinct from old.updated_by_account_id or new.updated_by_account_id is null) then
      return new;
    end if;
    raise exception 'FAMILY_GOAL_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_family_goals_cascade_detaches_only';
  end if;

  -- ONE_GYM_LOGIN_PURGE: the purge takes this login's name off its goals in
  -- this gym. Each writer column stays, or goes from that login to null; every
  -- other column stays, updated_at included.
  if one_gym_login <> ''
     and to_jsonb(new) is distinct from to_jsonb(old)
     and to_jsonb(new) - writer_columns = to_jsonb(old) - writer_columns
     and (new.created_by_account_id is not distinct from old.created_by_account_id
          or (new.created_by_account_id is null
              and one_gym_login = jsonb_build_array(old.organization_id, old.created_by_account_id)::text))
     and (new.updated_by_account_id is not distinct from old.updated_by_account_id
          or (new.updated_by_account_id is null
              and one_gym_login = jsonb_build_array(old.organization_id, old.updated_by_account_id)::text)) then
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id
     or new.goal_id is distinct from old.goal_id
     or new.athlete_id is distinct from old.athlete_id then
    raise exception 'FAMILY_GOAL_DOES_NOT_MOVE'
      using errcode = '23514', constraint = 'pilot_family_goals_fixed_child';
  end if;

  if new.created_by_account_id is distinct from old.created_by_account_id
     or new.created_by_role is distinct from old.created_by_role
     or new.created_at is distinct from old.created_at then
    raise exception 'FAMILY_GOAL_WRITER_IS_KEPT'
      using errcode = '23514', constraint = 'pilot_family_goals_fixed_writer';
  end if;

  if old.retired_at is not null then
    raise exception 'FAMILY_GOAL_RETIREMENT_IS_FINAL'
      using errcode = '23514', constraint = 'pilot_family_goals_retired_kept';
  end if;

  if old.state = 'completed' and new.state = 'completed'
     and new.completed_at is distinct from old.completed_at then
    raise exception 'FAMILY_GOAL_COMPLETION_TIME_IS_KEPT'
      using errcode = '23514', constraint = 'pilot_family_goals_completed_kept';
  end if;

  if new.updated_by_account_id is null or new.updated_by_role is null then
    raise exception 'FAMILY_GOAL_CHANGE_NAMES_ITS_EDITOR'
      using errcode = '23514', constraint = 'pilot_family_goals_editor_named';
  end if;
  if new.updated_by_role in ('parent', 'coach', 'organization_admin', 'admin') and not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = new.updated_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role = new.updated_by_role
       and a.active_flag and a.deleted_at is null
  ) then
    raise exception 'FAMILY_GOAL_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_family_goals_writer_of_this_gym';
  end if;
  -- A guardian changes only a goal they wrote (PH-06 Q-2 A).
  if new.updated_by_role = 'parent'
     and (old.created_by_role is distinct from 'parent'
          or old.created_by_account_id is distinct from new.updated_by_account_id) then
    raise exception 'FAMILY_GOAL_GUARDIAN_EDITS_OWN'
      using errcode = '23514', constraint = 'pilot_family_goals_guardian_edits_own';
  end if;

  -- The times are the database's: a first completion or retirement is now.
  if old.completed_at is null and new.completed_at is not null then
    new.completed_at := now();
  end if;
  if old.retired_at is null and new.retired_at is not null then
    new.retired_at := now();
  end if;
  new.updated_at := now();
  return new;
end;
$family_goals_guard$;
