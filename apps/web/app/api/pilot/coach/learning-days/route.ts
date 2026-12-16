import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { inWindow, LEARNING_DAYS_ATTEMPT_LIMIT, LEARNING_DAYS_WINDOW, type LearningAttempt, type LearningCheckIn,
  type LearningDaysPayload, type LearningMark, windowStart } from '@/src/lib/learningDays';
import { WELLNESS_SCALE_KEYS } from '@/src/shared/wellnessScales';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listRecentCheckIns } from '@/src/server/pilot/athleteCheckIns';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { listIndependentExecutions } from '@/src/server/pilot/independentExecutions';
import { listAttempts } from '@/src/server/pilot/trainingAttempts';

export const runtime = 'nodejs';

// READY-1 (CAP-J-013; docs/current/READY1_PLAN.md, OVERWATCH GO on #2533):
// staff read of ONE athlete's own check-in answers beside what was recorded
// for learning, over the last 14 gym days. Same audience, gates and order as
// athlete-check-in and athlete-sleep-trend (OD-2026-10-05-024 ruling 2):
// requireRole, then assertActorCanAccessAthlete (another gym, soft-deleted and
// unknown ids all refused alike) before any record is read; the organization
// is the session's. GET only. Existing readers only, projected: a check-in is
// exactly its day, sleep hours and the 1-5 items of WELLNESS_SCALE_KEYS (never the note); an
// attempt and a mark carry no id, name, note, reason or partly-done text.
// Nothing is derived from a check-in value (wellnessScales.ts).

const LEARNING_DAYS_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function asIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...LEARNING_DAYS_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    // The gym's day, not the server's (UTC on Azure).
    const to = gymDayIso(new Date()) as string;
    const from = windowStart(to);

    const [checkInRows, attemptRows, markRows] = await Promise.all([
      // One row per athlete per gym day, so the 14 newest cover the 14-day window.
      listRecentCheckIns(principal.organizationId, athleteId, LEARNING_DAYS_WINDOW),
      listAttempts(principal.organizationId, athleteId, { limit: LEARNING_DAYS_ATTEMPT_LIMIT }),
      listIndependentExecutions(principal.organizationId, athleteId, 'staff'),
    ]);

    const check_ins: LearningCheckIn[] = checkInRows
      .filter((row) => inWindow(row.checked_in_on, from, to))
      .map((row) => {
        const entry = { checked_in_on: row.checked_in_on, sleep_hours: row.sleep_hours } as LearningCheckIn;
        for (const key of WELLNESS_SCALE_KEYS) entry[key] = row[key];
        return entry;
      });

    const attempts: LearningAttempt[] = attemptRows
      .map((row) => ({ row, attempted_at: asIso(row.attempted_at) }))
      .filter(({ attempted_at }) => inWindow(gymDayIso(attempted_at), from, to))
      .map(({ row, attempted_at }) => ({
        attempted_at,
        metric_kind: row.metric_kind,
        direction: row.direction,
        context_type: row.context_type,
        target_value: row.target_value,
        achieved_value: row.achieved_value,
        made: row.made,
        review_state: row.review_state,
        corrected_target_value: row.corrected_target_value,
        corrected_achieved_value: row.corrected_achieved_value,
        corrected_made: row.corrected_made,
        // A coach's correction replaces the partly-done mark (ATTREAD-1).
        partly_done: row.review_state !== 'corrected' && (row.partial_held != null || row.partial_did_not_hold != null),
      }));

    // Newest first: when the ceiling was reached and the oldest attempt read is
    // still inside the window, older attempts in the window may not have been read.
    const oldestRead = attemptRows.length > 0 ? gymDayIso(asIso(attemptRows[attemptRows.length - 1].attempted_at)) : null;
    const attempts_truncated = attemptRows.length >= LEARNING_DAYS_ATTEMPT_LIMIT && inWindow(oldestRead, from, to);

    const independent: LearningMark[] = markRows
      .filter((mark) => inWindow(mark.performed_on, from, to))
      .map((mark) => ({ performed_on: mark.performed_on, drill_name: mark.drill_name, marked_by_name: mark.marked_by_name }));

    const payload: LearningDaysPayload = { from, to, check_ins, attempts, attempts_truncated, independent };
    return NextResponse.json(payload);
  } catch (error) {
    return jsonError(error);
  }
}
