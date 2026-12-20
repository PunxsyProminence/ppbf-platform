import { NextResponse, type NextRequest } from 'next/server';

import { RULE_KEYS } from '@/src/shared/nutritionRecoveryRuleKeys';
import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { getCoachDisplayNameOrNull } from '@/src/server/pilot/achievements';
import { type WriterAccountIdKey, withoutWriterAccountIds } from '@/src/server/pilot/withoutWriterAccountIds';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  RULE_SETTING_ROLES,
  readRuleSettings,
  setAthleteRule,
  setGymRule,
} from '@/src/server/pilot/nutritionRecoverySettings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A gym's defaults and one athlete's overrides for the nutrition and recovery rules (NUTRI-2 N2-6b part 2, OD-2026-12-19-001).
 *
 *   GET  [?athlete_id=]  the gym default in force per rule (null = none set), the recent history; with an athlete id also that athlete's override in
 *                        force per rule (null = none, or removed), what wins for each rule (origin athlete, gym or none), and that athlete's history
 *   POST { action: 'set_gym_rule', rule_key, enabled, threshold, min_days, drafts_hold, reason }
 *                        records the gym's default for one rule (enabled and drafts_hold are true or false; threshold and min_days a number or null)
 *   POST { action: 'set_athlete_rule', athlete_id, rule_key, enabled, threshold, min_days, drafts_hold, reason }
 *                        records one athlete's override, which REPLACES the whole setting for that rule (a null threshold means none, not the gym's);
 *                        enabled, threshold, min_days and drafts_hold ALL null removes the override so the athlete follows the gym again
 *
 * Every field must be PRESENT (null for none), so a partial or stale client can never remove an override by accident; a reason is required.
 * Coach-set data only: the route runs no rule, raises no alert and places no hold (see nutritionRecoverySettings.ts). The source key is fixed by the
 * module, never taken from the request. Authorization lives in the module (membership role here, plus the athlete chokepoint for an athlete);
 * requireRole is the cheap first refusal for roles that can never pass it.
 */

function actorOf(principal: ActorIdentity): ActorIdentity {
  return { accountId: principal.accountId, role: principal.role, organizationId: principal.organizationId, athleteId: principal.athleteId };
}

/** set_by_name is null when nobody can be named (never the floor phrase "A coach" or "Your coach"): the screen says "a coach" (App Overwatch 2026-12-20). */
type Named<T> = Omit<T, WriterAccountIdKey> & { set_by_name: string | null };

/** Names every setter once, then attaches the name to each row (a row without a known name is null). */
async function namer(organizationId: string, rows: Array<{ set_by_account_id: string }>): Promise<<T extends { set_by_account_id: string }>(row: T) => Named<T>> {
  const names = new Map<string, string | null>();
  for (const id of new Set(rows.map((row) => row.set_by_account_id))) names.set(id, await getCoachDisplayNameOrNull(organizationId, id));
  return (row) => ({ ...withoutWriterAccountIds(row), set_by_name: names.get(row.set_by_account_id) ?? null });
}

function present(body: Record<string, unknown>, field: string): unknown {
  if (!(field in body)) throw new ValidationError(`${field} is required (send null for none)`);
  return body[field];
}
function numberOrNull(body: Record<string, unknown>, field: string): number | null {
  const value = present(body, field);
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw new ValidationError(`${field} must be a number, or null`);
  return value;
}
function booleanOrNull(body: Record<string, unknown>, field: string): boolean | null {
  const value = present(body, field);
  if (value !== null && typeof value !== 'boolean') throw new ValidationError(`${field} must be true, false, or null`);
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RULE_SETTING_ROLES]);
    const raw = request.nextUrl.searchParams.get('athlete_id');
    const athleteId = raw === null ? null : raw.trim();
    if (athleteId === '') throw new ValidationError('athlete_id cannot be blank (leave it out for the gym defaults)');
    const reading = await readRuleSettings(actorOf(principal), athleteId);

    const everyRow = [
      ...reading.gym_history,
      ...reading.athlete_history,
      ...RULE_KEYS.flatMap((key) => (reading.gym[key] ? [reading.gym[key]] : [])),
      ...(reading.athlete ? RULE_KEYS.flatMap((key) => (reading.athlete?.overrides[key] ? [reading.athlete.overrides[key]] : [])) : []),
    ].flatMap((row) => (row ? [row] : []));
    const name = await namer(principal.organizationId, everyRow);
    const byRule = <T extends { set_by_account_id: string }>(rows: Record<string, T | null>): Record<string, Named<T> | null> =>
      Object.fromEntries(RULE_KEYS.map((key) => [key, rows[key] ? name(rows[key] as T) : null]));

    return NextResponse.json(
      {
        ok: true,
        rule_keys: RULE_KEYS,
        gym: byRule(reading.gym),
        athlete: reading.athlete
          ? {
              athlete_id: reading.athlete.athlete_id,
              overrides: byRule(reading.athlete.overrides),
              effective: reading.athlete.effective.map((rule) => ({ ...rule, setting: rule.setting ? name(rule.setting) : null })),
            }
          : null,
        gym_history: reading.gym_history.map(name),
        athlete_history: reading.athlete_history.map(name),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RULE_SETTING_ROLES]);

    const parsed: unknown = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ValidationError('Request body must be a JSON object');
    const body = parsed as Record<string, unknown>;

    if (body.action !== 'set_gym_rule' && body.action !== 'set_athlete_rule') throw new ValidationError('action must be set_gym_rule or set_athlete_rule');
    if (typeof body.rule_key !== 'string') throw new ValidationError(`rule_key must be one of: ${RULE_KEYS.join(', ')}`);
    if (typeof body.reason !== 'string') throw new ValidationError('reason is required');
    const common = {
      actor: actorOf(principal),
      ruleKey: body.rule_key as (typeof RULE_KEYS)[number],
      enabled: booleanOrNull(body, 'enabled'),
      threshold: numberOrNull(body, 'threshold'),
      minDays: numberOrNull(body, 'min_days'),
      draftsHold: booleanOrNull(body, 'drafts_hold'),
      reason: body.reason,
    };

    if (body.action === 'set_gym_rule') {
      const row = await setGymRule(common);
      return NextResponse.json({ ok: true, setting: (await namer(principal.organizationId, [row]))(row) });
    }

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');
    const row = await setAthleteRule({ ...common, athleteId });
    return NextResponse.json({ ok: true, setting: (await namer(principal.organizationId, [row]))(row), removed: row.enabled === null });
  } catch (error) {
    return jsonError(error);
  }
}
