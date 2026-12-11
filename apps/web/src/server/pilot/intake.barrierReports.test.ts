jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

import { listBarrierReports } from './intake';
import { query } from './db';
import { gymDayIso } from '@/src/lib/gymTime';

const mockQuery = jest.mocked(query);

afterEach(() => {
  jest.clearAllMocks();
});

function year(offset: number): number {
  return new Date().getUTCFullYear() + offset;
}

function row(id: string, dob: string | null) {
  return {
    note_id: `note-${id}`, athlete_id: `ath-${id}`, athlete_name: `Athlete ${id}`, reporter_role: 'parent',
    note_type: 'home_barrier', note_text: 'Something at home.', created_at: '2026-08-10T10:00:00.000Z', athlete_dob: dob,
  };
}

// ADULTWORDS-2 (21I-F3; OD-2026-10-07-008: the guardian link goes dormant at 18; OD-2026-10-04-010: unknown age is a minor).
describe('listBarrierReports athlete_is_adult', () => {
  test('no athlete ids returns nothing without querying', async () => {
    expect(await listBarrierReports('org-1', [], 10)).toEqual({ reports: [], truncated: false });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('reads dob in the same org- and athlete-scoped query', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await listBarrierReports('org-1', ['ath-1'], 10);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('ath.dob');
    expect(String(sql)).toContain('co.organization_id = $1');
    expect(String(sql)).toContain('co.athlete_id = any($2::text[])');
    expect((params as unknown[])[0]).toBe('org-1');
  });

  test('an adult is true; a minor, an athlete turning 18 tomorrow, a null and an unreadable dob are false', async () => {
    // The gym-zone day, as isMinor reads it, so the case holds in any zone.
    const todayIso = gymDayIso(new Date()) as string;
    const t = new Date(`${todayIso}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() + 1);
    const tomorrowYear = t.getUTCFullYear();
    const tomorrowMonthDay = t.toISOString().slice(5, 10);
    mockQuery.mockResolvedValueOnce([
      row('adult', `${year(-30)}-06-15`),
      row('minor', `${year(-12)}-06-15`),
      row('tomorrow', `${tomorrowYear - 18}-${tomorrowMonthDay}`),
      row('null', null),
      row('junk', 'not a date'),
    ]);
    const { reports } = await listBarrierReports('org-1', ['a'], 10);
    expect(reports.map((r) => [r.athlete_id, r.athlete_is_adult])).toEqual([
      ['ath-adult', true], ['ath-minor', false], ['ath-tomorrow', false], ['ath-null', false], ['ath-junk', false],
    ]);
  });

  test('the date of birth never leaves the function: no dob or athlete_dob key, and no date in the serialized rows', async () => {
    const dob = `${year(-30)}-06-15`;
    mockQuery.mockResolvedValueOnce([row('adult', dob), row('minor', `${year(-12)}-06-15`)]);
    const result = await listBarrierReports('org-1', ['a'], 10);
    for (const report of result.reports) {
      expect(Object.keys(report)).not.toEqual(expect.arrayContaining(['dob']));
      expect(Object.keys(report)).not.toContain('athlete_dob');
    }
    const text = JSON.stringify(result);
    expect(text).not.toContain(dob);
    expect(text).not.toContain(`${year(-12)}-06-15`);
    expect(text).not.toContain('dob');
  });

  test('truncation still reads limit + 1 and the extra row is not returned', async () => {
    mockQuery.mockResolvedValueOnce([row('1', null), row('2', null), row('3', null)]);
    const result = await listBarrierReports('org-1', ['a'], 2);
    expect(result.truncated).toBe(true);
    expect(result.reports).toHaveLength(2);
    expect((mockQuery.mock.calls[0][1] as unknown[]).at(-1)).toBe(3);
  });
});
