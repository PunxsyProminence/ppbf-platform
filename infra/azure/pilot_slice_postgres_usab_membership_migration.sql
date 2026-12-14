-- USA Boxing membership on a club member (pilot.club_members). Backbone schema
-- proposal P12 as narrowed by SP-3 (docs/backbone/SCHEMA_PROPOSAL.md P12,
-- DATA_MODEL.md "Membership"). Lane BB-2, PR BB2-3 (plan PR #2309, OVERWATCH
-- GO 2026-12-02; Q1 A and Q2 A).
--
-- WHAT CHANGES. One membership row per member stays (club_members already
-- holds the type; idx_club_members_one_per_athlete). Added:
--   * membership type `masters` (D-Q20; USA Boxing's fifth type);
--   * also_masters: a 35-40 athlete may hold an athlete AND a Masters
--     membership (OD-2026-12-02-005 item 1); true only on an athlete row
--     (plan Q1 A). Null = not recorded, never "no";
--   * usab_member_id, the USA Boxing member number as printed;
--   * usab_status: active, administrative_hold, medical_suspension,
--     in_progress, suspended -- USA Boxing Rule 2.2.1's four labels as
--     reported plus PPBF's "active". Null = not recorded, never active;
--   * usab_expires_on: a membership expires on 31 December (Rule 1.2, 2026);
--   * passbook_status: with_member, sent_to_lbc, not_issued, unknown (plan Q2
--     A; default unknown, never "with member");
--   * competed_as_professional: yes, no, unknown ("competed as a professional
--     in any combat sport"); default unknown, never no;
--   * who last recorded these USA Boxing facts, and when (see THE SIGNATURE).
--
-- WHO WRITES. Coach, organization_admin and admin may edit these fields
-- (plan PR #2309 "Permissions", approved). The roster import is unchanged:
-- it sets none of these fields.
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-usab-membership-migration.mjs) opens the
-- transaction itself. Idempotent: add column if not exists; every check is
-- dropped and added again, so a re-run restores its exact definition.

do $$
begin
  if to_regclass('pilot.club_members') is null then
    raise exception 'USAB_MEMBERSHIP_REQUIRES_CLUB_MEMBERS: apply club-members first';
  end if;
end
$$;

alter table pilot.club_members add column if not exists also_masters boolean null;
alter table pilot.club_members add column if not exists usab_member_id text null;
alter table pilot.club_members add column if not exists usab_status text null;
alter table pilot.club_members add column if not exists usab_expires_on date null;
alter table pilot.club_members add column if not exists passbook_status text not null default 'unknown';
alter table pilot.club_members add column if not exists competed_as_professional text not null default 'unknown';
alter table pilot.club_members add column if not exists usab_recorded_by_account_id text null;
alter table pilot.club_members add column if not exists usab_recorded_at timestamptz null;

do $$
declare
  existing record;
begin
  -- The type check. The club-members migration's inline one carries a
  -- system-given name (club_members_membership_type_check on every database
  -- built from it). Every check naming the type vocabulary is dropped by its
  -- definition, whatever its name, and the named check admitting `masters`
  -- is added in its place.
  for existing in
    select conname from pg_constraint
     where conrelid = 'pilot.club_members'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%''non_athlete''%'
  loop
    execute format('alter table pilot.club_members drop constraint %I', existing.conname);
  end loop;
  alter table pilot.club_members add constraint pilot_club_members_membership_type_check
    check (membership_type in ('athlete', 'masters', 'non_athlete', 'junior_fitness_non_contact',
                               'adult_fitness_non_contact'));
end
$$;

alter table pilot.club_members drop constraint if exists pilot_club_members_also_masters_check;
alter table pilot.club_members add constraint pilot_club_members_also_masters_check
  check (also_masters is not true or membership_type = 'athlete');
alter table pilot.club_members drop constraint if exists pilot_club_members_usab_member_id_check;
alter table pilot.club_members add constraint pilot_club_members_usab_member_id_check
  check (usab_member_id is null or length(btrim(usab_member_id)) between 1 and 40);
alter table pilot.club_members drop constraint if exists pilot_club_members_usab_status_check;
alter table pilot.club_members add constraint pilot_club_members_usab_status_check
  check (usab_status is null or usab_status in
         ('active', 'administrative_hold', 'medical_suspension', 'in_progress', 'suspended'));
alter table pilot.club_members drop constraint if exists pilot_club_members_usab_expires_check;
alter table pilot.club_members add constraint pilot_club_members_usab_expires_check
  check (usab_expires_on is null
         or (extract(month from usab_expires_on) = 12 and extract(day from usab_expires_on) = 31));
alter table pilot.club_members drop constraint if exists pilot_club_members_passbook_check;
alter table pilot.club_members add constraint pilot_club_members_passbook_check
  check (passbook_status in ('with_member', 'sent_to_lbc', 'not_issued', 'unknown'));
alter table pilot.club_members drop constraint if exists pilot_club_members_professional_check;
alter table pilot.club_members add constraint pilot_club_members_professional_check
  check (competed_as_professional in ('yes', 'no', 'unknown'));
alter table pilot.club_members drop constraint if exists pilot_club_members_usab_recorded_check;
alter table pilot.club_members add constraint pilot_club_members_usab_recorded_check
  check ((usab_recorded_by_account_id is null) = (usab_recorded_at is null));

-- THE SIGNATURE. The database cannot know who is writing; it holds two
-- things. (1) A row carrying any recorded USA Boxing fact names a recorder
-- and a time, at insert and after every update, so the signature cannot be
-- cleared while a fact stands. (2) A write that changes a fact, or the
-- membership type (a USA Boxing type, D-Q20), carries a LATER time than the
-- one on file. The app (BB2-10) names the actor and stamps
-- clock_timestamp(), as P22 does (src/server/pilot/medicalRestrictions.ts);
-- two signed writes in one transaction stamped with now() would carry the
-- same time and the second is refused. Edits to the member's other fields
-- (name, address) are untouched; the roster import inserts none of these
-- facts and the type alone.
create or replace function pilot.club_members_usab_signed_guard() returns trigger
language plpgsql as $$
begin
  if new.usab_recorded_by_account_id is null
     and (new.also_masters is not null or new.usab_member_id is not null or new.usab_status is not null
          or new.usab_expires_on is not null or new.passbook_status <> 'unknown'
          or new.competed_as_professional <> 'unknown') then
    raise exception 'USAB_MEMBERSHIP_UNSIGNED: a recorded USA Boxing fact names who recorded it and when';
  end if;
  if tg_op = 'UPDATE'
     and (new.membership_type, new.also_masters, new.usab_member_id, new.usab_status, new.usab_expires_on,
          new.passbook_status, new.competed_as_professional)
         is distinct from
         (old.membership_type, old.also_masters, old.usab_member_id, old.usab_status, old.usab_expires_on,
          old.passbook_status, old.competed_as_professional)
     and (new.usab_recorded_at is null
          or new.usab_recorded_at <= coalesce(old.usab_recorded_at, '-infinity'::timestamptz)) then
    raise exception 'USAB_MEMBERSHIP_UNSIGNED: a changed USA Boxing fact is signed at a later time than the one on file';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_club_members_usab_signed on pilot.club_members;
create trigger trg_club_members_usab_signed
  before insert or update on pilot.club_members
  for each row execute function pilot.club_members_usab_signed_guard();

comment on column pilot.club_members.usab_status is
  'USA Boxing status as reported: active | administrative_hold | medical_suspension | in_progress | suspended (Rule 2.2.1 plus PPBF active). Null = not recorded, never active.';
comment on column pilot.club_members.passbook_status is
  'with_member | sent_to_lbc | not_issued | unknown (plan #2309 Q2 A). Default unknown, never with_member.';
comment on column pilot.club_members.competed_as_professional is
  'Competed as a professional in any combat sport: yes | no | unknown. Default unknown, never no.';
comment on column pilot.club_members.also_masters is
  'A 35-40 athlete member also holding a USA Boxing Masters membership (plan #2309 Q1 A). True only on an athlete row. Null = not recorded, never no.';
