import { NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { listFamilyThreadsForStaff, type StaffThread } from '@/src/server/pilot/familyThreads';
import { requirePrincipal } from '@/src/server/pilot/http';
import { enforceShadowRateLimit, ShadowRateLimitExceeded } from '@/src/server/pilot/shadowRateLimit';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { generateFamilyReplyDraft } from '@/src/server/pilot/shadowFamilyReplyDraft';

import { GET, POST } from './route';

jest.mock('@/src/server/pilot/access', () => ({ assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/familyThreads', () => ({ listFamilyThreadsForStaff: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/shadowRateLimit', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowRateLimit');
  return { ...actual, enforceShadowRateLimit: jest.fn() };
});
jest.mock('@/src/server/pilot/shadowReadiness', () => ({ assertShadowRuntimeReadiness: jest.fn() }));
jest.mock('@/src/server/pilot/shadowFamilyReplyDraft', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowFamilyReplyDraft');
  return { ...actual, generateFamilyReplyDraft: jest.fn() };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockReach = assertActorCanAccessAthlete as jest.Mock;
const mockThreads = listFamilyThreadsForStaff as jest.Mock;
const mockRate = enforceShadowRateLimit as jest.Mock;
const mockReady = assertShadowRuntimeReadiness as jest.Mock;
const mockGenerate = generateFamilyReplyDraft as jest.Mock;

const OLD_ENV = process.env;
const principal = (role = 'coach') => ({ accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 't', authProvider: 'ppbf_local' });
const thread = (id = 'thr-1', posts: StaffThread['posts'] | null = null): StaffThread => ({
  thread_id: id,
  athlete_id: 'ath-1',
  created_at: '2026-12-01T00:00:00.000Z',
  guardian_name: 'A guardian',
  posts: posts ?? [{ post_id: 'p1', from: 'guardian', staff_name: null, text: 'Can Sam train Friday?', created_at: '2026-12-22T09:00:00.000Z', new_to_me: true }],
});
const get = (athlete = 'ath-1') => GET(new NextRequest(`http://localhost/api/pilot/shadow/family-reply-draft?athlete_id=${athlete}`));
const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/pilot/shadow/family-reply-draft', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
const noStore = (res: Response) => expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0');

function on() {
  process.env = { ...OLD_ENV, PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true', PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-10T00:00:00Z' };
}

beforeEach(() => {
  jest.clearAllMocks();
  on();
  mockPrincipal.mockResolvedValue(principal());
  mockReach.mockResolvedValue(undefined);
  mockThreads.mockResolvedValue([thread()]);
  mockRate.mockResolvedValue(undefined);
  mockReady.mockResolvedValue(undefined);
  mockGenerate.mockResolvedValue({ kind: 'draft', draft: 'Thanks. I will check and get back to you.' });
});
afterAll(() => {
  process.env = OLD_ENV;
});

describe('while the feature is off, GET and POST are the same plain 404 and nothing is read', () => {
  test.each([
    ['the flag is absent', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: undefined }],
    ['the floor is absent', { PPBF_SHADOW_FAMILY_REPLY_FROM: undefined }],
    ['the floor is unreadable', { PPBF_SHADOW_FAMILY_REPLY_FROM: 'nope' }],
    ['the floor is in the future', { PPBF_SHADOW_FAMILY_REPLY_FROM: '2999-01-01T00:00:00Z' }],
  ])('%s', async (_label, change) => {
    process.env = { ...process.env, ...change };
    const g = await get();
    const p = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(g.status).toBe(404);
    expect(p.status).toBe(404);
    expect(await g.json()).toEqual(await p.json());
    noStore(g);
    noStore(p);
    expect(mockReach).not.toHaveBeenCalled();
    expect(mockThreads).not.toHaveBeenCalled();
    expect(mockRate).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});

describe('GET: whether the button shows', () => {
  test('a coach who can reach the athlete gets ok, with no thread read and no model call', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    noStore(res);
    expect(mockThreads).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });
  test.each(['organization_admin', 'admin', 'athlete', 'parent'])('%s is the same plain 404 as everyone who is not a coach', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await get();
    expect(res.status).toBe(404);
    noStore(res);
    expect(mockReach).not.toHaveBeenCalled();
  });
  test('an athlete the coach cannot reach is a 404; a database failure is not hidden as one', async () => {
    mockReach.mockRejectedValueOnce(new Error('Forbidden: not your athlete'));
    expect((await get()).status).toBe(404);
    mockReach.mockRejectedValueOnce(new Error('connection lost'));
    expect((await get()).status).toBe(500);
  });
  test('no athlete_id is a 400', async () => {
    const res = await GET(new NextRequest('http://localhost/api/pilot/shadow/family-reply-draft'));
    expect(res.status).toBe(400);
  });
  test('unauthenticated is refused', async () => {
    mockPrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await get();
    expect(res.status).toBe(401);
    noStore(res);
  });
});

describe('POST: the draft', () => {
  test('a coach gets a draft, no-store, after the thread is re-read, the limits are spent, and one model call is made with only the thread and the note', async () => {
    const res = await post({ athlete_id: 'ath-1', thread_id: 'thr-1', note: 'Say yes.', history: ['client-sent history'], text: 'client text' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, draft: 'Thanks. I will check and get back to you.' });
    noStore(res);
    expect(mockThreads).toHaveBeenCalledWith(expect.objectContaining({ role: 'coach' }), 'ath-1');
    expect(mockRate).toHaveBeenCalledTimes(2);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    const input = mockGenerate.mock.calls[0][0];
    expect(input).toEqual({ posts: [{ from: 'guardian', text: 'Can Sam train Friday?' }], earlierLeftOut: false, note: 'Say yes.', hasGuardianPost: true });
    expect(JSON.stringify(input)).not.toContain('client');
  });

  test.each([
    ['another athlete\'s thread', [thread('other-thread')]],
    ['no thread at all', []],
  ])('%s is the same plain 404 and no model call', async (_label, threads) => {
    mockThreads.mockResolvedValueOnce(threads);
    const res = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(res.status).toBe(404);
    noStore(res);
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(mockRate).not.toHaveBeenCalled();
  });

  test.each(['organization_admin', 'athlete'])('%s is the same plain 404 as everyone who is not a coach', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    expect((await post({ athlete_id: 'ath-1', thread_id: 'thr-1' })).status).toBe(404);
    expect(mockThreads).not.toHaveBeenCalled();
  });

  test('access revoked between GET and POST: a refused reach is a 404 with no thread read', async () => {
    mockReach.mockRejectedValueOnce(new Error('Forbidden: coverage ended'));
    expect((await post({ athlete_id: 'ath-1', thread_id: 'thr-1' })).status).toBe(404);
    expect(mockThreads).not.toHaveBeenCalled();
  });

  test.each([
    ['a note over 500 characters', { note: 'x'.repeat(501) }],
    ['a note with a NUL', { note: 'a\u0000b' }],
    ['a note that is not text', { note: 7 }],
  ])('%s is a 400 before any limit is spent or model call is made', async (_label, extra) => {
    const res = await post({ athlete_id: 'ath-1', thread_id: 'thr-1', ...extra });
    expect(res.status).toBe(400);
    noStore(res);
    expect(mockRate).not.toHaveBeenCalled();
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  test('a missing athlete_id or thread_id is a 400', async () => {
    expect((await post({ thread_id: 'thr-1' })).status).toBe(400);
    expect((await post({ athlete_id: 'ath-1' })).status).toBe(400);
  });

  test('a thread with nothing from the family since the floor: a plain refusal and no model call', async () => {
    mockThreads.mockResolvedValueOnce([thread('thr-1', [{ post_id: 'p1', from: 'guardian', staff_name: null, text: 'old', created_at: '2026-12-01T09:00:00.000Z', new_to_me: false }])]);
    const res = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, state: 'no_draft', reason: 'nothing_newer' });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  test('a rate limit is a 429 with Retry-After, and no model call is made', async () => {
    mockRate.mockRejectedValueOnce(new ShadowRateLimitExceeded(30));
    const res = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    noStore(res);
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  test('the model unavailable is a 503, and a reply that fails the check is a 422: neither carries text, both no-store', async () => {
    mockGenerate.mockResolvedValueOnce({ kind: 'no_draft', reason: 'unavailable' });
    const down = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ ok: false, state: 'no_draft', reason: 'unavailable' });
    noStore(down);
    mockGenerate.mockResolvedValueOnce({ kind: 'no_draft', reason: 'no_draft' });
    const refused = await post({ athlete_id: 'ath-1', thread_id: 'thr-1' });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ ok: false, state: 'no_draft', reason: 'no_draft' });
  });

  test('every refusal that hides a thread answers the identical body', async () => {
    const bodies: unknown[] = [];
    mockThreads.mockResolvedValueOnce([]);
    bodies.push(await (await post({ athlete_id: 'ath-1', thread_id: 'thr-1' })).json());
    mockPrincipal.mockResolvedValueOnce(principal('athlete'));
    bodies.push(await (await post({ athlete_id: 'ath-1', thread_id: 'thr-1' })).json());
    mockReach.mockRejectedValueOnce(new Error('Forbidden: x'));
    bodies.push(await (await post({ athlete_id: 'ath-1', thread_id: 'thr-1' })).json());
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });
});
