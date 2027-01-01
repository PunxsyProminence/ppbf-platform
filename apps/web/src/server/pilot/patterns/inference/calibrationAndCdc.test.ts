/**
 * Coach-pair calibration (reliability.ts assessPairCalibration) and the
 * conservative dual-criterion with its baseline trend screen
 * (singleCase.ts conservativeDualCriterion), against hand-worked numbers.
 */

import { assessPairCalibration, pairKey } from './reliability';
import { binomialUpperTail, conservativeDualCriterion } from './singleCase';
import type { BehaviourObservation, ObservationPolarity } from '../types';

function coded(attempt: number, observer: string, polarity: ObservationPolarity): BehaviourObservation {
  return {
    observationId: `${observer}-${attempt}`,
    organizationId: 'org-1',
    athleteId: 'athlete-1',
    behaviourKey: 'drops_lead_hand_after_jab',
    sessionId: 'session-1',
    taskContextKey: 'task-mitts',
    taskConstraint: 'controlled',
    fatigueContext: 'unknown',
    observedAt: '2026-06-01T10:00:00.000Z',
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `r-${observer}-${attempt}` },
    observerAccountId: observer,
    interpretation: 'human_observed',
    polarity,
    attribution: { target: 'athlete', certainty: 'probable' },
    opportunityKey: `rep-${attempt}`,
  };
}

describe('coach-pair calibration', () => {
  // Ten attempts: both "present" 4, both "absent" 4, one split each way.
  // Agreement .8; each coach says present half the time, so chance .5 and
  // kappa .6 -- exactly the approved default bar.
  const plan: [ObservationPolarity, ObservationPolarity][] = [
    ...Array.from({ length: 4 }, () => ['occurrence', 'occurrence'] as [ObservationPolarity, ObservationPolarity]),
    ...Array.from({ length: 4 }, () => ['counterexample', 'counterexample'] as [ObservationPolarity, ObservationPolarity]),
    ['occurrence', 'counterexample'],
    ['counterexample', 'occurrence'],
  ];
  const readings = plan.flatMap(([a, b], index) => [coded(index, 'coach-a', a), coded(index, 'coach-b', b)]);

  test('agreement, Cohen kappa, and present/absent agreement for one pair', () => {
    const pair = assessPairCalibration(readings, { minimumAgreement: 0.8, minimumKappa: 0.6, minimumPairedJudgments: 10 })
      .get(pairKey('coach-b', 'coach-a'));
    expect(pair?.pairedJudgments).toBe(10);
    expect(pair?.observedAgreement).toBeCloseTo(0.8, 10);
    expect(pair?.kappa).toBeCloseTo(0.6, 10);
    expect(pair?.presentAgreement).toBeCloseTo(0.8, 10);
    expect(pair?.absentAgreement).toBeCloseTo(0.8, 10);
    expect(pair?.calibrated).toBe(true);
  });

  test('too few judgments, or a kappa chance cannot be separated from, is not calibrated', () => {
    const bar = { minimumAgreement: 0.8, minimumKappa: 0.6, minimumPairedJudgments: 30 };
    expect(assessPairCalibration(readings, bar).get(pairKey('coach-a', 'coach-b'))?.calibrated).toBe(false);
    const allPresent = [0, 1, 2].flatMap((index) => [coded(index, 'coach-a', 'occurrence'), coded(index, 'coach-b', 'occurrence')]);
    const degenerate = assessPairCalibration(allPresent, { ...bar, minimumPairedJudgments: 2 }).get(pairKey('coach-a', 'coach-b'));
    expect(degenerate?.kappa).toBeNull();
    expect(degenerate?.calibrated).toBe(false);
  });

  describe('pooled count, recent agreement (R4: a pair falls below)', () => {
    const bar = { minimumAgreement: 0.8, minimumKappa: 0.6, minimumPairedJudgments: 30 };
    const opposite = (polarity: ObservationPolarity): ObservationPolarity => (polarity === 'occurrence' ? 'counterexample' : 'occurrence');
    const judged = (index: number, a: ObservationPolarity, b: ObservationPolarity) => {
      const observedAt = new Date(Date.parse('2026-01-01T00:00:00.000Z') + index * 86_400_000).toISOString();
      return [{ ...coded(index, 'coach-a', a), observedAt }, { ...coded(index, 'coach-b', b), observedAt }];
    };
    // 90 agreed judgments, half present; and 30 that split on half of them.
    const agreed = (offset: number) => Array.from({ length: 90 }, (_, k) => {
      const polarity: ObservationPolarity = k % 2 ? 'occurrence' : 'counterexample';
      return judged(offset + k, polarity, polarity);
    }).flat();
    const drifted = (offset: number) => Array.from({ length: 30 }, (_, k) => {
      const polarity: ObservationPolarity = k % 2 ? 'occurrence' : 'counterexample';
      return judged(offset + k, polarity, k < 15 ? polarity : opposite(polarity));
    }).flat();

    test('a long good record does not cover a pair that has drifted apart lately', () => {
      const pair = assessPairCalibration([...agreed(0), ...drifted(90)], bar).get(pairKey('coach-a', 'coach-b'));
      // Pooled, they would pass: 105 of 120, kappa .75.
      expect(pair?.pairedJudgments).toBe(120);
      expect(pair?.observedAgreement).toBeCloseTo(0.875, 10);
      expect(pair?.kappa).toBeCloseTo(0.75, 10);
      // Their latest 30: half.
      expect(pair?.recent.pairedJudgments).toBe(30);
      expect(pair?.recent.observedAgreement).toBeCloseTo(0.5, 10);
      expect(pair?.calibrated).toBe(false);
    });

    test('a pair that agrees again over its latest judgments is calibrated again, whatever the input order', () => {
      const readings = [...drifted(0), ...agreed(30)];
      for (const order of [readings, [...readings].reverse()]) {
        const pair = assessPairCalibration(order, bar).get(pairKey('coach-a', 'coach-b'));
        expect(pair?.recent.observedAgreement).toBe(1);
        expect(pair?.calibrated).toBe(true);
      }
    });
  });

  describe('full agreement: kappa has no value, so the pair keeps its last standing (SIA-20)', () => {
    const bar = { minimumAgreement: 0.8, minimumKappa: 0.6, minimumPairedJudgments: 30 };
    // One letter per judgment, oldest first: P and A are both coaches on
    // "present" and on "absent", S is a split.
    const readingsOf = (record: string) => [...record].flatMap((letter, index) => {
      const observedAt = new Date(Date.parse('2026-01-01T00:00:00.000Z') + index * 86_400_000).toISOString();
      const first: ObservationPolarity = letter === 'A' ? 'counterexample' : 'occurrence';
      const second: ObservationPolarity = letter === 'P' ? 'occurrence' : 'counterexample';
      return [{ ...coded(index, 'coach-a', first), observedAt }, { ...coded(index, 'coach-b', second), observedAt }];
    });
    const pairOf = (record: string) => assessPairCalibration(readingsOf(record), bar).get(pairKey('coach-a', 'coach-b'));

    test('agreeing fully after a window with a value, the pair keeps that standing', () => {
      // The one agreed "absent" is the oldest of 30, then drops out of the latest 30.
      expect(pairOf(`A${'P'.repeat(29)}`)?.calibrated).toBe(true);
      for (const more of [1, 30, 100]) {
        const pair = pairOf(`A${'P'.repeat(29 + more)}`);
        expect(pair?.recent.observedAgreement).toBe(1);
        expect(pair?.recent.kappa).toBeNull();
        expect(pair?.calibrated).toBe(true);
      }
    });

    test('agreeing fully with no window that ever had a value, the pair stays uncalibrated', () => {
      for (const length of [30, 31, 100]) {
        for (const answer of ['P', 'A']) {
          const pair = pairOf(answer.repeat(length));
          expect(pair?.recent.kappa).toBeNull();
          expect(pair?.calibrated).toBe(false);
        }
      }
    });

    test('a pair whose agreement falls loses its standing as before, also after the rule applied', () => {
      const kept = `A${'P'.repeat(59)}`;
      expect(pairOf(kept)?.calibrated).toBe(true);
      // Seven splits in the latest 30: agreement 23 of 30, below 0.8.
      const fallen = pairOf(`${kept}${'S'.repeat(7)}`);
      expect(fallen?.recent.observedAgreement).toBeCloseTo(23 / 30, 10);
      expect(fallen?.calibrated).toBe(false);
      // One split among 29 agreed "present": agreement passes, kappa is 0.
      const split = pairOf(`${kept}S`);
      expect(split?.recent.kappa).toBeCloseTo(0, 10);
      expect(split?.calibrated).toBe(false);
    });

    test('a last window with a value that was below the bar is kept too, though the whole record passes', () => {
      // 20 agreed "present", 20 agreed "absent", one split, then 30 agreed.
      const pair = pairOf(`${'P'.repeat(20)}${'A'.repeat(20)}S${'P'.repeat(30)}`);
      expect(pair?.kappa).toBeGreaterThan(0.9);
      expect(pair?.recent.kappa).toBeNull();
      // The most recent window with a value holds that split: kappa 0.
      expect(pair?.calibrated).toBe(false);
    });

    // Known limit, kept as built (Overwatch on PR #3064, comment 8071266733;
    // follow-up SIA-20b): the bar's measure under one-sided answers.
    test('one split, then full agreement, stays uncalibrated however long it runs', () => {
      // A good record: calibrated before the split.
      const good = `${'PA'.repeat(30)}${'P'.repeat(10)}`;
      expect(pairOf(good)?.calibrated).toBe(true);
      for (const after of [30, 31, 300]) {
        const pair = pairOf(`${good}S${'P'.repeat(after)}`);
        expect(pair?.recent.kappa).toBeNull();
        expect(pair?.calibrated).toBe(false);
      }
      // One agreed answer of the other kind gives the latest 30 a kappa again.
      expect(pairOf(`${good}S${'P'.repeat(300)}A`)?.calibrated).toBe(true);
    });

    test('the last window with a value decides, not the whole record', () => {
      // Splits on half of the first 30, so the whole record is below both bars.
      // The pair then agrees, and its last window with a value is one agreed
      // "absent" among 29 agreed "present".
      const pair = pairOf(`${'PS'.repeat(15)}A${'P'.repeat(31)}`);
      expect(pair?.observedAgreement).toBeLessThan(0.8);
      expect(pair?.kappa).toBeLessThan(0.6);
      expect(pair?.calibrated).toBe(true);
    });

    test('the windows are taken in time order, whatever order the readings came in', () => {
      // The oldest judgment's two readings arrive almost last.
      const late = (record: string) => {
        const readings = readingsOf(record);
        const shuffled = [...readings.slice(2, -2), ...readings.slice(0, 2), ...readings.slice(-2)];
        return assessPairCalibration(shuffled, bar).get(pairKey('coach-a', 'coach-b'));
      };
      expect(late(`SA${'P'.repeat(40)}`)?.calibrated).toBe(true);
      expect(late(`AS${'P'.repeat(40)}`)?.calibrated).toBe(false);
    });

    test('keeping a standing does not excuse too few judgments', () => {
      expect(pairOf(`A${'P'.repeat(28)}`)?.calibrated).toBe(false);
    });
  });

  test('readings with no attempt key, or from a model, never pair', () => {
    const unkeyed = readings.map((reading) => ({ ...reading, opportunityKey: null }));
    expect(assessPairCalibration(unkeyed, { minimumAgreement: 0, minimumKappa: 0, minimumPairedJudgments: 1 }).size).toBe(0);
    const model = readings.map((reading) => (reading.observerAccountId === 'coach-b'
      ? { ...reading, interpretation: 'ai_proposed' as const } : reading));
    expect(assessPairCalibration(model, { minimumAgreement: 0, minimumKappa: 0, minimumPairedJudgments: 1 }).size).toBe(0);
  });
});

describe('conservative dual-criterion', () => {
  const rule = {
    baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85,
  };

  test('the binomial tail is exact', () => {
    expect(binomialUpperTail(5, 5)).toBeCloseTo(1 / 32, 12);
    expect(binomialUpperTail(4, 5)).toBeCloseTo(6 / 32, 12);
    expect(binomialUpperTail(0, 5)).toBe(1);
  });

  test('a fault that fell away after the lesson, at once and every time: an effect', () => {
    const result = conservativeDualCriterion([5, 6, 5, 6, 5], [2, 1, 2, 1, 2], 'decrease', rule);
    expect(result.verdict).toBe('effect');
    expect(result.pointsBeyondBothLines).toBe(5);
    expect(result.pValue).toBeCloseTo(1 / 32, 12);
    expect(result.immediacy).toBe(true);
  });

  test('no change is no effect; four of five is not enough for five points', () => {
    expect(conservativeDualCriterion([5, 6, 5, 6, 5], [5, 6, 5, 6, 5], 'decrease', rule).verdict).toBe('no_effect');
    expect(conservativeDualCriterion([5, 6, 5, 6, 5], [2, 1, 2, 1, 6], 'decrease', rule).verdict).toBe('no_effect');
  });

  test('an athlete already improving before the lesson gives it no credit', () => {
    const result = conservativeDualCriterion([9, 8, 3, 2, 1], [1, 1, 1, 1, 1], 'decrease', rule);
    expect(result.verdict).toBe('baseline_already_improving');
    expect(result.baselineTrendNap).toBe(1);
  });

  test('too few points on either side is too few', () => {
    expect(conservativeDualCriterion([5, 6, 5], [1, 1, 1, 1, 1], 'decrease', rule).verdict).toBe('too_few_points');
    expect(conservativeDualCriterion([5, 6, 5, 6, 5], [1, 1, 1], 'decrease', rule).verdict).toBe('too_few_points');
  });

  describe('a point on a line is not beyond it, whichever way the last bit was rounded (ALGO-ENGINE-TIE)', () => {
    const of = (faults: readonly number[], chances = 6) => faults.map((count) => count / chances);
    const flat = (rate: number, classes = 10) => Array<number>(classes).fill(rate);

    // Ten times 4/6 has a mean one bit above 4/6, and ten times 3/5 one bit below 3/5. The mean of ten times 3/6 is exact.
    test.each([['4/6', 4 / 6], ['3/5', 3 / 5], ['3/6', 3 / 6]])('a flat baseline at %s, then the same rate: no point, in either direction', (_name, rate) => {
      for (const direction of ['decrease', 'increase'] as const) {
        const result = conservativeDualCriterion(flat(rate), flat(rate, 5), direction, rule);
        expect(result).toMatchObject({ verdict: 'no_effect', pointsBeyondBothLines: 0, pValue: 1, immediacy: false });
      }
    });

    test('one better class after a flat baseline, then the same rate again, is one point and not five', () => {
      expect(conservativeDualCriterion(flat(4 / 6), of([3, 4, 4, 4, 4]), 'decrease', rule)).toMatchObject({ verdict: 'no_effect', pointsBeyondBothLines: 1, immediacy: true });
    });

    test('three classes with as many faults as the three before are no jump, however the faults are spread over them', () => {
      // 0, 1 and 6 of six average one bit more than 0, 3 and 4 of six.
      const { immediacy } = conservativeDualCriterion([...flat(3 / 6, 5), ...of([0, 1, 6])], of([0, 3, 4, 0, 0]), 'decrease', rule);
      expect(immediacy).toBe(false);
    });

    test('a small real difference still counts', () => {
      // 19 of 30 against 20 of 30, and a rate a millionth lower.
      for (const rate of [19 / 30, 4 / 6 - 1e-6]) {
        expect(conservativeDualCriterion(flat(4 / 6), flat(rate, 5), 'decrease', rule)).toMatchObject({ verdict: 'effect', pointsBeyondBothLines: 5, immediacy: true });
        expect(conservativeDualCriterion(flat(rate), flat(4 / 6, 5), 'increase', rule)).toMatchObject({ verdict: 'effect', pointsBeyondBothLines: 5, immediacy: true });
      }
    });
  });
});
