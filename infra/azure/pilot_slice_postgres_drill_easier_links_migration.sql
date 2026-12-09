-- Drill easier links (core capability CAP-D-011, Regression Library; lane
-- EASYLINK-1, PR EASYLINK-1a; plan docs/current/EASYLINK1_PLAN.md, OVERWATCH GO
-- on #2529). Jason on #2527, 2026-12-09: "A: later lane" -- a coach or
-- organization admin links drill X to drill Y of the same gym as "an easier
-- option", with an optional note; staff only; no order beyond the links coaches
-- write.
--
-- WHAT THIS IS: one row per link, "drill Y is an easier option for drill X", in
-- one gym. drill_id and easier_drill_id are the two pilot.drill_library versions
-- that were current when the link was written; drill_lineage_id and
-- easier_lineage_id are the two drills as a whole, filled here from those rows
-- (a writer cannot send them). A link belongs to the two lineages: a new version
-- of either drill keeps it (EASYLINK1_PLAN.md section 2).
--
-- WHAT THIS IS NOT: a change to either drill. No drill row is written through
-- here. A link blocks nothing, orders nothing beyond itself and is read only by
-- the gym's coaches and organization admins (the Regression Library).
--
-- ONE GYM. Both drill keys are composite over (organization_id, drill_id), so a
-- row cannot name another gym's drill; each gym holds its own copy of the
-- reference library. They do not cascade (NO ACTION): a version row a link
-- names, live or removed, is not deleted out from under it, and
-- pilot-duplicate-reference-drills.mjs counts such a row as read and leaves that
-- copy alone (its foreign-key rule, :172-175).
--
-- THE WRITER is a coach or organization admin of this gym: an active seat of
-- that role on a live account, checked on every insert and on the removal.
--
-- NOTHING IS CHANGED AFTER INSERT EXCEPT THE REMOVAL, once. Removing stamps the
-- removed_* columns; a removed link never changes again; linking the two drills
-- again writes a new row. The guard fires on INSERT and UPDATE only: a DELETE
-- trigger here would make pilot-duplicate-reference-drills.mjs refuse every run
-- (:186-193). The app has no delete path. A cascade UPDATE (an account removed)
-- may only null that account's columns.
--
-- THE DATABASE KEEPS THE TIMES: created_at and removed_at are stamped now().
--
-- No GRANT and no RLS, as every pilot table: the organization is in every key,
-- every foreign key and every query.
--
-- DEPENDS ON pilot.organizations, pilot.accounts, pilot.organization_memberships
-- (multiorg; accounts.deleted_at from data-retention-deletion) and
-- pilot.drill_library (drill-library-v3). Idempotent: if-not-exists throughout,
-- the guard is create-or-replace, the trigger is dropped and created by name. No
-- change to any existing table. No begin;/commit;: the runner opens the
-- transaction.

create table if not exists pilot.drill_easier_links (
  organization_id        text not null,
  link_id                uuid not null default gen_random_uuid(),
  drill_id               text not null,
  easier_drill_id        text not null,
  drill_lineage_id       text not null,
  easier_lineage_id      text not null,
  note                   text null,
  created_by_account_id  text null,
  created_by_role        text not null,
  created_at             timestamptz not null default now(),
  removed_by_account_id  text null,
  removed_by_role        text null,
  removed_at             timestamptz null,
  constraint pilot_drill_easier_links_pkey primary key (organization_id, link_id),
  constraint pilot_drill_easier_links_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_drill_easier_links_drill_fk
    foreign key (organization_id, drill_id) references pilot.drill_library(organization_id, drill_id),
  constraint pilot_drill_easier_links_easier_drill_fk
    foreign key (organization_id, easier_drill_id) references pilot.drill_library(organization_id, drill_id),
  constraint pilot_drill_easier_links_created_by_fk
    foreign key (created_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_drill_easier_links_removed_by_fk
    foreign key (removed_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_drill_easier_links_created_by_role_check
    check (created_by_role in ('coach', 'organization_admin', 'admin')),
  constraint pilot_drill_easier_links_removed_by_role_check
    check (removed_by_role in ('coach', 'organization_admin', 'admin')),
  -- A drill is not an easier option for itself, in any version.
  constraint pilot_drill_easier_links_two_drills_check
    check (drill_lineage_id <> easier_lineage_id),
  -- Optional, not blank (a tab or a newline alone is blank too), at most 300.
  constraint pilot_drill_easier_links_note_check
    check (note is null or (note ~ '[^[:space:]]' and length(note) <= 300)),
  -- A removal carries its role and time together; its account may later be nulled.
  constraint pilot_drill_easier_links_removed_together_check
    check ((removed_at is null) = (removed_by_role is null)
           and (removed_by_account_id is null or removed_at is not null))
);

-- One live link per pair of drills; also serves the read of one drill's links.
create unique index if not exists uq_drill_easier_links_live_pair
  on pilot.drill_easier_links(organization_id, drill_lineage_id, easier_lineage_id)
  where removed_at is null;
-- The two drill keys, for the foreign-key checks on pilot.drill_library.
create index if not exists idx_drill_easier_links_drill
  on pilot.drill_easier_links(organization_id, drill_id);
create index if not exists idx_drill_easier_links_easier_drill
  on pilot.drill_easier_links(organization_id, easier_drill_id);

create or replace function pilot.drill_easier_links_guard()
returns trigger
language plpgsql
as $drill_easier_links_guard$
declare
  drill_row record;
  easier_row record;
begin
  if tg_op = 'INSERT' then
    -- The writer: an active coach or organization admin seat in this gym, of the
    -- row's role (organization_admin and its legacy name admin are one role), on
    -- a live account. The role list is named here as well as in the role check,
    -- so the guard alone refuses every other seat.
    if new.created_by_account_id is null or not exists (
      select 1 from pilot.organization_memberships om
        join pilot.accounts a on a.account_id = om.account_id
       where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
         and om.active_flag and a.active_flag and a.deleted_at is null
         and om.role in ('coach', 'organization_admin', 'admin')
         and (om.role = new.created_by_role
              or (om.role in ('organization_admin', 'admin') and new.created_by_role in ('organization_admin', 'admin')))
    ) then
      raise exception 'DRILL_EASIER_LINK_WRITER_OF_THIS_GYM'
        using errcode = '23514', constraint = 'pilot_drill_easier_links_writer_of_this_gym';
    end if;

    -- Both drill rows are locked FOR SHARE first, in one statement and in
    -- drill_id order (the order content import locks them FOR UPDATE), so a
    -- drill edit racing this insert waits for it rather than superseding a
    -- version between the read and the commit, and the two cannot deadlock.
    perform 1 from pilot.drill_library d
     where d.organization_id = new.organization_id and d.drill_id in (new.drill_id, new.easier_drill_id)
     order by d.drill_id
       for share;
    select d.lineage_id, d.active, d.superseded_at into drill_row
      from pilot.drill_library d
     where d.organization_id = new.organization_id and d.drill_id = new.drill_id;
    select d.lineage_id, d.active, d.superseded_at into easier_row
      from pilot.drill_library d
     where d.organization_id = new.organization_id and d.drill_id = new.easier_drill_id;
    if drill_row.lineage_id is null or easier_row.lineage_id is null then
      raise exception 'DRILL_EASIER_LINK_DRILL_OF_THIS_GYM'
        using errcode = '23503', constraint = 'pilot_drill_easier_links_drill_of_this_gym';
    end if;
    -- Both drills are a current version when the link is written.
    if not (drill_row.active and drill_row.superseded_at is null
            and easier_row.active and easier_row.superseded_at is null) then
      raise exception 'DRILL_EASIER_LINK_CURRENT_VERSION'
        using errcode = '23514', constraint = 'pilot_drill_easier_links_current_version';
    end if;
    new.drill_lineage_id := drill_row.lineage_id;
    new.easier_lineage_id := easier_row.lineage_id;

    if new.removed_by_account_id is not null or new.removed_by_role is not null or new.removed_at is not null then
      raise exception 'DRILL_EASIER_LINK_IS_BORN_LIVE'
        using errcode = '23514', constraint = 'pilot_drill_easier_links_born_live';
    end if;
    new.created_at := now();
    return new;
  end if;

  -- UPDATE from inside another trigger: only an account removal's set null.
  if pg_trigger_depth() > 1 then
    if (new.organization_id, new.link_id, new.drill_id, new.easier_drill_id, new.drill_lineage_id,
        new.easier_lineage_id, new.note, new.created_by_role, new.created_at, new.removed_by_role, new.removed_at)
       is not distinct from
       (old.organization_id, old.link_id, old.drill_id, old.easier_drill_id, old.drill_lineage_id,
        old.easier_lineage_id, old.note, old.created_by_role, old.created_at, old.removed_by_role, old.removed_at)
       and (new.created_by_account_id is not distinct from old.created_by_account_id or new.created_by_account_id is null)
       and (new.removed_by_account_id is not distinct from old.removed_by_account_id or new.removed_by_account_id is null) then
      return new;
    end if;
    raise exception 'DRILL_EASIER_LINK_CASCADE_ONLY_DETACHES'
      using errcode = '23514', constraint = 'pilot_drill_easier_links_cascade_detaches_only';
  end if;

  if old.removed_at is not null then
    raise exception 'DRILL_EASIER_LINK_REMOVAL_IS_FINAL'
      using errcode = '23514', constraint = 'pilot_drill_easier_links_removal_final';
  end if;

  -- Only the removal changes after insert.
  if new.removed_at is null
     or (new.organization_id, new.link_id, new.drill_id, new.easier_drill_id, new.drill_lineage_id,
         new.easier_lineage_id, new.note, new.created_by_account_id, new.created_by_role, new.created_at)
        is distinct from
        (old.organization_id, old.link_id, old.drill_id, old.easier_drill_id, old.drill_lineage_id,
         old.easier_lineage_id, old.note, old.created_by_account_id, old.created_by_role, old.created_at) then
    raise exception 'DRILL_EASIER_LINK_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_drill_easier_links_fixed';
  end if;

  if new.removed_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = new.removed_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and a.active_flag and a.deleted_at is null
       and om.role in ('coach', 'organization_admin', 'admin')
       and (om.role = new.removed_by_role
            or (om.role in ('organization_admin', 'admin') and new.removed_by_role in ('organization_admin', 'admin')))
  ) then
    raise exception 'DRILL_EASIER_LINK_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_drill_easier_links_writer_of_this_gym';
  end if;

  new.removed_at := now();
  return new;
end;
$drill_easier_links_guard$;

drop trigger if exists trg_drill_easier_links_guard on pilot.drill_easier_links;
create trigger trg_drill_easier_links_guard
  before insert or update on pilot.drill_easier_links
  for each row execute function pilot.drill_easier_links_guard();

comment on table pilot.drill_easier_links is
  'A coach''s or organization admin''s record that one drill of this gym is an easier option for another (CAP-D-011). Names two drill versions and their lineages; changes no drill. Read by the gym''s coaches and organization admins only.';
