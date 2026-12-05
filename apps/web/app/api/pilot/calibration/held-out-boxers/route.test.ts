// The held-out boxers route (PUNCH-1 item 7, PR 7b-2; GO 7412772776 on #2390,
// 7-Q3 A, Q7 A). With gold.ts and the boxer list mocked, what this pins:
// - an organization admin only; no session is a 401;
// - GET shows a boxer's letter and the day held out, and nothing else: no
//   boxer id, no count, no name;
// - POST holds out ONE boxer of this gym by id, and audits the letter and how
//   many records tightened, with shadow_mirror off, inside the hold-out's own
//   transaction (a failed audit write is a failed hold-out);
// - no way back: no PUT or DELETE.

import type { NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { holdOutBoxerGroup, listHeldOutBoxerGroups } from '@/src/server/pilot/calibration/gold';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listBoxerGroups } from '@/src/server/pilot/teachShadow/takeMarks';

import { GET, HELD_OUT_ROLES, POST } from './route';

jest.mock('@/src/server/pilot/calibration/gold', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/gold');
  return { ...actual, holdOutBoxerGroup: jest.fn(), listHeldOutBoxerGroups: jest.fn() };
});

jest.mock('@/src/server/pilot/teachShadow/takeMarks', () => {
  const actual = jest.requireActual('@/src/server/pilot/teachShadow/takeMarks');
  return { ...actual, listBoxerGroups: jest.fn() };
});

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockHoldOut = holdOutBoxerGroup as jest.Mock;
const mockHeldOut = listHeldOutBoxerGroups as jest.Mock;
const mockGroups = listBoxerGroups as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const ORG = 'org-1';
const ADMIN = { accountId: 'admin-1', role: 'organization_admin', organizationId: ORG } as unknown as PilotPrincipal;
const BOXER_A = '55555555-5555-4555-8555-555555555555';
const BOXER_B = '66666666-6666-4666-8666-666666666666';

function get(): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/held-out-boxers') as unknown as NextRequest;
}

function post(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/held-out-boxers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue(ADMIN);
  mockGroups.mockResolvedValue([
    { boxerGroupId: BOXER_A, label: 'Boxer A', lastFilmedAt: '2026-12-01T10:00:00.000Z' },
    { boxerGroupId: BOXER_B, label: 'Boxer B', lastFilmedAt: null },
  ]);
});

test('organization admin only', () => {
  expect([...HELD_OUT_ROLES]).toEqual(['organization_admin']);
});

test.each(['coach', 'athlete', 'parent', 'platform_owner'])('%s is refused, and nothing is read or held out', async (role) => {
  mockPrincipal.mockResolvedValue({ ...ADMIN, role });
  expect((await GET(get())).status).toBe(403);
  expect((await POST(post({ boxer_group_id: BOXER_A }))).status).toBe(403);
  expect(mockHeldOut).not.toHaveBeenCalled();
  expect(mockHoldOut).not.toHaveBeenCalled();
  expect(mockGroups).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('no session is a 401', async () => {
  mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
  expect((await GET(get())).status).toBe(401);
  expect((await POST(post({ boxer_group_id: BOXER_A }))).status).toBe(401);
});

test('GET: the letter and the day held out, and nothing else', async () => {
  mockHeldOut.mockResolvedValue([{ boxer_group_id: BOXER_B, held_out_at: '2026-12-05T12:00:00.000Z' }]);
  const response = await GET(get());
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(mockHeldOut).toHaveBeenCalledWith(ORG);
  const body = await response.json();
  expect(body.boxers).toEqual([{ boxer: 'Boxer B', held_out_at: '2026-12-05T12:00:00.000Z' }]);
  expect(JSON.stringify(body)).not.toContain(BOXER_B);
  expect(JSON.stringify(body)).not.toMatch(/last_?filmed|count/i);
});

test('GET: a held-out boxer whose letter cannot be read is a failure, never a null letter', async () => {
  mockHeldOut.mockResolvedValue([{ boxer_group_id: '77777777-7777-4777-8777-777777777777', held_out_at: '2026-12-05T12:00:00.000Z' }]);
  const response = await GET(get());
  expect(response.status).toBe(500);
  expect(JSON.stringify(await response.json())).not.toContain('77777777');
});

const TRANSACTION = { transaction: 'the hold-out' };

/** gold.ts's hold-out as far as the route sees it: the act, then the caller's audit row on the same client. */
function holdsOut(tightened: number) {
  mockHoldOut.mockImplementation(async (input: { recordWithin?: (client: unknown, result: { goldRecordsTightened: number }) => Promise<void> }) => {
    const result = { goldRecordsTightened: tightened };
    await input.recordWithin?.(TRANSACTION, result);
    return result;
  });
}

test('POST holds out one boxer and audits the letter and the records tightened, in the same transaction', async () => {
  holdsOut(3);
  const response = await POST(post({ boxer_group_id: BOXER_A }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, boxer: 'Boxer A', gold_records_tightened: 3 });
  expect(mockHoldOut).toHaveBeenCalledWith({ organizationId: ORG, boxerGroupId: BOXER_A, recordWithin: expect.any(Function) });
  expect(mockAudit).toHaveBeenCalledTimes(1);
  expect(mockAudit.mock.calls[0][1]).toBe(TRANSACTION);
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    event_type: 'create',
    entity_type: 'calibration_heldout_boxer_group',
    entity_id: BOXER_A,
    details: { boxer: 'Boxer A', gold_records_tightened: 3 },
    shadow_mirror: false,
    actor_account_id: 'admin-1',
  }), TRANSACTION);
});

test('an audit row that cannot be written fails the hold-out (gold.ts then rolls it back)', async () => {
  holdsOut(3);
  mockAudit.mockRejectedValueOnce(new Error('audit table gone'));
  const response = await POST(post({ boxer_group_id: BOXER_A }));
  expect(response.status).toBe(500);
});

test("a boxer that is not this gym's is not found, and nothing is held out", async () => {
  const response = await POST(post({ boxer_group_id: '77777777-7777-4777-8777-777777777777' }));
  expect(response.status).toBe(404);
  expect(mockHoldOut).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a missing or malformed id is a 400', async () => {
  for (const body of [{}, { boxer_group_id: 'boxer-a' }, { boxer_group_id: [BOXER_A] }, null]) {
    expect((await POST(post(body))).status).toBe(400);
  }
  expect(mockHoldOut).not.toHaveBeenCalled();
});

test('a boxer already held out is a 409 with no audit row', async () => {
  mockHoldOut.mockRejectedValue(new ConflictError('This boxer is already held out', 'CALIBRATION_HELDOUT_BOXER_ALREADY_HELD_OUT'));
  const response = await POST(post({ boxer_group_id: BOXER_A }));
  expect(response.status).toBe(409);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('before the take-marks migration, both refuse with a 503', async () => {
  mockGroups.mockResolvedValue('not_applied');
  mockHeldOut.mockResolvedValue([]);
  expect((await GET(get())).status).toBe(503);
  expect((await POST(post({ boxer_group_id: BOXER_A }))).status).toBe(503);
  expect(mockHoldOut).not.toHaveBeenCalled();
});

test('no way back: only GET and POST', async () => {
  const route = await import('./route');
  expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST']);
});
