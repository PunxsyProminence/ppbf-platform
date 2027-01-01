/**
 * ALGO-PAIR-SHARE-WARN (audit SIA-27): how close each of one coach's pairs is
 * to the approved double-coding share. The counts come from the engine itself
 * (applyOngoingDoubleCoding, one session at a time) and are pinned here to what
 * the tier engine decides from the same reports.
 */

import { activeStaffIds, pairDoubleReadShares } from './pairDoubleReadShare';
import { query } from './db';
import { APPROVED_OBSERVER_CALIBRATION_V1 as CALIBRATION, APPROVED_PATTERN_FORMATION_V1 as BAR } from './learningPolicyApprovedV1';
import { observationFromStored, type StoredBehaviourReading } from './patterns/fromStore';
import { pairKey } from './patterns/inference/reliability';
import { evaluatePatternTiers } from './patterns/tiers';

jest.mock('./db', () => ({ query: jest.fn() }));

const ORG = 'org-1';
const BEHAVIOUR = 'bk_a';
const AS_OF = '2026-07-01T00:00:00.000Z';
const IN_WINDOW = '2026-06-01T15:00:00.000Z';
const BEFORE_WINDOW = '2026-01-05T15:00:00.000Z';

let serial = 0;
function row(session: string, observer: string | null, overrides: Partial<StoredBehaviourReading> = {}): StoredBehaviourReading {
  serial += 1;
  return {
    observation_id: `obs-${serial}`, organization_id: ORG, athlete_id: 'ath-1', behaviour_key: BEHAVIOUR,
    episode_id: `ep-${session}`, session_key: session, task_context_key: 'mitts', task_constraint: 'controlled',
    fatigue_context: 'unknown', polarity: 'occurrence', attribution_target: 'athlete', attribution_certainty: 'probable',
    source_type: 'coach_tag', source_quality: 'moderate', interpretation: 'human_observed',
    observer_account_id: observer, supersedes_observation_id: null, observed_at: IN_WINDOW,
    ...overrides,
  };
}

/** `count` sessions both coaches coded alike, a third of them "not shown" so agreement can be measured. */
function together(prefix: string, count: number, at = IN_WINDOW, coaches = ['coach-a', 'coach-b']): StoredBehaviourReading[] {
  return Array.from({ length: count }, (_, i) => {
    const overrides = { polarity: i % 3 === 0 ? 'counterexample' as const : 'occurrence' as const, observed_at: at };
    return coaches.map((coach) => row(`${prefix}-${i}`, coach, overrides));
  }).flat();
}
const alone = (prefix: string, count: number, coach = 'coach-a', at = IN_WINDOW) =>
  Array.from({ length: count }, (_, i) => row(`${prefix}-${i}`, coach, { observed_at: at }));

const shares = (rows: StoredBehaviourReading[], accountId = 'coach-a') => pairDoubleReadShares({
  organizationId: ORG, behaviourKey: BEHAVIOUR, gymReadings: rows, bar: BAR, calibration: CALIBRATION, asOf: AS_OF, accountId,
});

/** What the tier engine itself says of the same reports. */
function enginePair(rows: StoredBehaviourReading[]) {
  const readings = rows.map(observationFromStored);
  const result = evaluatePatternTiers({
    organizationId: ORG, athleteId: 'ath-1', behaviourKey: BEHAVIOUR, asOf: AS_OF, bar: BAR, calibration: CALIBRATION,
    observations: readings.filter((reading) => reading.athleteId === 'ath-1'), calibrationReadings: readings,
  });
  return result.pairCalibrations.find((pair) => pairKey(...pair.observers) === pairKey('coach-a', 'coach-b'))!;
}

describe('against the bar (one in five)', () => {
  test('above: the room left is the largest number of further solo sessions that still meets the share', () => {
    const rows = [...together('t', 30), ...alone('s', 30)];
    expect(shares(rows)).toEqual([{
      observers: ['coach-a', 'coach-b'], sharedSessions: 30, sessions: 60, moreAllowed: 90, state: 'room',
    }]);
    // The room is exact: that many more keeps the pair current in the engine, one more does not.
    expect(enginePair([...rows, ...alone('more', 90)]).ongoing).toMatchObject({ current: true });
    expect(enginePair([...rows, ...alone('more', 91)]).ongoing).toMatchObject({ current: false, reason: 'share_missed' });
  });

  test('at: exactly one in five still counts, with no room left', () => {
    const rows = [...together('t', 30), ...alone('s', 120)];
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 30, sessions: 150, moreAllowed: 0, state: 'at_bar' })]);
    expect(enginePair(rows).calibrated).toBe(true);
  });

  test('below: the pair is said to be under the share, as the engine has it', () => {
    const rows = [...together('t', 30), ...alone('s', 121)];
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 30, sessions: 151, moreAllowed: 0, state: 'below' })]);
    expect(enginePair(rows)).toMatchObject({ calibrated: false, ongoing: { reason: 'share_missed' } });
  });

  test('a pair with no session in the window says so', () => {
    expect(shares(together('old', 30, BEFORE_WINDOW))).toEqual([
      expect.objectContaining({ sharedSessions: 0, sessions: 0, moreAllowed: 0, state: 'no_sessions' }),
    ]);
  });
});

describe('what is counted', () => {
  test('a session both coded on different attempts is a session, not a shared one', () => {
    const rows = [...together('t', 30), row('split', 'coach-a', { episode_id: 'x' }), row('split', 'coach-b', { episode_id: 'y' })];
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 30, sessions: 31 })]);
  });

  test('a failed capture, a replaced report, a later report and a straddling session are counted as the engine counts them', () => {
    const replaced = row('replaced', 'coach-a');
    const rows = [
      ...together('t', 30),
      row('failed', 'coach-a', { source_quality: 'failed' }),
      replaced,
      // The correction sits in another session: the replaced row's session then holds nothing.
      row('correction', 'coach-a', { supersedes_observation_id: replaced.observation_id }),
      row('later', 'coach-a', { observed_at: '2026-07-02T15:00:00.000Z' }),
      row('straddle', 'coach-a', { observed_at: BEFORE_WINDOW }), row('straddle', 'coach-a', { episode_id: 'z' }),
    ];
    const [share] = shares(rows);
    expect(share).toMatchObject({ sharedSessions: 30, sessions: 31 });
    expect(share.sharedSessions / share.sessions).toBe(enginePair(rows).ongoing!.shares[0]);
  });

  test("another coach's sessions alone are not this pair's", () => {
    const rows = [...together('t', 30), ...alone('other', 10, 'coach-c')];
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 30, sessions: 30 })]);
  });

  test('a report no person made still places its session, so it can put the session outside the window', () => {
    const rows = [...together('t', 30), row('s', 'coach-a'), row('s', null, { interpretation: 'ai_proposed', observed_at: BEFORE_WINDOW })];
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 30, sessions: 30 })]);
  });
});

describe('which pairs', () => {
  test('no calibrated pair: nothing is listed', () => {
    expect(shares(together('t', 29))).toEqual([]);
    expect(shares(alone('s', 40))).toEqual([]);
    expect(shares([])).toEqual([]);
  });

  test("only pairs the asking coach is in; another pair's figures are not returned", () => {
    const rows = [...together('t', 30), ...together('u', 30, IN_WINDOW, ['coach-b', 'coach-c'])];
    expect(shares(rows).map((share) => share.observers)).toEqual([['coach-a', 'coach-b']]);
    expect(shares(rows, 'coach-d')).toEqual([]);
  });

  test("another behaviour's reports are not counted", () => {
    const rows = [...together('t', 30), ...alone('s', 5).map((r) => ({ ...r, behaviour_key: 'bk_other' }))];
    expect(shares(rows)).toEqual([expect.objectContaining({ sessions: 30 })]);
  });
});

test('active staff: one gym-scoped read of the ids asked for, and none for an empty list', async () => {
  (query as jest.Mock).mockResolvedValue([{ account_id: 'coach-b' }]);
  await expect(activeStaffIds(ORG, ['coach-b', 'coach-gone'])).resolves.toEqual(new Set(['coach-b']));
  const [sql, params] = (query as jest.Mock).mock.calls[0] as [string, unknown[]];
  expect(sql).toMatch(/om\.organization_id = \$1/);
  expect(sql).toMatch(/om\.active_flag/);
  expect(sql).toMatch(/acc\.active_flag and acc\.deleted_at is null/);
  expect(params).toEqual([ORG, ['coach-b', 'coach-gone'], ['coach', 'organization_admin', 'admin']]);
  (query as jest.Mock).mockClear();
  await expect(activeStaffIds(ORG, [])).resolves.toEqual(new Set());
  expect(query).not.toHaveBeenCalled();
});

// Every sentence on the screen that states a rule (BehaviourPairShare.tsx), held
// to the engine with the numbers written out: a changed number or rule in the
// bars or the engine turns one of these red (approval condition, #3005 comment
// 8095627978).
describe('what the screen states is what the engine does', () => {
  function standing(rows: StoredBehaviourReading[], calibration: typeof CALIBRATION | null = CALIBRATION) {
    const readings = rows.map(observationFromStored);
    return evaluatePatternTiers({
      organizationId: ORG, athleteId: 'ath-1', behaviourKey: BEHAVIOUR, asOf: AS_OF, bar: BAR, calibration,
      observations: readings, calibrationReadings: readings,
    });
  }
  const ids = (rows: StoredBehaviourReading[]) => rows.map((r) => r.observation_id);

  test('"at least 20% of the sessions ... over the last 84 days": the two numbers the words are given', () => {
    expect(CALIBRATION.ongoingDoubleCodedShare).toBe(0.2);
    expect(CALIBRATION.ongoingDoubleCodedScope).toBe('every_phase');
    expect(BAR.currentWithinDays).toBe(84);
  });

  test('"the last 84 days ... Counted to the end of {day}": a session 84 gym days before counts, 85 does not', () => {
    // AS_OF is the evening of 30 June at the gym.
    const day84 = '2026-04-07T15:00:00.000Z';
    const day85 = '2026-04-06T15:00:00.000Z';
    expect(shares([...together('t', 30), ...alone('edge', 1, 'coach-a', day84)])).toEqual([expect.objectContaining({ sessions: 31 })]);
    expect(shares([...together('t', 30), ...alone('gone', 1, 'coach-a', day85)])).toEqual([expect.objectContaining({ sessions: 30 })]);
  });

  test('"Sessions drop out after 84 days, so this can fall even if nobody marks alone"', () => {
    // Nothing new is marked alone: the shared sessions of 7 April simply age out two days later.
    const rows = [...together('early', 30, '2026-04-07T15:00:00.000Z'), ...together('late', 1), ...alone('s', 100)];
    const later = pairDoubleReadShares({
      organizationId: ORG, behaviourKey: BEHAVIOUR, gymReadings: rows, bar: BAR, calibration: CALIBRATION,
      asOf: '2026-07-03T00:00:00.000Z', accountId: 'coach-a',
    });
    expect(shares(rows)).toEqual([expect.objectContaining({ sharedSessions: 31, sessions: 131, state: 'room' })]);
    expect(later).toEqual([expect.objectContaining({ sharedSessions: 1, sessions: 101, state: 'below' })]);
  });

  test('"Neither of you marked it in the last 84 days, so the pair is not calibrated"', () => {
    expect(standing(together('old', 30, BEFORE_WINDOW)).pairCalibrations).toEqual([expect.objectContaining({ calibrated: false })]);
  });

  test('"You must also keep agreeing": marking every session together is not enough', () => {
    const rows = together('t', 30).map((r, i) => (i % 2 === 1 ? { ...r, polarity: 'occurrence' as const } : r))
      .map((r, i) => (i % 2 === 0 ? { ...r, polarity: i % 4 === 0 ? 'occurrence' as const : 'counterexample' as const } : r));
    expect(standing(rows).pairCalibrations).toEqual([expect.objectContaining({ calibrated: false })]);
    expect(shares(rows)).toEqual([]);
  });

  test('"One more session without an attempt you both mark puts this pair under"', () => {
    const atBar = [...together('t', 30), ...alone('s', 120)];
    expect(standing(atBar).pairCalibrations[0].calibrated).toBe(true);
    expect(standing([...atBar, ...alone('one-more', 1)]).pairCalibrations[0].calibrated).toBe(false);
    expect(standing([...atBar, row('apart', 'coach-a', { episode_id: 'x' }), row('apart', 'coach-b', { episode_id: 'y' })])
      .pairCalibrations[0].calibrated).toBe(false);
  });

  test('"under the share, so attempts you both marked did not count. Your own marks count only if you are calibrated with another colleague"', () => {
    const both = together('t', 30);
    const solo = alone('s', 121);
    const under = standing([...both, ...solo]);
    expect(under.unverifiedObservationIds).toEqual(expect.arrayContaining(ids([...both, ...solo])));
    // Calibrated with a third coach on this behaviour, coach-a's own marks count again; the lapsed pair's shared attempts still do not.
    const other = together('u', 100, IN_WINDOW, ['coach-a', 'coach-c']);
    const withThird = standing([...both, ...solo, ...other]);
    expect(withThird.pairCalibrations.find((pair) => pairKey(...pair.observers) === pairKey('coach-a', 'coach-c'))!.calibrated).toBe(true);
    expect(withThird.pairCalibrations.find((pair) => pairKey(...pair.observers) === pairKey('coach-a', 'coach-b'))!.calibrated).toBe(false);
    for (const id of ids(solo)) expect(withThird.unverifiedObservationIds).not.toContain(id);
    expect(withThird.unverifiedObservationIds).toEqual(expect.arrayContaining(ids(both)));
  });

  test('"No calibration bar is in force, so no pair is calibrated"', () => {
    expect(standing(together('t', 30), null).pairCalibrations).toEqual([]);
  });
});
