/**
 * The intervention ledger read into the lesson engine's input (build item 11).
 * Synthetic rows only; no athlete data.
 */

import { evaluateValidatedAthleteLesson, type AthleteLessonPolicy } from './lessons';
import { isoOrNull, ledgerTime, lessonInputsFromLedger, type LedgerExecutionFacts, type LedgerReviewFacts } from './fromLedger';

const execution: LedgerExecutionFacts = {
  organizationId: 'org-1',
  executionId: 'exec-1',
  athleteId: 'athlete-1',
  decisionId: 'decision-1',
  protocolId: 'protocol-1',
  protocolTitle: 'Chin-down mitt rounds',
  protocolBehaviourKey: 'chin_up_on_jab',
  // The column's own key shape (^(drill|block|context):..., learning-loop migration).
  trainedTaskContextKey: 'drill:mitts',
  actualStart: '2026-06-01T00:00:00.000Z',
  actualEnd: null,
  status: 'in_progress',
  adherence: 'delivered_as_planned',
};

const review: LedgerReviewFacts = {
  organizationId: 'org-1',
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
      trainedTaskContextKey: 'drill:mitts',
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

  test('an unreadable end is a named gap, never "still running" (review F4)', () => {
    // Postgres allows 'infinity'; node-postgres hands it over as Infinity.
    expect(ledgerTime(Number.POSITIVE_INFINITY)).toBe('Infinity');
    expect(ledgerTime('infinity')).toBe('infinity');
    expect(ledgerTime(null)).toBeNull();
    expect(ledgerTime(new Date('2026-06-20T00:00:00.000Z'))).toBe('2026-06-20T00:00:00.000Z');
    for (const end of [ledgerTime(Number.POSITIVE_INFINITY), ledgerTime('infinity'), 'not a time']) {
      const result = lessonInputsFromLedger({ ...execution, actualEnd: end }, null);
      expect([end, result.intervention, result.gaps]).toEqual([end, null, ['UNREADABLE_ACTUAL_END']]);
    }
    // A genuinely absent end is unchanged: the intervention is still running.
    expect(lessonInputsFromLedger({ ...execution, actualEnd: null }, null).intervention?.endedAt).toBeNull();
    // A readable end is passed on.
    expect(lessonInputsFromLedger({ ...execution, actualEnd: '2026-06-20T00:00:00.000Z' }, null).intervention?.endedAt)
      .toBe('2026-06-20T00:00:00.000Z');
  });

  test('a review of another execution, or of another organization, is not handed on', () => {
    expect(lessonInputsFromLedger(execution, { ...review, executionId: 'exec-2' }).review).toBeNull();
    // Execution ids are unique within an organization, not across them.
    expect(lessonInputsFromLedger(execution, { ...review, organizationId: 'org-2' }).review).toBeNull();
  });

  test('database timestamps arrive as Date objects and are read, not refused (review F1)', () => {
    expect(isoOrNull(new Date('2026-06-01T00:00:00.000Z'))).toBe('2026-06-01T00:00:00.000Z');
    expect(isoOrNull('2026-06-01T00:00:00Z')).toBe('2026-06-01T00:00:00.000Z');
    expect(isoOrNull(null)).toBeNull();
    expect(isoOrNull(undefined)).toBeNull();
    expect(isoOrNull('not a time')).toBeNull();
    expect(isoOrNull(new Date('nonsense'))).toBeNull();
    const fromDb = lessonInputsFromLedger(
      { ...execution, actualStart: isoOrNull(new Date('2026-06-01T00:00:00.000Z')) },
      null,
    );
    expect(fromDb.gaps).toEqual([]);
    expect(fromDb.intervention?.startedAt).toBe('2026-06-01T00:00:00.000Z');
    // An unreadable start that reaches the mapper is a named gap, not a start.
    expect(lessonInputsFromLedger({ ...execution, actualStart: 'not a time' }, null).gaps).toEqual(['NO_ACTUAL_START']);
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
