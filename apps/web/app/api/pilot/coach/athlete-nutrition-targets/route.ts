import { NextResponse, type NextRequest } from 'next/server';

import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { getCoachDisplayNameOrNull } from '@/src/server/pilot/achievements';
import { type WriterAccountIdKey, withoutWriterAccountIds } from '@/src/server/pilot/withoutWriterAccountIds';
import {
  NUTRITION_TARGET_KINDS,
  NUTRITION_TARGET_METHODS,
  NUTRITION_TARGET_ROLES,
  type MealPlanRow,
  type NutritionTargetRow,
  type SleepTargetRow,
  isNutritionTargetKind,
  isNutritionTargetMethod,
  isSleepTargetSet,
  isTargetSet,
  readNutritionPlan,
  setMealPlan,
  setNutritionTarget,
  setSleepTarget,
} from '@/src/server/pilot/athleteNutritionTargets';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A coach's nutrition targets and meal plan for one athlete (NUTRI-2 N2-6a, OD-2026-12-19-001).
 *
 *   GET  ?athlete_id=   whether the athlete is a minor (dob rule), the target in force per kind (null = no target set), the target history,
 *                       the meal plan in force (null = none or withdrawn) with whether its end date has passed or its start date is still ahead, and the plan history
 *   POST { action: 'set_target', athlete_id, kind, value_min, value_max, method, reason }
 *                       records a new target of ONE kind; both values null clears it. Both values must be PRESENT (null for none), so a
 *                       partial or stale client can never clear a target by accident; a reason is required either way.
 *   POST { action: 'set_meal_plan', athlete_id, plan_text, starts_on, ends_on }
 *                       records a meal plan; plan_text null withdraws it (starts_on is still required: the plan withdrawn). plan_text and
 *                       ends_on must be PRESENT (null for none).
 *   POST { action: 'set_sleep_target', athlete_id, min_hours, max_hours, reason }
 *                       records the athlete's sleep band in hours a night (N2-6b); both hours null clears it. Both must be PRESENT (null for none), and a reason
 *                       is required either way. GET adds sleep_target (null = none set: "No sleep target set: ask the coach") and sleep_target_history.
 *
 * Coach-set data only: the route stores what a coach chose and reads it back. It proposes no number, calculates no target from body mass,
 * compares no intake and drafts no plan (see athleteNutritionTargets.ts). The source key is chosen from the method by the module, never
 * taken from the request. The athlete id in a POST names the athlete being written about; the actor always comes from the session.
 *
 * Authorization lives in the module (membership role here + the athlete chokepoint); requireRole is the cheap first refusal for roles that
 * can never pass it.
 */

function actorOf(principal: ActorIdentity): ActorIdentity {
  return {
    accountId: principal.accountId,
    role: principal.role,
    organizationId: principal.organizationId,
    athleteId: principal.athleteId,
  };
}

/** set_by_name is null when nobody can be named (never the floor phrase "Your coach"): the screen says "a coach" (App Overwatch 2026-12-20). */
type Named<T> = Omit<T, WriterAccountIdKey> & { set_by_name: string | null };

async function withNames<T extends { set_by_account_id: string }>(organizationId: string, rows: T[]): Promise<Array<Named<T>>> {
  const names = new Map<string, string | null>();
  for (const id of new Set(rows.map((row) => row.set_by_account_id))) {
    names.set(id, await getCoachDisplayNameOrNull(organizationId, id));
  }
  return rows.map((row) => ({ ...withoutWriterAccountIds(row), set_by_name: names.get(row.set_by_account_id) ?? null }));
}

function numberOrNull(body: Record<string, unknown>, field: string): number | null {
  if (!(field in body)) throw new ValidationError(`${field} is required (send null for none)`);
  const value = body[field];
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) throw new ValidationError(`${field} must be a number, or null`);
  return value;
}

function textOrNull(body: Record<string, unknown>, field: string): string | null {
  if (!(field in body)) throw new ValidationError(`${field} is required (send null for none)`);
  const value = body[field];
  if (value !== null && typeof value !== 'string') throw new ValidationError(`${field} must be text, or null`);
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...NUTRITION_TARGET_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim() ?? '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');

    const reading = await readNutritionPlan(actorOf(principal), athleteId);
    const targetHistory = await withNames<NutritionTargetRow>(principal.organizationId, reading.target_history);
    const byId = new Map(targetHistory.map((row) => [row.target_id, row]));
    const targets: Record<string, Named<NutritionTargetRow> | null> = {};
    for (const kind of NUTRITION_TARGET_KINDS) {
      const row = reading.targets[kind];
      // The row in force is within the history window in every realistic case; when it is not, name the setter the same way.
      targets[kind] = row ? byId.get(row.target_id) ?? (await withNames(principal.organizationId, [row]))[0] : null;
    }
    const planHistory = await withNames<MealPlanRow>(principal.organizationId, reading.meal_plan_history);
    const mealPlan = reading.meal_plan ? planHistory.find((row) => row.plan_id === reading.meal_plan?.plan_id) ?? null : null;
    const sleepHistory = await withNames<SleepTargetRow>(principal.organizationId, reading.sleep_target_history);
    const sleepTarget = reading.sleep_target ? sleepHistory.find((row) => row.target_id === reading.sleep_target?.target_id) ?? null : null;

    return NextResponse.json(
      {
        ok: true,
        athlete_is_minor: reading.athlete_is_minor,
        target_kinds: NUTRITION_TARGET_KINDS,
        target_methods: NUTRITION_TARGET_METHODS,
        targets,
        target_history: targetHistory,
        meal_plan: mealPlan,
        meal_plan_ended: reading.meal_plan_ended,
        meal_plan_not_started: reading.meal_plan_not_started,
        meal_plan_history: planHistory,
        sleep_target: sleepTarget,
        sleep_target_history: sleepHistory,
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
    requireRole(principal, [...NUTRITION_TARGET_ROLES]);

    const parsed: unknown = await request.json().catch(() => null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ValidationError('Request body must be a JSON object');
    }
    const body = parsed as Record<string, unknown>;

    const athleteId = typeof body.athlete_id === 'string' ? body.athlete_id.trim() : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id');

    if (body.action === 'set_target') {
      if (!isNutritionTargetKind(body.kind)) throw new ValidationError(`kind must be one of: ${NUTRITION_TARGET_KINDS.join(', ')}`);
      if (!isNutritionTargetMethod(body.method)) throw new ValidationError(`method must be one of: ${NUTRITION_TARGET_METHODS.join(', ')}`);
      if (typeof body.reason !== 'string') throw new ValidationError('reason is required');
      const row = await setNutritionTarget({
        actor: actorOf(principal),
        athleteId,
        kind: body.kind,
        valueMin: numberOrNull(body, 'value_min'),
        valueMax: numberOrNull(body, 'value_max'),
        method: body.method,
        reason: body.reason,
      });
      const [named] = await withNames(principal.organizationId, [row]);
      return NextResponse.json({ ok: true, target: isTargetSet(row) ? named : null, written: named });
    }

    if (body.action === 'set_meal_plan') {
      if (typeof body.starts_on !== 'string') throw new ValidationError('starts_on is required (YYYY-MM-DD)');
      const row = await setMealPlan({
        actor: actorOf(principal),
        athleteId,
        planText: textOrNull(body, 'plan_text'),
        startsOn: body.starts_on,
        endsOn: textOrNull(body, 'ends_on'),
      });
      const [named] = await withNames(principal.organizationId, [row]);
      return NextResponse.json({ ok: true, meal_plan: row.plan_text === null ? null : named, written: named });
    }

    if (body.action === 'set_sleep_target') {
      if (typeof body.reason !== 'string') throw new ValidationError('reason is required');
      const row = await setSleepTarget({
        actor: actorOf(principal),
        athleteId,
        minHours: numberOrNull(body, 'min_hours'),
        maxHours: numberOrNull(body, 'max_hours'),
        reason: body.reason,
      });
      const [named] = await withNames(principal.organizationId, [row]);
      return NextResponse.json({ ok: true, sleep_target: isSleepTargetSet(row) ? named : null, written: named });
    }

    throw new ValidationError('action must be set_target, set_meal_plan or set_sleep_target');
  } catch (error) {
    return jsonError(error);
  }
}
