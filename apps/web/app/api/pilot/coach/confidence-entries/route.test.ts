import { NextRequest } from 'next/server';

import { DELETE, GET, POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { NotFoundError } from '@/src/server/pilot/errors';
import {
  encodeConfidenceCursor,
  listConfidenceEntries,
  recordConfidenceEntry,
  hideConfidenceEntry,
} from '@/src/server/pilot/confidenceEntries';
import { requirePrincipal } from '@/src/server/pilot/http';

// The route's own work, with the module stubbed: who is turned away before the module is
// asked, what a bad id or body becomes, that the module's hidden refusal is exactly the shared
// hidden not-found, and that a response is built field by field. The module's access rules and
// SQL are proven on a real database in src/server/pilot/confidenceEntries.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/confidenceEntries', () => ({
  ...jest.requireActual('@/src/server/pilot/confidenceEntries'),
  listConfidenceEntries: jest.fn(),
  recordConfidenceEntry: jest.fn(),
  hideConfidenceEntry: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockList = listConfidenceEntries as jest.Mock;
const mockRecord = recordConfidenceEntry as jest.Mock;
const mockRemove = hideConfidenceEntry as jest.Mock;

const URL_BASE = 'http://localhost/api/pilot/coach/confidence-entries';
const ENTRY_ID = '00000000-0000-4000-8000-000000000001';
const LISTED = {
  entry_id: ENTRY_ID, athlete_id: 'ath-1', observed_on: '2026-12-08', moment: 'before_sparring',
  looked: 'looked_unsure', what_showed_it: 'Kept checking the door', context_note: null, author_name: 'Coach A',
  author_role: 'coach', created_at: '2026-12-08T10:00:00.000Z', written_by_me: true,
};

function signIn(role: PilotPrincipal['role']): void {
  mockPrincipal.mockResolvedValue({
    accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 't', authProvider: 'microsoft',
  } as PilotPrincipal);
}

const get = (query: string) => GET(new NextRequest(`${URL_BASE}${query}`));
const post = (body: unknown) => POST(new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify(body) }));
const del = (query: string) => DELETE(new NextRequest(`${URL_BASE}${query}`, { method: 'DELETE' }));

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockResolvedValue({ entries: [{ ...LISTED, author_account_id: 'acct-1' }], more: false, next: null });
  mockRecord.mockResolvedValue(LISTED);
  mockRemove.mockResolvedValue(undefined);
});

describe.each(['athlete', 'parent', 'volunteer', 'board', 'platform_owner'] as const)('a %s', (role) => {
  it('is refused on GET, POST and DELETE before the module is asked', async () => {
    signIn(role);
    for (const response of [await get('?athleteId=ath-1'), await post({ athleteId: 'ath-1' }), await del(`?entryId=${ENTRY_ID}`)]) {
      expect(response.status).toBe(403);
    }
    expect(mockList).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });
});

describe('a coach', () => {
  beforeEach(() => signIn('coach'));

  it('gets the entries field by field: no account id even when the module row carries one', async () => {
    const response = await get('?athleteId=ath-1');
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(raw).not.toContain('acct-1');
    const body = JSON.parse(raw);
    expect(body.entries).toEqual([{ ...Object.fromEntries(Object.entries(LISTED).filter(([k]) => k !== 'written_by_me')), own: true }]);
    expect(body.words.moment).toHaveLength(7);
    expect(body.words.looked).toHaveLength(5);
    expect(Object.keys(body.words)).toEqual(['moment', 'looked']);
    // Nothing computed rides along with the entries: no score, count, trend or summary field. `next`
    // is only the place in the list to page from (28D-F1).
    expect(Object.keys(body).sort()).toEqual(['entries', 'more', 'next', 'ok', 'text_max', 'words']);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers the module\'s hidden refusal exactly as the shared hidden not-found', async () => {
    mockList.mockRejectedValue(new NotFoundError('Not found', 'CONFIDENCE_ENTRY_NOT_FOUND'));
    mockRecord.mockRejectedValue(new NotFoundError('Not found', 'CONFIDENCE_ENTRY_NOT_FOUND'));
    mockRemove.mockRejectedValue(new NotFoundError('Not found', 'CONFIDENCE_ENTRY_NOT_FOUND'));
    for (const response of [await get('?athleteId=ath-1'), await post({ athleteId: 'ath-1' }), await del(`?entryId=${ENTRY_ID}`)]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Not found' });
    }
  });

  it.each([
    ['no athleteId', () => get('')],
    ['a cursor that is not an entry id', () => get('?athleteId=ath-1&before=x')],
    ['a body that is not an object', () => post([1])],
    ['a NUL in what you saw', () => post({ athleteId: 'ath-1', whatShowedIt: 'a\u0000b' })],
    ['a NUL in what was going on', () => post({ athleteId: 'ath-1', contextNote: 'a\u0000b' })],
    ['an entryId that is not an entry id', () => del('?entryId=abc')],
  ])('refuses %s as a bad request, asking nothing of the module', async (_label, send) => {
    expect((await send()).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('records in the caller\'s own name and answers 201', async () => {
    const response = await post({ athleteId: 'ath-1', moment: 'after_a_loss', looked: 'looked_settled', contextNote: 'Week 3 of camp' });
    expect(response.status).toBe(201);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
      actor: { accountId: 'acct-1', role: 'coach', organizationId: 'org-1', athleteId: null },
      athleteId: 'ath-1', moment: 'after_a_loss', looked: 'looked_settled', contextNote: 'Week 3 of camp',
    }));
  });
});

describe('the list cursor (28D-F1)', () => {
  beforeEach(() => signIn('coach'));
  const place = { observedOn: '2026-12-08', createdAt: '2026-12-08 10:00:00.123456+00', entryId: ENTRY_ID };

  it('sends the page\'s own next cursor', async () => {
    mockList.mockResolvedValue({ entries: [{ ...LISTED, author_account_id: 'acct-1' }], more: true, next: 'c1.abc' });
    expect((await (await get('?athleteId=ath-1')).json()).next).toBe('c1.abc');
  });

  it('hands the module the place a cursor names, and never an organization or athlete from it', async () => {
    await get(`?athleteId=ath-1&before=${encodeConfidenceCursor(place)}`);
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1', place);
  });

  it('a bare entry id is handed through as before', async () => {
    await get(`?athleteId=ath-1&before=${ENTRY_ID}`);
    expect(mockList).toHaveBeenCalledWith(expect.anything(), 'ath-1', ENTRY_ID);
  });

  it.each(['c1.', 'c1.!!!', `c1.${Buffer.from('[1,2]').toString('base64url')}`,
    `c1.${Buffer.from(JSON.stringify(['2026-13-40', place.createdAt, ENTRY_ID])).toString('base64url')}`,
    `c1.${Buffer.from(JSON.stringify(['2026-12-08', 'now', ENTRY_ID])).toString('base64url')}`])('a malformed cursor (%#) is asked as an unknown id is', async (bad) => {
    expect((await get(`?athleteId=ath-1&before=${bad}`)).status).toBe(200);
    expect(mockList).toHaveBeenCalledWith(expect.anything(), 'ath-1', '00000000-0000-4000-8000-000000000000');
  });
});
