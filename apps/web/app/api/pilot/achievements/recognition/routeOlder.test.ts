import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { listRecognitionsForAthlete } from '@/src/server/pilot/achievements';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// CAPS-2 (23F-F8): the GET reads a position ("Show older") and answers `next`.
// Who may read, which athlete, and what a row carries are unchanged; these
// cases pin that the position is checked AFTER the athlete is authorized, that
// a bad one is a 400 and not a database error, and that the answer never gains
// a count, a second athlete or the coach's account id.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/achievements', () => ({
  ...jest.requireActual('@/src/server/pilot/achievements'),
  listRecognitionsForAthlete: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockList = listRecognitionsForAthlete as jest.Mock;

const POSITION = { created_at: '2026-11-22 18:00:00.123456+00', recognition_id: 'rec-9' };
const get = (query: string) => GET(new NextRequest(`http://localhost/api/pilot/achievements/recognition${query}`));
const withCursor = (created: string, id = 'rec-9') =>
  `?athlete_id=ath-1&before_created_at=${encodeURIComponent(created)}&before_recognition_id=${id}`;

beforeEach(() => {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-1', role: 'athlete', organizationId: 'org-1' } as PilotPrincipal);
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue({ items: [], next: null });
});
afterEach(() => jest.clearAllMocks());

test('the position is passed to the read exactly as handed out, with one athlete', async () => {
  const res = await get(withCursor(POSITION.created_at, POSITION.recognition_id));

  expect(res.status).toBe(200);
  expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', 50, POSITION);
});

test('no position reads the first page, as before', async () => {
  await get('?athlete_id=ath-1&limit=20');

  expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', 20, null);
});

test('the answer carries next and the rows, and nothing else: no count, no account id', async () => {
  mockList.mockResolvedValue({ items: [{ recognition_id: 'rec-1' }], next: POSITION });

  const body = await (await get('?athlete_id=ath-1')).json();

  expect(Object.keys(body).sort()).toEqual(['items', 'next', 'ok']);
  expect(body.next).toEqual(POSITION);
});

test.each([
  ['only the time', '?athlete_id=ath-1&before_created_at=2026-11-22%2018:00:00.123456%2B00'],
  ['only the id', '?athlete_id=ath-1&before_recognition_id=rec-9'],
  ['a blank id', '?athlete_id=ath-1&before_created_at=2026-11-22%2018:00:00%2B00&before_recognition_id=%20'],
  ['not a timestamp', withCursor('yesterday')],
  ['a date that is not a day', withCursor('2026-02-31 18:00:00.123456+00')],
  ['an hour that is not an hour', withCursor('2026-11-22 25:00:00.123456+00')],
  ['an offset that is not one', withCursor('2026-11-22 18:00:00.123456+99')],
])('%s is a 400, not a database error, and nothing is read', async (_name, query) => {
  const res = await get(query);

  expect(res.status).toBe(400);
  expect(mockList).not.toHaveBeenCalled();
});

test.each([
  ['the text the database gives', '2026-11-22 18:00:00.123456+00'],
  ['with a T and a Z', '2026-11-22T18:00:00.123456Z'],
  ['without a fraction', '2026-11-22 18:00:00+00'],
  ['with a full offset', '2026-11-22 18:00:00.5+05:30'],
])('a good position is read: %s', async (_name, created) => {
  const res = await get(withCursor(created));

  expect(res.status).toBe(200);
});

test('the athlete is authorized before the position is looked at, and a refusal reads nothing', async () => {
  mockAccess.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));

  const res = await get(withCursor('not a time'));

  expect(res.status).not.toBe(400);
  expect(mockList).not.toHaveBeenCalled();
});

test('who may read is unchanged: a role outside the readers is refused before anything runs', async () => {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-9', role: 'board', organizationId: 'org-1' } as PilotPrincipal);

  const res = await get(withCursor(POSITION.created_at));

  expect(res.status).toBe(403);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockList).not.toHaveBeenCalled();
});
