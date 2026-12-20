/**
 * The intervention ledger read into the lesson engine's input (build item 11).
 * Synthetic rows only; no athlete data.
 */

import { evaluateValidatedAthleteLesson, type AthleteLessonPolicy } from './lessons';
import { lessonInputsFromLedger, type LedgerExecutionFacts, type LedgerReviewFacts } from './fromLedger';

const execution: LedgerExecutionFacts = {
  organizationId: 'org-1',
  executionId: 'exec-1',
  athleteId: 'athlete-1',
  decisionId: 'decision-1',
  protocolId: 'protocol-1',
  protocolTitle: 'Chin-down mitt rounds',
  protocolBehaviourKey: 'chin_up_on_jab',
  trainedTaskContextKey: 'task-mitts',
  actualStart: '2026-06-01T00:00:00.000Z',
  actualEnd: null,
  status: 'in_progress',
  adherence: 'delivered_as_planned',
};

const review: LedgerReviewFacts = {
  reviewId: 'review-1',
  executionId: 'exec-1',
  hypothesisResult: 'supported',
  performanceResult: 'improved',
  reviewedByAccountId: 'coach-a',
  reviewedAt: '2026-07-01T00:00:00.000Z',
};

describe('lessonInputsFromLedger', () => {
  test('every engine field comes from its own ledger column', () => {
    const result = lessonInputsFromLedger(execution, review);
    expect(result.gaps).toEqual([]);
    expect(result.intervention).toEqual({
      interventionId: 'exec-1',
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      behaviourKey: 'chin_up_on_jab',
      decisionId: 'decision-1',
      startedAt: '2026-06-01T00:00:00.000Z',
      endedAt: null,
      trainedTaskContextKey: 'task-mitts',
      description: 'Chin-down mitt rounds',
      adherence: 'delivered_as_planned',
    });
    expect(result.review).toEqual(review);
  });

  test('a missing lesson key leaves no intervention, and says which', () => {
    const cases: [string, Partial<LedgerExecutionFacts>, string][] = [
      ['no behaviour key on the protocol', { protocolBehaviourKey: null }, 'NO_BEHAVIOUR_KEY'],
      ['a blank behaviour key', { protocolBehaviourKey: '  ' }, 'NO_BEHAVIOUR_KEY'],
      ['no trained task context', { trainedTaskContextKey: null }, 'NO_TRAINED_TASK_CONTEXT'],
      ['never actually started', { actualStart: null }, 'NO_ACTUAL_START'],
      ['a superseded record', { status: 'superseded' }, 'EXECUTION_SUPERSEDED'],
    ];
    for (const [label, change, gap] of cases) {
      const result = lessonInputsFromLedger({ ...execution, ...change }, review);
      expect([label, result.intervention, result.gaps]).toEqual([label, null, [gap]]);
    }
  });

  test('a planned start is never read as a start, and no field fills another', () => {
    const planned = lessonInputsFromLedger({ ...execution, actualStart: null }, null);
    expect(planned.intervention).toBeNull();
    // No title: the protocol id names it, rather than nothing.
    expect(lessonInputsFromLedger({ ...execution, protocolTitle: null }, null).intervention?.description).toBe('protocol-1');
  });

  test('the adherence is passed on exactly as recorded, unknown included', () => {
    for (const adherence of ['delivered_as_planned', 'under_delivered', 'not_delivered', 'unknown'] as const) {
      expect(lessonInputsFromLedger({ ...execution, adherence }, null).intervention?.adherence).toBe(adherence);
    }
  });

  test('a review of another execution is not handed on', () => {
    expect(lessonInputsFromLedger(execution, { ...review, executionId: 'exec-2' }).review).toBeNull();
  });

  test('no match state is produced: the coach review is handed on as read', () => {
    const result = lessonInputsFromLedger(execution, review);
    expect(result.review).not.toHaveProperty('matchState');
    expect(result).not.toHaveProperty('outcome');
  });

  test('the mapped intervention is one the lesson engine accepts as its own', () => {
    // No observations and no bar: the engine refuses the lesson, but on its
    // evidence, never on the intervention's shape or scope.
    const intervention = lessonInputsFromLedger(execution, review).intervention;
    expect(intervention).not.toBeNull();
    const policy: AthleteLessonPolicy = {
      policyVersion: 'lesson-policy-test-not-ratified',
      ratifiedByAccountId: 'account-owner-1',
      ratifiedAt: '2026-01-01T00:00:00.000Z',
      minimumTransferContexts: 1,
      retentionWindowDays: 7,
      minimumRetentionObservations: 1,
      requireHumanReviewedOutcome: true,
      acceptedMatchStates: ['match'],
    };
    const evaluation = evaluateValidatedAthleteLesson({
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      behaviourKey: 'chin_up_on_jab',
      asOf: '2026-08-01T00:00:00.000Z',
      patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention,
      outcome: null,
      postObservations: [],
      policy,
    });
    expect(evaluation.excluded.filter((entry) => entry.kind === 'intervention')).toEqual([]);
    expect(evaluation.blockers).not.toContain('NO_INTERVENTION');
    expect(evaluation.eligible).toBe(false);
  });
});
