// A gym's capability flags are gym work: the gym's admin reads and saves them
// for the gym of its own session, and the platform owner does not
// (OD-2026-10-10-004 ruling 3). One use is platform work and is kept: seeding
// a new gym, where the platform owner sets the first flags of a gym it NAMES.
// So the platform owner is refused on GET, refused on a POST that names no
// gym, and admitted on a POST that names one only while that gym has no
// capability row; that write is audited under the gym acted on, in the same
// transaction. platformShelfWrites.pg.test.ts runs the write, and two at once,
// against a real database.

import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { PLATFORM_LIBRARY_ORGANIZATION_ID } from '@/src/server/pilot/platformLibraryScope';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockQuery = jest.mocked(query);
const mockQueryOne = jest.mocked(queryOne);
const mockTransaction = jest.mocked(withTransaction);
const mockAudit = jest.mocked(writePilotAuditEvent);

const URL_BASE = 'http://localhost/api/pilot/admin/gym-capabilities';
const FLAGS = { attendance: true, sparring: false };

// A transaction model: a write lands only if the whole body completes.
const clientQuery = jest.fn();
const client = { query: clientQuery };
let committed: Array<{ sql: string; params: unknown[] }> = [];
// The gyms that already have a capability row. The mock answers an insert the
// way its conflict clause says: `do nothing` over a row affects none.
let gymsWithRow = new Set<unknown>();
// Set by a test to make the write itself fail inside the transaction.
let writeFailure: Error | null = null;

function as(role: string, organizationId = 'org-session') {
  mockPrincipal.mockResolvedValue({ accountId: `${role}-1`, organizationId, role } as never);
}

function get(search = '') {
  return GET(new NextRequest(`${URL_BASE}${search}`));
}

function post(body: Record<string, unknown>) {
  return POST(new NextRequest(URL_BASE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

function expectNothingTouched() {
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockQueryOne).not.toHaveBeenCalled();
  expect(mockTransaction).not.toHaveBeenCalled();
  expect(clientQuery).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.resetAllMocks();
  committed = [];
  gymsWithRow = new Set();
  writeFailure = null;
  mockQueryOne.mockResolvedValue({ capability_access: FLAGS } as never);
  mockAudit.mockResolvedValue(undefined);
  mockTransaction.mockImplementation(async (body) => {
    const pending: Array<{ sql: string; params: unknown[] }> = [];
    clientQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (writeFailure) throw writeFailure;
      if (gymsWithRow.has(params[0]) && /do nothing/i.test(sql)) return { rows: [], rowCount: 0 };
      pending.push({ sql, params });
      return { rows: [], rowCount: 1 };
    });
    const result = await body(client as never);
    committed.push(...pending);
    return result;
  });
});

describe('GET: the gym admin only', () => {
  test.each([
    ['with no organization named', ''],
    ['naming another gym', '?organization_id=org-gym-2'],
    ['naming the gym of its own session', '?organization_id=org-session'],
  ])('refuses the platform owner %s, and reads nothing', async (_label, search) => {
    as('platform_owner');

    const response = await get(search);

    expect(response.status).toBe(403);
    expectNothingTouched();
  });

  test.each(['organization_admin', 'admin'])('%s reads the flags of its own gym', async (role) => {
    as(role, 'org-gym-1');

    const response = await get();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, capabilityAccess: FLAGS });
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-gym-1']);
  });

  test('a gym admin read ignores an organization named in the query', async () => {
    as('organization_admin', 'org-gym-1');

    const response = await get('?organization_id=org-gym-2');

    expect(response.status).toBe(200);
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-gym-1']);
  });

  test.each(['coach', 'athlete', 'parent', 'board', 'staff', 'volunteer'])(
    '%s is refused, as before',
    async (role) => {
      as(role);

      expect((await get()).status).toBe(403);
      expectNothingTouched();
    },
  );
});

describe('POST: the platform owner only for a gym it names that has no flags yet', () => {
  test.each([
    ['no organization_id', { capabilityAccess: FLAGS }],
    ['no organization_id and no flags', {}],
    ['an empty organization_id', { capabilityAccess: FLAGS, organization_id: '' }],
    ['a blank organization_id', { capabilityAccess: FLAGS, organization_id: '   ' }],
    ['a null organization_id', { capabilityAccess: FLAGS, organization_id: null }],
    ['an organization_id that is not text', { capabilityAccess: FLAGS, organization_id: 7 }],
    ['an organization_id that is a list', { capabilityAccess: FLAGS, organization_id: ['org-gym-2'] }],
  ])('refuses the platform owner with %s, and writes nothing', async (_label, body) => {
    as('platform_owner');

    const response = await post(body);

    expect(response.status).toBe(403);
    expectNothingTouched();
    expect(committed).toEqual([]);
  });

  test('the platform owner sets the flags of the gym it names, audited under that gym', async () => {
    as('platform_owner', 'org-session');

    const response = await post({ capabilityAccess: FLAGS, organization_id: '  org-new-gym  ' });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    // The write names the gym acted on, never the gym of the session.
    expect(committed).toHaveLength(1);
    expect(committed[0].sql).toContain('insert into pilot.admin_gym_capability_access');
    expect(committed[0].params).toEqual(['org-new-gym', JSON.stringify(FLAGS), 'platform_owner-1']);
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0]).toEqual({
      event_type: 'update',
      actor_account_id: 'platform_owner-1',
      actor_role: 'platform_owner',
      organization_id: 'org-new-gym',
      entity_type: 'gym_capability_access',
      entity_id: 'org-new-gym',
      details: { capability_access: FLAGS },
    });
    // On the transaction's own client, so the record and the write share it.
    expect(mockAudit.mock.calls[0][1]).toBe(client);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a failed audit record leaves the gym\'s flags unchanged', async () => {
    as('platform_owner');
    mockAudit.mockRejectedValue(new Error('audit insert failed'));

    const response = await post({ capabilityAccess: FLAGS, organization_id: 'org-new-gym' });

    expect(response.status).toBe(500);
    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(committed).toEqual([]);
  });

  // F-14: seeding a new gym is platform work; overwriting a running gym's
  // switches is not (OD-2026-10-10-004 ruling 3).
  test.each([
    ['another gym', 'org-gym-1', FLAGS],
    ['another gym, with an empty set', 'org-gym-1', {}],
    ['the gym of its own session', 'org-session', FLAGS],
  ])('refuses the platform owner over a row that exists: %s', async (_label, gym, capabilityAccess) => {
    as('platform_owner', 'org-session');
    gymsWithRow.add(gym);

    const response = await post({ capabilityAccess, organization_id: gym });

    expect(response.status).toBe(403);
    // The answer a role this route does not admit gets, word for word.
    const refused = await response.json();
    as('coach');
    expect(refused).toEqual(await (await post({ capabilityAccess })).json());
    expect(committed).toEqual([]);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the gym of its own session is seeded like any other while it has no row', async () => {
    as('platform_owner', 'org-session');

    const response = await post({ capabilityAccess: FLAGS, organization_id: 'org-session' });

    expect(response.status).toBe(200);
    expect(committed).toHaveLength(1);
    expect(committed[0].params[0]).toBe('org-session');
    expect(mockAudit.mock.calls[0][0]).toMatchObject({
      actor_role: 'platform_owner',
      organization_id: 'org-session',
      entity_id: 'org-session',
    });
  });

  test.each(['organization_admin', 'admin'])('%s still saves over its own gym\'s row', async (role) => {
    as(role, 'org-gym-1');
    gymsWithRow.add('org-gym-1');

    const response = await post({ capabilityAccess: FLAGS });

    expect(response.status).toBe(200);
    expect(committed).toHaveLength(1);
    expect(committed[0].sql).toContain('do update');
  });

  test('a gym that does not exist: the write fails, nothing is committed or audited', async () => {
    as('platform_owner');
    writeFailure = new Error('violates foreign key constraint');

    const response = await post({ capabilityAccess: FLAGS, organization_id: 'no-such-gym' });

    expect(response.status).toBe(500);
    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(committed).toEqual([]);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(['platform_owner', 'organization_admin'])(
    '%s: a body that is not a JSON object is refused, and no flags are overwritten',
    async (role) => {
      as(role, 'org-gym-1');

      for (const raw of ['null', '[]', '[{"organization_id":"org-gym-2"}]', '"org-gym-2"', '7', '{not json']) {
        const response = await POST(new NextRequest(URL_BASE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: raw,
        }));
        expect([raw, response.status]).toEqual([raw, 400]);
      }
      expectNothingTouched();
      expect(committed).toEqual([]);
    },
  );

  // A save must carry the flags as an object. A missing or misspelled field
  // used to store an empty set over the gym's flags.
  test.each(['platform_owner', 'organization_admin', 'admin'])(
    '%s: a save without a capabilityAccess object is refused, and no flags are overwritten',
    async (role) => {
      as(role, 'org-gym-1');

      const bodies: Array<Record<string, unknown>> = [
        { organization_id: 'org-gym-2' },
        { organization_id: 'org-gym-2', capability_access: FLAGS },
        { organization_id: 'org-gym-2', capabilityAccess: null },
        { organization_id: 'org-gym-2', capabilityAccess: [] },
        { organization_id: 'org-gym-2', capabilityAccess: [FLAGS] },
        { organization_id: 'org-gym-2', capabilityAccess: 'attendance' },
        { organization_id: 'org-gym-2', capabilityAccess: 7 },
        { organization_id: 'org-gym-2', capabilityAccess: true },
      ];
      for (const body of bodies) {
        const response = await post(body);
        expect([JSON.stringify(body), response.status]).toEqual([JSON.stringify(body), 400]);
      }
      expectNothingTouched();
      expect(committed).toEqual([]);
    },
  );

  test.each([
    ['platform_owner', 'org-gym-2'],
    ['organization_admin', 'org-gym-1'],
  ])('%s: an explicit empty object is stored as an empty set', async (role, expectedGym) => {
    as(role, 'org-gym-1');

    const response = await post({ organization_id: 'org-gym-2', capabilityAccess: {} });

    expect(response.status).toBe(200);
    expect(committed).toHaveLength(1);
    expect(committed[0].params.slice(0, 2)).toEqual([expectedGym, '{}']);
  });

  test('the platform evidence shelf is not a gym: refused, nothing written', async () => {
    as('platform_owner');

    const response = await post({
      capabilityAccess: FLAGS,
      organization_id: PLATFORM_LIBRARY_ORGANIZATION_ID,
    });

    expect(response.status).toBe(400);
    expectNothingTouched();
  });

  test.each(['organization_admin', 'admin'])('%s saves the flags of its own gym, unaudited as before', async (role) => {
    as(role, 'org-gym-1');

    const response = await post({ capabilityAccess: FLAGS });

    expect(response.status).toBe(200);
    expect(committed).toHaveLength(1);
    expect(committed[0].params).toEqual(['org-gym-1', JSON.stringify(FLAGS), `${role}-1`]);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(['organization_admin', 'admin'])(
    '%s cannot reach another gym by naming it: the write stays on its own',
    async (role) => {
      as(role, 'org-gym-1');

      const response = await post({ capabilityAccess: FLAGS, organization_id: 'org-gym-2' });

      expect(response.status).toBe(200);
      expect(committed).toHaveLength(1);
      expect(committed[0].params[0]).toBe('org-gym-1');
      expect(mockAudit).not.toHaveBeenCalled();
    },
  );

  test('only boolean flags are stored', async () => {
    as('organization_admin', 'org-gym-1');

    await post({ capabilityAccess: { attendance: true, sparring: 'yes', notes: null } });

    expect(committed[0].params[1]).toBe(JSON.stringify({ attendance: true }));
  });

  test.each(['coach', 'athlete', 'parent', 'board', 'staff', 'volunteer'])(
    '%s is refused even when it names a gym',
    async (role) => {
      as(role);

      const response = await post({ capabilityAccess: FLAGS, organization_id: 'org-gym-2' });

      expect(response.status).toBe(403);
      expectNothingTouched();
    },
  );
});
