import { NextRequest } from 'next/server';

import { GET } from './route';
import { listPersonActivities, getFloorHoursAdmin, listActivityAdjustments } from '@/src/server/pilot/floorHours';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/floorHours', () => ({
  getFloorHoursAdmin: jest.fn(),
  listActivityAdjustments: jest.fn(),
  listPersonActivities: jest.fn(),
  recordActivityAdjustment: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockList = jest.mocked(listPersonActivities);
const mockAdmin = jest.mocked(getFloorHoursAdmin);
const mockAdjustments = jest.mocked(listActivityAdjustments);

function principal(role: string) {
  return {
    accountId: 'acct-admin',
    role,
    organizationId: 'org-a',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft' as const,
  } as never;
}

function get(query: string): Promise<Response> {
  return GET(new NextRequest(`http://localhost/api/pilot/admin/floor-hours${query}`));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue(principal('organization_admin'));
  mockAdmin.mockResolvedValue([] as never);
  mockAdjustments.mockResolvedValue([] as never);
  mockList.mockResolvedValue({ rows: [], total: 0, limit: 200, next: null } as never);
});

describe('CAPS-2 9A-F2: the cursor on the person\'s sessions', () => {
  test('passes the last row\'s date and id to the read, and the person stays required', async () => {
    const response = await get('?person_account_id=person-1&before_occurred_on=2026-03-01&before_activity_id=act-9');

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-a', 'person-1', { activityDomain: undefined }, {
      occurred_on: '2026-03-01',
      activity_id: 'act-9',
    });
  });

  test('no cursor reads the first page as before', async () => {
    await get('?person_account_id=person-1');

    expect(mockList).toHaveBeenCalledWith('org-a', 'person-1', { activityDomain: undefined }, null);
  });

  test('a cursor without a person is refused, not read', async () => {
    const response = await get('?before_occurred_on=2026-03-01&before_activity_id=act-9');

    expect(response.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  test.each([
    ['one value only', '?person_account_id=p&before_occurred_on=2026-03-01'],
    ['the other value only', '?person_account_id=p&before_activity_id=act-9'],
    ['the wrong shape', '?person_account_id=p&before_occurred_on=03/01/2026&before_activity_id=act-9'],
    ['the right shape but not a day', '?person_account_id=p&before_occurred_on=2026-02-31&before_activity_id=act-9'],
    ['a month 13', '?person_account_id=p&before_occurred_on=2026-13-01&before_activity_id=act-9'],
  ])('%s is a 400, not a database error', async (_name, query) => {
    const response = await get(query);

    expect(response.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a real leap day is accepted', async () => {
    const response = await get('?person_account_id=p&before_occurred_on=2028-02-29&before_activity_id=act-9');

    expect(response.status).toBe(200);
  });

  test('who may read does not change: a coach is refused before anything is read', async () => {
    mockPrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await get('?person_account_id=p&before_occurred_on=2026-03-01&before_activity_id=act-9');

    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('the next position and total travel in the answer', async () => {
    mockList.mockResolvedValueOnce({
      rows: [],
      total: 450,
      limit: 200,
      next: { occurred_on: '2026-01-02', activity_id: 'act-100' },
    } as never);

    const body = await (await get('?person_account_id=person-1')).json();

    expect(body.activities.next).toEqual({ occurred_on: '2026-01-02', activity_id: 'act-100' });
    expect(body.activities.total).toBe(450);
  });
});
