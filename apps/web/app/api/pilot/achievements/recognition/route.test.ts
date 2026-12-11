import { NextRequest } from 'next/server';

import { POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { createRecognition, createRecognitionOnce, getCoachDisplayName } from '@/src/server/pilot/achievements';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { ConflictError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// LOSTREPLY-1 (23F-F10): the recognition and its audit row are one
// transaction, and a send repeated with the same recognition_id is one record.
// No database here: the transaction is a stand-in that hands the callback a
// marker client and, like a real one, discards the result when it throws.

const TX_CLIENT = { marker: 'transaction-client' };
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/db', () => ({ ...jest.requireActual('@/src/server/pilot/db'), withTransaction: jest.fn() }));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/achievements', () => ({
  ...jest.requireActual('@/src/server/pilot/achievements'),
  createRecognition: jest.fn(),
  createRecognitionOnce: jest.fn(),
  getCoachDisplayName: jest.fn(),
  listRecognitionsForAthlete: jest.fn(),
}));

const mockTx = withTransaction as jest.Mock;
const mockPrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockCreate = createRecognition as jest.Mock;
const mockOnce = createRecognitionOnce as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const ID = '3f2b8a54-6a1e-4d0f-9d51-0c4f0a1b2c3d';
const REC = { recognition_id: `recog_${ID}`, athlete_id: 'ath-1', coach_display_name: 'Coach', kind: 'helped_someone', note: '', created_at: 't' };
let committed: string[];

beforeEach(() => {
  committed = [];
  mockAudit.mockReset();
  mockTx.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => fn(TX_CLIENT));
  mockPrincipal.mockResolvedValue({ accountId: 'acct-1', role: 'coach', organizationId: 'org-1' } as PilotPrincipal);
  (getCoachDisplayName as jest.Mock).mockResolvedValue('Coach');
  mockCreate.mockResolvedValue(REC);
  mockOnce.mockResolvedValue({ recognition: REC, replayed: false });
  mockAccess.mockResolvedValue(undefined);
});
afterEach(() => jest.clearAllMocks());

const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/pilot/achievements/recognition', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));
const BODY = { athlete_id: 'ath-1', kind: 'helped_someone', note: '' };

test('the recognition and its audit row are written on the transaction client', async () => {
  const res = await post(BODY);
  expect(res.status).toBe(201);
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ coachAccountId: 'acct-1' }), TX_CLIENT);
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ entity_type: 'recognition', details: { athlete_id: 'ath-1', kind: 'helped_someone' } }), TX_CLIENT);
});

test('a failing audit write fails the whole transaction, so nothing is committed', async () => {
  mockTx.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => {
    const result = await fn(TX_CLIENT); // throws before it can be kept
    committed.push(String(result));
    return result;
  });
  mockAudit.mockRejectedValue(new Error('audit down'));
  const res = await post(BODY);
  expect(res.status).toBe(500);
  expect(committed).toEqual([]);
});

test('a recognition_id writes once under that id, with its audit row', async () => {
  const res = await post({ ...BODY, recognition_id: ID });
  expect(res.status).toBe(201);
  expect(mockOnce).toHaveBeenCalledWith(expect.objectContaining({ requestId: ID }), TX_CLIENT);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockAudit).toHaveBeenCalledTimes(1);
});

test('the same recognition_id sent again answers the same recognition and writes no second audit row', async () => {
  mockOnce.mockResolvedValue({ recognition: REC, replayed: true });
  const res = await post({ ...BODY, recognition_id: ID });
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ ok: true, recognition: REC });
  expect(mockAudit).not.toHaveBeenCalled();
});

test('the same id for a different recognition is a 409 and writes no audit row', async () => {
  mockOnce.mockRejectedValue(new ConflictError('used'));
  const res = await post({ ...BODY, recognition_id: ID });
  expect(res.status).toBe(409);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a recognition_id that is not a UUID is a 400 before any write', async () => {
  const res = await post({ ...BODY, recognition_id: 'nope' });
  expect(res.status).toBe(400);
  expect(mockTx).not.toHaveBeenCalled();
});

test('who may send is unchanged: a parent is refused before anything runs', async () => {
  mockPrincipal.mockResolvedValue({ accountId: 'p', role: 'parent', organizationId: 'org-1' } as PilotPrincipal);
  const res = await post(BODY);
  expect(res.status).toBe(403);
  expect(mockTx).not.toHaveBeenCalled();
});
