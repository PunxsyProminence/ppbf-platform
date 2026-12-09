-- Skill rating pair reviews (lane SKREG-2, PR SKREG-2a; CAP-F-009; plan
-- docs/current/SKREG2_PLAN.md; OVERWATCH GO on #2506 for 2a, storage only).
--
-- WHAT A ROW SAYS. A member of the gym's staff looked at one pair that
-- SKREG-1 shows a coach on /coach/assessments -- a skill rating lower than an
-- earlier one for the same skill (skillRatingWentBack.ts) -- and marks it
-- reviewed, with an optional short note on what they make of it (a hard day,
-- a different standard, a real change). The row names the pair by the two
-- pilot.assessments rows; it copies nothing from them.
--
-- IT CHANGES NO RATING AND NO RULE. Nothing here writes pilot.assessments, and
-- whether a pair counts as "lower" stays SKREG-1's rule in one place: the
-- server refuses a pair that rule does not show at that moment. The database
-- holds only that the two rows are one athlete's two skill ratings of one
-- skill, in order. No score, count or derived column; no AI.
--
-- APPEND-ONLY. A changed mind is a new dated row; nothing a coach wrote is
-- overwritten (036a section 5, D1, owner 2026-08-28). The guard refuses every
-- UPDATE and DELETE made by hand, and admits the foreign-key cascades (either
-- rating, the athlete or the gym going) and an account removal's set null.
--
-- THE RECORDING ACCOUNT follows pilot.goal_links (GOAL-1a): nullable, ON
-- DELETE SET NULL, so no account purge is blocked by a review. The role is
-- kept so a removed account still reads as a role word, never as an id.
--
-- THE WRITER holds an active membership in this gym, with the role the row
-- records, on a live account: coach, organization_admin or admin, the roles
-- of the assessments route (route.ts ASSESSMENT_ROLES).
--
-- STAFF ONLY. Read only by the staff route that already reads the ratings;
-- athletes and families see nothing of it (SKREG2_PLAN.md section 3).
--
-- DEPENDS ON pilot.organizations, pilot.accounts,
-- pilot.organization_memberships, pilot.athletes, and pilot.assessments with
-- the assessment-protocols columns (protocol_id, protocol_version,
-- administered_on).
-- Idempotent: if-not-exists throughout, the guard is create-or-replace and
-- the trigger is dropped-and-created by name. No column, constraint, index or
-- trigger of an existing table is written, but the two rating foreign keys
-- add Postgres's own referential triggers on pilot.assessments: deleting a
-- rating takes the reviews that name it, a referenced rating's key cannot be
-- changed (no writer changes one), and TRUNCATE pilot.assessments now needs
-- CASCADE. The first apply takes a SHARE ROW EXCLUSIVE lock on
-- pilot.assessments for the FK check, bounded by the runner's lock_timeout.
-- No begin;/commit; here: the runner opens the transaction.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'pilot' and table_name = 'assessments' and column_name = 'administered_on'
  ) then
    raise exception 'SKILL_RATING_PAIR_REVIEWS_NOT_READY: apply the assessment-protocols migration first';
  end if;
end
$$;

create table if not exists pilot.skill_rating_pair_reviews (
  organization_id        text not null,
  review_id              uuid not null default gen_random_uuid(),
  athlete_id             text not null,
  earlier_assessment_id  uuid not null,
  newer_assessment_id    uuid not null,
  note                   text not null default '',
  reviewed_by_account_id text null,
  reviewed_by_role       text not null,
  reviewed_at            timestamptz not null default now(),
  constraint pilot_skill_rating_pair_reviews_pkey primary key (organization_id, review_id),
  constraint pilot_skill_rating_pair_reviews_org_fk
    foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade,
  constraint pilot_skill_rating_pair_reviews_athlete_fk
    foreign key (organization_id, athlete_id)
    references pilot.athletes(organization_id, athlete_id) on delete cascade,
  constraint pilot_skill_rating_pair_reviews_earlier_fk
    foreign key (organization_id, earlier_assessment_id)
    references pilot.assessments(organization_id, assessment_id) on delete cascade,
  constraint pilot_skill_rating_pair_reviews_newer_fk
    foreign key (organization_id, newer_assessment_id)
    references pilot.assessments(organization_id, assessment_id) on delete cascade,
  constraint pilot_skill_rating_pair_reviews_reviewed_by_fk
    foreign key (reviewed_by_account_id) references pilot.accounts(account_id) on delete set null,
  constraint pilot_skill_rating_pair_reviews_two_ratings_check
    check (earlier_assessment_id <> newer_assessment_id),
  constraint pilot_skill_rating_pair_reviews_role_check
    check (reviewed_by_role in ('coach', 'organization_admin', 'admin')),
  -- The rating note's own cap (assessmentResults.ts parseNote).
  constraint pilot_skill_rating_pair_reviews_note_check
    check (char_length(note) <= 500)
);

-- The read: one athlete's reviews of the pairs shown, newest first.
create index if not exists idx_skill_rating_pair_reviews_by_pair
  on pilot.skill_rating_pair_reviews(organization_id, athlete_id, newer_assessment_id, earlier_assessment_id, reviewed_at desc);

-- The two rating cascades.
create index if not exists idx_skill_rating_pair_reviews_by_earlier
  on pilot.skill_rating_pair_reviews(organization_id, earlier_assessment_id);

create index if not exists idx_skill_rating_pair_reviews_by_newer
  on pilot.skill_rating_pair_reviews(organization_id, newer_assessment_id);

create or replace function pilot.skill_rating_pair_reviews_guard()
returns trigger
language plpgsql
as $skill_rating_pair_reviews_guard$
begin
  if tg_op = 'DELETE' then
    -- A cascade (a rating, the athlete or the gym going) takes the row; a
    -- hand never does.
    if pg_trigger_depth() = 1 then
      raise exception 'SKILL_RATING_REVIEW_IS_NOT_DELETED'
        using errcode = '23514', constraint = 'pilot_skill_rating_pair_reviews_no_delete';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    -- From inside another trigger: only an account removal's set null.
    if pg_trigger_depth() > 1
       and (new.organization_id, new.review_id, new.athlete_id, new.earlier_assessment_id,
            new.newer_assessment_id, new.note, new.reviewed_by_role, new.reviewed_at)
           is not distinct from
           (old.organization_id, old.review_id, old.athlete_id, old.earlier_assessment_id,
            old.newer_assessment_id, old.note, old.reviewed_by_role, old.reviewed_at)
       and (new.reviewed_by_account_id is not distinct from old.reviewed_by_account_id
            or new.reviewed_by_account_id is null) then
      return new;
    end if;
    raise exception 'SKILL_RATING_REVIEW_IS_FIXED'
      using errcode = '23514', constraint = 'pilot_skill_rating_pair_reviews_fixed';
  end if;

  -- INSERT. The two rows are this live athlete's skill ratings of one skill,
  -- on one protocol version and one scale, both administered, the earlier
  -- before the newer in SKREG-1's order (administered_on, created_at,
  -- assessment_id). Read only; neither rating is touched.
  if not exists (
    select 1
      from pilot.assessments e
      join pilot.assessments n
        on n.organization_id = e.organization_id and n.athlete_id = e.athlete_id
       and n.protocol_id = e.protocol_id and n.protocol_version = e.protocol_version
       and n.assessment_type = e.assessment_type
       -- = , not is-not-distinct-from: a rating with no scale is never compared.
       and (n.result->>'scale') = (e.result->>'scale')
      join pilot.athletes ath
        on ath.organization_id = e.organization_id and ath.athlete_id = e.athlete_id
     where e.organization_id = new.organization_id and e.assessment_id = new.earlier_assessment_id
       and n.assessment_id = new.newer_assessment_id
       and e.athlete_id = new.athlete_id
       and ath.deleted_at is null
       and e.assessment_type = 'skill_rubric'
       and e.protocol_id like 'ppbf-skill-rating-%'
       and e.administered_on is not null and n.administered_on is not null
       and (e.administered_on, e.created_at, e.assessment_id::text)
           < (n.administered_on, n.created_at, n.assessment_id::text)
  ) then
    raise exception 'SKILL_RATING_REVIEW_PAIR_OF_THIS_ATHLETE'
      using errcode = '23514', constraint = 'pilot_skill_rating_pair_reviews_pair_of_athlete';
  end if;

  -- The writer holds an active seat in this gym with the role recorded.
  if new.reviewed_by_account_id is null or not exists (
    select 1 from pilot.organization_memberships om
      join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = new.reviewed_by_account_id and om.organization_id = new.organization_id
       and om.active_flag and om.role = new.reviewed_by_role
       and a.active_flag and a.deleted_at is null
  ) then
    raise exception 'SKILL_RATING_REVIEW_WRITER_OF_THIS_GYM'
      using errcode = '23514', constraint = 'pilot_skill_rating_pair_reviews_writer_of_gym';
  end if;

  new.reviewed_at := now();
  return new;
end;
$skill_rating_pair_reviews_guard$;

drop trigger if exists trg_skill_rating_pair_reviews_guard on pilot.skill_rating_pair_reviews;
create trigger trg_skill_rating_pair_reviews_guard
  before insert or update or delete on pilot.skill_rating_pair_reviews
  for each row execute function pilot.skill_rating_pair_reviews_guard();

comment on table pilot.skill_rating_pair_reviews is
  'A staff member''s dated mark that they reviewed one pair of skill ratings where the newer is lower than an earlier one (CAP-F-009, SKREG-2), with an optional note. Append-only; changes no rating and not what counts as lower; staff only.';
