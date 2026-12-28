import { decideLessonLabel, type LessonForLabel, type LessonLabelDecision } from './lessonLabelStep';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import { convertLessonBar } from './lessonPolicyConverter';
import { evaluateValidatedAthleteLesson, summarizeRetentionEvidence } from './patterns/lessons';
import type { BehaviourObservation, InterventionAdherence } from './patterns/types';

// Made-up records only. Every engine result below comes from the real engine under the approved v2 values.

const SCOPE = { organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'drops_lead_hand' };
const DAY = 86_400_000;
// From April, so no clock change falls between the readings (the engine checks the time of day).
const at = (day: number, hours = 0): string => new Date(Date.UTC(2026, 3, 1, 15) + day * DAY + hours * 3_600_000).toISOString();

const converted = convertLessonBar({ policyVersion: 'v2-test', ratifiedByAccountId: 'account-owner', ratifiedAt: at(0), ...APPROVED_LESSON_POLICY_V2 });
if (converted.state !== 'converted') throw new Error(JSON.stringify(converted));
const { policies } = converted;

interface Made {
  start?: number; end?: number | null; look?: number; protocolId?: string | null; adherence?: InterventionAdherence;
  /** Faults of 4 chances in each session, and the days each session falls on, counted from the start. */
  before?: number[]; after?: number[]; afterDays?: number[];
}

/** A session of four chances, a minute apart. */
function session(id: string, day: number, faults: number, context: string): BehaviourObservation[] {
  return [0, 1, 2, 3].map((chance) => ({
    ...SCOPE, observationId: `${id}-${chance}`, sessionId: id, taskContextKey: context, taskConstraint: 'live' as const,
    fatigueContext: 'moderate' as const, observedAt: at(day, chance / 60),
    source: { type: 'coach_tag' as const, quality: 'high' as const, referenceId: `ref-${id}-${chance}` },
    observerAccountId: 'coach-a', interpretation: 'human_observed' as const,
    polarity: chance < faults ? 'occurrence' as const : 'counterexample' as const,
    attribution: { target: 'athlete' as const, certainty: 'probable' as const }, note: 'a private note',
  }));
}

function evaluate(executionId: string, made: Made) {
  const { start = 40, end = start, look = start + 12, adherence = 'delivered_as_planned', before = [4, 4, 4, 4, 4], after = [0, 0, 0, 0, 0], afterDays = [2, 4, 6, 8, 10] } = made;
  const { verdictPolicy, dualCriterionRule, lessonPolicy } = policies.behaviourLesson;
  return evaluateValidatedAthleteLesson({
    ...SCOPE, patternState: 'ESTABLISHED_IN_CONTEXT', policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, dualCriterionRule,
    improvementDirection: 'decrease', asOf: at(look, 1),
    intervention: {
      ...SCOPE, interventionId: executionId, decisionId: 'decision-1', startedAt: at(start), endedAt: end === null ? null : at(end, 1),
      trainedTaskContextKey: 'mitts', adherence, description: 'made up',
    },
    outcome: { outcomeId: `review-${executionId}`, interventionId: executionId, matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: at(look) },
    preObservations: before.flatMap((faults, index) => session(`${executionId}-pre-${index}`, start - 2 * (before.length - index), faults, 'mitts')),
    postObservations: after.flatMap((faults, index) => session(`${executionId}-post-${index}`, start + afterDays[index], faults, 'sparring')),
  });
}

function lesson(executionId: string, made: Made = {}, over: Partial<LessonForLabel> = {}): LessonForLabel {
  const { start = 40, end = start, protocolId = 'protocol-1', adherence = 'delivered_as_planned' } = made;
  return {
    ...SCOPE, executionId, protocolId, startedAt: at(start), endedAt: end === null ? null : at(end, 1), adherence,
    look: { evaluation: evaluate(executionId, made), patternSnapshotId: `snapshot-${executionId}`, patternEstablishedWhenBegun: true },
    ...over,
  };
}

/** Three of the same lesson, one after another: each looked at before the next begins. */
const THREE = [lesson('one', { start: 40 }), lesson('two', { start: 60 }), lesson('three', { start: 80 })];

function decide(lessons: readonly LessonForLabel[], executionId = lessons[lessons.length - 1].executionId, over = {}) {
  const result = decideLessonLabel({ ...SCOPE, improvementDirection: 'decrease', policies, executionId, lessons, ...over });
  if (result.state !== 'decided') throw new Error(JSON.stringify(result));
  return result;
}
const standing = (result: Extract<LessonLabelDecision, { state: 'decided' }>, label: string) => result.standings.find((each) => each.label === label)!;
const withLook = (of: LessonForLabel, over: Partial<NonNullable<LessonForLabel['look']>>): LessonForLabel => ({ ...of, look: { ...of.look!, ...over } });

describe('giving a label', () => {
  test('one passed lesson is "improved after", and the stronger labels wait for more', () => {
    const result = decide([THREE[0]]);
    expect(result.label).toBe('improved_after');
    expect(result.behind).toEqual([{ executionId: 'one', patternSnapshotId: 'snapshot-one', adherence: 'delivered_as_planned' }]);
    expect(result.standings).toEqual([
      { label: 'improved_after', state: 'reached', demonstrationsNeeded: 1, demonstrations: ['one'], reasons: [] },
      { label: 'likely_worked', state: 'not_enough_yet', demonstrationsNeeded: 2, demonstrations: ['one'], reasons: ['TOO_FEW_DEMONSTRATIONS'] },
      { label: 'worked_replicated', state: 'not_enough_yet', demonstrationsNeeded: 3, demonstrations: ['one'], reasons: ['TOO_FEW_DEMONSTRATIONS'] },
    ]);
    expect(result.lookedAt).toBe(at(52, 1));
  });

  test('two staggered with a held probe are "likely worked", three are "worked, replicated", on the lesson asked about', () => {
    expect(decide(THREE.slice(0, 2)).label).toBe('likely_worked');
    const third = decide([THREE[2], THREE[1], THREE[0]], 'three');
    expect(third.label).toBe('worked_replicated');
    expect(third.behind.map((each) => each.executionId)).toEqual(['one', 'two', 'three']);
    expect(third.notCounted).toEqual([]);
  });

  test('a later lesson never raises an earlier one\'s label', () => {
    const first = decide(THREE, 'one');
    expect(first.label).toBe('improved_after');
    expect(first.notCounted).toEqual([{ executionId: 'two', reasons: ['NOT_EARLIER'] }, { executionId: 'three', reasons: ['NOT_EARLIER'] }]);
  });

  test('a lesson the engine blocks carries no label, and its blockers are the reasons', () => {
    const result = decide([lesson('one', { after: [4, 4, 4, 4, 4] })]);
    expect(result.label).toBeNull();
    expect(result.behind).toEqual([]);
    expect(standing(result, 'improved_after').state).toBe('not_reached');
    expect(standing(result, 'improved_after').reasons).toEqual(expect.arrayContaining(['LESSON_NOT_ELIGIBLE', 'SCD_NO_EFFECT_DETECTED']));
  });

  test('a lesson that did not pass is listed with its reasons and blocks nothing', () => {
    const failed = lesson('failed', { start: 60, after: [4, 4, 4, 4, 4] });
    const result = decide([THREE[0], failed, THREE[2]]);
    expect(result.label).toBe('likely_worked');
    expect(result.notCounted.map((each) => each.executionId)).toEqual(['failed']);
    expect(result.notCounted[0].reasons).toContain('LESSON_NOT_ELIGIBLE');
  });

  test('a lesson with no look yet is not enough yet, never not reached', () => {
    const result = decide([THREE[0], { ...THREE[1], look: null }]);
    expect(result).toMatchObject({ label: null, lookedAt: null });
    for (const each of result.standings) expect(each.state).toBe('not_enough_yet');
    expect(standing(result, 'improved_after').reasons).toEqual(['NOT_LOOKED_AT', 'TOO_FEW_DEMONSTRATIONS']);
    // The earlier lesson counts already, and is not called "not earlier".
    expect(standing(result, 'likely_worked').demonstrations).toEqual(['one']);
    expect(result.notCounted).toEqual([]);
    expect(decide([{ ...THREE[0], look: null }, THREE[1]]).notCounted).toEqual([{ executionId: 'one', reasons: ['NOT_LOOKED_AT'] }]);
    expect(decide([lesson('one', { start: 55 }), { ...THREE[1], look: null }]).openAlongside).toEqual(['one']);
  });

  test('a lesson with no look carries no label, however many earlier demonstrations stand behind it', () => {
    const result = decide([THREE[0], THREE[1], { ...THREE[2], look: null }]);
    expect(result.label).toBeNull();
    expect(standing(result, 'likely_worked')).toMatchObject({ state: 'not_enough_yet', demonstrations: ['one', 'two'], reasons: ['NOT_LOOKED_AT'] });
  });

  test('a lesson the record says was not delivered, or not said to be, is no demonstration, whatever its look says', () => {
    for (const [adherence, reason] of [['not_delivered', 'INTERVENTION_NOT_DELIVERED'], ['unknown', 'INTERVENTION_DELIVERY_UNRECORDED']] as const) {
      expect(decide([{ ...THREE[0], adherence }])).toMatchObject({ label: null });
      const result = decide([{ ...THREE[0], adherence }, THREE[1]]);
      expect(result.label).toBe('improved_after');
      expect(result.notCounted).toEqual([{ executionId: 'one', reasons: [reason] }]);
    }
  });

  test('a look made on another start than the record now holds counts for nothing, and neither does an unknown start', () => {
    // Moved to between two sessions, later or earlier; and to after the look.
    for (const start of [63, 57, 80]) {
      const result = decide([THREE[0], { ...THREE[1], startedAt: at(start), endedAt: at(start, 1) }]);
      expect(result.label).toBeNull();
      expect(standing(result, 'improved_after').reasons).toContain('LOOK_OUT_OF_DATE');
    }
    const unreadable = withLook(THREE[1], { evaluation: { ...THREE[1].look!.evaluation, evaluatedAt: 'not a time' } });
    expect(decide([THREE[0], unreadable]).label).toBeNull();
    const unknown = decide([THREE[0], { ...THREE[1], startedAt: null }]);
    expect(unknown.label).toBeNull();
    expect(standing(unknown, 'improved_after').reasons).toContain('LESSON_START_UNKNOWN');
    expect(standing(unknown, 'likely_worked').reasons).not.toContain('LESSON_NOT_ENDED');
  });

  test('under a bar that asks for no staggering, order still has to hold: earlier start, and a look no later', () => {
    const rule = { demonstrations: 2, staggered: false, delayedProbe: false };
    const loose = { policies: { ...policies, labelRules: { ...policies.labelRules, labels: { ...policies.labelRules.labels, likely_worked: rule } } } };
    const two = lesson('two', { start: 60 });
    expect(decide([lesson('one', { start: 55, look: 70 }), two], 'two', loose).label).toBe('likely_worked');
    expect(decide([lesson('one', { start: 55, look: 80 }), two], 'two', loose).label).toBe('improved_after');
    expect(decide([lesson('one', { start: 60 }), two], 'two', loose).label).toBe('improved_after');
    // An earlier lesson with an unknown start, or a look made on another start, is no demonstration here either.
    const one = lesson('one', { start: 40 });
    for (const [over, reason] of [[{ startedAt: null }, 'LESSON_START_UNKNOWN'], [{ startedAt: at(43) }, 'LOOK_OUT_OF_DATE']] as const) {
      const result = decide([{ ...one, ...over }, two], 'two', loose);
      expect(result.label).toBe('improved_after');
      expect(result.notCounted[0].reasons).toContain(reason);
    }
  });

  test('a pattern that no longer stands, or no snapshot, stops every label', () => {
    for (const over of [{ patternEstablishedWhenBegun: false }, { patternSnapshotId: null }]) {
      const result = decide([withLook(THREE[0], over)]);
      expect(result.label).toBeNull();
      expect(standing(result, 'improved_after').reasons).toContain('PATTERN_NOT_STANDING');
      expect(decide([withLook(THREE[0], over), THREE[1]]).label).toBe('improved_after');
    }
  });

  test('a lesson judged under another bar version counts for nothing', () => {
    const other = withLook(THREE[0], { evaluation: { ...THREE[0].look!.evaluation, policyVersion: 'v1' } });
    expect(decide([other]).label).toBeNull();
    const result = decide([other, THREE[1]]);
    expect(result.label).toBe('improved_after');
    expect(result.notCounted).toEqual([{ executionId: 'one', reasons: ['OTHER_BAR_VERSION'] }]);
  });
});

describe('call A: the same lesson is the same protocol version', () => {
  test('another protocol replicates nothing, and a missing one is not known to be the same', () => {
    const other = decide([lesson('one', { start: 40, protocolId: 'protocol-2' }), THREE[1]]);
    expect(other.label).toBe('improved_after');
    expect(other.notCounted).toEqual([{ executionId: 'one', reasons: ['ANOTHER_LESSON'] }]);
    for (const protocolId of [null, ' ']) {
      const unknown = decide([{ ...THREE[0], protocolId }, { ...THREE[1], protocolId }]);
      expect(unknown.label).toBe('improved_after');
      expect(standing(unknown, 'likely_worked')).toMatchObject({ state: 'not_reached', reasons: expect.arrayContaining(['LESSON_IDENTITY_UNKNOWN']) });
      expect(decide([{ ...THREE[0], protocolId }, THREE[1]]).notCounted).toEqual([{ executionId: 'one', reasons: ['LESSON_IDENTITY_UNKNOWN'] }]);
    }
  });
});

describe('call B: staggered means no other lesson open from its start to its look', () => {
  // The lesson asked about starts on day 60 and is looked at on day 72. The other lesson is another protocol's.
  const other = (start: number, over: Partial<LessonForLabel> = {}, made: Made = {}) => lesson('other', { start, protocolId: 'protocol-2', ...made }, over);
  const withOther = (added: LessonForLabel) => decide([THREE[0], THREE[1], added], 'two');

  test.each([
    ['open at the start', other(55)],
    ['starting inside', other(65)],
    ['starting at the look itself', other(72, { startedAt: at(72, 1) })],
    ['begun long before and never looked at', other(20, { look: null })],
    ['looked at, but its recorded end is later', other(20, { endedAt: at(61) })],
    ['with an end nobody can read', other(20, { endedAt: 'not a time' })],
    ['looked at, with no end recorded: it is still being delivered', other(20, { endedAt: null }, { after: [4, 4, 4, 4, 4] })],
    ['looked at, with an end recorded before its start, which is no end', other(20, { endedAt: at(19) }, { after: [4, 4, 4, 4, 4] })],
    // Started day 50, ended the same day. Its only look belongs to a start that has since been corrected, so it was never judged.
    ['whose look was made for an earlier start', other(50, { look: other(30).look })],
    ['whose look was made before its start, with nothing compared', withLook(other(50), { evaluation: { ...other(50).look!.evaluation, evaluatedAt: at(45), compared: null } })],
  ])('another lesson %s: "improved after" at most, and it is named', (_name, added) => {
    const result = withOther(added);
    expect(result.label).toBe('improved_after');
    expect(result.openAlongside).toEqual(['other']);
    expect(standing(result, 'likely_worked')).toMatchObject({ state: 'not_reached', reasons: expect.arrayContaining(['OTHER_LESSON_OPEN']) });
  });

  test.each([
    ['closed by its look before this one starts, though it failed', other(20, {}, { after: [4, 4, 4, 4, 4] })],
    ['closed at the very moment this one starts', other(53, { endedAt: at(60) }, { look: 59 })],
    ['starting after the look', other(73)],
    ['never delivered', other(65, { adherence: 'not_delivered' })],
    ['never delivered, start unknown', other(65, { adherence: 'not_delivered', startedAt: null, look: null })],
  ])('another lesson %s takes nothing away', (_name, added) => {
    expect(withOther(added).label).toBe('likely_worked');
    expect(withOther(added).openAlongside).toEqual([]);
  });

  test('a lesson whose start is not known stops the stronger labels', () => {
    for (const startedAt of [null, 'not a time']) {
      const result = withOther(other(20, { startedAt, look: null }));
      expect(result.label).toBe('improved_after');
      expect(standing(result, 'likely_worked').reasons).toContain('OTHER_LESSON_START_UNKNOWN');
    }
  });

  test('an earlier demonstration has to be staggered too', () => {
    const result = decide([THREE[0], other(45), THREE[1]], 'two');
    expect(result.label).toBe('improved_after');
    expect(result.notCounted.find((each) => each.executionId === 'one')!.reasons).toEqual(['OTHER_LESSON_OPEN']);
    expect(standing(result, 'likely_worked')).toMatchObject({ state: 'not_enough_yet', demonstrations: ['two'] });
  });
});

describe('calls E and F: the delayed probe', () => {
  /** The second lesson, with its first after sessions moved. The lesson ends an hour after it starts. */
  const second = (made: Made) => decide([THREE[0], lesson('two', { start: 60, ...made })]);
  const moved = (hoursAfterTheEnd: number) => {
    const two = lesson('two', { start: 60 });
    const { evaluation } = two.look!;
    const after = [0, 1, 2, 3, 4].map((index) => ({
      observationId: `p-${index}`, sessionId: `p-${index}`, polarity: 'counterexample' as const,
      observedAt: at(index === 0 ? 60 : 70 + index, index === 0 ? 1 + hoursAfterTheEnd : 0),
    }));
    return decide([THREE[0], withLook(two, { evaluation: { ...evaluation, compared: { ...evaluation.compared!, after } } })]);
  };

  test.each([[23.99, false], [24, true], [7 * 24, true], [7 * 24 + 0.01, false]])('a session %d hours after the end is a probe: %s', (hours, probes) => {
    const result = moved(hours);
    expect(result.label).toBe(probes ? 'likely_worked' : 'improved_after');
    expect(standing(result, 'likely_worked').reasons).toEqual(probes ? [] : ['NO_DELAYED_PROBE_IN_WINDOW', 'TOO_FEW_DEMONSTRATIONS']);
  });

  test('it counts from the recorded end, as the engine counts retention', () => {
    const two = { ...lesson('two', { start: 60 }), endedAt: at(63) };
    const { evaluation } = two.look!;
    for (const [wait, inWindow] of [[DAY - 1, false], [DAY, true]] as const) {
      const after = [{ ...session('p', 0, 0, 'x')[0], observedAt: new Date(Date.parse(at(63)) + wait).toISOString() }];
      const probe = decide([THREE[0], withLook(two, { evaluation: { ...evaluation, compared: { ...evaluation.compared!, after } } })]);
      expect(probe.label).toBe(inWindow ? 'likely_worked' : 'improved_after');
      const engine = summarizeRetentionEvidence({
        ...SCOPE, interventionId: 'two', decisionId: 'd', startedAt: at(60), endedAt: at(63), trainedTaskContextKey: 'mitts', description: '',
      }, after, policies.behaviourLesson.lessonPolicy, at(100));
      expect(engine.count).toBe(inWindow ? 1 : 0);
    }
  });

  test('a lesson with no usable end is still being delivered, so no session is a delayed check on it', () => {
    for (const two of [lesson('two', { start: 60, end: null }), { ...THREE[1], endedAt: 'not a time' }, { ...THREE[1], endedAt: at(59) }]) {
      const result = decide([THREE[0], two]);
      expect(result.label).toBe('improved_after');
      expect(standing(result, 'likely_worked')).toMatchObject({ state: 'not_reached', reasons: ['LESSON_NOT_ENDED', 'TOO_FEW_DEMONSTRATIONS'] });
    }
  });

  test('the first session in the window answers, and it must be better than every baseline session', () => {
    // Baseline at worst 3 faults of 4. Better than that is 2 or fewer; a later good session does not replace a bad first one.
    const baseline = [4, 3, 4, 4, 3, 4, 4, 4];
    expect(second({ before: baseline, after: [2, 0, 0, 0, 0] }).label).toBe('likely_worked');
    const held = lesson('two', { start: 60, before: baseline });
    const { compared } = held.look!.evaluation;
    const bad = session('two-post-0', 62, 3, 'sparring');
    const after = [...bad, ...compared!.after.filter((reading) => reading.sessionId !== 'two-post-0')];
    const result = decide([THREE[0], withLook(held, { evaluation: { ...held.look!.evaluation, compared: { ...compared!, after } } })]);
    expect(result.label).toBe('improved_after');
    expect(standing(result, 'likely_worked').reasons).toEqual(['DELAYED_PROBE_NOT_HELD', 'TOO_FEW_DEMONSTRATIONS']);
  });

  test('an earlier lesson needs a delayed check that held too', () => {
    // Its first session in the window has 3 faults of 4, no better than the best baseline session.
    const held = lesson('one', { start: 40, before: [4, 3, 4, 4, 3, 4, 4, 4] });
    expect(decide([held, THREE[1]]).label).toBe('likely_worked');
    const { evaluation } = held.look!;
    const after = [...session('one-post-0', 42, 3, 'sparring'), ...evaluation.compared!.after.filter((reading) => reading.sessionId !== 'one-post-0')];
    const earlier = withLook(held, { evaluation: { ...evaluation, compared: { ...evaluation.compared!, after } } });
    const result = decide([earlier, THREE[1]]);
    expect(result.label).toBe('improved_after');
    expect(result.notCounted).toEqual([{ executionId: 'one', reasons: ['DELAYED_PROBE_NOT_HELD'] }]);
    // Nor does one with no session in the window at all.
    const missing = withLook(held, { evaluation: { ...evaluation, compared: { ...evaluation.compared!, after: [] } } });
    const without = decide([missing, THREE[1]]);
    expect(without.label).toBe('improved_after');
    expect(without.notCounted).toEqual([{ executionId: 'one', reasons: ['NO_DELAYED_PROBE_IN_WINDOW'] }]);
  });

  test('a baseline session with no fault leaves nothing better, so the stronger labels abstain', () => {
    const result = second({ before: [...Array(12).fill(4), 0, ...Array(12).fill(4)] });
    expect(result.label).toBe('improved_after');
    expect(standing(result, 'likely_worked')).toMatchObject({ state: 'not_reached', reasons: ['BASELINE_RANGE_REACHES_ZERO', 'TOO_FEW_DEMONSTRATIONS'] });
  });
});

describe('what it refuses', () => {
  const ask = (over: Partial<Parameters<typeof decideLessonLabel>[0]>) => decideLessonLabel({
    ...SCOPE, improvementDirection: 'decrease', policies, executionId: 'one', lessons: [THREE[0]], ...over,
  });

  test('a behaviour where better means more often, or nobody has said', () => {
    for (const improvementDirection of ['increase', null] as const) {
      expect(ask({ improvementDirection })).toEqual({ state: 'refused', reasons: ['BETTER_IS_NOT_LESS_OFTEN'] });
    }
  });

  test('a record, or an engine result, of another gym, athlete or behaviour', () => {
    for (const over of [{ organizationId: 'org-2' }, { athleteId: 'athlete-2' }, { behaviourKey: 'other' }]) {
      expect(ask({ lessons: [THREE[0], { ...THREE[1], ...over }] })).toEqual({ state: 'refused', reasons: ['RECORD_OUT_OF_SCOPE'] });
      const result = withLook(THREE[1], { evaluation: { ...THREE[1].look!.evaluation, ...over } });
      expect(ask({ lessons: [THREE[0], result] })).toEqual({ state: 'refused', reasons: ['RECORD_OUT_OF_SCOPE'] });
    }
  });

  test('the same execution twice, one passed result under two executions, and a lesson not in the list', () => {
    for (const again of [THREE[0], { ...THREE[0], look: null }]) {
      expect(ask({ lessons: [THREE[0], again] })).toEqual({ state: 'refused', reasons: ['SAME_LESSON_TWICE'] });
    }
    expect(ask({ lessons: [THREE[0], { ...THREE[1], look: THREE[0].look }] })).toEqual({ state: 'refused', reasons: ['SAME_LESSON_TWICE'] });
    expect(ask({ executionId: 'four' })).toEqual({ state: 'refused', reasons: ['LESSON_NOT_GIVEN'] });
  });
});

test('the engine\'s compared lists hold an id, a session, a time and a coded result, and nothing else', () => {
  const { compared } = THREE[0].look!.evaluation;
  expect(compared!.before).toHaveLength(20);
  expect(compared!.after).toHaveLength(20);
  for (const reading of [...compared!.before, ...compared!.after]) {
    expect(Object.keys(reading).sort()).toEqual(['observationId', 'observedAt', 'polarity', 'sessionId']);
  }
  expect(JSON.stringify(compared)).not.toMatch(/coach-a|a private note/);
  expect(JSON.stringify(decide(THREE))).not.toMatch(/coach-a|a private note/);
});

test('it changes nothing it is given, and its answer cannot be changed', () => {
  const copy = JSON.stringify(THREE);
  const result = decide(THREE);
  expect(JSON.stringify(THREE)).toBe(copy);
  expect([result, result.standings, result.standings[0], result.behind, result.notCounted].every(Object.isFrozen)).toBe(true);
});
