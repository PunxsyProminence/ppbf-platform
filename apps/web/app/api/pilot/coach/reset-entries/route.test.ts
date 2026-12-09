import { NextRequest } from 'next/server';

import { DELETE, GET, POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { NotFoundError } from '@/src/server/pilot/errors';
import {
  listResetEntries,
  recordResetEntry,
  hideResetEntry,
} from '@/src/server/pilot/resetEntries';
import { requirePrincipal } from '@/src/server/pilot/http';

// The route's own work, with the module stubbed: who is turned away before the module is
// asked, what a bad id or body becomes, that the module's hidden refusal is exactly the shared
// hidden not-found, and that a response is built field by field. The module's access rules and
// SQL are proven on a real database in src/server/pilot/resetEntries.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/resetEntries', () => ({
  ...jest.requireActual('@/src/server/pilot/resetEntries'),
  listResetEntries: jest.fn(),
  recordResetEntry: jest.fn(),
  hideResetEntry: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockList = listResetEntries as jest.Mock;
const mockRecord = recordResetEntry as jest.Mock;
const mockRemove = hideResetEntry as jest.Mock;

const URL_BASE = 'http://localhost/api/pilot/coach/reset-entries';
const ENTRY_ID = '00000000-0000-4000-8000-000000000001';
const LISTED = {
  entry_id: ENTRY_ID, athlete_id: 'ath-1', observed_on: '2026-12-08', setback: 'lost_round',
  what_happened: 'Lost the round', reset_how: 'cue_word', reset_note: null, back_on_task: null, author_name: 'Coach A',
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
  mockList.mockResolvedValue({ entries: [{ ...LISTED, author_account_id: 'acct-1' }], more: false });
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
    expect(body.words.setback).toHaveLength(4);
    expect(body.words.reset_how).toHaveLength(5);
    expect(body.words.back_on_task).toHaveLength(4);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('answers the module\'s hidden refusal exactly as the shared hidden not-found', async () => {
    mockList.mockRejectedValue(new NotFoundError('Not found', 'RESET_ENTRY_NOT_FOUND'));
    mockRecord.mockRejectedValue(new NotFoundError('Not found', 'RESET_ENTRY_NOT_FOUND'));
    mockRemove.mockRejectedValue(new NotFoundError('Not found', 'RESET_ENTRY_NOT_FOUND'));
    for (const response of [await get('?athleteId=ath-1'), await post({ athleteId: 'ath-1' }), await del(`?entryId=${ENTRY_ID}`)]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Not found' });
    }
  });

  it.each([
    ['no athleteId', () => get('')],
    ['a cursor that is not an entry id', () => get('?athleteId=ath-1&before=x')],
    ['a body that is not an object', () => post([1])],
    ['a NUL in what happened', () => post({ athleteId: 'ath-1', whatHappened: 'a\u0000b' })],
    ['a NUL in how', () => post({ athleteId: 'ath-1', resetNote: 'a\u0000b' })],
    ['an entryId that is not an entry id', () => del('?entryId=abc')],
  ])('refuses %s as a bad request, asking nothing of the module', async (_label, send) => {
    expect((await send()).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('records in the caller\'s own name and answers 201', async () => {
    const response = await post({ athleteId: 'ath-1', setback: 'lost_round', resetHow: 'cue_word', backOnTask: 'right_away' });
    expect(response.status).toBe(201);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
      actor: { accountId: 'acct-1', role: 'coach', organizationId: 'org-1', athleteId: null },
      athleteId: 'ath-1', setback: 'lost_round', resetHow: 'cue_word', backOnTask: 'right_away',
    }));
  });
});
