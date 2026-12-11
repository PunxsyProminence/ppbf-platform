import { query, queryOne, withTransaction } from './db';
import { assertNoMedicalRestriction } from './medicalRestrictions';
import {
  CONTEXT_ID_REFUSAL,
  DEFAULT_DIRECTION,
  computeMade,
  listAttempts,
  listAttemptsPage,
  recordAttempt,
  recordReview,
} from './trainingAttempts';

// The failure-first contract, pinned: the verdict is computed from target +
// direction (never caller-supplied), time targets are at_most so a slower
// time is a MISS, a target-less attempt carries no verdict, and every read
// and write is org-scoped with the athlete tenancy check first.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
// The medical gate has its own pg suite; here it is a spy, so the order of the
// checks can be pinned.
jest.mock('./medicalRestrictions', () => ({ assertNoMedicalRestriction: jest.fn(async () => undefined) }));
const mockMedical = assertNoMedicalRestriction as jest.Mock;
const mockTransaction = withTransaction as jest.Mock;

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

describe('computeMade', () => {
  test('at_least: achieving the target or more is made; under is a miss', () => {
    expect(computeMade(10, 10, 'at_least')).toBe(true);
    expect(computeMade(10, 7, 'at_least')).toBe(false);
  });

  test('at_most: a faster time is made; a slower time is a MISS', () => {
    expect(computeMade(90, 88, 'at_most')).toBe(true);
    expect(computeMade(90, 92, 'at_most')).toBe(false);
  });

  test('no target means no verdict -- a measurement, not a make or miss', () => {
    expect(computeMade(null, 12, 'at_least')).toBeNull();
  });

  test('times default at_most; everything else defaults at_least', () => {
    expect(DEFAULT_DIRECTION.time_seconds).toBe('at_most');
    expect(DEFAULT_DIRECTION.reps).toBe('at_least');
    expect(DEFAULT_DIRECTION.load_kg).toBe('at_least');
  });
});

describe('recordAttempt', () => {
  test('an athlete outside the organization is a null, and nothing writes', async () => {
    mockQueryOne.mockResolvedValueOnce(null);

    const result = await recordAttempt({
      organizationId: 'org-1', athleteId: 'ath-other', metricKind: 'reps',
      targetValue: 10, achievedValue: 7, recordedByAccountId: 'acct-1',
    });

    expect(result).toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('the computed verdict and defaulted direction land in the insert', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ attempt_id: 'att-1' })
      .mockResolvedValueOnce({ attempt_id: 'att-1', made: false });

    await recordAttempt({
      organizationId: 'org-1', athleteId: 'ath-1', metricKind: 'time_seconds',
      targetValue: 90, achievedValue: 92, recordedByAccountId: 'acct-1',
    });

    const insertParams = mockQueryOne.mock.calls[1][1] as unknown[];
    // direction defaulted to at_most for a time, so 92 against 90 is a miss.
    expect(insertParams).toContain('at_most');
    expect(insertParams).toContain(false);
  });
});

describe('recordAttempt context id (ATTEMPTS-1, 26E-F2)', () => {
  const base = {
    organizationId: 'org-1', athleteId: 'ath-1', metricKind: 'reps' as const,
    targetValue: 10, achievedValue: 7, recordedByAccountId: 'acct-1',
  };

  test.each([
    ['session', 'pilot.sessions', 'session_id = $3'],
    ['drill_assignment', 'pilot.drill_assignments', 'assignment_id = $3'],
    ['assessment', 'pilot.assessments', 'assessment_id::text = lower($3)'],
  ] as const)('%s: the id is read against this athlete in this organization, then stored', async (contextType, table, idPredicate) => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ '?column?': 1 })
      .mockResolvedValueOnce({ attempt_id: 'att-1' })
      .mockResolvedValueOnce({ attempt_id: 'att-1' });

    await recordAttempt({ ...base, contextType, contextId: '  rec-1  ' });

    const [sql, params] = mockQueryOne.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain(`from ${table}`);
    expect(sql).toContain('organization_id = $1 and athlete_id = $2');
    expect(sql).toContain(idPredicate);
    expect(params).toEqual(['org-1', 'ath-1', 'rec-1']);
    const insertParams = mockQueryOne.mock.calls[2][1] as unknown[];
    expect(insertParams[3]).toBe(contextType);
    expect(insertParams[4]).toBe('rec-1');
  });

  test.each(['session', 'drill_assignment', 'assessment'] as const)(
    '%s: an id that is not this athlete\'s record in this gym (another athlete, another gym, made up) is refused and nothing is written',
    async (contextType) => {
      mockQueryOne
        .mockResolvedValueOnce({ athlete_id: 'ath-1' })
        .mockResolvedValueOnce(null);

      await expect(recordAttempt({ ...base, contextType, contextId: 'rec-of-someone-else' }))
        .rejects.toThrow(CONTEXT_ID_REFUSAL);
      expect(mockQueryOne).toHaveBeenCalledTimes(2);
    },
  );

  test.each(['open_floor', 'film_study', 'technical_sparring', 'sparring_games', 'sparring_drills', 'open_sparring'] as const)(
    '%s has no athlete record: a non-blank id is refused without a read',
    async (contextType) => {
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });

      await expect(recordAttempt({ ...base, contextType, contextId: 'anything' }))
        .rejects.toThrow(CONTEXT_ID_REFUSAL);
      expect(mockQueryOne).toHaveBeenCalledTimes(1);
    },
  );

  test('no context type means open floor, so an id with it is refused', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    await expect(recordAttempt({ ...base, contextId: 'anything' })).rejects.toThrow(CONTEXT_ID_REFUSAL);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('an id over 200 characters is refused without a read', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    await expect(recordAttempt({ ...base, contextType: 'session', contextId: 'x'.repeat(201) }))
      .rejects.toThrow(CONTEXT_ID_REFUSAL);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, null, '', '   '])('a blank id (%p) is no id: no read, stored as null', async (contextId) => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ attempt_id: 'att-1' })
      .mockResolvedValueOnce({ attempt_id: 'att-1' });

    await recordAttempt({ ...base, contextType: 'drill_assignment', contextId });

    expect(String(mockQueryOne.mock.calls[1][0])).toContain('insert into pilot.training_attempts');
    expect((mockQueryOne.mock.calls[1][1] as unknown[])[4]).toBeNull();
  });

  test('with a partly-done mark, a refused id writes nothing (the transaction is never opened)', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce(null);

    await expect(recordAttempt({
      ...base, contextType: 'drill_assignment', contextId: 'asg-of-someone-else',
      partial: { held: 'the jab', didNotHold: 'the slip' },
    })).rejects.toThrow(CONTEXT_ID_REFUSAL);
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockQueryOne).toHaveBeenCalledTimes(2);
  });

  test('the medical refusal still comes first for a sparring context sent with an id', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockMedical.mockRejectedValueOnce(new Error('medical stop'));

    await expect(recordAttempt({ ...base, contextType: 'open_sparring', contextId: 'anything' }))
      .rejects.toThrow('medical stop');
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('an athlete outside the organization is still a null before any record read', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    const result = await recordAttempt({ ...base, contextType: 'session', contextId: 'rec-1' });
    expect(result).toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});

describe('listAttempts', () => {
  test('org- and athlete-scoped, newest first, limit clamped, read from the effective view', async () => {
    mockQuery.mockResolvedValue([]);

    await listAttempts('org-1', 'ath-1', { metricKind: 'reps', limit: 9999 });

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    // BASE-06: reads the effective projection so a coach correction/dispute
    // shows through, but the scoping, ordering and clamp are unchanged.
    expect(sql).toContain('from pilot.v_training_attempts_effective');
    expect(sql).toContain('v.organization_id = $1 and v.athlete_id = $2');
    expect(sql).toContain('order by v.attempted_at desc');
    expect(sql).toContain('limit 200');
    expect(params).toEqual(['org-1', 'ath-1', 'reps']);
  });
});

describe('listAttemptsPage (CAPS-1)', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ attempt_id: `att-${i}` }));

  test('reads one extra row to say older attempts remain, and returns only the page', async () => {
    mockQuery.mockResolvedValue(rows(51));

    const page = await listAttemptsPage('org-1', 'ath-1');

    expect(page.items).toHaveLength(50);
    expect(page.hasMore).toBe(true);
    const [sql] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('limit 51');
  });

  test('a short page has no more', async () => {
    mockQuery.mockResolvedValue(rows(50));

    expect((await listAttemptsPage('org-1', 'ath-1')).hasMore).toBe(false);
  });

  test('the cursor is a keyset on millisecond time then id, scoped to the org and athlete, with a clamped limit', async () => {
    mockQuery.mockResolvedValue([]);

    await listAttemptsPage('org-1', 'ath-1', {
      metricKind: 'reps',
      limit: 9999,
      before: { attemptedAt: '2026-09-07T18:00:00.123Z', attemptId: 'att-7' },
    });

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('v.organization_id = $1 and v.athlete_id = $2');
    expect(sql).toContain("(date_trunc('milliseconds', v.attempted_at), v.attempt_id) < ($4::timestamptz, $5::text)");
    expect(sql).toContain("order by date_trunc('milliseconds', v.attempted_at) desc, v.attempt_id desc");
    expect(sql).toContain('limit 201');
    expect(params).toEqual(['org-1', 'ath-1', 'reps', '2026-09-07T18:00:00.123Z', 'att-7']);
  });
});

describe('recordReview', () => {
  test('a missing attempt is a hidden null and nothing is written', async () => {
    mockQueryOne.mockResolvedValueOnce(null); // getAttemptForReview

    const result = await recordReview({
      organizationId: 'org-1', attemptId: 'att-x', reviewState: 'confirmed', reviewedByAccountId: 'acct-coach',
    });

    expect(result).toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('the corrected verdict is computed server-side from the attempt\'s own direction', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1', direction: 'at_most' }) // getAttemptForReview: a time
      .mockResolvedValueOnce({ review_id: 'rev-1' }) // insert
      .mockResolvedValueOnce({ review_id: 'rev-1', review_state: 'corrected' }); // final select

    await recordReview({
      organizationId: 'org-1', attemptId: 'att-1', reviewState: 'corrected',
      correctedTargetValue: 90, correctedAchievedValue: 88, // faster than target under at_most => made
      reason: 'timing gate glitched; hand time was 88 seconds', reviewedByAccountId: 'acct-coach',
    });

    const insertParams = mockQueryOne.mock.calls[1][1] as unknown[];
    // corrected_made is the 7th value ($7): a made, computed by the module.
    expect(insertParams[6]).toBe(true);
  });

  test('a corrected review with no achieved value is refused before any write', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1', direction: 'at_least' });

    await expect(recordReview({
      organizationId: 'org-1', attemptId: 'att-1', reviewState: 'corrected',
      reason: 'a reason long enough to pass the length gate', reviewedByAccountId: 'acct-coach',
    })).rejects.toThrow(/achieved value/i);
    expect(mockQueryOne).toHaveBeenCalledTimes(1); // only the load, no insert
  });

  test('a dispute with a too-short reason is refused before any write', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1', direction: 'at_least' });

    await expect(recordReview({
      organizationId: 'org-1', attemptId: 'att-1', reviewState: 'disputed',
      reason: 'nope', reviewedByAccountId: 'acct-coach',
    })).rejects.toThrow(/reason/i);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});
