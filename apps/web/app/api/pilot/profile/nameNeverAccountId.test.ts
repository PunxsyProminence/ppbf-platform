/*
 * A-016: no card shows an account id as a name (OD-2026-10-06-025). The two
 * card routes run with the real getSubjectIdentity, staffDisplayName and
 * buildFightCard; only the session and the database are faked.
 */
import { NextRequest } from 'next/server';

import { GET as getCard } from './card/route';
import { GET as getMe } from './me/route';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(async () => []), queryOne: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const url = 'https://ppbf.example/api/pilot/profile';

/** The caller's own card from both routes, for an account with this id and login and no typed name. */
async function ownCards(role: string, accountId: string, loginEmail: string | null) {
  jest.mocked(requirePrincipal).mockResolvedValue({ accountId, role, organizationId: 'org-a', athleteId: null } as never);
  jest.mocked(queryOne).mockImplementation(async (sql: string) => (sql.includes('from pilot.accounts a')
    ? { account_id: accountId, athlete_id: null, login_email: loginEmail, staff_display_name: null, created_at: '2026-01-01T00:00:00Z' }
    : null) as never);
  const cards = [];
  for (const response of [await getCard(new NextRequest(`${url}/card`)), await getMe(new NextRequest(`${url}/me`))]) {
    expect(response.status).toBe(200);
    cards.push((await response.json()).card);
  }
  return cards;
}

describe.each([
  ['no login', 'pat-id-7', null, 'Gym member'],
  ['a login with no letters', 'pat-id-7', '4411@example.test', 'Gym member'],
  ['a login that spells out the id', 'pat.vance7', 'pat.vance7@example.test', 'Pat Vance'],
])('%s', (_label, accountId, loginEmail, expected) => {
  test.each(['parent', 'athlete', 'coach', 'organization_admin'])(`a %s's own card says "${expected}"`, async (role) => {
    for (const card of await ownCards(role, accountId, loginEmail)) {
      expect(card.displayName).toBe(expected);
    }
  });
});

test('a login that gives a name is still read into one', async () => {
  for (const card of await ownCards('parent', 'dana.vance@example.test', 'dana.vance@example.test')) {
    expect(card.displayName).toBe('Dana Vance');
  }
});
