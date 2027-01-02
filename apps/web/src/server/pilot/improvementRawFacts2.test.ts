/**
 * The tier change around a piece of work (improvementRawFacts2.ts tierMove; design section 3.1; App Overwatch 8227183934
 * on #3005, items 4, 5, 6 and 9). Every save, id and day below is made up.
 */

import fs from 'node:fs';
import path from 'node:path';

import { type StoredPatternSave, TIER_MOVE_REASONS, TIER_REFUSALS, tierMove, type TierMoveResult } from './improvementRawFacts2';
import type { LadderEvaluation } from './knowledgeLadderWriter';
import type { PatternTier } from './learningPolicies';
import type { TierShortfall } from './patterns/tiers';

const ORG = 'org-t';
const ATHLETE = 'athlete-t';
const BEHAVIOUR = 'behaviour-t';
const BAR = '00000000-0000-4000-8000-0000000000b1';
const CALIBRATION = '00000000-0000-4000-8000-0000000000c1';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REPORTS = [id(1), id(2), id(3)];
/** The reports before, and one report admitted since (about a new chance, or an old one). */
const NEW = [...REPORTS, id(4)];

/** The work's sessions are 2026-05-04 to 2026-05-10, so the start is the end of 05-03 and the end the end of 05-10 (EDT). */
const START = '2026-05-04T03:59:59.999999Z';
const END = '2026-05-11T03:59:59.999999Z';
const AS_OF = '2026-05-20T12:00:00.000Z';

type Shortfalls = Partial<Record<PatternTier, TierShortfall[]>>;
const UP_TO: Record<PatternTier | 'none', Shortfalls> = {
  none: { emerging: ['sessions'], pattern: ['sessions'], established: ['sessions'] },
  emerging: { pattern: ['span'], established: ['span'] },
  pattern: { established: ['span'] },
  established: {},
};

function evaluation(shortfalls: Shortfalls, extra: Partial<LadderEvaluation> = {}): LadderEvaluation {
  const blocked = (extra.withheld?.length ?? 0) > 0 || (extra.heldForRulingConflictObservationIds?.length ?? 0) > 0;
  const standing = (tier: PatternTier) => ({ met: (shortfalls[tier] ?? []).length === 0 && !blocked, shortfalls: shortfalls[tier] ?? [] });
  return {
    standings: { emerging: standing('emerging'), pattern: standing('pattern'), established: standing('established') },
    withheld: [],
    singleObserver: false,
    disputedObservationIds: [],
    uncountedDissentObservationIds: [],
    heldForRulingConflictObservationIds: [],
    unverifiedObservationIds: [],
    ...extra,
  };
}

const highest = (value: LadderEvaluation): PatternTier | null => (['established', 'pattern', 'emerging'] as const)
  .find((tier) => value.standings[tier].met) ?? null;

function save(sequence: number, cutoff: string, value: LadderEvaluation, extra: Partial<StoredPatternSave> = {}): StoredPatternSave {
  return {
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    policyKind: 'pattern_formation',
    policyId: BAR,
    policyVersion: 1,
    calibrationPolicyId: CALIBRATION,
    calibrationPolicyVersion: 1,
    evidenceCutoff: cutoff,
    algorithmVersion: 'tiers@4+abc',
    admittedObservationIds: REPORTS,
    tier: highest(value),
    evaluation: value,
    snapshotId: id(100 + sequence),
    createdAt: new Date(Date.parse(cutoff) + 3 * 3_600_000).toISOString(),
    ladderSequence: String(sequence),
    ...extra,
  };
}

type Input = Parameters<typeof tierMove>[0];
function move(saves: StoredPatternSave[], extra: Partial<Input> = {}, direction: string | null = 'increase'): TierMoveResult {
  return tierMove({
    organizationId: ORG,
    athleteId: ATHLETE,
    behaviourKey: BEHAVIOUR,
    behaviour: { organizationId: ORG, behaviourKey: BEHAVIOUR, improvementDirection: direction },
    work: { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays: ['2026-05-04', '2026-05-07', '2026-05-10'] },
    saves,
    asOf: AS_OF,
    ...extra,
  });
}

const stated = (result: TierMoveResult) => {
  if (result.state !== 'stated') throw new Error(`expected a statement, got ${JSON.stringify(result)}`);
  return result;
};
const changesOf = (result: TierMoveResult) => stated(result).changes.map((c) => [c.tier, c.change, c.side, c.lostBecause]);

describe('the four moves, as plain facts with a side', () => {
  test('an increase tier reached is on the wanted side, with both saves as stored and nothing else changed', () => {
    const before = save(1, START, evaluation(UP_TO.emerging));
    const after = save(2, END, evaluation(UP_TO.pattern));
    expect(move([before, after])).toEqual({
      state: 'stated',
      direction: 'increase',
      before: {
        snapshotId: id(101), evidenceCutoff: START, savedAt: before.createdAt, tier: 'emerging',
        evaluation: evaluation(UP_TO.emerging), patternBar: { policyId: BAR, policyVersion: 1 },
        calibrationBar: { policyId: CALIBRATION, policyVersion: 1 }, algorithmVersion: 'tiers@4+abc',
      },
      after: {
        snapshotId: id(102), evidenceCutoff: END, savedAt: after.createdAt, tier: 'pattern',
        evaluation: evaluation(UP_TO.pattern), patternBar: { policyId: BAR, policyVersion: 1 },
        calibrationBar: { policyId: CALIBRATION, policyVersion: 1 }, algorithmVersion: 'tiers@4+abc',
      },
      changes: [{ tier: 'pattern', change: 'reached', side: 'wanted', lostBecause: null }],
      difference: {
        reportsLeft: [], reportsJoined: [], newlyDisputed: [], newlyUncountedDissent: [], newlyHeldForRulingConflict: [], newlyUnverified: [],
        noLongerDisputed: [], noLongerUncountedDissent: [], noLongerHeldForRulingConflict: [], noLongerUnverified: [],
        patternBarChanged: false, calibrationBarChanged: false, algorithmChanged: false,
      },
    });
  });

  test('a decrease tier reached is on the other side', () => {
    expect(changesOf(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.emerging))], {}, 'decrease')))
      .toEqual([['emerging', 'reached', 'other', null]]);
  });

  test('a tier lost: the wanted side for decrease, the other side for increase', () => {
    const saves = [save(1, START, evaluation(UP_TO.established)), save(2, END, evaluation({ established: ['lapsed'] }), { admittedObservationIds: NEW })];
    expect(changesOf(move(saves, {}, 'decrease'))).toEqual([['established', 'lost', 'wanted', 'latest_chances_misses']]);
    expect(changesOf(move(saves, {}, 'increase'))).toEqual([['established', 'lost', 'other', 'latest_chances_misses']]);
  });

  test('every tier whose met differs is listed, in tier order', () => {
    expect(changesOf(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.established))])))
      .toEqual([['emerging', 'reached', 'wanted', null], ['pattern', 'reached', 'wanted', null], ['established', 'reached', 'wanted', null]]);
  });

  test('the same standing in both saves is stated with no change, at no tier too', () => {
    expect(changesOf(move([save(1, START, evaluation(UP_TO.pattern)), save(2, END, evaluation(UP_TO.pattern))]))).toEqual([]);
    const none = stated(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.none))]));
    expect([none.before.tier, none.after.tier, none.changes]).toEqual([null, null, []]);
  });
});

describe('a loss is put down to misses only when nothing else in the saves can explain it (item 6)', () => {
  const lost = (afterValue: LadderEvaluation, afterExtra: Partial<StoredPatternSave> = {}, beforeValue = evaluation(UP_TO.established)) => (
    stated(move([save(1, START, beforeValue), save(2, END, afterValue, { admittedObservationIds: NEW, ...afterExtra })], {}, 'decrease')).changes
      .find((c) => c.tier === 'established')?.lostBecause);

  test('its one shortfall after is lapsed, a new report is admitted, and nothing else changed', () => {
    expect(lost(evaluation({ established: ['lapsed'] }))).toBe('latest_chances_misses');
  });

  test.each<[string, LadderEvaluation, Partial<StoredPatternSave>]>([
    ['lapsed with another shortfall', evaluation({ established: ['lapsed', 'span'] }), {}],
    ['a shortfall other than lapsed', evaluation({ established: ['observers'] }), {}],
    ['lapsed, and withheld after', evaluation({ established: ['lapsed'] }, { withheld: ['VIDEO_CONTRADICTS_OBSERVER'] }), {}],
    ['a report held for a ruling conflict', evaluation({ established: ['lapsed'] }, { heldForRulingConflictObservationIds: [id(2)] }), {}],
    ['a report newly disputed', evaluation({ established: ['lapsed'] }, { disputedObservationIds: [id(1)] }), {}],
    ['a report newly an uncounted dissent', evaluation({ established: ['lapsed'] }, { uncountedDissentObservationIds: [id(1)] }), {}],
    ['a report newly unverified (a coach pair that stopped counting)', evaluation({ established: ['lapsed'] }, { unverifiedObservationIds: [id(3)] }), {}],
    ['an admitted report gone', evaluation({ established: ['lapsed'] }), { admittedObservationIds: [id(1), id(2), id(4)] }],
    ['another pattern bar', evaluation({ established: ['lapsed'] }), { policyId: id(900) }],
    ['another pattern bar version', evaluation({ established: ['lapsed'] }), { policyVersion: 2 }],
    ['another calibration bar', evaluation({ established: ['lapsed'] }), { calibrationPolicyId: id(901) }],
    ['another calibration bar version', evaluation({ established: ['lapsed'] }), { calibrationPolicyVersion: 2 }],
    ['another engine', evaluation({ established: ['lapsed'] }), { algorithmVersion: 'tiers@5+def' }],
    ['no report newly admitted, so no new chance', evaluation({ established: ['lapsed'] }), { admittedObservationIds: REPORTS }],
  ])('%s: no longer met', (_label, afterValue, afterExtra) => {
    expect(lost(afterValue, afterExtra)).toBe('no_longer_met');
  });

  test('a list that already held the report before is no change', () => {
    const listed = { unverifiedObservationIds: [id(3)], disputedObservationIds: [id(1)] };
    expect(lost(evaluation({ established: ['lapsed'] }, listed), {}, evaluation(UP_TO.established, listed))).toBe('latest_chances_misses');
  });

  test.each<[string, Partial<LadderEvaluation>]>([
    ['unverified (its coach pair calibrated since, so an old miss may count; outside review HIGH 1)', { unverifiedObservationIds: [id(3)] }],
    ['disputed', { disputedObservationIds: [id(1)] }],
    ['an uncounted dissent', { uncountedDissentObservationIds: [id(2)] }],
  ])('a report no longer %s: no longer met', (_label, listed) => {
    expect(lost(evaluation({ established: ['lapsed'] }), {}, evaluation(UP_TO.established, listed))).toBe('no_longer_met');
  });

  test('the difference lists what moved, sorted', () => {
    const result = stated(move([
      save(1, START, evaluation(UP_TO.none), { calibrationPolicyId: null, calibrationPolicyVersion: null }),
      save(2, END, evaluation({ established: ['lapsed'] }, { unverifiedObservationIds: [id(3), id(1)], heldForRulingConflictObservationIds: [id(2)] }), {
        admittedObservationIds: [id(3), id(1), id(2)].concat(id(5)),
      }),
    ]));
    expect(result.difference).toEqual({
      reportsLeft: [], reportsJoined: [id(5)], newlyDisputed: [], newlyUncountedDissent: [], newlyHeldForRulingConflict: [id(2)],
      newlyUnverified: [id(1), id(3)], noLongerDisputed: [], noLongerUncountedDissent: [], noLongerHeldForRulingConflict: [],
      noLongerUnverified: [], patternBarChanged: false, calibrationBarChanged: true, algorithmChanged: false,
    });
    const back = stated(move([
      save(1, START, evaluation(UP_TO.none, { disputedObservationIds: [id(2), id(1)], uncountedDissentObservationIds: [id(3)] })),
      save(2, END, evaluation(UP_TO.none), { admittedObservationIds: [id(1), id(2)] }),
    ])).difference;
    expect([back.reportsLeft, back.noLongerDisputed, back.noLongerUncountedDissent]).toEqual([[id(3)], [id(1), id(2)], [id(3)]]);
    expect(result.before.calibrationBar).toBeNull();
  });
});

describe('which saves are read (item 4)', () => {
  const tiers = (result: TierMoveResult) => (result.state === 'refused' ? result : [result.before?.snapshotId ?? null, result.after?.snapshotId ?? null]);

  test('before is the latest save cut off by the start; after is the latest cut off from the end', () => {
    expect(tiers(move([
      save(1, START, evaluation(UP_TO.none)),
      save(2, '2026-05-06T03:59:59.999999Z', evaluation(UP_TO.emerging)), // on a session day: neither side
      save(3, END, evaluation(UP_TO.pattern)),
      save(4, '2026-05-15T03:59:59.999999Z', evaluation(UP_TO.established)),
    ]))).toEqual([id(101), id(104)]);
  });

  test('of two saves with one cutoff, the later write: sequence 10 after 9, as numbers', () => {
    expect(tiers(move([
      save(9, START, evaluation(UP_TO.none)), save(10, START, evaluation(UP_TO.emerging)),
      save(11, END, evaluation(UP_TO.pattern)), save(2, END, evaluation(UP_TO.pattern), { snapshotId: id(99) }),
    ]))).toEqual([id(110), id(111)]);
  });

  test('a save made after asOf, or cut off after it, is not read', () => {
    const late = save(3, '2026-05-15T03:59:59.999999Z', evaluation(UP_TO.established), { createdAt: '2026-05-20T12:00:00.001Z' });
    expect(tiers(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern)), late]))).toEqual([id(101), id(102)]);
    expect(tiers(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern))], { asOf: '2026-05-11T03:59:59.998Z' })))
      .toEqual([id(101), null]);
  });

  test('a save made exactly at asOf, or within its millisecond, is read; times are read to the millisecond (R3218-03)', () => {
    for (const createdAt of [AS_OF, '2026-05-20T12:00:00.000999Z']) {
      const last = save(3, '2026-05-15T03:59:59.999999Z', evaluation(UP_TO.established), { createdAt });
      expect(tiers(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern)), last]))).toEqual([id(101), id(103)]);
    }
  });

  test('a save made in the millisecond its cutoff reads as is read (R3-01)', () => {
    const quick = save(2, END, evaluation(UP_TO.pattern), { createdAt: '2026-05-11T03:59:59.999Z' });
    expect(Date.parse(quick.createdAt)).toBe(Date.parse(END));
    expect(tiers(move([save(1, START, evaluation(UP_TO.none)), quick]))).toEqual([id(101), id(102)]);
  });

  test('a save cut off after it was made is a row the table cannot hold: refused by name, not skipped', () => {
    const ahead = save(3, '2026-05-21T03:59:59.999999Z', evaluation(UP_TO.established), { createdAt: '2026-05-20T06:00:00.000Z' });
    expect(tiers(move([save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern)), ahead])))
      .toEqual({ state: 'refused', refusals: [{ input: 'save', snapshotId: id(103), reason: 'UNREADABLE_SAVE' }] });
  });

  test('a cutoff exactly at the end of the last session day is after the work; a millisecond before is on it', () => {
    expect(move([save(1, START, evaluation(UP_TO.none)), save(2, '2026-05-11T03:59:59.998Z', evaluation(UP_TO.pattern))]))
      .toMatchObject({ state: 'not_stated', reasons: ['NO_SAVE_SINCE_WORK'] });
    expect(move([save(1, START, evaluation(UP_TO.none)), save(2, '2026-05-11T03:59:59.999Z', evaluation(UP_TO.pattern))]).state).toBe('stated');
  });

  test('session days are read in day order, not as given', () => {
    const saves = [save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern))];
    const work = { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays: ['2026-05-10', '2026-05-04', '2026-05-07'] };
    expect(move(saves, { work }).state).toBe('stated');
  });

  test('the ends of days follow the gym clock across the spring change: EST before it, EDT after', () => {
    // Sessions on 2026-03-08 (the change) and 03-09: the start is the end of 03-07 (EST), the end the end of 03-09 (EDT).
    const work = { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays: ['2026-03-08', '2026-03-09'] };
    const saves = [save(1, '2026-03-08T04:59:59.999999Z', evaluation(UP_TO.none)), save(2, '2026-03-10T03:59:59.999999Z', evaluation(UP_TO.emerging))];
    expect(move(saves, { work }).state).toBe('stated');
    expect(move([save(1, '2026-03-08T03:59:59.999999Z', evaluation(UP_TO.none)), saves[1]], { work }))
      .toMatchObject({ state: 'not_stated', reasons: ['START_NOT_SAVED'] });
    expect(move([saves[0], save(2, '2026-03-10T04:59:59.998Z', evaluation(UP_TO.emerging))], { work }).state).toBe('stated');
    expect(move([saves[0], save(2, '2026-03-10T03:59:59.998Z', evaluation(UP_TO.emerging))], { work }))
      .toMatchObject({ state: 'not_stated', reasons: ['NO_SAVE_SINCE_WORK'] });
  });
});

describe('saves cut off at the start that disagree (R3218-02, App Overwatch 8244012085)', () => {
  const late = (sequence: number, value: LadderEvaluation, createdAt: string) => save(sequence, START, value, { createdAt });
  const after = save(9, END, evaluation(UP_TO.pattern));

  test('two that differ on a tier: the latest beside START_DISAGREES, and nothing is stated', () => {
    const result = move([late(1, evaluation(UP_TO.established), '2026-05-04T07:00:00.000Z'), late(2, evaluation(UP_TO.pattern), '2026-05-04T23:00:00.000Z'), after]);
    expect(result).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
    expect(result.state === 'not_stated' && [result.before?.snapshotId, result.after?.snapshotId]).toEqual([id(102), id(109)]);
  });

  test('a difference on any one tier counts, and the order they were given in does not', () => {
    const pattern = evaluation(UP_TO.pattern);
    const established = evaluation({ ...UP_TO.pattern, established: [] });
    expect(established.standings.established.met).toBe(true);
    for (const saves of [[save(1, START, established), save(2, START, pattern), after], [save(2, START, pattern), save(1, START, established), after]]) {
      expect(move(saves)).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
    }
    expect(move([save(1, START, evaluation(UP_TO.none)), save(2, START, evaluation(UP_TO.emerging)), after]))
      .toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
  });

  test('a disagreement on the pattern tier alone counts (R3-01)', () => {
    const [pattern, emerging] = [evaluation(UP_TO.pattern), evaluation(UP_TO.emerging)];
    expect((['emerging', 'established'] as const).map((tier) => pattern.standings[tier].met === emerging.standings[tier].met)).toEqual([true, true]);
    expect(move([save(1, START, pattern), save(2, START, emerging), after])).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
  });

  test('a disagreement below the highest tier counts, though both saves store one tier (D-02)', () => {
    const lower = evaluation({ emerging: ['sessions'], established: ['span'] });
    const [one, two] = [save(1, START, evaluation(UP_TO.pattern)), save(2, START, lower)];
    expect([one.tier, two.tier]).toEqual(['pattern', 'pattern']);
    expect(move([one, two, after])).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
  });

  test('Emerging, Pattern, Emerging at the start: the first and last agree, the middle does not (R3-01)', () => {
    const result = move([save(1, START, evaluation(UP_TO.emerging)), save(2, START, evaluation(UP_TO.pattern)), save(3, START, evaluation(UP_TO.emerging)), after]);
    expect(result).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'] });
    expect(result.state === 'not_stated' && result.before?.snapshotId).toBe(id(103));
  });

  test('with no save since the work, both reasons', () => {
    expect(move([save(1, START, evaluation(UP_TO.none)), save(2, START, evaluation(UP_TO.emerging))]))
      .toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES', 'NO_SAVE_SINCE_WORK'] });
  });

  test('two that agree on every tier: the latest, stated, whatever else differs', () => {
    const older = save(1, START, evaluation(UP_TO.emerging, { singleObserver: true }));
    const result = stated(move([older, save(2, START, evaluation(UP_TO.emerging)), after]));
    expect([result.before.snapshotId, result.before.evaluation.singleObserver]).toEqual([id(102), false]);
  });

  test('saves that disagree at another cutoff, or one made after asOf, change nothing', () => {
    const earlier = [save(1, '2026-05-02T03:59:59.999999Z', evaluation(UP_TO.none)), save(2, '2026-05-02T03:59:59.999999Z', evaluation(UP_TO.pattern))];
    expect(stated(move([...earlier, save(3, START, evaluation(UP_TO.emerging)), after])).before.snapshotId).toBe(id(103));
    const unseen = save(4, START, evaluation(UP_TO.established), { createdAt: '2026-05-20T12:00:00.001Z' });
    expect(stated(move([save(3, START, evaluation(UP_TO.emerging)), unseen, after])).before.snapshotId).toBe(id(103));
  });
});

describe('named answers when nothing can be stated', () => {
  const both = [save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern))];

  test('no stored direction: nothing at all, the saves included', () => {
    expect(move(both, {}, null)).toEqual({ state: 'not_stated', reasons: ['NO_DIRECTION'], before: null, after: null });
  });

  test('no stored direction and no saves: still NO_DIRECTION, not NO_STORED_TIER (F-08)', () => {
    expect(move([], {}, null)).toEqual({ state: 'not_stated', reasons: ['NO_DIRECTION'], before: null, after: null });
  });

  test('no delivered session day', () => {
    expect(move(both, { work: { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays: [] } }))
      .toEqual({ state: 'not_stated', reasons: ['NO_SESSION_DAYS'], before: null, after: null });
  });

  test('no save at all is its own answer, never "no change"; so is one made only after asOf', () => {
    expect(move([])).toEqual({ state: 'not_stated', reasons: ['NO_STORED_TIER'], before: null, after: null });
    expect(move(both, { asOf: '2026-05-04T05:00:00.000Z' })).toMatchObject({ reasons: ['NO_STORED_TIER'] });
  });

  test('an older save before the work is given with its dates beside START_NOT_SAVED, and nothing is stated', () => {
    const old = save(1, '2026-04-20T03:59:59.999999Z', evaluation(UP_TO.emerging));
    const result = move([old, both[1]]);
    expect(result).toMatchObject({ state: 'not_stated', reasons: ['START_NOT_SAVED'] });
    expect(result.state === 'not_stated' && [result.before?.evidenceCutoff, result.before?.savedAt, result.after?.snapshotId])
      .toEqual(['2026-04-20T03:59:59.999999Z', old.createdAt, id(102)]);
  });

  test('no save before, no save since, or neither', () => {
    expect(move([both[1]])).toMatchObject({ state: 'not_stated', reasons: ['NO_SAVE_BEFORE_WORK'], before: null });
    expect(move([both[0]])).toMatchObject({ state: 'not_stated', reasons: ['NO_SAVE_SINCE_WORK'], after: null });
    expect(move([save(1, '2026-05-06T03:59:59.999999Z', evaluation(UP_TO.none))]))
      .toEqual({ state: 'not_stated', reasons: ['NO_SAVE_BEFORE_WORK', 'NO_SAVE_SINCE_WORK'], before: null, after: null });
  });
});

describe('refused by name, the whole answer (item 9)', () => {
  const ok = [save(1, START, evaluation(UP_TO.none)), save(2, END, evaluation(UP_TO.pattern))];
  const refusals = (result: TierMoveResult) => (result.state === 'refused' ? result.refusals.map((r) => [r.input, r.snapshotId, r.reason]) : result);

  test('a save of another gym, athlete or behaviour', () => {
    expect(refusals(move([...ok, save(3, END, evaluation(UP_TO.none), { organizationId: 'org-x', athleteId: 'athlete-x', behaviourKey: 'b-x' })])))
      .toEqual([['save', id(103), 'OTHER_GYM'], ['save', id(103), 'OTHER_ATHLETE'], ['save', id(103), 'OTHER_BEHAVIOUR']]);
  });

  test('a behaviour or a work of another gym, athlete or behaviour', () => {
    expect(refusals(move(ok, {
      behaviour: { organizationId: 'org-x', behaviourKey: 'b-x', improvementDirection: 'increase' },
      work: { organizationId: 'org-x', athleteId: 'athlete-x', behaviourKey: 'b-x', sessionDays: ['2026-05-04'] },
    }))).toEqual([
      ['behaviour', null, 'OTHER_GYM'], ['behaviour', null, 'OTHER_BEHAVIOUR'],
      ['work', null, 'OTHER_GYM'], ['work', null, 'OTHER_ATHLETE'], ['work', null, 'OTHER_BEHAVIOUR'],
    ]);
  });

  test('a lesson row', () => {
    expect(refusals(move([...ok, save(3, END, evaluation(UP_TO.none), { policyKind: 'athlete_lesson' })]))).toEqual([['save', id(103), 'NOT_A_PATTERN_SAVE']]);
  });

  test.each<[string, Partial<StoredPatternSave>]>([
    ['a count in its evaluation', { evaluation: { ...evaluation(UP_TO.none), sessions: 4 } }],
    ['a report id in a list it did not admit', { evaluation: evaluation(UP_TO.none, { unverifiedObservationIds: [id(9)] }) }],
    ['a stored tier above the highest its standings meet', { tier: 'pattern' }],
    ['no stored tier though a tier is met', { tier: null, evaluation: evaluation(UP_TO.emerging) }],
    ['a tier word the ladder does not use', { tier: 'strong' as PatternTier }],
    ['a cutoff with no zone', { evidenceCutoff: '2026-05-04T03:59:59.999' }],
    ['a save date that is a day', { createdAt: '2026-05-04' }],
    ['a sequence of 0', { ladderSequence: '0' }],
    ['a sequence with a leading zero', { ladderSequence: '07' }],
    ['a calibration bar with no version', { calibrationPolicyVersion: null }],
    ['a calibration bar version of 0', { calibrationPolicyVersion: 0 }],
    ['a calibration version with no bar', { calibrationPolicyId: null }],
    ['a bar version that is not a whole number', { policyVersion: 1.5 }],
    ['an admitted id that is not text', { admittedObservationIds: [id(1), 7 as unknown as string] }],
    ['no snapshot id', { snapshotId: '' }],
    ['a tier with no calibration bar (tier_evidence_check)', { calibrationPolicyId: null, calibrationPolicyVersion: null, evaluation: evaluation(UP_TO.emerging), tier: 'emerging' }],
    ['a tier with no admitted report (tier_evidence_check)', { admittedObservationIds: [], evaluation: evaluation(UP_TO.emerging), tier: 'emerging' }],
    ['an engine version with a space (record_check)', { algorithmVersion: 'tiers@4 +abc' }],
    ['an engine version that is not text (D-02)', { algorithmVersion: 7 as unknown as string }],
    ['a tier met with a shortfall', { evaluation: { ...evaluation(UP_TO.none), standings: { ...evaluation(UP_TO.none).standings, emerging: { met: true, shortfalls: ['lapsed'] } } }, tier: 'emerging' }],
    ['a tier not met with no shortfall and nothing withheld or held', { evaluation: { ...evaluation(UP_TO.pattern), standings: { ...evaluation(UP_TO.pattern).standings, pattern: { met: false, shortfalls: [] } } }, tier: 'emerging' }],
    ['a cutoff in Postgres\'s own text form (the loader writes ISO text)', { evidenceCutoff: '2026-05-09 03:59:59.999999+00' }],
    ['a save date as a Date object', { createdAt: new Date('2026-05-09T07:00:00Z') as unknown as string }],
  ])('a save that cannot be read: %s', (_label, extra) => {
    const [reason] = (refusals(move([ok[0], save(2, END, evaluation(UP_TO.none), extra)])) as unknown[][]).map((r) => r[2]);
    expect(reason).toBe('UNREADABLE_SAVE');
  });

  test('two rows with one id, or with one sequence', () => {
    expect(refusals(move([...ok, save(3, END, evaluation(UP_TO.none), { snapshotId: id(101) })]))).toEqual([['save', id(101), 'DUPLICATE_SAVE']]);
    expect(refusals(move([...ok, save(2, END, evaluation(UP_TO.none), { snapshotId: id(7) })]))).toEqual([['save', id(7), 'DUPLICATE_SAVE']]);
  });

  test('an unreadable direction or session day, listed with every other refusal', () => {
    expect(refusals(move([...ok, save(3, END, evaluation(UP_TO.none), { policyKind: 'athlete_lesson' })], {
      work: { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays: ['2026-05-04', '2026-02-30'] },
    }, 'up'))).toEqual([['behaviour', null, 'UNREADABLE_DIRECTION'], ['save', id(103), 'NOT_A_PATTERN_SAVE'], ['work', null, 'UNREADABLE_SESSION_DAY']]);
  });

  test('a session day with no review point is unreadable, not thrown', () => {
    for (const sessionDays of [['0001-01-01'], ['9999-12-31'], ['0001-01-01', '2026-05-04']]) {
      const result = move(ok, { work: { organizationId: ORG, athleteId: ATHLETE, behaviourKey: BEHAVIOUR, sessionDays } });
      expect(result.state === 'refused' && result.refusals.map((r) => r.reason)).toEqual(['UNREADABLE_SESSION_DAY']);
    }
  });

  test('a subject or asOf that cannot be read throws', () => {
    expect(() => move(ok, { asOf: '2026-05-20' })).toThrow(TypeError);
    expect(() => move(ok, { asOf: '2026-05-20T12:00:00' })).toThrow(TypeError);
    expect(() => move(ok, { athleteId: ' ' })).toThrow(TypeError);
  });
});

describe('the answer is the stored record, frozen, and the input is untouched', () => {
  test('frozen to the leaves; the caller\'s rows are as they were', () => {
    const rows = [save(1, START, evaluation(UP_TO.none, { unverifiedObservationIds: [id(3), id(1)] })), save(2, END, evaluation(UP_TO.pattern))];
    const copy = JSON.parse(JSON.stringify(rows));
    const result = stated(move(rows));
    expect(JSON.parse(JSON.stringify(rows))).toEqual(copy);
    expect(result.before.evaluation.unverifiedObservationIds).toEqual([id(1), id(3)]);
    for (const value of [result, result.before, result.before.evaluation, result.before.evaluation.standings.pattern,
      result.before.evaluation.standings.pattern.shortfalls, result.before.patternBar, result.changes, result.changes[0], result.difference]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  test('the reason and refusal lists are the ones the module names', () => {
    expect(TIER_MOVE_REASONS).toEqual([
      'NO_DIRECTION', 'NO_SESSION_DAYS', 'NO_STORED_TIER', 'NO_SAVE_BEFORE_WORK', 'START_NOT_SAVED', 'START_DISAGREES', 'NO_SAVE_SINCE_WORK',
    ]);
    expect(TIER_REFUSALS).toHaveLength(8);
  });
});

describe('who calls it', () => {
  test('no file under apps/web but the loader of its route and its two tests imports the module', () => {
    const webRoot = path.resolve(__dirname, '../../..');
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of fs.readdirSync(path.join(webRoot, folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!['node_modules', '.next', 'coverage'].includes(entry.name)) walk(relative);
        } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && /improvementRawFacts2['"]/.test(fs.readFileSync(path.join(webRoot, relative), 'utf8'))) {
          found.push(relative);
        }
      }
    };
    walk('');
    expect(found.sort()).toEqual([
      'src/server/pilot/improvementOtherRawFacts.ts', 'src/server/pilot/improvementRawFacts2.test.ts', 'src/server/pilot/improvementRawFacts2Golden.test.ts',
    ]);
  });
});
