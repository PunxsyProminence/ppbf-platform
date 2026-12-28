import { NextRequest } from 'next/server';

import { GET, PATCH } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { closeBehaviourDraft, readBehaviourDraft, tapBehaviourDraft, withdrawBehaviourDraft } from '@/src/server/pilot/behaviourDrafts';
import { ConflictError, ForbiddenError, ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';

// The route alone. The server functions' own refusals run for real, through this route, in
// src/server/pilot/openDraftVideos.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => ({ ...jest.requireActual('@/src/server/pilot/http'), requirePrincipal: jest.fn() }));
jest.mock('@/src/server/pilot/behaviourDrafts', () => ({
  closeBehaviourDraft: jest.fn(), readBehaviourDraft: jest.fn(), tapBehaviourDraft: jest.fn(), withdrawBehaviourDraft: jest.fn(),
}));

const signedIn = jest.mocked(requirePrincipal);
const read = jest.mocked(readBehaviourDraft);
const tap = jest.mocked(tapBehaviourDraft);
const close = jest.mocked(closeBehaviourDraft);
const withdraw = jest.mocked(withdrawBehaviourDraft);
const calls = () => [read, tap, close, withdraw].flatMap((each) => each.mock.calls as unknown[]);

const principal = (role = 'coach') => (
  { accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'microsoft' }) as unknown as PilotPrincipal;
const URL_BASE = 'http://localhost/api/pilot/coach/behaviour-drafts/draft-1';
const context = { params: Promise.resolve({ draftId: 'draft-1' }) };
const get = () => GET(new NextRequest(URL_BASE), context);
const send = (body: string) => PATCH(new NextRequest(URL_BASE, { method: 'PATCH', body, headers: { 'content-type': 'application/json' } }), context);
const patch = (body: unknown) => send(JSON.stringify(body));
const TAP = { action: 'tap', chance: 2, polarity: 'occurrence' };
const EVERY_ACTION = [TAP, { action: 'close', evenIfOneReader: false }, { action: 'withdraw' }];
const VIEW = { draftId: 'draft-1', state: 'open', mayTap: true, canTapNow: false, chances: [{ chance: 1, mine: null, taps: null, reading: null }] };

beforeEach(() => {
  jest.resetAllMocks();
  signedIn.mockResolvedValue(principal());
  read.mockResolvedValue(VIEW as unknown as Awaited<ReturnType<typeof readBehaviourDraft>>);
  tap.mockResolvedValue({ chance: 2, polarity: 'occurrence' });
  close.mockResolvedValue({ closed: true, stopped: false });
});

const everyStatus = async () => {
  const statuses = [(await get()).status];
  for (const body of EVERY_ACTION) statuses.push((await patch(body)).status);
  return statuses;
};

test('nobody without a session reads or changes a draft', async () => {
  signedIn.mockRejectedValue(new Error('Unauthorized'));
  expect(await everyStatus()).toEqual([401, 401, 401, 401]);
  expect(calls()).toEqual([]);
});

test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])('a %s neither reads nor changes a draft', async (role) => {
  signedIn.mockResolvedValue(principal(role));
  expect(await everyStatus()).toEqual([403, 403, 403, 403]);
  expect(calls()).toEqual([]);
});

test('someone who may not change a draft is refused before their request is read', async () => {
  for (const [who, status] of [[async () => principal('parent'), 403], [async () => { throw new Error('Unauthorized'); }, 401]] as const) {
    signedIn.mockImplementation(who);
    const request = new NextRequest(URL_BASE, { method: 'PATCH', body: JSON.stringify(TAP) });
    expect([(await PATCH(request, context)).status, request.bodyUsed]).toEqual([status, false]);
  }
});

test.each(['coach', 'organization_admin', 'admin'])('a %s reaches each server function as the session\'s own actor, on the draft in the address', async (role) => {
  signedIn.mockResolvedValue(principal(role));
  await get();
  for (const body of EVERY_ACTION) await patch({ ...body, actor: { accountId: 'other' }, accountId: 'other', draftId: 'draft-2' });
  const who = { actor: principal(role), draftId: 'draft-1' };
  expect(calls()).toEqual([[who], [{ ...who, chance: 2, polarity: 'occurrence' }], [{ ...who, evenIfOneReader: false }], [who]]);
});

test('the draft goes out as the function answers it, and into no cache', async () => {
  const response = await get();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true, draft: VIEW });
});

test('a tap answers with the chance and the polarity, whatever else the function comes to return', async () => {
  tap.mockResolvedValue({ chance: 2, polarity: 'counterexample', reading: 'shown', taps: { shown: 1 }, observerAccountId: 'acct-2' } as never);
  expect(await (await patch(TAP)).json()).toEqual({ ok: true, tap: { chance: 2, polarity: 'counterexample' } });
});

test.each([true, false])('closing passes on evenIfOneReader %s, and says whether it closed and stopped', async (evenIfOneReader) => {
  close.mockResolvedValue({ closed: true, stopped: true });
  expect(await (await patch({ action: 'close', evenIfOneReader })).json()).toEqual({ ok: true, closed: true, stopped: true });
  expect(close.mock.calls[0][0].evenIfOneReader).toBe(evenIfOneReader);
});

test.each([undefined, null, 'true', 'false', '', 0, 1, [], {}])('closing with evenIfOneReader %j is refused, and closes nothing', async (evenIfOneReader) => {
  expect((await patch({ action: 'close', evenIfOneReader })).status).toBe(400);
  expect(calls()).toEqual([]);
});

test.each<[string, object]>([
  ['no chance', { chance: undefined }], ['a chance in quotes', { chance: '2' }], ['half a chance', { chance: 1.5 }],
  ['no polarity', { polarity: undefined }], ['an empty polarity', { polarity: '' }], ['a polarity that is true', { polarity: true }],
])('a tap with %s is refused', async (_name, over) => {
  expect((await patch({ ...TAP, ...over })).status).toBe(400);
  expect(calls()).toEqual([]);
});

test.each(['', 'not json', 'null', '7', '[]', '"close"', '{}', '{"action":"reopen"}', '{"action":["close"],"evenIfOneReader":true}'])('a body of %j is refused', async (body) => {
  expect((await send(body)).status).toBe(400);
  expect(calls()).toEqual([]);
});

test.each([
  [new ForbiddenError('Pose drafts are not open here.'), 403, { error: 'Pose drafts are not open here.' }],
  [new ValidationError('That draft is not in this gym.'), 400, { error: 'That draft is not in this gym.' }],
  [new ConflictError('Close it anyway?', 'POSE_DRAFT_ONE_READER'), 409, { error: 'Close it anyway?', code: 'POSE_DRAFT_ONE_READER' }],
])('a refusal goes out as the function gave it: %s', async (error, status, body) => {
  for (const each of [read, tap, close, withdraw]) each.mockRejectedValue(error);
  const responses = [await get()];
  for (const action of EVERY_ACTION) responses.push(await patch(action));
  for (const response of responses) expect([response.status, await response.json()]).toEqual([status, body]);
});

test('a fault says nothing about itself', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const each of [read, tap, close, withdraw]) each.mockRejectedValue(new Error('connect postgres://made-up-host acct-1'));
  const responses = [await get()];
  for (const action of EVERY_ACTION) responses.push(await patch(action));
  for (const response of responses) expect([response.status, await response.json()]).toEqual([500, { error: 'Internal server error' }]);
  expect(JSON.stringify(log.mock.calls)).not.toContain('made-up-host');
  log.mockRestore();
});
