// CL-C10 (2026-10-05 audit). The route answered 202 "pending_review" to every
// forget or replace request, and nothing ever reviewed or applied one. It now
// reports what was actually done: the correction is applied, and whether a
// remembered fact was removed. The removal itself is proven against real
// Postgres in shadowMemoryCorrection.pg.test.ts.

import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listOwnRememberedFacts, submitMemoryCorrection } from '@/src/server/pilot/shadowConversations';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/shadowConversations', () => ({
  submitMemoryCorrection: jest.fn(),
  listOwnRememberedFacts: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockSubmit = jest.mocked(submitMemoryCorrection);
const mockList = jest.mocked(listOwnRememberedFacts);

const athlete: PilotPrincipal = {
  accountId: 'account-1',
  role: 'athlete',
  organizationId: 'org-1',
  athleteId: 'athlete-1',
  sessionToken: 'token',
  authProvider: 'ppbf_local',
};

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/shadow/memory', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(athlete);
});

describe('POST /api/pilot/shadow/memory', () => {
  test('forget is applied and the answer says the fact was removed', async () => {
    mockSubmit.mockResolvedValueOnce({ correctionId: 'c-1', status: 'applied', factRemoved: true });

    const response = await POST(postRequest({ factKey: 'stance', action: 'forget' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      correctionId: 'c-1',
      status: 'applied',
      action: 'forget',
      factRemoved: true,
      message: 'SHADOW no longer remembers this.',
    });
    expect(body.status).not.toBe('pending_review');
    expect(mockSubmit).toHaveBeenCalledWith({
      actor: athlete, factKey: 'stance', correctedValue: undefined, action: 'forget',
    });
  });

  test('replace says the old fact is gone and the new value is kept but not used', async () => {
    mockSubmit.mockResolvedValueOnce({ correctionId: 'c-2', status: 'applied', factRemoved: true });

    const response = await POST(postRequest({ factKey: 'stance', action: 'replace', correctedValue: 'southpaw' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual(expect.objectContaining({ status: 'applied', action: 'replace', factRemoved: true }));
    expect(body.message).toBe(
      'SHADOW no longer remembers the old value. Your correction is saved with your request; SHADOW does not use it in answers.',
    );
  });

  test('a fact that was not remembered is reported as such, not as removed', async () => {
    mockSubmit.mockResolvedValueOnce({ correctionId: 'c-3', status: 'applied', factRemoved: false });

    const response = await POST(postRequest({ factKey: 'weight_class', action: 'forget' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual(expect.objectContaining({ status: 'applied', factRemoved: false }));
    expect(body.message).toBe('SHADOW had nothing remembered under that name, so nothing was removed.');
  });

  test('an unsupported action is still refused before anything is written', async () => {
    const response = await POST(postRequest({ factKey: 'stance', action: 'rewrite' }));

    expect(response.status).toBe(400);
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});

// MEM-1 (OVERWATCH GO on #2393, Q2 A): the read beside the correction, gated
// exactly like it -- a signed-in principal, the server function scoped to that
// principal's own account and organization, board refused inside it.
describe('GET /api/pilot/shadow/memory', () => {
  function getRequest(query = ''): NextRequest {
    return new NextRequest(`http://localhost/api/pilot/shadow/memory${query}`, { method: 'GET' });
  }

  test('returns the caller\'s own remembered facts', async () => {
    const facts = [{
      key: 'engaged_topic_recovery', value: 'true', support: 'repeated' as const,
      firstObservedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
    }];
    mockList.mockResolvedValueOnce(facts);

    const response = await GET(getRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, facts });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mockList).toHaveBeenCalledWith(athlete);
  });

  test('an account named in the address is ignored: the read is the principal\'s', async () => {
    mockList.mockResolvedValueOnce([]);

    await GET(getRequest('?accountId=someone-else&organizationId=org-2'));

    expect(mockList).toHaveBeenCalledTimes(1);
    expect(mockList).toHaveBeenCalledWith(athlete);
  });

  test('no session is a 401 and nothing is read', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));

    const response = await GET(getRequest());

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });

  // The board refusal itself is proven on the server function
  // (shadowConversations.test.ts, "refuses board before reading anything");
  // this pins only that its refusal reaches the caller as a 403.
  test('the reader\'s board refusal is answered 403', async () => {
    mockRequirePrincipal.mockResolvedValueOnce({ ...athlete, role: 'board', athleteId: null });
    mockList.mockRejectedValueOnce(new Error('Forbidden: board role cannot access account-level SHADOW memory'));

    const response = await GET(getRequest());

    expect(response.status).toBe(403);
  });
});
