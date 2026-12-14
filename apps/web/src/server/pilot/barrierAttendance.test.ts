// The named pass/fail test of lane BARRIER-1a (CAP-AD-006; plan
// docs/current/BARRIER1_PLAN.md, OVERWATCH: GO on #2518).
//
// What it pins: the minimum group held on BOTH groups of a kind together
// (complementary suppression), 'unavailable' kept apart from
// 'insufficient_data', only complete past quarters accepted, the staff
// membership checked before any read, and nothing that names an athlete in
// what leaves the module. The SQL itself runs against real PostgreSQL in
// barrierAttendance.pg.test.ts.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./sessionStaffNotes', () => ({ staffNoteRoleInOrganization: jest.fn() }));

import type { ActorIdentity } from './access';
import {
  type BarrierGroupRow,
  buildBarrierKinds,
  getBarrierAttendance,
  parseCompletePastQuarter,
} from './barrierAttendance';
import { query } from './db';
import { staffNoteRoleInOrganization } from './sessionStaffNotes';

const mockQuery = query as jest.Mock;
const mockStaffRole = staffNoteRoleInOrganization as jest.Mock;

function row(kind: string, reported: boolean, athletes: number, present: number, absent: number): BarrierGroupRow {
  return { kind, reported, athletes, days_present: present, days_absent: absent };
}

const COACH: ActorIdentity = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach', athleteId: null };

beforeEach(() => {
  jest.clearAllMocks();
  mockStaffRole.mockResolvedValue('coach');
});

describe('the minimum group, on both groups of a kind together', () => {
  test('both groups at 5 or more: figures for both', () => {
    const [home] = buildBarrierKinds([
      row('home_barrier', true, 5, 20, 10),
      row('home_barrier', false, 40, 400, 100),
    ]);
    expect(home).toEqual({
      kind: 'home_barrier',
      status: 'available',
      reported: { athletes: 5, days_present_per_athlete: 4, present_share: 0.67 },
      not_reported: { athletes: 40, days_present_per_athlete: 10, present_share: 0.8 },
    });
  });

  test('a reported group of 4 holds back BOTH groups, so the other side cannot be subtracted from a total', () => {
    const [home] = buildBarrierKinds([
      row('home_barrier', true, 4, 20, 10),
      row('home_barrier', false, 40, 400, 100),
    ]);
    expect(home).toEqual({ kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null });
  });

  test('a not-reported group of 4 holds back both groups too', () => {
    const [home] = buildBarrierKinds([
      row('home_barrier', true, 40, 400, 100),
      row('home_barrier', false, 4, 20, 10),
    ]);
    expect(home.status).toBe('insufficient_data');
    expect(home.reported).toBeNull();
    expect(home.not_reported).toBeNull();
  });

  test('no report of a kind at all (an empty reported group) is held back, never shown as zero', () => {
    const [, transport] = buildBarrierKinds([
      row('transportation_barrier', false, 40, 400, 100),
    ]);
    expect(transport).toEqual({
      kind: 'transportation_barrier', status: 'insufficient_data', reported: null, not_reported: null,
    });
  });

  test('no counted athlete at all reads unavailable, not insufficient and not zero', () => {
    expect(buildBarrierKinds([])).toEqual([
      { kind: 'home_barrier', status: 'unavailable', reported: null, not_reported: null },
      { kind: 'transportation_barrier', status: 'unavailable', reported: null, not_reported: null },
    ]);
  });

  test('each kind is decided on its own groups', () => {
    const kinds = buildBarrierKinds([
      row('home_barrier', true, 6, 30, 6),
      row('home_barrier', false, 30, 300, 30),
      row('transportation_barrier', true, 2, 2, 8),
      row('transportation_barrier', false, 34, 328, 28),
    ]);
    expect(kinds.map((kind) => kind.status)).toEqual(['available', 'insufficient_data']);
  });

  test('a malformed count from the database is refused, not shown', () => {
    expect(() => buildBarrierKinds([row('home_barrier', true, -1, 0, 0)])).toThrow('BOARD_SUMMARY_INVALID_AGGREGATE');
  });

  test('there is no "any barrier" row: exactly the two kinds a family can report', () => {
    expect(buildBarrierKinds([]).map((kind) => kind.kind)).toEqual(['home_barrier', 'transportation_barrier']);
  });
});

describe('only complete past calendar quarters', () => {
  test('a past quarter gives its first and last gym day', () => {
    expect(parseCompletePastQuarter('2026-Q3', '2026-12-09')).toEqual({ quarter: '2026-Q3', from: '2026-07-01', to: '2026-09-30' });
    expect(parseCompletePastQuarter('2024-Q1', '2026-12-09')).toEqual({ quarter: '2024-Q1', from: '2024-01-01', to: '2024-03-31' });
    expect(parseCompletePastQuarter('2025-Q4', '2026-01-01')).toEqual({ quarter: '2025-Q4', from: '2025-10-01', to: '2025-12-31' });
  });

  test('the current quarter is refused, up to and including its last day', () => {
    expect(parseCompletePastQuarter('2026-Q4', '2026-12-09')).toBeNull();
    expect(parseCompletePastQuarter('2026-Q4', '2026-12-31')).toBeNull();
    expect(parseCompletePastQuarter('2026-Q4', '2027-01-01')).toEqual({ quarter: '2026-Q4', from: '2026-10-01', to: '2026-12-31' });
  });

  test('a future quarter, a malformed one, or none is refused', () => {
    for (const value of ['2027-Q1', '2026-Q5', '2026-Q0', '2026Q3', '2026-q3', ' 2026-Q3', '2026-Q3 ', '1999-Q4', '', null]) {
      expect(parseCompletePastQuarter(value, '2026-12-09')).toBeNull();
    }
  });
});

describe('getBarrierAttendance', () => {
  const WINDOW = { quarter: '2026-Q3', from: '2026-07-01', to: '2026-09-30' };

  test('without an active staff membership here, nothing is read', async () => {
    mockStaffRole.mockResolvedValue(null);
    await expect(getBarrierAttendance(COACH, WINDOW)).rejects.toThrow(/^Forbidden/);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('reads the caller\'s own gym, the quarter\'s days, the two kinds and the gym\'s time zone', async () => {
    mockQuery.mockResolvedValue([]);
    await getBarrierAttendance(COACH, WINDOW);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-1', '2026-07-01', '2026-09-30', ['home_barrier', 'transportation_barrier'], 'America/New_York']);
    expect(sql).toContain('from pilot.attendance_reconciled r');
    expect(sql).toContain('a.deleted_at is null');
    // A report's text, author and id are never selected: from a report, only which athlete and which kind.
    expect(sql).not.toMatch(/note_text|coach_account_id|note_id|full_name/);
    expect(sql).toContain('select distinct co.athlete_id, co.note_type');
    // A row a staff role wrote under a barrier type is not a family's report.
    expect(sql).toContain("and (co.author_role is null or co.author_role = 'parent')");
  });

  test('what leaves names no athlete', async () => {
    mockQuery.mockResolvedValue([
      row('home_barrier', true, 5, 20, 10),
      row('home_barrier', false, 40, 400, 100),
    ]);
    const answer = await getBarrierAttendance(COACH, WINDOW);
    expect(answer).toMatchObject({
      scope: 'organization_aggregate',
      quarter: '2026-Q3',
      from: '2026-07-01',
      to: '2026-09-30',
      minimum_group_size: 5,
      time_zone: 'America/New_York',
    });
    expect(JSON.stringify(answer)).not.toMatch(/athlete_id|full_name|name"|acct-|note/);
  });
});
