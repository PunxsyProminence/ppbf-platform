jest.mock('./db', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock('./shadowAuditEntries', () => ({
  writeShadowAuditEntry: jest.fn(),
}));

import { query, withTransaction } from './db';
import { writeShadowAuditEntry } from './shadowAuditEntries';
import { evaluateDecisionOutcome, listDecisionOutcomes } from './shadowDecisionOutcomes';

const mockQuery = jest.mocked(query);
const mockWithTransaction = jest.mocked(withTransaction);
const mockWriteAudit = jest.mocked(writeShadowAuditEntry);

function outcomeRow(overrides: Record<string, unknown> = {}) {
  return {
    outcome_id: 'outcome-1',
    organization_id: 'org-1',
    decision_id: 'dec-1',
    observation_ids: ['obs-1', 'obs-2'],
    match_state: 'match',
    notes: 'Contact exposure ratio returned to baseline as expected.',
    evaluated_by_account_id: 'coach-1',
    evaluated_at: '2026-08-03T10:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWriteAudit.mockResolvedValue(undefined);
});

describe('evaluateDecisionOutcome', () => {
  test('rejects a decisionId that does not exist in this organization scope', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));

    await expect(evaluateDecisionOutcome({
      organizationId: 'org-1',
      decisionId: 'missing-decision',
      observationIds: ['obs-1'],
      matchState: 'match',
      evaluatedByAccountId: 'coach-1',
      evaluatedByRole: 'coach',
    })).rejects.toThrow('Decision not found in this organization scope.');

    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  test('records the outcome and writes an audit entry once the decision is confirmed to exist', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ decision_id: 'dec-1', athlete_id: 'ath-1' }] })
      .mockResolvedValueOnce({ rows: [{ matched: 2 }] })
      .mockResolvedValueOnce({ rows: [outcomeRow()] });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));

    const result = await evaluateDecisionOutcome({
      organizationId: 'org-1',
      decisionId: 'dec-1',
      observationIds: ['obs-1', 'obs-2'],
      matchState: 'match',
      notes: 'Contact exposure ratio returned to baseline as expected.',
      evaluatedByAccountId: 'coach-1',
      evaluatedByRole: 'coach',
    });

    expect(result.match_state).toBe('match');
    // decision (locked), id check, outcome insert, then the decision's
    // effectiveness row replaced: delete and insert (17F-F5).
    expect(clientQuery).toHaveBeenCalledTimes(5);
    // The id check is scoped to the decision's own organization and athlete.
    expect(clientQuery.mock.calls[1][1]).toEqual(['org-1', 'ath-1', ['obs-1', 'obs-2']]);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    const [, auditInput] = mockWriteAudit.mock.calls[0];
    expect(auditInput.entityType).toBe('outcome');
    expect(auditInput.afterState).toEqual({ decisionId: 'dec-1', matchState: 'match' });
  });

  test('refuses, before any insert or audit entry, when not every observation id is owned by the decision athlete', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ decision_id: 'dec-1', athlete_id: 'ath-1' }] })
      .mockResolvedValueOnce({ rows: [{ matched: 1 }] });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));

    await expect(evaluateDecisionOutcome({
      organizationId: 'org-1',
      decisionId: 'dec-1',
      observationIds: ['obs-1', 'obs-foreign'],
      matchState: 'match',
      evaluatedByAccountId: 'coach-1',
      evaluatedByRole: 'coach',
    })).rejects.toMatchObject({ status: 400, message: 'Decision outcome observation ids are invalid.' });

    expect(clientQuery).toHaveBeenCalledTimes(2);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });
});

/*
 * SHADOW-1 17F-F5 (Jason, 2026-12-10: "A: Feed learning (Recommended)";
 * OVERWATCH Q1 A on #2575): a recorded outcome feeds the learning record and
 * the metrics -- one human-reviewed coach_decision effectiveness row per
 * decision, written in the outcome's own transaction under FOR UPDATE.
 */
describe('a recorded outcome feeds the learning record and the metrics (17F-F5)', () => {
  const input = (overrides: Record<string, unknown> = {}) => ({
    organizationId: 'org-1',
    decisionId: 'dec-1',
    observationIds: [] as string[],
    matchState: 'match' as const,
    evaluatedByAccountId: 'coach-1',
    evaluatedByRole: 'coach',
    ...overrides,
  });

  function transactionAnswering(matchState: string, failEffectiveness = false) {
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      void params;
      const text = String(sql);
      if (text.includes('from pilot.shadow_decisions')) return { rows: [{ decision_id: 'dec-1', athlete_id: 'ath-1' }] };
      if (text.includes('insert into pilot.shadow_decision_outcomes')) {
        return { rows: [outcomeRow({ match_state: matchState, observation_ids: [] })] };
      }
      if (failEffectiveness && text.includes('INSERT INTO pilot.shadow_recommendation_effectiveness')) {
        throw new Error('effectiveness write failed');
      }
      return { rows: [] };
    });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));
    return clientQuery;
  }

  const sqlOf = (clientQuery: jest.Mock) => clientQuery.mock.calls.map(([sql]) => String(sql).replace(/\s+/g, ' '));

  test('the decision is locked, its earlier row removed, and one row written, all on the transaction client, in that order', async () => {
    const clientQuery = transactionAnswering('match');

    await evaluateDecisionOutcome(input());

    const sql = sqlOf(clientQuery);
    expect(sql[0]).toMatch(/from pilot\.shadow_decisions .*for update$/);
    const outcomeAt = sql.findIndex((text) => text.includes('insert into pilot.shadow_decision_outcomes'));
    const removeAt = sql.findIndex((text) => text.startsWith('delete from pilot.shadow_recommendation_effectiveness'));
    const writeAt = sql.findIndex((text) => text.includes('INSERT INTO pilot.shadow_recommendation_effectiveness'));
    expect(outcomeAt).toBeGreaterThan(0);
    expect(removeAt).toBeGreaterThan(outcomeAt);
    expect(writeAt).toBeGreaterThan(removeAt);
    expect(sql.filter((text) => text.includes('INSERT INTO pilot.shadow_recommendation_effectiveness'))).toHaveLength(1);
    expect(sql[removeAt]).toContain('organization_id = $1 and recommendation_type = $2 and recommendation_id = $3');
    expect(clientQuery.mock.calls[removeAt][1]).toEqual(['org-1', 'coach_decision', 'dec-1']);
    // Nothing goes around the transaction.
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test.each([
    ['match', 'improved', 1],
    ['partial', 'neutral', 0.5],
    ['miss', 'degraded', 0],
    ['confounded', 'unknown', null],
  ] as const)('%s is stored as %s with score %s, human-reviewed, keyed by the decision, with no feedback', async (matchState, outcome, score) => {
    const clientQuery = transactionAnswering(matchState);

    await evaluateDecisionOutcome(input({ matchState }));

    const write = clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO pilot.shadow_recommendation_effectiveness'));
    expect(write).toBeDefined();
    // (organization_id, account_id, feedback_id, recommendation_id,
    //  recommendation_type, outcome, effectiveness_score,
    //  verification_state, human_review_required)
    expect(write![1]).toEqual(['org-1', 'coach-1', null, 'dec-1', 'coach_decision', outcome, score, 'human_reviewed', false]);
  });

  test('the row carries no athlete id, notes or observation ids', async () => {
    const clientQuery = transactionAnswering('match');

    await evaluateDecisionOutcome(input({ observationIds: [], notes: 'Kept the private note here.' }));

    const write = clientQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO pilot.shadow_recommendation_effectiveness'));
    const wire = JSON.stringify(write![1]);
    expect(wire).not.toContain('ath-1');
    expect(wire).not.toContain('Kept the private note');
  });

  test('a failed effectiveness write refuses the outcome: the error leaves the transaction and no audit entry is written', async () => {
    transactionAnswering('match', true);

    await expect(evaluateDecisionOutcome(input())).rejects.toThrow('effectiveness write failed');

    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  test('a refused observation id writes no effectiveness row', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [{ decision_id: 'dec-1', athlete_id: 'ath-1' }] })
      .mockResolvedValueOnce({ rows: [{ matched: 0 }] });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));

    await expect(evaluateDecisionOutcome(input({ observationIds: ['obs-foreign'] }))).rejects.toMatchObject({ status: 400 });

    expect(sqlOf(clientQuery).some((text) => text.includes('shadow_recommendation_effectiveness'))).toBe(false);
  });

  test('a decision outside this organization writes no effectiveness row', async () => {
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] });
    mockWithTransaction.mockImplementation(async (callback) => callback({ query: clientQuery } as never));

    await expect(evaluateDecisionOutcome(input({ organizationId: 'org-2' }))).rejects.toThrow('Decision not found');

    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(clientQuery.mock.calls[0][1]).toEqual(['org-2', 'dec-1']);
  });
});

describe('listDecisionOutcomes', () => {
  test('scopes to the given organization and decision, newest first', async () => {
    mockQuery.mockResolvedValueOnce([outcomeRow()]);

    const results = await listDecisionOutcomes('org-1', 'dec-1');

    expect(results).toHaveLength(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('order by evaluated_at desc');
    expect(params).toEqual(['org-1', 'dec-1']);
  });
});
