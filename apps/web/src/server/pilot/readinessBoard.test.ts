import { query } from './db';
import {
  READINESS_FRESHNESS_HOURS,
  getReadinessBoard,
  readinessStatusForScore,
} from './readinessBoard';

// The board's two honesty rules, pinned: the score bands are deterministic
// over the 1-10 range these staff-entered scores are recorded on (there is
// no check-in and no formula -- see readinessBoard.ts), and the SQL only ever considers
// FRESH readings -- a stale GREEN shown as today's state is the false
// reassurance the UNKNOWN default exists to prevent.

jest.mock('./db', () => ({ query: jest.fn() }));

const mockQuery = query as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

describe('score bands', () => {
  test('map the 1-10 range to triage colors deterministically', () => {
    expect(readinessStatusForScore(10)).toBe('GREEN');
    expect(readinessStatusForScore(7)).toBe('GREEN');
    expect(readinessStatusForScore(6.9)).toBe('YELLOW');
    expect(readinessStatusForScore(4)).toBe('YELLOW');
    expect(readinessStatusForScore(3.9)).toBe('RED');
    expect(readinessStatusForScore(1)).toBe('RED');
  });

  test('a score outside the 1-10 range gets no colour at all (19A-F9)', () => {
    // 0 used to read RED and 1e9 GREEN. Outside isReadinessValueInContract
    // there is no band: null, never GREEN, YELLOW or RED.
    for (const score of [0, -1, 0.99, 10.01, 11, 1e9, -1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(readinessStatusForScore(score)).toBeNull();
    }
  });
});

describe('getReadinessBoard', () => {
  test('queries only fresh readings, latest per athlete, org-scoped', async () => {
    mockQuery.mockResolvedValue([
      { athlete_id: 'ath-1', score: '8.2', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-2', score: '3.0', measured_at: '2026-08-15T11:00:00.000Z' },
    ]);

    const board = await getReadinessBoard('org-1', ['ath-1', 'ath-2', 'ath-3']);

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('distinct on (athlete_id)');
    expect(sql).toContain('organization_id = $1');
    expect(sql).toContain('make_interval(hours => $3)');
    expect(params).toEqual(['org-1', ['ath-1', 'ath-2', 'ath-3'], READINESS_FRESHNESS_HOURS]);

    // ath-3 had no fresh reading: absent, not UNKNOWN, not defaulted.
    expect(board).toEqual([
      { athlete_id: 'ath-1', status: 'GREEN', score: 8.2, measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-2', status: 'RED', score: 3, measured_at: '2026-08-15T11:00:00.000Z' },
    ]);
  });

  test("an athlete whose latest fresh score is outside 1-10 is omitted, not coloured (19A-F9)", async () => {
    mockQuery.mockResolvedValue([
      { athlete_id: 'ath-zero', score: '0', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-huge', score: '1000000000', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-neg', score: '-3', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-over', score: '10.5', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-nan', score: 'NaN', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-low', score: '1', measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-top', score: '10', measured_at: '2026-08-15T12:00:00.000Z' },
    ]);

    const board = await getReadinessBoard('org-1', ['ath-zero', 'ath-huge', 'ath-neg', 'ath-over', 'ath-nan', 'ath-low', 'ath-top']);

    // The range is applied to the row the SQL picked as latest; it is not a
    // SQL filter that would let an older in-range row stand in for it.
    // The WHERE clause names no score at all: any score predicate there
    // (between, >=, <=) would let an older in-range row win distinct on.
    const [sql] = mockQuery.mock.calls[0] as [string, unknown[]];
    const whereClause = sql.slice(sql.toLowerCase().indexOf('where'), sql.toLowerCase().indexOf('order by'));
    expect(whereClause).toContain('organization_id = $1');
    expect(whereClause).not.toMatch(/score/i);
    expect(board).toEqual([
      { athlete_id: 'ath-low', status: 'RED', score: 1, measured_at: '2026-08-15T12:00:00.000Z' },
      { athlete_id: 'ath-top', status: 'GREEN', score: 10, measured_at: '2026-08-15T12:00:00.000Z' },
    ]);
  });

  test('an empty roster never queries', async () => {
    expect(await getReadinessBoard('org-1', [])).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
