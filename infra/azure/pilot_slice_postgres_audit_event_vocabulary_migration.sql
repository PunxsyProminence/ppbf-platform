-- PPBF Pilot Audit Event Vocabulary Migration
-- Safe, additive, idempotent migration for existing pilot schema installations.
--
-- Widens pilot.audit_events.event_type to admit
-- 'shadow_research_upload_requirement', which the application has been sending
-- since the SHADOW research-requirement upload path was built but the constraint
-- never allowed.
--
-- Re-run (idempotent) whenever the vocabulary grows. Latest addition:
-- 'shadow_review_exchange_read' (W5, 2026-10-08) -- the audit row written when
-- an organization admin reads the one flagged exchange behind a SHADOW
-- human-review ticket. Apply this before deploying that code, or every such
-- read fails on 23514 and the reviewer sees nothing.
--
-- Then 'dev_signin' (2026-12-22): the staging-only development sign-in
-- (apps/web/src/server/pilot/devSignIn.ts) audits every use under it. Apply
-- before deploying that code: without it the sign-in refuses (no session is
-- minted without its audit row). Production needs it too, as the schema check
-- compares this constraint, though the route never runs there.
--
-- THE BUG THIS FIXES, concretely: apps/web/app/api/pilot/shadow/upload/route.ts
-- classifies an upload as a research requirement, writes the requirement row,
-- and then calls writePilotAuditEvent with event_type
-- 'shadow_research_upload_requirement'. writePilotAuditEvent does not catch, so
-- the insert failed with SQLSTATE 23514 (check_violation on
-- audit_events_event_type_check) and the error propagated -- failing the request
-- after the file had already been stored and the requirement row committed. The
-- upload half succeeded, the audit half could never succeed, and the caller saw
-- a 500.
--
-- The vocabulary is now declared once, in
-- apps/web/src/server/pilot/auditEventTypes.ts, and
-- auditEventVocabulary.test.ts asserts this file agrees with it. Adding a value
-- to one side without the other fails that test.
--
-- SAFE ROLLOUT ORDER (this repository's deploy workflows do not apply
-- migrations automatically -- run this by hand, per environment, before
-- deploying the application code from this change).
--
-- Fresh installation:
--   1. Apply the canonical base schema
--        npm run --workspace apps/web pilot:apply-schema
--   2. Do NOT run this migration -- pilot_slice_postgres.sql already declares
--      the full vocabulary directly.
--   3. Deploy the application code.
--
-- Existing installation:
--   1. Apply THIS migration
--        npm run --workspace apps/web pilot:apply-audit-event-vocabulary
--   2. Deploy the application code.
--
-- Applying this migration before deploying is safe on its own: widening a check
-- constraint cannot reject any row the old constraint accepted, so currently
-- deployed code keeps working unchanged if the deploy is delayed or rolled back.

-- TWO TRANSACTIONS, NOT ONE (Release N batch review, ChatGPT e9064a8b item 1,
-- 2026-12-22). Dropping and re-adding a CHECK in one transaction makes
-- PostgreSQL scan every audit row while it holds ACCESS EXCLUSIVE on
-- pilot.audit_events, so every read and write of the table waits for the whole
-- scan; lock_timeout bounds only the wait to GET the lock, not the scan. The
-- replacement is therefore split the way PostgreSQL's ALTER TABLE documentation
-- describes (ADD CONSTRAINT ... NOT VALID, then VALIDATE CONSTRAINT):
--
--   Transaction 1, everything above the TRANSACTION 2 line below: drop the old
--     check and add the new one NOT VALID under the same name, and set the
--     column comment. ACCESS EXCLUSIVE, but no scan: a catalog change only,
--     bounded by the runner's lock_timeout of 10 s. From its commit every new
--     or updated row is checked against the new vocabulary.
--   Transaction 2, everything below that line: VALIDATE CONSTRAINT. It scans
--     the existing rows under SHARE UPDATE EXCLUSIVE, which does not block
--     reads or writes of audit_events (it blocks other DDL, VACUUM, ANALYZE
--     and CREATE INDEX on that table only).
--
-- The runner (apps/web/scripts/pilot-apply-audit-event-vocabulary-migration.mjs)
-- splits this file at that line and commits each part on its own, on one
-- connection holding a session advisory lock for the whole run, so two runs
-- never interleave. It reads the constraint from the catalog first and skips
-- what is already done ("the same" = pg_get_constraintdef's exact text for
-- this file's check, not only its values, and the same column comment):
--   validated, the same check and the same column comment: nothing runs. The
--     catalog read takes only a brief ACCESS SHARE on pilot.audit_events (the
--     lock any SELECT takes; pg_get_constraintdef opens the table), which
--     blocks no read or write;
--   the same check and comment but NOT VALID (a run stopped after
--     transaction 1): transaction 2 only;
--   anything else: both.
-- Apply it through that runner (the apply-migrations workflow does). Run whole
-- in one transaction this file is still correct, but holds ACCESS EXCLUSIVE
-- through the scan again.
--
-- Can transaction 2 fail? Only on a row outside the new vocabulary, and every
-- earlier vocabulary is a subset of this one, so no row an earlier constraint
-- admitted can fail it. If one does (data written with the check dropped by
-- hand), it fails with 23514, rolls back, and leaves the constraint installed,
-- checking new rows, and NOT VALID; the deploy schema check then refuses until
-- the row is dealt with and this is re-run.
--
-- No explicit begin/commit here: the runner opens and commits each
-- transaction itself, matching the other migration scripts in this repository.

alter table pilot.audit_events
  drop constraint if exists audit_events_event_type_check;

alter table pilot.audit_events
  add constraint audit_events_event_type_check
  check (event_type in (
    'create',
    'update',
    'login',
    'logout',
    'shadow_classification',
    'shadow_routing',
    'shadow_research_upload_requirement',
    'safety_hold_placed',
    'safety_hold_lifted',
    'consent_granted',
    'consent_withdrawn',
    'data_deletion_initiated',
    'data_purged',
    'payment_account_connected',
    'payment_account_disconnected',
    'microsoft_identity_mismatch',
    'shadow_review_exchange_read',
    'dev_signin'
  ))
  not valid;

comment on column pilot.audit_events.event_type is
  'Canonical audit event vocabulary. The authoritative list lives in apps/web/src/server/pilot/auditEventTypes.ts; auditEventVocabulary.test.ts asserts this constraint matches it.';

-- ==== TRANSACTION 2: VALIDATE CONSTRAINT ====

alter table pilot.audit_events
  validate constraint audit_events_event_type_check;
