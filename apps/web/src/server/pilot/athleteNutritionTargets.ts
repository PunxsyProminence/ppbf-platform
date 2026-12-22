import { randomUUID } from 'node:crypto';

import { gymDayIso } from '@/src/lib/gymTime';
import { resolveSleepBand } from '@/src/shared/nutritionRecoveryBands';

import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { isMinor } from './wallDisplay';

/**
 * A coach's nutrition targets and meal plan for one athlete (NUTRI-2 N2-6a, docs/current/NUTRI2_PLAN.md sections 2.1, 3 and 4.2;
 * migration M1, pilot.athlete_nutrition_targets and pilot.athlete_meal_plans; the owner's "B" ruling, OD-2026-12-19-001).
 *
 * COACH-SET DATA, NEVER AN APP NUMBER. This module stores what a coach typed and reads it back. It proposes, derives, scores and compares
 * nothing: no target is calculated from body mass here, no intake is compared with a target here (that is the rules module, N2-8a), and no
 * meal plan is drafted by AI (OD-2026-12-16-005). When no target is set for a kind the answer is null ("No <thing> set: ask the coach"),
 * never a fallback.
 *
 * TARGETS. Five kinds: energy in kcal a day, protein, carbohydrate and fat in grams per kg of body mass a day, fluid in ml a day. A target
 * is a low and a high; one value alone (the other null) is allowed; BOTH null clears the kind. Every set or clear needs a REASON (1 to
 * 500 characters after trimming). The method is coach_entered, or equation_helper when the coach used the helper that shows the equations
 * the ISSN position names (S6); only the resulting number is stored. The source key is chosen HERE from the method, never taken from the
 * request: coach_entered stores "coach", equation_helper stores "S6".
 *
 * MEAL PLAN. Text a coach wrote (1 to 4000 characters), with a start date and an optional end date. A null text withdraws the plan (the row
 * keeps the dates of the plan it withdraws). The plan in force is the newest row by plan_seq, unless that row is a withdrawal (then none); a plan whose end date has
 * passed is reported as ended, and one whose start date is still ahead as not started, each with its dates, and neither is hidden (the newest row wins
 * the moment it is written: a coach who wants the next plan to begin later writes it then). The table has no reason column, so a plan carries none.
 *
 * APPEND-ONLY. Every set, change, clear or withdrawal inserts a row; the newest row per (athlete, kind) or per athlete is in force and the
 * rows before it are the record of who set what. No UPDATE, no DELETE. Each write records an audit event in the SAME transaction, ids only
 * (the value and the text stay in the tables), shadow_mirror false: whether a family sees a child's targets is not decided.
 *
 * SLEEP TARGET (N2-6b, pilot.athlete_sleep_targets). A coach's band for one athlete in hours a night: BOTH min and max, or both null to clear (the table's own
 * check). Each is 0 to 24 with at most one decimal place (numeric(3,1) would round a second one), min not above max, and a reason is required either way.
 * The source key is always "coach". The row in force is the newest by target_seq unless it is a clear (then none). The module compares nothing with it: the
 * age default, the 7-day average and any warning are the bands module's and the rules module's (N2-8a, N2-8b). Parents have no path to it (plan section 3).
 *
 * WHO. Staff only: coach, organization_admin or admin, with an ACTIVE membership in this organization in one of those roles (not the
 * account's home role), for an athlete assertActorCanAccessAthlete lets them reach. Athletes, guardians, volunteers, board and platform
 * owner get nothing from this module (plan section 3: an athlete reads their own plan through the later athlete reader, a parent through
 * the later parent reader). One message for every refusal, so a response cannot reveal whether an athlete exists.
 */

export const NUTRITION_TARGET_KINDS = [
  'energy_kcal_day',
  'protein_g_kg_day',
  'carbohydrate_g_kg_day',
  'fat_g_kg_day',
  'fluid_ml_day',
] as const;
export type NutritionTargetKind = (typeof NUTRITION_TARGET_KINDS)[number];

export const NUTRITION_TARGET_METHODS = ['coach_entered', 'equation_helper'] as const;
export type NutritionTargetMethod = (typeof NUTRITION_TARGET_METHODS)[number];

/** The source key stored for each method (chosen here, never taken from the request). */
export const TARGET_SOURCE_KEY: Readonly<Record<NutritionTargetMethod, string>> = {
  coach_entered: 'coach',
  equation_helper: 'S6',
};

export const NUTRITION_TARGET_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export type NutritionTargetRole = (typeof NUTRITION_TARGET_ROLES)[number];

export const TARGET_REASON_MAX = 500;
export const MEAL_PLAN_TEXT_MAX = 4000;
const HISTORY_LIMIT = 30;
/** The same typing-slip bounds as the table's check (PROPOSED, not policy). */
const ABSOLUTE_KINDS: ReadonlySet<NutritionTargetKind> = new Set(['energy_kcal_day', 'fluid_ml_day']);
const ABSOLUTE_MAX = 20000;
const PER_KG_MAX = 50;

export interface NutritionTargetRow {
  target_id: string;
  athlete_id: string;
  kind: NutritionTargetKind;
  /** numeric(9,3) read back as a number; null = no low (or cleared). */
  value_min: number | null;
  value_max: number | null;
  method: NutritionTargetMethod;
  source_key: string;
  reason: string | null;
  set_by_account_id: string;
  set_by_role: NutritionTargetRole;
  set_at: string;
}

export interface MealPlanRow {
  plan_id: string;
  athlete_id: string;
  /** null = withdrawn. */
  plan_text: string | null;
  starts_on: string;
  ends_on: string | null;
  set_by_account_id: string;
  set_by_role: NutritionTargetRole;
  set_at: string;
}

export interface NutritionTargetInput {
  kind: NutritionTargetKind;
  valueMin: number | null;
  valueMax: number | null;
  method: NutritionTargetMethod;
  reason: string;
}

export interface MealPlanInput {
  planText: string | null;
  /** YYYY-MM-DD. Required even for a withdrawal (the plan being withdrawn). */
  startsOn: string;
  endsOn: string | null;
}

export interface SleepTargetRow {
  target_id: string;
  athlete_id: string;
  /** numeric(3,1) read back as a number; both null = cleared. */
  min_hours: number | null;
  max_hours: number | null;
  source_key: string;
  reason: string | null;
  set_by_account_id: string;
  set_by_role: NutritionTargetRole;
  set_at: string;
}

export interface SleepTargetInput {
  minHours: number | null;
  maxHours: number | null;
  reason: string;
}

export interface NutritionPlanReading {
  /** From pilot.athletes.dob at read time; an unknown date of birth reads as a minor. */
  athlete_is_minor: boolean;
  /** The row in force per kind: a set row, or null = no target set. */
  targets: Record<NutritionTargetKind, NutritionTargetRow | null>;
  /** Newest first, the last 30 rows across every kind. */
  target_history: NutritionTargetRow[];
  /** The newest meal plan with text, or null when none was written or the newest row withdrew it. */
  meal_plan: MealPlanRow | null;
  /** True when that plan's end date is before today (the gym's day): shown with its dates, not hidden. A display convenience, not a gate. */
  meal_plan_ended: boolean;
  /** True when that plan's start date is after today (the gym's day): the newest plan wins as soon as it is written, so a plan written ahead of time shows as not started. */
  meal_plan_not_started: boolean;
  /** Newest first, the last 30 rows. */
  meal_plan_history: MealPlanRow[];
  /** The newest sleep target, or null when none was written or the newest row cleared it ("No sleep target set: ask the coach"). */
  sleep_target: SleepTargetRow | null;
  /** Newest first, the last 30 rows. */
  sleep_target_history: SleepTargetRow[];
}

const TARGET_FIELDS = `target_id, athlete_id, kind, value_min::float8 as value_min, value_max::float8 as value_max, method, source_key, reason,
  set_by_account_id, set_by_role, set_at`;
const PLAN_FIELDS = `plan_id, athlete_id, plan_text, to_char(starts_on, 'YYYY-MM-DD') as starts_on, to_char(ends_on, 'YYYY-MM-DD') as ends_on,
  set_by_account_id, set_by_role, set_at`;

const SLEEP_FIELDS = `target_id, athlete_id, min_hours::float8 as min_hours, max_hours::float8 as max_hours, source_key, reason,
  set_by_account_id, set_by_role, set_at`;
/** The source key stored for every sleep target (chosen here, never taken from the request). */
export const SLEEP_SOURCE_KEY = 'coach';

export function isNutritionTargetKind(value: unknown): value is NutritionTargetKind {
  return typeof value === 'string' && (NUTRITION_TARGET_KINDS as readonly string[]).includes(value);
}

export function isNutritionTargetMethod(value: unknown): value is NutritionTargetMethod {
  return typeof value === 'string' && (NUTRITION_TARGET_METHODS as readonly string[]).includes(value);
}

/** True when this row actually targets anything; a cleared row does not. */
export function isTargetSet(row: NutritionTargetRow | null): row is NutritionTargetRow {
  return row !== null && (row.value_min !== null || row.value_max !== null);
}

function numberError(label: string, value: number | null, kind: NutritionTargetKind): string | null {
  if (value === null) return null;
  const max = ABSOLUTE_KINDS.has(kind) ? ABSOLUTE_MAX : PER_KG_MAX;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return `${label} must be a number from 0 to ${max}`;
  // numeric(9,3) would ROUND a fourth decimal place: a target the coach never typed. Refuse it instead.
  if (Math.round(value * 1000) / 1000 !== value) return `${label} may have at most three decimal places`;
  return null;
}

/** The reason a target input is refused, or null. Pure. Bounds are typing-slip bounds, never policy. */
export function nutritionTargetShapeError(input: NutritionTargetInput): string | null {
  if (!isNutritionTargetKind(input.kind)) return `kind must be one of: ${NUTRITION_TARGET_KINDS.join(', ')}`;
  if (!isNutritionTargetMethod(input.method)) return `method must be one of: ${NUTRITION_TARGET_METHODS.join(', ')}`;
  const low = numberError('value_min', input.valueMin, input.kind);
  if (low) return low;
  const high = numberError('value_max', input.valueMax, input.kind);
  if (high) return high;
  if (input.valueMin !== null && input.valueMax !== null && input.valueMin > input.valueMax) return 'value_min cannot be more than value_max';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return 'a reason is required';
  if (reason.length > TARGET_REASON_MAX) return `reason must be ${TARGET_REASON_MAX} characters or fewer`;
  return null;
}

/** True when this row actually sets a band; a cleared row does not. */
export function isSleepTargetSet(row: SleepTargetRow | null): row is SleepTargetRow {
  return row !== null && row.min_hours !== null && row.max_hours !== null;
}

/** The reason a sleep target input is refused, or null. Pure. Bounds are typing-slip bounds, never policy. */
export function sleepTargetShapeError(input: SleepTargetInput): string | null {
  const { minHours, maxHours } = input;
  const bothNull = minHours === null && maxHours === null;
  if (!bothNull) {
    if (minHours === null || maxHours === null) return 'send both min_hours and max_hours, or both null to clear the sleep target';
    for (const [label, value] of [['min_hours', minHours], ['max_hours', maxHours]] as const) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 24) return `${label} must be a number from 0 to 24`;
      // numeric(3,1) would ROUND a second decimal place: a band the coach never typed. Refuse it instead.
      if (Math.round(value * 10) / 10 !== value) return `${label} may have at most one decimal place`;
    }
    if (minHours > maxHours) return 'min_hours cannot be more than max_hours';
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return 'a reason is required';
  if (reason.length > TARGET_REASON_MAX) return `reason must be ${TARGET_REASON_MAX} characters or fewer`;
  return null;
}

function validIsoDate(text: unknown): text is string {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

/** The reason a meal plan input is refused, or null. Pure. */
export function mealPlanShapeError(input: MealPlanInput): string | null {
  if (!validIsoDate(input.startsOn)) return 'starts_on must be a date (YYYY-MM-DD)';
  if (input.endsOn !== null && !validIsoDate(input.endsOn)) return 'ends_on must be a date (YYYY-MM-DD), or null';
  if (input.endsOn !== null && input.endsOn < input.startsOn) return 'ends_on cannot be before starts_on';
  if (input.planText !== null) {
    if (typeof input.planText !== 'string') return 'plan_text must be text, or null to withdraw the plan';
    const text = input.planText.trim();
    if (text.length === 0) return 'plan_text cannot be empty: send null to withdraw the plan';
    if (text.length > MEAL_PLAN_TEXT_MAX) return `plan_text must be ${MEAL_PLAN_TEXT_MAX} characters or fewer`;
  }
  return null;
}

/** The actor's role HERE, from its active membership in this organization (not the account's home role). */
export async function targetRoleInOrganization(actor: ActorIdentity): Promise<NutritionTargetRole | null> {
  if (!(NUTRITION_TARGET_ROLES as readonly string[]).includes(actor.role)) return null;
  const membership = await queryOne<{ role: NutritionTargetRole }>(
    `select om.role
       from pilot.organization_memberships om
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag = true
        and om.role = any($3::text[])`,
    [actor.accountId, actor.organizationId, [...NUTRITION_TARGET_ROLES]],
  );
  return membership?.role ?? null;
}

/**
 * Throws ForbiddenError unless this actor is staff here AND reaches this athlete. One message for every refusal. Only access.ts's own
 * refusals ("Forbidden: ...") become this refusal; any other failure (the database down, a timeout) is rethrown, so an outage is never
 * reported to a coach as "you may not see this child's plan".
 */
export async function assertTargetAccess(actor: ActorIdentity, athleteId: string): Promise<NutritionTargetRole> {
  const role = await targetRoleInOrganization(actor);
  if (role) {
    try {
      await assertActorCanAccessAthlete({ ...actor, role }, athleteId);
      return role;
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith('Forbidden'))) throw error;
    }
  }
  throw new ForbiddenError('This account may not read or set nutrition targets for this athlete.', 'NUTRITION_TARGET_NOT_PERMITTED');
}

async function athleteIsMinorHere(organizationId: string, athleteId: string, now: Date): Promise<boolean> {
  // The access check already proved a live row; a row gone between the two reads is treated as a minor, as an unknown dob is.
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row ? isMinor(row.dob, now) : true;
}

/**
 * Whether a plan's end date has passed or its start date is still ahead, by the GYM's day (gymDayIso, America/New_York), not the UTC date: from about
 * 7 pm Eastern the UTC date is already tomorrow, and a plan must not read as ended on its own last evening. A display convenience, not a gate.
 */
export function mealPlanTiming(plan: Pick<MealPlanRow, 'starts_on' | 'ends_on'> | null, now: Date): { ended: boolean; notStarted: boolean } {
  if (plan === null) return { ended: false, notStarted: false };
  const today = gymDayIso(now) ?? now.toISOString().slice(0, 10);
  return { ended: plan.ends_on !== null && plan.ends_on < today, notStarted: plan.starts_on > today };
}

/**
 * What the ATHLETE reads of their own plan (NUTRI-2 N2-11a, GET /api/pilot/athlete/nutrition-plan; App Overwatch's rulings of 2026-12-19). COACH-SET DATA AS STORED, nothing converted
 * or calculated: the target in force per kind in its own units (per-kg for protein, carbohydrate and fat), the newest meal plan with text and its timing flags, the EFFECTIVE sleep band
 * (a coach's override with source 'coach', else the age default of plan 2.4 with source 'default', else null), and the coach's supervision words. NOT returned: any history, reason,
 * method, source key, setter id, role or name, date of birth, or whether the athlete is a minor. Every query is scoped by organization and athlete; the caller has already run the
 * athlete's own gate. Staff read the same tables through readNutritionPlan above; this is the athlete's door and carries no staff check.
 */
export interface OwnNutritionPlan {
  targets: Record<NutritionTargetKind, { value_min: number | null; value_max: number | null; set_at: string } | null>;
  meal_plan: { plan_text: string; starts_on: string; ends_on: string | null; set_at: string } | null;
  meal_plan_ended: boolean;
  meal_plan_not_started: boolean;
  /** The band in force: the SAME resolution the recovery rules use (resolveSleepBand), so the screen and the rules cannot disagree. null = ask the coach. */
  sleep_target: { min_hours: number; max_hours: number; source: 'coach' | 'default'; set_at: string | null; gaps: string[] } | null;
  supervision: { text: string; set_at: string } | null;
}

export async function readOwnNutritionPlan(organizationId: string, athleteId: string, now: Date = new Date()): Promise<OwnNutritionPlan> {
  const [athlete, current, plans, sleep, supervision] = await Promise.all([
    queryOne<{ dob: string | null }>(
      `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
      [organizationId, athleteId],
    ),
    query<{ kind: NutritionTargetKind; value_min: number | null; value_max: number | null; set_at: string }>(
      `select distinct on (kind) kind, value_min::float8 as value_min, value_max::float8 as value_max, set_at
         from pilot.athlete_nutrition_targets
        where organization_id = $1 and athlete_id = $2
        order by kind, target_seq desc`,
      [organizationId, athleteId],
    ),
    query<{ plan_text: string | null; starts_on: string; ends_on: string | null; set_at: string }>(
      `select plan_text, to_char(starts_on, 'YYYY-MM-DD') as starts_on, to_char(ends_on, 'YYYY-MM-DD') as ends_on, set_at
         from pilot.athlete_meal_plans
        where organization_id = $1 and athlete_id = $2
        order by plan_seq desc
        limit 1`,
      [organizationId, athleteId],
    ),
    query<{ min_hours: number | null; max_hours: number | null; set_at: string }>(
      `select min_hours::float8 as min_hours, max_hours::float8 as max_hours, set_at
         from pilot.athlete_sleep_targets
        where organization_id = $1 and athlete_id = $2
        order by target_seq desc
        limit 1`,
      [organizationId, athleteId],
    ),
    // The coach-set SUPERVISION words (pilot.athlete_minor_limits, limit_type 'supervision', athleteMinorLimits.ts): words and time only, no setter, note or id. That module stays untouched
    // (the SHADOW context fingerprint lists it); this is one scoped read.
    queryOne<{ value_text: string | null; set_at: string }>(
      `select value_text, set_at from pilot.athlete_minor_limits
        where organization_id = $1 and athlete_id = $2 and limit_type = 'supervision'
        order by limit_seq desc
        limit 1`,
      [organizationId, athleteId],
    ),
  ]);
  // A row gone between the access check and this read is no athlete at all: refuse rather than answer for nobody.
  if (!athlete) throw new ForbiddenError('This athlete record is not available.', 'NUTRITION_PLAN_NOT_AVAILABLE');

  const targets = Object.fromEntries(NUTRITION_TARGET_KINDS.map((kind) => [kind, null])) as OwnNutritionPlan['targets'];
  for (const row of current) {
    if (row.value_min !== null || row.value_max !== null) targets[row.kind] = { value_min: row.value_min, value_max: row.value_max, set_at: row.set_at };
  }
  const newest = plans[0] ?? null;
  const mealPlan = newest !== null && newest.plan_text !== null ? { plan_text: newest.plan_text, starts_on: newest.starts_on, ends_on: newest.ends_on, set_at: newest.set_at } : null;
  const timing = mealPlanTiming(mealPlan, now);

  const override = sleep[0] ?? null;
  const coach = override !== null && override.min_hours !== null && override.max_hours !== null ? { min: override.min_hours, max: override.max_hours } : null;
  const resolved = resolveSleepBand(coach, athlete.dob, now);
  const sleepTarget: OwnNutritionPlan['sleep_target'] = resolved.status === 'band'
    ? { min_hours: resolved.band.low, max_hours: resolved.band.high, source: resolved.band.origin, set_at: resolved.band.origin === 'coach' ? override?.set_at ?? null : null, gaps: [...resolved.gaps] }
    : null;

  // Supervision words are a coach's limits "for a minor" (athleteMinorLimits.ts; NUTRI2 2.5: the minor's coach-set supervision words): the athlete reads them only WHILE they are a minor by the one age rule
  // (isMinor: an unknown date of birth reads as a minor), so an athlete who has turned 18, or an adult a coach once typed words for, never reads old supervision words on their own screen (lane A, ChatGPT check).
  // No minor flag is returned: the words are simply null.
  const supervisionWords = isMinor(athlete.dob, now) && supervision !== null && supervision.value_text !== null && supervision.value_text.trim() !== ''
    ? { text: supervision.value_text, set_at: supervision.set_at }
    : null;
  return { targets, meal_plan: mealPlan, meal_plan_ended: timing.ended, meal_plan_not_started: timing.notStarted, sleep_target: sleepTarget, supervision: supervisionWords };
}

/** Everything a coach screen needs for one athlete: the target in force per kind (null = none set), the meal plan and sleep target in force, and the recent history. */
export async function readNutritionPlan(actor: ActorIdentity, athleteId: string, now: Date = new Date()): Promise<NutritionPlanReading> {
  await assertTargetAccess(actor, athleteId);
  const [minor, current, history, plans, sleep] = await Promise.all([
    athleteIsMinorHere(actor.organizationId, athleteId, now),
    query<NutritionTargetRow>(
      `select distinct on (kind) ${TARGET_FIELDS} from pilot.athlete_nutrition_targets
        where organization_id = $1 and athlete_id = $2
        order by kind, target_seq desc`,
      [actor.organizationId, athleteId],
    ),
    query<NutritionTargetRow>(
      `select ${TARGET_FIELDS} from pilot.athlete_nutrition_targets
        where organization_id = $1 and athlete_id = $2
        order by target_seq desc
        limit ${HISTORY_LIMIT}`,
      [actor.organizationId, athleteId],
    ),
    query<MealPlanRow>(
      `select ${PLAN_FIELDS} from pilot.athlete_meal_plans
        where organization_id = $1 and athlete_id = $2
        order by plan_seq desc
        limit ${HISTORY_LIMIT}`,
      [actor.organizationId, athleteId],
    ),
    query<SleepTargetRow>(
      `select ${SLEEP_FIELDS} from pilot.athlete_sleep_targets
        where organization_id = $1 and athlete_id = $2
        order by target_seq desc
        limit ${HISTORY_LIMIT}`,
      [actor.organizationId, athleteId],
    ),
  ]);
  const targets = Object.fromEntries(NUTRITION_TARGET_KINDS.map((kind) => [kind, null])) as Record<NutritionTargetKind, NutritionTargetRow | null>;
  for (const row of current) targets[row.kind] = isTargetSet(row) ? row : null;
  const newest = plans[0] ?? null;
  const mealPlan = newest !== null && newest.plan_text !== null ? newest : null;
  const timing = mealPlanTiming(mealPlan, now);
  return {
    athlete_is_minor: minor,
    targets,
    target_history: history,
    meal_plan: mealPlan,
    meal_plan_ended: timing.ended,
    meal_plan_not_started: timing.notStarted,
    meal_plan_history: plans,
    sleep_target: isSleepTargetSet(sleep[0] ?? null) ? sleep[0] : null,
    sleep_target_history: sleep,
  };
}

export interface RuleTargetFacts {
  /** The LOWER end of the energy target in kcal a day ("below target" means below it); null = none set. */
  readonly energyKcalMin: number | null;
  /** The TOP of the energy target, as stored; null = no top set (a low end alone is allowed). */
  readonly energyKcalMax: number | null;
  /** The lower end of the protein target in grams per kg a day; null = none set. */
  readonly proteinGPerKgMin: number | null;
  /** The top of the protein target in grams per kg a day; null = no top set. */
  readonly proteinGPerKgMax: number | null;
  /** The athlete's newest sleep-target row (a cleared row included: the caller treats both-null as none), or null. */
  readonly sleepTarget: SleepTargetRow | null;
}

/**
 * The target values the nutrition and recovery rules compare with, for a LIST of athletes (NUTRI-2 N2-8a part 2b). NO gate of its own: it is called only by the rules
 * loader, whose caller has already run its own gate and passes only the athletes that caller may reach. Every query is scoped by organization and by the ids passed.
 * Only the energy and protein targets and the sleep target are read, never the history, the reasons or the meal plan. An athlete with no row has all null.
 */
export async function readRuleTargetFacts(organizationId: string, athleteIds: readonly string[]): Promise<Map<string, RuleTargetFacts>> {
  const facts = new Map<string, RuleTargetFacts>();
  for (const id of athleteIds) facts.set(id, { energyKcalMin: null, energyKcalMax: null, proteinGPerKgMin: null, proteinGPerKgMax: null, sleepTarget: null });
  if (athleteIds.length === 0) return facts;
  const [targets, sleep] = await Promise.all([
    query<NutritionTargetRow & { athlete_id: string }>(
      `select distinct on (athlete_id, kind) ${TARGET_FIELDS} from pilot.athlete_nutrition_targets
        where organization_id = $1 and athlete_id = any($2::text[]) and kind in ('energy_kcal_day', 'protein_g_kg_day')
        order by athlete_id, kind, target_seq desc`,
      [organizationId, athleteIds],
    ),
    query<SleepTargetRow>(
      `select distinct on (athlete_id) ${SLEEP_FIELDS} from pilot.athlete_sleep_targets
        where organization_id = $1 and athlete_id = any($2::text[])
        order by athlete_id, target_seq desc`,
      [organizationId, athleteIds],
    ),
  ]);
  const mutable = facts as Map<string, { -readonly [Field in keyof RuleTargetFacts]: RuleTargetFacts[Field] }>;
  for (const row of targets) {
    const entry = mutable.get(row.athlete_id);
    if (!entry || !isTargetSet(row)) continue;
    if (row.kind === 'energy_kcal_day') {
      entry.energyKcalMin = row.value_min;
      entry.energyKcalMax = row.value_max;
    }
    if (row.kind === 'protein_g_kg_day') {
      entry.proteinGPerKgMin = row.value_min;
      entry.proteinGPerKgMax = row.value_max;
    }
  }
  for (const row of sleep) {
    const entry = mutable.get(row.athlete_id);
    if (entry) entry.sleepTarget = row;
  }
  return facts;
}

/**
 * Records a target of one kind for one athlete (or clears it: both values null). Appends; never edits a past row. The audit row is written
 * on the same transaction. Returns the row written.
 */
export async function setNutritionTarget(input: NutritionTargetInput & { actor: ActorIdentity; athleteId: string }): Promise<NutritionTargetRow> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const shapeError = nutritionTargetShapeError({ ...input, reason });
  if (shapeError) throw new ValidationError(shapeError, 'NUTRITION_TARGET_INVALID');
  const role = await assertTargetAccess(input.actor, input.athleteId);
  const targetId = randomUUID();
  return withTransaction(async (client) => {
    const inserted = await client.query<NutritionTargetRow>(
      `insert into pilot.athlete_nutrition_targets
         (organization_id, target_id, athlete_id, kind, value_min, value_max, method, source_key, reason,
          set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       returning ${TARGET_FIELDS}`,
      [
        input.actor.organizationId, targetId, input.athleteId, input.kind, input.valueMin, input.valueMax, input.method,
        TARGET_SOURCE_KEY[input.method], reason, input.actor.accountId, role,
      ],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Nutrition target insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'athlete_nutrition_target',
      entity_id: targetId,
      details: { athlete_id: input.athleteId, kind: input.kind, method: input.method, cleared: input.valueMin === null && input.valueMax === null },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

/** Records a meal plan for one athlete (or withdraws it: text null). Appends; the audit row is written on the same transaction. */
export async function setMealPlan(input: MealPlanInput & { actor: ActorIdentity; athleteId: string }): Promise<MealPlanRow> {
  const shapeError = mealPlanShapeError(input);
  if (shapeError) throw new ValidationError(shapeError, 'MEAL_PLAN_INVALID');
  const role = await assertTargetAccess(input.actor, input.athleteId);
  const planId = randomUUID();
  const text = input.planText === null ? null : input.planText.trim();
  return withTransaction(async (client) => {
    const inserted = await client.query<MealPlanRow>(
      `insert into pilot.athlete_meal_plans
         (organization_id, plan_id, athlete_id, plan_text, starts_on, ends_on, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now())
       returning ${PLAN_FIELDS}`,
      [input.actor.organizationId, planId, input.athleteId, text, input.startsOn, input.endsOn, input.actor.accountId, role],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Meal plan insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'athlete_meal_plan',
      entity_id: planId,
      details: { athlete_id: input.athleteId, withdrawn: text === null },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

/** Records a sleep target for one athlete (or clears it: both hours null). Appends; the audit row is written on the same transaction. */
export async function setSleepTarget(input: SleepTargetInput & { actor: ActorIdentity; athleteId: string }): Promise<SleepTargetRow> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const shapeError = sleepTargetShapeError({ ...input, reason });
  if (shapeError) throw new ValidationError(shapeError, 'SLEEP_TARGET_INVALID');
  const role = await assertTargetAccess(input.actor, input.athleteId);
  const targetId = randomUUID();
  return withTransaction(async (client) => {
    const inserted = await client.query<SleepTargetRow>(
      `insert into pilot.athlete_sleep_targets
         (organization_id, target_id, athlete_id, min_hours, max_hours, source_key, reason, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       returning ${SLEEP_FIELDS}`,
      [input.actor.organizationId, targetId, input.athleteId, input.minHours, input.maxHours, SLEEP_SOURCE_KEY, reason, input.actor.accountId, role],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Sleep target insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'athlete_sleep_target',
      entity_id: targetId,
      details: { athlete_id: input.athleteId, cleared: input.minHours === null && input.maxHours === null },
      shadow_mirror: false,
    }, client);
    return row;
  });
}
