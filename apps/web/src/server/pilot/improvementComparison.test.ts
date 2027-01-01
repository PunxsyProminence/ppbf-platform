/**
 * Unit checks for the comparison (SHADOW item 21, slice 2b): the arithmetic of each arm against figures worked by hand,
 * that a bad value or arm throws, two seeded random-input checks that what is not known never names an option (App
 * Overwatch, #3191 comment 8228030633), and that nothing in the app calls the module yet (slice 2 is not wired).
 * The golden suite (improvementComparisonGolden.test.ts) holds the cases the Python copy must match.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  assertComparisonSetup,
  compareOptions as compareKind,
  optionKey,
  tMultiple,
  type ComparisonArms,
  type ComparisonValues,
} from './improvementComparison';
import { buildEpisodes, type EpisodeExecution, type EpisodesResult, type RecordedOption } from './improvementEpisodes';
import type { DualCriterionRule, SingleCaseDesignPolicy } from './patterns/inference/singleCase';

// Ruling C as it is, except on a baseline a test names: there it abstains, so a test can make ruling C abstain on one
// piece of work and keep every number the same. Nothing else in this file names one.
const mockAbstainOn = new WeakSet<readonly number[]>();
jest.mock('./patterns/inference/singleCase', () => {
  const actual = jest.requireActual<typeof import('./patterns/inference/singleCase')>('./patterns/inference/singleCase');
  return {
    ...actual,
    assessRulingC: (...args: Parameters<typeof actual.assessRulingC>) => {
      const got = actual.assessRulingC(...args);
      return mockAbstainOn.has(args[0].baseline) ? { ...got, verdict: 'insufficient_evidence' } : got;
    },
  };
});

const POLICY: SingleCaseDesignPolicy = {
  policyVersion: 'unit-fixture', ratifiedByAccountId: 'fixture-account', ratifiedAt: '2026-01-01T00:00:00Z',
  minimumBaselineObservations: 5, minimumTreatmentObservations: 5, minimumNonoverlap: 0.8, maximumBaselineTrend: 0.5, significanceLevel: 0.05,
};
const RULE: DualCriterionRule = { baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.75 };
const VALUES: ComparisonValues = {
  confidence: 0.9, allowance: 1, minEpisodesPerOption: 1, bandEdges: { sessions: [], days: [], startingLevel: [] },
  smallestChange: null, episodeBar: { singleCasePolicy: POLICY, dualCriterionRule: RULE },
};
const ARMS: ComparisonArms = { order: 'difference', pull: null, range: 'simple' };
/** Every piece of work's setting standing shown elsewhere. */
const shownElsewhere = (result: EpisodesResult) => Object.fromEntries(result.episodes.map((e) => [e.executionId, { standing: 'shown_elsewhere' as const }]));
/** Orders drills, every piece of work shown elsewhere: every fixture option is a drill, except the workout W where a test says so. */
const compareOptions = (result: EpisodesResult, standings: Parameters<typeof compareKind>[1], values: ComparisonValues, arms: ComparisonArms) => (
  compareKind(result, standings, shownElsewhere(result), values, arms, 'drill'));

const option = (lineage: string): RecordedOption => ({ kind: 'drill', lineage, version: 1, demandLevel: 'A' });
const [A, B] = [option('drill-a'), option('drill-b')];
const [KA, KB] = [A, B].map(optionKey);
const W: RecordedOption = { kind: 'workout', lineage: 'workout-w', version: 1, demandLevel: 'A' };
const CLEAR = { limit: 'clear' } as const;
const STANDINGS = { [KA]: CLEAR, [KB]: CLEAR, [optionKey(W)]: CLEAR };
const D = (n: number): string => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

interface Work { readonly option: RecordedOption; readonly before: readonly number[]; readonly after: readonly number[]; readonly sessions?: number }

/** Each piece of work in its own 40-day block: sessions on consecutive days from day 6, five readings either side. */
function episodes(works: readonly Work[], better: 'increase' | 'decrease' = 'increase'): EpisodesResult {
  const readings: { day: string; value: number; observers: null }[] = [];
  const executions: EpisodeExecution[] = [];
  works.forEach((work, i) => {
    const start = i * 40;
    const n = work.sessions ?? 1;
    work.before.forEach((value, k) => readings.push({ day: D(start + 1 + k), value, observers: null }));
    work.after.forEach((value, k) => readings.push({ day: D(start + 6 + n + k), value, observers: null }));
    executions.push({
      id: `w${i + 1}`, adherence: 'delivered_as_planned', startDay: null, option: work.option, recordedDay: D(start),
      acceptance: { option: work.option, day: D(start) }, sessionDays: Array.from({ length: n }, (_, s) => D(start + 6 + s)), confounded: false,
    });
  });
  const result = buildEpisodes({ target: { kind: 'energy', better, chosenDay: D(0), askDays: works.map((_, i) => D(i * 40)), trigger: null }, readings, executions, splitSessions: [], allDisputedSessions: [] },
    { rule2: { version: 'strict' }, afterWithinDays: null });
  expect(result.episodes.map((e) => e.usable)).toEqual(works.map(() => true));
  return result;
}

// Within-five sums of squares: [2,3,2,3,2] and [4,5,4,5,4] give 1.2 each, [3,3,3,3,3] gives 0.
const LOW = [2, 3, 2, 3, 2];
const HIGH = [4, 5, 4, 5, 4];
const option0 = (c: ReturnType<typeof compareOptions>, key: string) => c.bands[0].options.find((o) => o.option === key)!;

describe('the spread and the simple range', () => {
  const c = compareOptions(episodes([{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }]), STANDINGS, VALUES, ARMS);

  it('pools every usable episode\'s two groups of five, four degrees of freedom each', () => {
    expect(c.spread!.df).toBe(16);
    expect(c.spread!.variance).toBeCloseTo(4.8 / 16, 12);
  });

  it('an average over m episodes has variance spread² x allowance x (1/5 + 1/5) / m', () => {
    expect(option0(c, KA).order).toEqual({ value: expect.closeTo(2, 12), variance: expect.closeTo(0.3 * 0.4, 12), df: 16 });
    const doubled = compareOptions(episodes([{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }]), STANDINGS, { ...VALUES, allowance: 2 }, ARMS);
    expect(option0(doubled, KA).order!.variance).toBeCloseTo(0.3 * 0.4 * 2, 12);
  });

  it('the range is the value plus or minus t(df) times the standard error', () => {
    const half = tMultiple(16, 0.9) * Math.sqrt(0.12);
    expect(option0(c, KA).low).toBeCloseTo(2 - half, 12);
    expect(option0(c, KA).high).toBeCloseTo(2 + half, 12);
  });

  it('takes the spread over every kind, though only the kind ordered is rated', () => {
    const c = compareOptions(episodes([{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }, { option: W, before: LOW, after: HIGH }]),
      STANDINGS, VALUES, ARMS);
    expect([c.spread!.df, c.spread!.variance]).toEqual([24, expect.closeTo(7.2 / 24, 12)]);
    expect([c.bands[0].options.map((o) => o.option), c.episodes.map((e) => e.executionId), c.named]).toEqual([[KA, KB].sort(), ['w1', 'w2'], KA]);
  });

  it('a target that should fall counts a fall as the better side', () => {
    const down = compareOptions(episodes([{ option: A, before: HIGH, after: LOW }, { option: B, before: LOW, after: LOW }], 'decrease'), STANDINGS, VALUES, ARMS);
    expect([option0(down, KA).change, option0(down, KA).answer, down.named]).toEqual([expect.closeTo(2, 12), 'after_better', KA]);
  });
});

describe('the order arms change the difference test only', () => {
  // A: change 2.0 over ten sessions; B: change 0.6 in one. Spread: 1.2 + 1.2 + 1.2 + 0 over 16 = 0.225.
  const works = [{ option: A, before: LOW, after: HIGH, sessions: 10 }, { option: B, before: LOW, after: [3, 3, 3, 3, 3] }];

  it('(d) per session: change / n, with variance spread² x allowance x (1/5 + 1/5) x sum(1/n²) / m²', () => {
    const c = compareOptions(episodes(works), STANDINGS, VALUES, { ...ARMS, order: 'per_session' });
    expect(option0(c, KA).order).toEqual({ value: expect.closeTo(0.2, 12), variance: expect.closeTo(0.225 * 0.4 * 0.01, 12), df: 16 });
    expect(option0(c, KB).order).toEqual({ value: expect.closeTo(0.6, 12), variance: expect.closeTo(0.225 * 0.4, 12), df: 16 });
    // The answer shown is the same as under (c).
    const plain = compareOptions(episodes(works), STANDINGS, VALUES, ARMS);
    expect(c.bands[0].options.map((o) => [o.answer, o.low, o.high])).toEqual(plain.bands[0].options.map((o) => [o.answer, o.low, o.high]));
  });

  it('(d) with more than one episode: sum(1/n²) over m², and the per-session values averaged', () => {
    const c = compareOptions(episodes([{ option: A, before: LOW, after: HIGH, sessions: 2 }, { option: A, before: LOW, after: HIGH, sessions: 4 }, { option: B, before: LOW, after: LOW }]),
      STANDINGS, VALUES, { ...ARMS, order: 'per_session' });
    expect(option0(c, KA).order).toEqual({
      value: expect.closeTo((1 + 0.5) / 2, 12), variance: expect.closeTo(c.spread!.variance * 0.4 * (1 / 4 + 1 / 16) / 4, 12), df: c.spread!.df,
    });
  });

  it('(d) with the wider range: the scatter of the changes round the fit, times sum(1/n²) over m², not the per-session values\' scatter', () => {
    // A: changes 2.6 over two sessions and 0 over four, per-session 1.3 and 0. The fit through zero is 5.2 / 20 = 0.26 a
    // session, 0.52 and 1.04; the residuals 2.08 and -1.04 give 5.408 on one degree, and B's two zeros add one: 2.704 on
    // two, times (1/4 + 1/16) / 4. Round A's average change, 1.3, it would be 3.38, so 1.69 on two; the per-session
    // values' scatter would give 0.845 / 2 / 2.
    const c = compareOptions(episodes([
      { option: A, before: LOW, after: [5, 5, 5, 5, 5], sessions: 2 }, { option: A, before: LOW, after: LOW, sessions: 4 },
      { option: B, before: LOW, after: LOW, sessions: 2 }, { option: B, before: LOW, after: LOW, sessions: 2 },
    ]), STANDINGS, VALUES, { order: 'per_session', pull: null, range: 'wider' });
    expect(option0(c, KA).order).toEqual({ value: expect.closeTo(0.65, 12), variance: expect.closeTo(2.704 * (1 / 4 + 1 / 16) / 4, 12), df: 2 });
  });

  it('(d) with the wider range: sessions are not scatter; the scatter is round each option\'s per-session fit (#3242 comment 8275103378)', () => {
    // Sessions 6, 12, 6, 12 for each. A up 1.0, 2.6, 1.0, 2.6: the fit through zero is 74.4 / 360 a session, 1.24 and
    // 2.48, and the residuals -0.24 and 0.12, twice, give 0.144. B up 0.2, 1.6, 0.2, 1.6: 40.8 / 360, 0.68 and 1.36,
    // and -0.48 and 0.24, twice, 0.576. So 0.72 over six degrees, 0.12, above the simple 0.225 x 0.4, times
    // sum(1/n²) = 10/144 over 4². A less B per session, 23/120 - 10/120, has a low above zero. Round each option's
    // average change the scatter was 4.52 over six, 0.753, which counts the sessions as scatter, and the low was -0.049.
    const works: Work[] = [
      ...[6, 12, 6, 12].map((sessions) => ({ option: A, before: LOW, after: sessions === 6 ? [3, 4, 3, 4, 3] : [5, 5, 5, 5, 5], sessions })),
      ...[6, 12, 6, 12].map((sessions) => ({ option: B, before: LOW, after: sessions === 6 ? [3, 2, 3, 2, 3] : [4, 4, 4, 4, 4], sessions })),
    ];
    const [c, d] = (['difference', 'per_session'] as const).map((order) => compareOptions(episodes(works), STANDINGS, VALUES, { order, pull: null, range: 'wider' }));
    expect(d.spread!.variance).toBeCloseTo(14.4 / 64, 12);
    expect(option0(d, KA).order).toEqual({ value: expect.closeTo(23 / 120, 12), variance: expect.closeTo(0.12 * (10 / 144) / 16, 12), df: 6 });
    expect(option0(d, KB).order).toEqual({ value: expect.closeTo(10 / 120, 12), variance: expect.closeTo(0.12 * (10 / 144) / 16, 12), df: 6 });
    const ab = d.bands[0].differences.find((x) => x.option === KA && x.against === KB)!;
    expect([ab.value, ab.low, ab.df]).toEqual([expect.closeTo(13 / 120, 12), expect.closeTo(13 / 120 - tMultiple(6, 0.9) * Math.sqrt(2 * 0.12 * (10 / 144) / 16), 12), 6]);
    expect(ab.low).toBeGreaterThan(0);
    // (c) compares the average changes, 1.8 and 0.9, round their averages: 0.753 over 4 each, and its low is below zero.
    const cab = c.bands[0].differences.find((x) => x.option === KA && x.against === KB)!;
    expect(cab.low).toBeCloseTo(0.9 - tMultiple(6, 0.9) * Math.sqrt(2 * (4.52 / 6) / 4), 12);
    expect([d.named, c.named, c.abstain]).toEqual([KA, null, 'NO_CLEAR_DIFFERENCE']);
  });

  it('(d) with the wider range: long work does not narrow short work\'s range (LOW 3 of #3191 comment 8228029625)', () => {
    // Edge at 5. One session each: A up 2.6 and 1.2, B up 0 and 0.8. Twelve each: C up 1.4, 0, 1.4 and 0. The scatter of
    // the changes, 0.98 + 0.32 + 1.96 over five degrees, is 0.652; over m = 2 it is above the simple 0.2625 x 0.4 / 2.
    // A less B, 1.5, plus or minus t(5) x sqrt(0.652), does not clear zero. The per-session values' scatter took C's at
    // 1/144 of the size, 1.314 over five degrees, 0.263, and named A with a low of 0.467.
    const C = option('drill-c');
    const works: Work[] = [
      { option: A, before: LOW, after: [5, 5, 5, 5, 5] }, { option: A, before: LOW, after: [3, 4, 3, 4, 4] },
      { option: B, before: LOW, after: LOW }, { option: B, before: LOW, after: [3, 3, 3, 4, 3] },
      ...[1.4, 0, 1.4, 0].map((up) => ({ option: C, before: LOW, after: up === 0 ? LOW : [4, 4, 3, 4, 4], sessions: 12 })),
    ];
    const edged = { ...VALUES, bandEdges: { sessions: [5], days: [], startingLevel: [] } };
    const standings = { ...STANDINGS, [optionKey(C)]: CLEAR };
    const [c, d] = (['difference', 'per_session'] as const).map((order) => compareOptions(episodes(works), standings, edged, { order, pull: null, range: 'wider' }));
    expect(d.bands[0].differences).toEqual(c.bands[0].differences);
    expect([d.named, d.abstain, c.named, c.abstain]).toEqual([null, 'NO_CLEAR_DIFFERENCE', null, 'NO_CLEAR_DIFFERENCE']);
    const ab = d.bands[0].differences.find((x) => x.option === KA && x.against === KB)!;
    expect([ab.value, ab.low, ab.df]).toEqual([expect.closeTo(1.5, 12), expect.closeTo(1.5 - tMultiple(5, 0.9) * Math.sqrt(0.652), 12), 5]);
    // In C's band of twelve-session pieces the same scatter is taken times 4/144 over 4².
    expect(d.bands[1].options[0].order).toEqual({ value: expect.closeTo(0.7 / 12, 12), variance: expect.closeTo(0.652 * (4 / 144) / 16, 12), df: 5 });
  });

  it('(e) pulled: m x average / (m + K0), error scaled by m / (m + K0)', () => {
    const many = [{ option: A, before: LOW, after: HIGH }, ...Array.from({ length: 4 }, () => ({ option: B, before: LOW, after: [3, 4, 3, 4, 3] }))];
    const c = compareOptions(episodes(many), STANDINGS, VALUES, { ...ARMS, order: 'pulled', pull: 2 });
    const plain = compareOptions(episodes(many), STANDINGS, VALUES, ARMS);
    const [a, b] = [option0(c, KA).order!, option0(c, KB).order!];
    const [pa, pb] = [option0(plain, KA).order!, option0(plain, KB).order!];
    expect([a.value, b.value]).toEqual([expect.closeTo(2 / 3, 12), expect.closeTo(2 / 3, 12)]);
    expect(a.variance).toBeCloseTo(pa.variance / 9, 12);
    expect(b.variance).toBeCloseTo(pb.variance * 4 / 9, 12);
    expect([a.df, b.df]).toEqual([pa.df, pb.df]);
    expect(c.bands[0].options.map((o) => o.answer)).toEqual(plain.bands[0].options.map((o) => o.answer));
  });
});

describe('the wider range', () => {
  // A twice, changes 2.6 and 0: scatter 3.38 on one degree of freedom; B twice at 0 adds a degree and nothing else.
  const scatter = episodes([
    { option: A, before: LOW, after: [5, 5, 5, 5, 5] }, { option: A, before: LOW, after: LOW },
    { option: B, before: LOW, after: LOW }, { option: B, before: LOW, after: LOW },
  ]);

  it('uses the scatter between episodes, over m, with its own degrees of freedom, when it is the larger', () => {
    const c = compareOptions(scatter, STANDINGS, VALUES, { ...ARMS, range: 'wider' });
    expect(option0(c, KA).order).toEqual({ value: expect.closeTo(1.3, 12), variance: expect.closeTo(3.38 / 2 / 2, 12), df: 2 });
  });

  it('gives an episode its own range from the scatter between episodes whole, m of 1, when that is the larger', () => {
    // Between: (3.38 + 0) / 2 = 1.69 on two degrees. Simple: spread 8.4 / 32 x 0.4 = 0.105, the smaller.
    const w1 = compareOptions(scatter, STANDINGS, VALUES, { ...ARMS, range: 'wider' }).episodes.find((e) => e.executionId === 'w1')!;
    const half = tMultiple(2, 0.9) * 1.3;
    expect([w1.low, w1.high]).toEqual([expect.closeTo(2.6 - half, 12), expect.closeTo(2.6 + half, 12)]);
    const simple = compareOptions(scatter, STANDINGS, VALUES, ARMS).episodes.find((e) => e.executionId === 'w1')!;
    const simpleHalf = tMultiple(32, 0.9) * Math.sqrt(0.2625 * 0.4);
    expect([simple.low, simple.high]).toEqual([expect.closeTo(2.6 - simpleHalf, 12), expect.closeTo(2.6 + simpleHalf, 12)]);
  });

  it('gives an option the same shown range under every order arm, the scatter of changes under (d) too', () => {
    const twoSessions = episodes([
      { option: A, before: LOW, after: [5, 5, 5, 5, 5], sessions: 2 }, { option: A, before: LOW, after: LOW, sessions: 2 },
      { option: B, before: LOW, after: LOW, sessions: 2 }, { option: B, before: LOW, after: LOW, sessions: 2 },
    ]);
    const shown = (arms: ComparisonArms) => compareOptions(twoSessions, STANDINGS, VALUES, arms).bands[0].options.map((o) => [o.answer, o.low, o.high]);
    const wider = { ...ARMS, range: 'wider' } as const;
    expect(shown({ ...wider, order: 'per_session' })).toEqual(shown(wider));
    expect(shown({ ...wider, order: 'pulled', pull: 2 })).toEqual(shown(wider));
  });

  it('gives an episode its range from the scatter of changes under every order arm', () => {
    const twoSessions = episodes([
      { option: A, before: LOW, after: [5, 5, 5, 5, 5], sessions: 2 }, { option: A, before: LOW, after: LOW, sessions: 2 },
      { option: B, before: LOW, after: LOW, sessions: 2 }, { option: B, before: LOW, after: LOW, sessions: 2 },
    ]);
    const wider = { ...ARMS, range: 'wider' } as const;
    const plain = compareOptions(twoSessions, STANDINGS, VALUES, wider).episodes;
    expect(compareOptions(twoSessions, STANDINGS, VALUES, { ...wider, order: 'per_session' }).episodes).toEqual(plain);
    expect(compareOptions(twoSessions, STANDINGS, VALUES, { ...wider, order: 'pulled', pull: 2 }).episodes).toEqual(plain);
  });

  it('pools the scatter over every kind, so a workout\'s repeats add their degrees of freedom to a drill\'s', () => {
    // A twice (2.6 and 0, 3.38 on one degree), W twice at 0 (one degree), B once: 1.69 on two degrees, over m = 2.
    const c = compareOptions(episodes([
      { option: A, before: LOW, after: [5, 5, 5, 5, 5] }, { option: A, before: LOW, after: LOW },
      { option: W, before: LOW, after: LOW }, { option: W, before: LOW, after: LOW }, { option: B, before: LOW, after: LOW },
    ]), STANDINGS, VALUES, { ...ARMS, range: 'wider' });
    expect(option0(c, KA).order).toEqual({ value: expect.closeTo(1.3, 12), variance: expect.closeTo(0.845, 12), df: 2 });
    // Under (d), one session each: sum(1/n²) over m² is 1/m, so the same figure, pooled over the workout too.
    const d = compareOptions(episodes([
      { option: A, before: LOW, after: [5, 5, 5, 5, 5] }, { option: A, before: LOW, after: LOW },
      { option: W, before: LOW, after: LOW }, { option: W, before: LOW, after: LOW }, { option: B, before: LOW, after: LOW },
    ]), STANDINGS, VALUES, { ...ARMS, range: 'wider', order: 'per_session' });
    expect(option0(d, KA).order).toEqual({ value: expect.closeTo(1.3, 12), variance: expect.closeTo(0.845, 12), df: 2 });
  });

  it('does not scale the scatter by the allowance, and sets it against the simple figure with the allowance in it', () => {
    const doubled = { ...VALUES, allowance: 2 };
    expect(option0(compareOptions(scatter, STANDINGS, doubled, { ...ARMS, range: 'wider' }), KA).order)
      .toEqual({ value: expect.closeTo(1.3, 12), variance: expect.closeTo(0.845, 12), df: 2 });
    // A at 2.0 and 1.2: scatter 0.32 / 2 = 0.16 on two degrees, 0.08 over m = 2, under the simple 0.3 x 2 x 0.4 / 2 = 0.12.
    const close = episodes([
      { option: A, before: LOW, after: HIGH }, { option: A, before: LOW, after: [3, 4, 3, 4, 4] },
      { option: B, before: LOW, after: LOW }, { option: B, before: LOW, after: LOW },
    ]);
    expect(option0(compareOptions(close, STANDINGS, doubled, { ...ARMS, range: 'wider' }), KA).order)
      .toEqual({ value: expect.closeTo(1.6, 12), variance: expect.closeTo(0.12, 12), df: 32 });
  });

  it('at a tie with the simple figure uses the scatter, the wider range, whatever order the episodes come in', () => {
    // Spread 10.8 / 24 = 0.45. B's scatter 0.18 / 2 = 0.09 equals 0.45 x 0.4 / 2; A's 0.18 equals 0.45 x 0.4. Both take
    // the scatter's one degree: A's 2.2 less B's 0.3, plus or minus 6.31 x 0.52, does not clear zero.
    const a = { option: A, before: [2, 3, 2, 3, 3], after: [5, 5, 4, 5, 5], sessions: 2 };
    const b1 = { option: B, before: [2, 3, 1, 3, 2], after: [3, 1, 2, 3, 2], sessions: 2 };
    const b2 = { option: B, before: [2, 4, 3, 3, 3], after: [4, 3, 4, 3, 4], sessions: 2 };
    const wider = { ...ARMS, range: 'wider' } as const;
    for (const works of [[b1, a, b2], [a, b2, b1], [b2, b1, a]]) {
      const c = compareOptions(episodes(works), STANDINGS, VALUES, wider);
      expect([c.named, c.abstain, option0(c, KA).order!.df, option0(c, KB).order!.df]).toEqual([null, 'NO_CLEAR_DIFFERENCE', 1, 1]);
    }
  });

  it('uses the scatter only within a hair of the simple figure, and sets it aside just below', () => {
    // Spread 8 / 32 = 0.25. A at 1.6 and 0.4, B at 0 twice: scatter 0.72 / 2 = 0.36 on two degrees, 0.18 over m = 2.
    // The simple figure is 0.25 x allowance x 0.4 / 2, which is 0.18 at an allowance of 3.6.
    const near = episodes([
      { option: A, before: LOW, after: [4, 4, 4, 4, 4] }, { option: A, before: LOW, after: [3, 2, 3, 3, 3] },
      { option: B, before: LOW, after: LOW }, { option: B, before: LOW, after: LOW },
    ]);
    const at = (allowance: number) => compareOptions(near, STANDINGS, { ...VALUES, allowance }, { ...ARMS, range: 'wider' });
    // At 3, the scatter is 1.2 times the simple 0.15: A's 1.0 less B's 0, plus or minus 2.92 x 0.6, does not clear zero.
    expect([at(3).named, at(3).abstain, option0(at(3), KA).order]).toEqual([null, 'NO_CLEAR_DIFFERENCE', { value: expect.closeTo(1, 12), variance: expect.closeTo(0.18, 12), df: 2 }]);
    expect(option0(at(3.6 / (1 + 1e-9)), KA).order!.df).toBe(2);
    expect(option0(at(3.6 * (1 + 1e-9)), KA).order).toEqual({ value: expect.closeTo(1, 12), variance: expect.closeTo(0.18 * (1 + 1e-9), 12), df: 32 });
    expect(option0(at(3.6 * (1 + 1e-11)), KA).order!.df).toBe(32);
  });

  it('keeps the simple figure when the scatter is the smaller', () => {
    const c = compareOptions(episodes([{ option: A, before: LOW, after: HIGH }, { option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }]),
      STANDINGS, VALUES, { ...ARMS, range: 'wider' });
    expect(option0(c, KA).order!.df).toBe(c.spread!.df);
  });

  it('with no option repeated is the simple range', () => {
    const works = [{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }];
    expect(compareOptions(episodes(works), STANDINGS, VALUES, { ...ARMS, range: 'wider' })).toEqual(compareOptions(episodes(works), STANDINGS, VALUES, ARMS));
  });
});

describe('a bad value or arm is a caller\'s bug and throws', () => {
  const bad: [string, Partial<ComparisonValues>, Partial<ComparisonArms>][] = [
    ['confidence 0', { confidence: 0 }, {}], ['confidence 1', { confidence: 1 }, {}], ['confidence NaN', { confidence: Number.NaN }, {}],
    ['confidence above 0.999', { confidence: 0.9991 }, {}], ['confidence 0.9999', { confidence: 0.9999 }, {}],
    ['allowance below 1', { allowance: 0.99 }, {}], ['allowance infinite', { allowance: Number.POSITIVE_INFINITY }, {}],
    ['least episodes 0', { minEpisodesPerOption: 0 }, {}], ['least episodes 1.5', { minEpisodesPerOption: 1.5 }, {}],
    ['edges not ascending', { bandEdges: { sessions: [3, 2], days: [], startingLevel: [] } }, {}],
    ['edges not numbers', { bandEdges: { sessions: [], days: [Number.NaN], startingLevel: [] } }, {}],
    ['smallest change 0', { smallestChange: 0 }, {}], ['smallest change infinite', { smallestChange: Number.POSITIVE_INFINITY }, {}],
    ['unknown order', {}, { order: 'average' as ComparisonArms['order'] }], ['unknown range', {}, { range: 'widest' as ComparisonArms['range'] }],
    ['pulled with no K0', {}, { order: 'pulled', pull: null }], ['pulled with K0 0', {}, { order: 'pulled', pull: 0 }],
    ['pulled with K0 NaN', {}, { order: 'pulled', pull: Number.NaN }], ['pulled with K0 infinite', {}, { order: 'pulled', pull: Number.POSITIVE_INFINITY }], ['K0 on per_session', {}, { order: 'per_session', pull: 1 }],
  ];
  it.each(bad)('%s', (_name, values, arms) => {
    expect(() => assertComparisonSetup({ ...VALUES, ...values }, { ...ARMS, ...arms })).toThrow(/^COMPARISON_SETUP_INVALID: /);
  });

  it('refuses a kind that is not given', () => {
    const two = episodes([{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }]);
    expect(() => compareKind(two, STANDINGS, shownElsewhere(two), VALUES, ARMS, '')).toThrow(/^COMPARISON_SETUP_INVALID: /);
    expect(() => compareKind(two, STANDINGS, shownElsewhere(two), VALUES, ARMS, '  ')).toThrow(/^COMPARISON_SETUP_INVALID: /);
    expect(() => compareKind(two, STANDINGS, shownElsewhere(two), VALUES, ARMS, undefined as unknown as string)).toThrow(/^COMPARISON_SETUP_INVALID: /);
  });

  it('checks the episode bar with ruling C\'s own guards', () => {
    expect(() => assertComparisonSetup({ ...VALUES, episodeBar: { singleCasePolicy: { ...POLICY, significanceLevel: 2 }, dualCriterionRule: RULE } }, ARMS)).toThrow();
  });

  it('takes a confidence of 0.999, where the t multiple is within 1e-7 of the exact figure', () => {
    expect(() => assertComparisonSetup({ ...VALUES, confidence: 0.999 }, ARMS)).not.toThrow();
    // One degree of freedom: t = cot(pi (1 - confidence) / 2), here cot(pi / 2000); the published table gives 636.619.
    expect(Math.abs(tMultiple(1, 0.999) / 636.6192487687196 - 1)).toBeLessThan(1e-7);
  });

  it('the t multiple refuses what it cannot compute', () => {
    expect(() => tMultiple(0, 0.9)).toThrow(RangeError);
    expect(() => tMultiple(4, 1)).toThrow(RangeError);
  });
});

describe('an option still to confirm', () => {
  it('has no difference to or from it, and stays comparable and asked (section 6; 8228030633)', () => {
    const C = option('drill-c');
    const three = episodes([{ option: A, before: LOW, after: HIGH }, { option: B, before: LOW, after: LOW }, { option: C, before: LOW, after: LOW }]);
    const c = compareOptions(three, { ...STANDINGS, [KB]: { limit: 'confirm_first' }, [optionKey(C)]: CLEAR }, VALUES, ARMS);
    expect(c.abstain).toBe('CONFIRM_LIMITS');
    expect(c.bands[0].comparable).toEqual([KA, KB, optionKey(C)]);
    expect(c.bands[0].unconfirmed).toEqual([KB]);
    expect(c.bands[0].differences.map((d) => [d.option, d.against])).toEqual([[KA, optionKey(C)], [optionKey(C), KA]]);
  });
});

describe('what is not known can stop a name, never make one (8228030633)', () => {
  const C = option('drill-c');
  const OPTIONS = [A, B, C];
  const WORDS = ['shown_elsewhere', 'practice_only', 'not_known'] as const;
  /** A small seeded generator, so a failure can be run again. */
  function random(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  /**
   * Two or three options, with an effect for each option and number of sessions, so that bands can disagree; three to
   * seven pieces of work, one to three sessions each, with one band edge; and one piece more on an option that already
   * has a piece, so that the option has a word of its own: half the time with as many sessions as that piece, so beside
   * it in its band, and otherwise, where the option has a band with no piece of its own, alone there.
   */
  function draw(next: () => number) {
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
    const options = OPTIONS.slice(0, 2 + Math.floor(next() * 2));
    const effects = new Map<string, number>();
    const effect = (o: RecordedOption, sessions: number) => {
      const at = `${optionKey(o)}|${sessions}`;
      if (!effects.has(at)) effects.set(at, Math.floor(next() * 3));
      return effects.get(at)!;
    };
    const work = (o: RecordedOption, sessions = 1 + Math.floor(next() * 3)) => ({
      option: o, sessions,
      before: Array.from({ length: 5 }, () => 2 + Math.floor(next() * 2)),
      after: Array.from({ length: 5 }, () => Math.min(5, 2 + effect(o, sessions) + Math.floor(next() * 2))),
    });
    const works = Array.from({ length: 3 + Math.floor(next() * 5) }, () => work(pick(options)));
    const beside = pick(works);
    const edge = pick([2, 3]);
    const side = (sessions: number) => (sessions >= edge ? 1 : 0);
    const empty = [1, 2, 3].filter((n) => !works.some((w) => w.option === beside.option && side(w.sessions) === side(n)));
    const word = new Map(options.map((o) => [optionKey(o), pick(WORDS)]));
    const order = pick(['difference', 'per_session', 'pulled'] as const);
    return {
      works, word, extra: next() < 0.5 || empty.length === 0 ? work(beside.option, beside.sessions) : work(beside.option, pick(empty)),
      values: { ...VALUES, confidence: pick([0.8, 0.9]), bandEdges: { ...VALUES.bandEdges, sessions: [edge] } },
      arms: { order, pull: order === 'pulled' ? pick([1, 3]) : null, range: pick(['simple', 'wider'] as const) },
    };
  }
  const standings = Object.fromEntries(OPTIONS.map((o) => [optionKey(o), CLEAR]));
  const settingsOf = (result: EpisodesResult, wordOf: (id: string, key: string) => (typeof WORDS)[number]) => Object.fromEntries(
    result.episodes.map((e) => [e.executionId, { standing: wordOf(e.executionId, optionKey(e.option!)) }]));

  // Beside the option's own piece in its band, or alone there, an added piece not known names nothing its option's own
  // word would not (#3005 comment 8229971673). Only the last known word turned not known in place still can (1(d)):
  // a first piece for an option has no word of its own to compare with, so the added piece is never one.
  it('a piece of work added, not known, alone in its band or beside its option\'s own, names nothing its own word would not', () => {
    const next = random(21);
    let named = 0;
    let disagree = 0;
    let alone = 0;
    for (let i = 0; i < 800; i += 1) {
      const d = draw(next);
      const result = episodes([...d.works, d.extra]);
      const extraId = `w${d.works.length + 1}`;
      const own = compareKind(result, standings, settingsOf(result, (_id, key) => d.word.get(key)!), d.values, d.arms, 'drill');
      const doubt = compareKind(result, standings, settingsOf(result, (id, key) => (id === extraId ? 'not_known' : d.word.get(key)!)), d.values, d.arms, 'drill');
      const added = own.episodes.find((e) => e.executionId === extraId)!;
      if (!own.episodes.some((e) => e !== added && e.option === added.option && e.band === added.band)) alone += 1;
      if (own.named !== null) named += 1;
      if (own.abstain === 'BANDS_DISAGREE') disagree += 1;
      if (doubt.named !== null) expect([i, doubt.named]).toEqual([i, own.named]);
    }
    // Both kinds of added piece are reached: alone in its band, and beside one of its own option.
    expect(alone).toBeGreaterThan(150);
    expect(800 - alone).toBeGreaterThan(150);
    // Enough draws name an option, and enough have bands that disagree, for both halves of the rule to be reached.
    expect(named).toBeGreaterThan(100);
    expect(disagree).toBeGreaterThan(20);
  });

  it('ruling C abstaining on one piece of work, with every number the same, never names an option', () => {
    const next = random(42);
    let named = 0;
    let disagree = 0;
    for (let i = 0; i < 800; i += 1) {
      const d = draw(next);
      const result = episodes([...d.works, d.extra]);
      const settings = settingsOf(result, (_id, key) => d.word.get(key)!);
      const plain = compareKind(result, standings, settings, d.values, d.arms, 'drill');
      const piece = result.episodes[Math.floor(next() * result.episodes.length)];
      mockAbstainOn.add(piece.beforeValues);
      const abstained = compareKind(result, standings, settings, d.values, d.arms, 'drill');
      mockAbstainOn.delete(piece.beforeValues);
      expect(abstained.episodes.find((e) => e.executionId === piece.executionId)?.rulingC).toBe('insufficient_evidence');
      if (plain.named !== null) named += 1;
      if (plain.abstain === 'BANDS_DISAGREE') disagree += 1;
      if (abstained.named !== null) expect([i, abstained.named]).toEqual([i, plain.named]);
    }
    expect(named).toBeGreaterThan(100);
    expect(disagree).toBeGreaterThan(20);
  });
});

describe('nothing in the app calls it (slice 2 is not wired)', () => {
  const APP = path.resolve(__dirname, '../../..');
  const ALLOWED = new Set(['improvementComparison.test.ts', 'improvementComparisonGolden.test.ts']);

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name.startsWith('.')) return [];
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(tsx?|mjs|cjs|js)$/.test(entry.name) ? [full] : [];
    });
  }

  it('no file under apps/web imports improvementComparison but its own tests', () => {
    const importers = sources(APP)
      .filter((file) => !file.endsWith(`${path.sep}improvementComparison.ts`))
      .filter((file) => /improvementComparison['"]/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.basename(file));
    expect(importers.filter((name) => !ALLOWED.has(name))).toEqual([]);
    // The search itself finds the importers it should.
    expect(importers.sort()).toEqual([...ALLOWED].sort());
  });
});
