import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { SKILL_CODE_PATTERN, createBehaviourKey, listBehaviourKeys, setBehaviourKeyDirection } from '@/src/server/pilot/behaviourObservations';
import { skillCodesFromSkillFamilies } from '@/src/server/pilot/contentImport/referenceSets';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/behaviourObservations', () => {
  const actual = jest.requireActual('@/src/server/pilot/behaviourObservations');
  return { ...actual, listBehaviourKeys: jest.fn().mockResolvedValue([]), createBehaviourKey: jest.fn(), setBehaviourKeyDirection: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockList = listBehaviourKeys as jest.Mock;
const mockCreate = createBehaviourKey as jest.Mock;
const mockSet = setBehaviourKeyDirection as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const URL_BASE = 'http://localhost/api/pilot/coach/behaviour-keys';
const postRequest = (body: unknown, method = 'POST') =>
  new NextRequest(URL_BASE, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('only staff read or grow the list', async () => {
  for (const role of ['athlete', 'parent', 'board', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(new NextRequest(URL_BASE))).status).toBe(403);
    expect((await POST(postRequest({ label: 'K one', skillId: 'SK-JAB-01', improvementDirection: 'decrease' }))).status).toBe(403);
    expect((await PATCH(postRequest({ behaviourKey: 'k_one', improvementDirection: 'decrease' }, 'PATCH'))).status).toBe(403);
  }
  expect(mockList).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockSet).not.toHaveBeenCalled();
});

test("a coach reads the gym's list and adds a name to it as themself", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-3' }));
  mockList.mockResolvedValue([{ behaviour_key: 'k_one' }]);
  const listed = await GET(new NextRequest(URL_BASE));
  expect(await listed.json()).toEqual(expect.objectContaining({ ok: true, keys: [{ behaviour_key: 'k_one' }] }));
  expect(mockList).toHaveBeenCalledWith('org-1');

  mockCreate.mockResolvedValue({ behaviour_key: 'k_two' });
  // A key the caller sends is ignored: the server mints it.
  const created = await POST(postRequest({ behaviourKey: 'rosas_low_guard', label: 'K two', skillId: 'SK-JAB-01', improvementDirection: 'increase' }));
  expect(created.status).toBe(201);
  expect(mockCreate).toHaveBeenCalledWith({
    organizationId: 'org-1', label: 'K two', skillId: 'SK-JAB-01', improvementDirection: 'increase', createdByAccountId: 'acct-3', createdByRole: 'coach',
  });
  expect((await POST(postRequest({ label: 'No skill' }))).status).toBe(400);
});

test('a name added without saying which way is better is refused by the writer itself, before the database', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreate.mockImplementation(jest.requireActual('@/src/server/pilot/behaviourObservations').createBehaviourKey);
  const answer = await POST(postRequest({ label: 'K two', skillId: 'SK-JAB-01' }));
  expect(answer.status).toBe(400);
  expect((await answer.json()).error).toContain('which way is better');
});

test('staff say which way is better for a name of their own gym, as themselves', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-3', role: 'organization_admin' }));
  mockSet.mockResolvedValue({ behaviour_key: 'k_one', improvement_direction: 'decrease' });
  // A gym the caller sends is ignored.
  const answer = await PATCH(postRequest({ behaviourKey: 'k_one', from: null, improvementDirection: 'decrease', organizationId: 'org-2' }, 'PATCH'));
  expect([answer.status, await answer.json()]).toEqual([200, { ok: true, key: { behaviour_key: 'k_one', improvement_direction: 'decrease' } }]);
  expect(mockSet).toHaveBeenCalledWith({
    organizationId: 'org-1', behaviourKey: 'k_one', from: null, improvementDirection: 'decrease', accountId: 'acct-3', role: 'organization_admin',
  });
  for (const body of [{ improvementDirection: 'decrease' }, null, []]) expect((await PATCH(postRequest(body, 'PATCH'))).status).toBe(400);
  expect(mockSet).toHaveBeenCalledTimes(1);
});

test('the list comes with the skill codes a new name may sit under (LL-W8b): every graph code the writer accepts, sorted', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  const body = await (await GET(new NextRequest(URL_BASE))).json();
  const codes = [...skillCodesFromSkillFamilies()].filter((code) => SKILL_CODE_PATTERN.test(code)).sort();
  expect(codes.length).toBeGreaterThan(50);
  expect(body.skillCodes).toEqual(codes);
  expect(body.skillCodes).toContain('SK-JAB-01');
});
