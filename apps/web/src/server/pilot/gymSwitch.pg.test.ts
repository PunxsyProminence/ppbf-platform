// The gym switch (gymSwitch.ts, app/api/pilot/auth/gyms) through its real
// route, on the two-gym database the isolation suites use
// (src/testing/twoGyms.ts), where coach-both, parent-both and the others whose
// name ends in -both belong to both gyms and their home is gym A.
//
// Test data only. It NEVER connects to production or staging.

import { NextRequest } from 'next/server';
import type { Client } from 'pg';

import { POST as REVOKE } from '@/app/api/pilot/admin/accounts/revoke/route';
import { GET, POST } from '@/app/api/pilot/auth/gyms/route';
import { POST as LOGOUT_ALL } from '@/app/api/pilot/auth/logout-all/route';
import { ATHLETE, GYM_A, GYM_B, MARK, startTwoGyms, stopTwoGyms, type DropRule } from '@/src/testing/twoGyms';

import { resolvePrincipal, startLabellingMode, type PilotPrincipal, type SignInMethod } from './auth';
import { closePool } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { GYM_NOT_OPEN, switchGym } from './gymSwitch';
import { hashToken } from './security';

jest.setTimeout(300_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);
const TABLES = ['accounts', 'organizations', 'organization_memberships', 'session_tokens', 'audit_events', 'shadow_events'];
const NEUTRAL = { status: 403, body: { error: GYM_NOT_OPEN } };

let db: Client;
beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  await db.query('create schema kept');
  for (const table of TABLES) await db.query(`create table kept."${table}" as select * from pilot."${table}"`);
});
afterAll(async () => {
  await closePool?.();
  await stopTwoGyms();
});

/** A row changed for the case at hand, with the schema's triggers out of the way. */
async function given(sql: string, values: unknown[] = []): Promise<void> {
  await db.query('set session_replication_role = replica');
  await db.query(sql, values);
  await db.query('set session_replication_role = origin');
}
beforeEach(async () => {
  for (const table of [...TABLES].reverse()) {
    const cols = (await db.query<{ cols: string }>(
      `select string_agg(quote_ident(attname), ', ' order by attnum) as cols from pg_attribute
        where attrelid = format('pilot.%I', $1::text)::regclass and attnum > 0 and not attisdropped and attgenerated = ''`, [table],
    )).rows[0].cols;
    await given(`delete from pilot."${table}"`);
    await given(`insert into pilot."${table}" (${cols}) overriding system value select ${cols} from kept."${table}"`);
  }
});

let made = 0;
async function signIn(accountId: string, method: SignInMethod, { gym = GYM_A as string, lasts = '5 hours' } = {}): Promise<string> {
  const token = `switch-${made += 1}`;
  await given(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + $4::interval, $5)`, [hashToken(token), accountId, gym, lasts, method],
  );
  return token;
}
const holds = (accountId: string, gym: string, role: string) => given(
  `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)
   on conflict (account_id, organization_id) do update set role = excluded.role, active_flag = true`, [accountId, gym, role],
);

const URL_PATH = 'http://localhost/api/pilot/auth/gyms';
const cookieOf = (token: string) => ({ cookie: `${PILOT_SESSION_COOKIE}=${token}` });
async function ask(token: string, organizationId: unknown = GYM_B) {
  const response = await POST(new NextRequest(URL_PATH, {
    method: 'POST', headers: { ...cookieOf(token), 'content-type': 'application/json' }, body: JSON.stringify({ organization_id: organizationId }),
  }));
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const cookie = response.cookies.get(PILOT_SESSION_COOKIE);
  return { status: response.status, body: await response.json(), token: cookie?.value, maxAge: cookie?.maxAge };
}
const who = (token: string): Promise<PilotPrincipal | null> => resolvePrincipal(new NextRequest(URL_PATH, { headers: cookieOf(token) }));
const session = async (token: string) => (await db.query(
  `select organization_id, sign_in_method, revoked_at, expires_at::text as ends, extract(epoch from expires_at - now())::int as left
     from pilot.session_tokens where token_hash = $1`, [hashToken(token)],
)).rows[0];
const entries = async () => (await db.query(
  `select * from pilot.audit_events where details->>'action' = 'gym_switch'`,
)).rows;

/** Refused, and nothing happened: still signed in where they were, no new session, nothing on either gym's record. */
async function refused(token: string, target: string, answer: { status: number; body: unknown }) {
  const rows = (await db.query('select count(*)::int as n from pilot.session_tokens')).rows[0].n;
  const got = await ask(token, target);
  expect({ status: got.status, body: got.body }).toEqual(answer);
  expect(got.token).toBeUndefined();
  expect((await session(token)).revoked_at).toBeNull();
  expect((await db.query('select count(*)::int as n from pilot.session_tokens')).rows[0].n).toBe(rows);
  expect(await entries()).toEqual([]);
}

/** Runs `during` with a change by gym B's staff written and not yet committed, then commits it. */
async function whileUncommitted<T>(sql: string, waiting: number, during: () => Promise<T>): Promise<T> {
  await db.query('begin');
  await db.query(sql);
  const running = during();
  for (let tries = 0; tries < 200; tries += 1) {
    const { rows } = await db.query(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`);
    if (rows[0].n >= waiting) break;
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
  await db.query('commit');
  return running;
}

describe('which gyms', () => {
  const list = async (token: string) => (await (await GET(new NextRequest(URL_PATH, { headers: cookieOf(token) }))).json()).gyms;

  test('a person sees each gym they belong to, by name, with their role there', async () => {
    await holds('coach-both', GYM_B, 'parent');
    expect(await list(await signIn('coach-both', 'magic_link'))).toEqual([
      { organization_id: GYM_A, name: 'Gym A', role: 'coach', current: true, sign_in_needed: null },
      { organization_id: GYM_B, name: `${MARK}:organization`, role: 'parent', current: false, sign_in_needed: null },
    ]);
  });
  test('and no gym they do not, whether ended, closed or never joined', async () => {
    const one = [expect.objectContaining({ organization_id: GYM_A })];
    expect(await list(await signIn('admin-a', 'microsoft'))).toEqual(one);
    await given(`update pilot.organization_memberships set active_flag = false where account_id = 'coach-both' and organization_id = $1`, [GYM_B]);
    expect(await list(await signIn('coach-both', 'magic_link'))).toEqual(one);
    await given(`update pilot.organizations set status = 'suspended' where organization_id = $1`, [GYM_B]);
    expect(await list(await signIn('parent-both', 'magic_link'))).toEqual(one);
  });
  test('a gym whose role needs another sign-in says which', async () => {
    await holds('parent-both', GYM_B, 'organization_admin');
    expect(await list(await signIn('parent-both', 'magic_link'))).toContainEqual(expect.objectContaining({ organization_id: GYM_B, sign_in_needed: 'microsoft' }));
  });
});

describe('a switch', () => {
  test('ends the old session, opens the other gym with the role held there, and ends when the old one would have', async () => {
    await holds('coach-both', GYM_B, 'parent');
    const old = await signIn('coach-both', 'magic_link', { lasts: '90 seconds' });
    const got = await ask(old);
    expect({ status: got.status, body: got.body }).toEqual({ status: 200, body: { ok: true, organization_id: GYM_B, role: 'parent' } });
    expect(await who(old)).toBeNull();
    expect(await who(got.token!)).toMatchObject({ accountId: 'coach-both', organizationId: GYM_B, role: 'parent', signInMethod: 'magic_link' });
    const [before, after] = [await session(old), await session(got.token!)];
    expect(before.revoked_at).not.toBeNull();
    expect(after).toMatchObject({ ends: before.ends, sign_in_method: 'magic_link', revoked_at: null });
    expect(got.maxAge).toBeGreaterThan(0);
    expect(got.maxAge).toBeLessThanOrEqual(90);
    // And back, on the same clock.
    const home = await ask(got.token!, GYM_A);
    expect(await who(home.token!)).toMatchObject({ organizationId: GYM_A, role: 'coach' });
    expect((await session(home.token!)).ends).toBe(before.ends);
  });

  test('is on the record of the gym entered, which does not name the other', async () => {
    await ask(await signIn('parent-both', 'password'));
    const rows = await entries();
    expect(rows).toEqual([expect.objectContaining({
      event_type: 'login', organization_id: GYM_B, actor_account_id: 'parent-both', actor_role: 'parent', entity_id: 'parent-both', details: { action: 'gym_switch' },
    })]);
    const mirrored = (await db.query(`select * from pilot.shadow_events where payload::text like '%gym_switch%'`)).rows;
    expect(JSON.stringify([rows, mirrored])).not.toContain(GYM_A);
    expect(mirrored.every((row) => row.organization_id === GYM_B)).toBe(true);
  });

  test('with no record written, does not happen', async () => {
    await db.query(`create function kept.no_record() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$`);
    await db.query(`create trigger no_record before insert on pilot.audit_events for each row execute function kept.no_record()`);
    try {
      await refused(await signIn('coach-both', 'magic_link'), GYM_B, { status: 500, body: { error: expect.any(String) } });
    } finally {
      await db.query('drop trigger no_record on pilot.audit_events; drop function kept.no_record()');
    }
  });

  test('pressed twice at once leaves one live session', async () => {
    const old = await signIn('coach-both', 'magic_link');
    const live = async () => (await db.query(
      `select token_hash from pilot.session_tokens where account_id = 'coach-both' and revoked_at is null`)).rows.map((row) => row.token_hash);
    const others = (await live()).filter((hash) => hash !== hashToken(old));
    const both = await whileUncommitted(
      `select 1 from pilot.session_tokens where token_hash = '${hashToken(old)}' for update`, 2, () => Promise.all([ask(old), ask(old)]));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect((await live()).filter((hash) => !others.includes(hash))).toEqual([hashToken(both.find(({ status }) => status === 200)!.token!)]);
    expect(await entries()).toHaveLength(1);
  });

  test('needs a live session', async () => {
    expect((await ask(await signIn('coach-both', 'magic_link', { lasts: '-1 minute' }))).status).toBe(401);
    expect((await ask('nobody')).status).toBe(401);
    // Ended after the gate let it in.
    const token = await signIn('coach-both', 'magic_link');
    const principal = (await who(token))!;
    await given(`update pilot.session_tokens set expires_at = now() - interval '1 second' where token_hash = $1`, [hashToken(token)]);
    await expect(switchGym(principal, GYM_B)).rejects.toThrow('Unauthorized');
  });
});

describe('signing out of every device', () => {
  const ownSignOut = async (token: string) => (await LOGOUT_ALL(new NextRequest('http://localhost/api/pilot/auth/logout-all', { method: 'POST', headers: cookieOf(token) }))).status;
  const adminSignOut = async (accountId: string) => (await REVOKE(new NextRequest('http://localhost/api/pilot/admin/accounts/revoke', {
    method: 'POST', headers: { ...cookieOf(await signIn('admin-a', 'microsoft')), 'content-type': 'application/json' }, body: JSON.stringify({ account_id: accountId }),
  }))).status;

  test.each([
    ['by the person', async () => ownSignOut(await signIn('coach-both', 'magic_link'))],
    ['by a gym\'s admin', () => adminSignOut('coach-both')],
  ])('%s ends the one that had moved to the other gym, which cannot come back', async (_, signOut) => {
    const lost = (await ask(await signIn('coach-both', 'magic_link'))).token!;
    expect(await who(lost)).toMatchObject({ organizationId: GYM_B });
    expect(await signOut()).toBe(200);
    expect(await who(lost)).toBeNull();
    expect((await ask(lost, GYM_A)).status).toBe(401);
  });

  test('ends the one still on its way to the other gym', async () => {
    const lost = await signIn('coach-both', 'magic_link');
    const mine = await signIn('coach-both', 'magic_link');
    // The switch holds the login and has yet to finish; the sign-out comes second.
    await db.query('begin');
    await db.query('select 1 from pilot.session_tokens where token_hash = $1 for update', [hashToken(lost)]);
    const waits = async (n: number) => {
      for (let tries = 0; tries < 200 && (await db.query(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`)).rows[0].n < n; tries += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 25); });
      }
    };
    const moving = ask(lost);
    await waits(1);
    const signingOut = ownSignOut(mine);
    await waits(2);
    await db.query('commit');
    const moved = await moving;
    expect([moved.status, await signingOut]).toEqual([200, 200]);
    expect(await who(moved.token!)).toBeNull();
    expect((await db.query(`select 1 from pilot.session_tokens where account_id = 'coach-both' and revoked_at is null`)).rowCount).toBe(0);
  });
});

test('a switch does not make an old sign-in a fresh one', async () => {
  const old = await signIn('parent-both', 'magic_link');
  await given(`update pilot.session_tokens set created_at = now() - interval '10 hours' where token_hash = $1`, [hashToken(old)]);
  const age = async (token: string) => (await db.query('select created_at::text as at from pilot.session_tokens where token_hash = $1', [hashToken(token)])).rows[0].at;
  const before = await age(old);
  expect(await age((await ask(old)).token!)).toBe(before);
});

test('a gym that closes while the switch waited does not open', async () => {
  const token = await signIn('coach-both', 'magic_link');
  await whileUncommitted(`update pilot.organizations set status = 'suspended' where organization_id = '${GYM_B}'`, 1, () => refused(token, GYM_B, NEUTRAL));
});

describe('refused with the one neutral answer', () => {
  test('a gym never joined, and a gym that does not exist', async () => {
    await refused(await signIn('admin-a', 'microsoft'), GYM_B, NEUTRAL);
    await refused(await signIn('admin-a', 'microsoft'), 'no-such-gym', NEUTRAL);
  });
  test('a membership that has ended', async () => {
    await given(`update pilot.organization_memberships set active_flag = false where account_id = 'coach-both' and organization_id = $1`, [GYM_B]);
    await refused(await signIn('coach-both', 'magic_link'), GYM_B, NEUTRAL);
  });
  test.each(['inactive', 'suspended', 'pending'])('a gym that is %s', async (status) => {
    await given('update pilot.organizations set status = $2 where organization_id = $1', [GYM_B, status]);
    await refused(await signIn('coach-both', 'microsoft'), GYM_B, NEUTRAL);
  });
  test('a membership ended while the switch waited', async () => {
    const token = await signIn('coach-both', 'magic_link');
    await whileUncommitted(
      `update pilot.organization_memberships set active_flag = false where account_id = 'coach-both' and organization_id = '${GYM_B}'`, 1,
      () => refused(token, GYM_B, NEUTRAL));
  });
  test.each([
    ['switched off', 'active_flag = false'], ['deleted', 'deleted_at = now()'],
  ])('a login %s while the switch waited', async (_, change) => {
    const token = await signIn('coach-both', 'magic_link');
    await whileUncommitted(`update pilot.accounts set ${change} where account_id = 'coach-both'`, 1, () => refused(token, GYM_B, NEUTRAL));
    // Once it is off, the session opens nothing at all.
    expect((await ask(token)).status).toBe(401);
  });
  test('an athlete\'s login, and an athlete\'s place in the other gym', async () => {
    await given(`update pilot.accounts set auth_provider = 'ppbf_local' where account_id = 'athlete-a'`);
    await holds('athlete-a', GYM_B, 'athlete');
    await refused(await signIn('athlete-a', 'pin'), GYM_B, NEUTRAL);
    await holds('coach-both', GYM_B, 'athlete');
    await refused(await signIn('coach-both', 'microsoft'), GYM_B, NEUTRAL);
  });
  test('a platform owner\'s role on a login that is not the owner\'s', async () => {
    await holds('admin-a', GYM_B, 'platform_owner');
    await refused(await signIn('admin-a', 'microsoft'), GYM_B, NEUTRAL);
  });
});

test('a session in another gym names no athlete: the login\'s athlete id is its home gym\'s, and here is another child\'s', async () => {
  await holds('athlete-a', GYM_B, 'athlete');
  expect(await who(await signIn('athlete-a', 'microsoft'))).toMatchObject({ organizationId: GYM_A, athleteId: ATHLETE });
  expect(await who(await signIn('athlete-a', 'microsoft', { gym: GYM_B }))).toMatchObject({ organizationId: GYM_B, athleteId: null });
});

test('a labelling session cannot switch', async () => {
  const { token } = await startLabellingMode((await who(await signIn('coach-both', 'magic_link')))!);
  const got = await ask(token);
  expect(got).toMatchObject({ status: 401, token: undefined });
  expect(await entries()).toEqual([]);
  // The route's own gate says that first. The switch says it too.
  const { switchGym } = await import('./gymSwitch');
  const principal = (await who(await signIn('coach-both', 'magic_link')))!;
  await expect(switchGym({ ...principal, sessionToken: token }, GYM_B)).rejects.toThrow('Unauthorized');
});

describe('a role that needs another sign-in', () => {
  const answer = (code: string, words: RegExp) => ({ status: 403, body: { code, error: expect.stringMatching(words) } });

  test.each(['magic_link', 'password'] as const)('someone with an email role at home, signed in by %s, does not become an admin', async (method) => {
    await holds('parent-both', GYM_B, 'organization_admin');
    await refused(await signIn('parent-both', method), GYM_B, answer('GYM_NEEDS_MICROSOFT', /Sign in again with Microsoft, then switch/));
    // Nor does such a session open that gym if it is there already.
    expect(await who(await signIn('parent-both', method, { gym: GYM_B }))).toBeNull();
  });
  test.each(['organization_admin', 'board'] as const)('someone who coaches at home is %s in the other gym on a Microsoft sign-in, and a coach again at home', async (role) => {
    await holds('coach-both', GYM_B, role);
    const moved = (await ask(await signIn('coach-both', 'microsoft'))).token!;
    expect(await who(moved)).toMatchObject({ organizationId: GYM_B, role, signInMethod: 'microsoft' });
    const back = (await ask(moved, GYM_A)).token!;
    expect(await who(back)).toMatchObject({ organizationId: GYM_A, role: 'coach' });
  });
  test('in the home gym the home role still decides: a stronger membership there opens on no sign-in', async () => {
    await holds('coach-both', GYM_A, 'organization_admin');
    expect(await who(await signIn('coach-both', 'microsoft'))).toBeNull();
    // So going home is refused, and does not cost them the session they have.
    const away = await signIn('coach-both', 'microsoft', { gym: GYM_B });
    expect((await ask(away, GYM_A)).status).toBe(403);
    expect(await who(away)).toMatchObject({ organizationId: GYM_B });
  });
  test('a platform owner\'s place opens to nobody else, Microsoft sign-in or not', async () => {
    await holds('coach-both', GYM_B, 'platform_owner');
    expect(await who(await signIn('coach-both', 'microsoft', { gym: GYM_B }))).toBeNull();
  });
  test('an admin at home whose session is not a Microsoft one is told to sign in with it', async () => {
    await holds('admin-a', GYM_B, 'organization_admin');
    await refused(await signIn('admin-a', 'magic_link'), GYM_B, answer('GYM_NEEDS_MICROSOFT', /Sign in again with Microsoft/));
    expect((await ask(await signIn('admin-a', 'microsoft'))).status).toBe(200);
  });
  test('a parent\'s password does not open a coach\'s gym; their emailed link does', async () => {
    await holds('parent-both', GYM_B, 'coach');
    await refused(await signIn('parent-both', 'password'), GYM_B, answer('GYM_NEEDS_EMAIL_LINK', /emailed sign-in link/));
    expect((await ask(await signIn('parent-both', 'magic_link'))).status).toBe(200);
  });
  test('a PIN session opens no other gym', async () => {
    await refused(await signIn('coach-both', 'pin'), GYM_B, answer('GYM_NEEDS_EMAIL_LINK', /./));
  });
});

test.each([[undefined], [7], [''], ['  '], ['a\0b'], ['x'.repeat(201)], [[GYM_B]]])('a body without a gym id is refused: %p', async (value) => {
  const token = await signIn('coach-both', 'magic_link');
  expect(await ask(token, value === undefined ? null : value)).toMatchObject({ status: 400, body: { error: 'Missing organization_id' } });
  expect(await who(token)).not.toBeNull();
});
