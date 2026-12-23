-- The learning bars: admit a fourth kind, 'gap_outcome_verdict', so a gym can store its
-- ratification of the gap-outcome verdict bar (the v2 bar for Rule 7 energy gap outcomes).
--
-- WHY. OD-2026-12-23-001 (D2 of OD-2026-12-20-004; recorded in draft PR #2983) approves a
-- gap-outcome verdict bar, NAP floor 0.96 and |Kendall tau| ceiling 0.9, for Rule 7 energy gap
-- outcomes only. It enters force only when an organization admin ratifies it in the app (D5).
-- pilot.learning_policies is where a ratified bar is kept, and its kind check admits only the
-- three v1 kinds (pilot_slice_postgres_learning_loop_migration.sql, the CREATE TABLE).
-- Storing the gap bar under one of those kinds is not an option: one bar is in force per gym and
-- kind (idx_learning_policies_one_active), and 'athlete_lesson' is the behaviour-lesson bar's.
-- The gap bar is scoped separately (D4(a) as read in OD-2026-12-23-001), so it gets its own kind.
--
-- WHAT THIS DOES. Replaces pilot_learning_policies_kind_check, under the SAME name, with the
-- three existing kinds plus 'gap_outcome_verdict'. Nothing else changes: the citation, role,
-- status and version checks, the guard trigger (born active, only active to superseded, no
-- deletes, the ratifier an active organization admin of this gym, a clean version chain) and the
-- one-bar-in-force index all apply to the new kind exactly as to the other three.
--
-- WIDENED, NEVER NARROWED, AND NO ROW IS TOUCHED. Every kind the old check admitted is still
-- admitted, and nothing here inserts, updates or deletes a row.
--
-- NOTHING IS PUT IN FORCE. The app's save (learningPolicies.ts ratifyLearningPolicy) still
-- accepts only its three POLICY_KINDS, so no app path writes the new kind until the route PR.
--
-- RE-RUN. If the named check is already validated and admits all four kinds (or more, from a
-- later widening), this returns without touching it: no lock is taken on the table. Otherwise
-- it drops the named check and adds the four-kind one. Runs in the transaction
-- apps/web/scripts/pilot-apply-learning-policy-gap-outcome-verdict-kind-migration.mjs opens.
-- Refuses to run before the learning-loop migration, which creates the table.

do $learning_policy_gap_outcome_verdict_kind$
declare
  wanted constant text[] := array['pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict'];
  current_definition text;
begin
  if to_regclass('pilot.learning_policies') is null then
    raise exception 'LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: pilot.learning_policies does not exist, apply the learning-loop migration first';
  end if;

  select pg_get_constraintdef(c.oid) into current_definition
    from pg_constraint c
   where c.conrelid = to_regclass('pilot.learning_policies')
     and c.conname = 'pilot_learning_policies_kind_check'
     and c.contype = 'c'
     and c.convalidated;

  if current_definition is not null
     and current_definition like '%policy_kind%'
     and not exists (
       select 1 from unnest(wanted) as kind
        where strpos(current_definition, quote_literal(kind)) = 0
     ) then
    return;
  end if;

  alter table pilot.learning_policies
    drop constraint if exists pilot_learning_policies_kind_check;
  alter table pilot.learning_policies
    add constraint pilot_learning_policies_kind_check
    check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict'));
end
$learning_policy_gap_outcome_verdict_kind$;
