import { decideLessonLabel, delayRestsOnOneTime, takeBacksAsDated, takeBacksTogether, watchLessonAlone, watchLessonLabel, type LessonForLabel, type LessonLabelDecision, type LessonTakeBack } from './lessonLabelStep';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import { convertLessonBar } from './lessonPolicyConverter';
import { collapseToEpisodes } from './patterns/episodes';
import { assessRulingC } from './patterns/inference/singleCase';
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

/** The readings before and after one lesson, as its look sees them. */
function readingsOf(executionId: string, { start = 40, before = [4, 4, 4, 4, 4], after = [0, 0, 0, 0, 0], afterDays = [2, 4, 6, 8, 10] }: Made = {}) {
  return {
    pre: before.flatMap((faults, index) => session(`${executionId}-pre-${index}`, start - 2 * (before.length - index), faults, 'mitts')),
    post: after.flatMap((faults, index) => session(`${executionId}-post-${index}`, start + afterDays[index], faults, 'sparring')),
  };
}

function evaluate(executionId: string, made: Made, baseline?: readonly BehaviourObservation[]) {
  const { start = 40, end = start, look = start + 12, adherence = 'delivered_as_planned' } = made;
  const { pre, post } = readingsOf(executionId, made);
  const { verdictPolicy, dualCriterionRule, lessonPolicy } = policies.behaviourLesson;
  return evaluateValidatedAthleteLesson({
    ...SCOPE, patternState: 'ESTABLISHED_IN_CONTEXT', policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, dualCriterionRule,
    improvementDirection: 'decrease', asOf: at(look, 1),
    intervention: {
      ...SCOPE, interventionId: executionId, decisionId: 'decision-1', startedAt: at(start), endedAt: end === null ? null : at(end, 1),
      trainedTaskContextKey: 'mitts', adherence, description: 'made up',
    },
    outcome: { outcomeId: `review-${executionId}`, interventionId: executionId, matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: at(look) },
    preObservations: baseline ?? pre,
    postObservations: post,
  });
}

function lesson(executionId: string, made: Made = {}, over: Partial<LessonForLabel> = {}): LessonForLabel {
  const { start = 40, end = start, protocolId = 'protocol-1', adherence = 'delivered_as_planned' } = made;
  return {
    ...SCOPE, executionId, protocolId, startedAt: at(start), endedAt: end === null ? null : at(end, 1), adherence,
    look: { evaluation: evaluate(executionId, made), baselineFrom: at(start - 2 * (made.before?.length ?? 5)), patternSnapshotId: `snapshot-${executionId}`, patternEstablishedWhenBegun: true },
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
    // Nor one with a reading from before its baseline window, or with no window that can be read.
    // A window is one full instant: a day alone would be UTC midnight, hours before the gym's, and '1' a year.
    const right = at(40);
    expect(decide([THREE[0], withLook(THREE[1], { baselineFrom: right })]).label).toBe('likely_worked');
    const loose = [right.slice(0, 10), right.slice(0, 19), right.replace('.000Z', 'Z'), right.replace('Z', '+00:00'), '1', '2026-02-31T05:00:00.000Z', '', null, undefined, Date.parse(right)];
    for (const baselineFrom of [at(50, 1), 'not a time', ...loose as string[]]) {
      expect(standing(decide([THREE[0], withLook(THREE[1], { baselineFrom })]), 'improved_after').reasons).toContain('LOOK_OUT_OF_DATE');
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

  test('an end at the very moment of the start is an end', () => {
    expect(decide([{ ...THREE[0], endedAt: at(40) }, THREE[1]]).label).toBe('likely_worked');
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

  describe('when one recorded time decides which session is the delayed check (8250802210)', () => {
    const marked = (of: LessonForLabel) => withLook(of, { delayRestsOnOneTime: true });
    const rests = 'DELAYED_PROBE_RESTS_ON_ONE_TIME';

    test('the stronger labels have it as their reason, for this lesson and for an earlier one, and "improved after" does not move', () => {
      const third = decide([THREE[0], THREE[1], marked(THREE[2])]);
      expect(standing(third, 'likely_worked')).toMatchObject({ state: 'not_reached', reasons: [rests] });
      expect(standing(third, 'worked_replicated')).toMatchObject({ state: 'not_reached', reasons: [rests, 'TOO_FEW_DEMONSTRATIONS'] });
      const own = decide([THREE[0], marked(THREE[1])]);
      expect(own.label).toBe('improved_after');
      expect(standing(own, 'improved_after')).toEqual(standing(decide(THREE.slice(0, 2)), 'improved_after'));
      const earlier = decide([marked(THREE[0]), THREE[1]]);
      expect(earlier.label).toBe('improved_after');
      expect(earlier.notCounted).toEqual([{ executionId: 'one', reasons: [rests] }]);
      expect(decide([marked(THREE[0])]).label).toBe('improved_after');
      // Two others are enough for "likely worked".
      expect(decide([marked(THREE[0]), THREE[1], THREE[2]]).label).toBe('likely_worked');
    });

    test('a check that did not hold, or that is not there, keeps its own reason', () => {
      for (const [two, reason] of [
        [{ ...THREE[1], endedAt: null }, 'LESSON_NOT_ENDED'],
        [lesson('two', { start: 60, afterDays: [8, 9, 10, 11, 12] }), 'NO_DELAYED_PROBE_IN_WINDOW'],
        [lesson('two', { start: 60, before: [...Array(12).fill(4), 0, ...Array(12).fill(4)] }), 'BASELINE_RANGE_REACHES_ZERO'],
        [lesson('two', { start: 60, after: [4, 0, 0, 0, 0] }), 'DELAYED_PROBE_NOT_HELD'],
      ] as const) {
        const { reasons } = standing(decide([THREE[0], marked(two)]), 'likely_worked');
        expect(reasons).toContain(reason);
        expect(reasons).not.toContain(rests);
      }
    });

    describe('whether it does', () => {
      const WINDOW = policies.labelRules.delayedProbe;
      const ENDED = at(60, 1);
      type Report = [session: string, hours: number, chance: number, fault?: boolean, coach?: string];
      /** One report of a chance, so many hours after the lesson's end. */
      const report = ([id, hours, chance, fault = false, coach = 'coach-a']: Report): BehaviourObservation => ({
        ...session(id, 0, 0, 'sparring')[0], observationId: `${id}/${chance}/${coach}`, opportunityKey: `chance-${chance}`, observerAccountId: coach,
        observedAt: new Date(Date.parse(ENDED) + hours * 3_600_000).toISOString(), polarity: fault ? 'occurrence' : 'counterexample',
      });
      /** Before the lesson: a session with three faults of four, so the check has to show fewer. */
      const before = session('before', 50, 3, 'mitts');
      const asks = (...reports: Report[]) => {
        const timed = reports.map(report);
        const { episodes } = collapseToEpisodes(timed);
        return delayRestsOnOneTime({ startedAt: at(60), endedAt: ENDED }, { before, after: episodes }, timed, WINDOW);
      };
      /** A session of four chances, `hours` after the end, the first of them faults. */
      const held = (id: string, hours: number, faults = 0, from = 0): Report[] => [0, 1, 2, 3].slice(from).map((chance) => [id, hours + chance / 60, chance, chance < faults]);

      test.each<[string, boolean, Report[]]>([
        ['one session well inside the window', false, held('a', 48)],
        ['a second one that fails answers only when the first is out, and no one time puts it out', false, [...held('a', 48), ...held('b', 72, 4)]],
        ['the first chance alone puts a session that fails under a day after the end', true, [['a', 23.9, 0, true], ...held('a', 24.1, 4, 1), ...held('b', 72)]],
        ['it does so after another session under a day after the end', true, [...held('z', 20), ['a', 23.9, 0, true], ...held('a', 24.1, 4, 1), ...held('b', 72)]],
        ['two chances do', false, [['a', 23.8, 0, true], ['a', 23.9, 1, true], ...held('a', 24.1, 4, 2), ...held('b', 72)]],
        ['without that chance the session is exactly a day after the end', true, [['a', 23.9, 0, true], ['a', 24, 1, true], ...held('b', 72)]],
        ['without that chance it is still under a day', false, [['a', 23.8, 0, true], ['a', 23.999, 1, true], ...held('b', 72)]],
        ['the session it moves holds as well', false, [['a', 23.9, 0], ...held('a', 24.1, 0, 1), ...held('b', 72)]],
        ['one chance alone keeps the check inside seven days', true, [['a', 7 * 24 - 0.1, 0], ...held('a', 7 * 24 + 0.1, 0, 1)]],
        ['without it the session is at exactly seven days', false, [['a', 7 * 24 - 0.1, 0], ['a', 7 * 24, 1]]],
        ['a session of one chance has no time without it, and the next one fails', true, [['a', 48, 0], ...held('b', 72, 4)]],
        ['a session of one chance has no time without it, and the next one holds', false, [['a', 48, 0], ...held('b', 72)]],
        ['a session of one chance has no time without it, and there is no other', true, [['a', 48, 0]]],
        ['both coaches have the wrong time of the chance', true, [['a', 23.9, 0, true], ['a', 23.9, 0, true, 'coach-b'], ...held('a', 24.1, 4, 1), ...held('b', 72)]],
        ['one of its two coaches has it', true, [['a', 23.9, 0, true], ['a', 24.1, 0, true, 'coach-b'], ...held('a', 24.1, 4, 1), ...held('b', 72)]],
        // Without the whole chance the session is gone and the next one holds. Without the early report it is a day after the end, and fails.
        ['one report left out shows it, and the whole chance does not', true, [['a', 23.9, 0, true], ['a', 24.1, 0, true, 'coach-b'], ...held('b', 72)]],
        // Three faults of five is better than before, and three of four would not be.
        ['the rate keeps a clear chance whose time is left out', false, [['a', 48, 0], ['a', 48.1, 1, true], ['a', 48.2, 2, true], ['a', 48.3, 3, true], ['a', 48.4, 4]]],
        // Three of four is no better, and two of three would be.
        ['and a fault', true, [['a', 23.9, 0, true], ['a', 24.1, 1, true], ['a', 24.2, 2, true], ['a', 24.3, 3], ...held('b', 72)]],
        // The coaches disagree on it, so it is no chance and times nothing. It does not become one when a report is left out.
        ['a chance in dispute', false, [['a', 48, 1], ['a', 48.1, 2], ['a', 20, 0, true], ['a', 20, 0, false, 'coach-b'], ...held('b', 72, 4)]],
        ['the check does not hold', false, held('a', 48, 4)],
        ['there is no check', false, held('a', 20)],
      ])('%s: %s', (_, expected, reports) => expect(asks(...reports)).toBe(expected));

      test('a baseline with no session, or one with no fault, or a lesson with no end, has no check to rest on a time', () => {
        const timed = [report(['a', 48, 0])];
        const asked = (over: { endedAt?: string | null; before?: BehaviourObservation[] }) => delayRestsOnOneTime(
          { startedAt: at(60), endedAt: over.endedAt === undefined ? ENDED : over.endedAt }, { before: over.before ?? before, after: timed }, timed, WINDOW,
        );
        expect(asked({})).toBe(true);
        expect(asked({ before: [] })).toBe(false);
        expect(asked({ before: session('before', 50, 0, 'mitts') })).toBe(false);
        for (const endedAt of [null, 'not a time', at(59)]) expect(asked({ endedAt })).toBe(false);
      });
    });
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

describe('watching a label', () => {
  // Starts day 40, ends an hour later, looked at day 52. Follow-ups fall due on days 47, 68 and 124. The baseline range is 3 to 4 faults of 4.
  const MADE: Made = { start: 40, before: [4, 3, 4, 4, 3, 4, 4, 4] };
  const ONE = lesson('one', MADE);
  const { pre, post } = readingsOf('one', MADE);
  const later = (day: number, faults: number, id = `later-${day}`) => session(id, day, faults, 'sparring');
  /** One session whose chances are given in order: 1 a fault, 0 a clear chance. */
  const inOrder = (day: number, chances: number[]) => session(`later-${day}`, day, 0, 'sparring').flatMap((reading, index) => (
    index < chances.length ? [{ ...reading, polarity: chances[index] ? 'occurrence' as const : 'counterexample' as const }] : []));

  const countAll = (readings: readonly BehaviourObservation[]) => (
    new Map(['one', 'two'].map((executionId) => [executionId, new Set(readings.map((reading) => reading.observationId))])));

  function watchAny(readings: readonly BehaviourObservation[], over: Partial<Parameters<typeof watchLessonLabel>[0]> = {}, step = watchLessonLabel) {
    const given = over.readings ?? [...pre, ...post, ...readings];
    return step({
      ...SCOPE, improvementDirection: 'decrease', policies, executionId: 'one', lessons: [ONE], asOf: at(60, 2),
      readings: given, counting: countAll(given), savedTakeBacks: new Map(), visitDays: [], ...over,
    });
  }
  function watch(readings: readonly BehaviourObservation[], over: Partial<Parameters<typeof watchLessonLabel>[0]> = {}) {
    const result = watchAny(readings, over);
    if (result.state !== 'watched') throw new Error(JSON.stringify(result));
    return result;
  }
  const week = (result: ReturnType<typeof watch>, number: number) => result.followUps.find((each) => each.week === number)!;

  test('it stands with nothing new, and there is nothing to watch without a label', () => {
    expect(watch([])).toMatchObject({ standing: 'standing', takenBack: [], watchEnded: null, stuck: false, relapsed: [], decision: { label: 'improved_after' } });
    const failed = lesson('one', { after: [4, 4, 4, 4, 4] });
    for (const lessons of [[failed], [{ ...ONE, look: null }]]) {
      expect(watch([], { lessons })).toMatchObject({ standing: 'no_label', followUps: [], recheck: null, decision: { label: null } });
    }
  });

  describe('rule 1 (calls G and K): three faults in a row, back inside the baseline range', () => {
    test('three take it back at the third, two do not', () => {
      const back = watch(inOrder(54, [1, 1, 1]));
      expect(back).toMatchObject({ standing: 'taken_back', relapsed: [] });
      expect(back.takenBack).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', at: at(54, 2 / 60), sessionId: 'later-54' }]);
      expect(watch(inOrder(54, [1, 1])).standing).toBe('standing');
    });

    test('the run carries from one session to the next, and into any setting', () => {
      const mitts = inOrder(56, [1]).map((reading) => ({ ...reading, taskContextKey: 'mitts' }));
      expect(watch([...inOrder(54, [1, 1]), ...mitts]).takenBack).toMatchObject([{ at: at(56) }]);
    });

    test('a clear chance breaks the run', () => {
      expect(watch([...inOrder(54, [1, 1]), ...inOrder(56, [0, 1, 1, 1])]).takenBack).toMatchObject([{ at: at(56, 3 / 60) }]);
      expect(watch([...inOrder(54, [0, 1, 1, 1]).slice(0, 3), ...inOrder(56, [0, 1, 1, 1]).slice(0, 3)]).standing).toBe('standing');
    });

    test('a fault in a session better than the range does not count, and breaks the run', () => {
      // 3 of 4 is the range's edge and counts; 3 of 5 is better than it.
      expect(watch(inOrder(54, [1, 1, 1, 0])).standing).toBe('taken_back');
      const extra = { ...inOrder(54, [0])[0], observationId: 'later-54-x', observedAt: at(54, 1) };
      expect(watch([...inOrder(54, [1, 1, 1, 0]), extra]).standing).toBe('standing');
      expect(watch([...inOrder(54, [1, 1]), ...inOrder(55, [1, 0]), ...inOrder(56, [1, 1])]).standing).toBe('standing');
    });

    test('an attempt two coaches disagree on is skipped: it neither counts nor breaks the run', () => {
      const [first, second, third, fourth] = inOrder(54, [1, 1, 1, 1]).map((reading, index) => ({ ...reading, opportunityKey: `rep-${index}` }));
      const disagree = { ...second, observationId: 'other-coach', observerAccountId: 'coach-b', polarity: 'counterexample' as const };
      expect(watch([first, second, disagree, third]).standing).toBe('standing');
      expect(watch([first, second, disagree, third, fourth]).takenBack).toMatchObject([{ at: at(54, 3 / 60) }]);
    });

    test('a session before the look, or under way at it, takes nothing back', () => {
      expect(watch(inOrder(51, [1, 1, 1])).standing).toBe('standing');
      const underWay = inOrder(52, [1, 1, 1, 1]).map((reading, index) => ({ ...reading, observedAt: at(52, 1 + (index - 1) / 60 + 0.01) }));
      expect(Date.parse(underWay[0].observedAt)).toBeLessThan(Date.parse(at(52, 1)));
      expect(watch(underWay).standing).toBe('standing');
    });

    test('a session with a reading at the very moment of the look takes nothing back', () => {
      const look = Date.parse(at(52, 1));
      const from = (offset: number) => inOrder(52, [1, 1, 1, 1]).map((reading, index) => ({ ...reading, observedAt: new Date(look + offset + index * 60_000).toISOString() }));
      expect(ONE.look!.evaluation.evaluatedAt).toBe(at(52, 1));
      expect(watch(from(0)).standing).toBe('standing');
      expect(watch(from(1)).standing).toBe('taken_back');
    });

    test('a revised reading is read as revised, and interleaved sessions in the order of time', () => {
      const [first, second, third] = inOrder(54, [1, 1, 1]);
      const revised = { ...third, observationId: 'revised', supersedesObservationId: third.observationId, polarity: 'counterexample' as const };
      expect(watch([first, second, third, revised]).standing).toBe('standing');
      // Two sessions at once: clear chances of one fall between the faults of the other.
      const inner = inOrder(54, [1, 0, 1, 1]).map((reading, index) => ({ ...reading, sessionId: 'inner', observationId: `inner-${index}`, observedAt: at(54, (2 * index + 1) / 60) }));
      const outer = inOrder(54, [1, 1, 0, 1]).map((reading, index) => ({ ...reading, observedAt: at(54, (2 * index) / 60) }));
      expect(watch([...inner, ...outer]).takenBack[0]).toMatchObject({ at: at(54, 2 / 60) });
    });

    test('chances run in the order of time, however a time is written', () => {
      const chances = inOrder(54, [1, 0, 1, 1]);
      const offset = `${new Date(Date.parse(chances[1].observedAt) - 4 * 3_600_000).toISOString().slice(0, 19)}-04:00`;
      expect(Date.parse(offset)).toBe(Date.parse(chances[1].observedAt));
      expect(watch(chances.map((reading, index) => (index === 1 ? { ...reading, observedAt: offset } : reading))).standing).toBe('standing');
    });

    test('a reading that does not count takes nothing back, and still shows the session was under way at the look', () => {
      const all = [...pre, ...post];
      const bad = inOrder(54, [1, 1, 1]);
      expect(watch(bad, { counting: countAll(all) }).standing).toBe('standing');
      const early = { ...bad[0], observationId: 'early', observedAt: at(51.9) };
      expect(watch([early, ...bad], { counting: countAll([...all, ...bad]) }).standing).toBe('standing');
    });

    test('call J: good readings afterwards do not bring it back', () => {
      const good = [56, 57, 58, 59].flatMap((day) => later(day, 0));
      expect(watch([...later(54, 4), ...good]).standing).toBe('taken_back');
    });

    test('a session under way at the look breaks no run after it', () => {
      const under = (id: string, day: number, hour: number) => ({ ...later(54, 0)[0], observationId: id, sessionId: 'under', observedAt: at(day, hour) });
      expect(watch([...inOrder(54, [1, 1, 1]), under('before', 52, 0.5), under('between', 54, 1.5 / 60)]).standing).toBe('taken_back');
    });

    test('call J: a take-back once saved stays, though the readings behind it no longer count', () => {
      const look = countAll([...pre, ...post]);
      const bad = later(54, 4);
      const [before] = watch(bad).takenBack;
      expect(watch(bad, { counting: look }).standing).toBe('standing');
      const savedTakeBacks = new Map([['one', [before]]]);
      expect(watch(bad, { counting: look, savedTakeBacks })).toMatchObject({ standing: 'taken_back', takenBack: [before], stuck: false, recheck: null });
      // Found again, it is listed once, with nothing else a stored row holds; one from after asOf has not happened yet.
      const row = { ...before, savedBy: 'coach-a' };
      expect(watch(bad, { savedTakeBacks: new Map([['one', [row]]]) }).takenBack).toEqual([before]);
      expect(watch(bad, { savedTakeBacks, asOf: at(53) }).standing).toBe('standing');
      expect(watch(bad, { counting: look, savedTakeBacks, asOf: before.at }).standing).toBe('taken_back');
    });

    describe('call O: a correction of what a take-back rested on', () => {
      const all = [...pre, ...post];
      const bad = later(54, 4);
      const saving = (readings: readonly BehaviourObservation[], over = {}) => new Map([['one', watch(readings, over).takenBack]]);
      const revise = (of: BehaviourObservation, polarity: 'occurrence' | 'counterexample') => (
        { ...of, observationId: `${of.observationId}-revised`, supersedesObservationId: of.observationId, polarity });

      test('it names every reading of the sessions from the baseline window to its own, and whether each counted', () => {
        const uncounted = { ...bad[3], observationId: 'uncounted', observedAt: at(54, 0.5) };
        const [saved] = watch([...later(53, 0), ...bad, uncounted, ...later(56, 0)], { counting: countAll([...all, ...later(53, 0), ...bad, ...later(56, 0)]) }).takenBack;
        expect(saved.restedOn.map((each) => each.observationId).sort()).toEqual([...all, ...later(53, 0), ...bad, uncounted].map((each) => each.observationId).sort());
        expect(saved.restedOn.filter((each) => !each.counted)).toEqual([{ observationId: 'uncounted', sessionId: 'later-54', counted: false }]);
      });

      test('the second of four faults revised to a clear chance: the label stands again', () => {
        const savedTakeBacks = saving(bad);
        expect(watch([...bad, revise(bad[1], 'counterexample')], { savedTakeBacks })).toMatchObject({ standing: 'standing', takenBack: [] });
        // Still a fault when it was filed again: still a relapse. Taken out altogether: three faults are left.
        expect(watch([...bad, revise(bad[1], 'occurrence')], { savedTakeBacks }).standing).toBe('taken_back');
        expect(watch(bad.slice(0, 3), { savedTakeBacks: saving(bad.slice(0, 3)) }).standing).toBe('taken_back');
        expect(watch(bad.slice(1, 3), { savedTakeBacks: saving(bad.slice(0, 3)) }).standing).toBe('standing');
      });

      test('after a correction the untouched readings keep the verdict they had, so lost calibration clears no relapse', () => {
        const savedTakeBacks = saving(bad);
        const same = revise(bad[3], 'occurrence');
        expect(watch([...bad, same], { savedTakeBacks, counting: countAll(all) })).toMatchObject({ standing: 'taken_back', takenBack: [{ at: at(54, 2 / 60) }] });
        // A revision has today's verdict: one that counts can clear it, though nothing else counts any more.
        const clear = revise(bad[1], 'counterexample');
        expect(watch([...bad, clear], { savedTakeBacks, counting: countAll([...all, clear]) }).standing).toBe('standing');
        // One that did not count then does not start to count now.
        const uncounted = { ...bad[0], observationId: 'uncounted', observedAt: at(54, -0.1), polarity: 'counterexample' as const };
        const then = saving([uncounted, ...bad.slice(0, 3)], { counting: countAll([...all, ...bad]) });
        const again = [uncounted, ...bad.slice(0, 2), bad[2], revise(bad[2], 'occurrence')];
        const [redone] = watch(again, { savedTakeBacks: then }).takenBack;
        expect(redone.restedOn.find((each) => each.observationId === 'uncounted')!.counted).toBe(false);
      });

      test('a reading coded late, anywhere in those sessions, is a correction', () => {
        const three = [bad[0], bad[1], { ...bad[2], observedAt: at(54, 3 / 60) }];
        const savedTakeBacks = saving(three);
        const late = (hour: number, over: Partial<BehaviourObservation> = {}) => (
          { ...bad[0], observationId: 'late', observedAt: at(54, hour), polarity: 'counterexample' as const, ...over });
        // Between the second and the third fault: no run.
        expect(watch([...three, late(2 / 60)], { savedTakeBacks })).toMatchObject({ standing: 'standing', takenBack: [] });
        // In a session of its own between two faults: no run either.
        expect(watch([...three, late(2 / 60, { sessionId: 'another' })], { savedTakeBacks }).standing).toBe('standing');
        // Before the first fault, or after the last, enough of them take the session out of the range.
        for (const hour of [-0.2, 0.2]) {
          const many = Array.from({ length: 7 }, (_unused, index) => late(hour, { observationId: `late-${index}` }));
          expect(watch([...three, ...many], { savedTakeBacks }).standing).toBe('standing');
          expect(watch([...three, ...many], { savedTakeBacks, counting: countAll([...all, ...three]) }).standing).toBe('taken_back');
        }
        // One that shows the session began before the look: it is no longer the watch's.
        expect(watch([...three, late(0, { observedAt: at(52, 0.5) })], { savedTakeBacks }).standing).toBe('standing');
        // One in a later session changes nothing.
        expect(watch([...three, late(0, { observedAt: at(55), sessionId: 'after' })], { savedTakeBacks }).takenBack).toEqual(savedTakeBacks.get('one'));
      });

      test('a reading coded late in a baseline session is a correction too: it is worked out again', () => {
        const late = { ...pre[0], observationId: 'late' };
        const [again] = watch([...bad, late], { savedTakeBacks: saving(bad) }).takenBack;
        expect(again.restedOn.map((each) => each.observationId)).toContain('late');
        expect(again).toMatchObject({ rule: 'FAULTS_IN_A_ROW', at: at(54, 2 / 60) });
      });

      test('every session a relapse shows in is named, so correcting the first hides no later one, whoever still counts', () => {
        const second = later(58, 4);
        const savedTakeBacks = saving([...bad, ...second]);
        expect(savedTakeBacks.get('one')!.map((each) => each.sessionId)).toEqual(['later-54', 'later-58']);
        const corrected = [...bad, ...second, revise(bad[1], 'counterexample'), revise(bad[2], 'counterexample')];
        expect(watch(corrected, { savedTakeBacks, counting: countAll([...all, ...corrected.slice(8)]) }).takenBack.map((each) => each.sessionId)).toEqual(['later-58']);
      });

      test('two dropped together are each worked out on their own verdicts, in either order', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const one = lesson('one', flat);
        const faults = inOrder(57, [1, 1, 1]);
        const rest = [55, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]));
        const [first] = watch([], { lessons: [one], readings: [...before, ...after, ...faults], asOf: at(58) }).takenBack;
        const over = { lessons: [one], readings: [...before, ...after, ...faults, ...rest], counting: countAll([...before, ...after, ...rest]), asOf: at(71) };
        const [effect] = watch([], over).takenBack;
        expect([first.rule, effect.rule]).toEqual(['FAULTS_IN_A_ROW', 'EFFECT_RULE_FAILS']);
        for (const both of [[first, effect], [effect, first]]) {
          const result = watch([], { ...over, lessons: [{ ...one, endedAt: at(43, 1) }], savedTakeBacks: new Map([['one', both]]) });
          expect(result.takenBack.map((each) => [each.rule, each.sessionId])).toEqual([['FAULTS_IN_A_ROW', 'later-57']]);
        }
      });

      test('a corrected look moves what is after it: a relapse before the new one is none', () => {
        const looked = { ...ONE, look: { ...ONE.look!, evaluation: { ...ONE.look!.evaluation, evaluatedAt: at(55) } } };
        expect(watch(bad, { lessons: [looked], savedTakeBacks: saving(bad) })).toMatchObject({ standing: 'standing', takenBack: [] });
      });

      test('a baseline session that stopped counting still sets the range the relapse was found in', () => {
        // Day 54 is as bad as the best baseline sessions, 3 faults of 4. Those stop counting, and the look, run again, leaves them out.
        const relapse = inOrder(54, [1, 1, 1, 0]);
        const savedTakeBacks = saving(relapse);
        expect(savedTakeBacks.get('one')).toHaveLength(1);
        const compared = ONE.look!.evaluation.compared!;
        const best = new Set(compared.before.filter((each) => each.polarity === 'counterexample').map((each) => each.sessionId));
        const without = { ...ONE, look: { ...ONE.look!, evaluation: { ...ONE.look!.evaluation, compared: { ...compared, before: compared.before.filter((each) => !best.has(each.sessionId)) } } } };
        const counting = countAll([...all, ...relapse].filter((each) => !best.has(each.sessionId)));
        expect(watch(relapse, { lessons: [without], counting }).standing).toBe('standing');
        expect(watch(relapse, { lessons: [without], counting, savedTakeBacks }).standing).toBe('taken_back');
        // Counting again, while the look has not been run again: still so.
        expect(watch(relapse, { lessons: [without], savedTakeBacks }).standing).toBe('taken_back');
      });

      /** A lesson whose baseline is 4 faults of 4 throughout, but for the clear chances named here by session. */
      const allBut = (sessions: number, clear: Record<string, number>) => {
        const made: Made = { start: 40, before: Array(sessions).fill(4) };
        const { pre: before, post: after } = readingsOf('one', made);
        const isClear = (id: string) => Object.entries(clear).some(([sessionId, count]) => Array.from({ length: count }, (_unused, index) => `${sessionId}-${index}`).includes(id));
        const mark = <T extends { observationId: string; polarity: BehaviourObservation['polarity'] }>(each: T): T => (isClear(each.observationId) ? { ...each, polarity: 'counterexample' } : each);
        const one = lesson('one', made);
        const compared = one.look!.evaluation.compared!;
        const without = (sessionId: string | null) => ({ ...one, look: { ...one.look!, evaluation: { ...one.look!.evaluation, compared: { ...compared, before: compared.before.filter((each) => each.sessionId !== sessionId).map(mark) } } } });
        return { before: before.map(mark), after, without };
      };

      test('when another lesson\'s start is not known, only the relapse that was saved is told, not one in a new session', () => {
        const undated = { ...lesson('two', { start: 100 }), startedAt: 'unreadable' };
        const over = { lessons: [ONE, undated], savedTakeBacks: saving(bad) };
        expect(watch([...bad, ...later(58, 4)], over).takenBack.map((each) => each.sessionId)).toEqual(['later-54']);
      });

      test('a baseline session that a corrected start puts after the lesson leaves the baseline', () => {
        const last = 'one-pre-7';
        const { before, after, without } = allBut(8, { [last]: 1 });
        const readings = [...before, ...after, ...inOrder(54, [1, 1, 1, 0])];
        const { saved } = watch([], { lessons: [without(null)], readings });
        expect(saved).toHaveLength(1);
        const first = Date.parse(before.find((each) => each.sessionId === last)!.observedAt);
        const moved = { ...without(last), startedAt: new Date(first - 60_000).toISOString() };
        expect(watch([], { lessons: [moved], readings, savedTakeBacks: new Map([['one', saved]]) })).toMatchObject({ standing: 'standing', takenBack: [] });
      });

      test('and it is back in the baseline when the start is corrected back, though who counts has changed by then', () => {
        const last = 'one-pre-7';
        const { before, after, without } = allBut(8, { [last]: 1 });
        const readings = [...before, ...after, ...inOrder(54, [1, 1, 1, 0])];
        const { saved } = watch([], { lessons: [without(null)], readings });
        // Under way at the corrected start: a session on both sides is in neither, if only by its last chance, or by one that does not count.
        const its = before.filter((each) => each.sessionId === last);
        const atLast = { ...without(last), startedAt: its[3].observedAt };
        expect(watch([], { lessons: [atLast], readings, savedTakeBacks: new Map([['one', saved]]) }).standing).toBe('standing');
        const extra = { ...its[3], observationId: 'uncounted', observedAt: at(39) };
        const after39 = { ...without(last), startedAt: at(39) };
        const withExtra = { lessons: [after39], readings: [...readings, extra], counting: countAll(readings), savedTakeBacks: new Map([['one', saved]]) };
        expect(watch([], withExtra).standing).toBe('standing');
        expect(watch([], { ...withExtra, readings }).standing).toBe('taken_back');
        const second = Date.parse(before.filter((each) => each.sessionId === last)[1].observedAt);
        const moved = { ...without(last), startedAt: new Date(second).toISOString() };
        const between = watch([], { lessons: [moved], readings, savedTakeBacks: new Map([['one', saved]]) });
        expect(between).toMatchObject({ standing: 'standing', takenBack: [] });
        const counting = countAll(readings.filter((each) => each.sessionId !== last));
        expect(watch([], { lessons: [without(last)], readings, counting, savedTakeBacks: new Map([['one', between.saved]]) }).standing).toBe('taken_back');
      });

      test('an attempt two coaches read stays in the baseline when one reading is removed and the other stops counting', () => {
        const shared = 'one-pre-3';
        const { before, after, without } = allBut(8, { [shared]: 1 });
        const mine = before.map((each) => (each.sessionId === shared ? { ...each, opportunityKey: `key-${each.observationId}` } : each));
        const clear = mine.find((each) => each.sessionId === shared && each.polarity === 'counterexample')!;
        const other = { ...clear, observationId: 'z-other', observerAccountId: 'coach-b' };
        const kept = [...mine.filter((each) => each !== clear), ...after, ...inOrder(54, [1, 1, 1, 0])];
        const looked = without(null);
        const { saved } = watch([], { lessons: [looked], readings: [...kept, clear, other] });
        expect(saved).toHaveLength(1);
        const { evaluation } = looked.look;
        const gone = { ...looked, look: { ...looked.look, evaluation: { ...evaluation, compared: { ...evaluation.compared, before: evaluation.compared.before.filter((each) => each.observationId !== clear.observationId) } } } };
        expect(watch([], { lessons: [gone], readings: [...kept, other], counting: countAll(kept), savedTakeBacks: new Map([['one', saved]]) }).standing).toBe('taken_back');
      });

      test('the first baseline session stays when it stops counting, and an attempt two coaches agree on counts once in it', () => {
        const early = 'one-pre-0';
        const { before, after, without } = allBut(8, { [early]: 1 });
        const mine = before.map((each) => (each.sessionId === early ? { ...each, opportunityKey: `key-${each.observationId}` } : each));
        // Coach b agrees on the three faults: 3 of 4 still, not 6 of 7.
        const agreed = mine.filter((each) => each.sessionId === early && each.polarity === 'occurrence').map((each) => ({ ...each, observationId: `z-${each.observationId}`, observerAccountId: 'coach-b' }));
        const readings = [...mine, ...agreed, ...after, ...inOrder(54, [1, 1, 1, 0])];
        const { standing: then, saved } = watch([], { lessons: [without(null)], readings });
        expect(then).toBe('taken_back');
        const counting = countAll(readings.filter((each) => each.sessionId !== early));
        expect(watch([], { lessons: [without(early)], readings, counting, savedTakeBacks: new Map([['one', saved]]) }).standing).toBe('taken_back');
      });

      test('a session older than the look\'s baseline is no part of it, and is not named: it has no verdict yet', () => {
        // Day 10 is 1 fault of 4 and outside the 84 days the look was given: day 54, at 2 of 4, would be inside a range that took it in.
        const old = session('old', 10, 1, 'mitts');
        const bad54 = inOrder(54, [1, 1, 1, 0, 0]);
        const { before, after, without } = allBut(8, {});
        const result = watch([], { lessons: [without(null)], readings: [...old, ...before, ...after, ...bad54, ...later(56, 4)] });
        expect(result.takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
        expect(result.saved[0].restedOn.some((each) => each.sessionId === 'old')).toBe(false);
        // Nor is it in the baseline at the next ask.
        const again = { lessons: [without(null)], readings: [...old, ...before, ...after, ...bad54, ...later(56, 4)], savedTakeBacks: new Map([['one', result.saved]]) };
        expect(watch([], again).takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
        // Nor is a session that began before the window, whatever part of it lies inside.
        const partly = { ...without(null), look: { ...without(null).look, baselineFrom: old[2].observedAt } };
        expect(watch([], { ...again, lessons: [partly], savedTakeBacks: new Map() }).takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
      });

      test('the 84 days, counted back from the last session coded before the lesson: a session coded late moves an old one out, and who counts does not', () => {
        // The old session, 2 faults of 4, is on the 84th gym day before day 38, and the 85th before day 39.
        const old = session('old', -46, 2, 'mitts');
        const eight = [4, 4, 3, 3, 4, 4, 3, 4].flatMap((faults, index) => session(`one-pre-${index}`, 24 + 2 * index, faults, 'mitts'));
        const late = session('late', 39, 4, 'mitts');
        const five = [...inOrder(54, [1, 1, 1, 0]), { ...inOrder(54, [0])[0], observationId: 'fifth', observedAt: at(54, 4 / 60) }];
        const ask = (before: readonly BehaviourObservation[], over: { readonly out?: ReadonlySet<string>; readonly saved?: readonly LessonTakeBack[]; readonly more?: readonly BehaviourObservation[] } = {}) => {
          const readings = [...before, ...post, ...five, ...(over.more ?? [])];
          // The gym's midnight, in February: the calibration gives no verdict to a reading before it (patterns/lessonCalibration.ts).
          const lastDay = before.map((each) => each.observedAt.slice(0, 10)).sort().at(-1)!;
          const baselineFrom = new Date(Date.parse(lastDay) - 84 * DAY + 5 * 3_600_000).toISOString();
          const counts = (each: BehaviourObservation) => !over.out?.has(each.sessionId) && each.observedAt >= baselineFrom;
          const evaluation = evaluate('one', MADE, before.filter(counts));
          expect(evaluation.eligible).toBe(true);
          return watch([], { lessons: [withLook(ONE, { evaluation, baselineFrom })], readings, counting: countAll(readings.filter(counts)), savedTakeBacks: new Map([['one', over.saved ?? []]]) });
        };
        const [first, corrected] = [ask([...old, ...eight]), ask([...old, ...eight, ...late])];
        expect([first.standing, corrected.standing]).toEqual(['taken_back', 'standing']);
        // Handed what was saved, the corrected record reads the same as with nothing saved.
        const second = ask([...old, ...eight, ...late], { saved: first.saved });
        expect(second).toMatchObject({ standing: 'standing', takenBack: [] });
        // The late session removed again: the window is back, and so is the relapse.
        expect(ask([...old, ...eight], { saved: second.saved }).standing).toBe('taken_back');
        // The other way first: with the late session there, only a full relapse is saved. Without it, the older session is in and counts.
        const more = later(56, 4);
        const narrow = ask([...old, ...eight, ...late], { more });
        expect(narrow.takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
        expect(ask([...old, ...eight], { more, saved: narrow.saved }).takenBack.map((each) => each.sessionId)).toEqual(['later-54', 'later-56']);
        // Only who counts changes: the old session, the last one before the lesson, or the relapse itself.
        for (const out of ['old', 'one-pre-7', 'later-54']) {
          expect(ask([...old, ...eight], { saved: first.saved, out: new Set([out]) }).takenBack).toEqual(first.takenBack);
          expect(ask([...old, ...eight, ...late], { saved: second.saved, out: new Set([out === 'one-pre-7' ? 'late' : out]) }).standing).toBe('standing');
        }
      });

      test('with every session left in the window named as not counting, there is no range, so it is refused and never reads as standing', () => {
        // Coach a's five sessions count at the save, coach b's five later ones do not.
        const [mine, theirs] = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]].map((each) => new Set(each.map((index) => `one-pre-${index}`)));
        const { before, after, without } = allBut(10, {});
        const readings = [...before, ...after, ...bad];
        const looked = (gone: ReadonlySet<string>, baselineFrom: string) => {
          const { look } = without(null);
          const compared = { ...look.evaluation.compared!, before: look.evaluation.compared!.before.filter((each) => !gone.has(each.sessionId)) };
          return { ...ONE, look: { ...look, baselineFrom, evaluation: { ...look.evaluation, compared } } };
        };
        const countingBut = (gone: ReadonlySet<string>) => countAll(readings.filter((each) => !gone.has(each.sessionId)));
        const first = watch([], { lessons: [looked(theirs, before[0].observedAt)], readings, counting: countingBut(theirs) });
        expect(first.standing).toBe('taken_back');
        // The window moves past all of coach a's, and by then only coach b counts.
        const moved = { lessons: [looked(mine, before[20].observedAt)], readings, counting: countingBut(mine) };
        expect(watch([], moved).standing).toBe('taken_back');
        expect(watchAny([], { ...moved, savedTakeBacks: new Map([['one', first.saved]]) })).toEqual({ state: 'refused', reasons: ['NO_BASELINE_SESSION_COUNTS'], about: ['one'] });
      });

      test('a correction that moves the window is followed both ways, whoever counts by then', () => {
        const early = 'one-pre-0';
        const { before, after, without } = allBut(9, { [early]: 2 });
        // Day 54 is 3 faults of 5: worse than the first session, better than every other.
        const readings = [...before, ...after, ...inOrder(54, [1, 1, 1, 0]), { ...inOrder(54, [0])[0], observationId: 'fifth', observedAt: at(54, 4 / 60) }];
        const wide = without(null);
        const narrow = { ...without(early), look: { ...without(early).look, baselineFrom: before.find((each) => each.sessionId === 'one-pre-1')!.observedAt } };
        const lapsed = countAll(readings.filter((each) => each.sessionId !== early));
        const first = watch([], { lessons: [wide], readings });
        expect(first.standing).toBe('taken_back');
        // A session coded late nearer the start moves the window past the first one: the range no longer reaches day 54.
        const second = watch([], { lessons: [narrow], readings, savedTakeBacks: new Map([['one', first.saved]]) });
        expect(second).toMatchObject({ standing: 'standing', takenBack: [] });
        // Moved back, it is in again, though its coach no longer counts and the look, run again, leaves it out.
        const leftOut = { ...without(early), look: { ...without(early).look, baselineFrom: wide.look.baselineFrom } };
        expect(watch([], { lessons: [leftOut], readings, counting: lapsed, savedTakeBacks: new Map([['one', second.saved]]) }).standing).toBe('taken_back');
      });

      test('a baseline that a correction widens takes in what had no verdict before, for the effect rule too', () => {
        // Eight sessions of 2 faults of 4, and seven older ones of 4 of 4 that the first look's window leaves out.
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const older = Array.from({ length: 7 }, (_unused, index) => session(`older-${index}`, 10 + 2 * index, 4, 'mitts')).flat();
        const readings = [...older, ...before, ...after, ...[56, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]))];
        const one = lesson('one', flat);
        const counting = countAll(readings.filter((each) => !older.includes(each)));
        const first = watch([], { lessons: [one], readings, counting, asOf: at(71) });
        expect(first.takenBack.map((each) => each.week)).toEqual([4]);
        const compared = one.look!.evaluation.compared!;
        const wide = withLook(one, { baselineFrom: older[0].observedAt, evaluation: { ...one.look!.evaluation, compared: { ...compared, before: [...older, ...compared.before] } } });
        const over = { lessons: [wide], readings, asOf: at(71) };
        expect(watch([], over)).toMatchObject({ standing: 'standing', takenBack: [] });
        const second = watch([], { ...over, savedTakeBacks: new Map([['one', first.saved]]) });
        expect(second).toMatchObject({ standing: 'standing', takenBack: [] });
        // Named from then on: once seen in the window, it keeps its verdict.
        const kept = watch([], { ...over, lessons: [one], counting, savedTakeBacks: new Map([['one', second.saved]]) });
        expect(kept.saved[0].restedOn.filter((each) => each.sessionId.startsWith('older-')).map((each) => each.counted)).toEqual(Array(28).fill(true));
      });

      test('a reading in a session after the last saved take-back has today\'s verdict', () => {
        const readings = [...bad, ...later(56, 0), ...later(58, 4)];
        const first = watch([...bad, ...later(56, 0)], { asOf: at(57) });
        const counting = countAll([...all, ...bad, ...later(56, 0)]);
        const second = watch(readings, { savedTakeBacks: new Map([['one', first.saved]]) });
        expect(second.takenBack.map((each) => each.sessionId)).toEqual(['later-54', 'later-58']);
        expect(watch(readings, { counting, savedTakeBacks: new Map([['one', first.saved]]) }).takenBack.map((each) => each.sessionId)).toEqual(['later-54']);
        // Day 56 was coded by then, but no saved one reaches it.
        expect(first.saved.flatMap((each) => each.restedOn).some((each) => each.sessionId === 'later-56')).toBe(false);
        expect(watch([...bad, ...later(56, 0)], { asOf: at(57), savedTakeBacks: new Map([['one', first.saved]]) }).saved).toEqual(first.saved);
      });

      test('a look that compared part of a session begun before its window is out of date: the watch would set another baseline against it', () => {
        // Two clear chances before the window, then four inside it. The look was given only what is inside.
        const edge = [...inOrder(10, [0, 0]), ...inOrder(10, [0, 1, 1, 1]).map((each, index) => ({ ...each, observationId: `inside-${index}`, observedAt: at(10, (index + 2) / 60) }))];
        const { before, after, without } = allBut(12, {});
        const made: Made = { start: 40, before: Array(12).fill(4) };
        const looked = (first: readonly BehaviourObservation[]) => {
          const evaluation = evaluate('one', made, [...first, ...before]);
          expect(evaluation.eligible).toBe(true);
          return [withLook(without(null), { evaluation, baselineFrom: first[0].observedAt })];
        };
        const lessons = looked(edge.slice(2));
        const readings = [...edge, ...before, ...after];
        const refused = { state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: ['one'] };
        expect(watchAny([], { lessons, readings })).toEqual(refused);
        // Whether or not the part outside counts.
        expect(watchAny([], { lessons, readings, counting: countAll(readings.slice(2)) })).toEqual(refused);
        // With nothing of it on record from before the window, or all of it inside, the look stands.
        expect(watch([], { lessons, readings: readings.slice(2) }).standing).toBe('standing');
        expect(watch([], { lessons: looked(edge), readings }).standing).toBe('standing');
        // So it does when the one reading outside was a mistake its own coach has since corrected into the window.
        const mistaken = { ...edge[2], observationId: 'mistaken', observedAt: at(10, 1 / 60) };
        const corrected = { ...edge[2], supersedesObservationId: 'mistaken' };
        expect(watch([], { lessons, readings: [mistaken, corrected, ...readings.slice(3)] }).standing).toBe('standing');
      });

      test('a look that compared part of a session under way at the lesson\'s start is out of date, on either side of it', () => {
        const readings = [readingsOf('one').pre, readingsOf('one').post].flat();
        const refused = { state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: ['one'] };
        // One more reading of a compared session, on the other side of the start at day 40, that the look was not given.
        const last = readings.find((each) => each.sessionId === 'one-pre-4')!;
        const first = readings.find((each) => each.sessionId === 'one-post-0')!;
        for (const [of, day] of [[last, 40], [first, 39]] as const) {
          const missed = { ...of, observationId: 'missed', observedAt: at(day) };
          for (const counting of [countAll([...readings, missed]), countAll(readings)]) {
            expect(watchAny([], { lessons: [lesson('one')], readings: [...readings, missed], counting })).toEqual(refused);
          }
        }
        expect(watch([], { lessons: [lesson('one')], readings }).standing).toBe('standing');
      });

      test('a session across the start that no look compared refuses nothing, nor does a reading its own coach has since replaced', () => {
        const readings = [readingsOf('one').pre, readingsOf('one').post].flat();
        const across = [39, 40].map((day) => ({ ...readings[0], observationId: `across-${day}`, sessionId: 'across', opportunityKey: `across-${day}`, observedAt: at(day) }));
        expect(watch([], { lessons: [lesson('one')], readings: [...readings, ...across] }).standing).toBe('standing');
        // A compared reading first dated after the start, and corrected.
        const mistaken = { ...readings[0], observationId: 'mistaken', observedAt: at(40) };
        const corrected = { ...readings[0], supersedesObservationId: 'mistaken' };
        expect(watch([], { lessons: [lesson('one')], readings: [mistaken, corrected, ...readings.slice(1)] }).standing).toBe('standing');
      });

      test('nor does a label of two lessons stand when either look did', () => {
        const [one, two] = [lesson('one'), lesson('two', { start: 80 })];
        const readings = [readingsOf('one'), readingsOf('two', { start: 80 })].flatMap((made) => [...made.pre, ...made.post]);
        const over = { executionId: 'two', lessons: [one, two], asOf: at(93) };
        expect(watch([], { ...over, readings }).decision.label).toBe('likely_worked');
        for (const [id, day] of [['one', 29], ['two', 69]] as const) {
          const outside = { ...readings.find((each) => each.sessionId === `${id}-pre-0`)!, observationId: 'outside', observedAt: at(day) };
          expect(watchAny([], { ...over, readings: [outside, ...readings] })).toEqual({ state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: [id] });
        }
      });

      test('of a session across the window\'s start only what lies inside is named, so a wider window reads it whole', () => {
        const edge = inOrder(10, [0, 0, 1, 1]);
        const { before, after, without } = allBut(8, {});
        const readings = [...edge, ...before, ...after, ...inOrder(54, [1, 1, 1, 0]), ...later(56, 4)];
        const from = (baselineFrom: string) => ({ ...without(null), look: { ...without(null).look, baselineFrom } });
        const first = watch([], { lessons: [from(edge[2].observedAt)], readings, counting: countAll(readings.slice(2)) });
        expect(first.takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
        const second = watch([], { lessons: [from(edge[2].observedAt)], readings, counting: countAll(readings.slice(2)), savedTakeBacks: new Map([['one', first.saved]]) });
        // 2 faults of 4 when whole: day 54 is inside the range.
        const wide = watch([], { lessons: [from(edge[0].observedAt)], readings, savedTakeBacks: new Map([['one', second.saved]]) });
        expect(wide.takenBack.map((each) => each.sessionId)).toEqual(['later-54', 'later-56']);
      });

      test('a baseline session before the first that counted is named too, so it does not join when it starts to count', () => {
        // The first session does not count. The best that does is 3 faults of 4, so day 54 is inside the range.
        const early = 'one-pre-0';
        const { before, after, without } = allBut(9, { [early]: 3, 'one-pre-4': 1 });
        const readings = [...before, ...after, ...inOrder(54, [1, 1, 1, 0])];
        const { saved } = watch([], { lessons: [without(early)], readings, counting: countAll(readings.filter((each) => each.sessionId !== early)) });
        expect(saved).toHaveLength(1);
        expect(saved[0].restedOn.filter((each) => each.sessionId === early).map((each) => each.counted)).toEqual(Array(4).fill(false));
        // Counting now, and in the look run again: what it names is as it was.
        expect(watch([], { lessons: [without(null)], readings, savedTakeBacks: new Map([['one', saved]]) })).toMatchObject({ standing: 'taken_back', saved });
      });

      test('the effect rule is read again at its own follow-up only, on its own verdicts', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const one = lesson('one', flat);
        const some = (days: number[]) => days.flatMap((day) => inOrder(day, [0, 1, 1, 0]));
        const base = [...before, ...after];
        const upToWeekFour = [...base, ...some([56, 60, 64, 67, 70])];
        const over = { lessons: [one], readings: upToWeekFour, asOf: at(71) };
        const [saved] = watch([], over).takenBack;
        expect(saved).toMatchObject({ rule: 'EFFECT_RULE_FAILS', week: 4, sessionId: 'later-70' });
        const savedTakeBacks = new Map([['one', [saved]]]);
        // One more reading in its sessions, and the outcome is the same: it stands, with that reading named, whoever still counts.
        const added = { ...inOrder(60, [1])[0], observationId: 'added' };
        const gained = { ...over, readings: [...upToWeekFour, added], savedTakeBacks };
        for (const counting of [countAll(gained.readings), countAll(base)]) {
          const { takenBack } = watch([], { ...gained, counting });
          expect(takenBack.map((each) => [each.rule, each.week, each.sessionId])).toEqual([['EFFECT_RULE_FAILS', 4, 'later-70']]);
          expect(takenBack[0].restedOn.map((each) => each.observationId)).toContain('added');
        }
        // Week 4 no longer fails. Week 12 does, with the last session of week 4, which stopped counting since: it was named, so it still does.
        const clear = some([56, 60, 64, 67, 70]).map((reading) => revise(reading, 'counterexample'));
        const twelve = some([110, 115, 120, 125]);
        const all12 = [...upToWeekFour, ...clear, ...twelve];
        const now = { ...over, readings: all12, asOf: at(126), savedTakeBacks, counting: countAll([...base, ...twelve]) };
        expect(watch([], now).takenBack.filter((each) => each.week !== null).map((each) => each.week)).toEqual([12]);
        expect(watch([], { ...now, savedTakeBacks: new Map() }).standing).toBe('standing');
        // It is read as usual, with today's verdicts.
        const usual = watch([], { ...now, readings: [...all12, ...some([105])], counting: countAll([...base, ...twelve, ...some([105])]) });
        expect(usual.takenBack.filter((each) => each.rule === 'EFFECT_RULE_FAILS').map((each) => each.week)).toEqual([12]);
      });

      test('a reading first seen when it did not count is not counted later either, for either rule', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const one = lesson('one', flat);
        const faults = inOrder(57, [1, 1, 1]);
        const rest = [55, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]));
        const readings = [...before, ...after, ...faults, ...rest];
        const then = watch([], { lessons: [one], readings, counting: countAll([...before, ...after, ...rest]), asOf: at(71) }).takenBack;
        expect(then.map((each) => each.rule)).toEqual(['EFFECT_RULE_FAILS']);
        // Day 57 counts now, and the end was corrected. Only the record moves a take-back, so day 57 starts none.
        const now = watch([], { lessons: [{ ...one, endedAt: at(43, 1) }], readings, asOf: at(71), savedTakeBacks: new Map([['one', then]]) });
        expect(now.takenBack).toEqual([]);
      });

      test('faults in a row are read again up to where they were found, a session coded late included, and not past it', () => {
        const run = [...inOrder(54, [1, 1]), ...inOrder(56, [1])];
        const [day55, day58] = [inOrder(55, [1]), inOrder(58, [1])];
        // A fault on day 55 is coded late, and the one on day 56 is corrected: the third in a row is on day 55 now, though the others no longer count.
        const cleared = revise(run[2], 'counterexample');
        const late = { savedTakeBacks: saving(run), counting: countAll([...all, ...day55, cleared]) };
        expect(watch([...run, ...day55, cleared], late).takenBack.map((each) => each.sessionId)).toEqual(['later-55']);
        // The last of three bad sessions is corrected: the two it named before it are left.
        const days = [54, 56, 58].flatMap((day) => later(day, 4));
        const third = saving(days).get('one')!.filter((each) => each.sessionId === 'later-58');
        const mended = later(58, 4).map((reading) => revise(reading, 'counterexample'));
        const left = watch([...days, ...mended], { savedTakeBacks: new Map([['one', third]]), counting: countAll([...all, ...mended]) });
        expect(left.takenBack.map((each) => each.sessionId)).toEqual(['later-54', 'later-56']);
        // The second of four is corrected. The two at the end, which no longer count but were named, and a new one on day 58 are a new three in a row.
        const clear = revise(bad[1], 'counterexample');
        const now = watch([...bad, clear, ...day58], { savedTakeBacks: saving(bad), counting: countAll([...all, clear, ...day58]) });
        expect(now.takenBack.map((each) => each.sessionId)).toEqual(['later-58']);
      });

      test('a baseline session corrected after the look was run again has it worked out again', () => {
        const [with3, with4]: Made[] = [{ start: 40, before: [4, 4, 4, 3, 4, 4, 4, 4] }, { start: 40, before: Array(8).fill(4) }];
        const [then, now] = [readingsOf('one', with3), readingsOf('one', with4)];
        const relapse = inOrder(56, [1, 1, 1, 0]);
        const savedTakeBacks = new Map([['one', watch([], { lessons: [lesson('one', with3)], readings: [...then.pre, ...then.post, ...relapse] }).takenBack]]);
        expect(savedTakeBacks.get('one')).toHaveLength(1);
        // The clear chance of that baseline session is filed again as a fault, under a new id.
        const old = then.pre.find((reading) => reading.polarity === 'counterexample')!;
        const again = lesson('one', with4);
        const ids = (readings: readonly { observationId: string }[]) => readings.map((reading) => reading.observationId);
        expect(ids(now.pre)).toEqual(ids(then.pre));
        const compared = again.look!.evaluation.compared!;
        const renamed = { ...again, look: { ...again.look!, evaluation: { ...again.look!.evaluation, compared: { ...compared,
          before: compared.before.map((each) => (each.observationId === old.observationId ? { ...each, observationId: `${old.observationId}-revised` } : each)) } } } };
        const readings = [...then.pre, revise(old, 'occurrence'), ...then.post, ...relapse];
        expect(watch([], { lessons: [renamed], readings, savedTakeBacks })).toMatchObject({ standing: 'standing', takenBack: [] });
      });

      test('an end recorded for the first time is no correction', () => {
        const open = { lessons: [{ ...ONE, endedAt: null }] };
        const three = bad.slice(0, 3);
        const savedTakeBacks = saving(three, open);
        expect(savedTakeBacks.get('one')).toHaveLength(1);
        expect(watch(three, { savedTakeBacks }).takenBack).toEqual(savedTakeBacks.get('one'));
        expect(watch(three, { savedTakeBacks, counting: countAll(all) }).takenBack).toEqual(savedTakeBacks.get('one'));
      });

      test('nor does a baseline reading that started to count since change that range', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const full = lesson('one', flat);
        const fault = before.find((reading) => reading.polarity === 'occurrence')!;
        const compared = full.look!.evaluation.compared!;
        const without = { ...full, look: { ...full.look!, evaluation: { ...full.look!.evaluation, compared: { ...compared, before: compared.before.filter((each) => each.observationId !== fault.observationId) } } } };
        // 3 faults of 8 is inside a range that starts at 1 of 3, and outside one that starts at 2 of 4.
        const relapse = session('later-54', 54, 0, 'sparring').flatMap((reading, index) => [
          { ...reading, polarity: index < 3 ? 'occurrence' as const : reading.polarity }, { ...reading, observationId: `more-${index}`, observedAt: at(54, 0.5) },
        ]);
        const readings = [...before, ...after, ...relapse];
        const { takenBack } = watch([], { lessons: [without], readings, counting: countAll(readings.filter((each) => each !== fault)) });
        expect(takenBack).toHaveLength(1);
        expect(watch([], { lessons: [full], readings }).standing).toBe('standing');
        const kept = watch([], { lessons: [full], readings, savedTakeBacks: new Map([['one', takenBack]]) });
        expect(kept.standing).toBe('taken_back');
        expect(kept.saved[0].restedOn.find((each) => each.observationId === fault.observationId)).toMatchObject({ counted: false });
      });

      test('a saved one never hides what the record shows today', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const some = (days: number[], chances: number[]) => days.flatMap((day) => inOrder(day, chances));
        const [four, twelve] = [[56, 60, 64, 67, 70], [110, 114, 118, 122, 126]];
        const over = { lessons: [lesson('one', flat)], asOf: at(130) };
        const weeks = (result: ReturnType<typeof watch>) => result.takenBack.map((each) => each.week);
        // Week 12 fails and is saved. Then week 4 is corrected to fail, and week 12 to clear.
        const first = [...before, ...after, ...some(four, [0, 0, 0, 0]), ...some(twelve, [0, 1, 1, 0])];
        const saved = watch([], { ...over, readings: first }).takenBack;
        expect(saved.map((each) => each.week)).toEqual([12]);
        const worse = some(four, [0, 1, 1, 0]).filter((reading) => reading.polarity === 'occurrence').map((reading) => revise(reading, 'occurrence'));
        const second = [...first, ...worse];
        const savedTakeBacks = new Map([['one', saved]]);
        expect(weeks(watch([], { ...over, readings: second, savedTakeBacks }))).toEqual([4, 12]);
        const clear = some(twelve, [0, 1, 1, 0]).filter((reading) => reading.polarity === 'occurrence').map((reading) => revise(reading, 'counterexample'));
        expect(weeks(watch([], { ...over, readings: [...second, ...clear], savedTakeBacks }))).toEqual([4]);
      });

      describe('takeBacksTogether: one list from several, for the caller to store', () => {
        const named = (counted: boolean, ...ids: string[]) => ids.map((observationId) => ({ observationId, sessionId: 's', counted }));
        const one = (over: Partial<LessonTakeBack>): LessonTakeBack => ({ rule: 'FAULTS_IN_A_ROW', week: null, at: at(54), sessionId: 's', restedOn: named(true, 'a'), ...over });

        test('each once, by its rule, its week and its session, with every reading any of them named', () => {
          const [week4, week12] = [4, 12].map((week) => one({ rule: 'EFFECT_RULE_FAILS', week }));
          const lists = [[one({ restedOn: named(true, 'c', 'a') })], [week12, one({ at: at(60), restedOn: named(true, 'b') }), week4], [one({ sessionId: 't' })]];
          const together = takeBacksTogether([], lists, []);
          // The time is the first one's. Those of one time go by week and session.
          expect(together).toEqual([one({ restedOn: named(true, 'a', 'b', 'c') }), one({ sessionId: 't' }), week4, week12]);
          expect(takeBacksTogether(together, [], [])).toEqual(together);
          expect(takeBacksTogether([...together].reverse(), [...lists].reverse(), lists)).toEqual(together);
          expect(takeBacksTogether([], [], [])).toEqual([]);
        });

        test('a reading keeps the verdict it was first given: the stored one, then the first list\'s', () => {
          const stored = [one({ at: at(56), sessionId: 'later', restedOn: named(false, 'a') }), one({ restedOn: named(true, 'a') })];
          const found = [[one({ restedOn: named(false, 'a', 'b') })], [one({ restedOn: named(true, 'b', 'c') })]];
          expect(takeBacksTogether(stored, found, [])).toEqual([
            one({ restedOn: [...named(true, 'a'), ...named(false, 'b'), ...named(true, 'c')] }), one({ at: at(56), sessionId: 'later', restedOn: named(true, 'a') }),
          ]);
        });

        test('what moved dates alone show is marked until the record as dated shows it, and its verdict gives way', () => {
          const moved = [one({ restedOn: named(false, 'a', 'b') }), one({ at: at(58), sessionId: 'moved', restedOn: named(false, 'b') })];
          const mark = <T extends object>(each: T) => ({ ...each, datesMoved: true as const });
          const first = takeBacksTogether([], [[one({})]], [moved]);
          expect(first).toEqual([one({ restedOn: [...named(true, 'a'), ...named(false, 'b').map(mark)] }), mark(one({ at: at(58), sessionId: 'moved', restedOn: named(false, 'b').map(mark) }))]);
          expect(takeBacksTogether(first, [], [moved])).toEqual(first);
          // All that the judging of the record as dated is told.
          expect(takeBacksAsDated(first)).toEqual([one({})]);
          const found = [[one({}), one({ at: at(58), sessionId: 'moved', restedOn: named(true, 'b') })]];
          expect(takeBacksTogether(first, found, [moved])).toEqual([one({ restedOn: named(true, 'a', 'b') }), found[0][1]]);
        });

        test('a stored value nobody can read is handed back as it is', () => {
          for (const broken of [undefined, null, 'x', [null], [one({ at: 'never' })], [one({ restedOn: [] })], [{ ...one({}), datesMoved: 'yes' }], [one({ restedOn: [{ ...named(true, 'a')[0], datesMoved: false }] as never })]] as never[]) {
            expect(takeBacksTogether(broken, [[one({})]], [[one({})]])).toBe(broken);
            expect(takeBacksAsDated(broken)).toBe(broken);
          }
        });
      });

      describe('only a change to the record moves it, a change in who counts never does', () => {
        const three = [bad[0], bad[1], { ...bad[2], observedAt: at(54, 3 / 60) }];
        const clear = (id: string, hour: number, observerAccountId = 'coach-a') => ({
          ...bad[0], observationId: id, observedAt: at(54, hour), polarity: 'counterexample' as const, observerAccountId });
        /** Asked at each step in turn: what was saved is handed in, and what comes back is stored. */
        const inTurn = (steps: readonly { readonly readings: readonly BehaviourObservation[]; readonly lapsed?: readonly BehaviourObservation[] }[]) => {
          let savedTakeBacks: ReadonlyMap<string, readonly LessonTakeBack[]> = new Map();
          return steps.map(({ readings, lapsed = [] }) => {
            const out = new Set(lapsed);
            const result = watch(readings, { savedTakeBacks, counting: countAll([...all, ...readings.filter((each) => !out.has(each))]) });
            savedTakeBacks = new Map([['one', result.saved]]);
            return result.standing;
          });
        };

        test.each([
          ['the second of four revised', bad, [revise(bad[1], 'counterexample')]],
          ['a clear chance coded late', three, [clear('late', 2 / 60)]],
          ['one coded late by another coach', three, [clear('late', 2 / 60, 'coach-b')]],
          ['the session going on', three, Array.from({ length: 7 }, (_unused, index) => clear(`on-${index}`, 0.2 + index / 60))],
        ])('%s clears it, and it stays cleared when any of them stops counting', (_name, first, change) => {
          const readings = [...first, ...change];
          for (const lapsed of [readings, first, change]) {
            expect(inTurn([{ readings: first }, { readings }, { readings, lapsed }, { readings }, { readings, lapsed }])).toEqual(['taken_back', 'standing', 'standing', 'standing', 'standing']);
          }
          // The other way round: it did not count at first, so it clears nothing when it starts to.
          if (change.length === 1 && change[0].observationId === 'late') {
            expect(inTurn([{ readings: first }, { readings, lapsed: change }, { readings }])).toEqual(['taken_back', 'taken_back', 'taken_back']);
          }
        });

        test('a revision by the same coach keeps the verdict of what it replaces, first seen after the lapse or not', () => {
          const revised = revise(bad[1], 'counterexample');
          const again = revise(revised, 'counterexample');
          const refiled = revise(three[1], 'occurrence');
          expect(inTurn([{ readings: bad }, { readings: [...bad, revised], lapsed: [...bad, revised] }])).toEqual(['taken_back', 'standing']);
          // A revision of a revision, neither seen before.
          expect(inTurn([{ readings: bad }, { readings: [...bad, revised, again], lapsed: [...bad, revised, again] }])).toEqual(['taken_back', 'standing']);
          // Still a fault: still three in a row.
          expect(inTurn([{ readings: three }, { readings: [...three, refiled], lapsed: [...three, refiled] }])).toEqual(['taken_back', 'taken_back']);
        });

        test('after the lapse a new fault that replaces nothing does not count, nor does another coach\'s revision', () => {
          const revised = revise(three[1], 'counterexample');
          const fresh = { ...bad[1], observationId: 'filed-again', observedAt: at(54, 5 / 60) };
          const cleared = [...bad, revise(bad[1], 'counterexample')];
          expect(inTurn([{ readings: bad }, { readings: cleared }, { readings: [...cleared, fresh], lapsed: [fresh] }])).toEqual(['taken_back', 'standing', 'standing']);
          expect(inTurn([{ readings: bad }, { readings: cleared }, { readings: [...cleared, fresh] }])).toEqual(['taken_back', 'standing', 'taken_back']);
          // Another coach's reading revises nothing and has its own verdict: the three faults are still in a row.
          const other = { ...revised, observationId: 'other-coach', observerAccountId: 'coach-b' };
          expect(inTurn([{ readings: three }, { readings: [...three, other], lapsed: [other] }])).toEqual(['taken_back', 'taken_back']);
          expect(inTurn([{ readings: three }, { readings: [...three, other] }])).toEqual(['taken_back', 'standing']);
        });

        test('what comes back to be stored keeps all it named, takes in what is new, and settles', () => {
          const first = watch(bad);
          expect(first.saved).toEqual(first.takenBack);
          const revised = revise(bad[1], 'counterexample');
          const second = watch([...bad, revised], { savedTakeBacks: new Map([['one', first.saved]]) });
          expect(second.takenBack).toEqual([]);
          expect(second.saved.map(({ rule, week: number, at: when, sessionId }) => ({ rule, week: number, at: when, sessionId }))).toEqual(
            [{ rule: 'FAULTS_IN_A_ROW', week: null, at: at(54, 2 / 60), sessionId: 'later-54' }]);
          const ids = second.saved[0].restedOn.map((each) => each.observationId);
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids).toEqual(expect.arrayContaining([bad[1].observationId, revised.observationId]));
          const third = watch([...bad, revised], { savedTakeBacks: new Map([['one', second.saved]]) });
          expect(third.saved).toEqual(second.saved);
          // With no label there is nothing to work out, and what was saved comes back as it was, with no other field.
          const failed = lesson('one', { after: [4, 4, 4, 4, 4] });
          expect(watch([], { lessons: [failed], savedTakeBacks: new Map([['one', first.saved.map((each) => ({ ...each, savedBy: 'coach-a', restedOn: each.restedOn.map((one) => ({ ...one, savedBy: 'coach-a' })) }))]]) }).saved).toEqual(first.saved);
          // One that still holds is not saved twice; a relapse in another session, or by the other rule in the same one, is saved too.
          expect(watch(bad, { savedTakeBacks: new Map([['one', first.saved]]) }).saved).toEqual(first.saved);
          // In time order, so that the same record is stored the same way each time.
          const [late] = watch(later(58, 4)).saved;
          expect(watch([...later(56, 4), ...later(58, 4)], { savedTakeBacks: new Map([['one', [late]]]) }).saved.map((each) => each.sessionId)).toEqual(['later-56', 'later-58']);
          expect(watch([...bad, revised, revise(bad[2], 'counterexample'), ...later(58, 4)], { savedTakeBacks: new Map([['one', first.saved]]) }).saved.map((each) => each.sessionId)).toEqual(['later-54', 'later-58']);
          const flat: Made = { start: 40, before: Array(8).fill(2) };
          const made = readingsOf('one', flat);
          const over = { lessons: [lesson('one', flat)], asOf: at(71), readings: [...made.pre, ...made.post, ...[56, 60, 64, 67].flatMap((day) => inOrder(day, [0, 1, 1, 0])), ...inOrder(70, [1, 1, 1, 0])] };
          const both = watch([], over).saved.filter((each) => each.sessionId === 'later-70');
          expect(both.map((each) => each.week).sort()).toEqual([4, null]);
          for (const one of both) {
            expect(watch([], { ...over, savedTakeBacks: new Map([['one', [one]]]) }).saved.filter((each) => each.sessionId === 'later-70')).toHaveLength(2);
          }
        });

        test('what is coded late in a session of its own, or in its session after every reading there was moved, joins it too', () => {
          const between = { ...clear('between', 2 / 60), sessionId: 'another' };
          expect(inTurn([{ readings: three }, { readings: [...three, between] }, { readings: [...three, between], lapsed: [between] }])).toEqual(['taken_back', 'standing', 'standing']);
          const moved = three.map((reading, index) => ({ ...revise(reading, 'occurrence'), observedAt: at(54, 1 + index / 30) }));
          const amid = clear('amid', 1 + 1 / 60);
          const readings = [...three, ...moved, amid];
          expect(inTurn([{ readings: three }, { readings: [...three, ...moved] }, { readings }, { readings, lapsed: [amid] }])).toEqual(['taken_back', 'taken_back', 'standing', 'standing']);
        });

        test('a second coach\'s earlier reading of a baseline attempt leaves the attempt in the range, before the look is run again', () => {
          const best = pre.filter((reading) => reading.polarity === 'counterexample');
          const keyed = pre.map((reading) => (best.includes(reading) ? { ...reading, opportunityKey: `key-${reading.observationId}` } : reading));
          const second = keyed.filter((reading) => reading.opportunityKey?.startsWith('key-')).map((reading) => ({
            ...reading, observationId: `a-${reading.observationId}`, observerAccountId: 'coach-b', observedAt: new Date(Date.parse(reading.observedAt) - 1000).toISOString() }));
          expect(second.length).toBeGreaterThan(0);
          const relapse = inOrder(54, [1, 1, 1, 0]);
          expect(watch([], { readings: [...keyed, ...second, ...post, ...relapse] }).standing).toBe('taken_back');
        });

        test('a follow-up another session answers after a correction is saved again, so a lapse does not clear it', () => {
          const flat: Made = { start: 40, before: Array(8).fill(2) };
          const { pre: before, post: after } = readingsOf('one', flat);
          const one = lesson('one', flat);
          const [until70, day75] = [[56, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0])), inOrder(75, [0, 1, 1, 0])];
          const whole = [...before, ...after, ...until70, ...day75];
          const first = watch([], { lessons: [one], asOf: at(76), readings: whole }).saved;
          expect(first.map((each) => [each.week, each.sessionId])).toEqual([[4, 'later-70']]);
          const moved = { lessons: [{ ...one, endedAt: at(43, 1) }], asOf: at(76), readings: whole };
          const removed = { lessons: [one], asOf: at(76), readings: [...whole.filter((each) => each.sessionId !== 'later-70'), ...inOrder(55, [0, 1, 1, 0])] };
          for (const over of [moved, removed]) {
            const second = watch([], { ...over, savedTakeBacks: new Map([['one', first]]) });
            expect(second.takenBack.map((each) => [each.week, each.sessionId])).toEqual([[4, 'later-75']]);
            const lapsed = countAll(over.readings.filter((each) => each.sessionId !== 'later-75'));
            const third = watch([], { ...over, savedTakeBacks: new Map([['one', second.saved]]), counting: lapsed });
            expect(third.takenBack.map((each) => [each.week, each.sessionId])).toEqual([[4, 'later-75']]);
            expect(third.saved).toEqual(second.saved);
            // And told though another lesson's start is not known by then.
            const undated = { ...lesson('two', { start: 100 }), startedAt: null };
            const fourth = watch([], { ...over, lessons: [...over.lessons, undated], savedTakeBacks: new Map([['one', first]]) });
            expect(fourth.takenBack.map((each) => [each.week, each.sessionId])).toEqual([[4, 'later-75']]);
          }
        });

        test('a baseline attempt two coaches dispute does not join the range when one of them stops counting', () => {
          const compared = ONE.look!.evaluation.compared!;
          const clearOne = pre.find((reading) => reading.polarity === 'counterexample')!;
          const keyed = { ...clearOne, opportunityKey: 'disputed' };
          const against = { ...keyed, observationId: 'against', observerAccountId: 'coach-b', polarity: 'occurrence' as const };
          const lessonWith = (before: typeof compared.before) => ({ ...ONE, look: { ...ONE.look!, evaluation: { ...ONE.look!.evaluation, compared: { ...compared, before } } } });
          const disputed = lessonWith(compared.before.filter((each) => each.observationId !== clearOne.observationId));
          const readings = [...pre.filter((each) => each !== clearOne), keyed, against, ...post, ...inOrder(54, [1, 1, 1, 0])];
          // The one other session at 3 faults of 4 keeps the range there; without it only the disputed session could.
          const second = pre.filter((reading) => reading.polarity === 'counterexample')[1];
          const flat = readings.map((each) => (each === second ? { ...each, polarity: 'occurrence' as const } : each));
          const solid = lessonWith(disputed.look.evaluation.compared.before.map((each) => (each.observationId === second.observationId ? { ...each, polarity: 'occurrence' as const } : each)));
          const relapse = later(56, 4);
          const { saved, takenBack } = watch([], { lessons: [solid], readings: [...flat, ...relapse] });
          expect(takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
          // Coach b stops counting, and the look, run again, takes the clear chance in: day 54 would be inside that range.
          const taken = lessonWith([...solid.look.evaluation.compared.before, { ...compared.before.find((each) => each.observationId === clearOne.observationId)! }]);
          const counting = countAll([...flat, ...relapse].filter((each) => each.observationId !== 'against'));
          const over = { lessons: [taken], readings: [...flat, ...relapse], counting };
          expect(watch([], over).takenBack.map((each) => each.sessionId)).toEqual(['later-54', 'later-56']);
          expect(watch([], { ...over, savedTakeBacks: new Map([['one', saved]]) }).takenBack.map((each) => each.sessionId)).toEqual(['later-56']);
        });
      });

      test('nothing corrected: it stands as saved, whatever is coded or stops counting later', () => {
        const savedTakeBacks = saving(bad);
        expect(watch([...bad, ...later(56, 0), ...later(57, 0)], { savedTakeBacks, counting: countAll(all) }).takenBack).toEqual(savedTakeBacks.get('one'));
        expect(watch([...bad, ...later(125, 0)], { savedTakeBacks, asOf: at(126) }).takenBack).toEqual(savedTakeBacks.get('one'));
      });

      test('a corrected end moves the follow-ups, so the effect rule is read again', () => {
        const flat: Made = { start: 40, before: Array(8).fill(2) };
        const { pre: before, post: after } = readingsOf('one', flat);
        const one = lesson('one', flat);
        const readings = [...before, ...after, ...[56, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]))];
        const over = { lessons: [one], readings, asOf: at(71) };
        const savedTakeBacks = new Map([['one', watch([], over).takenBack]]);
        expect(savedTakeBacks.get('one')).toMatchObject([{ rule: 'EFFECT_RULE_FAILS' }]);
        expect(savedTakeBacks.get('one')![0].restedOn).toHaveLength(readings.length);
        expect(watch([], { ...over, savedTakeBacks }).standing).toBe('taken_back');
        // The follow-up is read with the same verdicts, so the answer agrees with itself.
        const lapsed = watch([], { ...over, savedTakeBacks, counting: new Map([['one', new Set([...before, ...after].map((each) => each.observationId))]]) });
        expect(lapsed.standing).toBe('taken_back');
        expect(week(lapsed, 4)).toMatchObject({ state: 'not_held', effectRuleFails: true, answeredBy: { sessionId: 'later-70' } });
        // Ended on day 43 after all: week 4 falls due on day 71, after the last session.
        const corrected = { ...one, endedAt: at(43, 1) };
        expect(watch([], { ...over, lessons: [corrected], savedTakeBacks })).toMatchObject({ standing: 'standing', takenBack: [] });
        // One reading of the first of the five sessions revised: read again, and it still fails.
        const [revisedOne] = watch([], { ...over, readings: [...readings, revise(inOrder(56, [0, 1, 1, 0])[0], 'counterexample')], savedTakeBacks }).takenBack;
        expect(revisedOne.restedOn.map((each) => each.observationId)).toContain('later-56-0-revised');
      });
    });

    test('a saved take-back from the time of a lesson recorded late is dropped; one from before that lesson stays', () => {
      const savedTakeBacks = new Map([['one', watch(later(54, 4)).takenBack]]);
      const late = (start: number, over: Partial<LessonForLabel> = {}) => ({ savedTakeBacks, lessons: [ONE, lesson('late', { start, protocolId: 'protocol-2' }, { look: null, ...over })] });
      expect(watch(later(54, 4), late(53))).toMatchObject({ standing: 'watch_ended', takenBack: [] });
      // Started at the very chance that took the label back, or later in that same session.
      expect(watch(later(54, 4), late(54, { startedAt: at(54, 2 / 60) })).takenBack).toEqual([]);
      expect(watch(later(54, 4), late(54, { startedAt: at(54, 2.5 / 60) })).takenBack).toEqual([]);
      expect(watch(later(54, 4), late(55))).toMatchObject({ standing: 'taken_back', takenBack: [{ at: at(54, 2 / 60) }] });
      // With no known start, nothing says which came first: it stays.
      expect(watch(later(54, 4), late(53, { startedAt: null })).standing).toBe('taken_back');
      // It does not hide the start of another that is known.
      const both = { savedTakeBacks, lessons: [...late(53).lessons, lesson('undated', { start: 56, protocolId: 'protocol-3' }, { look: null, startedAt: null })] };
      expect(watch(later(54, 4), both)).toMatchObject({ standing: 'watch_ended', takenBack: [] });
    });

    test('a saved take-back that cannot be read is refused, never kept or dropped in silence', () => {
      const [saved] = watch(later(54, 4)).takenBack;
      const failed = lesson('one', { after: [4, 4, 4, 4, 4] });
      const unmarked = [{ ...saved.restedOn[0], counted: undefined }];
      for (const broken of [{ at: 'not a time' }, { restedOn: [] }, { restedOn: undefined }, { restedOn: unmarked }, { restedOn: [null] },
        { restedOn: Array(1) }, { restedOn: [{ ...saved.restedOn[0], observationId: '' }] }, { restedOn: [{ ...saved.restedOn[0], sessionId: undefined }] },
        { rule: undefined }, { rule: 'ANOTHER', week: 4 }, { at: 5 }, { sessionId: undefined }, { week: 4 }, { week: undefined as unknown as null },
        ...[null, undefined, Number.NaN, Number.POSITIVE_INFINITY, '4'].map((week) => ({ rule: 'EFFECT_RULE_FAILS' as const, week }))]) {
        const savedTakeBacks = new Map([['one', [{ ...saved, ...broken } as unknown as LessonTakeBack]]]);
        // With no label too: what comes back to be stored is never unreadable.
        for (const lessons of [[ONE], [failed]]) {
          expect(watchAny(later(54, 4), { lessons, savedTakeBacks })).toEqual({ state: 'refused', reasons: ['SAVED_TAKE_BACK_UNREADABLE'], about: ['one'] });
        }
      }
    });

    test('nor is a saved value that is no list of take-backs, or has a gap', () => {
      const [saved] = watch(later(54, 4)).takenBack;
      for (const broken of [null, undefined, {}, 'text', [null], [undefined], Array(1), [saved, null]]) {
        const savedTakeBacks = new Map([['one', broken as unknown as readonly LessonTakeBack[]]]);
        for (const lessons of [[ONE], [lesson('one', { after: [4, 4, 4, 4, 4] })]]) {
          expect(watchAny(later(54, 4), { lessons, savedTakeBacks })).toEqual({ state: 'refused', reasons: ['SAVED_TAKE_BACK_UNREADABLE'], about: ['one'] });
        }
      }
    });

    test('nor one of an earlier lesson behind the label', () => {
      const [saved] = watch(later(54, 4)).takenBack;
      const [one, two] = [lesson('one'), lesson('two', { start: 80 })];
      const readings = [one, two].flatMap((_each, index) => { const made = readingsOf(index ? 'two' : 'one', index ? { start: 80 } : {}); return [...made.pre, ...made.post]; });
      const over = { executionId: 'two', lessons: [one, two], readings, asOf: at(93) };
      expect(watch([], over).decision.label).toBe('likely_worked');
      expect(watchAny([], { ...over, savedTakeBacks: new Map([['one', [{ ...saved, at: 'not a time' }]]]) })).toEqual({ state: 'refused', reasons: ['SAVED_TAKE_BACK_UNREADABLE'], about: ['one'] });
      // Nor is it read with no baseline left: all of the earlier lesson's was named as not counting.
      const restedOn = readingsOf('one').pre.map(({ observationId, sessionId }) => ({ observationId, sessionId, counted: false }));
      expect(watchAny([], { ...over, savedTakeBacks: new Map([['one', [{ ...saved, restedOn }]]]) })).toEqual({ state: 'refused', reasons: ['NO_BASELINE_SESSION_COUNTS'], about: ['one'] });
    });

    describe('an earlier lesson of the same kind holds the label back by what it has against it, whether or not it counts (8243876119)', () => {
      const [one, two] = [lesson('one'), lesson('two', { start: 80 })];
      const blocked = (of: LessonForLabel) => withLook(of, { evaluation: { ...of.look!.evaluation, eligible: false, blockers: ['POST_INTERVENTION_REGRESSION'] } });
      const readings = [readingsOf('one'), readingsOf('two', { start: 80 })].flatMap((made) => [...made.pre, ...made.post]);
      const over = { executionId: 'two', lessons: [blocked(one), two], readings, asOf: at(93) };
      const without = (...ids: string[]) => new Set(readings.map((reading) => reading.observationId).filter((id) => !ids.includes(id)));
      const restedOn = readingsOf('one').pre.map(({ observationId, sessionId }) => ({ observationId, sessionId, counted: false }));
      const [saved] = watch(later(54, 4)).takenBack;
      const troubles: [string, Partial<Parameters<typeof watchLessonLabel>[0]>][] = [
        ['SAVED_TAKE_BACK_UNREADABLE', { savedTakeBacks: new Map([['one', [{ ...saved, at: 'not a time' }]]]) }],
        ['LOOK_READINGS_NOT_COUNTED', { counting: countAll(readings).set('one', without('one-pre-0-0')) }],
        ['NO_BASELINE_SESSION_COUNTS', { savedTakeBacks: new Map([['one', [{ ...saved, restedOn }]]]) }],
      ];

      test('with nothing against it, it holds nothing back', () => {
        expect(watch([], over)).toMatchObject({ standing: 'standing', decision: { label: 'improved_after', behind: [{ executionId: 'two' }] } });
      });

      test.each(troubles)('%s, and the answer names the lesson', (reason, trouble) => {
        expect(watchAny([], { ...over, ...trouble })).toEqual({ state: 'refused', reasons: [reason], about: ['one'] });
        // Not when it was never given, is another lesson or not known to be the same, or had no look.
        for (const other of [{ adherence: 'not_delivered' as const }, { protocolId: 'protocol-2' }, { protocolId: null }, { look: null }]) {
          expect(watch([], { ...over, ...trouble, lessons: [{ ...blocked(one), ...other }, two] })).toMatchObject({ decision: { label: 'improved_after' } });
        }
        // Without a label of its own the lesson has nothing to hold back, and says why it has none.
        expect(watch([], { ...over, ...trouble, lessons: [blocked(one), blocked(two)] }).standing).toBe('no_label');
      });

      test('a later lesson holds nothing back, and when both have the trouble both are named', () => {
        const counting = countAll(readings).set('two', without('two-pre-0-0'));
        expect(watch([], { ...over, executionId: 'one', lessons: [one, blocked(two)], counting }).decision.label).toBe('improved_after');
        expect(watchAny([], { ...over, counting })).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['two'] });
        expect(watchAny([], { ...over, counting: counting.set('one', without('one-pre-0-0')) })).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['one', 'two'] });
        const savedTakeBacks = new Map(['two', 'one'].map((id) => [id, [{ ...saved, at: 'not a time' }]]));
        for (const lessons of [over.lessons, [...over.lessons].reverse()]) {
          expect(watchAny([], { ...over, lessons, savedTakeBacks })).toEqual({ state: 'refused', reasons: ['SAVED_TAKE_BACK_UNREADABLE'], about: ['one', 'two'] });
        }
      });

      test.each(troubles)('%s: a take-back found that night is handed over, and holds when the coach who saw it no longer counts', (_reason, trouble) => {
        const relapse = readingsOf('two', { start: 80 }).post.slice(0, 4).map((reading, index) => ({
          ...reading, observationId: `relapse-${index}`, opportunityKey: `relapse-${index}`, sessionId: 'relapse', polarity: 'occurrence' as const, observedAt: at(94, index),
        }));
        const all = [...readings, ...relapse];
        const night = { ...over, readings: all, asOf: at(95) };
        const counting = trouble.counting ?? countAll(all);
        const troubled = { ...night, ...trouble, counting: new Map([...counting, ['two', new Set(all.map(({ observationId }) => observationId))]]) };
        expect(watchAny([], troubled)).toMatchObject({ state: 'refused', about: ['one'] });
        const alone = watchAny([], troubled, watchLessonAlone);
        expect(alone).toMatchObject({ standing: 'taken_back', saved: [{ rule: 'FAULTS_IN_A_ROW', sessionId: 'relapse' }] });
        // The next night the first lesson has nothing against it, and the relapse no longer counts.
        const later = { ...night, asOf: at(96), counting: countAll(readings) };
        expect(watch([], later).standing).toBe('standing');
        expect(watch([], { ...later, savedTakeBacks: new Map([['two', alone.state === 'watched' ? alone.saved : []]]) }).standing).toBe('taken_back');
      });

      test('so is one found while a lesson behind the label is in doubt, but not while this one is', () => {
        const relapse = readingsOf('two', { start: 80 }).post.slice(0, 4).map((reading, index) => ({
          ...reading, observationId: `relapse-${index}`, opportunityKey: `relapse-${index}`, sessionId: 'relapse', polarity: 'occurrence' as const, observedAt: at(94, index),
        }));
        const all = [...readings, ...relapse];
        const both = { ...over, lessons: [one, two], readings: all, asOf: at(95) };
        const [found] = watch([], both).takenBack;
        expect(watch([], both)).toMatchObject({ standing: 'taken_back', decision: { label: 'likely_worked', behind: [{ executionId: 'one' }, { executionId: 'two' }] } });
        const lapsed = (id: string, reading: string) => countAll(all).set(id, new Set(all.map(({ observationId }) => observationId).filter((each) => each !== reading)));
        const [other, itself] = [{ ...both, counting: lapsed('one', 'one-pre-0-0') }, { ...both, counting: lapsed('two', 'two-pre-0-0') }];
        expect(watchAny([], other)).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['one'] });
        expect(watchAny([], other, watchLessonAlone)).toMatchObject({ standing: 'taken_back', saved: [found] });
        for (const step of [watchLessonLabel, watchLessonAlone]) expect(watchAny([], itself, step)).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['two'] });
      });

      test('a baseline that is all under way since the lesson is none, with or without a saved take-back', () => {
        const stray = readingsOf('one').pre.map((reading, index) => ({ ...reading, observationId: `stray-${index}`, opportunityKey: `stray-${index}`, observedAt: at(60) }));
        const all = [...readings, ...stray];
        expect(watchAny([], { ...over, readings: all })).toMatchObject({ state: 'refused', reasons: ['NO_BASELINE_SESSION_COUNTS'], about: ['one'] });
      });

      test('one whose look had no baseline to compare has lost none', () => {
        const { compared } = one.look!.evaluation;
        const never = withLook(blocked(one), { evaluation: { ...blocked(one).look!.evaluation, compared: { before: [], after: compared!.after } } });
        expect(watch([], { ...over, lessons: [never, two], savedTakeBacks: new Map([['one', [{ ...saved, restedOn }]]]) }).standing).toBe('standing');
      });

      test('a look that is out of date holds back only a label that rests on it: with right dates no look is', () => {
        const outside = { ...readings[0], observationId: 'outside', observedAt: at(29) };
        expect(watch([], { ...over, readings: [outside, ...readings] }).standing).toBe('standing');
        expect(watchAny([], { ...over, lessons: [one, two], readings: [outside, ...readings] })).toEqual({ state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: ['one'] });
      });
    });

    test('chances at one moment are one step, however the moment is written: a clear chance among them ends the run (ALGO-TIER-TIES)', () => {
      // The clear chance is second by id. Written without fractions, its time sorts after the others as text.
      const whole = at(54).replace('.000Z', 'Z');
      const four = inOrder(54, [1, 0, 1, 1]);
      for (const clear of [at(54), whole]) {
        for (const fault of [at(54), whole]) {
          const same = four.map((reading, index) => ({ ...reading, observedAt: index === 1 ? clear : fault }));
          expect(watch(same).standing).toBe('standing');
          expect(watch([...same].reverse()).standing).toBe('standing');
        }
      }
      // One attempt read by two coaches, its times written both ways: still in its place.
      const twice = (observationId: string, observedAt: string, observerAccountId: string) => ({ ...four[1], observationId, observedAt, observerAccountId, opportunityKey: 'one-attempt' });
      const faults = [four[0], four[2], four[3]].map((reading, index) => ({ ...reading, observationId: ['b', 'm', 'n'][index], observedAt: at(54) }));
      for (const time of [at(54), whole]) {
        expect(watch([...faults, twice('c', time, 'coach-a'), twice('z', at(54), 'coach-b')]).standing).toBe('standing');
      }
      // One attempt a machine and a person both coded stands at the person's reading: after the faults, the run is
      // three; at their moment, whatever its id, the clear chance shares it and ends the run.
      const attempt = { ...four[1], opportunityKey: 'one-attempt' };
      for (const [person, standing] of [[at(54, 0.1), 'taken_back'], [at(54), 'standing']] as const) {
        for (const id of ['a', 'z']) {
          const both = [{ ...attempt, observationId: 'c', interpretation: 'ai_proposed' as const, observedAt: at(54) }, { ...attempt, observationId: id, observedAt: person }];
          expect(watch([...faults, ...both]).standing).toBe(standing);
        }
      }
      // A fault the day before and the faults here make two and more, but the clear chance here ends the run.
      const same = inOrder(55, [1, 0, 1, 1]).map((reading) => ({ ...reading, observedAt: at(55) }));
      expect(watch([...inOrder(54, [1]), ...same]).standing).toBe('standing');
    });

    test('faults alone at one moment all count, and a second coach confirming one, by any id, moves nothing (ALGO-TIER-TIES)', () => {
      const together = inOrder(55, [1, 1]).map((reading, index) => ({ ...reading, observedAt: at(55), opportunityKey: `rep-${index}` }));
      const run = [...inOrder(54, [1]), ...together];
      expect(watch(run).takenBack).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', at: at(55), sessionId: 'later-55' }]);
      expect(watch(run.slice(0, 2)).standing).toBe('standing');
      for (const id of ['0', 'later-55-0a', 'z']) {
        const confirmed = { ...together[1], observationId: id, observerAccountId: 'coach-b' };
        expect(watch([...run, confirmed]).takenBack).toMatchObject([{ rule: 'FAULTS_IN_A_ROW', at: at(55), sessionId: 'later-55' }]);
      }
      // A run reached at one moment tells every session at it. By id, only the session whose chance came third was told.
      const elsewhere = { ...together[0], observationId: 'x-a', sessionId: 'a-55' };
      expect(watch([...inOrder(54, [1]), elsewhere, together[1]]).takenBack).toMatchObject([{ sessionId: 'a-55' }, { sessionId: 'later-55' }]);
      // With a clear chance at that moment, no confirming report makes it a run: by id the moment went fault,
      // clear, fault, fault, and a report on the third with a lower id put two faults first.
      const mixed = [...inOrder(54, [1]), ...inOrder(55, [1, 0, 1, 1]).map((reading, index) => ({ ...reading, observedAt: at(55), opportunityKey: `rep-${index}` }))];
      expect(watch(mixed).standing).toBe('standing');
      for (const id of ['0', 'later-55-0a', 'z']) {
        expect(watch([...mixed, { ...mixed[3], observationId: id, observerAccountId: 'coach-b' }]).standing).toBe('standing');
      }
    });

    test("an attempt a machine read days before a person stands at the person's time in the run", () => {
      const person = { ...inOrder(55, [0])[0], opportunityKey: 'one-attempt' };
      const machine = { ...person, observationId: 'machine', interpretation: 'ai_proposed' as const, observedAt: at(53) };
      // In time: two faults, the clear chance, one fault. By the machine's time the clear chance would come first.
      const record = [...inOrder(54, [1, 1]), machine, person, ...inOrder(56, [1])];
      expect(watch(record).standing).toBe('standing');
      expect(watch([...record, ...inOrder(57, [1, 1])]).takenBack).toMatchObject([{ sessionId: 'later-57' }]);
    });

    test('a reading made after asOf has not happened yet', () => {
      expect(watch(later(54, 4), { asOf: at(53) }).standing).toBe('standing');
    });
  });

  describe('rule 2 (call H): the effect rule, read at a follow-up on the latest five sessions since the look', () => {
    const DAYS = [56, 60, 64, 67, 70];
    const asOf = at(71);
    /** Two faults of four, never three in a row, so rule 1 stays quiet whatever the baseline. */
    const apart = DAYS.flatMap((day) => inOrder(day, [0, 1, 1, 0]));

    test('back at the baseline level with both tests saying no effect: taken back at the week 4 follow-up', () => {
      const flat: Made = { start: 40, before: Array(8).fill(2) };
      const one = lesson('one', flat);
      const all = readingsOf('one', flat);
      const result = watch([], { lessons: [one], readings: [...all.pre, ...all.post, ...apart], asOf });
      expect(result.decision.label).toBe('improved_after');
      expect(result.standing).toBe('taken_back');
      expect(result.takenBack).toMatchObject([{ rule: 'EFFECT_RULE_FAILS', at: at(70), sessionId: 'later-70' }]);
      expect(week(result, 4)).toMatchObject({ state: 'not_held', effectRuleFails: true, answeredBy: { sessionId: 'later-70' }, reasons: [] });

      // Without the follow-up session nothing is read, though four sessions look the same.
      const four = [...all.pre, ...all.post, ...apart.filter((reading) => reading.sessionId !== 'later-70')];
      expect(watch([], { lessons: [one], readings: four, asOf: at(67, 2) })).toMatchObject({ standing: 'standing' });
      // Four sessions since the look are too few, even at the follow-up.
      const short = [...all.pre, ...all.post, ...apart.filter((reading) => reading.sessionId !== 'later-56')];
      const tooFew = watch([], { lessons: [one], readings: short, asOf });
      expect(tooFew.standing).toBe('standing');
      expect(week(tooFew, 4)).toMatchObject({ effectRuleFails: null, reasons: ['TOO_FEW_SESSIONS_SINCE_LOOK'] });

      // Another coach or another time of day: no reading of the rule.
      const byAnother = apart.map((reading) => ({ ...reading, observerAccountId: 'coach-b' }));
      const evening = apart.map((reading) => ({ ...reading, observedAt: new Date(Date.parse(reading.observedAt) + 8 * 3_600_000).toISOString() }));
      for (const [readings, reason] of [
        [[...all.pre, ...all.post, ...byAnother], 'SERIES_OBSERVERS_DIFFER'],
        [[...all.pre, ...all.post, ...evening], 'SERIES_TIMING_DIFFERS'],
      ] as const) {
        const result = watch([], { lessons: [one], readings, asOf });
        expect(result.standing).toBe('standing');
        expect(week(result, 4)).toMatchObject({ effectRuleFails: null, reasons: [reason] });
      }
    });

    test('a second coach on one attempt makes the two sides unlike', () => {
      const flat: Made = { start: 40, before: Array(8).fill(2) };
      const all = readingsOf('one', flat);
      const keyed = apart.map((reading) => ({ ...reading, opportunityKey: reading.observationId }));
      const readings = [...all.pre, ...all.post, ...keyed, { ...keyed[0], observationId: 'z-second-coach', observerAccountId: 'coach-b' }];
      const lessons = [lesson('one', flat)];
      expect(week(watch([], { lessons, readings, asOf }), 4)).toMatchObject({ effectRuleFails: null, reasons: ['SERIES_OBSERVERS_DIFFER'] });
      // Unless that coach's reading does not count.
      expect(week(watch([], { lessons, readings, asOf, counting: countAll(readings.slice(0, -1)) }), 4).effectRuleFails).toBe(true);
    });

    test('an effect that still holds, or a split between the two tests, is no regression', () => {
      expect(week(watch(DAYS.flatMap((day) => later(day, 0)), { asOf }), 4)).toMatchObject({ state: 'held', effectRuleFails: false });
      const uneven: Made = { start: 40, before: [2, 2, 3, 2, 2, 3, 2, 2] };
      const all = readingsOf('one', uneven);
      const { verdictPolicy, dualCriterionRule } = policies.behaviourLesson;
      const verdict = assessRulingC({ baseline: uneven.before!.map((faults) => faults / 4), treatment: Array(5).fill(0.5), direction: 'decrease' }, verdictPolicy, dualCriterionRule);
      expect([verdict.verdict, verdict.singleCase!.verdict, verdict.dualCriterion!.verdict]).toEqual(['no_effect_detected', 'no_effect_detected', 'effect']);
      const split = watch([], { lessons: [lesson('one', uneven)], readings: [...all.pre, ...all.post, ...apart], asOf });
      expect(split.standing).toBe('standing');
      expect(week(split, 4)).toMatchObject({ state: 'not_held', effectRuleFails: false, reasons: [] });
    });

    test('only the latest five sessions are read: three bad ones before them do not fail the rule', () => {
      const flat: Made = { start: 40, before: Array(8).fill(2) };
      const all = readingsOf('one', flat);
      const bad = [53, 54, 55].flatMap((day) => inOrder(day, [0, 1, 1, 0]));
      const result = watch([], { lessons: [lesson('one', flat)], readings: [...all.pre, ...all.post, ...bad, ...DAYS.flatMap((day) => later(day, 0))], asOf });
      expect(week(result, 4)).toMatchObject({ state: 'held', effectRuleFails: false });
      expect(result.standing).toBe('standing');
    });

    test('both rules are reported, in the order they happened', () => {
      const result = watch(DAYS.flatMap((day) => later(day, 4)), { asOf });
      expect([...new Set(result.takenBack.map((each) => each.rule))]).toEqual(['FAULTS_IN_A_ROW', 'EFFECT_RULE_FAILS']);
      const firstOf = (rule: string) => result.takenBack.find((each) => each.rule === rule)!.sessionId;
      expect([firstOf('FAULTS_IN_A_ROW'), firstOf('EFFECT_RULE_FAILS')]).toEqual(['later-56', 'later-70']);
      expect(result.takenBack.map((each) => each.at)).toEqual(result.takenBack.map((each) => each.at).sort());
      const flat: Made = { start: 40, before: Array(8).fill(2) };
      const all = readingsOf('one', flat);
      const other = watch([], { lessons: [lesson('one', flat)], readings: [...all.pre, ...all.post, ...apart, ...later(80, 4)], asOf: at(81) });
      expect(other.takenBack.map((each) => each.rule)).toEqual(['EFFECT_RULE_FAILS', 'FAULTS_IN_A_ROW']);
    });
  });

  describe('call L: the watch ends when another lesson on the behaviour starts', () => {
    const next = (start: number, over: Partial<LessonForLabel> = {}) => lesson('next', { start, protocolId: 'protocol-2' }, { look: null, ...over });
    const relapsedAt54 = later(54, 4);

    test('a relapse before it counts, one after it does not, and nor does the session it started in', () => {
      expect(watch(relapsedAt54, { lessons: [ONE, next(55)] })).toMatchObject({ standing: 'taken_back', watchEnded: { reason: 'WATCH_ENDED_BY_NEXT_LESSON', at: at(55) } });
      expect(watch(relapsedAt54, { lessons: [ONE, next(53)] })).toMatchObject({ standing: 'watch_ended', takenBack: [], recheck: null });
      expect(watch(relapsedAt54, { lessons: [ONE, next(54, { startedAt: at(54, 2.5 / 60) })] }).standing).toBe('watch_ended');
    });

    test('one that has not started by asOf, or was never delivered, ends nothing', () => {
      expect(watch([], { lessons: [ONE, next(61)] })).toMatchObject({ standing: 'standing', watchEnded: null });
      expect(watch(relapsedAt54, { lessons: [ONE, next(53, { adherence: 'not_delivered' })] })).toMatchObject({ standing: 'taken_back', watchEnded: null });
    });

    test('one already open at the look, or whose start is unknown, ends it from the start; one closed by then does not', () => {
      expect(watch([], { lessons: [ONE, next(45)] })).toMatchObject({ standing: 'watch_ended', watchEnded: { at: at(45) }, decision: { label: 'improved_after' } });
      expect(watch([], { lessons: [ONE, next(20)] })).toMatchObject({ standing: 'watch_ended', watchEnded: { at: at(40) } });
      expect(watch([], { lessons: [ONE, next(20, { startedAt: null })] })).toMatchObject({ standing: 'watch_ended', watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: null } });
      expect(watch([], { lessons: [ONE, lesson('next', { start: 20, protocolId: 'protocol-2' })] }).standing).toBe('standing');
    });

    test('one that started after this one ends it from its start, even when both were looked at together', () => {
      const other = lesson('next', { start: 41, protocolId: 'protocol-2' }, { endedAt: at(41, 1) });
      const result = watch([...later(69, 0), ...later(125, 0)], { lessons: [ONE, other], asOf: at(126) });
      expect(result).toMatchObject({ standing: 'watch_ended', watchEnded: { at: at(41) }, stuck: false });
      expect(result.followUps.map((each) => each.state)).toEqual(['not_checked', 'not_checked', 'not_checked']);
    });

    test('one that started at the same moment ends it from the start', () => {
      const other = lesson('next', { start: 40, protocolId: 'protocol-2' }, { endedAt: at(40, 1) });
      expect(watch([], { lessons: [ONE, other] })).toMatchObject({ standing: 'watch_ended', watchEnded: { at: at(40) } });
    });

    test('a reading that does not count still shows that a session ran past the next lesson\'s start', () => {
      const bad = inOrder(54, [1, 1, 1]);
      const last = { ...bad[0], observationId: 'uncounted', observedAt: at(55, 1) };
      const over = { lessons: [ONE, next(55)], counting: countAll([...pre, ...post, ...bad]) };
      expect(watch(bad, over).standing).toBe('taken_back');
      expect(watch([...bad, last], over).standing).toBe('watch_ended');
    });

    test('the moment it starts is already the next lesson\'s', () => {
      expect(watch([], { lessons: [ONE, next(55)], asOf: at(55) })).toMatchObject({ standing: 'watch_ended', watchEnded: { at: at(55) } });
      expect(watch(inOrder(54, [1, 1, 1]), { lessons: [ONE, next(54, { startedAt: at(54, 2 / 60) })] }).takenBack).toEqual([]);
    });

    test('a lesson with no start hides what was taken back before, and says the history cannot be read', () => {
      expect(watch(relapsedAt54).takenBack).toHaveLength(1);
      expect(watch(relapsedAt54, { lessons: [ONE, next(55, { startedAt: null })] })).toMatchObject({
        standing: 'watch_ended', takenBack: [], watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: null },
      });
    });

    test('an earlier lesson that closed at the very moment of the look ends nothing', () => {
      const other = lesson('next', { start: 30, look: 52, protocolId: 'protocol-2' });
      expect(other.look!.evaluation.evaluatedAt).toBe(ONE.look!.evaluation.evaluatedAt);
      expect(watch([], { lessons: [ONE, other] })).toMatchObject({ standing: 'standing', watchEnded: null });
    });

    test('a session after it answers no follow-up', () => {
      const result = watch(later(69, 0), { lessons: [ONE, next(65)], asOf: at(72) });
      expect(week(result, 1).state).toBe('held');
      expect(week(result, 4)).toMatchObject({ state: 'not_checked', answeredBy: null });
      expect(week(result, 12).state).toBe('not_checked');
      expect(result.stuck).toBe(false);
    });
  });

  describe('call M: the follow-ups', () => {
    test('due from its week, answered by the first coded session until the next is due, else missed; the last stays due', () => {
      expect(watch([]).followUps.map(({ week: number, dueAt, state }) => [number, dueAt, state])).toEqual([
        [1, at(47, 1), 'held'], [4, at(68, 1), 'not_due_yet'], [12, at(124, 1), 'not_due_yet'],
      ]);
      expect(week(watch([], { asOf: at(68, 1) }), 4).state).toBe('due');
      expect(week(watch([], { asOf: at(124, 0.9) }), 4).state).toBe('due');
      expect(watch([], { asOf: at(124, 1) }).followUps.map((each) => each.state)).toEqual(['held', 'missed', 'due']);
      expect(week(watch([], { asOf: at(400) }), 12).state).toBe('due');
      // The first in the window answers, and an earlier session does not.
      const several = watch([...later(68, 0), ...later(69, 2), ...later(75, 0)], { asOf: at(80) });
      expect(week(several, 4)).toMatchObject({ answeredBy: { sessionId: 'later-69', at: at(69) }, state: 'held' });
    });

    test('a session at the due time answers, and one when the next is due answers the next', () => {
      const moment = (day: number) => later(day, 0).map((reading) => ({ ...reading, observedAt: new Date(Date.parse(reading.observedAt) + 3_600_000).toISOString() }));
      expect(week(watch(moment(68), { asOf: at(69) }), 4)).toMatchObject({ state: 'held', answeredBy: { at: at(68, 1) } });
      const result = watch(moment(124), { asOf: at(125) });
      expect([week(result, 4).state, week(result, 12).state]).toEqual(['missed', 'held']);
    });

    test('a follow-up missed before the next lesson started was missed; one still ahead of a lesson not started is open', () => {
      const next = (start: number) => lesson('next', { start, protocolId: 'protocol-2' }, { look: null });
      expect(watch([], { lessons: [ONE, next(130)], asOf: at(131) }).followUps.map((each) => each.state)).toEqual(['held', 'missed', 'not_checked']);
      // One starting just as week 12 falls due leaves week 4 missed, not unchecked.
      expect(week(watch([], { lessons: [ONE, { ...next(124), startedAt: at(124, 1) }], asOf: at(125) }), 4).state).toBe('missed');
      expect(watch([], { lessons: [ONE, next(80)], asOf: at(70) }).followUps.map((each) => each.state)).toEqual(['held', 'due', 'not_due_yet']);
    });

    test('held means better than every baseline session, and not holding is not by itself a take-back', () => {
      const result = watch(inOrder(69, [1, 0, 1, 1]), { asOf: at(70) });
      expect(week(result, 4).state).toBe('not_held');
      expect(result.standing).toBe('standing');
    });

    test('a baseline that reaches zero can say nothing', () => {
      const made: Made = { start: 40, before: [...Array(12).fill(4), 0, ...Array(12).fill(4)] };
      const all = readingsOf('one', made);
      const result = watch([], { lessons: [lesson('one', made)], readings: [...all.pre, ...all.post] });
      expect(week(result, 1)).toMatchObject({ state: 'cannot_tell', reasons: ['BASELINE_RANGE_REACHES_ZERO', 'TOO_FEW_SESSIONS_SINCE_LOOK'] });
    });

    test('all held is stuck; one missed is not', () => {
      expect(watch([...later(69, 0), ...later(125, 0)], { asOf: at(126) }).stuck).toBe(true);
      expect(watch(later(125, 0), { asOf: at(126) }).stuck).toBe(false);
      expect(watch(later(69, 0), { asOf: at(126) }).stuck).toBe(false);
      expect(watch([...later(54, 4), ...later(69, 0), ...later(125, 0)], { asOf: at(126) })).toMatchObject({ stuck: false, standing: 'taken_back' });
    });

    test('with no recorded end nothing is due, answered or stuck', () => {
      const result = watch([...later(69, 0), ...later(125, 0)], { lessons: [{ ...ONE, endedAt: null }], asOf: at(126) });
      expect(result.followUps).toEqual([1, 4, 12].map((number) => ({
        week: number, dueAt: null, state: 'not_checked', answeredBy: null, effectRuleFails: null, reasons: ['LESSON_NOT_ENDED'],
      })));
      expect(result.stuck).toBe(false);
      expect(week(watch(later(69, 0), { lessons: [{ ...ONE, endedAt: at(39) }], asOf: at(70) }), 4).state).toBe('not_checked');
    });
  });

  describe('call N: a re-check after 14 days with no recorded visit', () => {
    const day = (number: number) => at(number).slice(0, 10);
    const recheck = (visits: number[], asOfDay: number, readings: readonly BehaviourObservation[] = []) => (
      watch(readings, { visitDays: visits.map(day), asOf: at(asOfDay, 2) }).recheck);

    test('13 days is not due, 14 is, counted from the last visit or coded reading', () => {
      // The last coded reading before the look is on day 50.
      expect(recheck([], 63)).toEqual({ state: 'not_due', lastSeenOn: day(50) });
      expect(recheck([], 64)).toEqual({ state: 'due', lastSeenOn: day(50) });
      expect(recheck([58], 71)).toEqual({ state: 'not_due', lastSeenOn: day(58) });
      expect(recheck([58], 72)).toEqual({ state: 'due', lastSeenOn: day(58) });
    });

    test('back at the gym it stays due until the behaviour is coded again', () => {
      expect(recheck([70, 72], 73)).toMatchObject({ state: 'due', lastSeenOn: day(72) });
      expect(recheck([70, 72], 75, later(74, 0))).toMatchObject({ state: 'not_due' });
      expect(recheck([70], 71, later(70, 0))).toMatchObject({ state: 'not_due' });
    });

    test('a visit between the last coded reading and the look counts, and one after asOf does not', () => {
      expect(recheck([51], 64)).toEqual({ state: 'not_due', lastSeenOn: day(51) });
      expect(recheck([90], 64)).toEqual({ state: 'due', lastSeenOn: day(50) });
    });

    test('a coded reading that does not count still says the athlete was there', () => {
      const uncounted = { visitDays: [], counting: countAll([...pre, ...post]) };
      expect(watch(later(58, 0), { ...uncounted, asOf: at(71) }).recheck).toEqual({ state: 'not_due', lastSeenOn: day(58) });
    });

    test('after two long absences the later one decides', () => {
      expect(recheck([70, 90], 91, later(71, 0))).toMatchObject({ state: 'due' });
    });

    test('days are the gym\'s: a session at 9 PM is that evening\'s, not the next UTC day\'s', () => {
      const evening = later(58, 0).map((reading) => ({ ...reading, observedAt: new Date(Date.parse(reading.observedAt) + 10 * 3_600_000).toISOString() }));
      expect(evening[0].observedAt.slice(0, 10)).toBe(day(59));
      expect(recheck([], 72, evening)).toEqual({ state: 'due', lastSeenOn: day(58) });
      expect(watch([], { visitDays: [], asOf: at(63, 10) }).recheck).toMatchObject({ state: 'not_due' });
      // Back on day 72 and coded that evening: the day of the return, though the UTC day is the next.
      const back = later(72, 0).map((reading) => ({ ...reading, observedAt: new Date(Date.parse(reading.observedAt) + 10 * 3_600_000).toISOString() }));
      expect(watch(back, { visitDays: [day(72)], asOf: at(73) }).recheck).toMatchObject({ state: 'not_due', lastSeenOn: day(72) });
    });

    test('and the look\'s own day is the gym\'s too', () => {
      // Looked at in the evening of day 66, which is day 67 in UTC. The visit on day 67 is after it, and ends 17 days away.
      const evening = withLook(ONE, { evaluation: { ...ONE.look!.evaluation, evaluatedAt: at(66, 10) } });
      expect(evening.look!.evaluation.evaluatedAt!.slice(0, 10)).toBe(day(67));
      expect(watch([], { lessons: [evening], visitDays: [day(67)], asOf: at(68) }).recheck).toEqual({ state: 'due', lastSeenOn: day(67) });
    });

    test('attendance nobody read, or cannot be read, says so', () => {
      for (const visitDays of [null, ['not a day']]) expect(watch([], { visitDays }).recheck).toEqual({ state: 'ATTENDANCE_NOT_GIVEN', lastSeenOn: null });
    });
  });

  test('call C: an earlier lesson that relapsed still counts, and is named', () => {
    const one = lesson('one', { start: 40 });
    const two = lesson('two', { start: 60 });
    const [first, second] = [readingsOf('one', { start: 40 }), readingsOf('two', { start: 60 })];
    // Lesson two's baseline runs from day 50 to 58, every chance a fault: the relapse after lesson one's look on day 52.
    const input = { executionId: 'two', lessons: [one, two], readings: [...first.pre, ...first.post, ...second.pre, ...second.post], asOf: at(73) };
    const result = watch([], input);
    expect(result).toMatchObject({ standing: 'standing', relapsed: ['one'], decision: { label: 'likely_worked' } });
    const without = countAll(input.readings).set('one', new Set([...first.pre, ...first.post].map((reading) => reading.observationId)));
    expect(watch([], { ...input, counting: without }).relapsed).toEqual([]);
    const savedTakeBacks = new Map([['one', watch([], { ...input, executionId: 'one', lessons: [one] }).takenBack]]);
    expect(watch([], { ...input, counting: without, savedTakeBacks })).toMatchObject({ standing: 'standing', relapsed: ['one'] });
    // What an earlier lesson's look compared must count too.
    expect(watchLessonLabel({
      ...SCOPE, improvementDirection: 'decrease', policies, visitDays: [], savedTakeBacks: new Map(), ...input, counting: countAll(input.readings).set('one', new Set([...first.pre.slice(1), ...first.post].map((reading) => reading.observationId))),
    })).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['one'] });
  });

  test('it refuses what the label refuses, another athlete\'s reading, and a time before the look or that cannot be read', () => {
    const ask = (over: Partial<Parameters<typeof watchLessonLabel>[0]>) => watchLessonLabel({
      ...SCOPE, improvementDirection: 'decrease', policies, executionId: 'one', lessons: [ONE], asOf: at(60), readings: [...pre, ...post], counting: countAll([...pre, ...post]), savedTakeBacks: new Map(), visitDays: [], ...over,
    });
    expect(ask({ asOf: at(52, 1) }).state).toBe('watched');
    expect(ask({ improvementDirection: 'increase' })).toEqual({ state: 'refused', reasons: ['BETTER_IS_NOT_LESS_OFTEN'], about: [] });
    expect(ask({ readings: [{ ...pre[0], athleteId: 'athlete-2' }] })).toEqual({ state: 'refused', reasons: ['RECORD_OUT_OF_SCOPE'], about: [] });
    for (const asOf of [at(51), 'not a time']) expect(ask({ asOf })).toEqual({ state: 'refused', reasons: ['TIME_NOT_AFTER_LOOK'], about: ['one'] });
  });

  describe('call C: an earlier lesson behind the label is watched by the same rules', () => {
    // Lesson one ends its watch when two starts, on day 80. Two's baseline faults do not count for one here.
    const TWO: Made = { start: 80 };
    function relapsed(readings: readonly BehaviourObservation[], others: readonly LessonForLabel[] = [], made = MADE, over = {}) {
      const [first, second] = [readingsOf('one', made), readingsOf('two', TWO)];
      const forOne = [...first.pre, ...first.post, ...readings];
      const all = [...forOne, ...second.pre, ...second.post];
      const result = watch([], {
        executionId: 'two', lessons: [lesson('one', made), ...others, lesson('two', TWO)], readings: all, asOf: at(93),
        counting: countAll(all).set('one', new Set(forOne.map((reading) => reading.observationId))), ...over,
      });
      expect(result.decision.behind.map((each) => each.executionId)).toEqual(['one', 'two']);
      return result.relapsed;
    }
    const middle = (over: Partial<LessonForLabel> = {}, start = 54) => lesson('middle', { start, protocolId: 'protocol-2' }, over);

    test('three faults back inside its range are a relapse; a session better than its range is not', () => {
      expect(relapsed([])).toEqual([]);
      expect(relapsed(inOrder(60, [1, 1, 1, 0]))).toEqual(['one']);
      const extra = { ...inOrder(60, [0])[0], observationId: 'later-60-x', observedAt: at(60, 1) };
      expect(relapsed([...inOrder(60, [1, 1, 1, 0]), extra])).toEqual([]);
    });

    test('another lesson ends its watch, an undelivered one does not', () => {
      expect(relapsed(later(60, 4), [middle()])).toEqual([]);
      expect(relapsed(later(60, 4), [middle({ adherence: 'not_delivered' })])).toEqual(['one']);
    });

    test('one already open at its look, or with no known start, ends it from the start, under a bar without staggering', () => {
      const rule = { demonstrations: 2, staggered: false, delayedProbe: false };
      const loose = { policies: { ...policies, labelRules: { ...policies.labelRules, labels: { ...policies.labelRules.labels, likely_worked: rule } } } };
      expect(relapsed(later(60, 4), [], MADE, loose)).toEqual(['one']);
      expect(relapsed(later(60, 4), [middle({ look: null }, 30)], MADE, loose)).toEqual([]);
      expect(relapsed(later(60, 4), [middle({ look: null, startedAt: null })], MADE, loose)).toEqual([]);
    });

    test('the effect rule failing at its week 4 follow-up is a relapse too', () => {
      const flat: Made = { start: 40, before: Array(8).fill(2) };
      const apart = [56, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]));
      expect(relapsed(apart, [], flat)).toEqual(['one']);
      expect(relapsed(apart.slice(0, -4), [], flat)).toEqual([]);
    });
  });

  test('every number comes from the bar it is given, not from v2', () => {
    const { labelRules, behaviourLesson } = policies;
    const under = (rules: Partial<typeof labelRules>, over = {}) => ({ policies: { ...policies, labelRules: { ...labelRules, ...rules } }, ...over });
    expect(watch([], under({ followUpWeeks: [2, 6] })).followUps.map((each) => [each.week, each.dueAt])).toEqual([[2, at(54, 1)], [6, at(82, 1)]]);
    expect(week(watch(later(77, 0), under({ followUpWeeks: [2, 6] }, { asOf: at(78) })), 2).state).toBe('held');
    expect(watch(inOrder(54, [1, 1]), under({ regressionAfterConsecutive: 2 })).standing).toBe('taken_back');
    expect(watch(inOrder(54, [1, 1, 1]), under({ regressionAfterConsecutive: 4 })).standing).toBe('standing');
    expect([59, 60].map((day) => watch([], under({ recheckAfterAbsenceDays: 10 }, { asOf: at(day, 2) })).recheck!.state)).toEqual(['not_due', 'due']);
    const flat: Made = { start: 40, before: Array(8).fill(2) };
    const all = readingsOf('one', flat);
    const failing = {
      lessons: [lesson('one', flat)], asOf: at(71),
      readings: [...all.pre, ...all.post, ...[56, 60, 64, 67, 70].flatMap((day) => inOrder(day, [0, 1, 1, 0]))],
    };
    expect(watch([], failing).standing).toBe('taken_back');
    expect(watch([], under({ regressionWhenEffectRuleFails: false }, failing)).standing).toBe('standing');
    const six = { ...policies, behaviourLesson: { ...behaviourLesson, dualCriterionRule: { ...behaviourLesson.dualCriterionRule, afterPoints: 6 } } };
    expect(week(watch([], { ...failing, policies: six }), 4).reasons).toEqual(['TOO_FEW_SESSIONS_SINCE_LOOK']);
    // Six sessions since the look now: the effect rule can be read, and it fails.
    expect(watch([], { ...failing, policies: six, readings: [...failing.readings, ...inOrder(54, [0, 1, 1, 0])] }).standing).toBe('taken_back');
  });

  test('it refuses when what the look compared is missing, revised or no longer counts, so a label nobody can check never reads as standing', () => {
    const all = [...pre, ...post, ...later(54, 4)];
    const ids = all.map((reading) => reading.observationId);
    const ask = (readings: readonly BehaviourObservation[], counting: ReadonlyMap<string, ReadonlySet<string>>) => watchLessonLabel({
      ...SCOPE, improvementDirection: 'decrease', policies, executionId: 'one', lessons: [ONE], asOf: at(60), readings, counting, savedTakeBacks: new Map(), visitDays: [],
    });
    expect(ask(all, countAll(all))).toMatchObject({ standing: 'taken_back' });
    const revised = { ...post[0], observationId: 'revised', supersedesObservationId: post[0].observationId };
    for (const result of [
      ask(all, new Map()), ask(all, new Map([['one', new Set<string>()]])),
      ask(all, new Map([['one', new Set(ids.filter((id) => id !== pre[0].observationId))]])),
      ask(all, new Map([['one', new Set(ids.filter((id) => id !== post[0].observationId))]])),
      ask(all.slice(1), countAll(all)), ask([...all, revised], countAll([...all, revised])),
    ]) expect(result).toEqual({ state: 'refused', reasons: ['LOOK_READINGS_NOT_COUNTED'], about: ['one'] });
  });

  test('its answer names no coach and carries no note', () => {
    expect(JSON.stringify(watch([...later(54, 4), ...later(69, 0)], { asOf: at(126) }))).not.toMatch(/coach-a|a private note/);
  });
});
