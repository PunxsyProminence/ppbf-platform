/**
 * The reads behind improvementLimits.ts (docs/current/SHADOW_IMPROVE_DESIGN.md section 6; slice 1).
 * In the app only the accept route reaches it (improvementOutcomes.ts); no list is asked for yet.
 *
 * WHO. No gate of its own. loadShadowAthleteLimits keeps every gate it has: staff roles only
 * (DECISION_LOOP_ROLES), then the limits modules' check of an ACTIVE staff membership here and the athlete
 * chokepoint; a refusal comes back null, and nothing more is read. The sparring count is read only after the
 * cap module returned a cap, which it does only past its own check (athleteContactCaps.ts, assertCapAccess).
 *
 * A read that fails is never read as "none" or 0: a limit is 'unavailable' (loadShadowAthleteLimits), and a
 * count that could not be taken is 'unavailable' here.
 */
import type { ActorIdentity } from './access';
import { gymToday } from './competenceCohorts';
import { loadShadowAthleteLimits } from './shadowChat';
import type { ShadowAthleteLimits } from './shadowContextBuilder';
import { countHardOrOpenSparringDays } from './sparringExposure';

export interface ImprovementLimitsReading {
  reading: ShadowAthleteLimits | null;
  /** Hard or open sparring days in the 7 gym days ending throughDay; null = not read (no 7-day number to compare). */
  hardOpenDaysIn7: number | 'unavailable' | null;
  /** The gym day the 7 days end on, YYYY-MM-DD. */
  throughDay: string;
}

export async function loadImprovementLimits(
  actor: ActorIdentity,
  athleteId: string,
  today: string = gymToday(),
): Promise<ImprovementLimitsReading> {
  const reading = await loadShadowAthleteLimits(actor, athleteId);
  const cap = reading?.contactCap;
  if (!cap || cap === 'unavailable' || cap.max_hard_open_sessions_per_7_days === null) {
    return { reading, hardOpenDaysIn7: null, throughDay: today };
  }
  try {
    const days = await countHardOrOpenSparringDays(actor.organizationId, athleteId, today);
    return { reading, hardOpenDaysIn7: days, throughDay: today };
  } catch (error) {
    console.error({ event: 'improvement-limits-hard-open-count-failed', name: error instanceof Error ? error.name : 'unknown' });
    return { reading, hardOpenDaysIn7: 'unavailable', throughDay: today };
  }
}
