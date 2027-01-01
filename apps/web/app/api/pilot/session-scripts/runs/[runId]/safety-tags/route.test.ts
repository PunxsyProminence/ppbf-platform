import { NextRequest } from 'next/server';

import * as route from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotRole } from '@/src/server/pilot/contracts';

// Who in a live session carries a hold or restriction tag (OPEN-1). The real route, the real run check
// (athletesToCheckInOwnRun) and the real hold and restriction reads run here over a small stand-in for the
// database, so a filter dropped from any of them shows as a name that should not be there. The stand-in
// applies a filter only when the statement asks for it; the SQL itself runs in sessionRunClass.pg.test.ts.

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
const own = (row: Record<string, unknown>): Row => ({ organization_id: GYM, ...row });
const other = (row: Record<string, unknown>): Row => ({ organization_id: OTHER_GYM, ...row });

const MEMBERS = [
  own({ account_id: 'coach-1', role: 'coach' }),
  own({ account_id: 'coach-2', role: 'coach' }),
  own({ account_id: 'coach-ended', role: 'coach', ended: true }),
  other({ account_id: 'coach-9', role: 'coach' }),
];
let runs: Row[];
let athletes: Row[];
let marks: Row[];
let registrations: Row[];
let register: Row[];
let holds: Row[];
let restrictions: Row[];
let failing: string | null;

const WHY = {
  hold_id: 'hold-1', scope: 'all_training', reason_category: 'medical', reason_text: 'Concussion, left wrist',
  athlete_explanation: 'Rest the wrist.', lift_condition_text: 'Doctor says so', expires_at: '2027-02-03T00:00:00Z',
};
const hold = (organization_id: string, athlete_id: string, over = {}): Row => ({ organization_id, athlete_id, status: 'active', ...WHY, ...over });

/** Keeps the rows that pass each filter the statement spells out. */
function asked(rows: Row[], text: string, filters: Array<[string, (row: Row) => boolean]>) {
  return rows.filter((row) => filters.every(([words, passes]) => !text.includes(words) || passes(row)));
}

async function database(sql: string, params: unknown[]): Promise<unknown[]> {
  if (failing && sql.includes(failing)) throw new Error('connection lost');
  if (sql.includes('pilot.organization_memberships')) {
    return asked(MEMBERS, sql, [
      ['om.account_id = $1', (row) => row.account_id === params[0]],
      ['om.organization_id = $2', (row) => row.organization_id === params[1]],
      ['om.active_flag = true', (row) => !row.ended],
    ]);
  }
  if (sql.includes('from pilot.session_script_runs')) {
    return asked(runs, sql, [
      ['organization_id = $1', (row) => row.organization_id === params[0]],
      ['run_id = $2', (row) => row.run_id === params[1]],
      ['delivered_by_account_id = $3', (row) => row.delivered_by_account_id === params[2]],
    ]);
  }
  const live = (row: Row) => !athletes.some((one) => one.organization_id === row.organization_id && one.athlete_id === row.athlete_id && one.deleted);
  if (sql.includes('from pilot.session_run_athletes m')) {
    return asked(marks, sql, [
      ['m.organization_id = $1', (row) => row.organization_id === params[0]],
      ['m.run_id = $2', (row) => row.run_id === params[1]],
      ['m.removed_at is null', (row) => !row.removed],
      ['a.deleted_at is null', live],
    ]);
  }
  for (const [table, rows] of [['scheduler_registrations', registrations], ['scheduler_attendance', register]] as const) {
    if (!sql.includes(`from pilot.${table}`)) continue;
    return asked(rows, sql, [
      ['where organization_id = $1', (row) => row.organization_id === params[0]],
      ['class_id = $2', (row) => row.class_id === params[1]],
      ["status = 'registered'", (row) => row.status === 'registered'],
      ["status = 'present'", (row) => row.status === 'present'],
      ['deleted_athlete.deleted_at is not null', live],
    ]);
  }
  if (sql.includes('with swept as')) return [];
  if (sql.includes('from pilot.training_holds')) {
    return asked(holds, sql, [
      ['organization_id = $1', (row) => row.organization_id === params[0]],
      ['status = $3', (row) => row.status === params[2]],
    ]);
  }
  if (sql.includes('from pilot.medical_restrictions')) {
    return asked(restrictions, sql, [
      ['organization_id = $1', (row) => row.organization_id === params[0]],
      ['athlete_id = any($2::text[])', (row) => (params[1] as string[]).includes(String(row.athlete_id))],
    ]);
  }
  throw new Error(`Unexpected statement: ${sql}`);
}

function principal(overrides: Record<string, unknown> = {}) {
  return { accountId: 'coach-1', role: 'coach', organizationId: GYM, athleteId: null, sessionToken: 'secret-token', ...overrides };
}

const URL_FOR = 'http://localhost/api/pilot/session-scripts/runs/run-1/safety-tags';
const get = (runId = 'run-1', url = URL_FOR) => route.GET(new NextRequest(url), { params: Promise.resolve({ runId }) });
const dataReads = () => mockQuery.mock.calls.filter(([sql]) => /training_holds|medical_restrictions/.test(String(sql)));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  failing = null;
  mockPrincipal.mockResolvedValue(principal());
  mockQuery.mockImplementation(database);
  runs = [
    own({ run_id: 'run-1', delivered_by_account_id: 'coach-1', run_state: 'in_progress', class_id: 'class-1' }),
    // Left running when this coach's membership ended.
    own({ run_id: 'run-3', delivered_by_account_id: 'coach-ended', run_state: 'in_progress', class_id: 'class-1' }),
    other({ run_id: 'run-9', delivered_by_account_id: 'coach-9', run_state: 'in_progress', class_id: 'class-1' }),
  ];
  // The same ids in both gyms: only the gym tells them apart.
  const ids = ['marked', 'signed-up', 'self-checked-in', 'waitlisted', 'absent', 'taken-back', 'elsewhere', 'deleted'];
  athletes = [GYM, OTHER_GYM].flatMap((organization_id) => ids.map((athlete_id) => ({ organization_id, athlete_id, deleted: athlete_id === 'deleted' })));
  marks = [own({ run_id: 'run-1', athlete_id: 'marked' }), own({ run_id: 'run-1', athlete_id: 'deleted' }), own({ run_id: 'run-1', athlete_id: 'taken-back', removed: true }), own({ run_id: 'run-2', athlete_id: 'elsewhere' })];
  registrations = [
    own({ class_id: 'class-1', athlete_id: 'signed-up', status: 'registered' }),
    own({ class_id: 'class-1', athlete_id: 'waitlisted', status: 'waitlisted' }),
    own({ class_id: 'class-1', athlete_id: 'deleted', status: 'registered' }),
    own({ class_id: 'class-2', athlete_id: 'elsewhere', status: 'registered' }),
  ];
  register = [
    own({ class_id: 'class-1', athlete_id: 'self-checked-in', status: 'present', method: 'self' }),
    own({ class_id: 'class-1', athlete_id: 'absent', status: 'absent' }),
    own({ class_id: 'class-1', athlete_id: 'deleted', status: 'present' }),
  ];
  holds = ids.map((athlete_id) => hold(GYM, athlete_id));
  restrictions = ids.map((athlete_id) => own({ athlete_id, minimum_end_date: '2027-03-04', release_needed: true }));
});
afterEach(() => { jest.restoreAllMocks(); });

const IN_THIS_SESSION = ['marked', 'self-checked-in', 'signed-up'];
const body = async (response: Response) => {
  const read = await response.json() as { held: string[] | 'unreadable'; restricted: string[] | 'unreadable' };
  const sorted = (list: string[] | 'unreadable') => (Array.isArray(list) ? [...list].sort() : list);
  return { held: sorted(read.held), restricted: sorted(read.restricted) };
};

// Every PilotRole, as a record so a role added to the union fails to compile here until someone decides.
const STAFF: Record<PilotRole, boolean> = {
  coach: true, organization_admin: true, admin: true,
  platform_owner: false, athlete: false, parent: false, board: false, volunteer: false, staff: false,
};

describe('who may read who carries a tag', () => {
  it.each(Object.keys(STAFF) as PilotRole[])('%s: admitted only for a coach or an organization admin', async (role) => {
    mockPrincipal.mockResolvedValue(principal({ role }));
    const response = await get();
    expect(response.status).toBe(STAFF[role] ? 200 : 403);
    if (!STAFF[role]) {
      // Refused before anything is read, and the refusal carries neither list.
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
    ["another gym's coach, this gym's run", { accountId: 'coach-9', organizationId: OTHER_GYM }, 'run-1'],
    ["this gym's coach, another gym's run", {}, 'run-9'],
    ["another coach's run in this gym", { accountId: 'coach-2' }, 'run-1'],
    ['a coach whose membership here has ended, their own live run', { accountId: 'coach-ended' }, 'run-3'],
    ['a run that does not exist', {}, 'run-none'],
  ])('%s: 404, never an empty list, and no hold is read', async (_who, who, runId) => {
    mockPrincipal.mockResolvedValue(principal(who));
    const response = await get(runId);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'SESSION_RUN_NOT_FOUND' });
    expect(dataReads()).toEqual([]);
  });

  it('a session that is over answers 409, never an empty list', async () => {
    runs[0].run_state = 'completed';
    const response = await get();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'SESSION_RUN_NOT_LIVE' });
    expect(dataReads()).toEqual([]);
  });

  it.each(['', '  ', 'run\u0000-1'])('a run id that is blank or holds a NUL (%j) is a 400', async (runId) => {
    expect((await get(runId)).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('only GET is offered: this route writes nothing', () => {
    expect(Object.keys(route).filter((name) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(name))).toEqual(['GET']);
  });
});

describe('who carries one', () => {
  it('everyone marked here, signed up, or Present by their own check-in; not waitlisted, absent, taken back, in another class or deleted', async () => {
    const response = await get();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await body(response)).toEqual({ held: IN_THIS_SESSION, restricted: IN_THIS_SESSION });
  });

  it('a session tied to no class: those marked here only', async () => {
    runs[0].class_id = null;
    expect(await body(await get())).toEqual({ held: ['marked'], restricted: ['marked'] });
  });

  it("another gym's rows never count, whatever the address asks for", async () => {
    holds = IN_THIS_SESSION.map((id) => hold(OTHER_GYM, id));
    restrictions = IN_THIS_SESSION.map((athlete_id) => other({ athlete_id, minimum_end_date: '2027-03-04', release_needed: true }));
    expect(await body(await get('run-1', `${URL_FOR}?organization_id=${OTHER_GYM}`))).toEqual({ held: [], restricted: [] });
  });

  it("another gym's mark, sign-up or register row puts nobody in this session", async () => {
    marks = [other({ run_id: 'run-1', athlete_id: 'elsewhere' })];
    registrations = [other({ class_id: 'class-1', athlete_id: 'signed-up', status: 'registered' })];
    register = [other({ class_id: 'class-1', athlete_id: 'self-checked-in', status: 'present' })];
    expect(await body(await get())).toEqual({ held: [], restricted: [] });
  });

  it('a hold that was lifted or has lapsed carries no tag', async () => {
    holds = [hold(GYM, 'marked', { status: 'lifted' }), hold(GYM, 'signed-up', { status: 'expired' })];
    expect((await body(await get())).held).toEqual([]);
  });

  it('two holds on one athlete are one id', async () => {
    holds = [hold(GYM, 'marked'), hold(GYM, 'marked', { hold_id: 'hold-2' })];
    expect((await (await get()).json()).held).toEqual(['marked']);
  });
});

describe('that, never why', () => {
  it('the answer is two lists of ids: no reason, category, scope, note, name or date', async () => {
    const text = await (await get()).text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['held', 'restricted']);
    for (const list of Object.values(JSON.parse(text)) as unknown[][]) {
      for (const entry of list) expect(typeof entry).toBe('string');
    }
    for (const why of [...Object.values(WHY), '2027-03-04', 'release_needed', 'minimum_end_date', 'reason', 'scope', 'dob', 'full_name']) {
      expect(text).not.toContain(why);
    }
  });
});

describe('a list that could not be read is said, never shown as nobody', () => {
  it.each([
    ['from pilot.training_holds', { held: 'unreadable', restricted: IN_THIS_SESSION }],
    ['from pilot.medical_restrictions', { held: IN_THIS_SESSION, restricted: 'unreadable' }],
  ])('%s fails: that list alone is unreadable', async (statement, expected) => {
    failing = statement;
    const response = await get();
    expect(response.status).toBe(200);
    expect(await body(response)).toEqual(expected);
  });

  it.each(['session_run_athletes m', 'scheduler_registrations', 'scheduler_attendance'])('who is in the session could not be read (%s): a 500, with no list', async (table) => {
    failing = `from pilot.${table}`;
    const response = await get();
    expect(response.status).toBe(500);
    expect(await response.json()).not.toHaveProperty('held');
  });
});
