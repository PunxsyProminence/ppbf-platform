-- Bout records (pilot.bout_records). Backbone schema proposal P8, approved
-- 2026-10-25 (docs/backbone/SCHEMA_PROPOSAL.md P8, DATA_MODEL.md section 7).
-- Lane BB-2, PR BB2-2 (plan PR #2309, OVERWATCH GO 2026-12-02).
--
-- WHAT A ROW IS. One bout one member boxed: the date, the sanctioning body,
-- competitive or developmental, the rounds (scheduled, length, completed), how
-- it ended, headgear, glove weight, how the member presented afterwards and
-- the coach's note. Methods, glove weights and bout types are USA Boxing's
-- (OD-2026-12-02-005 items 1-2; research item 8 and 10 in docs/research/
-- claude-science/2026-12-02-usab-design-items-validation.md).
--
-- THE RESULT LIVES IN ONE PLACE (plan Q5 A). A bout linked to a competition
-- entry reads the entry's result and lesson (pilot.external_competition_entries,
-- where a loss needs a lesson); it stores neither. Only an unlinked bout
-- stores its own result, with the same rule: a loss needs a lesson. Because an
-- entry holds one result, an entry links to at most one live bout; the other
-- bouts of a tournament are recorded unlinked, each with its own result.
--
-- AN OUTSIDE SUSPENSION IS RECORDED ONCE, as a P22 medical restriction
-- (pilot.medical_restrictions holds the issuer, dates, release and LBC); the
-- bout links it (restriction_id), whatever the method (a USA Boxing
-- suspension for an unsanctioned event usually follows a points bout).
-- restriction_issued answers "was one issued?" on a KO, RSC or RSC-I bout:
-- yes, no, or unknown; there a link needs "yes". Unknown never
-- reads as no. Two facts can arrive after the bout is recorded -- an unknown
-- answer becoming yes or no, and the link to the restriction -- and each
-- carries its own recorder and time, set once with it, so a later step never
-- overwrites who recorded an earlier one.
--
-- NOTHING HERE HOLDS A SAVE elsewhere. The app shows the third-knockout
-- figures and the notes; it blocks nothing.
--
-- WHO WRITES (plan PR #2309, permissions approved by OVERWATCH). A coach or a
-- gym admin records a bout. Its facts are fixed once written; a gym admin
-- (organization_admin or admin) may mark a record entered in error, with a
-- required reason; the row is kept, never deleted while its member exists.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-bout-records-migration.mjs) opens the
-- transaction itself. Idempotent: create ... if not exists.

do $$
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception 'BOUT_RECORDS_REQUIRES_PG15: server_version_num is %, and ON DELETE SET NULL (column) needs 150000 or later. Nothing was changed.',
      current_setting('server_version_num');
  end if;
  if to_regclass('pilot.medical_restrictions') is null then
    raise exception 'BOUT_RECORDS_REQUIRES_MEDICAL_RESTRICTIONS: apply medical-restrictions first';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'pilot' and table_name = 'external_competition_entries' and column_name = 'lesson_note'
  ) then
    raise exception 'BOUT_RECORDS_REQUIRES_COMPETITION_RESULTS: apply competition-results first';
  end if;
end
$$;

create table if not exists pilot.bout_records (
  organization_id          text not null references pilot.organizations(organization_id) on delete cascade,
  bout_id                  uuid not null,
  athlete_id               text not null,
  entry_id                 text null,
  bout_date                date not null,
  sanctioning_body         text not null
    constraint pilot_bout_records_sanctioning_body_check check (length(btrim(sanctioning_body)) between 1 and 200),
  bout_type                text not null
    constraint pilot_bout_records_type_check check (bout_type in ('competitive', 'developmental')),
  scheduled_rounds         smallint null
    constraint pilot_bout_records_scheduled_rounds_check check (scheduled_rounds is null or scheduled_rounds between 1 and 15),
  round_length_sec         smallint null
    constraint pilot_bout_records_round_length_check check (round_length_sec is null or round_length_sec between 30 and 300),
  rounds_completed         smallint not null
    constraint pilot_bout_records_rounds_completed_check check (
      rounds_completed between 0 and 15 and (scheduled_rounds is null or rounds_completed <= scheduled_rounds)
    ),
  method                   text not null
    constraint pilot_bout_records_method_check check (
      method in ('wp_unanimous', 'wp_split', 'rsc', 'rsc_i', 'ko', 'abd', 'dq', 'wo', 'no_show',
                 'dev_bout', 'other_non_usab')
    ),
  result                   text null
    constraint pilot_bout_records_result_check check (
      result is null or result in ('won', 'lost', 'draw', 'no_decision', 'no_contest')
    ),
  lesson_note              text not null default ''
    constraint pilot_bout_records_lesson_note_length_check check (length(lesson_note) <= 2000),
  headgear                 text not null default 'unknown'
    constraint pilot_bout_records_headgear_check check (headgear in ('yes', 'no', 'unknown')),
  glove_oz                 smallint null
    constraint pilot_bout_records_glove_check check (glove_oz is null or glove_oz in (10, 12, 16)),
  post_bout_presentation   text null
    constraint pilot_bout_records_presentation_check check (
      post_bout_presentation is null
      or post_bout_presentation in ('normal', 'slowed', 'unsteady', 'withdrawn', 'other_concern')
    ),
  coach_note               text not null default ''
    constraint pilot_bout_records_coach_note_check check (length(coach_note) <= 2000),
  restriction_issued       text null
    constraint pilot_bout_records_restriction_issued_check check (
      restriction_issued is null or restriction_issued in ('yes', 'no', 'unknown')
    ),
  restriction_answered_by_account_id text null,
  restriction_answered_at  timestamptz null,
  restriction_id           uuid null,
  restriction_linked_by_account_id text null,
  restriction_linked_at    timestamptz null,
  recorded_by_account_id   text not null,
  recorded_by_role         text not null,
  recorded_at              timestamptz not null default clock_timestamp(),
  voided_at                timestamptz null,
  voided_by_account_id     text null,
  voided_by_role           text null,
  void_reason              text null,
  updated_at               timestamptz not null default clock_timestamp(),
  primary key (organization_id, bout_id),
  constraint pilot_bout_records_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id)
    on delete cascade,
  -- If an entry is ever deleted the bout keeps its row and loses only the
  -- link (column-list form, so organization_id is left alone; see
  -- pilot_slice_postgres_scheduler_class_plan_migration.sql). No code deletes
  -- an entry today.
  constraint pilot_bout_records_entry_fk
    foreign key (organization_id, entry_id)
    references pilot.external_competition_entries(organization_id, entry_id)
    on delete set null (entry_id),
  -- A restriction is deleted only with its member or gym (P22 guard), and the
  -- bout goes with them.
  constraint pilot_bout_records_restriction_fk
    foreign key (organization_id, restriction_id)
    references pilot.medical_restrictions(organization_id, restriction_id)
    on delete cascade,
  constraint pilot_bout_records_recorded_role_check check (
    recorded_by_role in ('coach', 'organization_admin', 'admin')
  ),
  -- A linked bout reads the entry's result and lesson (plan Q5 A).
  constraint pilot_bout_records_linked_result_check check (
    entry_id is null or (result is null and lesson_note = '')
  ),
  constraint pilot_bout_records_loss_lesson_check check (
    result is distinct from 'lost' or length(btrim(lesson_note)) > 0
  ),
  -- A Dev Bout is developmental, and has no winner. It is never linked to a
  -- competition entry, whose result cannot say "no decision".
  constraint pilot_bout_records_dev_bout_check check (
    (method <> 'dev_bout' or bout_type = 'developmental')
    and (method <> 'dev_bout' or result is null or result = 'no_decision')
    and (method <> 'dev_bout' or entry_id is null)
    and (result is distinct from 'no_decision' or bout_type = 'developmental')
  ),
  -- "Was a restriction issued?" is asked on a KO, RSC or RSC-I bout only.
  constraint pilot_bout_records_restriction_asked_check check (
    (method in ('ko', 'rsc', 'rsc_i')) = (restriction_issued is not null)
  ),
  -- Any bout may link the restriction an outside body issued; where the
  -- question is asked, only after "yes".
  constraint pilot_bout_records_restriction_link_check check (
    restriction_id is null or restriction_issued is null or restriction_issued = 'yes'
  ),
  -- A later answer (unknown -> yes or no) names who gave it and when.
  constraint pilot_bout_records_restriction_answered_check check (
    (restriction_answered_by_account_id is null and restriction_answered_at is null)
    or (restriction_answered_by_account_id is not null and restriction_answered_at is not null
        and restriction_issued in ('yes', 'no'))
  ),
  constraint pilot_bout_records_restriction_linked_check check (
    (restriction_id is null and restriction_linked_by_account_id is null and restriction_linked_at is null)
    or (restriction_id is not null and restriction_linked_by_account_id is not null
        and restriction_linked_at is not null)
  ),
  constraint pilot_bout_records_void_check check (
    (voided_at is null and voided_by_account_id is null and voided_by_role is null and void_reason is null)
    or (voided_at is not null
      and voided_by_account_id is not null
      and coalesce(voided_by_role in ('organization_admin', 'admin'), false)
      and void_reason is not null
      and length(btrim(void_reason)) between 1 and 500)
  )
);

create index if not exists idx_bout_records_athlete
  on pilot.bout_records(organization_id, athlete_id, bout_date);

create unique index if not exists idx_bout_records_one_live_bout_per_entry
  on pilot.bout_records(organization_id, entry_id)
  where entry_id is not null and voided_at is null;

-- THE GUARD. Facts are fixed once written. Afterwards only three things move,
-- each once and each with its own recorder: restriction_issued from unknown to
-- yes or no; the restriction link from empty to set; the void group from empty
-- to set. The entry link
-- may only be cleared (by the foreign key when an entry is deleted). A row is
-- never deleted directly; it goes only with its member (in that cascade the
-- member's delete is already visible here). A gym with members cannot be
-- deleted (pilot.athletes' organization key has no cascade).
create or replace function pilot.bout_records_guard() returns trigger
language plpgsql as $$
declare
  gym_today date := (clock_timestamp() at time zone 'America/New_York')::date;
  entry_athlete text;
  entry_status text;
  restriction_athlete text;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from pilot.athletes a
                where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id) then
      raise exception 'BOUT_RECORD_NOT_DELETABLE: a bout record is never deleted; a gym admin marks one entered in error';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.voided_at is not null then
      raise exception 'BOUT_RECORD_INSERT_VOIDED: a bout is recorded first and marked entered in error afterwards';
    end if;
    if new.restriction_answered_by_account_id is not null then
      raise exception 'BOUT_RECORD_ANSWER_AT_INSERT: an answer given with the bout is recorded by the bout''s recorder';
    end if;
    if new.bout_date > gym_today then
      raise exception 'BOUT_RECORD_DATE_IN_FUTURE: a bout cannot be dated after today';
    end if;
    if new.entry_id is null then
      if new.result is null then
        raise exception 'BOUT_RECORD_RESULT_REQUIRED: a bout not linked to a competition entry records its own result';
      end if;
    else
      -- FOR SHARE holds the entry row until this transaction ends, so a
      -- withdrawal at the same moment waits and then sees this bout, and a
      -- bout saved while a withdrawal is pending waits and then sees it.
      select e.athlete_id, e.status into entry_athlete, entry_status
        from pilot.external_competition_entries e
       where e.organization_id = new.organization_id and e.entry_id = new.entry_id
         for share of e;
      -- An entry that does not exist in this gym is the foreign key's to report.
      if found and entry_athlete is distinct from new.athlete_id then
        raise exception 'BOUT_RECORD_ENTRY_OTHER_ATHLETE: the competition entry is for another member';
      end if;
      if found and entry_status is distinct from 'entered' then
        raise exception 'BOUT_RECORD_ENTRY_WITHDRAWN: the competition entry was withdrawn';
      end if;
    end if;
  else
    if (new.organization_id, new.bout_id, new.athlete_id, new.bout_date, new.sanctioning_body, new.bout_type,
        new.scheduled_rounds, new.round_length_sec, new.rounds_completed, new.method, new.result, new.lesson_note,
        new.headgear, new.glove_oz, new.post_bout_presentation, new.coach_note,
        new.recorded_by_account_id, new.recorded_by_role, new.recorded_at)
       is distinct from
       (old.organization_id, old.bout_id, old.athlete_id, old.bout_date, old.sanctioning_body, old.bout_type,
        old.scheduled_rounds, old.round_length_sec, old.rounds_completed, old.method, old.result, old.lesson_note,
        old.headgear, old.glove_oz, old.post_bout_presentation, old.coach_note,
        old.recorded_by_account_id, old.recorded_by_role, old.recorded_at) then
      raise exception 'BOUT_RECORD_FIXED_FIELDS: the facts of a bout are not edited; mark it entered in error and record it again';
    end if;
    -- The link is cleared only by the entry's own deletion (the foreign key's
    -- SET NULL runs after the entry row is gone, so it is no longer visible).
    if new.entry_id is distinct from old.entry_id
       and (new.entry_id is not null
            or exists (select 1 from pilot.external_competition_entries e
                        where e.organization_id = old.organization_id and e.entry_id = old.entry_id)) then
      raise exception 'BOUT_RECORD_FIXED_FIELDS: a bout''s competition entry is not changed';
    end if;
    if old.voided_at is not null
       and (new.restriction_issued, new.restriction_answered_by_account_id, new.restriction_answered_at,
            new.restriction_id, new.restriction_linked_by_account_id, new.restriction_linked_at,
            new.voided_at, new.voided_by_account_id, new.voided_by_role, new.void_reason)
           is distinct from
           (old.restriction_issued, old.restriction_answered_by_account_id, old.restriction_answered_at,
            old.restriction_id, old.restriction_linked_by_account_id, old.restriction_linked_at,
            old.voided_at, old.voided_by_account_id, old.voided_by_role, old.void_reason) then
      raise exception 'BOUT_RECORD_VOIDED: the record is marked entered in error and takes nothing more';
    end if;
    -- The UPDATE that marks a record entered in error changes nothing else
    -- (Codex review on PR #2311, the same hole here).
    if old.voided_at is null and new.voided_at is not null
       and (new.restriction_issued, new.restriction_answered_by_account_id, new.restriction_answered_at,
            new.restriction_id, new.restriction_linked_by_account_id, new.restriction_linked_at)
           is distinct from
           (old.restriction_issued, old.restriction_answered_by_account_id, old.restriction_answered_at,
            old.restriction_id, old.restriction_linked_by_account_id, old.restriction_linked_at) then
      raise exception 'BOUT_RECORD_VOID_ONLY: marking a record entered in error changes nothing else; answer or link first';
    end if;
    if new.restriction_issued is distinct from old.restriction_issued then
      if old.restriction_issued is distinct from 'unknown' then
        raise exception 'BOUT_RECORD_SET_ONCE: whether a restriction was issued is already on file';
      end if;
      if old.restriction_answered_by_account_id is not null
         or new.restriction_answered_by_account_id is null then
        raise exception 'BOUT_RECORD_ANSWER_UNSIGNED: a later answer names who gave it and when';
      end if;
    elsif (new.restriction_answered_by_account_id, new.restriction_answered_at)
          is distinct from (old.restriction_answered_by_account_id, old.restriction_answered_at) then
      raise exception 'BOUT_RECORD_SET_ONCE: the answer''s recorder changes only with the answer';
    end if;
    if old.restriction_id is not null
       and (new.restriction_id, new.restriction_linked_by_account_id, new.restriction_linked_at)
           is distinct from (old.restriction_id, old.restriction_linked_by_account_id, old.restriction_linked_at) then
      raise exception 'BOUT_RECORD_SET_ONCE: the linked restriction is already on file';
    end if;
  end if;

  if new.restriction_id is not null
     and (tg_op = 'INSERT' or old.restriction_id is null) then
    select r.athlete_id into restriction_athlete
      from pilot.medical_restrictions r
     where r.organization_id = new.organization_id and r.restriction_id = new.restriction_id;
    if found and restriction_athlete is distinct from new.athlete_id then
      raise exception 'BOUT_RECORD_RESTRICTION_OTHER_ATHLETE: the medical restriction is for another member';
    end if;
  end if;

  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_bout_records_guard on pilot.bout_records;
create trigger trg_bout_records_guard
  before insert or update or delete on pilot.bout_records
  for each row execute function pilot.bout_records_guard();

-- AN ENTRY WITH A RECORDED BOUT STAYS ENTERED (App Overwatch on PR #2312,
-- answer A). A linked bout reads its entry's result, and re-entering a
-- withdrawn entry clears that result and its lesson
-- (src/server/pilot/externalCompetition.ts). So an entry is not withdrawn
-- while a live bout links it; marking the bout entered in error releases it.
-- Nor does it move to another member or competition then: the bout would
-- read someone else's result and lesson (Codex P2 on PR #2312). Every entry
-- without a live bout is withdrawn, re-entered and edited as before
-- (OD-2026-10-05-024 item 6).
create or replace function pilot.bout_records_entry_withdraw_guard() returns trigger
language plpgsql as $$
begin
  if ((new.status = 'withdrawn' and old.status is distinct from 'withdrawn')
      or (new.athlete_id, new.competition_id) is distinct from (old.athlete_id, old.competition_id))
     and exists (select 1 from pilot.bout_records b
                  where b.organization_id = old.organization_id and b.entry_id = old.entry_id
                    and b.voided_at is null) then
    raise exception 'COMPETITION_ENTRY_HAS_BOUT: an entry with a recorded bout stays entered, for the same member and competition; mark the bout entered in error first';
  end if;
  return new;
end;
$$;

-- `create or replace trigger` (PG14+; this migration requires PG15) takes a
-- lighter lock than drop and create on this existing, busy table. To roll
-- back by hand, drop this trigger before pilot.bout_records, or every
-- withdrawal fails on the missing table.
create or replace trigger trg_external_competition_entries_bout_guard
  before update on pilot.external_competition_entries
  for each row execute function pilot.bout_records_entry_withdraw_guard();

comment on table pilot.bout_records is
  'Backbone P8 bout records. A linked bout reads its competition entry''s result; only an unlinked bout stores one, and a loss needs a lesson. An outside suspension is a linked P22 medical restriction, never a second record. Facts fixed once written; void by a gym admin; never deleted while the member exists.';
