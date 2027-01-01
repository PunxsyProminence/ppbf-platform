/* HOW MANY GOALS, COUNTED IN SQL (lane CORNERQ-1b, 28C-F6).
 *
 * The athlete home used to count own-words goals out of goals/list, which
 * stops at a page of rows: an active goal older than the newest 200 was left
 * out of the number. A count has no page, so nothing falls off it.
 *
 * "Active" is the word the screen already used: status, any letter case. */

import { queryOne } from './db';

export interface SmartGoalCounts {
  smart_active: number;
}

export interface AllGoalCounts extends SmartGoalCounts {
  own_words_active: number;
  /** Every own-words goal, reached or not. */
  own_words_total: number;
}

const SMART_ACTIVE = "count(*) filter (where goal_kind <> 'own_words' and lower(status) = 'active')::int as smart_active";
const OWN_WORDS = `count(*) filter (where goal_kind = 'own_words' and lower(status) = 'active')::int as own_words_active,
            count(*) filter (where goal_kind = 'own_words')::int as own_words_total`;
const ONE_ATHLETE = 'from pilot.goals where organization_id = $1 and athlete_id = $2';

/** For a full reader (readsFullGoals in goalProjection.ts) only. */
export async function countAllGoals(organizationId: string, athleteId: string): Promise<AllGoalCounts> {
  const row = await queryOne<AllGoalCounts>(
    `select ${SMART_ACTIVE},
            ${OWN_WORDS}
       ${ONE_ATHLETE}`,
    [organizationId, athleteId],
  );
  if (!row) throw new Error('Goal count returned no row');
  return { smart_active: row.smart_active, own_words_active: row.own_words_active, own_words_total: row.own_words_total };
}

/** For everybody else: the own-words numbers are never read, so none can be sent. */
export async function countSmartGoals(organizationId: string, athleteId: string): Promise<SmartGoalCounts> {
  const row = await queryOne<SmartGoalCounts>(`select ${SMART_ACTIVE} ${ONE_ATHLETE}`, [organizationId, athleteId]);
  if (!row) throw new Error('Goal count returned no row');
  return { smart_active: row.smart_active };
}
