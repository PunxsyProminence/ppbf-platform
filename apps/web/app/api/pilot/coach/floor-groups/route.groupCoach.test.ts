import { NextRequest } from 'next/server';

import { POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';

/* Audit F-08 (A-011), through the real route and the real floorGroups module:
   route.test.ts replaces that module, so the check would not run there. The
   fake database answers the three statements add_group makes, including the
   foreign key that used to tell an unknown account id from another gym's.
   Which memberships count is SQL, and floorGroups.pg.test.ts runs it. */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const mockQueryOne = jest.mocked(queryOne);
const mockQuery = jest.requireMock('@/src/server/pilot/db').query as jest.Mock;

const memberships: Record<string, { organization_id: string; role: string }> = {
  'acct-coach': { organization_id: 'org-a', role: 'coach' },
  'acct-admin': { organization_id: 'org-a', role: 'organization_admin' },
  'acct-parent': { organization_id: 'org-a', role: 'parent' },
  'acct-elsewhere': { organization_id: 'org-b', role: 'coach' },
};
let groups: Array<Record<string, unknown>>;
let warn: jest.SpyInstance;

beforeEach(() => {
  groups = [];
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockQueryOne.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('from pilot.floor_plans_daily')) {
      return params[0] === 'org-a' && params[1] === 'plan-a1' ? { plan_id: 'plan-a1', class_id: null } as never : null;
    }
    if (sql.includes('pilot.organization_memberships')) {
      const [accountId, organizationId, roles] = params as [string, string, string[]];
      const row = memberships[accountId];
      return row && row.organization_id === organizationId && roles.includes(row.role) ? { account_id: accountId } as never : null;
    }
    if (sql.includes('insert into pilot.floor_plan_groups')) {
      const coach = params[7] as string | null;
      if (coach && !memberships[coach]) throw Object.assign(new Error('foreign key'), { code: '23503' });
      groups.push({ group_id: params[1], group_name: params[3], coach_account_id: coach });
      return { group_id: params[1] } as never;
    }
    throw new Error(`test bug: unexpected statement ${sql}`);
  });
  mockQuery.mockImplementation(async (sql: string) => (sql.includes('from pilot.floor_plan_groups') ? groups : []));
});

afterEach(() => jest.restoreAllMocks());

async function addGroup(role: PilotPrincipal['role'], extra: Record<string, unknown>) {
  jest.mocked(requirePrincipal).mockResolvedValue({
    accountId: 'acct-coach', role, organizationId: 'org-a', athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
  const response = await POST(new NextRequest('http://localhost/api/pilot/coach/floor-groups', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add_group', plan_id: 'plan-a1', group_name: 'G1', ...extra }),
  }));
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

test.each(['coach', 'organization_admin', 'admin'] as const)(
  'F-08: to a %s, an unknown account, another gym\'s coach and a parent are one and the same refusal, and nothing is stored',
  async (role) => {
    const unknown = await addGroup(role, { coach_account_id: 'acct-nobody' });
    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.body)).toEqual({ error: 'Not found' });
    expect(await addGroup(role, { coach_account_id: 'acct-elsewhere' })).toEqual(unknown);
    expect(await addGroup(role, { coach_account_id: 'acct-parent' })).toEqual(unknown);
    // An unknown plan is the same answer again.
    expect(await addGroup(role, { plan_id: 'plan-none' })).toEqual(unknown);
    expect(groups).toEqual([]);

    // The reason is logged, without the account id that was tried.
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith('[floor-groups] add_group refused', expect.objectContaining({
      reason: 'coach_account_id is not an active coach or admin of this gym',
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/acct-/);
  },
);

test.each(['coach', 'organization_admin'] as const)(
  'F-08: a %s still names a coach or an admin of the gym, or nobody',
  async (role) => {
    for (const coach of ['acct-coach', 'acct-admin']) {
      const saved = await addGroup(role, { coach_account_id: coach });
      expect(saved.status).toBe(200);
      expect(JSON.parse(saved.body).item).toMatchObject({ coach_account_id: coach });
    }
    for (const none of [{}, { coach_account_id: null }, { coach_account_id: '  ' }]) {
      const saved = await addGroup(role, none);
      expect(saved.status).toBe(200);
      expect(JSON.parse(saved.body).item).toMatchObject({ coach_account_id: null });
    }
    expect(warn).not.toHaveBeenCalled();
  },
);
