import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { listBehaviourDrafts, makeBehaviourDraft } from '@/src/server/pilot/behaviourDrafts';
import { ConflictError, ForbiddenError, ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';

// The route alone: what it lets through, and what it hands the server functions. Those functions' own refusals run for real,
// through these routes, in src/server/pilot/openDraftVideos.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => ({ ...jest.requireActual('@/src/server/pilot/http'), requirePrincipal: jest.fn() }));
jest.mock('@/src/server/pilot/behaviourDrafts', () => ({ listBehaviourDrafts: jest.fn(), makeBehaviourDraft: jest.fn() }));

const signedIn = jest.mocked(requirePrincipal);
const list = jest.mocked(listBehaviourDrafts);
const make = jest.mocked(makeBehaviourDraft);

const principal = (role = 'organization_admin') => (
  { accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'microsoft' }) as unknown as PilotPrincipal;
const URL_BASE = 'http://localhost/api/pilot/coach/behaviour-drafts';
const get = () => GET(new NextRequest(URL_BASE));
const send = (body: BodyInit | null, headers: Record<string, string> = {}) => POST(
  new NextRequest(URL_BASE, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } }),
);
const BODY = { runFile: ' {"a": 1}\n', videoSessionId: 'video-1', athleteId: 'ath-1', behaviourKey: 'bk_1', taskConstraint: 'controlled', attemptContext: 'film_study' };
const post = (over: object = {}) => send(JSON.stringify({ ...BODY, ...over }));

beforeEach(() => {
  jest.resetAllMocks();
  signedIn.mockResolvedValue(principal());
  list.mockResolvedValue([]);
  make.mockResolvedValue({ draftId: 'draft-1', chances: 3 });
});

const calls = () => [list, make].flatMap((each) => each.mock.calls as unknown[]);

test('nobody without a session lists or makes a draft', async () => {
  signedIn.mockRejectedValue(new Error('Unauthorized'));
  expect([(await get()).status, (await post()).status]).toEqual([401, 401]);
  expect(calls()).toEqual([]);
});

test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])('a %s neither lists nor makes a draft', async (role) => {
  signedIn.mockResolvedValue(principal(role));
  expect([(await get()).status, (await post()).status]).toEqual([403, 403]);
  expect(calls()).toEqual([]);
});

test('someone who may not make one is refused before their request is read', async () => {
  const body = 'x'.repeat(1024 * 1024 + 1);
  for (const [who, status] of [[async () => principal('parent'), 403], [async () => { throw new Error('Unauthorized'); }, 401]] as const) {
    signedIn.mockImplementation(who);
    const request = new NextRequest(URL_BASE, { method: 'POST', body, headers: { 'content-length': String(body.length) } });
    expect([(await POST(request)).status, request.bodyUsed]).toEqual([status, false]); // and not 413
  }
});

test.each(['coach', 'organization_admin', 'admin'])('a %s reaches the server functions as the session\'s own actor', async (role) => {
  signedIn.mockResolvedValue(principal(role));
  expect((await get()).status).toBe(200);
  expect((await post({ actor: { accountId: 'other' }, accountId: 'other', role: 'organization_admin', organizationId: 'org-2' })).status).toBe(201);
  expect(list).toHaveBeenCalledWith(principal(role));
  expect(make.mock.calls[0][0].actor).toEqual(principal(role));
});

test('the list goes out as the function answers it, and into no cache', async () => {
  const drafts = [{ draftId: 'draft-1', athleteId: null, behaviourKey: 'bk_1', filmedOn: '2026-01-02', state: 'open' as const, mayTap: true, canTapNow: false }];
  list.mockResolvedValue(drafts);
  const response = await get();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: true, drafts });
});

test('the run file is handed over as sent, to the letter', async () => {
  const response = await post();
  expect(await response.json()).toEqual({ ok: true, draft: { draftId: 'draft-1', chances: 3 } });
  expect(make).toHaveBeenCalledWith({
    actor: principal(), runFile: BODY.runFile, videoSessionId: 'video-1', athleteId: 'ath-1', behaviourKey: 'bk_1', taskConstraint: 'controlled',
    context: { attemptContext: 'film_study' },
  });
});

test.each([{ drillId: 'drill-1' }, { blockId: 'block-1' }])('the context may be %j instead', async (context) => {
  expect((await post({ attemptContext: undefined, ...context })).status).toBe(201);
  expect(make.mock.calls[0][0].context).toEqual(context);
});

test.each<[string, object]>([
  ['no run file', { runFile: undefined }], ['a run file sent as an object', { runFile: { a: 1 } }],
  ['no video', { videoSessionId: '' }], ['a video that is a list', { videoSessionId: ['video-1'] }],
  ['no athlete', { athleteId: undefined }], ['an athlete id too long to be one', { athleteId: 'a'.repeat(301) }],
  ['no behaviour', { behaviourKey: undefined }], ['no constraint', { taskConstraint: undefined }],
  ['no context', { attemptContext: undefined }], ['two contexts', { drillId: 'drill-1' }], ['a second context that is null', { drillId: null }],
  ['a context that is a number', { attemptContext: 1 }],
  ['a drill id holding a NUL', { attemptContext: undefined, drillId: 'a\u0000b' }], ['a block id that is one', { attemptContext: undefined, blockId: '\u0000' }],
])('%s is refused, and nothing is made', async (_name, over) => {
  expect((await post(over)).status).toBe(400);
  expect(make).not.toHaveBeenCalled();
});

test.each<[string, BodyInit | null]>([
  ['nothing', null], ['words', 'not json'], ['null', 'null'], ['a number', '7'], ['a list', '[]'], ['text', '"runFile"'], ['bytes that are not text', new Uint8Array([0xff, 0xfe])],
])('a body of %s is refused', async (_name, body) => {
  expect((await send(body)).status).toBe(400);
  expect(make).not.toHaveBeenCalled();
});

describe('one mebibyte is the most a request may be', () => {
  const LIMIT = 1024 * 1024;
  const sized = (bytes: number) => {
    const empty = JSON.stringify({ ...BODY, runFile: '' });
    return JSON.stringify({ ...BODY, runFile: 'x'.repeat(bytes - empty.length) });
  };
  test('exactly that is read', async () => {
    expect((await send(sized(LIMIT))).status).toBe(201);
  });
  test('one byte more is refused as it arrives, whatever length it claims', async () => {
    for (const headers of [{}, { 'content-length': '10' }]) expect((await send(sized(LIMIT + 1), headers as Record<string, string>)).status).toBe(413);
    expect(make).not.toHaveBeenCalled();
  });
  test('a claimed length over it is refused unread', async () => {
    expect((await send('{}', { 'content-length': String(LIMIT + 1) })).status).toBe(413);
  });
});

test.each([
  [new ForbiddenError('Pose drafts are not open here.'), 403, { error: 'Pose drafts are not open here.' }],
  [new ValidationError('The run file was refused: not_json.'), 400, { error: 'The run file was refused: not_json.' }],
  [new ConflictError('Again.', 'POSE_DRAFT_CLIP_MOVED'), 409, { error: 'Again.', code: 'POSE_DRAFT_CLIP_MOVED' }],
])('a refusal goes out as the function gave it: %s', async (error, status, body) => {
  list.mockRejectedValue(error);
  make.mockRejectedValue(error);
  for (const response of [await get(), await post()]) expect([response.status, await response.json()]).toEqual([status, body]);
});

test('a fault says nothing about itself', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const fault = new Error('connect postgres://made-up-host acct-1');
  list.mockRejectedValue(fault);
  make.mockRejectedValue(fault);
  for (const response of [await get(), await post()]) expect([response.status, await response.json()]).toEqual([500, { error: 'Internal server error' }]);
  expect(JSON.stringify(log.mock.calls)).not.toContain('made-up-host');
  log.mockRestore();
});
