-- Confidence entries (pilot.confidence_entries). Lane CONF-1, PR CONF-1a: core
-- capability CAP-J-003 "Confidence stability" (PRODUCT_CAPABILITIES.json,
-- domain J). Plan docs/current/CONF1_PLAN.md; OVERWATCH GO on #2512 (option
-- (b) only: the coach records it; Q1 = A, the athlete-side item stays in the
-- queue OD-2026-10-17-026 ruling 3 put it in).
--
-- WHAT THIS IS: a coach's dated entry on how sure of themselves one athlete
-- looked at one moment -- one plain word for the moment (before sparring,
-- after a loss, ...), one for how they looked (sure, settled, unsure, shaken,
-- hard to tell), and optionally the coach's own words on what they saw and
-- what was going on. "Stability" is for the coach to read from the entries
-- over time. Nothing here scores, counts, trends or labels anything: no
-- stability score, index, streak or arrow, no trait, no mental-health or
-- personality finding, no AI. `looked` is a word, not a number, so nothing
-- can average or total it.
--
-- WHAT THIS IS NOT: the athlete's check-in (pilot.athlete_check_ins is not
-- touched), a frustration response or a reset entry (both presume something
-- went wrong; a confidence entry before sparring does not, CONF1_PLAN.md
-- section 4), a behaviour observation (nothing here reaches the pattern and
-- lesson evaluators), a coach note on pilot.coach_observations, a session
-- staff note or a recognition. No existing table is altered and no existing
-- reader joins this one.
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
-- correction is a new entry. A direct DELETE is refused; one that arrives as a
-- cascade (the athlete or the gym going) runs from inside another trigger and
-- goes through, so erasing an athlete still works. An account purge nulls
-- author_account_id and removed_by_account_id (on delete set null, FRUST-1's
-- pattern), so it is never blocked: that cascade update may change nothing else.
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
    raise exception 'CONFIDENCE_ENTRIES_NOT_READY: apply the base schema and the data-retention-deletion migration first';
  end if;
end $$;

create table if not exists pilot.confidence_entries (
  organization_id    text not null,
  entry_id           uuid not null,
  athlete_id         text not null,
  observed_on        date not null,
  moment             text not null,
  looked             text not null,
  what_showed_it     text null,
  context_note       text null,
  author_account_id  text null,
  author_role        text not null,
  created_at         timestamptz not null default now(),
  removed_at         timestamptz null,
  removed_by_account_id text null,
  constraint pilot_confidence_entries_pkey primary key (organization_id, entry_id),
  constraint pilot_confidence_entries_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_confidence_entries_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_confidence_entries_author_fk
    foreign key (author_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_confidence_entries_removed_by_fk
    foreign key (removed_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_confidence_entries_author_role_check
    check (author_role in ('coach', 'organization_admin', 'admin')),
  -- What the coach saw at that moment, in plain words: never a trait, a mood
  -- label or a finding (CONF1_PLAN.md section 5).
  constraint pilot_confidence_entries_moment_check
    check (moment in ('before_sparring', 'after_sparring', 'before_a_bout', 'after_a_loss', 'after_a_win', 'in_training', 'something_else')),
  constraint pilot_confidence_entries_looked_check
    check (looked in ('looked_sure', 'looked_settled', 'looked_unsure', 'looked_shaken', 'hard_to_tell')),
  -- The coach's words: absent (null) or said, never blank, and kept short. The
  -- whitespace set matches a JavaScript .trim(), as FRUST-1's checks do.
  constraint pilot_confidence_entries_what_showed_it_check
    check (what_showed_it is null or (length(btrim(what_showed_it, E' \t\n\r')) > 0 and length(what_showed_it) <= 500)),
  constraint pilot_confidence_entries_context_note_check
    check (context_note is null or (length(btrim(context_note, E' \t\n\r')) > 0 and length(context_note) <= 500))
);

-- One child's live entries, newest day first.
create index if not exists idx_confidence_entries_live_athlete
  on pilot.confidence_entries(organization_id, athlete_id, observed_on desc, created_at desc)
  where removed_at is null;

create or replace function pilot.confidence_entries_guard()
returns trigger
language plpgsql
as $confidence_entries_guard$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'CONFIDENCE_ENTRY_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_confidence_entries_no_delete';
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
      raise exception 'CONFIDENCE_ENTRY_WRITER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_confidence_entries_writer_of_this_gym';
    end if;
    if exists (
      select 1 from pilot.accounts a
       where a.account_id = new.author_account_id and a.athlete_id = new.athlete_id
    ) then
      raise exception 'CONFIDENCE_ENTRY_NOT_ABOUT_ONESELF'
        using errcode = '23514', constraint = 'pilot_confidence_entries_not_about_oneself';
    end if;
    if not exists (
      select 1 from pilot.athletes ath
       where ath.organization_id = new.organization_id and ath.athlete_id = new.athlete_id
         and ath.deleted_at is null
    ) then
      raise exception 'CONFIDENCE_ENTRY_ATHLETE_IS_LIVE'
        using errcode = '23514', constraint = 'pilot_confidence_entries_athlete_is_live';
    end if;
    if new.observed_on > current_date + 1 then
      raise exception 'CONFIDENCE_ENTRY_NOT_IN_THE_FUTURE'
        using errcode = '23514', constraint = 'pilot_confidence_entries_observed_on';
    end if;
    if new.removed_at is not null or new.removed_by_account_id is not null then
      raise exception 'CONFIDENCE_ENTRY_IS_BORN_LIVE'
        using errcode = '23514', constraint = 'pilot_confidence_entries_born_live';
    end if;
    new.created_at := now();
    return new;
  end if;

  -- UPDATE from inside another trigger: only an account removal's set null.
  if pg_trigger_depth() > 1 then
    if (new.organization_id, new.entry_id, new.athlete_id, new.observed_on, new.moment,
        new.looked, new.what_showed_it, new.context_note, new.author_role,
        new.created_at, new.removed_at)
       is not distinct from
       (old.organization_id, old.entry_id, old.athlete_id, old.observed_on, old.moment,
        old.looked, old.what_showed_it, old.context_note, old.author_role,
        old.created_at, old.removed_at)
       and (new.author_account_id is not distinct from old.author_account_id or new.author_account_id is null)
       and (new.removed_by_account_id is not distinct from old.removed_by_account_id or new.removed_by_account_id is null) then
      return new;
    end if;
    raise exception 'CONFIDENCE_ENTRY_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_confidence_entries_cascade_detaches_only';
  end if;

  if old.removed_at is not null then
    raise exception 'CONFIDENCE_ENTRY_REMOVAL_IS_FINAL'
      using errcode = '23514', constraint = 'pilot_confidence_entries_removal_final';
  end if;

  -- Only the removal changes after insert.
  if new.removed_at is null
     or (new.organization_id, new.entry_id, new.athlete_id, new.observed_on, new.moment,
         new.looked, new.what_showed_it, new.context_note, new.author_account_id,
         new.author_role, new.created_at)
        is distinct from
        (old.organization_id, old.entry_id, old.athlete_id, old.observed_on, old.moment,
         old.looked, old.what_showed_it, old.context_note, old.author_account_id,
         old.author_role, old.created_at) then
    raise exception 'CONFIDENCE_ENTRY_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_confidence_entries_fixed';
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
    raise exception 'CONFIDENCE_ENTRY_ONLY_THE_AUTHOR_REMOVES'
      using errcode = '23514', constraint = 'pilot_confidence_entries_only_the_author_removes';
  end if;

  new.removed_at := now();
  return new;
end;
$confidence_entries_guard$;

drop trigger if exists trg_confidence_entries_guard on pilot.confidence_entries;
create trigger trg_confidence_entries_guard
  before insert or update or delete on pilot.confidence_entries
  for each row execute function pilot.confidence_entries_guard();

comment on table pilot.confidence_entries is
  'CONF-1 (CAP-J-003): a coach''s dated entry on how sure of themselves one athlete looked at one moment -- one plain word for the moment and one for how they looked, with the coach''s own words. Staff only; fixed once written; only the author may hide it; nothing counts, scores, trends or labels it: stability is for the coach to read from the entries over time.';
