import { NextRequest } from 'next/server';

import { POST } from './route';
import { getGoalById, upsertGoal } from '@/src/server/pilot/entities';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { ConflictError } from '@/src/server/pilot/errors';

jest.mock('@/src/server/pilot/entities', () => ({
  getGoalById: jest.fn(),
  upsertGoal: jest.fn(),
}));

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetGoalById = getGoalById as jest.Mock;
const mockUpsertGoal = upsertGoal as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;

function principal() {
  return { accountId: 'acct-attacker', role: 'athlete', organizationId: 'org-a', athleteId: 'ath-attacker' };
}

function request(body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/goals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    goal_id: 'goal-1',
    athlete_id: 'ath-attacker',
    title: 'Land the jab',
    target_date: '2026-12-01',
    metric: 'reps',
    status: 'Active',
    category: 'Boxing',
    progress_percent: 0,
    created_at: '2026-08-25T00:00:00Z',
    updated_at: '2026-08-25T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAssertAccess.mockResolvedValue(undefined);
  // What the store does with a new goal: writes it, then runs the caller's audit write.
  mockUpsertGoal.mockImplementation(async (_org, goal, _guard, create) => {
    await create.afterWrite(TX);
    return { goalId: goal.goal_id, replayed: false };
  });
});

/** Stands for the store's transaction client. */
const TX = { tx: true };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The id the store was handed on the given write. */
const writtenId = (call: number) => mockUpsertGoal.mock.calls[call][1].goal_id as string;

describe('POST /api/pilot/goals', () => {
  // A-013: the server picks the id, so a create says nothing about which ids
  // are taken and can never land on a stored row.
  test('a client goal_id is ignored: the server id is written, audited and returned', async () => {
    const response = await POST(request(payload({ goal_id: 'goal-taken' })));

    expect(response.status).toBe(200);
    const id = writtenId(0);
    expect(id).toMatch(UUID);
    expect(await response.json()).toEqual({ ok: true, goal_id: id });
    expect(writePilotAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ entity_id: id }), TX);
    expect(mockUpsertGoal).toHaveBeenCalledWith('org-a', expect.anything(), { mode: 'create' }, { requestKey: null, afterWrite: expect.any(Function) });
    expect(mockGetGoalById).not.toHaveBeenCalled();
  });

  test('two creates of the same body get different ids', async () => {
    await POST(request(payload()));
    await POST(request(payload()));

    expect(writtenId(0)).not.toBe(writtenId(1));
  });

  test('a body with no goal_id creates', async () => {
    const { goal_id: _unsent, ...body } = payload();
    void _unsent;

    const response = await POST(request(body));

    expect(response.status).toBe(200);
    expect(writtenId(0)).toMatch(UUID);
  });

  test('a body that is not an object is still refused and nothing is written', async () => {
    const response = await POST(request([payload()] as unknown as Record<string, unknown>));

    expect(await response.json()).toEqual({ error: 'Request body must be a JSON object' });
    expect(response.status).toBe(400);
    expect(mockUpsertGoal).not.toHaveBeenCalled();
  });

  test('an athlete the caller may not access is refused before the write', async () => {
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: not your athlete'));

    const response = await POST(request(payload({ athlete_id: 'ath-victim' })));

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockAssertAccess).toHaveBeenCalledWith(expect.anything(), 'ath-victim');
    expect(mockUpsertGoal).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('a conflict from the store is a 409 with no audit', async () => {
    mockUpsertGoal.mockRejectedValueOnce(new ConflictError('A goal with that id already exists.'));

    const response = await POST(request(payload()));

    expect(response.status).toBe(409);
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  // A-013c: goalRequestKey.pg.test.ts proves what a key does on a real database.
  test('a request key goes to the store as sent, outside the goal itself', async () => {
    await POST(request(payload({ request_key: ' key-1 ' })));

    expect(mockUpsertGoal.mock.calls[0][3].requestKey).toBe(' key-1 ');
    expect(mockUpsertGoal.mock.calls[0][1]).not.toHaveProperty('request_key');
  });

  test('a replay answers with the stored goal and writes no audit row', async () => {
    mockUpsertGoal.mockResolvedValueOnce({ goalId: 'goal-stored', replayed: true });

    const response = await POST(request(payload({ request_key: 'key-1' })));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, goal_id: 'goal-stored', replayed: true });
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test.each([
    ['empty', ''], ['blank', '   '], ['a tab', '\t'], ['201 characters', 'k'.repeat(201)], ['with a NUL', 'a\u0000b'], ['half a surrogate pair', 'a\ud800'],
    ['a number', 7], ['an object', { a: 1 }],
  ])('a request key that is %s is a 400 and nothing is written', async (_name, key) => {
    const response = await POST(request(payload({ request_key: key })));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'request_key must be text of 1 to 200 characters' });
    expect(mockUpsertGoal).not.toHaveBeenCalled();
  });

  test('a key of 200 characters is accepted, and so is a whole surrogate pair', async () => {
    expect((await POST(request(payload({ request_key: 'k'.repeat(200) })))).status).toBe(200);
    expect((await POST(request(payload({ request_key: '\ud83e\udd4a' })))).status).toBe(200);
  });
});
