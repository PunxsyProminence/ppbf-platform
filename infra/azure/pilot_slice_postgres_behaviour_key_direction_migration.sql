-- Which way is better for a behaviour name (ALGO-BEHAVIOUR-DIRECTION, issue #3005
-- comment 8094867581; docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md, SIA-22).
--
-- WHY. The lesson engine needs to know whether a behaviour gets better by showing
-- less often or more often, and blocks without it (patterns/lessons.ts). Nothing
-- stored it.
--
-- WHAT IT ADDS to pilot.behaviour_keys: improvement_direction, nullable, no
-- default, with a check that admits the engine's own two words
-- (patterns/inference/singleCase.ts ImprovementDirection):
--   'decrease'  better when it shows less often (a fault)
--   'increase'  better when it shows more often (a skill)
--   null        nobody has said; the lesson engine keeps refusing
-- NO BACK-FILL. Every stored name reads null until staff of its gym say.
--
-- THE GUARD. pilot.behaviour_keys_guard() refused every change to a name but its
-- status, a deleted creator and the purge's name scrub. It now also admits a
-- change to the direction alone, to a value: set it, or correct it, never clear
-- it. The learning-loop migration carries the same function text, so running
-- either file again keeps this rule. The database does not record who changed it:
-- the writer (a later PR; nothing writes the column yet) must, in the same transaction.
--
-- LOCKS. The first apply takes ACCESS EXCLUSIVE on pilot.behaviour_keys; the
-- table is not rewritten. A re-run finds the column and the check in the catalog
-- and takes no lock that blocks a write; the runner's own check of the result can
-- still wait behind someone else's exclusive lock. The runner bounds each wait.
--
-- No begin;/commit; here: the runner
-- (apps/web/scripts/pilot-apply-behaviour-key-direction-migration.mjs) opens the
-- transaction and checks the result. Apply it before any code that reads or
-- writes the column is deployed.
--
-- DEPENDS ON pilot.behaviour_keys and its guard trigger (learning-loop).

do $behaviour_key_direction$
declare
  names constant regclass := to_regclass('pilot.behaviour_keys');
begin
  if names is null then
    raise exception 'BEHAVIOUR_KEY_DIRECTION_NOT_READY: pilot.behaviour_keys does not exist -- apply the learning-loop migration first';
  end if;

  if not exists (select 1 from pg_attribute where attrelid = names and attname = 'improvement_direction' and not attisdropped) then
    alter table pilot.behaviour_keys add column improvement_direction text null;
    comment on column pilot.behaviour_keys.improvement_direction is
      'Which way is better for this behaviour: decrease (it shows less often) or increase (more often). Null: nobody has said, and no lesson is evaluated.';
  end if;

  if not exists (select 1 from pg_constraint where conrelid = names and conname = 'pilot_behaviour_keys_improvement_direction_check') then
    alter table pilot.behaviour_keys
      add constraint pilot_behaviour_keys_improvement_direction_check
      check (improvement_direction in ('decrease', 'increase'));
  end if;
end
$behaviour_key_direction$;

-- The learning-loop migration's own guard, word for word.
create or replace function pilot.behaviour_keys_guard()
returns trigger
language plpgsql
as $behaviour_keys_guard$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() = 1 then
      raise exception 'BEHAVIOUR_KEY_IS_RETIRED_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_behaviour_keys_no_delete';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if to_jsonb(new) - 'status' = to_jsonb(old) - 'status' then
      return new;
    end if;
    if to_jsonb(new) ->> 'improvement_direction' is not null
       and to_jsonb(new) - 'improvement_direction' = to_jsonb(old) - 'improvement_direction' then
      return new;
    end if;
    if coalesce(current_setting('pilot.name_scrub_pattern', true), '') <> ''
       and new.label is distinct from old.label
       and new.label = left(regexp_replace(old.label, current_setting('pilot.name_scrub_pattern', true), '[name]', 'gi'), 120)
       and to_jsonb(new) - 'label' = to_jsonb(old) - 'label' then
      return new;
    end if;
    if pg_trigger_depth() > 1 and new.created_by_account_id is null
       and to_jsonb(new) - 'created_by_account_id' = to_jsonb(old) - 'created_by_account_id' then
      return new;
    end if;
    raise exception 'BEHAVIOUR_KEY_MEANING_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_behaviour_keys_meaning_fixed';
  end if;
  -- A new name is always someone's: the creator is nullable only so their
  -- account can go later (on delete set null), never on the way in.
  if new.organization_id is not null and (new.created_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts acc on acc.account_id = om.account_id
     where om.account_id = new.created_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role in ('coach', 'organization_admin', 'admin')
       and acc.active_flag and acc.deleted_at is null
  )) then
    raise exception 'BEHAVIOUR_KEY_CREATOR_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_behaviour_keys_creator_of_this_gym';
  end if;
  return new;
end;
$behaviour_keys_guard$;
