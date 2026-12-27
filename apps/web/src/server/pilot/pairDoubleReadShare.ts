/**
 * How close each of one coach's pairs is to the approved double-coding share
 * (ALGO-PAIR-SHARE-WARN; audit SIA-27). Read only; it decides nothing and
 * changes no rule.
 *
 * The rule is the engine's (applyOngoingDoubleCoding, reliability.ts), and it
 * answers a share, not the two counts behind it. So it is asked once for each
 * session's reports alone: that answer is "no share" (the session is not this
 * pair's), 0 or 1, and those add up to the counts. The sum is checked against
 * the engine's answer over every report: a different share or standing throws.
 * That check covers the ratio and the calibration standing, not each session
 * count; the tests pin the counts. Nothing under patterns/ is edited: its source
 * is the knowledge ladder's engine fingerprint.
 *
 * "Both" is the engine's: the two coded the same athlete's same attempt, each
 * with one verdict. The phase is the pattern bar's window (tiers.ts
 * patternWindowPhase) and the reports are admitted as the tier engine admits
 * them, one athlete at a time.
 */

import { query } from './db';
import type { ObserverCalibrationBar, PatternFormationBar } from './learningPolicies';
import { admitObservations } from './patterns/evidence';
import { observationFromStored, type StoredBehaviourReading } from './patterns/fromStore';
import { applyOngoingDoubleCoding, assessPairCalibration } from './patterns/inference/reliability';
import { patternWindowPhase } from './patterns/tiers';
import type { BehaviourObservation } from './patterns/types';

/** room: solo sessions can still be added; at_bar: the next one puts it under; below: under now. */
export type PairShareState = 'room' | 'at_bar' | 'below' | 'no_sessions';

export interface PairDoubleReadShare {
  readonly observers: readonly [string, string];
  /** Sessions in the window in which both coded the same attempt. */
  readonly sharedSessions: number;
  /** Sessions in the window in which either coded the behaviour. */
  readonly sessions: number;
  /** How many more sessions without a shared attempt still meet the share; 0 unless state is room. */
  readonly moreAllowed: number;
  readonly state: PairShareState;
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

/** The asking coach's pairs that pass the agreement part of the bar on this behaviour, with their counts. */
export function pairDoubleReadShares(input: {
  organizationId: string;
  behaviourKey: string;
  /** The gym's stored reports of this behaviour, every athlete's. */
  gymReadings: readonly StoredBehaviourReading[];
  bar: PatternFormationBar;
  calibration: ObserverCalibrationBar;
  asOf: string;
  accountId: string;
}): PairDoubleReadShare[] {
  const { organizationId, behaviourKey, calibration, asOf, accountId } = input;
  const readings = input.gymReadings.filter((row) => row.behaviour_key === behaviourKey).map(observationFromStored);
  const admitted: BehaviourObservation[] = [];
  for (const [athleteId, rows] of [...groupBy(readings, (reading) => reading.athleteId)].sort()) {
    admitted.push(...admitObservations({ organizationId, athleteId, behaviourKey }, rows, asOf).admitted);
  }
  const mine = new Map([...assessPairCalibration(admitted, calibration)]
    .filter(([, pair]) => pair.calibrated && pair.observers.includes(accountId)));
  if (mine.size === 0) return [];

  const phases = patternWindowPhase(input.bar, asOf);
  const whole = applyOngoingDoubleCoding(mine, admitted, phases, calibration, asOf);
  const counts = new Map([...mine.keys()].map((key) => [key, { shared: 0, sessions: 0 }]));
  // Sessions that cannot be counted are not asked about: none of the asking coach's pairs' own readings in them, or
  // nothing recent enough to reach the window (two spare days, so the engine alone draws the edge). The check below
  // does not catch every changed count; the window-edge test guards this.
  const coaches = new Set([...mine.values()].flatMap((pair) => pair.observers));
  const oldest = Date.parse(asOf) - (input.bar.currentWithinDays + 2) * 86_400_000;
  for (const session of groupBy(admitted, (reading) => reading.sessionId).values()) {
    if (!session.some((reading) => coaches.has(reading.observerAccountId ?? ''))) continue;
    if (!session.some((reading) => Date.parse(reading.observedAt) >= oldest)) continue;
    for (const [key, pair] of applyOngoingDoubleCoding(mine, session, phases, calibration, asOf)) {
      const [share] = pair.ongoing!.shares;
      if (share === undefined) continue;
      const count = counts.get(key)!;
      count.sessions += 1;
      count.shared += share;
    }
  }

  const bar = calibration.ongoingDoubleCodedShare;
  return [...mine].map(([key, pair]) => {
    const { shared, sessions } = counts.get(key)!;
    const engine = whole.get(key)!.ongoing!;
    const meets = sessions > 0 && shared / sessions >= bar;
    if (engine.shares[0] !== (sessions > 0 ? shared / sessions : undefined) || engine.current !== meets) {
      throw new Error('Pair double-read share or standing does not match the engine.');
    }
    // The engine's own comparison, one more session at a time: an algebraic floor can be off by one.
    let moreAllowed = 0;
    while (meets && shared / (sessions + moreAllowed + 1) >= bar) moreAllowed += 1;
    const state: PairShareState = sessions === 0 ? 'no_sessions' : !meets ? 'below' : moreAllowed === 0 ? 'at_bar' : 'room';
    return Object.freeze({ observers: pair.observers, sharedSessions: shared, sessions, moreAllowed, state });
  });
}

const STAFF_ROLES = ['coach', 'organization_admin', 'admin'];

/** Which of these accounts are active staff of this gym now: a colleague who has left is not listed. */
export async function activeStaffIds(organizationId: string, accountIds: readonly string[]): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const rows = await query<{ account_id: string }>(
    `select om.account_id from pilot.organization_memberships om
       join pilot.accounts acc on acc.account_id = om.account_id
      where om.organization_id = $1 and om.account_id = any($2::text[]) and om.active_flag and om.role = any($3::text[])
        and acc.active_flag and acc.deleted_at is null`,
    [organizationId, accountIds, STAFF_ROLES],
  );
  return new Set(rows.map((row) => row.account_id));
}
