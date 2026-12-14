-- Drill home-safe marks (lane HOME-1a; CAP-L-014 "Parent-safe exercise library").
--
-- WHY. A gym's coaches mark which of the gym's drills are safe to do at home, and parents read
-- those drills on the Parent Hub through the drill library's athlete projection (OD-2026-10-08-008
-- D9). No column meant "safe at home" (docs/current/HOME1_PLAN.md section 1).
--
-- WHAT CHANGES. One new table. A row means "this gym marked this drill safe to do at home";
-- clearing the mark deletes the row. Keyed on the gym's drill LINEAGE (pilot.drills.lineage_id,
-- set on every row by the drill-versioning trigger), not on one version, so the mark stays when the
-- gym's drill gets a new version -- "Update to newer version", an adopted change proposal, a
-- reinstate -- each of which a coach or admin of that gym does (Overwatch, PR #2482, Q1 = A). No
-- account id is stored: who marked it is in the audit event. No athlete data. No existing table
-- changes. lineage_id cannot carry a foreign key (it is not unique on pilot.drills); every read
-- joins it to a pilot.drills row of the same organization.
--
-- Requires pilot.drills with lineage_id (pilot_slice_postgres_drill_versioning_migration.sql);
-- the `all` chain runs it first.
--
-- Idempotent: create table if not exists. No `begin;`/`commit;` here: the runner
-- (apps/web/scripts/pilot-apply-drill-home-safe-marks-migration.mjs) opens the transaction.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'pilot' and table_name = 'drills' and column_name = 'lineage_id'
  ) then
    raise exception 'DRILL_HOME_SAFE_MARKS_NOT_READY: pilot.drills.lineage_id does not exist -- apply the drill-versioning migration first';
  end if;
end
$$;

create table if not exists pilot.drill_home_safe_marks (
  organization_id text not null references pilot.organizations(organization_id) on delete cascade,
  lineage_id      text not null,
  marked_at       timestamptz not null default now(),
  constraint pilot_drill_home_safe_marks_pkey primary key (organization_id, lineage_id)
);

comment on table pilot.drill_home_safe_marks is
  'A gym''s drills its coaches marked safe to do at home (lane HOME-1a, CAP-L-014). One row per gym drill lineage; no row = not marked. Parents read the marked drills through the drill library''s athlete projection.';
