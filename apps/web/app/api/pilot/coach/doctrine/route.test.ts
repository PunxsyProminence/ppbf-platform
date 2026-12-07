// The named pass/fail test of lane DOC-1, PR DOC-1b (plan
// docs/current/DOC1_COACH_DOCTRINE_PLAN.md section 6): who may read and write
// the gym's coach doctrine, and that the organization always comes from the
// principal. The data layer is mocked here; its organization filter is proved
// against a real database in src/server/pilot/coachDoctrine.pg.test.ts.

import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import {
  createDoctrineEntry,
  editDoctrineEntry,
  listDoctrine,
  retireDoctrineEntry,
} from '@/src/server/pilot/coachDoctrine';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/coachDoctrine', () => {
  const actual = jest.requireActual('@/src/server/pilot/coachDoctrine');
  return {
    ...actual,
    listDoctrine: jest.fn(),
    createDoctrineEntry: jest.fn(),
    editDoctrineEntry: jest.fn(),
    retireDoctrineEntry: jest.fn(),
  };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockList = listDoctrine as jest.Mock;
const mockCreate = createDoctrineEntry as jest.Mock;
const mockEdit = editDoctrineEntry as jest.Mock;
const mockRetire = retireDoctrineEntry as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const ALL_ROLES: PilotRole[] = [
  'platform_owner', 'organization_admin', 'admin', 'board', 'coach', 'athlete', 'parent', 'volunteer', 'staff',
];
const STAFF: PilotRole[] = ['coach', 'organization_admin', 'admin'];

const ENTRY_ID = '5f0c1a52-8d3e-4c7b-9a61-2b7e4d9c0f13';
const OTHER_GYM_ID = '9a3d7e21-4b6f-4e08-8c2d-71f5a0b3e6c4';
const ENTRY = {
  entry_id: ENTRY_ID, title: 'Hands up', body: 'Always.', area: 'boxing', active: true,
  created_at: '2026-12-07T00:00:00Z', created_by_name: 'Coach A', updated_at: null, updated_by_name: null,
};

function principal(role: PilotRole, organizationId = 'org-mine'): PilotPrincipal {
  return {
    accountId: `acct-${role}`, role, organizationId, athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal;
}

const URL_BASE = 'http://localhost/api/pilot/coach/doctrine';
const get = (query = '') => new NextRequest(`${URL_BASE}${query}`);
const send = (method: 'POST' | 'PATCH', body: unknown) =>
  new NextRequest(URL_BASE, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  mockList.mockResolvedValue([ENTRY]);
  mockCreate.mockResolvedValue(ENTRY);
  mockEdit.mockResolvedValue({ ...ENTRY, title: 'New' });
  mockRetire.mockResolvedValue({ ...ENTRY, active: false });
});
afterEach(() => jest.clearAllMocks());

const dataLayerCalls = () =>
  mockList.mock.calls.length + mockCreate.mock.calls.length + mockEdit.mock.calls.length + mockRetire.mock.calls.length;

describe('role matrix over all nine roles', () => {
  test.each(ALL_ROLES)('%s', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const allowed = STAFF.includes(role);
    const statuses = [
      (await GET(get())).status,
      (await POST(send('POST', { title: 'T', body: 'B' }))).status,
      (await PATCH(send('PATCH', { entry_id: ENTRY_ID, action: 'edit', title: 'T', body: 'B' }))).status,
      (await PATCH(send('PATCH', { entry_id: ENTRY_ID, action: 'retire' }))).status,
    ];
    expect(statuses).toEqual(allowed ? [200, 201, 200, 200] : [403, 403, 403, 403]);
    expect(dataLayerCalls()).toBe(allowed ? 4 : 0);
    expect(mockAudit).toHaveBeenCalledTimes(allowed ? 3 : 0);
  });

  test('a refused role is refused before its request is read: a malformed or odd request still answers 403', async () => {
    mockPrincipal.mockResolvedValue(principal('athlete'));
    const raw = (method: 'POST' | 'PATCH', body: string) => new NextRequest(URL_BASE, { method, body });
    expect((await POST(raw('POST', '{not json'))).status).toBe(403);
    // PATCH: malformed JSON, an unknown action, and no entry_id would each be a
    // 400 if the gate ran after the body (reviewer finding on #2488).
    expect((await PATCH(raw('PATCH', '{not json'))).status).toBe(403);
    expect((await PATCH(send('PATCH', { action: 'delete', entry_id: ENTRY_ID }))).status).toBe(403);
    expect((await PATCH(send('PATCH', {}))).status).toBe(403);
    expect((await GET(get('?include_retired=%%%'))).status).toBe(403);
    expect(dataLayerCalls()).toBe(0);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('the organization is always the principal\'s', () => {
  test('reads and writes pass the principal\'s organization; one named in the request is ignored', async () => {
    mockPrincipal.mockResolvedValue(principal('coach', 'org-mine'));
    await GET(get('?organization_id=org-other&include_retired=true'));
    await POST(send('POST', { organization_id: 'org-other', title: 'T', body: 'B' }));
    await PATCH(send('PATCH', { organization_id: 'org-other', entry_id: ENTRY_ID, action: 'edit', title: 'T', body: 'B' }));
    await PATCH(send('PATCH', { organization_id: 'org-other', entry_id: ENTRY_ID, action: 'retire' }));

    expect(mockList).toHaveBeenCalledWith('org-mine', true);
    const writer = { organizationId: 'org-mine', accountId: 'acct-coach', role: 'coach' };
    expect(mockCreate).toHaveBeenCalledWith(writer, { title: 'T', body: 'B', area: null });
    expect(mockEdit).toHaveBeenCalledWith(writer, ENTRY_ID, { title: 'T', body: 'B', area: null });
    expect(mockRetire).toHaveBeenCalledWith(writer, ENTRY_ID);
    for (const [event] of mockAudit.mock.calls) expect(event.organization_id).toBe('org-mine');
  });

  test('another gym\'s entry answers 404, the same as a missing one, and writes no audit row', async () => {
    mockPrincipal.mockResolvedValue(principal('organization_admin'));
    mockEdit.mockResolvedValue(null);
    mockRetire.mockResolvedValue(null);
    const edit = await PATCH(send('PATCH', { entry_id: OTHER_GYM_ID, action: 'edit', title: 'T', body: 'B' }));
    const retire = await PATCH(send('PATCH', { entry_id: OTHER_GYM_ID, action: 'retire' }));
    expect([edit.status, retire.status]).toEqual([404, 404]);
    expect(await edit.json()).toEqual({ error: 'Not found' });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('an entry_id that is no entry id (not a UUID, or holding a NUL) answers 404 without reaching the data layer', async () => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    for (const entry_id of ['entry-1', `${ENTRY_ID}\u0000`, 'x'.repeat(5000)]) {
      expect((await PATCH(send('PATCH', { entry_id, action: 'retire' }))).status).toBe(404);
    }
    expect(dataLayerCalls()).toBe(0);
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('content and audit', () => {
  beforeEach(() => mockPrincipal.mockResolvedValue(principal('coach')));

  test('an area outside the list, an empty title or a missing entry_id is refused before the data layer', async () => {
    expect((await POST(send('POST', { title: 'T', body: 'B', area: 'nutrition' }))).status).toBe(400);
    expect((await POST(send('POST', { title: '  ', body: 'B' }))).status).toBe(400);
    expect((await PATCH(send('PATCH', { action: 'retire' }))).status).toBe(400);
    expect((await PATCH(send('PATCH', { entry_id: ENTRY_ID, action: 'delete' }))).status).toBe(400);
    expect(dataLayerCalls()).toBe(0);
  });

  test('each write writes one audit row naming the action and area, never the words', async () => {
    await POST(send('POST', { title: 'Secret title words', body: 'Secret body words', area: 'boxing' }));
    expect(mockAudit).toHaveBeenCalledTimes(1);
    const [event] = mockAudit.mock.calls[0];
    expect(event).toMatchObject({
      event_type: 'create', entity_type: 'coach_doctrine_entry', entity_id: ENTRY_ID,
      details: { action: 'add', area: 'boxing' },
      // SHADOW reading the doctrine is out of scope: not even its audit trail.
      shadow_mirror: false,
    });
    expect(JSON.stringify(event)).not.toMatch(/Secret|Hands up|Always/);
  });
});
