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
-- WHAT IT ACTS ON (PR #2988 round 1). The named check is read by its shape, not by searching its
-- text. A recognized kind check is exactly what Postgres prints for policy_kind IN (...), that is
-- CHECK ((policy_kind = ANY (ARRAY[<quoted kinds>::text, ...]))), optionally NOT VALID, with
-- nothing else in it (no AND, OR, NOT or function call). `shape` below is that recognizer. The
-- runner's readiness uses the same pattern (KIND_CHECK_SHAPE), and the pg test holds them equal.
--   in_place       recognized, validated, admits all four kinds (or more, from a later
--                  widening): returns at once, untouched, whatever other checks sit beside it
--                  (the runner evaluates those; round 3, R4). It keeps no lock; reading the
--                  definition briefly takes ACCESS SHARE on the table, so it may wait up to
--                  lock_timeout behind a pending ACCESS EXCLUSIVE (round 2, R1).
--   not_validated  recognized, NOT VALID, admits all four kinds or more: VALIDATE CONSTRAINT it
--                  and return. It is never replaced, so a later widening is never narrowed.
--   original       recognized, validated, exactly the three v1 kinds (production today): drop
--                  it and add the four-kind check.
--   unexpected     anything else: no named check, an expression it does not recognize, a
--                  narrower or other set, or the three kinds NOT VALID. And before it would
--                  change anything (original, not_validated), any other CHECK under a different
--                  name that reads policy_kind alone (conkey exactly {policy_kind}), whatever its
--                  shape, such as CHECK (policy_kind <> 'gap_outcome_verdict') (round 2, ChatGPT
--                  F5). It raises, quoting each definition it found, and the runner rolls back
--                  whole. A CHECK that reads policy_kind with other columns or the whole row is
--                  left to the runner, which names it.
-- Before it changes anything it takes the lock that change needs (ACCESS EXCLUSIVE to replace,
-- SHARE UPDATE EXCLUSIVE to validate) and reads the check again: if someone else put the four
-- kinds in place meanwhile it returns, and if the check is otherwise no longer what it was it
-- raises. Runs in the transaction
-- apps/web/scripts/pilot-apply-learning-policy-gap-outcome-verdict-kind-migration.mjs opens, which
-- bounds the lock wait (lock_timeout 10s) and each statement, this whole block included
-- (statement_timeout 30s).
-- Refuses to run before the learning-loop migration, which creates the table.

do $learning_policy_gap_outcome_verdict_kind$
declare
  shape constant text := '^CHECK \(\(policy_kind = ANY \(ARRAY\[''[a-z0-9_]+''(::text)?(, ''[a-z0-9_]+''(::text)?)*\]\)\)\)( NOT VALID)?$';
  original_kinds constant text[] := array['athlete_lesson', 'observer_calibration', 'pattern_formation'];
  wanted_kinds constant text[] := array['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'];
  kind_definition text;
  kind_validated boolean;
  kind_members text[];
  other_kind_checks text;
  kind_state text;
  first_state text;
begin
  if to_regclass('pilot.learning_policies') is null then
    raise exception 'LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: pilot.learning_policies does not exist, apply the learning-loop migration first';
  end if;

  for attempt in 1..2 loop
    kind_definition := null;
    kind_validated := null;
    kind_members := null;
    other_kind_checks := null;

    select pg_get_constraintdef(c.oid), c.convalidated into kind_definition, kind_validated
      from pg_constraint c
     where c.conrelid = to_regclass('pilot.learning_policies')
       and c.conname = 'pilot_learning_policies_kind_check'
       and c.contype = 'c';

    select string_agg(c.conname || ' ' || pg_get_constraintdef(c.oid), ' | ' order by c.conname) into other_kind_checks
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'policy_kind'
     where c.conrelid = to_regclass('pilot.learning_policies')
       and c.contype = 'c'
       and c.conname <> 'pilot_learning_policies_kind_check'
       and c.conkey = array[a.attnum]::int2[];

    if kind_definition ~ shape then
      select array_agg(distinct m[1] order by m[1]) into kind_members
        from regexp_matches(kind_definition, '''([a-z0-9_]+)''', 'g') as m;
    end if;

    kind_state := case
      when kind_members is null then 'unexpected'
      when kind_members @> wanted_kinds and kind_validated then 'in_place'
      when other_kind_checks is not null then 'unexpected'
      when kind_members @> wanted_kinds then 'not_validated'
      when kind_members = original_kinds and kind_validated then 'original'
      else 'unexpected'
    end;

    if attempt = 1 then
      if kind_state = 'in_place' then
        return;
      end if;
      if kind_state = 'unexpected' then
        raise exception 'LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_UNEXPECTED: pilot_learning_policies_kind_check is %, other kind checks: %',
          coalesce(kind_definition, 'missing'), coalesce(other_kind_checks, 'none');
      end if;
      first_state := kind_state;
      if kind_state = 'original' then
        lock table pilot.learning_policies in access exclusive mode;
      else
        lock table pilot.learning_policies in share update exclusive mode;
      end if;
    elsif kind_state = 'in_place' then
      return;
    elsif kind_state is distinct from first_state then
      raise exception 'LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_CHANGED: pilot_learning_policies_kind_check was % and is now %, run it again',
        first_state, coalesce(kind_definition, 'missing');
    end if;
  end loop;

  if first_state = 'original' then
    alter table pilot.learning_policies
      drop constraint if exists pilot_learning_policies_kind_check;
    alter table pilot.learning_policies
      add constraint pilot_learning_policies_kind_check
      check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict'));
  else
    alter table pilot.learning_policies
      validate constraint pilot_learning_policies_kind_check;
  end if;
end
$learning_policy_gap_outcome_verdict_kind$;
