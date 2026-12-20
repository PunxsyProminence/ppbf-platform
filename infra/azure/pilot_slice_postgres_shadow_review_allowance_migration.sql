-- SHADOW human-review queue: which list a review row belongs on (Overflow B, PR 1).
--
-- Source: OD-2026-12-20-002 (Jason: "b"). Past the per-account hourly
-- human-review allowance (safety_review and safety_review_critical, 3 per
-- hour each; shadowRateLimit.ts), a review row that today is only logged is
-- to be written to this table and shown to staff as a separate Overflow list
-- that notifies nobody. The allowance itself is unchanged.
--
-- WHAT THIS ADDS. One column on pilot.shadow_human_review_queue:
--
--   review_allowance  'within'   the row is on the normal review list. Every
--                                row written before this migration is one:
--                                over-allowance rows were never written.
--                     'overflow'  the row came in after the account's hourly
--                                review allowance was used up. It took no
--                                allowance slot and notifies nobody.
--
-- NOT NULL with the constant default 'within': every existing row reads as
-- 'within' (on PostgreSQL 11 and later a constant default is stored once in
-- the catalog, so the add does not rewrite the table), and every insert that
-- does not name the column -- every writer today -- stays on the normal list.
--
-- WHAT THIS DOES NOT DO. No app code writes 'overflow' or reads the column
-- yet: the chat route, the job processor, listHumanReviews and the reviews
-- route change in PR 2, after this migration is applied; the screen in PR 3.
-- No existing value is changed. No access, role, grant or index changes.
--
-- Idempotent: add column if not exists, a catalog-guarded constraint, no
-- drops, no destructive alters. The constraint form copies
-- pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql.
-- No begin;/commit; here on purpose, matching this repo's
-- runner-opens-the-transaction convention (the runner is
-- apps/web/scripts/pilot-apply-shadow-review-allowance-migration.mjs).

alter table pilot.shadow_human_review_queue
  add column if not exists review_allowance text not null default 'within';

-- The check is added separately from the column, catalog-guarded, so a
-- re-run over an environment that already has the column still converges on
-- having the check. `add column ... check (...)` would skip the check
-- entirely whenever the column already existed. A same-named check that
-- admits more, or was left NOT VALID, is not replaced here (that would take a
-- drop); the runner's readiness refuses it and nothing commits.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pilot_shadow_human_review_queue_review_allowance_check'
      and conrelid = to_regclass('pilot.shadow_human_review_queue')
  ) then
    alter table pilot.shadow_human_review_queue
      add constraint pilot_shadow_human_review_queue_review_allowance_check
      check (review_allowance in ('within', 'overflow'));
  end if;
end
$$;

comment on column pilot.shadow_human_review_queue.review_allowance is
  'Which staff list the review row is on. within: the normal review list. overflow: the row came in after the account''s hourly human-review allowance was used up (OD-2026-12-20-002); it took no allowance slot and notifies nobody.';
