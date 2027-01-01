// Which gym's name and profile a screen is given (screenGym.ts, GYM2_PLAN step
// 1d), on the two-gym database: a person signed in to each gym, one in a gym
// with no profile, and nobody. The root layout hands this answer to every
// component and to the page title (app/layout.test.tsx).
//
// Test data only. It NEVER connects to production or staging.

import { createHash } from 'node:crypto';

import { NextRequest } from 'next/server';
import type { Client } from 'pg';

import { GET as SCREEN_GYM } from '@/app/api/pilot/auth/screen-gym/route';
import { GYM_A, GYM_B, MARK, sessionToken, startTwoGyms, stopTwoGyms, type DropRule, type Gym } from '@/src/testing/twoGyms';

import { PILOT_SESSION_COOKIE } from './env';
import { clearOrganizationProfileCache, getOperatingOrganizationProfileOrNull, OPERATING_ORGANIZATION_ID } from './organizationProfileStore';
import { getScreenGym } from './screenGym';

let mockCookie = '';
jest.mock('next/headers', () => ({ headers: async () => new Headers(mockCookie ? { cookie: mockCookie } : {}) }));

jest.setTimeout(300_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);
const OPERATING = 'OPERATING-GYM';
const TEXT_FIELDS = [
  'brand', 'short_name', 'common_name', 'domain', 'ein', 'contact_email', 'donations_email', 'grants_email', 'established', 'town',
  'service_area', 'service_area_short', 'physical_street', 'physical_city', 'physical_region', 'physical_postal_code', 'mailing_address', 'head_coach_name',
];

/** What the layout is given for whoever holds this cookie. */
async function screenFor(token: string | null) {
  mockCookie = token ? `${PILOT_SESSION_COOKIE}=${token}` : '';
  const gym = await getScreenGym();
  return { gym, all: JSON.stringify(gym) };
}
const signedIn = (role: string, gym: Gym) => screenFor(sessionToken(role, gym));

let db: Client;
beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  await db.query('insert into pilot.organizations (organization_id, organization_name) values ($1, $2) on conflict (organization_id) do update set organization_name = excluded.organization_name', [OPERATING_ORGANIZATION_ID, `${OPERATING} legal`]);
  await db.query('delete from pilot.organization_profiles where organization_id = $1', [OPERATING_ORGANIZATION_ID]);
  await db.query(
    `insert into pilot.organization_profiles (organization_id, website_url, ${TEXT_FIELDS.join(', ')})
     values ($1, 'https://www.example.org', ${TEXT_FIELDS.map((field) => `'${OPERATING}:${field}'`).join(', ')})`,
    [OPERATING_ORGANIZATION_ID],
  );
});
afterAll(stopTwoGyms);
beforeEach(clearOrganizationProfileCache);

test('a person in gym B is given gym B, and nothing of gym A or the operating gym', async () => {
  for (const role of ['organization_admin', 'coach', 'parent', 'athlete', 'volunteer', 'board']) {
    const { gym, all } = await signedIn(role, GYM_B);
    expect(gym).toMatchObject({
      signedIn: true,
      profile: {
        brand: `${MARK}:organization_profiles.brand`, legalName: `${MARK}:organization`, shortName: `${MARK}:organization_profiles.short_name`,
        email: `${MARK}:organization_profiles.contact_email`, physical: { street: `${MARK}:organization_profiles.physical_street` },
      },
    });
    expect(all).not.toMatch(/gym a |Gym A|OPERATING-GYM/);
  }
});

test('the route gives a browser the same answer as the layout, and nobody without a session', async () => {
  const ask = (token: string | null) => SCREEN_GYM(new NextRequest('http://localhost/api/pilot/auth/screen-gym', { headers: token ? { cookie: `${PILOT_SESSION_COOKIE}=${token}` } : {} }));
  for (const gym of [GYM_B, GYM_A, GYM_B] as const) {
    const answer = await ask(sessionToken('coach', gym));
    expect([answer.status, answer.headers.get('cache-control')]).toEqual([200, 'private, no-store']);
    expect(await answer.json()).toEqual({ profile: (await signedIn('coach', gym)).gym.profile });
  }
  const refused = await ask(null);
  expect([refused.status, JSON.stringify(await refused.json()).includes(OPERATING)]).toEqual([401, false]);
});

test('the same coach is given each gym in turn, whatever was read just before', async () => {
  // Nothing is cleared between these, so an answer kept for one gym would show in the next.
  for (const gym of [GYM_B, GYM_A, GYM_B, null, GYM_A, null, GYM_B] as const) {
    const { all } = gym ? await signedIn('coach', gym) : await screenFor(null);
    expect(all.includes(MARK)).toBe(gym === GYM_B);
    expect(all.includes('gym a organization_profiles.brand')).toBe(gym === GYM_A);
    expect(all.includes(OPERATING)).toBe(gym === null);
  }
});

test('nobody signed in, or a session that has ended, is given the operating gym as before', async () => {
  const before = await getOperatingOrganizationProfileOrNull();
  expect(before).toMatchObject({ brand: `${OPERATING}:brand`, physical: { street: `${OPERATING}:physical_street` } });
  const out = { signedIn: false, profile: before };
  expect((await screenFor(null)).gym).toEqual(out);
  expect((await screenFor('no-such-session')).gym).toEqual(out);
  await db.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, 'coach-both', $2, now() - interval '1 day', 'microsoft')`,
    [createHash('sha256').update('ended').digest('hex'), GYM_B],
  );
  expect((await screenFor('ended')).gym).toEqual(out);
});

test('a blank value stays blank, not filled from another gym', async () => {
  await db.query(`update pilot.organization_profiles set physical_street = '', contact_email = '' where organization_id = $1`, [GYM_B]);
  const { gym, all } = await signedIn('coach', GYM_B);
  expect(gym.profile).toMatchObject({ brand: `${MARK}:organization_profiles.brand`, email: '', physical: { street: '' } });
  expect(all).not.toMatch(/gym a |Gym A|OPERATING-GYM/);
});

test('a gym with no profile is given its organization name and no other fact', async () => {
  await db.query('delete from pilot.organization_profiles where organization_id = $1', [GYM_B]);
  const { gym } = await signedIn('parent', GYM_B);
  expect(gym.signedIn).toBe(true);
  const { brand, legalName, shortName, commonName, physical, ...rest } = gym.profile!;
  expect([brand, legalName, shortName, commonName]).toEqual(Array(4).fill(`${MARK}:organization`));
  expect([...Object.values(rest), ...Object.values(physical)].every((value) => value === '')).toBe(true);
});
