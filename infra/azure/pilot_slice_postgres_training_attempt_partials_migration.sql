-- Partial outcomes on training attempts (pilot.training_attempt_partials).
-- Lane FAIL-1, PR FAIL-1a: core capability CAP-G-002 "Partial outcomes"
-- (PRODUCT_CAPABILITIES.json, domain G). OVERWATCH GO on #2495.
--
-- An attempt that was neither a clean make nor a clean miss: the staff member
-- recording it says it was PARTLY DONE, which part held and which did not.
-- The coach decides; nothing computes a partial verdict, no AI, no score. Why
-- it broke is not asked for ("unknown why" is a valid result, domain G).
--
-- A SIDE TABLE, BESIDE THE ATTEMPT. pilot.training_attempts is never altered
-- and no row of it is ever rewritten here: its made value is still computed
-- from target, achieved and direction exactly as before, the same way
-- pilot.training_attempt_reviews sits beside the attempt. An attempt without a
-- row here reads exactly as it did before this file existed.
--
-- One mark per attempt at most, written in the same transaction as the attempt
-- (trainingAttempts.recordAttempt), so an attempt is never saved half-marked.
-- A mark is not edited in place (the freeze trigger below); deletes are left to
-- the retention cascade, so erasing an athlete or an attempt keeps working.
--
-- Who writes: the staff roles that record attempts (coach, organization_admin,
-- admin), never the athlete (OVERWATCH on #2495, Q1 B); the route enforces it.
-- Who reads: whoever already reads the attempt, through the same rows (staff,
-- and an athlete for their own attempts; no parent). The marker's account id
-- is never put on those rows.
--
-- Counting: the transfer readout (falseProgress.getTransferReadout) counts a
-- partly-done attempt as neither a make nor a miss -- the rule a disputed
-- attempt already follows (OVERWATCH on #2495, Q2 A).
--
-- Idempotent like every migration in this directory: create if not exists,
-- create-or-replace the function, drop-and-create the trigger; no alters of
-- existing tables, no drops of data; safe to re-run wholesale.

do $$
begin
  if to_regclass('pilot.training_attempts') is null then
    raise exception 'TRAINING_ATTEMPT_PARTIALS_NOT_READY: apply the training-attempts migration first';
  end if;
end $$;

create table if not exists pilot.training_attempt_partials (
  organization_id      text not null,
  attempt_id           text not null,
  held                 text not null,
  did_not_hold         text not null,
  marked_by_account_id text not null,
  marked_at            timestamptz not null default now(),
  constraint pilot_training_attempt_partials_pkey
    primary key (organization_id, attempt_id),
  -- Tenancy rides the composite attempt key: a mark cannot claim an attempt of
  -- another organization, and goes with its attempt when that is purged.
  constraint pilot_training_attempt_partials_attempt_fk
    foreign key (organization_id, attempt_id)
    references pilot.training_attempts(organization_id, attempt_id) on delete cascade,
  constraint pilot_training_attempt_partials_marked_by_fk
    foreign key (marked_by_account_id) references pilot.accounts(account_id),
  -- Both parts are said, in words, and kept short. The explicit whitespace set
  -- matches a JavaScript .trim(), as the reviews table's reason rule does.
  constraint pilot_training_attempt_partials_held_check
    check (length(btrim(held, E' \t\n\r')) > 0 and length(held) <= 500),
  constraint pilot_training_attempt_partials_did_not_hold_check
    check (length(btrim(did_not_hold, E' \t\n\r')) > 0 and length(did_not_hold) <= 500)
);

-- A mark records what a staff member saw at a moment; re-deciding it in place
-- would overwrite that. Only in-place UPDATE is refused.
create or replace function pilot.training_attempt_partials_freeze()
returns trigger
language plpgsql
as $pilot_attempt_partials_freeze$
begin
  raise exception 'TRAINING_ATTEMPT_PARTIAL_IMMUTABLE'
    using errcode = 'restrict_violation';
  return null;
end;
$pilot_attempt_partials_freeze$;

drop trigger if exists pilot_training_attempt_partials_freeze
  on pilot.training_attempt_partials;
create trigger pilot_training_attempt_partials_freeze
  before update on pilot.training_attempt_partials
  for each row
  execute function pilot.training_attempt_partials_freeze();

comment on table pilot.training_attempt_partials is
  'FAIL-1 (CAP-G-002): a staff member''s mark that a training attempt was partly done -- what held and what did not. Beside the attempt, never rewriting it; one per attempt; not edited in place; counted as neither a make nor a miss by the transfer readout.';
