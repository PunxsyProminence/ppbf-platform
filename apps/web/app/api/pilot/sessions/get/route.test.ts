import { NextRequest } from 'next/server';

import { POST } from './route';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// The db layer is the mock boundary: the real access check runs. queryOne
// answers the session read and the athlete's live-row check.
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

const STORED = {
  organization_id: 'org-1', session_id: 'sess-1', athlete_id: 'ATH-1', date: '2026-10-01', rpe: null,
  rpe_method: 'UNKNOWN', duration_minutes: null, notes: '', completed_flag: false,
  created_at: '2026-10-01T17:00:00.000Z', updated_at: '2026-10-01T17:00:00.000Z',
  checked_out_at: null, close_method: null, last_activity_at: null, inactivity_minutes: null,
  session_type: 'sparring', enjoyment: 4,
  a_column_added_later: 'must not reach the athlete',
};

/** What every family read got before D18, and still gets unless the caller is an adult reading their own session. */
const FAMILY = Object.fromEntries(
  Object.entries(STORED).filter(([key]) => !['organization_id', 'a_column_added_later', 'session_type', 'enjoyment'].includes(key)),
);

/** The stored date of birth the dob read answers with; `null` row = no live athlete row. */
let storedDob: { dob: string | null } | null = { dob: null };

function answer(sql: string) {
  if (String(sql).includes('to_char(dob')) return storedDob;
  return String(sql).includes('from pilot.sessions') ? STORED : { athlete_id: 'ATH-1' };
}

const dobReads = () => mockQueryOne.mock.calls.filter(([sql]) => String(sql).includes('to_char(dob'));

const post = () => POST(new NextRequest('http://localhost/api/pilot/sessions/get', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ session_id: 'sess-1' }),
}));

/*
 * #1558 item three: the athlete reads named fields (familyRecordView.ts
 * toFamilySession), never the storage row. Staff keep the row.
 */
describe('POST /api/pilot/sessions/get', () => {
  test('the athlete gets exactly the named fields of their own session', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', accountId: 'acct-ath-1', athleteId: 'ATH-1' }));
    mockQueryOne.mockImplementation(async (sql: string) => answer(sql));

    const response = await post();
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(raw)).toEqual({ found: true, session: FAMILY });
    expect(raw).not.toContain('org-1');
  });

  test('a coach gets the row as the database returned it', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
    mockQueryOne.mockImplementation(async (sql: string) => answer(sql));

    const body = await (await post()).json();

    expect(body).toEqual({ found: true, session: STORED });
  });
});

/*
 * D18 (lane ADULTVIEW-1; an AI decision under Jason's 2026-12-11 words, not
 * his own ruling): an athlete 18 or over by the STORED date of birth reads
 * back the session type and enjoyment they typed, on their own session only.
 * Everyone else gets exactly the body they got before, with no new key.
 * The clock is pinned (Date only) so "18 today" is on the gym's day.
 */
describe('POST /api/pilot/sessions/get, D18 adult read-back', () => {
  const athlete = () => principal({ role: 'athlete', accountId: 'acct-ath-1', athleteId: 'ATH-1' });
  const ONLY_DATE: Array<'hrtime' | 'nextTick' | 'performance' | 'queueMicrotask' | 'requestAnimationFrame' | 'cancelAnimationFrame' | 'requestIdleCallback' | 'cancelIdleCallback' | 'setImmediate' | 'clearImmediate' | 'setInterval' | 'clearInterval' | 'setTimeout' | 'clearTimeout'> = [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout',
  ];
  const at = (instant: string) => jest.useFakeTimers({ now: new Date(instant), doNotFake: ONLY_DATE });

  beforeEach(() => {
    at('2026-12-12T17:00:00.000Z'); // noon on 2026-12-12 at the gym
    mockQueryOne.mockImplementation(async (sql: string) => answer(sql));
  });
  afterEach(() => {
    jest.useRealTimers();
    storedDob = { dob: null };
  });

  test('an athlete who is 18 today reads back their own session type and enjoyment', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    storedDob = { dob: '2008-12-12' };

    const response = await post();
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(raw)).toEqual({ found: true, session: { ...FAMILY, session_type: 'sparring', enjoyment: 4 } });
    expect(raw).not.toContain('org-1');
    expect(raw).not.toContain('a_column_added_later');
    // The dob read is scoped to this gym and this athlete, live rows only.
    expect(dobReads()).toHaveLength(1);
    expect(String(dobReads()[0][0])).toContain('deleted_at is null');
    expect(dobReads()[0][1]).toEqual(['org-1', 'ATH-1']);
  });

  test('an adult who left either answer blank gets null for it, never a made-up value', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    storedDob = { dob: '1990-05-01' };
    mockQueryOne.mockImplementation(async (sql: string) => (
      String(sql).includes('to_char(dob') ? storedDob
        : String(sql).includes('from pilot.sessions') ? { ...STORED, session_type: null, enjoyment: null }
          : { athlete_id: 'ATH-1' }));

    const body = await (await post()).json();

    expect(body).toEqual({ found: true, session: { ...FAMILY, session_type: null, enjoyment: null } });
  });

  test.each([
    ['17, turning 18 tomorrow', { dob: '2008-12-13' }],
    ['no date of birth on file', { dob: null }],
    ['an unreadable date of birth', { dob: 'not a date' }],
    ['no live athlete row for the dob read', null],
  ])('%s: exactly the body every athlete got before, with no new key', async (_label, dob) => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    storedDob = dob;

    const raw = await (await post()).text();

    expect(JSON.parse(raw)).toEqual({ found: true, session: FAMILY });
    expect(raw).not.toContain('session_type');
    expect(raw).not.toContain('enjoyment');
  });

  test('the evening before the 18th birthday at the gym (already the birthday in UTC) is still a minor', async () => {
    at('2026-12-13T03:00:00.000Z'); // 10pm on 2026-12-12 at the gym
    mockRequirePrincipal.mockResolvedValue(athlete());
    storedDob = { dob: '2008-12-13' };

    const raw = await (await post()).text();

    expect(JSON.parse(raw)).toEqual({ found: true, session: FAMILY });
  });

  test('a coach of an adult still gets the row as stored, and no dob is read for them', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
    storedDob = { dob: '1990-05-01' };

    const body = await (await post()).json();

    expect(body).toEqual({ found: true, session: STORED });
    expect(dobReads()).toHaveLength(0);
  });

  test('an adult athlete asking for another athlete\'s session is still refused, and no dob is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', accountId: 'acct-ath-2', athleteId: 'ATH-2' }));
    storedDob = { dob: '1990-05-01' };

    const response = await post();

    // F-10: the same answer as a session id that does not exist.
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"found":false}');
    expect(dobReads()).toHaveLength(0);
  });

  test('a failed dob read is treated as a minor: today\'s body, never an error', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockQueryOne.mockImplementation(async (sql: string) => {
      if (String(sql).includes('to_char(dob')) throw new Error('pool timeout');
      return answer(sql);
    });

    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ found: true, session: FAMILY });
    quiet.mockRestore();
  });

  test.each([
    ['organization_admin', 200],
    ['admin', 200],
    ['platform_owner', 403],
    ['board', 403],
  ] as const)('%s: the same answer as before (row or refusal), and no dob is read', async (role, status) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'], accountId: `acct-${role}` }));
    storedDob = { dob: '1990-05-01' };

    const response = await post();

    expect(response.status).toBe(status);
    if (status === 200) expect(await response.json()).toEqual({ found: true, session: STORED });
    expect(dobReads()).toHaveLength(0);
  });

  test('a parent is still refused, and no dob is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent', accountId: 'acct-parent-1' }));
    storedDob = { dob: '1990-05-01' };

    const response = await post();

    expect(response.status).toBe(403);
    expect(dobReads()).toHaveLength(0);
  });
});
