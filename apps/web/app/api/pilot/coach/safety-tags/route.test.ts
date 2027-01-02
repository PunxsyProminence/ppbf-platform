import { NextRequest } from 'next/server';

import * as route from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotRole } from '@/src/server/pilot/contracts';

// Who in the gym carries a hold or restriction tag on the coach's home. As the class screen's route test: the
// real route and the real reads over a small stand-in for the database, which applies a filter only when the
// statement asks for it. The SQL itself runs in sessionRunClass.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
const mockQuery = jest.fn();
jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  query: (sql: string, params: unknown[]) => mockQuery(sql, params),
  queryOne: async (sql: string, params: unknown[]) => (await mockQuery(sql, params))[0] ?? null,
}));

const mockPrincipal = requirePrincipal as jest.Mock;
type Row = Record<string, unknown> & { organization_id: string };
const GYM = 'org-1';
const OTHER_GYM = 'org-2';
const MEMBERS: Row[] = [
  { organization_id: GYM, account_id: 'coach-1', role: 'coach' },
  { organization_id: GYM, account_id: 'coach-ended', role: 'coach', ended: true },
  { organization_id: OTHER_GYM, account_id: 'coach-9', role: 'coach' },
];
const WHY = {
  hold_id: 'hold-1', scope: 'all_training', reason_category: 'medical', reason_text: 'Concussion, left wrist',
  athlete_explanation: 'Rest the wrist.', lift_condition_text: 'Doctor says so', expires_at: '2027-02-03T00:00:00Z',
};
const hold = (organization_id: string, athlete_id: string, over = {}): Row => ({ organization_id, athlete_id, status: 'active', ...WHY, ...over });
const restriction = (organization_id: string, athlete_id: string): Row => ({ organization_id, athlete_id, minimum_end_date: '2027-03-04', release_needed: true });
let athletes: Row[];
let holds: Row[];
let restrictions: Row[];
let failing: string | null;

const asked = (rows: Row[], text: string, filters: Array<[string, (row: Row) => boolean]>) =>
  rows.filter((row) => filters.every(([words, passes]) => !text.includes(words) || passes(row)));

async function database(sql: string, params: unknown[]): Promise<unknown[]> {
  if (failing && sql.includes(failing)) throw new Error('connection lost');
  const ownGym: [string, (row: Row) => boolean] = ['organization_id = $1', (row) => row.organization_id === params[0]];
  if (sql.includes('pilot.organization_memberships')) {
    return asked(MEMBERS, sql, [
      ['om.account_id = $1', (row) => row.account_id === params[0]],
      ['om.organization_id = $2', (row) => row.organization_id === params[1]],
      ['om.active_flag = true', (row) => !row.ended],
    ]);
  }
  if (sql.includes('with swept as')) return [];
  if (sql.includes('from pilot.training_holds')) return asked(holds, sql, [ownGym, ['status = $3', (row) => row.status === params[2]]]);
  if (sql.includes('from pilot.medical_restrictions')) {
    return asked(restrictions, sql, [ownGym, ['athlete_id = any($2::text[])', (row) => (params[1] as string[]).includes(String(row.athlete_id))]]);
  }
  if (sql.includes('from pilot.athletes')) return asked(athletes, sql, [ownGym, ['deleted_at is null', (row) => !row.deleted]]);
  throw new Error(`Unexpected statement: ${sql}`);
}

const principal = (over = {}) => ({ accountId: 'coach-1', role: 'coach', organizationId: GYM, athleteId: null, sessionToken: 'secret-token', ...over });
const get = (query = '') => route.GET(new NextRequest(`http://localhost/api/pilot/coach/safety-tags${query}`));
const LIVE = ['ada', 'ben'];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  failing = null;
  mockPrincipal.mockResolvedValue(principal());
  mockQuery.mockImplementation(database);
  athletes = [
    ...['ada', 'ben', 'deleted'].map((athlete_id) => ({ organization_id: GYM, athlete_id, full_name: 'Sample Name', dob: '2012-05-06', deleted: athlete_id === 'deleted' })),
    { organization_id: OTHER_GYM, athlete_id: 'theirs', full_name: 'Sample Name' },
  ];
  holds = [hold(GYM, 'ada'), hold(GYM, 'deleted'), hold(OTHER_GYM, 'theirs')];
  restrictions = [restriction(GYM, 'ben'), restriction(GYM, 'deleted'), restriction(OTHER_GYM, 'theirs')];
});
afterEach(() => { jest.restoreAllMocks(); });

// Every PilotRole, as a record so a role added to the union fails to compile here until someone decides.
const STAFF: Record<PilotRole, boolean> = {
  coach: true, organization_admin: true, admin: true,
  platform_owner: false, athlete: false, parent: false, board: false, volunteer: false, staff: false,
};

describe('who may read it', () => {
  it.each(Object.keys(STAFF) as PilotRole[])('%s: admitted only for a coach or an organization admin', async (role) => {
    mockPrincipal.mockResolvedValue(principal({ role }));
    const response = await get();
    expect(response.status).toBe(STAFF[role] ? 200 : 403);
    if (!STAFF[role]) {
      // Refused before anything is read, and the refusal carries no list.
      expect(mockQuery).not.toHaveBeenCalled();
      expect(Object.keys(await response.json())).toEqual(['error']);
    }
  });

  it('a signed-out person gets a 401 and nothing is read', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
    expect((await get()).status).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it.each([
    ['a coach whose membership here has ended', { accountId: 'coach-ended' }],
    ["another gym's coach naming this gym", { accountId: 'coach-9' }],
  ])('%s: 403, never an empty list, and nobody is read', async (_who, who) => {
    mockPrincipal.mockResolvedValue(principal(who));
    const response = await get();
    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty('held');
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('only GET is offered', () => {
    expect(Object.keys(route).filter((name) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(name))).toEqual(['GET']);
  });
});

describe('what it answers', () => {
  it("the gym's live athletes: not a deleted one whose hold is active, not another gym's, whatever the address asks for", async () => {
    const response = await get(`?organization_id=${OTHER_GYM}&athlete_id=deleted`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ held: ['ada'], restricted: ['ben'], covered: LIVE });
  });

  it('everyone live, in a large gym too, and someone marked inactive: nobody is left out of who was asked about', async () => {
    athletes = [
      ...Array.from({ length: 300 }, (_, i) => ({ organization_id: GYM, athlete_id: `live-${i}`, active_flag: true })),
      { organization_id: GYM, athlete_id: 'inactive', active_flag: false, gym_status: 'inactive' },
    ];
    holds = [hold(GYM, 'live-299'), hold(GYM, 'inactive')];
    const body = await (await get()).json();
    expect(body.covered).toHaveLength(301);
    expect(body.held).toEqual(['live-299', 'inactive']);
  });

  it('a hold that was lifted or has lapsed is not in it; two holds on one athlete are one id', async () => {
    holds = [hold(GYM, 'ada', { status: 'lifted' }), hold(GYM, 'ada', { status: 'expired' }), hold(GYM, 'ben'), hold(GYM, 'ben', { hold_id: 'hold-2' })];
    expect((await (await get()).json()).held).toEqual(['ben']);
  });

  it('that, never why: ids and nothing else', async () => {
    const text = await (await get()).text();
    for (const list of Object.values(JSON.parse(text)) as unknown[][]) for (const entry of list) expect(typeof entry).toBe('string');
    for (const why of [...Object.values(WHY), 'Sample Name', '2012-05-06', '2027-03-04', 'release_needed', 'reason', 'scope']) expect(text).not.toContain(why);
  });
});

describe('a list that could not be read is said, never shown as nobody', () => {
  it.each([
    ['from pilot.training_holds', { held: 'unreadable', restricted: ['ben'], covered: LIVE }],
    ['from pilot.medical_restrictions', { held: ['ada'], restricted: 'unreadable', covered: LIVE }],
    // With nobody to ask about the hold read answers "none": both are unreadable instead.
    ['from pilot.athletes', { held: 'unreadable', restricted: 'unreadable', covered: 'unreadable' }],
  ])('%s fails', async (statement, expected) => {
    failing = statement;
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
  });
});
