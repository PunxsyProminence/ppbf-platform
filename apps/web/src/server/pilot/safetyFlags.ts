import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { query, queryOne, withTransaction } from './db';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { assertActivityOfAthlete } from './gymReferences';
import { hasUnsafeBehaviorPrefix, isUnsafeBehaviorFlagCode } from './unsafeBehaviorFlags';

// pilot.safety_flags, pilot.v_flag_calibration, pilot.return_to_training_plans
// and pilot.return_to_training_steps are owned by
// infra/azure/pilot_slice_postgres_safety_flags_migration.sql, applied
// through the apply-migrations workflow like every other table. Nothing here
// issues DDL.
//
// THE DESIGN PREMISE THIS MODULE EXISTS TO SERVE: a flag system tuned to
// never be wrong is tuned to never fire. resolveSafetyFlag requires a note
// on every resolution -- not friction, the training signal -- because it is
// the only mechanism by which a false positive is ever identified as one.
//
// PER-ATHLETE AUTHORITY IS ENFORCED BY THE CALLER, NOT HERE. Every function
// below is organization-scoped data access only: it will happily read or
// write a flag for any athlete in the organization it is given. The rule that
// a coach may only touch flags for athletes they are assigned to (or hold an
// active coverage grant for) lives in the route, which is where the sibling
// training-holds module enforces the identical rule. A new caller of
// listOpenSafetyFlags/raiseSafetyFlag/resolveSafetyFlag MUST apply that gate
// itself -- getSafetyFlagById exists so it can, by naming the flag's subject
// before anything acts on it.
//
// MEDICAL DETERMINATIONS ARE NEVER COMPUTED HERE. No function in this
// module infers, shortens, or clears a rest period. A confirmed concussion,
// its rest period, and the earliest return date are all human-entered on
// pilot.return_to_training_plans; advancing a
// pilot.return_to_training_steps row is always a named human decision with
// a reason, never an automated clearance.

export type SafetyFlagClass = 'system_guidance' | 'external_rule';
export type SafetyFlagSeverity = 'advisory' | 'attention' | 'blocking_display';
export type SafetyFlagTriggeredBy = 'shadow_inference' | 'rule_evaluation' | 'human_entry';
export type SafetyFlagStatus = 'open' | 'acknowledged' | 'bypassed' | 'upheld' | 'expired' | 'withdrawn';
export type SafetyFlagResolution =
  | 'false_positive'
  | 'true_but_not_actionable'
  | 'acted_on'
  | 'acknowledged_external_constraint'
  | 'deferred';

// Flag codes pilot_safety_flags_medical_human_only requires
// triggered_by='human_entry' on. Kept as one exported set so the pre-insert
// check here and the constraint it mirrors can never silently drift apart.
export const MEDICAL_HUMAN_ONLY_FLAG_CODES: ReadonlySet<string> = new Set([
  'medical_clearance_missing',
  'concussion_rest_period',
  'rtp_not_cleared',
]);

const MIN_NOTE_LENGTH = 10;

export interface SafetyFlagRow {
  organization_id: string;
  flag_id: string;
  athlete_id: string | null;
  person_account_id: string | null;
  flag_class: SafetyFlagClass;
  flag_code: string;
  severity: SafetyFlagSeverity;
  triggered_by: SafetyFlagTriggeredBy;
  trigger_detail: string;
  evidence_basis: string;
  confidence_note: string;
  source_activity_id: string | null;
  source_reference: string | null;
  status: SafetyFlagStatus;
  resolution: SafetyFlagResolution | null;
  resolved_by_account_id: string | null;
  resolved_by_role: string | null;
  resolved_at: string | null;
  coach_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface FlagCalibrationRow {
  organization_id: string;
  flag_code: string;
  flag_class: SafetyFlagClass;
  total_raised: number;
  called_false_positive: number;
  acted_on: number;
  true_not_actionable: number;
  still_open: number;
  false_positive_pct: string | null;
  first_raised: string;
  last_raised: string;
}

const FLAG_FIELDS =
  'organization_id, flag_id, athlete_id, person_account_id, flag_class, flag_code, severity, '
  + 'triggered_by, trigger_detail, evidence_basis, confidence_note, source_activity_id, source_reference, '
  + 'status, resolution, resolved_by_account_id, resolved_by_role, resolved_at, coach_note, '
  + 'created_at, updated_at';

export interface RaiseSafetyFlagInput {
  organizationId: string;
  athleteId?: string | null;
  personAccountId?: string | null;
  flagClass: SafetyFlagClass;
  flagCode: string;
  severity?: SafetyFlagSeverity;
  triggeredBy: SafetyFlagTriggeredBy;
  triggerDetail?: string;
  evidenceBasis?: string;
  confidenceNote?: string;
  sourceActivityId?: string | null;
  sourceReference?: string | null;
}

/**
 * Raises a flag. A medical-vocabulary flag_code (see
 * MEDICAL_HUMAN_ONLY_FLAG_CODES) is refused up front for anything but
 * triggered_by='human_entry' -- pilot_safety_flags_medical_human_only is
 * the real enforcement, this is just a clean error ahead of the raw
 * constraint violation.
 */
export async function raiseSafetyFlag(input: RaiseSafetyFlagInput): Promise<SafetyFlagRow> {
  if (!input.athleteId && !input.personAccountId) {
    throw new ValidationError(
      'A safety flag needs an athlete_id or a person_account_id.',
      'SAFETY_FLAG_SUBJECT_REQUIRED',
    );
  }
  if (MEDICAL_HUMAN_ONLY_FLAG_CODES.has(input.flagCode) && input.triggeredBy !== 'human_entry') {
    throw new ValidationError(
      `${input.flagCode} may not be raised by SHADOW; it requires human entry.`,
      'SAFETY_FLAG_MEDICAL_CODE_REQUIRES_HUMAN_ENTRY',
    );
  }
  // Unsafe-behaviour types (unsafeBehaviorFlags.ts): a code under the
  // reserved prefix must be one of the listed types, and is raised by a
  // person, never by SHADOW (lane SAFE-1, Overwatch GO on #2481). There is no
  // database constraint behind this; this function is the only writer.
  if (hasUnsafeBehaviorPrefix(input.flagCode)) {
    if (!isUnsafeBehaviorFlagCode(input.flagCode)) {
      throw new ValidationError(
        `${input.flagCode} is not a listed unsafe-behaviour type.`,
        'SAFETY_FLAG_UNKNOWN_UNSAFE_BEHAVIOR_TYPE',
      );
    }
    if (input.triggeredBy !== 'human_entry') {
      throw new ValidationError(
        `${input.flagCode} is raised by a person only; it requires human entry.`,
        'SAFETY_FLAG_UNSAFE_BEHAVIOR_REQUIRES_HUMAN_ENTRY',
      );
    }
  }

  await assertActivityOfAthlete(input.organizationId, input.sourceActivityId, input.athleteId, 'source_activity_id');

  const flagId = randomUUID();
  const row = await queryOne<SafetyFlagRow>(
    `insert into pilot.safety_flags
       (organization_id, flag_id, athlete_id, person_account_id, flag_class, flag_code, severity,
        triggered_by, trigger_detail, evidence_basis, confidence_note, source_activity_id, source_reference)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     returning ${FLAG_FIELDS}`,
    [
      input.organizationId,
      flagId,
      input.athleteId ?? null,
      input.personAccountId ?? null,
      input.flagClass,
      input.flagCode,
      input.severity ?? 'advisory',
      input.triggeredBy,
      input.triggerDetail ?? '',
      input.evidenceBasis ?? '',
      input.confidenceNote ?? '',
      input.sourceActivityId ?? null,
      input.sourceReference ?? null,
    ],
  );
  if (!row) {
    throw new Error('Unable to raise safety flag.');
  }
  return row;
}

/**
 * Refuses a person subject who is not of this gym: homed here, or an active
 * member here. An account of another gym and an id nobody holds get the same
 * 404, from the same single read, so the answer does not say whether an
 * account id exists elsewhere (audit F-06). Only the log tells them apart.
 */
export async function assertFlagSubjectOfOrganization(organizationId: string, accountId: string): Promise<void> {
  const account = await queryOne<{ of_organization: boolean }>(
    `select (a.organization_id = $2
             or exists (select 1 from pilot.organization_memberships m
                         where m.account_id = a.account_id
                           and m.organization_id = $2
                           and m.active_flag = true)) as of_organization
       from pilot.accounts a
      where a.account_id = $1`,
    [accountId, organizationId],
  );
  if (account?.of_organization === true) return;
  console.warn('safety-flag-subject-refused', { reason: account ? 'other_organization' : 'unknown_account' });
  throw new NotFoundError('No account with that ID in this gym.', 'SAFETY_FLAG_PERSON_NOT_FOUND');
}

export async function listOpenSafetyFlags(
  organizationId: string,
  filter: { flagClass?: SafetyFlagClass; severity?: SafetyFlagSeverity; athleteId?: string } = {},
): Promise<SafetyFlagRow[]> {
  return query<SafetyFlagRow>(
    `select ${FLAG_FIELDS}
     from pilot.safety_flags
     where organization_id = $1
       and status = 'open'
       and ($2::text is null or flag_class = $2)
       and ($3::text is null or severity = $3)
       and ($4::text is null or athlete_id = $4)
     order by
       case severity when 'blocking_display' then 0 when 'attention' then 1 else 2 end,
       created_at desc`,
    [organizationId, filter.flagClass ?? null, filter.severity ?? null, filter.athleteId ?? null],
  );
}

/** What the open-flag board needs to name a flag's subject (SAFEQUEUE-1). */
export interface SafetyFlagSubjectFacts {
  /** The athlete the flag is about: its own athlete_id, else the athlete the subject login belongs to. */
  subject_athlete_found: boolean;
  /** Null when there is no athlete row, or it is marked deleted: a deleted athlete lends no name. */
  subject_athlete_name: string | null;
  subject_athlete_deleted: boolean;
  /** The subject login's role in this gym (active membership, else its home role here); null if neither. */
  subject_person_role: string | null;
  /** True when the subject login belongs to an athlete of this gym (link may since be cleared). */
  subject_person_is_athlete_login: boolean;
}

/**
 * listOpenSafetyFlags with the facts that name each row's subject, read in the
 * same statement. Same rows, same order (flag_id added as a tie-break), so the
 * caller's per-row visibility filter sees exactly what it saw before; the
 * caller names only the rows that filter keeps. listOpenSafetyFlags stays as it
 * is for its other reader (safetyReview.ts).
 */
export async function listOpenSafetyFlagsWithSubjects(
  organizationId: string,
  filter: { flagClass?: SafetyFlagClass; severity?: SafetyFlagSeverity; athleteId?: string } = {},
): Promise<Array<SafetyFlagRow & SafetyFlagSubjectFacts>> {
  const fields = FLAG_FIELDS.split(',').map((field) => `f.${field.trim()}`).join(', ');
  return query<SafetyFlagRow & SafetyFlagSubjectFacts>(
    `select ${fields},
            subject_athlete.athlete_id is not null as subject_athlete_found,
            case when subject_athlete.deleted_at is null then nullif(btrim(subject_athlete.full_name), '') end
              as subject_athlete_name,
            coalesce(subject_athlete.deleted_at is not null, false) as subject_athlete_deleted,
            coalesce(
              subject_membership.role,
              case when subject_account.organization_id = f.organization_id then subject_account.role end
            ) as subject_person_role,
            coalesce(subject_account.organization_id = f.organization_id
                     and (subject_account.role = 'athlete' or subject_account.athlete_id is not null), false)
              as subject_person_is_athlete_login
     from pilot.safety_flags f
     left join pilot.accounts subject_account
       on subject_account.account_id = f.person_account_id
     left join pilot.organization_memberships subject_membership
       on subject_membership.account_id = f.person_account_id
      and subject_membership.organization_id = f.organization_id
      and subject_membership.active_flag = true
     left join pilot.athletes subject_athlete
       on subject_athlete.organization_id = f.organization_id
      and subject_athlete.athlete_id = coalesce(
            f.athlete_id,
            case when subject_account.organization_id = f.organization_id then subject_account.athlete_id end)
     where f.organization_id = $1
       and f.status = 'open'
       and ($2::text is null or f.flag_class = $2)
       and ($3::text is null or f.severity = $3)
       and ($4::text is null or f.athlete_id = $4)
     order by
       case f.severity when 'blocking_display' then 0 when 'attention' then 1 else 2 end,
       f.created_at desc,
       f.flag_id`,
    [organizationId, filter.flagClass ?? null, filter.severity ?? null, filter.athleteId ?? null],
  );
}

/**
 * One flag by id, organization-scoped.
 *
 * Exists so a caller can learn WHOSE flag it is before acting on it. The
 * route's coach-authority check needs the flag's subject before
 * resolveSafetyFlag runs -- exactly as training-holds needs
 * getTrainingHoldById before liftTrainingHold -- and, like that sibling, the
 * caller must report "not yours" and "not real" identically, so a flag id
 * cannot be probed across the roster.
 */
export async function getSafetyFlagById(
  organizationId: string,
  flagId: string,
): Promise<SafetyFlagRow | null> {
  return queryOne<SafetyFlagRow>(
    `select ${FLAG_FIELDS}
     from pilot.safety_flags
     where organization_id = $1 and flag_id = $2`,
    [organizationId, flagId],
  );
}

export interface ResolveSafetyFlagInput {
  organizationId: string;
  flagId: string;
  status: 'acknowledged' | 'bypassed' | 'upheld' | 'withdrawn';
  resolution: SafetyFlagResolution;
  coachNote: string;
  resolvedByAccountId: string;
  resolvedByRole: string;
}

/**
 * Resolves an open flag. Refuses up front, ahead of the raw constraint
 * violations, for the same two reasons the migration enforces:
 * - a note under 10 characters (pilot_safety_flags_note_required)
 * - status='bypassed' on an external_rule flag (pilot_safety_flags_external_not_bypassed)
 */
export async function resolveSafetyFlag(input: ResolveSafetyFlagInput): Promise<SafetyFlagRow> {
  if (input.coachNote.trim().length < MIN_NOTE_LENGTH) {
    throw new ValidationError(
      `Resolution note must be at least ${MIN_NOTE_LENGTH} characters.`,
      'SAFETY_FLAG_NOTE_TOO_SHORT',
    );
  }

  const existing = await queryOne<Pick<SafetyFlagRow, 'flag_class'>>(
    `select flag_class from pilot.safety_flags where organization_id = $1 and flag_id = $2`,
    [input.organizationId, input.flagId],
  );
  if (!existing) {
    throw new NotFoundError('That safety flag does not exist.', 'SAFETY_FLAG_NOT_FOUND');
  }
  if (existing.flag_class === 'external_rule' && input.status === 'bypassed') {
    throw new ConflictError(
      'An external-rule flag cannot be bypassed; use status=acknowledged instead.',
      'SAFETY_FLAG_EXTERNAL_RULE_CANNOT_BYPASS',
    );
  }

  const row = await queryOne<SafetyFlagRow>(
    `update pilot.safety_flags
       set status = $3, resolution = $4, coach_note = $5,
           resolved_by_account_id = $6, resolved_by_role = $7, resolved_at = now(), updated_at = now()
     where organization_id = $1 and flag_id = $2 and status = 'open'
     returning ${FLAG_FIELDS}`,
    [
      input.organizationId,
      input.flagId,
      input.status,
      input.resolution,
      input.coachNote.trim(),
      input.resolvedByAccountId,
      input.resolvedByRole,
    ],
  );
  if (!row) {
    throw new ConflictError(
      'That safety flag is not open, or does not exist.',
      'SAFETY_FLAG_NOT_FOUND_OR_NOT_OPEN',
    );
  }
  return row;
}

export async function getFlagCalibration(organizationId: string): Promise<FlagCalibrationRow[]> {
  return query<FlagCalibrationRow>(
    `select organization_id, flag_code, flag_class, total_raised, called_false_positive, acted_on,
            true_not_actionable, still_open, false_positive_pct, first_raised, last_raised
     from pilot.v_flag_calibration
     where organization_id = $1
     order by total_raised desc`,
    [organizationId],
  );
}

// ---------------------------------------------------------------------------
// Return-to-training intensity progression.

export type RttTriggeringEvent =
  | 'confirmed_concussion'
  | 'knockout'
  | 'technical_knockout'
  | 'injury'
  | 'illness'
  | 'other';
export type RttPlanStatus = 'active' | 'completed' | 'cancelled';
export type RttPermittedContact = 'none' | 'light_technical' | 'conditioned' | 'controlled_sparring' | 'open_sparring';
export type RttScaleLevel = 'A' | 'B' | 'C';

export interface ReturnToTrainingPlanRow {
  organization_id: string;
  plan_id: string;
  athlete_id: string;
  triggering_event: RttTriggeringEvent;
  event_date: string;
  authority_source: string;
  rest_period_days: number | null;
  earliest_return_date: string | null;
  medical_clearance_on_file: boolean;
  entered_by_account_id: string;
  entered_by_role: string;
  entered_at: string;
  status: RttPlanStatus;
  note: string;
}

export interface ReturnToTrainingStepRow {
  organization_id: string;
  step_id: string;
  plan_id: string;
  week_number: number;
  intensity_label: string;
  permitted_contact: RttPermittedContact;
  permitted_scale_level: RttScaleLevel | null;
  planned_note: string;
  advanced_by_account_id: string | null;
  advanced_at: string | null;
  advancement_note: string | null;
}

const PLAN_FIELDS =
  'organization_id, plan_id, athlete_id, triggering_event, event_date, authority_source, rest_period_days, '
  + 'earliest_return_date, medical_clearance_on_file, entered_by_account_id, entered_by_role, entered_at, '
  + 'status, note';

const STEP_FIELDS =
  'organization_id, step_id, plan_id, week_number, intensity_label, permitted_contact, permitted_scale_level, '
  + 'planned_note, advanced_by_account_id, advanced_at, advancement_note';

export interface CreateReturnToTrainingPlanInput {
  organizationId: string;
  athleteId: string;
  triggeringEvent: RttTriggeringEvent;
  eventDate: string;
  authoritySource: string;
  restPeriodDays?: number | null;
  earliestReturnDate?: string | null;
  medicalClearanceOnFile?: boolean;
  enteredByAccountId: string;
  enteredByRole: string;
  note?: string;
}

/**
 * The rest period and earliest return date are HUMAN-ENTERED from the
 * governing rule (USA Boxing rulebook, a physician) -- this function never
 * computes either.
 */
export async function createReturnToTrainingPlan(
  input: CreateReturnToTrainingPlanInput,
  // Given, the insert joins the caller's transaction (createPlanLinkedToInjury).
  client?: PoolClient,
): Promise<ReturnToTrainingPlanRow> {
  const planId = randomUUID();
  const insert = (text: string, params: unknown[]) => (client
    ? client.query<ReturnToTrainingPlanRow>(text, params).then((result) => result.rows[0] ?? null)
    : queryOne<ReturnToTrainingPlanRow>(text, params));
  const row = await insert(
    `insert into pilot.return_to_training_plans
       (organization_id, plan_id, athlete_id, triggering_event, event_date, authority_source,
        rest_period_days, earliest_return_date, medical_clearance_on_file, entered_by_account_id,
        entered_by_role, note)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     returning ${PLAN_FIELDS}`,
    [
      input.organizationId,
      planId,
      input.athleteId,
      input.triggeringEvent,
      input.eventDate,
      input.authoritySource,
      input.restPeriodDays ?? null,
      input.earliestReturnDate ?? null,
      input.medicalClearanceOnFile ?? false,
      input.enteredByAccountId,
      input.enteredByRole,
      input.note ?? '',
    ],
  );
  if (!row) {
    throw new Error('Unable to create return-to-training plan.');
  }
  return row;
}

export async function listReturnToTrainingPlans(
  organizationId: string,
  filter: { athleteId?: string; status?: RttPlanStatus } = {},
): Promise<ReturnToTrainingPlanRow[]> {
  return query<ReturnToTrainingPlanRow>(
    `select ${PLAN_FIELDS}
     from pilot.return_to_training_plans
     where organization_id = $1
       and ($2::text is null or athlete_id = $2)
       and ($3::text is null or status = $3)
     order by entered_at desc`,
    [organizationId, filter.athleteId ?? null, filter.status ?? null],
  );
}

export interface AddReturnToTrainingStepInput {
  organizationId: string;
  planId: string;
  weekNumber: number;
  intensityLabel: string;
  permittedContact?: RttPermittedContact;
  permittedScaleLevel?: RttScaleLevel | null;
  plannedNote?: string;
}

/**
 * A step is added only to an active plan. The insert itself checks that,
 * holding the plan row `for share`, so it cannot land on a plan that
 * completeReturnToTrainingPlan is finishing at the same moment: whichever
 * locks the plan row first wins, and the other is refused.
 */
export async function addReturnToTrainingStep(
  input: AddReturnToTrainingStepInput,
): Promise<ReturnToTrainingStepRow> {
  const stepId = randomUUID();
  let row: ReturnToTrainingStepRow | null;
  try {
    row = await queryOne<ReturnToTrainingStepRow>(
      `insert into pilot.return_to_training_steps
         (organization_id, step_id, plan_id, week_number, intensity_label, permitted_contact,
          permitted_scale_level, planned_note)
       select $1::text, $2::text, $3::text, $4::integer, $5::text, $6::text, $7::text, $8::text
        where exists (
          select 1 from pilot.return_to_training_plans
           where organization_id = $1 and plan_id = $3 and status = 'active'
           for share)
       returning ${STEP_FIELDS}`,
      [
        input.organizationId,
        stepId,
        input.planId,
        input.weekNumber,
        input.intensityLabel,
        input.permittedContact ?? 'none',
        input.permittedScaleLevel ?? null,
        input.plannedNote ?? '',
      ],
    );
  } catch (error) {
    const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === '23505' && constraint === 'pilot_rtt_steps_week_uq') {
      throw new ConflictError(
        'A return-to-training step already exists for that week.',
        'RTT_STEP_WEEK_DUPLICATE',
      );
    }
    throw error;
  }
  if (!row) {
    throw new ConflictError(
      'That return-to-training plan is not active, or does not exist; steps are added to an active plan.',
      'RTT_PLAN_NOT_ACTIVE',
    );
  }
  return row;
}

export async function listReturnToTrainingSteps(
  organizationId: string,
  planId: string,
): Promise<ReturnToTrainingStepRow[]> {
  return query<ReturnToTrainingStepRow>(
    `select ${STEP_FIELDS}
     from pilot.return_to_training_steps
     where organization_id = $1 and plan_id = $2
     order by week_number asc`,
    [organizationId, planId],
  );
}

export interface AdvanceReturnToTrainingStepInput {
  organizationId: string;
  stepId: string;
  advancedByAccountId: string;
  advancementNote: string;
}

/**
 * Advancing a step is a decision, never an automated clearance. Refuses a
 * note under 10 characters up front, matching pilot_rtt_steps_advance.
 */
export async function advanceReturnToTrainingStep(
  input: AdvanceReturnToTrainingStepInput,
): Promise<ReturnToTrainingStepRow> {
  if (input.advancementNote.trim().length < MIN_NOTE_LENGTH) {
    throw new ValidationError(
      `Advancement note must be at least ${MIN_NOTE_LENGTH} characters.`,
      'RTT_STEP_ADVANCEMENT_NOTE_REQUIRED',
    );
  }

  const row = await queryOne<ReturnToTrainingStepRow>(
    `update pilot.return_to_training_steps
       set advanced_by_account_id = $3, advanced_at = now(), advancement_note = $4
     where organization_id = $1 and step_id = $2 and advanced_at is null
     returning ${STEP_FIELDS}`,
    [input.organizationId, input.stepId, input.advancedByAccountId, input.advancementNote.trim()],
  );
  if (!row) {
    throw new ConflictError(
      'That return-to-training step is not awaiting advancement, or does not exist.',
      'RTT_STEP_NOT_FOUND_OR_ALREADY_ADVANCED',
    );
  }
  return row;
}

export interface CompleteReturnToTrainingPlanInput {
  organizationId: string;
  planId: string;
}

/**
 * Finishes a plan: the coach's decision, never automatic (an automatic close
 * after the last listed week would shut out a week the coach still means to
 * add). Only an active plan with at least one step, every step advanced, is
 * finished. One transaction: the plan row is locked `for update` first, so a
 * step being added at the same moment (addReturnToTrainingStep holds the
 * same row `for share`) either lands before the steps are read here -- and
 * the finish is refused -- or is refused itself. Who finished it and when
 * are the caller's audit row; the plan has no column for them.
 */
export async function completeReturnToTrainingPlan(
  input: CompleteReturnToTrainingPlanInput,
): Promise<ReturnToTrainingPlanRow> {
  return withTransaction(async (client) => {
    const locked = await client.query<Pick<ReturnToTrainingPlanRow, 'status'>>(
      `select status from pilot.return_to_training_plans
        where organization_id = $1 and plan_id = $2
        for update`,
      [input.organizationId, input.planId],
    );
    const plan = locked.rows[0];
    if (!plan) {
      throw new NotFoundError('Return-to-training plan not found.', 'RTT_PLAN_NOT_FOUND');
    }
    if (plan.status !== 'active') {
      throw new ConflictError(`This plan is ${plan.status}; only an active plan is finished.`, 'RTT_PLAN_NOT_ACTIVE');
    }
    const counted = await client.query<{ total: number; waiting: number }>(
      `select count(*)::int as total, count(*) filter (where advanced_at is null)::int as waiting
         from pilot.return_to_training_steps
        where organization_id = $1 and plan_id = $2`,
      [input.organizationId, input.planId],
    );
    const { total, waiting } = counted.rows[0] ?? { total: 0, waiting: 0 };
    if (total === 0) {
      throw new ConflictError('This plan has no steps; a plan is finished after its steps are advanced.', 'RTT_PLAN_NO_STEPS');
    }
    if (waiting > 0) {
      throw new ConflictError(
        'This plan has a step not yet advanced; advance every step before finishing the plan.',
        'RTT_PLAN_STEPS_REMAIN',
      );
    }
    const updated = await client.query<ReturnToTrainingPlanRow>(
      `update pilot.return_to_training_plans
          set status = 'completed'
        where organization_id = $1 and plan_id = $2 and status = 'active'
        returning ${PLAN_FIELDS}`,
      [input.organizationId, input.planId],
    );
    const row = updated.rows[0];
    if (!row) {
      throw new Error('Unable to finish return-to-training plan.');
    }
    return row;
  });
}
