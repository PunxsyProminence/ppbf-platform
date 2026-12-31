/**
 * Chances at one instant (ALGO-TIER-TIES, work item 8244143483, ruling 8245525121). episodes.ts orders
 * readings by instant, then episode key, then id, so a later report on an attempt cannot move it past
 * another at the same instant; tiers.ts counts the latest misses an instant at a time, so a hit and a
 * miss at one instant never put the miss after the hit. The approved v1 bars throughout; every reading
 * is made up.
 */

import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../learningPolicyApprovedV1';
import { evaluatePatternTiers } from './tiers';
import type { BehaviourObservation } from './types';

const AS_OF = '2026-07-01T00:00:00.000Z';
const DAY = 86_400_000;
const atDay = (day: number, minutes = 0) => new Date(Date.parse('2026-06-01T10:00:00.000Z') + day * DAY + minutes * 60_000).toISOString();

let serial = 0;
function reading(day: number, over: Partial<BehaviourObservation> = {}): BehaviourObservation {
  serial += 1;
  return {
    observationId: `obs-${String(serial).padStart(5, '0')}`, organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'drops_lead_hand',
    sessionId: `session-${day}`, taskContextKey: 'task-mitts', taskConstraint: 'controlled', fatigueContext: 'unknown', observedAt: atDay(day),
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${serial}` }, observerAccountId: 'coach-a',
    interpretation: 'human_observed', polarity: 'occurrence', attribution: { target: 'athlete', certainty: 'probable' }, opportunityKey: `rep-${serial}`, ...over,
  };
}

/** Thirty attempts both coaches coded alike in January: a calibrated pair. */
function calibrated(): BehaviourObservation[] {
  return Array.from({ length: 30 }, (_, i) => {
    const attempt = { sessionId: `old-${i}`, observedAt: '2026-01-10T10:00:00.000Z', opportunityKey: `cal-${i}`, polarity: i < 20 ? 'occurrence' : 'counterexample' } as const;
    return [reading(0, { ...attempt, observerAccountId: 'coach-a' }), reading(0, { ...attempt, observerAccountId: 'coach-b' })];
  }).flat();
}

const tiersOf = (observations: readonly BehaviourObservation[]) => evaluatePatternTiers({
  organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'drops_lead_hand', observations: [...observations], calibrationReadings: [...observations],
  bar: APPROVED_PATTERN_FORMATION_V1, calibration: APPROVED_OBSERVER_CALIBRATION_V1, calibrationPhases: [{ from: '2026-01-01T00:00:00.000Z', to: null }], asOf: AS_OF,
});
const lapsedTiers = (result: ReturnType<typeof tiersOf>) => (['emerging', 'pattern', 'established'] as const)
  .filter((tier) => result.standings[tier].shortfalls.includes('lapsed'));
/** A second coach's report on an attempt, agreeing with it, at its time. */
const confirmed = (of: BehaviourObservation, observationId: string, observerAccountId = 'coach-b'): BehaviourObservation => (
  { ...of, observationId, observerAccountId, source: { ...of.source, referenceId: `ref-${observationId}` } });

describe("the two reviewers' records (R3218-01, F-01)", () => {
  test('R3218-01: a second coach confirming the hit at the last instant leaves Established standing', () => {
    // Nineteen hits over 28 days in three drills by both coaches; then, at one instant, two misses and a hit.
    const earlier = [0, 4, 8, 12, 16, 20, 24, 28].flatMap((day, index) => Array.from({ length: index === 7 ? 1 : (index % 2 ? 2 : 3) }, () => reading(day, {
      observerAccountId: index % 2 ? 'coach-b' : 'coach-a', taskContextKey: ['task-mitts', 'task-sparring', 'task-bag'][index % 3],
    })));
    const last = (observationId: string, polarity: BehaviourObservation['polarity']) => reading(29, { observationId, polarity, opportunityKey: `last-${observationId}` });
    const hit = last('tie-x', 'occurrence');
    const before = [...calibrated(), ...earlier, last('tie-m1', 'counterexample'), last('tie-m2', 'counterexample'), hit];
    const first = tiersOf(before);
    expect(first.counts).toEqual(expect.objectContaining({ codedChances: 22, occurrences: 20, trailingMisses: 0 }));
    expect(first.tier).toBe('established');
    // The confirming report's id sorts before every other at that instant. On main this made two trailing misses: Pattern.
    const second = tiersOf([...before, confirmed(hit, 'tie-a')]);
    expect(second.counts).toEqual(expect.objectContaining({ codedChances: 22, occurrences: 20, trailingMisses: 0 }));
    expect(second.tier).toBe('established');
  });

  test('F-01: a second coach confirming the one hit among six chances at the last instant leaves Emerging met', () => {
    const earlier = Array.from({ length: 30 }, (_, i) => reading(2 * Math.floor(i / 2)));
    const hit = reading(29, { observationId: 'tie-x' });
    const misses = [1, 2, 3, 4, 5].map((n) => reading(29, { observationId: `tie-m${n}`, polarity: 'counterexample' }));
    const before = [...calibrated(), ...earlier, ...misses, hit];
    const first = tiersOf(before);
    expect(first.standings.emerging.met).toBe(true);
    expect(first.counts.trailingMisses).toBe(0);
    // On main the confirming report put the hit first and the five misses last: Emerging lost.
    const second = tiersOf([...before, confirmed(hit, 'tie-a')]);
    expect(second.standings.emerging).toEqual(first.standings.emerging);
    expect(second.counts.trailingMisses).toBe(0);
    expect(second.tier).toBe(first.tier);
  });

  test('misses alone at the last instant all count, whatever their ids; one hit among them ends the count', () => {
    const earlier = Array.from({ length: 20 }, (_, i) => reading(i));
    const misses = ['b', 'a', 'c'].map((id) => reading(25, { observationId: id, polarity: 'counterexample' }));
    expect(tiersOf([...calibrated(), ...earlier, ...misses, reading(24, { polarity: 'counterexample' })]).counts.trailingMisses).toBe(4);
    expect(tiersOf([...calibrated(), ...earlier, ...misses, reading(25, { observationId: '0' })]).counts.trailingMisses).toBe(0);
    expect(tiersOf([...calibrated(), ...earlier, ...misses, reading(25, { observationId: 'z' }), reading(26, { polarity: 'counterexample' })]).counts.trailingMisses).toBe(1);
    // A hit that sorts between two misses by its attempt's key ends it too (App Overwatch 8248094604, item 1).
    const around = ['k-a', 'k-b', 'k-c'].map((key) => reading(25, { opportunityKey: key, polarity: key === 'k-b' ? 'occurrence' : 'counterexample' }));
    expect(tiersOf([...calibrated(), ...earlier, ...around]).counts.trailingMisses).toBe(0);
    // So does a hit in another session at that instant, whose key sorts first (item 2).
    expect(tiersOf([...calibrated(), ...earlier, ...misses, reading(25, { sessionId: 'a-25' })]).counts.trailingMisses).toBe(0);
  });
});

function seeded(seed: number) {
  let state = seed >>> 0;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % below;
  };
}
const id = (next: (below: number) => number) => Array.from({ length: 8 }, () => '0123456789abcdefz'[next(17)]).join('');

/** Attempts over 30 days; with `ties`, a day has three instants, so many attempts share one. Some are coded twice, alike. */
function record(seed: number, ties: boolean) {
  const next = seeded(seed);
  const attempts: BehaviourObservation[] = [];
  const readings: BehaviourObservation[] = [...calibrated()];
  const count = 12 + next(30);
  for (let i = 0; i < count; i += 1) {
    const day = next(30);
    const minutes = ties ? 30 * next(3) : next(12 * 60) + i / 1000; // without ties, no two attempts share a millisecond; all before asOf
    const attempt = reading(day, {
      observationId: id(next), observedAt: atDay(day, minutes), polarity: next(10) < (seed % 2 ? 8 : 5) ? 'occurrence' : 'counterexample',
      observerAccountId: next(2) ? 'coach-a' : 'coach-b', taskContextKey: ['task-mitts', 'task-sparring', 'task-bag'][next(3)],
    });
    attempts.push(attempt);
    readings.push(attempt);
    if (next(5) === 0) readings.push(confirmed(attempt, id(next), attempt.observerAccountId === 'coach-a' ? 'coach-b' : 'coach-a'));
  }
  return { next, attempts, readings };
}

describe('a seeded search', () => {
  test('a report by a calibrated coach that agrees with an attempt, by any id, never adds a trailing miss or a lapse', () => {
    let tried = 0;
    let lastInstantMixed = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const { next, attempts, readings } = record(seed, true);
      const before = tiersOf(readings);
      const chances = [...attempts].sort((left, right) => Date.parse(left.observedAt) - Date.parse(right.observedAt));
      const end = chances.filter((chance) => chance.observedAt === chances.at(-1)!.observedAt);
      if (new Set(end.map((chance) => chance.polarity)).size > 1) lastInstantMixed += 1;
      for (const of of [end[next(end.length)], attempts[next(attempts.length)]]) {
        for (const newId of ['0', id(next), 'zzzzzzzzz']) {
          const coach = readings.some((each) => each.opportunityKey === of.opportunityKey && each.observerAccountId === 'coach-b') ? 'coach-a' : 'coach-b';
          const after = tiersOf([...readings, confirmed(of, `${newId}-${seed}`, coach)]);
          tried += 1;
          expect({ seed, trailing: after.counts.trailingMisses, lapsed: lapsedTiers(after) })
            .toEqual({ seed, trailing: before.counts.trailingMisses, lapsed: lapsedTiers(before) });
        }
      }
    }
    // The search reached the case: many records end on an instant that holds a hit and a miss.
    expect(tried).toBe(2400);
    expect(lastInstantMixed).toBeGreaterThan(50);
  });

  test('without equal times, the trailing misses are the latest misses in time order, as before', () => {
    let lapsing = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const { attempts, readings } = record(seed, false);
      const inTime = [...attempts].sort((left, right) => Date.parse(left.observedAt) - Date.parse(right.observedAt));
      let expected = 0;
      while (expected < inTime.length && inTime[inTime.length - 1 - expected].polarity === 'counterexample') expected += 1;
      const result = tiersOf(readings);
      expect({ seed, trailing: result.counts.trailingMisses }).toEqual({ seed, trailing: expected });
      if (expected >= 2) lapsing += 1;
    }
    expect(lapsing).toBeGreaterThan(20);
  });
});
