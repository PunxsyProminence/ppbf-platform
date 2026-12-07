-- Goal links (core capability CAP-C-012, goal overlap; lane GOAL-1, PR GOAL-1a;
-- plan docs/current/GOAL1_PLAN.md, OVERWATCH GO on #2486).
--
-- WHAT THIS IS: a coach's record that some of one athlete's goals are worked on
-- together, and which of them leads. One row per goal in a link; the rows that
-- share link_id are one link. A goal is either one of the athlete's own goals
-- (pilot.goals) or a family goal (pilot.family_goals), named by id.
--
-- WHAT THIS IS NOT: a change to any goal. No goal's text, status, progress or
-- date is read from here or written through here; the athlete still writes the
-- athlete's goals and a family still writes its own. A link blocks nothing and
-- nobody but the coach reads it (GOAL1_PLAN.md section 4).
--
-- ONE GYM, ONE CHILD. Every reference is composite over (organization_id, ...),
-- so a row cannot name another gym's goal or child; the guard below also
-- refuses a goal that is not this row's athlete's, and a link that would span
-- two athletes.
--
-- THE WRITER IS A COACH OF THIS GYM: an active coach seat on a live account,
-- checked on every insert and change, the same seat check pilot.family_goals
-- makes (family_goals migration, "THE ROLE COMES FROM THE MEMBERSHIP").
--
-- NOTHING IS HARD-DELETED. Unlinking stamps unlinked_at; an unlinked row never
-- changes again. A direct DELETE is refused; one that arrives as a cascade (its
-- goal, athlete or gym going) runs from inside another trigger and goes through.
-- A cascade UPDATE (an account removed) may only null that account's columns.
--
-- THE DATABASE KEEPS THE TIMES: created_at, updated_at and unlinked_at are
-- stamped now() here, whatever the writer sent.
--
-- DEPENDS ON pilot.organizations, pilot.accounts, pilot.organization_memberships,
-- pilot.athletes, pilot.goals, pilot.family_goals.
-- Idempotent: if-not-exists throughout, the guard is create-or-replace, and the
-- trigger is dropped-and-created by name. No change to any existing table. No
-- begin;/commit; here: the runner opens the transaction.

create table if not exists pilot.goal_links (
  organization_id        text not null,
  member_id              uuid not null default gen_random_uuid(),
  link_id                uuid not null,
  athlete_id             text not null,
  athlete_goal_id        text null,
  family_goal_id         uuid null,
  is_lead                boolean not null default false,
  created_by_account_id  text null,
  created_by_role        text not null,
  created_at             timestamptz not null default now(),
  updated_by_account_id  text null,
  updated_at             timestamptz null,
  unlinked_at            timestamptz null,
  constraint pilot_goal_links_pkey primary key (organization_id, member_id),
  constraint pilot_goal_links_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_goal_links_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_goal_links_athlete_goal_fk
    foreign key (organization_id, athlete_goal_id)
    references pilot.goals(organization_id, goal_id) on delete cascade,
  constraint pilot_goal_links_family_goal_fk
    foreign key (organization_id, family_goal_id)
    references pilot.family_goals(organization_id, goal_id) on delete cascade,
  constraint pilot_goal_links_created_by_fk
    foreign key (created_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_goal_links_updated_by_fk
    foreign key (updated_by_account_id) references pilot.accounts(account_id) on delete set null,
  -- Exactly one goal per row.
  constraint pilot_goal_links_one_goal_check
    check (num_nonnulls(athlete_goal_id, family_goal_id) = 1),
  constraint pilot_goal_links_created_by_role_check
    check (created_by_role = 'coach'),
  -- A change (and so an unlink) carries its time.
  constraint pilot_goal_links_changed_at_check
    check ((updated_by_account_id is null or updated_at is not null)
           and (unlinked_at is null or updated_at is not null))
);

-- A goal is in at most one live link; a live link has at most one lead.
create unique index if not exists uq_goal_links_live_athlete_goal
  on pilot.goal_links(organization_id, athlete_goal_id)
  where unlinked_at is null and athlete_goal_id is not null;
create unique index if not exists uq_goal_links_live_family_goal
  on pilot.goal_links(organization_id, family_goal_id)
  where unlinked_at is null and family_goal_id is not null;
create unique index if not exists uq_goal_links_live_lead
  on pilot.goal_links(organization_id, link_id)
  where unlinked_at is null and is_lead;
-- One child's live links.
create index if not exists idx_goal_links_live_athlete
  on pilot.goal_links(organization_id, athlete_id, link_id)
  where unlinked_at is null;

create or replace function pilot.goal_links_guard()
returns trigger
language plpgsql
as $goal_links_guard$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'GOAL_LINK_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_goal_links_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.created_by_account_id is null or not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
         and om.active_flag and om.role = 'coach'
         and a.active_flag and a.deleted_at is null
    ) then
      raise exception 'GOAL_LINK_WRITER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_goal_links_writer_of_this_gym';
    end if;
    -- The goal is this row's athlete's; a family goal is not retired.
    if (new.athlete_goal_id is not null and not exists (
          select 1 from pilot.goals g
           where g.organization_id = new.organization_id and g.goal_id = new.athlete_goal_id
             and g.athlete_id = new.athlete_id))
       or (new.family_goal_id is not null and not exists (
          select 1 from pilot.family_goals f
           where f.organization_id = new.organization_id and f.goal_id = new.family_goal_id
             and f.athlete_id = new.athlete_id and f.retired_at is null)) then
      raise exception 'GOAL_LINK_GOAL_OF_THIS_ATHLETE'
        using errcode = '23514', constraint = 'pilot_goal_links_goal_of_athlete';
    end if;
    -- A link is one athlete's, and an ended link takes no new goal.
    if exists (
      select 1 from pilot.goal_links l
       where l.organization_id = new.organization_id and l.link_id = new.link_id
         and (l.athlete_id <> new.athlete_id or l.unlinked_at is not null)
    ) then
      raise exception 'GOAL_LINK_ONE_LIVE_LINK'
        using errcode = '23514', constraint = 'pilot_goal_links_one_live_link';
    end if;
    if new.updated_by_account_id is not null or new.updated_at is not null or new.unlinked_at is not null then
      raise exception 'GOAL_LINK_IS_BORN_LIVE'
        using errcode = '23514', constraint = 'pilot_goal_links_born_live';
    end if;
    new.created_at := now();
    return new;
  end if;

  -- UPDATE from inside another trigger: only an account removal's set null.
  if pg_trigger_depth() > 1 then
    if (new.organization_id, new.member_id, new.link_id, new.athlete_id, new.athlete_goal_id,
        new.family_goal_id, new.is_lead, new.created_by_role, new.created_at, new.updated_at, new.unlinked_at)
       is not distinct from
       (old.organization_id, old.member_id, old.link_id, old.athlete_id, old.athlete_goal_id,
        old.family_goal_id, old.is_lead, old.created_by_role, old.created_at, old.updated_at, old.unlinked_at)
       and (new.created_by_account_id is not distinct from old.created_by_account_id or new.created_by_account_id is null)
       and (new.updated_by_account_id is not distinct from old.updated_by_account_id or new.updated_by_account_id is null) then
      return new;
    end if;
    raise exception 'GOAL_LINK_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_goal_links_cascade_detaches_only';
  end if;

  if old.unlinked_at is not null then
    raise exception 'GOAL_LINK_UNLINK_IS_FINAL'
      using errcode = '23514', constraint = 'pilot_goal_links_unlink_final';
  end if;

  -- Only the lead mark and the unlink change after insert.
  if (new.organization_id, new.member_id, new.link_id, new.athlete_id, new.athlete_goal_id,
      new.family_goal_id, new.created_by_account_id, new.created_by_role, new.created_at)
     is distinct from
     (old.organization_id, old.member_id, old.link_id, old.athlete_id, old.athlete_goal_id,
      old.family_goal_id, old.created_by_account_id, old.created_by_role, old.created_at) then
    raise exception 'GOAL_LINK_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_goal_links_fixed';
  end if;

  if new.updated_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = new.updated_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role = 'coach'
       and a.active_flag and a.deleted_at is null
  ) then
    raise exception 'GOAL_LINK_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_goal_links_writer_of_this_gym';
  end if;

  new.updated_at := now();
  if new.unlinked_at is not null then
    new.unlinked_at := now();
  end if;
  return new;
end;
$goal_links_guard$;

drop trigger if exists trg_goal_links_guard on pilot.goal_links;
create trigger trg_goal_links_guard
  before insert or update or delete on pilot.goal_links
  for each row execute function pilot.goal_links_guard();

comment on table pilot.goal_links is
  'A coach''s links between one athlete''s overlapping goals, and the lead goal (CAP-C-012). Names goals by id; changes no goal. Read by the coach only.';
