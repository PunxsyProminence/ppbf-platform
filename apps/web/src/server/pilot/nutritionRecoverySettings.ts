import { randomUUID } from 'node:crypto';

import { isRuleKey, RULE_KEYS, RULE_NEEDS, RULE_WINDOW_DAYS, type RuleKey } from '@/src/shared/nutritionRecoveryRuleKeys';

import { type ActorIdentity } from './access';
import { assertTargetAccess, NUTRITION_TARGET_ROLES, targetRoleInOrganization, type NutritionTargetRole } from './athleteNutritionTargets';
import { writePilotAuditEvent } from './audit';
import { query, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { bandThresholdRange, type EffectiveRuleSetting } from './nutritionRecoveryRuleEngine';

/**
 * A gym's defaults and one athlete's overrides for the nutrition and recovery rules (NUTRI-2 N2-6b part 2, docs/current/NUTRI2_PLAN.md sections 2.2, 2.3
 * and 4.1; migration M2, pilot.nutrition_recovery_gym_rule_settings and pilot.nutrition_recovery_athlete_rule_settings; the owner's "B" ruling,
 * OD-2026-12-19-001).
 *
 * COACH-SET SETTINGS, NEVER AN APP NUMBER. This module stores which rules a coach switched on, the threshold and day count the coach typed, and
 * whether a rule may DRAFT a training hold. It runs no rule, raises no alert and places no hold: that is the rules module (N2-8b), and a hold
 * is always placed by a person through the existing hold route. It invents no default: with no row for a rule the answer is "not set".
 *
 * RULES. The key must be one of RULE_KEYS (the table checks shape only). A rule that fires on a coach-set day count or check-in count (the two intake
 * rules and the sleep rule) needs min_days to be switched on; a rule whose band only a coach can give (fatigue, soreness, energy scale, session quality)
 * needs a threshold. See nutritionRecoveryRuleKeys.ts. Typing-slip bounds only, not policy: a threshold 0 to 100000 with at most three decimals, a day
 * count a whole number 1 to 60 (and, for the three day-count rules, not above the 7 days they look at). A reason (1 to 500 characters after trimming) is required for every change. The source key is always "coach".
 *
 * GYM DEFAULT AND ATHLETE OVERRIDE. A gym row always carries a real setting (enabled and drafts_hold set). An athlete row is either
 *   - an OVERRIDE: enabled and drafts_hold set. It REPLACES THE WHOLE SETTING for that athlete and rule, so a null threshold or day count in it means
 *     "none", NOT "the gym's"; or
 *   - a REMOVAL: all four of enabled, threshold, min_days and drafts_hold null. The athlete then follows the gym's setting again, including later changes to it.
 * Any other mix is refused here (and by the table). Nothing is updated or deleted: the newest row per rule (setting_seq, never a timestamp) is in force and
 * the rows before it are the record of who set what.
 *
 * WHO. Staff only: coach, organization_admin or admin with an ACTIVE membership in this organization in one of those roles (not the account's home role).
 * An athlete's settings also need assertActorCanAccessAthlete (assertTargetAccess, from the targets module). A gym default has no athlete, so only the
 * membership applies. Athletes, guardians, volunteers, board and platform owner get nothing from this module; no parent path exists (plan section 3).
 * One message for every refusal. Each write records an audit event in the SAME transaction, ids and flags only (no threshold, no reason, no day count).
 */

export const RULE_REASON_MAX = 500;
const THRESHOLD_MAX = 100000;
const MIN_DAYS_MAX = 60;
const RULE_SOURCE_KEY = 'coach';

export interface RuleSettingRow {
  setting_id: string;
  rule_key: RuleKey;
  /** null only on an athlete row that is a removal (all four null). */
  enabled: boolean | null;
  threshold: number | null;
  min_days: number | null;
  drafts_hold: boolean | null;
  source_key: string;
  reason: string | null;
  set_by_account_id: string;
  set_by_role: NutritionTargetRole;
  set_at: string;
}

export interface AthleteRuleSettingRow extends RuleSettingRow {
  athlete_id: string;
}

export interface EffectiveRule {
  rule_key: RuleKey;
  /** 'athlete' = the athlete's override; 'gym' = the gym's default (no override, or removed); 'none' = neither is set. */
  origin: 'athlete' | 'gym' | 'none';
  setting: RuleSettingRow | null;
}

export interface RuleSettingsReading {
  /** The gym default in force per rule, or null = no default set. */
  gym: Record<RuleKey, RuleSettingRow | null>;
  /** With an athlete: the override in force per rule (null = none, or removed) and what wins for that athlete. Otherwise null. */
  athlete: null | {
    athlete_id: string;
    overrides: Record<RuleKey, AthleteRuleSettingRow | null>;
    effective: EffectiveRule[];
  };
  /** Newest first, the last 40 rows of each table. */
  gym_history: RuleSettingRow[];
  athlete_history: AthleteRuleSettingRow[];
}

export interface RuleSettingInput {
  ruleKey: RuleKey;
  enabled: boolean | null;
  threshold: number | null;
  minDays: number | null;
  draftsHold: boolean | null;
  reason: string;
}

const HISTORY_LIMIT = 40;
const FIELDS = `setting_id, rule_key, enabled, threshold::float8 as threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at`;

export function isRemoval(row: Pick<RuleSettingRow, 'enabled' | 'threshold' | 'min_days' | 'drafts_hold'>): boolean {
  return row.enabled === null && row.threshold === null && row.min_days === null && row.drafts_hold === null;
}

function shapeCommon(input: RuleSettingInput): string | null {
  if (!isRuleKey(input.ruleKey)) return `rule_key must be one of: ${RULE_KEYS.join(', ')}`;
  const { threshold, minDays } = input;
  if (threshold !== null) {
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > THRESHOLD_MAX) return `threshold must be a number from 0 to ${THRESHOLD_MAX}, or null`;
    // numeric(9,3) would ROUND a fourth decimal place: a threshold the coach never typed. Refuse it instead.
    if (Math.round(threshold * 1000) / 1000 !== threshold) return 'threshold may have at most three decimal places';
  }
  if (minDays !== null && (typeof minDays !== 'number' || !Number.isInteger(minDays) || minDays < 1 || minDays > MIN_DAYS_MAX)) return `min_days must be a whole number from 1 to ${MIN_DAYS_MAX}, or null`;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return 'a reason is required';
  if (reason.length > RULE_REASON_MAX) return `reason must be ${RULE_REASON_MAX} characters or fewer`;
  return null;
}

function needsError(input: RuleSettingInput): string | null {
  // A band rule's threshold is in the answer's own scale (1 to 5): a number outside it could never be compared, on or off. The rules engine reads that same range.
  const bandRange = bandThresholdRange(input.ruleKey);
  if (bandRange && input.threshold !== null && (input.threshold < bandRange.min || input.threshold > bandRange.max)) {
    return `${input.ruleKey} compares with an answer from ${bandRange.min} to ${bandRange.max}, so threshold must be inside that range`;
  }
  // A day count above the window the rule looks at could never fire, whether the rule is on now or later.
  if (RULE_NEEDS[input.ruleKey].minDays && input.minDays !== null && input.minDays > RULE_WINDOW_DAYS) {
    return `${input.ruleKey} looks at the last ${RULE_WINDOW_DAYS} days, so min_days cannot be more than ${RULE_WINDOW_DAYS}`;
  }
  if (input.enabled !== true) return null;
  const needs = RULE_NEEDS[input.ruleKey];
  if (needs.minDays && input.minDays === null) return `${input.ruleKey} needs min_days (the number of days the coach sets) before it can be switched on`;
  if (needs.threshold && input.threshold === null) return `${input.ruleKey} needs a threshold (the band edge the coach sets) before it can be switched on`;
  return null;
}

/** The reason a GYM default is refused, or null. A gym default is always a real setting. Pure. */
export function gymRuleShapeError(input: RuleSettingInput): string | null {
  if (typeof input.enabled !== 'boolean') return 'enabled must be true or false';
  if (typeof input.draftsHold !== 'boolean') return 'drafts_hold must be true or false';
  return shapeCommon(input) ?? needsError(input);
}

/** The reason an ATHLETE row is refused, or null. An override sets enabled and drafts_hold; a removal sets all four values to null. Pure. */
export function athleteRuleShapeError(input: RuleSettingInput): string | null {
  const removal = input.enabled === null && input.threshold === null && input.minDays === null && input.draftsHold === null;
  if (!removal) {
    if (typeof input.enabled !== 'boolean' || typeof input.draftsHold !== 'boolean') {
      return 'send enabled and drafts_hold (true or false) for an override, or enabled, threshold, min_days and drafts_hold all null to remove it';
    }
  }
  return shapeCommon(input) ?? needsError(input);
}

/** What wins for one rule: the athlete's override when there is one in force, else the gym's default, else nothing. Pure. */
export function effectiveRule(ruleKey: RuleKey, gym: RuleSettingRow | null, override: AthleteRuleSettingRow | null): EffectiveRule {
  if (override !== null && !isRemoval(override)) return { rule_key: ruleKey, origin: 'athlete', setting: override };
  if (gym !== null) return { rule_key: ruleKey, origin: 'gym', setting: gym };
  return { rule_key: ruleKey, origin: 'none', setting: null };
}

async function assertGymRole(actor: ActorIdentity): Promise<NutritionTargetRole> {
  const role = await targetRoleInOrganization(actor);
  if (!role) throw new ForbiddenError('This account may not read or set nutrition and recovery rules.', 'NUTRITION_RULES_NOT_PERMITTED');
  return role;
}

const emptyByRule = <T>(): Record<RuleKey, T | null> => Object.fromEntries(RULE_KEYS.map((key) => [key, null])) as Record<RuleKey, T | null>;

/** The gym's defaults, and with an athlete id that athlete's overrides and what wins. Staff only. */
export async function readRuleSettings(actor: ActorIdentity, athleteId: string | null): Promise<RuleSettingsReading> {
  if (athleteId === null) await assertGymRole(actor);
  else await assertTargetAccess(actor, athleteId);

  const gymRows = await query<RuleSettingRow>(
    `select distinct on (rule_key) ${FIELDS} from pilot.nutrition_recovery_gym_rule_settings
      where organization_id = $1 order by rule_key, setting_seq desc`,
    [actor.organizationId],
  );
  const gymHistory = await query<RuleSettingRow>(
    `select ${FIELDS} from pilot.nutrition_recovery_gym_rule_settings
      where organization_id = $1 order by setting_seq desc limit ${HISTORY_LIMIT}`,
    [actor.organizationId],
  );
  const gym = emptyByRule<RuleSettingRow>();
  for (const row of gymRows) if (isRuleKey(row.rule_key)) gym[row.rule_key] = row;

  if (athleteId === null) return { gym, athlete: null, gym_history: gymHistory, athlete_history: [] };

  const athleteRows = await query<AthleteRuleSettingRow>(
    `select athlete_id, ${FIELDS} from pilot.nutrition_recovery_athlete_rule_settings
      where organization_id = $1 and athlete_id = $2 order by rule_key, setting_seq desc`,
    [actor.organizationId, athleteId],
  );
  const history = await query<AthleteRuleSettingRow>(
    `select athlete_id, ${FIELDS} from pilot.nutrition_recovery_athlete_rule_settings
      where organization_id = $1 and athlete_id = $2 order by setting_seq desc limit ${HISTORY_LIMIT}`,
    [actor.organizationId, athleteId],
  );
  // Newest per rule: the query is ordered newest first within each rule, so the first row seen for a key is the one in force.
  const overrides = emptyByRule<AthleteRuleSettingRow>();
  const seen = new Set<string>();
  for (const row of athleteRows) {
    if (!isRuleKey(row.rule_key) || seen.has(row.rule_key)) continue;
    seen.add(row.rule_key);
    overrides[row.rule_key] = isRemoval(row) ? null : row;
  }
  return {
    gym,
    athlete: { athlete_id: athleteId, overrides, effective: RULE_KEYS.map((key) => effectiveRule(key, gym[key], overrides[key])) },
    gym_history: gymHistory,
    athlete_history: history,
  };
}

/**
 * The effective setting of every rule for a LIST of athletes, as the rules engine takes it (NUTRI-2 N2-8a part 2b): the athlete's override, else the gym's default, else
 * nothing (the rule is then not set up). NO gate of its own: it is called only by the rules loader, whose caller has already run its own gate and passes only the athletes
 * that caller may reach. Every query is scoped by organization and by the ids passed. A removal row follows the gym's setting (effectiveRule).
 */
export async function readEffectiveSettingsForRules(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<Map<string, Partial<Record<RuleKey, EffectiveRuleSetting>>>> {
  const result = new Map<string, Partial<Record<RuleKey, EffectiveRuleSetting>>>();
  for (const id of athleteIds) result.set(id, {});
  if (athleteIds.length === 0) return result;
  const gymRows = await query<RuleSettingRow>(
    `select distinct on (rule_key) ${FIELDS} from pilot.nutrition_recovery_gym_rule_settings
      where organization_id = $1 order by rule_key, setting_seq desc`,
    [organizationId],
  );
  const athleteRows = await query<AthleteRuleSettingRow>(
    `select distinct on (athlete_id, rule_key) athlete_id, ${FIELDS} from pilot.nutrition_recovery_athlete_rule_settings
      where organization_id = $1 and athlete_id = any($2::text[]) order by athlete_id, rule_key, setting_seq desc`,
    [organizationId, athleteIds],
  );
  const gym = emptyByRule<RuleSettingRow>();
  for (const row of gymRows) if (isRuleKey(row.rule_key)) gym[row.rule_key] = row;
  const overrides = new Map<string, Record<RuleKey, AthleteRuleSettingRow | null>>();
  for (const row of athleteRows) {
    if (!isRuleKey(row.rule_key)) continue;
    const entry = overrides.get(row.athlete_id) ?? emptyByRule<AthleteRuleSettingRow>();
    entry[row.rule_key] = row;
    overrides.set(row.athlete_id, entry);
  }
  for (const id of athleteIds) {
    const settings: Partial<Record<RuleKey, EffectiveRuleSetting>> = {};
    for (const key of RULE_KEYS) {
      const { setting } = effectiveRule(key, gym[key], overrides.get(id)?.[key] ?? null);
      if (setting === null) continue;
      settings[key] = { enabled: setting.enabled === true, threshold: setting.threshold, min_days: setting.min_days, drafts_hold: setting.drafts_hold === true };
    }
    result.set(id, settings);
  }
  return result;
}

/** Records the gym's default for one rule. Appends; the audit row is written on the same transaction. */
export async function setGymRule(input: RuleSettingInput & { actor: ActorIdentity }): Promise<RuleSettingRow> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const shapeError = gymRuleShapeError({ ...input, reason });
  if (shapeError) throw new ValidationError(shapeError, 'NUTRITION_RULE_INVALID');
  const role = await assertGymRole(input.actor);
  const settingId = randomUUID();
  return withTransaction(async (client) => {
    const inserted = await client.query<RuleSettingRow>(
      `insert into pilot.nutrition_recovery_gym_rule_settings
         (organization_id, setting_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       returning ${FIELDS}`,
      [input.actor.organizationId, settingId, input.ruleKey, input.enabled, input.threshold, input.minDays, input.draftsHold, RULE_SOURCE_KEY, reason, input.actor.accountId, role],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Gym rule setting insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'nutrition_recovery_gym_rule_setting',
      entity_id: settingId,
      details: { rule_key: input.ruleKey, enabled: input.enabled },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

/** Records one athlete's override of a rule, or removes it (all four values null). Appends; the audit row is written on the same transaction. */
export async function setAthleteRule(input: RuleSettingInput & { actor: ActorIdentity; athleteId: string }): Promise<AthleteRuleSettingRow> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const shapeError = athleteRuleShapeError({ ...input, reason });
  if (shapeError) throw new ValidationError(shapeError, 'NUTRITION_RULE_INVALID');
  const role = await assertTargetAccess(input.actor, input.athleteId);
  const settingId = randomUUID();
  return withTransaction(async (client) => {
    const inserted = await client.query<AthleteRuleSettingRow>(
      `insert into pilot.nutrition_recovery_athlete_rule_settings
         (organization_id, setting_id, athlete_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
       returning athlete_id, ${FIELDS}`,
      [input.actor.organizationId, settingId, input.athleteId, input.ruleKey, input.enabled, input.threshold, input.minDays, input.draftsHold, RULE_SOURCE_KEY, reason, input.actor.accountId, role],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('Athlete rule setting insert returned no row');
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: input.actor.accountId,
      actor_role: role,
      organization_id: input.actor.organizationId,
      entity_type: 'nutrition_recovery_athlete_rule_setting',
      entity_id: settingId,
      details: { athlete_id: input.athleteId, rule_key: input.ruleKey, removed: isRemoval(row) },
      shadow_mirror: false,
    }, client);
    return row;
  });
}

export { NUTRITION_TARGET_ROLES as RULE_SETTING_ROLES };
