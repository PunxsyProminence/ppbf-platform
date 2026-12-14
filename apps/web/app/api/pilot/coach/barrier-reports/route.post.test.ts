import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { describeHandledMarks, markBarrierReportHandled } from '@/src/server/pilot/barrierReportHandledMarks';
import { NotFoundError, ForbiddenError } from '@/src/server/pilot/errors';
import { listAthletesWithBarrierReports, listBarrierReports } from '@/src/server/pilot/intake';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';

// COACHNEED-1 PR c (23B-F5): the route half of a barrier report's "handled" mark. The module's
// SQL and its gates (membership here, barrier report of this gym, the report athlete's reader) are
// proven on a real database in barrierReportHandledMarks.pg.test.ts; this pins the route: the role
// gate before anything runs, the body it accepts, and that the GET never sends a marker's account id.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/intake', () => ({
  BARRIER_NOTE_TYPES: ['home_barrier', 'transportation_barrier'],
  listAthletesWithBarrierReports: jest.fn(),
  listBarrierReports: jest.fn(),
}));

jest.mock('@/src/server/pilot/barrierReportHandledMarks', () => ({
  markBarrierReportHandled: jest.fn(),
  describeHandledMarks: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockMark = jest.mocked(markBarrierReportHandled);
const mockDescribe = jest.mocked(describeHandledMarks);
const mockListAthletes = jest.mocked(listAthletesWithBarrierReports);
const mockListReports = jest.mocked(listBarrierReports);
const mockAccess = jest.mocked(assertActorCanAccessAthlete);

const NOTE = '11111111-1111-4111-8111-111111111111';

function principal(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'coach-1', role: 'coach' as const, organizationId: 'org-1', athleteId: null,
    sessionToken: 'token', authProvider: 'microsoft' as const, ...overrides,
  } as never;
}

function post(body: unknown, url = 'http://localhost/api/pilot/coach/barrier-reports') {
  return new NextRequest(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockMark.mockResolvedValue('marked');
  mockAccess.mockResolvedValue(undefined);
});

describe('COACHNEED-1 PR c: POST /api/pilot/coach/barrier-reports', () => {
  test.each([
    [true, 'marked'],
    [false, 'taken_back'],
  ] as const)('handled %s passes the caller and the report through and answers the outcome', async (handled, outcome) => {
    const caller = principal();
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockMark.mockResolvedValueOnce(outcome);
    const response = await POST(post({ note_id: NOTE, handled }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ ok: true, outcome });
    expect(mockMark).toHaveBeenCalledWith(caller, NOTE, handled);
  });

  test.each(['coach', 'organization_admin', 'admin'])('the %s role reaches the module', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
    expect((await POST(post({ note_id: NOTE, handled: true }))).status).toBe(200);
  });

  test.each(['parent', 'athlete', 'volunteer', 'staff', 'board', 'platform_owner'])('the %s role is refused before anything runs', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
    expect((await POST(post({ note_id: NOTE, handled: true }))).status).toBe(403);
    expect(mockMark).not.toHaveBeenCalled();
  });

  test.each([
    ['no body', 'not json'],
    ['an array', [NOTE, true]],
    ['a missing field', { note_id: NOTE }],
    ['an extra field', { note_id: NOTE, handled: true, athlete_id: 'ada' }],
    ['handled as a string', { note_id: NOTE, handled: 'true' }],
    ['an empty note id', { note_id: '  ', handled: true }],
  ])('%s is a 400 and writes nothing', async (_label, body) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    expect((await POST(post(body))).status).toBe(400);
    expect(mockMark).not.toHaveBeenCalled();
  });

  test('a query string is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    const response = await POST(post({ note_id: NOTE, handled: true }, `http://localhost/api/pilot/coach/barrier-reports?note_id=${NOTE}`));
    expect(response.status).toBe(400);
    expect(mockMark).not.toHaveBeenCalled();
  });

  test('the module\'s refusals keep their status: 404 for a report the caller cannot mark, 403 for no membership here', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockMark.mockRejectedValueOnce(new NotFoundError('Report not found.'));
    expect((await POST(post({ note_id: NOTE, handled: true }))).status).toBe(404);
    mockMark.mockRejectedValueOnce(new ForbiddenError('Forbidden: only a coach or the gym admin of this gym marks a family barrier report handled'));
    expect((await POST(post({ note_id: NOTE, handled: true }))).status).toBe(403);
  });
});

describe('COACHNEED-1 PR c: GET names the handled mark and never sends an account id', () => {
  test('each report carries handled (or null); the marker account columns do not leave', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ada']);
    const base = {
      athlete_id: 'ada', athlete_name: 'Ada', reporter_role: 'parent', note_type: 'home_barrier',
      note_text: 'No ride on Tuesdays.', created_at: '2026-12-10 18:00:00+00', athlete_is_adult: false,
    };
    mockListReports.mockResolvedValueOnce({
      truncated: false,
      reports: [
        { ...base, note_id: 'open-1', handled_at: null, handled_by_account_id: null, handled_by_role: null },
        { ...base, note_id: 'done-1', handled_at: '2026-12-11 15:00:00+00', handled_by_account_id: 'acct-coach-secret', handled_by_role: 'coach' },
      ],
    });
    mockDescribe.mockResolvedValueOnce([null, { by_name: 'Jordan', by_role: 'coach', at: '2026-12-11T15:00:00.000Z' }]);

    const response = await GET(new NextRequest('http://localhost/api/pilot/coach/barrier-reports'));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('acct-coach-secret');
    expect(text).not.toContain('handled_by_account_id');
    const payload = JSON.parse(text) as { barrierReports: Array<{ note_id: string; handled: unknown }> };
    expect(payload.barrierReports.map((report) => [report.note_id, report.handled])).toEqual([
      ['open-1', null],
      ['done-1', { by_name: 'Jordan', by_role: 'coach', at: '2026-12-11T15:00:00.000Z' }],
    ]);
    expect(mockDescribe).toHaveBeenCalledWith('org-1', [
      null,
      { handled_at: '2026-12-11 15:00:00+00', handled_by_account_id: 'acct-coach-secret', handled_by_role: 'coach' },
    ]);
  });
});
