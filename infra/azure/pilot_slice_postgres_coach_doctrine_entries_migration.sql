-- Coach doctrine (core capability CAP-O-002; lane DOC-1, PR DOC-1a; plan
-- docs/current/DOC1_COACH_DOCTRINE_PLAN.md, OVERWATCH GO comment 7473507259
-- on #2480).
--
-- WHAT THIS IS: the gym's own written coaching principles and rules, one row
-- per entry: a title, the text, an optional area, who wrote it and when, and
-- who last changed it and when. One organization's entries are its own; the
-- organization is part of the key, and every read and write in
-- src/server/pilot/coachDoctrine.ts names it.
--
-- WHAT THIS IS NOT: a gate, a warning or a rule the app enforces. An entry
-- blocks nothing and changes no athlete's training; the coach still decides on
-- the floor (AGENT_KERNEL.md, "Authority doctrine"). It holds no athlete data:
-- there is no athlete column. SHADOW does not read it (out of this lane's
-- scope).
--
-- AREA is deliberately NOT a CHECK constraint (Overwatch, Q2 answer on #2480:
-- "hold the list in code ... not in a CHECK constraint"). The list is
-- COACH_DOCTRINE_AREAS in coachDoctrine.ts, checked by the data layer and the
-- route, so adding an area is a code change, not a migration.
--
-- Retire, never delete: a retired entry stays, with active = false and the
-- retire recorded as its last change. An edit changes the entry in place and
-- records who and when; earlier wording is not kept (the plan's smallest
-- version).
--
-- Idempotent: create table / index if not exists. No drops, and no change to
-- any existing table.

create table if not exists pilot.coach_doctrine_entries (
  organization_id       text not null,
  entry_id              text not null,
  title                 text not null,
  body                  text not null,
  area                  text null,
  active                boolean not null default true,
  created_by_account_id text not null,
  created_by_role       text not null,
  created_at            timestamptz not null default now(),
  updated_by_account_id text null,
  updated_by_role       text null,
  updated_at            timestamptz null,
  primary key (organization_id, entry_id),
  -- Named, so the runner's readiness can read each one back exactly.
  constraint coach_doctrine_entries_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint coach_doctrine_entries_created_by_fk
    foreign key (created_by_account_id) references pilot.accounts(account_id),
  constraint coach_doctrine_entries_updated_by_fk
    foreign key (updated_by_account_id) references pilot.accounts(account_id),
  -- Not blank (a tab or a newline alone is blank too) and within length. The
  -- data layer stores the text trimmed, so length here is the stored length.
  constraint coach_doctrine_entries_title_check
    check (title ~ '[^[:space:]]' and length(title) <= 200),
  constraint coach_doctrine_entries_body_check
    check (body ~ '[^[:space:]]' and length(body) <= 8000),
  -- The three "last changed" columns are set together or not at all.
  constraint coach_doctrine_entries_updated_together_check
    check (
      (updated_by_account_id is null) = (updated_at is null)
      and (updated_by_role is null) = (updated_at is null)
    ),
  -- A retired entry carries the retire as its last change.
  constraint coach_doctrine_entries_retired_recorded_check
    check (active or updated_at is not null)
);

create index if not exists idx_coach_doctrine_entries_active
  on pilot.coach_doctrine_entries(organization_id, active);

comment on table pilot.coach_doctrine_entries is
  'A gym''s written coaching doctrine (CAP-O-002): entries written by its coaches and admins, read by its coaches. Information only; enforces nothing. No athlete data.';
