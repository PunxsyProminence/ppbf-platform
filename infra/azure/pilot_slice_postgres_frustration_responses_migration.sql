-- Frustration responses (pilot.frustration_responses). Lane FRUST-1, PR
-- FRUST-1a: core capabilities CAP-J-004 and CAP-G-010, both "Frustration
-- response" (PRODUCT_CAPABILITIES.json, domains J and G), one record built
-- once. Plan docs/current/FRUST1_PLAN.md; OVERWATCH GO on #2505.
--
-- WHAT THIS IS: a coach's entry, in the moment or after a session, about how
-- one athlete responded to frustration -- what set it off, one plain word for
-- how they responded, and, in the coach's own words, how and what it took to
-- get back to work. The coach observes and judges. Nothing here scores,
-- counts, trends or labels anything: no trait, no mental-health or
-- personality finding, no AI.
--
-- WHAT THIS IS NOT: a behaviour observation (nothing here reaches the pattern
-- and lesson evaluators), a coach note on the shared pilot.coach_observations
-- bus, a session staff note or a recognition. No existing table is altered and
-- no existing reader joins this one (FRUST1_PLAN.md section 2).
--
-- WHO READS AND WRITES: staff only -- coach, organization_admin and admin of
-- this gym, for an athlete they may reach (the route enforces the reach;
-- OD-2026-10-10-003 ruling 3, OD-2026-10-17-022 ruling 2). No athlete, family
-- or public surface reads it. The database checks the writer here: an active
-- seat in this gym, in the role the row records, on a live account.
--
-- ONE GYM, ONE CHILD: the athlete reference is composite over
-- (organization_id, athlete_id), so an entry cannot name another gym's child.
--
-- AN ENTRY IS FIXED ONCE WRITTEN. The only change after insert is the author
-- hiding it: removed_at, stamped now() here, once, with removed_by_account_id,
-- which must be the author, still holding a live staff seat in this gym. A
-- correction is a new entry. A direct DELETE is refused; one that
-- arrives as a cascade (the athlete or the gym going) runs from inside another
-- trigger and goes through, so erasing an athlete still works. An account
-- purge nulls author_account_id and removed_by_account_id (on delete set null,
-- the goal-links pattern, OVERWATCH on #2505), so it is never blocked: that
-- cascade update may change nothing else.
--
-- NOT FOR A DELETED CHILD, NOT ABOUT ONESELF: an entry is refused for an
-- athlete whose record is soft-deleted, and from an account linked to the very
-- athlete it is about (an athlete login that also holds a staff seat).
--
-- THE DATABASE KEEPS THE TIMES: created_at and removed_at are stamped here,
-- whatever the writer sent. observed_on (the day it happened) is the coach's,
-- and may not be later than tomorrow (slack for the gym's time zone).
--
-- DEPENDS ON pilot.organizations, pilot.accounts (with deleted_at, from the
-- data-retention-deletion migration), pilot.organization_memberships,
-- pilot.athletes. Idempotent: if-not-exists throughout, the guard is
-- create-or-replace, and the trigger is dropped-and-created by name. No begin;
-- or commit; here: the runner opens the transaction.

do $$
begin
  if to_regclass('pilot.athletes') is null
     or to_regclass('pilot.organization_memberships') is null
     or not exists (
       select 1 from information_schema.columns
        where table_schema = 'pilot' and table_name = 'accounts' and column_name = 'deleted_at'
     ) then
    raise exception 'FRUSTRATION_RESPONSES_NOT_READY: apply the base schema and the data-retention-deletion migration first';
  end if;
end $$;

create table if not exists pilot.frustration_responses (
  organization_id    text not null,
  entry_id           uuid not null,
  athlete_id         text not null,
  observed_on        date not null,
  set_off_by         text not null,
  response_word      text not null,
  response_note      text null,
  back_to_work       text null,
  author_account_id  text null,
  author_role        text not null,
  created_at         timestamptz not null default now(),
  removed_at         timestamptz null,
  removed_by_account_id text null,
  constraint pilot_frustration_responses_pkey primary key (organization_id, entry_id),
  constraint pilot_frustration_responses_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_frustration_responses_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_frustration_responses_author_fk
    foreign key (author_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_frustration_responses_removed_by_fk
    foreign key (removed_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_frustration_responses_author_role_check
    check (author_role in ('coach', 'organization_admin', 'admin')),
  -- What the coach saw, in plain words: never a trait, a mood label or a
  -- finding (FRUST1_PLAN.md section 3).
  constraint pilot_frustration_responses_word_check
    check (response_word in ('kept_working', 'went_quiet', 'showed_it', 'rushed_or_forced', 'stepped_away', 'something_else')),
  -- The coach's words: said, and kept short. The whitespace set matches a
  -- JavaScript .trim(), as the training-attempt-partials checks do. The two
  -- optional fields are absent (null) or said, never blank.
  constraint pilot_frustration_responses_set_off_by_check
    check (length(btrim(set_off_by, E' \t\n\r')) > 0 and length(set_off_by) <= 500),
  constraint pilot_frustration_responses_response_note_check
    check (response_note is null or (length(btrim(response_note, E' \t\n\r')) > 0 and length(response_note) <= 500)),
  constraint pilot_frustration_responses_back_to_work_check
    check (back_to_work is null or (length(btrim(back_to_work, E' \t\n\r')) > 0 and length(back_to_work) <= 500))
);

-- One child's live entries, newest day first.
create index if not exists idx_frustration_responses_live_athlete
  on pilot.frustration_responses(organization_id, athlete_id, observed_on desc, created_at desc)
  where removed_at is null;

create or replace function pilot.frustration_responses_guard()
returns trigger
language plpgsql
as $frustration_responses_guard$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'FRUSTRATION_RESPONSE_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_frustration_responses_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.author_account_id is null or not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.author_account_id and om.organization_id = new.organization_id
         and om.active_flag and om.role = new.author_role
         and a.active_flag and a.deleted_at is null
    ) then
      raise exception 'FRUSTRATION_RESPONSE_WRITER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_frustration_responses_writer_of_this_gym';
    end if;
    if exists (
      select 1 from pilot.accounts a
       where a.account_id = new.author_account_id and a.athlete_id = new.athlete_id
    ) then
      raise exception 'FRUSTRATION_RESPONSE_NOT_ABOUT_ONESELF'
        using errcode = '23514', constraint = 'pilot_frustration_responses_not_about_oneself';
    end if;
    if not exists (
      select 1 from pilot.athletes ath
       where ath.organization_id = new.organization_id and ath.athlete_id = new.athlete_id
         and ath.deleted_at is null
    ) then
      raise exception 'FRUSTRATION_RESPONSE_ATHLETE_IS_LIVE'
        using errcode = '23514', constraint = 'pilot_frustration_responses_athlete_is_live';
    end if;
    if new.observed_on > current_date + 1 then
      raise exception 'FRUSTRATION_RESPONSE_NOT_IN_THE_FUTURE'
        using errcode = '23514', constraint = 'pilot_frustration_responses_observed_on';
    end if;
    if new.removed_at is not null or new.removed_by_account_id is not null then
      raise exception 'FRUSTRATION_RESPONSE_IS_BORN_LIVE'
        using errcode = '23514', constraint = 'pilot_frustration_responses_born_live';
    end if;
    new.created_at := now();
    return new;
  end if;

  -- UPDATE from inside another trigger: only an account removal's set null.
  if pg_trigger_depth() > 1 then
    if (new.organization_id, new.entry_id, new.athlete_id, new.observed_on, new.set_off_by,
        new.response_word, new.response_note, new.back_to_work, new.author_role,
        new.created_at, new.removed_at)
       is not distinct from
       (old.organization_id, old.entry_id, old.athlete_id, old.observed_on, old.set_off_by,
        old.response_word, old.response_note, old.back_to_work, old.author_role,
        old.created_at, old.removed_at)
       and (new.author_account_id is not distinct from old.author_account_id or new.author_account_id is null)
       and (new.removed_by_account_id is not distinct from old.removed_by_account_id or new.removed_by_account_id is null) then
      return new;
    end if;
    raise exception 'FRUSTRATION_RESPONSE_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_frustration_responses_cascade_detaches_only';
  end if;

  if old.removed_at is not null then
    raise exception 'FRUSTRATION_RESPONSE_REMOVAL_IS_FINAL'
      using errcode = '23514', constraint = 'pilot_frustration_responses_removal_final';
  end if;

  -- Only the removal changes after insert.
  if new.removed_at is null
     or (new.organization_id, new.entry_id, new.athlete_id, new.observed_on, new.set_off_by,
         new.response_word, new.response_note, new.back_to_work, new.author_account_id,
         new.author_role, new.created_at)
        is distinct from
        (old.organization_id, old.entry_id, old.athlete_id, old.observed_on, old.set_off_by,
         old.response_word, old.response_note, old.back_to_work, old.author_account_id,
         old.author_role, old.created_at) then
    raise exception 'FRUSTRATION_RESPONSE_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_frustration_responses_fixed';
  end if;

  -- The author, and only the author, hides an entry, from a live staff seat
  -- in this gym (the role may have changed since they wrote it).
  if new.removed_by_account_id is null
     or new.removed_by_account_id is distinct from old.author_account_id
     or not exists (
       select 1 from pilot.organization_memberships om
         join pilot.accounts a on a.account_id = om.account_id
        where om.account_id = new.removed_by_account_id and om.organization_id = new.organization_id
          and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
          and a.active_flag and a.deleted_at is null
     ) then
    raise exception 'FRUSTRATION_RESPONSE_ONLY_THE_AUTHOR_REMOVES'
      using errcode = '23514', constraint = 'pilot_frustration_responses_only_the_author_removes';
  end if;

  new.removed_at := now();
  return new;
end;
$frustration_responses_guard$;

drop trigger if exists trg_frustration_responses_guard on pilot.frustration_responses;
create trigger trg_frustration_responses_guard
  before insert or update or delete on pilot.frustration_responses
  for each row execute function pilot.frustration_responses_guard();

comment on table pilot.frustration_responses is
  'FRUST-1 (CAP-J-004, CAP-G-010): a coach''s entry on how one athlete responded to frustration -- what set it off, one plain response word, and in the coach''s words how and what it took to get back to work. Staff only; fixed once written; only the author may hide it; nothing counts, scores or labels it.';
