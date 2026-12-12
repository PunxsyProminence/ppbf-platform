-- Cohort sign-offs: a coach records that an athlete is approved into a cohort.
--
-- WHY (lane COHORT-1 PR a, outside review round 25 finding 25F-F2; plan PR
-- #2627, OVERWATCH GO 2026-12-11). A cohort with requires_coach_approval
-- (pilot_slice_postgres_competence_cohorts_migration.sql; true by default, and
-- forced true above light technical contact by pilot_cohortdef_contact_gate)
-- says "A coach must approve each athlete into the cohort" (the import spec,
-- contentImport/specs/competence.ts). The cohorts screen said "Still needs a
-- coach to sign off before this room." and nothing could record it.
--
-- WHAT THIS ADDS. One table, pilot.cohort_signoffs: one row per sign-off.
--   signed_off_by_account_id / _role / _at -- who recorded it, in what role,
--                                             and when;
--   withdrawn_by_account_id / _role / _at  -- who withdrew it, and when; all
--                                             three NULL while it stands.
-- A check: the three withdraw fields are all NULL or all set.
-- A partial unique index: at most one standing (not withdrawn) sign-off per
-- athlete per cohort.
--
-- HISTORY, IN PLACE (D6, OD-2026-10-08-008). A withdraw sets the three
-- withdraw fields on the standing row and deletes nothing; signing off again
-- inserts a new row. Every sign-off and withdraw stays readable. There is no
-- note column: who and when is the record.
--
-- WHAT DOES NOT CHANGE. No existing table is altered. A cohort is still a
-- rule, not a roster: a sign-off never puts an athlete in a room the rules do
-- not admit, and nothing but the cohorts report reads this table
-- (competenceCohorts.ts). The writer and its guard -- a coach of the athlete's
-- gym or an organization admin -- live in competenceCohorts.ts; this file adds
-- no role check.
--
-- DELETES. Sign-offs go with their athlete (the retention purge is a bare
-- delete from pilot.athletes, pilot-cleanup-deleted-data.mjs) and with their
-- gym. A cohort definition is never deleted (retiring one is active_flag; the
-- content import edits in place), so that key cascades nothing. Accounts are
-- retired, not deleted, as for athlete_competence.assessed_by_account_id.
--
-- Requires pilot.organizations, pilot.accounts, pilot.athletes
-- (pilot_slice_postgres.sql) and pilot.cohort_definitions
-- (pilot_slice_postgres_competence_cohorts_migration.sql); the `all` chain
-- runs them first.
--
-- Idempotent: create table / index if not exists. No `begin;`/`commit;` here:
-- the runner (apps/web/scripts/pilot-apply-cohort-signoffs-migration.mjs)
-- opens the transaction.

create table if not exists pilot.cohort_signoffs (
  organization_id          text not null,
  signoff_id               text not null,
  athlete_id               text not null,
  cohort_id                text not null,
  signed_off_by_account_id text not null,
  signed_off_by_role       text not null,
  signed_off_at            timestamptz not null default now(),
  withdrawn_by_account_id  text null,
  withdrawn_by_role        text null,
  withdrawn_at             timestamptz null,
  constraint pilot_cohort_signoffs_pkey primary key (organization_id, signoff_id),
  -- Every key is named, so the runner's readiness read can compare each in full.
  constraint pilot_cohort_signoffs_org_fk foreign key (organization_id)
    references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_cohort_signoffs_signer_fk foreign key (signed_off_by_account_id)
    references pilot.accounts(account_id),
  constraint pilot_cohort_signoffs_withdrawer_fk foreign key (withdrawn_by_account_id)
    references pilot.accounts(account_id),
  constraint pilot_cohort_signoffs_athlete_fk foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_cohort_signoffs_cohort_fk foreign key (organization_id, cohort_id)
    references pilot.cohort_definitions(organization_id, cohort_id),
  constraint pilot_cohort_signoffs_withdrawn_check check (
    (withdrawn_by_account_id is null and withdrawn_by_role is null and withdrawn_at is null)
    or (withdrawn_by_account_id is not null and withdrawn_by_role is not null and withdrawn_at is not null)
  )
);

-- One standing sign-off per athlete per cohort; withdrawn rows are history.
create unique index if not exists pilot_cohort_signoffs_standing
  on pilot.cohort_signoffs (organization_id, athlete_id, cohort_id)
  where withdrawn_at is null;

comment on table pilot.cohort_signoffs is
  'A coach''s or organization admin''s sign-off of one athlete into one cohort that requires coach approval (25F-F2). Withdrawn in place, never deleted; signing off again adds a row. Read only by the cohorts report; a sign-off never admits an athlete the cohort''s rules do not.';
