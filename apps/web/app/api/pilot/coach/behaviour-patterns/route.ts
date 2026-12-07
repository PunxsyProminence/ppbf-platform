import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listBehaviourKeys } from '@/src/server/pilot/behaviourObservations';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { evaluatePatternStanding } from '@/src/server/pilot/patternStanding';
import type { StoredPatternStanding } from '@/src/server/pilot/patterns/fromStore';
import { addGymDays, gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';

export const runtime = 'nodejs';

// One athlete's recurring behaviour patterns at a review point (lane FPR-1,
// CAP-O-018; plan PunxsyProminence/ppbf-platform#2478). Read only: it writes
// and decides nothing, and calls the tier engine as it is
// (patternStanding.ts).
//
// A REVIEW POINT, DATED (OD-2026-11-21-004 LL-Q2, "A: At a review point,
// dated (Recommended)"; Overwatch on #2478: a coach choosing a closed past gym
// day is the card's "a coach taps Review" case). The standing is worked out as
// of the end of a gym day that has ended, never today, so it is not live.
// It is not a stored snapshot either: it is read from the reports as recorded
// when asked, so a report filed later for an earlier day, or the taps of a
// window that closes later, can change a past day's answer (the screen says
// so). The bars are the ones in force now (patterns/fromStore.ts); the answer
// names their versions.
//
// STAFF ONLY (Jason 2026-10-18, "A: Staff only"; OD-2026-10-17-022 ruling 2),
// the same roles and athlete check as the reports it reads
// (behaviour-observations/route.ts): an athlete the caller may not reach
// answers exactly as one that does not exist.
//
// WHAT LEAVES THE SERVER IS A WHITELIST (standingOut below). The engine reads
// the gym's reports of each behaviour, every athlete's, to judge which coach
// pairs are calibrated; none of that is returned. Never returned: report ids,
// coach account ids, the coach-pair figures, policy ids, any note.

const PATTERN_REVIEW_ROLES = ['coach', 'organization_admin', 'admin'] as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The last gym day that has ended, as YYYY-MM-DD. */
function lastClosedGymDay(now: Date): string | null {
  return gymDayIso(addGymDays(now, -1));
}

/** The end of a gym day (its last millisecond, gym clock), or null for a day that is not a real date. */
function endOfGymDay(day: string): Date | null {
  const start = parseInstantAsGymTime(`${day}T00:00:00`);
  if (!start || gymDayIso(start) !== day) return null;
  const next = parseInstantAsGymTime(`${gymDayIso(addGymDays(start, 1))}T00:00:00`);
  return next ? new Date(next.getTime() - 1) : null;
}

type Evaluation = NonNullable<StoredPatternStanding['evaluation']>;

/** Does this athlete have any reading of the behaviour at all: counted, unverified, or set aside for a person. */
function hasReadings(evaluation: Evaluation): boolean {
  return evaluation.counts.codedChances > 0
    || evaluation.unverifiedCounts.codedChances > 0
    || evaluation.disputed.attempts > 0
    || evaluation.uncountedDissent.attempts > 0
    || evaluation.heldForRulingConflict.attempts > 0;
}

/** The fields a coach is shown, and nothing else. */
function standingOut(label: string, behaviourKey: string, evaluation: Evaluation) {
  const { counts } = evaluation;
  const tiers = Object.fromEntries(Object.entries(evaluation.standings)
    .map(([tier, standing]) => [tier, { met: standing.met, shortfalls: [...standing.shortfalls] }]));
  return {
    behaviourKey,
    label,
    tier: evaluation.tier,
    standings: tiers,
    counts: {
      sessions: counts.sessions,
      codedChances: counts.codedChances,
      occurrences: counts.occurrences,
      share: counts.share,
      contexts: counts.contexts,
      spanDays: counts.spanDays,
      coaches: counts.coaches,
      trailingMisses: counts.trailingMisses,
    },
    withheld: [...evaluation.withheld],
    disputedAttempts: evaluation.disputed.attempts,
    uncountedDissentAttempts: evaluation.uncountedDissent.attempts,
    heldForRulingConflictAttempts: evaluation.heldForRulingConflict.attempts,
    singleObserver: evaluation.singleObserver,
    calibrationBarInForce: evaluation.calibrationBarInForce,
    unverifiedCounts: {
      codedChances: evaluation.unverifiedCounts.codedChances,
      occurrences: evaluation.unverifiedCounts.occurrences,
    },
  };
}

const versionOf = (bar: { version: number } | null) => (bar ? { version: bar.version } : null);

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...PATTERN_REVIEW_ROLES]);
    const athleteId = request.nextUrl.searchParams.get('athleteId');
    if (!athleteId || athleteId.length > 300) {
      return NextResponse.json({ ok: false, error: 'athleteId is required.' }, { status: 400 });
    }
    try {
      await assertActorCanAccessAthlete(principal, athleteId);
    } catch {
      return hiddenNotFound();
    }

    const lastClosed = lastClosedGymDay(new Date());
    const reviewDate = request.nextUrl.searchParams.get('reviewDate') ?? lastClosed;
    const asOfDate = reviewDate && DAY.test(reviewDate) ? endOfGymDay(reviewDate) : null;
    if (!reviewDate || !lastClosed || !asOfDate || reviewDate > lastClosed) {
      return NextResponse.json({
        ok: false,
        error: 'reviewDate must be a gym day that has ended (YYYY-MM-DD, yesterday or earlier).',
      }, { status: 400 });
    }
    const asOf = asOfDate.toISOString();

    const keys = await listBehaviourKeys(principal.organizationId);
    const behaviours: ReturnType<typeof standingOut>[] = [];
    let bars: StoredPatternStanding['bars'] | null = null;
    for (const key of keys) {
      const standing = await evaluatePatternStanding({
        organizationId: principal.organizationId,
        athleteId,
        behaviourKey: key.behaviour_key,
        asOf,
      });
      bars = standing.bars;
      // No bar in force, or an unreadable one: the same for every behaviour, so say why once and read no more.
      if (standing.notEvaluated || !standing.evaluation) {
        return NextResponse.json({
          ok: true,
          reviewDate,
          asOf,
          bars: { pattern: versionOf(standing.bars.pattern), calibration: versionOf(standing.bars.calibration) },
          notEvaluated: standing.notEvaluated ?? 'no_pattern_bar_in_force',
          behaviours: [],
        });
      }
      if (standing.evaluation.athleteId !== athleteId) throw new Error('Pattern standing answered for another athlete.');
      if (hasReadings(standing.evaluation)) behaviours.push(standingOut(key.label, key.behaviour_key, standing.evaluation));
    }

    return NextResponse.json({
      ok: true,
      reviewDate,
      asOf,
      bars: bars ? { pattern: versionOf(bars.pattern), calibration: versionOf(bars.calibration) } : null,
      notEvaluated: null,
      behaviours,
    });
  } catch (error) {
    return jsonError(error);
  }
}
