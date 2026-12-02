-- Athlete physicals (pilot.athlete_physicals). Backbone schema proposal P12
-- as SP-5 (docs/backbone/SCHEMA_PROPOSAL.md P12, DATA_MODEL.md "Physicals"),
-- with the facts corrected by OD-2026-12-02-005 items 1-3 (research items 5a-5e
-- in docs/research/claude-science/2026-12-02-usab-design-items-validation.md).
-- Lane BB-2, PR BB2-4 (plan PR #2309, OVERWATCH GO 2026-12-02; Q7 A).
--
-- WHAT A ROW IS. The details of one physical exam, never the form image:
--   * the form: usab_athlete, usab_masters, or commission_annual (a
--     professional's commission physical, recorded separately; Q7 A);
--   * the exam date, and the signer's credential as the form allows it
--     (athlete form: MD, DO, NP or PA; Masters form: MD or DO; commission:
--     any of the four). The Medical Handbook's "MD or DO" for the athlete
--     form is a note the app shows, never a refusal;
--   * the outcome as printed: the athlete form's four, the Masters form's two
--     (fit to box, not fit to box); a commission physical has none (Q7 A);
--   * Masters only: the eye-exam date and the graded exercise EKG result
--     (passed, failed) with its date; null = not recorded;
--   * a short note.
-- Afterwards a physician may rescind a clearance: rescinded_on, with who
-- recorded it and when, set once, on a cleared outcome only.
--
-- "CLEARED" IS NEVER STORED. The app derives it only from a cleared outcome
-- (cleared without restriction, cleared with a recommendation, fit to box)
-- that is current and not rescinded. No row reads "no physical on file",
-- never "not cleared". Nothing here blocks a save anywhere.
--
-- WHO WRITES (plan PR #2309, permissions approved by OVERWATCH). A coach or a
-- gym admin records a physical; its facts are fixed once written. A gym admin
-- (organization_admin or admin) may mark a record entered in error, with a
-- required reason; the row is kept, never deleted directly. It goes only with
-- its member (in that cascade the member's delete is already visible here).
--
-- No `begin;`/`commit;` here on purpose: the runner
-- (apps/web/scripts/pilot-apply-athlete-physicals-migration.mjs) opens the
-- transaction itself. Idempotent: create ... if not exists, and every check is
-- dropped and added again on each run, so a re-run restores its exact
-- definition (a check weakened under the same name does not survive).

create table if not exists pilot.athlete_physicals (
  organization_id          text not null references pilot.organizations(organization_id) on delete cascade,
  physical_id              uuid not null,
  athlete_id               text not null,
  form_kind                text not null,
  exam_date                date not null,
  signer_credential        text not null,
  outcome                  text null,
  eye_exam_on              date null,
  ekg_result               text null,
  ekg_on                   date null,
  note                     text not null default '',
  rescinded_on             date null,
  rescinded_by_account_id  text null,
  rescinded_at             timestamptz null,
  recorded_by_account_id   text not null,
  recorded_by_role         text not null,
  recorded_at              timestamptz not null default clock_timestamp(),
  voided_at                timestamptz null,
  voided_by_account_id     text null,
  voided_by_role           text null,
  void_reason              text null,
  updated_at               timestamptz not null default clock_timestamp(),
  primary key (organization_id, physical_id),
  constraint pilot_athlete_physicals_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id)
    on delete cascade
);

alter table pilot.athlete_physicals
  drop constraint if exists pilot_athlete_physicals_form_check,
  drop constraint if exists pilot_athlete_physicals_signer_check,
  drop constraint if exists pilot_athlete_physicals_ekg_result_check,
  drop constraint if exists pilot_athlete_physicals_note_check,
  drop constraint if exists pilot_athlete_physicals_masters_signer_check,
  drop constraint if exists pilot_athlete_physicals_outcome_check,
  drop constraint if exists pilot_athlete_physicals_masters_extras_check,
  drop constraint if exists pilot_athlete_physicals_ekg_check,
  drop constraint if exists pilot_athlete_physicals_rescind_check,
  drop constraint if exists pilot_athlete_physicals_recorded_role_check,
  drop constraint if exists pilot_athlete_physicals_void_check;

alter table pilot.athlete_physicals
  add constraint pilot_athlete_physicals_form_check check (
    form_kind in ('usab_athlete', 'usab_masters', 'commission_annual')
  ),
  add constraint pilot_athlete_physicals_signer_check check (signer_credential in ('MD', 'DO', 'NP', 'PA')),
  add constraint pilot_athlete_physicals_ekg_result_check check (ekg_result is null or ekg_result in ('passed', 'failed')),
  add constraint pilot_athlete_physicals_note_check check (length(note) <= 500),
  -- The Masters form accepts MD or DO only ([MF26] p.2).
  add constraint pilot_athlete_physicals_masters_signer_check check (
    form_kind <> 'usab_masters' or signer_credential in ('MD', 'DO')
  ),
  -- The outcome as each form prints it; a commission physical has none. A
  -- CASE with coalesce, because `outcome in (...)` is null for a null
  -- outcome and a CHECK passes on null.
  add constraint pilot_athlete_physicals_outcome_check check (
    case form_kind
      when 'usab_athlete' then coalesce(outcome in (
        'cleared_without_restriction', 'cleared_with_recommendation', 'not_cleared', 'not_cleared_until_evaluation'), false)
      when 'usab_masters' then coalesce(outcome in ('fit_to_box', 'not_fit_to_box'), false)
      when 'commission_annual' then outcome is null
      else false
    end
  ),
  -- Eye exam and EKG belong to the Masters form only; an EKG result has its date.
  add constraint pilot_athlete_physicals_masters_extras_check check (
    form_kind = 'usab_masters' or (eye_exam_on is null and ekg_result is null and ekg_on is null)
  ),
  add constraint pilot_athlete_physicals_ekg_check check ((ekg_result is null) = (ekg_on is null)),
  -- Only a clearance is rescinded, never before its exam.
  add constraint pilot_athlete_physicals_rescind_check check (
    (rescinded_on is null and rescinded_by_account_id is null and rescinded_at is null)
    or (rescinded_on is not null and rescinded_by_account_id is not null and rescinded_at is not null
        and rescinded_on >= exam_date
        and coalesce(outcome in ('cleared_without_restriction', 'cleared_with_recommendation', 'fit_to_box'), false))
  ),
  add constraint pilot_athlete_physicals_recorded_role_check check (
    recorded_by_role in ('coach', 'organization_admin', 'admin')
  ),
  -- A void names a gym admin; `role in (...)` alone is null for a null role.
  add constraint pilot_athlete_physicals_void_check check (
    (voided_at is null and voided_by_account_id is null and voided_by_role is null and void_reason is null)
    or (voided_at is not null
      and voided_by_account_id is not null
      and coalesce(voided_by_role in ('organization_admin', 'admin'), false)
      and void_reason is not null
      and length(btrim(void_reason)) between 1 and 500)
  );

create index if not exists idx_athlete_physicals_athlete
  on pilot.athlete_physicals(organization_id, athlete_id, exam_date);

-- THE GUARD. Facts are fixed once written. Afterwards only two things move,
-- each once: the rescission (with its recorder) and the void group. No date
-- is after the gym's today (America/New_York, as P22) when it is written.
create or replace function pilot.athlete_physicals_guard() returns trigger
language plpgsql as $$
declare
  gym_today date := (clock_timestamp() at time zone 'America/New_York')::date;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from pilot.athletes a
                where a.organization_id = old.organization_id and a.athlete_id = old.athlete_id) then
      raise exception 'ATHLETE_PHYSICAL_NOT_DELETABLE: a physical is never deleted; a gym admin marks one entered in error';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.voided_at is not null then
      raise exception 'ATHLETE_PHYSICAL_INSERT_VOIDED: a physical is recorded first and marked entered in error afterwards';
    end if;
    if new.rescinded_on is not null then
      raise exception 'ATHLETE_PHYSICAL_INSERT_RESCINDED: a physical is recorded first and rescinded afterwards';
    end if;
    if new.exam_date > gym_today or new.eye_exam_on > gym_today or new.ekg_on > gym_today then
      raise exception 'ATHLETE_PHYSICAL_DATE_IN_FUTURE: an exam cannot be dated after today';
    end if;
  else
    if (new.organization_id, new.physical_id, new.athlete_id, new.form_kind, new.exam_date, new.signer_credential,
        new.outcome, new.eye_exam_on, new.ekg_result, new.ekg_on, new.note,
        new.recorded_by_account_id, new.recorded_by_role, new.recorded_at)
       is distinct from
       (old.organization_id, old.physical_id, old.athlete_id, old.form_kind, old.exam_date, old.signer_credential,
        old.outcome, old.eye_exam_on, old.ekg_result, old.ekg_on, old.note,
        old.recorded_by_account_id, old.recorded_by_role, old.recorded_at) then
      raise exception 'ATHLETE_PHYSICAL_FIXED_FIELDS: the facts of a physical are not edited; mark it entered in error and record it again';
    end if;
    if old.voided_at is not null
       and (new.rescinded_on, new.rescinded_by_account_id, new.rescinded_at,
            new.voided_at, new.voided_by_account_id, new.voided_by_role, new.void_reason)
           is distinct from
           (old.rescinded_on, old.rescinded_by_account_id, old.rescinded_at,
            old.voided_at, old.voided_by_account_id, old.voided_by_role, old.void_reason) then
      raise exception 'ATHLETE_PHYSICAL_VOIDED: the record is marked entered in error and takes nothing more';
    end if;
    -- The UPDATE that marks a record entered in error changes nothing else
    -- (Codex review on PR #2311, the same hole here).
    if old.voided_at is null and new.voided_at is not null
       and (new.rescinded_on, new.rescinded_by_account_id, new.rescinded_at)
           is distinct from (old.rescinded_on, old.rescinded_by_account_id, old.rescinded_at) then
      raise exception 'ATHLETE_PHYSICAL_VOID_ONLY: marking a record entered in error changes nothing else; record the rescission first';
    end if;
    if old.rescinded_on is not null
       and (new.rescinded_on, new.rescinded_by_account_id, new.rescinded_at)
           is distinct from (old.rescinded_on, old.rescinded_by_account_id, old.rescinded_at) then
      raise exception 'ATHLETE_PHYSICAL_SET_ONCE: the rescission is already on file';
    end if;
    if new.rescinded_on is not null and old.rescinded_on is null and new.rescinded_on > gym_today then
      raise exception 'ATHLETE_PHYSICAL_DATE_IN_FUTURE: a rescission cannot be dated after today';
    end if;
  end if;

  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists trg_athlete_physicals_guard on pilot.athlete_physicals;
create trigger trg_athlete_physicals_guard
  before insert or update or delete on pilot.athlete_physicals
  for each row execute function pilot.athlete_physicals_guard();

comment on table pilot.athlete_physicals is
  'Backbone P12 (SP-5) physical exams: details only, never the form image. Outcome as printed; "cleared" is derived by the app, never stored, and no row reads no physical on file, never not cleared. Facts fixed once written; rescinded_on set once with its recorder; void by a gym admin; never deleted directly.';
