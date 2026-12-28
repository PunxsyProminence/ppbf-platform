-- WORK ITEM FAMILY-NAME-1 PR b (#3005): the name other families see for an
-- athlete. Jason 2026-12-26: "Each athlete gets a 'name other families see'
-- field, prefilled First + last initial, which staff confirm once. Until it is
-- confirmed, families see 'your partner' with no name."
--
-- Three nullable columns on pilot.athletes, set together or not at all
-- (pilot_athletes_name_for_families_check):
--   name_for_families               the text staff confirmed, sent as it stands
--   name_for_families_confirmed_by  the account id of who confirmed it
--   name_for_families_confirmed_at  when
-- NO BACK-FILL: every athlete starts with all three null, which families read
-- as no name. The suggestion is made on the screen and never stored here.
--
-- THE TRIGGER clears all three when full_name changes: a confirmation is of one
-- recorded name. It is here and not in the app because more than one path
-- writes full_name (the correction route and intake's promotion, both through
-- entities.ts upsertAthlete, and the gate-fixture script). A statement that
-- changes full_name and sets the confirmed name together is cleared too.
--
-- confirmed_by carries no foreign key, as audit_events.actor_account_id does
-- not: a key would hold an account's deletion back.
--
-- Additive and idempotent. No begin or commit: the runner,
-- apps/web/scripts/pilot-apply-name-for-families-migration.mjs, opens the
-- transaction and checks the result.

alter table pilot.athletes
  add column if not exists name_for_families text null,
  add column if not exists name_for_families_confirmed_by text null,
  add column if not exists name_for_families_confirmed_at timestamptz null;

do $pilot_athletes_name_for_families_check$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'pilot_athletes_name_for_families_check'
       and conrelid = to_regclass('pilot.athletes')
  ) then
    alter table pilot.athletes
      add constraint pilot_athletes_name_for_families_check check (
        (name_for_families is null) = (name_for_families_confirmed_by is null)
        and (name_for_families is null) = (name_for_families_confirmed_at is null)
        and (name_for_families is null
             or (length(btrim(name_for_families)) > 0 and length(name_for_families) <= 80))
      );
  end if;
end
$pilot_athletes_name_for_families_check$;

create or replace function pilot.athletes_clear_name_for_families()
returns trigger
language plpgsql
as $athletes_clear_name_for_families$
begin
  new.name_for_families := null;
  new.name_for_families_confirmed_by := null;
  new.name_for_families_confirmed_at := null;
  return new;
end;
$athletes_clear_name_for_families$;

drop trigger if exists trg_athletes_clear_name_for_families on pilot.athletes;
create trigger trg_athletes_clear_name_for_families
  before update on pilot.athletes
  for each row when (old.full_name is distinct from new.full_name)
  execute function pilot.athletes_clear_name_for_families();

comment on column pilot.athletes.name_for_families is
  'The name other families see for this athlete, as staff confirmed it, or NULL when none is confirmed. Cleared when full_name changes (trg_athletes_clear_name_for_families).';
