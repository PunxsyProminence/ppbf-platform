// Asking someone who already has a login to join a gym, and their answer
// (gymInvitations.ts), through the real routes on the two-gym database the
// isolation suites use (src/testing/twoGyms.ts). Gym B's admin asks; the people
// asked have their home in gym A.
//
// Test data only. It NEVER connects to production or staging.

import { NextRequest } from 'next/server';
import type { Client } from 'pg';

import { POST as DEACTIVATE } from '@/app/api/pilot/admin/accounts/deactivate/route';
import { DELETE, GET as SENT } from '@/app/api/pilot/admin/staff/invitations/route';
import { GET as STAFF, POST as INVITE } from '@/app/api/pilot/admin/staff/route';
import { POST as ANSWER } from '@/app/api/pilot/auth/gyms/invitations/route';
import { GET as OPEN, POST as SWITCH } from '@/app/api/pilot/auth/gyms/route';
import { POST as OWNER_MEMBERSHIP } from '@/app/api/pilot/platform/organizations/memberships/route';
import { POST as OWNER_INVITE } from '@/app/api/pilot/platform/staff/route';
import { POST as ACCOUNT_STATUS } from '@/app/api/pilot/platform/users/status/route';
import { GYM_A, GYM_B, MARK, startTwoGyms, stopTwoGyms, type DropRule } from '@/src/testing/twoGyms';

import { resolvePrincipal, type SignInMethod } from './auth';
import { closePool } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { LOGIN_NOT_USABLE_HERE_MESSAGE } from './errors';
import { INVITATION_GONE, askToJoin } from './gymInvitations';
import { hashToken } from './security';

jest.setTimeout(300_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);
const TABLES = ['volunteers', 'accounts', 'organizations', 'organization_memberships', 'session_tokens', 'audit_events', 'shadow_events', 'parents', 'gym_invitations'];
const NEUTRAL = { status: 403, body: { error: LOGIN_NOT_USABLE_HERE_MESSAGE } };
const GONE = { status: 404, body: { error: INVITATION_GONE } };
const COACH = 'coach-home';
const EMAIL = 'coach-home@example.org';

let db: Client;
beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  // Someone who coaches in gym A and has nothing to do with gym B.
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, active_flag) values ($1, 'coach', $2, 'microsoft', 'Coach-Home@Example.org', true)`,
    [COACH, GYM_A],
  );
  await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [COACH, GYM_A]);
  await db.query('delete from pilot.gym_invitations');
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
async function signIn(accountId: string, method: SignInMethod, gym: string = GYM_A): Promise<string> {
  const token = `invite-${made += 1}`;
  await given(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '5 hours', $4)`, [hashToken(token), accountId, gym, method],
  );
  return token;
}
const request = (token: string, path: string, method: string, body?: unknown) => new NextRequest(`http://localhost/api/pilot/${path}`, {
  method,
  headers: { cookie: `${PILOT_SESSION_COOKIE}=${token}`, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const read = async (response: Response) => ({ status: response.status, body: await response.json() });

const adminB = () => signIn('admin-b', 'microsoft', GYM_B);
const invite = async (body: Record<string, unknown> = {}, token?: string) =>
  read(await INVITE(request(token ?? await adminB(), 'admin/staff', 'POST', { login_email: EMAIL, role: 'coach', ...body })));
const sent = async () => (await read(await SENT(request(await adminB(), 'admin/staff/invitations', 'GET')))).body.invitations;
const withdraw = async (email: unknown, token?: string) =>
  read(await DELETE(request(token ?? await adminB(), 'admin/staff/invitations', 'DELETE', { login_email: email })));
const open = async (token: string) => (await read(await OPEN(request(token, 'auth/gyms', 'GET')))).body.invitations;
const answer = async (token: string, body: Record<string, unknown> = {}) =>
  read(await ANSWER(request(token, 'auth/gyms/invitations', 'POST', { organization_id: GYM_B, role: 'coach', accept: true, ...body })));

const seat = async (accountId = COACH, gym: string = GYM_B) => (await db.query(
  'select role, active_flag from pilot.organization_memberships where account_id = $1 and organization_id = $2', [accountId, gym],
)).rows[0];
const questions = async () => (await db.query('select organization_id, account_id, invited_email, role, invited_by_account_id from pilot.gym_invitations')).rows;
const record = async () => (await db.query(
  `select organization_id, actor_account_id, actor_role, entity_type, entity_id, details from pilot.audit_events
    where details->>'action' like 'gym_invitation%' order by audit_id`,
)).rows;

/** Two calls held at the login's row, the first in front, until both wait there, then let go. */
async function atOnce<T>(calls: Array<() => Promise<T>>): Promise<T[]> {
  await db.query('begin');
  await db.query('select 1 from pilot.accounts where account_id = $1 for update', [COACH]);
  const started: Array<Promise<T>> = [];
  for (const call of calls) {
    started.push(call());
    for (let tries = 0; tries < 200; tries += 1) {
      if ((await db.query(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`)).rows[0].n >= started.length) break;
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
  }
  const running = Promise.all(started);
  await db.query('commit');
  return running;
}

const flip = async (activeFlag: boolean) => (await DEACTIVATE(request(await adminB(), 'admin/accounts/deactivate', 'POST', { account_id: COACH, active_flag: activeFlag }))).status;

describe('asking', () => {
  test('someone with a login in another gym is asked, and is not in the gym', async () => {
    expect(await invite({ login_email: '  Coach-Home@example.org ' })).toEqual({ status: 202, body: { ok: true, invited: true, role: 'coach', login_email: 'Coach-Home@example.org' } });
    expect(await questions()).toEqual([{ organization_id: GYM_B, account_id: COACH, invited_email: EMAIL, role: 'coach', invited_by_account_id: 'admin-b' }]);
    expect(await seat()).toBeUndefined();
    // Nor on its staff list, by any name.
    const staff = await read(await STAFF(request(await adminB(), 'admin/staff', 'GET')));
    expect(staff.status).toBe(200);
    expect(JSON.stringify(staff.body)).not.toMatch(/coach-home/i);
    // The login itself is as it was.
    expect((await db.query('select role, organization_id, active_flag from pilot.accounts where account_id = $1', [COACH])).rows).toEqual([{ role: 'coach', organization_id: GYM_A, active_flag: true }]);
    expect(await record()).toEqual([{ organization_id: GYM_B, actor_account_id: 'admin-b', actor_role: 'organization_admin', entity_type: 'gym_invitation', entity_id: EMAIL, details: { action: 'gym_invitation_sent', role: 'coach' } }]);
  });

  test('asking again replaces the question', async () => {
    await invite();
    await invite({ role: 'staff' });
    expect(await questions()).toEqual([expect.objectContaining({ role: 'staff' })]);
  });

  test('the gym sees the address it typed, the role and when, and can take it back', async () => {
    await invite();
    expect(await sent()).toEqual([{ login_email: EMAIL, role: 'coach', invited_at: expect.any(String) }]);
    expect(await withdraw('coach-home@EXAMPLE.org')).toEqual({ status: 200, body: { ok: true } });
    expect(await questions()).toEqual([]);
    expect(await withdraw(EMAIL)).toEqual(GONE);
    expect((await record()).map(({ details }) => details.action)).toEqual(['gym_invitation_sent', 'gym_invitation_withdrawn']);
  });

  test('one gym neither sees nor takes back another\'s question', async () => {
    await invite();
    const adminA = await signIn('admin-a', 'microsoft');
    expect((await read(await SENT(request(adminA, 'admin/staff/invitations', 'GET')))).body.invitations).toEqual([]);
    expect(await withdraw(EMAIL, adminA)).toEqual(GONE);
    expect(await questions()).toHaveLength(1);
  });

  test('someone already in the gym is not asked, and one it switched off is', async () => {
    expect(await invite({ login_email: 'coach-both@example.org' })).toEqual({ status: 409, body: { error: 'This person is already in this gym.', code: 'ALREADY_IN_THIS_GYM' } });
    await given(`update pilot.organization_memberships set active_flag = false where account_id = 'coach-both' and organization_id = $1`, [GYM_B]);
    expect((await invite({ login_email: 'coach-both@example.org' })).status).toBe(202);
  });

  test.each([
    ['a parent, yet', { role: 'parent', guardian: { athlete_id: 'ath-shared', full_name: 'P', relationship_to_athlete: 'parent' } }],
    ['a volunteer with roster details, which a question would lose', { role: 'volunteer', volunteer: { full_name: 'V', role_focus: 'desk' } }],
  ])('not to be %s: the one neutral refusal', async (_, body) => {
    expect(await invite(body)).toEqual(NEUTRAL);
    expect(await questions()).toEqual([]);
  });

  test('a volunteer who says yes is on the volunteer roster, once, by their address; a no puts nobody there', async () => {
    const roster = async () => (await db.query('select full_name, status, active_flag from pilot.volunteers where account_id = $1 and organization_id = $2', [COACH, GYM_B])).rows;
    const token = await signIn(COACH, 'magic_link');
    const ask = { role: 'volunteer' };
    // On their first gym's roster already: that line is not this gym's.
    await given(`insert into pilot.volunteers (volunteer_id, organization_id, account_id, full_name, role) values ('vol-a', $1, $2, 'Of gym A', 'volunteer')`, [GYM_A, COACH]);
    expect((await invite(ask)).status).toBe(202);
    expect((await answer(token, { ...ask, accept: false })).status).toBe(200);
    expect(await roster()).toEqual([]);
    for (let round = 0; round < 2; round += 1) {
      await invite(ask);
      expect((await answer(token, ask)).status).toBe(200);
      expect(await seat()).toEqual({ role: 'volunteer', active_flag: true });
      // Pending, like every new line on the roster, until the gym clears them.
      expect(await roster()).toEqual([{ full_name: EMAIL, status: 'pending', active_flag: false }]);
      await flip(false);
    }
  });

  test.each([
    ['the platform owner\'s', 'is_platform_owner = true'],
    ['an owner role\'s', `role = 'platform_owner'`],
    ['an athlete\'s', `role = 'athlete'`],
    ['one that holds an athlete record', `athlete_id = 'ath-of-their-own'`],
    ['a PIN login\'s', `auth_provider = 'ppbf_local'`],
    ['one that was deleted', 'deleted_at = now()'],
  ])('a login that is %s gets the one neutral refusal, and no question', async (_, change) => {
    await given(`update pilot.accounts set ${change} where account_id = $1`, [COACH]);
    expect(await invite()).toEqual(NEUTRAL);
    expect(await questions()).toEqual([]);
    expect(await record()).toEqual([]);
  });

  test('a login another gym switches off is asked, and asked again, like one that is on: the answer does not tell; nor can it answer until it is on', async () => {
    const on = await invite();
    await given('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    await given('update pilot.organization_memberships set active_flag = false where account_id = $1', [COACH]);
    expect(await invite()).toEqual(on);
    expect(on.status).toBe(202);
    const token = await signIn(COACH, 'magic_link');
    expect((await answer(token)).status).toBe(401);
    await given('update pilot.accounts set active_flag = true where account_id = $1', [COACH]);
    await given('update pilot.organization_memberships set active_flag = true where account_id = $1', [COACH]);
    expect((await answer(token)).status).toBe(200);
  });

  test('until they join, nothing in this gym\'s records or answers holds the login\'s id, whatever they answer', async () => {
    // An id that is not the address, as a sign-in ID can be.
    const seen = [await invite(), await sent(), await withdraw(EMAIL), await invite()];
    expect((await answer(await signIn(COACH, 'magic_link'), { accept: false })).status).toBe(200);
    const kept = (await db.query(
      `select to_jsonb(e) as row from pilot.audit_events e where organization_id = $1 and details->>'action' like 'gym_invitation%'
       union all select to_jsonb(e) from pilot.shadow_events e where organization_id = $1 and to_jsonb(e)::text like '%gym_invitation%'`, [GYM_B],
    )).rows;
    expect(kept).toHaveLength(4);
    expect(JSON.stringify([seen, kept]).replaceAll(EMAIL, '')).not.toMatch(/coach-home/i);
  });

  test('a gym that has closed asks nobody, and a gym does not ask someone whose home it is', async () => {
    const admin = (await resolvePrincipal(request(await adminB(), 'admin/staff', 'GET')))!;
    await given(`update pilot.organizations set status = 'suspended' where organization_id = $1`, [GYM_B]);
    expect(await askToJoin(admin, GYM_B, { loginEmail: EMAIL }, 'coach')).toBe(false);
    await given(`update pilot.organizations set status = 'active' where organization_id = $1`, [GYM_B]);
    await given('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, GYM_B]);
    expect(await askToJoin(admin, GYM_B, { loginEmail: EMAIL }, 'coach')).toBe(false);
    expect(await questions()).toEqual([]);
  });

  test('the platform owner\'s login is refused by the ask itself, not only by the route before it', async () => {
    const admin = (await resolvePrincipal(request(await adminB(), 'admin/staff', 'GET')))!;
    await given('update pilot.accounts set is_platform_owner = true where account_id = $1', [COACH]);
    expect(await askToJoin(admin, GYM_B, { loginEmail: EMAIL }, 'coach')).toBe(false);
    expect(await questions()).toEqual([]);
  });

  test('only a gym\'s admin asks, lists or takes back, on a Microsoft sign-in', async () => {
    for (const token of [await signIn('coach-both', 'microsoft', GYM_B), await signIn('admin-b', 'magic_link', GYM_B)]) {
      expect((await invite({}, token)).status).toBe(403);
      expect((await withdraw(EMAIL, token)).status).toBe(403);
      expect((await SENT(request(token, 'admin/staff/invitations', 'GET'))).status).toBe(403);
    }
    expect(await questions()).toEqual([]);
  });
});

describe('the answer', () => {
  test('yes: in the gym in the role asked for, still in the first one, and able to switch', async () => {
    await invite();
    const token = await signIn(COACH, 'magic_link');
    expect(await open(token)).toEqual([{ organization_id: GYM_B, name: `${MARK}:organization`, role: 'coach' }]);
    // Until then the gym does not open to them.
    expect((await SWITCH(request(token, 'auth/gyms', 'POST', { organization_id: GYM_B }))).status).toBe(403);

    expect(await answer(token)).toEqual({ status: 200, body: { ok: true, joined: true } });
    expect(await seat()).toEqual({ role: 'coach', active_flag: true });
    expect((await db.query('select 1 from pilot.volunteers where account_id = $1', [COACH])).rowCount).toBe(0);
    expect(await seat(COACH, GYM_A)).toEqual({ role: 'coach', active_flag: true });
    expect((await db.query('select role, organization_id from pilot.accounts where account_id = $1', [COACH])).rows).toEqual([{ role: 'coach', organization_id: GYM_A }]);
    expect(await questions()).toEqual([]);
    expect(await sent()).toEqual([]);
    expect((await SWITCH(request(token, 'auth/gyms', 'POST', { organization_id: GYM_B }))).status).toBe(200);
    // On the asking gym's record, which does not name the other.
    const rows = await record();
    expect(rows[1]).toEqual({ organization_id: GYM_B, actor_account_id: COACH, actor_role: 'coach', entity_type: 'account', entity_id: COACH, details: { action: 'gym_invitation_accepted', role: 'coach' } });
    expect(JSON.stringify(rows)).not.toContain(GYM_A);
  });

  test('no: nothing changes, and the question is closed', async () => {
    await invite();
    const token = await signIn(COACH, 'magic_link');
    expect(await answer(token, { accept: false })).toEqual({ status: 200, body: { ok: true, joined: false } });
    expect(await seat()).toBeUndefined();
    expect(await questions()).toEqual([]);
    expect((await record()).at(-1).details).toEqual({ action: 'gym_invitation_declined', role: 'coach' });
    expect(await answer(token)).toEqual(GONE);
  });

  test('a seat the gym switched off comes back in the role asked for; one it has since given stays as given', async () => {
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', false)`, [COACH, GYM_B]);
    await invite({ role: 'staff' });
    const token = await signIn(COACH, 'microsoft');
    expect((await answer(token, { role: 'staff' })).status).toBe(200);
    expect(await seat()).toEqual({ role: 'staff', active_flag: true });

    // A question that is somehow still there once they are in is not answered as one.
    await given(`insert into pilot.gym_invitations (organization_id, account_id, invited_email, role) values ($1, $2, $3, 'coach')`, [GYM_B, COACH, EMAIL]);
    expect(await answer(token)).toEqual(GONE);
    expect(await seat()).toEqual({ role: 'staff', active_flag: true });
  });

  test.each([
    ['its admin switched them back on instead', () => flip(true)],
    ['anything else gave them the place', async () => {
      await db.query(`update pilot.organization_memberships set active_flag = true where account_id = $1 and organization_id = $2`, [COACH, GYM_B]);
      return 200;
    }],
  ])('once %s, the question is closed: switched off after that, they cannot let themselves back in', async (_, settle) => {
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', false)`, [COACH, GYM_B]);
    expect((await invite()).status).toBe(202);
    expect(await settle()).toBe(200);
    expect(await sent()).toEqual([]);
    expect(await flip(false)).toBe(200);
    const token = await signIn(COACH, 'magic_link');
    expect(await open(token)).toEqual([]);
    expect(await answer(token)).toEqual(GONE);
    expect(await seat()).toEqual({ role: 'coach', active_flag: false });
  });

  test('asked again while they answer yes: whichever is first, nobody in the gym is left with an open question', async () => {
    for (const askFirst of [true, false]) {
      await invite();
      const [token, admin] = [await signIn(COACH, 'magic_link'), await adminB()];
      const calls = [() => invite({}, admin), () => answer(token)];
      const got = await atOnce(askFirst ? calls : calls.reverse());
      expect((askFirst ? got : got.reverse()).map(({ status }) => status)).toEqual(askFirst ? [202, 200] : [409, 200]);
      expect(await seat()).toEqual({ role: 'coach', active_flag: true });
      expect(await questions()).toEqual([]);
      await given('delete from pilot.organization_memberships where account_id = $1 and organization_id = $2', [COACH, GYM_B]);
    }
  });

  test('only the person asked, only for that gym, and only in the role they were shown', async () => {
    await invite();
    expect(await open(await signIn('coach-both', 'magic_link'))).toEqual([]);
    expect(await answer(await signIn('coach-both', 'magic_link'))).toEqual(GONE);
    const token = await signIn(COACH, 'magic_link');
    expect(await answer(token, { organization_id: 'no-such-gym' })).toEqual(GONE);
    expect(await answer(token, { role: 'organization_admin' })).toEqual(GONE);
    // The gym changed the question after they read it.
    await invite({ role: 'staff' });
    expect(await answer(token)).toEqual(GONE);
    expect(await seat()).toBeUndefined();
    expect(await questions()).toHaveLength(1);
  });

  test('a role this code does not ask for is not taken from the table', async () => {
    await given(`insert into pilot.gym_invitations (organization_id, account_id, invited_email, role) values ($1, $2, $3, 'parent')`, [GYM_B, COACH, EMAIL]);
    expect(await answer(await signIn(COACH, 'microsoft'), { role: 'parent' })).toEqual(GONE);
    expect(await seat()).toBeUndefined();
  });

  test('a login whose address has changed since is not the one asked', async () => {
    await invite();
    await given(`update pilot.accounts set login_email = 'someone-else@example.org' where account_id = $1`, [COACH]);
    const token = await signIn(COACH, 'magic_link');
    expect(await open(token)).toEqual([]);
    expect(await answer(token)).toEqual(GONE);
    expect(await seat()).toBeUndefined();
    // And the gym is shown the address it typed, not the new one.
    expect(await sent()).toEqual([expect.objectContaining({ login_email: EMAIL })]);
  });

  test('a gym that has closed asks nobody', async () => {
    await invite();
    await given(`update pilot.organizations set status = 'suspended' where organization_id = $1`, [GYM_B]);
    const token = await signIn(COACH, 'magic_link');
    expect(await open(token)).toEqual([]);
    expect(await answer(token)).toEqual(GONE);
  });

  test('a sign-in too weak for the role is told which it needs, and the question stays open', async () => {
    await invite();
    const token = await signIn(COACH, 'password');
    expect(await answer(token)).toEqual({ status: 403, body: { code: 'GYM_NEEDS_EMAIL_LINK', error: 'Your role at that gym needs the emailed sign-in link. Sign in again with it, then accept.' } });
    expect(await seat()).toBeUndefined();
    expect(await questions()).toHaveLength(1);
    expect((await answer(await signIn(COACH, 'magic_link'))).status).toBe(200);
  });

  test('a parent\'s login joins no second gym yet, by role or by a guardian record, and may still say no', async () => {
    await invite();
    const guardian = { status: 409, body: { code: 'GUARDIAN_IN_ANOTHER_GYM', error: expect.stringMatching(/cannot be used in two gyms yet/) } };
    await given(`update pilot.parents set account_id = $1 where organization_id = $2 and parent_id = 'parent-both'`, [COACH, GYM_A]);
    expect(await answer(await signIn(COACH, 'magic_link'))).toEqual(guardian);
    await given('update pilot.parents set account_id = null where account_id = $1', [COACH]);
    await given(`update pilot.organization_memberships set role = 'parent' where account_id = $1`, [COACH]);
    await given(`update pilot.accounts set role = 'parent' where account_id = $1`, [COACH]);
    const token = await signIn(COACH, 'magic_link');
    expect(await answer(token)).toEqual(guardian);
    expect(await seat()).toBeUndefined();
    expect(await questions()).toHaveLength(1);
    expect((await answer(token, { accept: false })).status).toBe(200);
  });

  test('given twice at once counts once', async () => {
    await invite();
    const token = await signIn(COACH, 'magic_link');
    const both = await atOnce([() => answer(token), () => answer(token, { accept: false })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 404]);
    const yes = both[0].status === 200;
    expect(await seat()).toEqual(yes ? { role: 'coach', active_flag: true } : undefined);
    expect((await record()).slice(1)).toHaveLength(1);
  });

  test('with no record written, does not happen', async () => {
    await invite();
    const token = await signIn(COACH, 'magic_link');
    await db.query(`create function kept.no_record() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$`);
    await db.query('create trigger no_record before insert on pilot.audit_events for each row execute function kept.no_record()');
    try {
      expect((await answer(token)).status).toBe(500);
      expect((await withdraw(EMAIL)).status).toBe(500);
    } finally {
      await db.query('drop trigger no_record on pilot.audit_events; drop function kept.no_record()');
    }
    expect(await seat()).toBeUndefined();
    expect(await questions()).toHaveLength(1);
  });

  test.each([
    ['switched off', `update pilot.accounts set active_flag = false where account_id = '${COACH}'`],
    ['deleted', `update pilot.accounts set deleted_at = now() where account_id = '${COACH}'`],
    ['asked by a gym that closed', `update pilot.organizations set status = 'suspended' where organization_id = '${GYM_B}'`],
  ])('a person %s while they answered does not join', async (_, change) => {
    await invite();
    const token = await signIn(COACH, 'magic_link');
    // Written and not yet committed when the answer comes, so the answer has passed the session gate and waits.
    await db.query('begin');
    await db.query(change);
    const answering = answer(token);
    for (let tries = 0; tries < 200 && (await db.query(`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`)).rows[0].n < 1; tries += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
    await db.query('commit');
    expect(await answering).toEqual(GONE);
    expect(await seat()).toBeUndefined();
  });

  test.each([
    [{ accept: undefined }], [{ accept: 'yes' }], [{ accept: 1 }], [{ accept: null }],
    [{ organization_id: '' }], [{ organization_id: 7 }], [{ organization_id: 'a\0b' }], [{ organization_id: 'x'.repeat(201) }],
    [{ role: '' }], [{ role: undefined }], [{ role: 'co\0ach' }],
  ])('a body that does not say what is meant changes nothing: %j', async (body) => {
    await invite();
    expect((await answer(await signIn(COACH, 'magic_link'), body)).status).toBe(400);
    expect(await seat()).toBeUndefined();
    expect(await questions()).toHaveLength(1);
  });
});

describe('the platform owner adds someone another gym has (OD-2026-12-31-002)', () => {
  const OWNER = 'owner-here';
  const owner = async () => {
    await given(`insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, active_flag, is_platform_owner) values ($1, 'platform_owner', $2, 'microsoft', 'owner-here@example.org', true, true) on conflict do nothing`, [OWNER, GYM_A]);
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'platform_owner', true) on conflict do nothing`, [OWNER, GYM_A]);
    return signIn(OWNER, 'microsoft');
  };
  const byEmail = async (role: string, more: Record<string, unknown> = {}, token?: string) =>
    read(await OWNER_INVITE(request(token ?? await owner(), 'platform/staff', 'POST', { organization_id: GYM_B, login_email: EMAIL, role, ...more })));
  const byLogin = async (role: string, more: Record<string, unknown> = {}, token?: string) =>
    read(await OWNER_MEMBERSHIP(request(token ?? await owner(), 'platform/organizations/memberships', 'POST', { organization_id: GYM_B, account_id: COACH, role, active_flag: true, ...more })));
  const login = async () => (await db.query('select role, organization_id, active_flag from pilot.accounts where account_id = $1', [COACH])).rows[0];
  const AT_HOME = { role: 'coach', organization_id: GYM_A, active_flag: true };

  describe.each([['by email', byEmail], ['by login', byLogin]])('%s', (_how, add) => {
    test.each(['organization_admin', 'board', 'coach', 'staff', 'volunteer'])('as %s: asked, nothing changed, and in by their own yes', async (role) => {
      const token = await signIn(COACH, 'microsoft');
      expect(await add(role)).toMatchObject({ status: 202, body: { ok: true, invited: true, organization_id: GYM_B, role } });
      expect(await questions()).toEqual([{ organization_id: GYM_B, account_id: COACH, invited_email: EMAIL, role, invited_by_account_id: OWNER }]);
      expect([await seat(), await seat(COACH, GYM_A), await login()]).toEqual([undefined, { role: 'coach', active_flag: true }, AT_HOME]);
      expect(await record()).toEqual([{ organization_id: GYM_B, actor_account_id: OWNER, actor_role: 'platform_owner', entity_type: 'gym_invitation', entity_id: EMAIL, details: { action: 'gym_invitation_sent', role } }]);
      // Their session was not ended by being asked.
      expect((await answer(token, { role })).status).toBe(200);
      expect([await seat(), await login()]).toEqual([{ role, active_flag: true }, AT_HOME]);
    });

    test('someone that gym had switched off is asked too', async () => {
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', false)`, [COACH, GYM_B]);
      expect((await add('coach')).status).toBe(202);
      expect(await seat()).toEqual({ role: 'coach', active_flag: false });
    });

    test('only the owner', async () => {
      expect((await add('coach', {}, await adminB())).status).toBe(403);
      expect(await questions()).toEqual([]);
    });
  });

  test('an admin\'s seat needs their Microsoft sign-in, as anywhere', async () => {
    await byLogin('organization_admin');
    expect(await answer(await signIn(COACH, 'magic_link'), { role: 'organization_admin' })).toMatchObject({ status: 403, body: { code: 'GYM_NEEDS_MICROSOFT' } });
    expect(await seat()).toBeUndefined();
  });

  test('the old word for an admin asks for the same seat', async () => {
    expect(await byLogin('admin')).toMatchObject({ status: 202, body: { role: 'organization_admin' } });
  });

  test('that gym\'s admin sees the question and may take it back', async () => {
    await byLogin('board');
    expect(await sent()).toEqual([{ login_email: EMAIL, role: 'board', invited_at: expect.any(String) }]);
    expect((await withdraw(EMAIL)).status).toBe(200);
  });

  describe.each([['by email', byEmail], ['by login', byLogin]])('%s', (_how, add) => test.each([
    ['no gym has them any more', 'update pilot.organization_memberships set active_flag = false where account_id = $1'],
    ['no gym has them and their login is off', 'with off as (update pilot.accounts set active_flag = false where account_id = $1) update pilot.organization_memberships set active_flag = false where account_id = $1'],
    ['the gym that has them is closed, so they could not answer', `update pilot.organizations set status = 'suspended' where organization_id = (select organization_id from pilot.accounts where account_id = $1)`],
  ])('set straight away, as before, when %s', async (_, change) => {
    const token = await owner();
    await given(change, [COACH]);
    // The owner's own session is in gym A, which one of these closes.
    await given(`update pilot.session_tokens set organization_id = $2 where account_id = $1`, [OWNER, GYM_B]);
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'platform_owner', true) on conflict do nothing`, [OWNER, GYM_B]);
    expect(await add('staff', {}, token)).toMatchObject({ status: 200, body: { account_id: COACH, role: 'staff' } });
    expect([await seat(), await questions(), await login()]).toEqual([{ role: 'staff', active_flag: true }, [], { role: 'staff', organization_id: GYM_B, active_flag: true }]);
    expect((await db.query(`select details from pilot.audit_events where entity_id = $1`, [`${GYM_B}:${COACH}`])).rows).toEqual([{ details: { action: 'manage_organization_membership', role: 'staff', active_flag: true } }]);
  }));

  test.each([['by email', byEmail], ['by login', byLogin]])('%s: someone whose login is switched off is asked too, and he is told they cannot answer yet', async (_how, add) => {
    await given('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    expect(await add('coach')).toMatchObject({ status: 202, body: { invited: true, login_off: true, account_id: COACH } });
    expect([await seat(), (await login()).active_flag]).toEqual([undefined, false]);
    await given('update pilot.accounts set active_flag = true where account_id = $1', [COACH]);
    expect(await add('coach')).toMatchObject({ status: 202, body: { login_off: false } });
  });

  describe('someone whose whole login he switched off is still their gym\'s', () => {
    const accountStatus = async (activeFlag: boolean, gym: string = GYM_A) =>
      read(await ACCOUNT_STATUS(request(await owner(), 'platform/users/status', 'POST', { organization_id: gym, account_id: COACH, active_flag: activeFlag })));
    const byTheirGym = async (activeFlag: boolean) =>
      (await DEACTIVATE(request(await signIn('admin-a', 'microsoft'), 'admin/accounts/deactivate', 'POST', { account_id: COACH, active_flag: activeFlag }))).status;
    const CUT_OFF = { ...AT_HOME, active_flag: false };

    describe.each([['by email', byEmail], ['by login', byLogin]])('%s', (_how, add) => {
      test.each([[false], [true]])('asked, and in neither gym until restored and then a yes (a question was open already: %s)', async (before) => {
        if (before) await add('coach');
        expect((await accountStatus(false)).status).toBe(200);
        expect(await add('coach')).toMatchObject({ status: 202, body: { invited: true, login_off: true } });
        expect([await seat(), await seat(COACH, GYM_A), await login()]).toEqual([undefined, { role: 'coach', active_flag: false }, CUT_OFF]);
        expect((await accountStatus(true)).status).toBe(200);
        expect([await seat(), await seat(COACH, GYM_A), await login()]).toEqual([undefined, { role: 'coach', active_flag: true }, AT_HOME]);
        expect((await answer(await signIn(COACH, 'microsoft'))).status).toBe(200);
        expect([await seat(), await login()]).toEqual([{ role: 'coach', active_flag: true }, AT_HOME]);
      });

      test('until that gym itself lets them go, or he ends their place there', async () => {
        await accountStatus(false);
        expect([await byTheirGym(true), await byTheirGym(false)]).toEqual([200, 200]);
        expect((await add('coach')).status).toBe(200);
        expect([await seat(), (await login()).organization_id]).toEqual([{ role: 'coach', active_flag: true }, GYM_B]);
      });

      test('a place he ended there is not theirs, whatever he did before', async () => {
        await accountStatus(false);
        // His last word at home is then his forms', not Account Status.
        expect((await byLogin('coach', { organization_id: GYM_A })).status).toBe(200);
        expect((await byLogin('coach', { organization_id: GYM_A, active_flag: false })).status).toBe(200);
        expect((await add('coach')).status).toBe(200);
      });

      test('a login that is on again, with no place at home, is nobody\'s', async () => {
        await accountStatus(false);
        await given('update pilot.accounts set active_flag = true where account_id = $1', [COACH]);
        expect((await add('coach')).status).toBe(200);
      });
    });

    test('in both, and cut off from the second gym\'s page: on there leaves the login off and the home where it was', async () => {
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [COACH, GYM_B]);
      expect((await accountStatus(false, GYM_B)).status).toBe(200);
      const refused = await accountStatus(true, GYM_B);
      expect(refused).toMatchObject({ status: 409, body: { code: 'USE_HOME_GYM_PAGE' } });
      expect(refused.body.error).not.toMatch(/Gym Membership/);
      expect(await byLogin('staff')).toMatchObject({ status: 200, body: { this_gym_only: true, login_off: true } });
      expect(await byEmail('staff')).toMatchObject({ status: 200, body: { created: false, login_off: true } });
      expect([await seat(), await login()]).toEqual([{ role: 'staff', active_flag: true }, CUT_OFF]);
      await accountStatus(true);
      expect([await seat(), await seat(COACH, GYM_A), await login()]).toEqual([{ role: 'staff', active_flag: true }, { role: 'coach', active_flag: true }, AT_HOME]);
    });
  });

  test('the record of a membership off names the role they had, not the one picked in the form', async () => {
    const offs = async () => (await db.query(`select details from pilot.audit_events where entity_type = 'organization_membership' order by audit_id`)).rows.map(({ details }) => details);
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'staff', true)`, [COACH, GYM_B]);
    expect((await byLogin('organization_admin', { active_flag: false })).status).toBe(200);
    expect((await byLogin('board', { organization_id: GYM_A, active_flag: false })).status).toBe(200);
    expect(await offs()).toEqual([
      { action: 'manage_organization_membership', role: 'staff', active_flag: false, this_gym_only: true },
      { action: 'manage_organization_membership', role: 'coach', active_flag: false },
    ]);
  });

  describe('membership off', () => {
    const off = (more: Record<string, unknown> = {}) => byLogin('coach', { active_flag: false, ...more });

    test.each([[false], [true]])('then on puts nobody in a second gym without their yes (that gym switched them off before: %s)', async (before) => {
      const token = await signIn(COACH, 'microsoft');
      if (before) await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', false)`, [COACH, GYM_B]);
      const was = await seat();
      expect(await off()).toEqual({ status: 409, body: { code: 'NOT_IN_THIS_GYM', error: 'Conflict: this person is not in this gym. Nothing was changed.' } });
      // Nor shut out of their own gym by it.
      expect([await seat(), await login(), (await resolvePrincipal(request(token, 'auth/gyms', 'GET')))?.organizationId]).toEqual([was, AT_HOME, GYM_A]);
      expect((await byLogin('coach')).status).toBe(202);
      expect(await seat()).toEqual(was);
    });

    test('leaves no switched-off place in a gym they were never in, even when nobody has them on just then', async () => {
      const { setAccountActiveStatus } = await import('./auth');
      await setAccountActiveStatus(COACH, GYM_A, false, 'platform');
      expect(await off()).toMatchObject({ status: 409, body: { code: 'NOT_IN_THIS_GYM' } });
      expect(await seat()).toBeUndefined();
      await setAccountActiveStatus(COACH, GYM_A, true, 'platform');
      // So this gym's own admin has nobody to switch on.
      expect(await flip(true)).not.toBe(200);
      expect([await seat(), await login()]).toEqual([undefined, AT_HOME]);
      expect(await byLogin('coach', { account_id: 'nobody-of-that-id' })).toMatchObject({ status: 400 });
    });

    test('of a deleted login says it is deleted, a guardian\'s elsewhere too', async () => {
      await given('update pilot.accounts set deleted_at = now(), active_flag = false where account_id = $1', [COACH]);
      await given(`insert into pilot.parents (parent_id, organization_id, account_id, full_name) values ('par-gone', $1, $2, 'Gone')`, [GYM_A, COACH]);
      expect(await off()).toMatchObject({ status: 409, body: { code: 'DELETED_LOGIN' } });
    });

    test('works for a login that is on at home with no place written there', async () => {
      await given('delete from pilot.organization_memberships where account_id = $1', [COACH]);
      expect(await off({ organization_id: GYM_A })).toMatchObject({ status: 200, body: { this_gym_only: false, login_off: true } });
      expect(await login()).toEqual({ ...AT_HOME, active_flag: false });
    });

    test('leaves the other gym theirs while that gym is closed', async () => {
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [COACH, GYM_B]);
      await given(`update pilot.organizations set status = 'suspended' where organization_id = $1`, [GYM_A]);
      expect(await off()).toMatchObject({ status: 200, body: { this_gym_only: true, login_off: false } });
      await given(`update pilot.organizations set status = 'active' where organization_id = $1`, [GYM_A]);
      expect([(await seat())?.active_flag, await login(), (await resolvePrincipal(request(await signIn(COACH, 'microsoft'), 'auth/gyms', 'GET')))?.organizationId]).toEqual([false, AT_HOME, GYM_A]);
    });

    test('says when the login itself is off, and leaves the role they had', async () => {
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'board', true)`, [COACH, GYM_B]);
      await given('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
      expect(await off()).toMatchObject({ status: 200, body: { this_gym_only: true, login_off: true } });
      expect(await seat()).toEqual({ role: 'board', active_flag: false });
    });

    test('takes back a question that is open, with a record, and changes nothing else', async () => {
      await byEmail('organization_admin');
      expect(await off()).toEqual({ status: 200, body: { ok: true, question_taken_back: true, organization_id: GYM_B, account_id: COACH } });
      expect([await questions(), await seat(), await login()]).toEqual([[], undefined, AT_HOME]);
      expect((await record()).at(-1)).toEqual({ organization_id: GYM_B, actor_account_id: OWNER, actor_role: 'platform_owner', entity_type: 'gym_invitation', entity_id: EMAIL, details: { action: 'gym_invitation_withdrawn', role: 'organization_admin' } });
      // The one put by another gym is not his to take back from here.
      await given(`insert into pilot.gym_invitations (organization_id, account_id, invited_email, role) values ($1, $2, $3, 'coach')`, [GYM_A, 'admin-b', 'admin-b@example.org']);
      expect((await off({ account_id: 'admin-b', organization_id: GYM_B })).status).toBe(200);
      expect(await questions()).toHaveLength(1);
    });

    test.each(['organization_admin', 'board', 'coach'])('ends that gym alone for someone in both, %s there', async (role) => {
      await given('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [COACH, GYM_B, role]);
      const [here, there] = [await signIn(COACH, 'microsoft'), await signIn(COACH, 'microsoft', GYM_B)];
      expect(await off()).toMatchObject({ status: 200, body: { this_gym_only: true, active_flag: false } });
      expect([(await seat())?.active_flag, await seat(COACH, GYM_A), await login()]).toEqual([false, { role: 'coach', active_flag: true }, AT_HOME]);
      expect([await resolvePrincipal(request(here, 'auth/gyms', 'GET')) !== null, await resolvePrincipal(request(there, 'auth/gyms', 'GET'))]).toEqual([true, null]);
    });

    test('in their home gym, moves the home to the gym they stay on in', async () => {
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'staff', true)`, [COACH, GYM_B]);
      expect(await off({ organization_id: GYM_A })).toMatchObject({ status: 200, body: { this_gym_only: true } });
      expect([await seat(COACH, GYM_A), await login()]).toEqual([{ role: 'coach', active_flag: false }, { role: 'staff', organization_id: GYM_B, active_flag: true }]);
    });

    test('in the only gym they have, switches the login off, and nothing else', async () => {
      await signIn(COACH, 'microsoft');
      // The form's role is not taken: back on with Account Status, they would return to it.
      expect(await off({ organization_id: GYM_A, role: 'organization_admin' })).toMatchObject({ status: 200, body: { this_gym_only: false, login_off: true } });
      expect([await login(), await seat(COACH, GYM_A)]).toEqual([{ ...AT_HOME, active_flag: false }, { role: 'coach', active_flag: false }]);
      // Ended, not only shut: switched back on, an old device is not signed in again.
      expect((await db.query('select 1 from pilot.session_tokens where account_id = $1 and revoked_at is null', [COACH])).rows).toEqual([]);
    });

    test('does not move the home gym to the one being ended', async () => {
      const { setAccountActiveStatus } = await import('./auth');
      await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'organization_admin', true)`, [COACH, GYM_B]);
      await setAccountActiveStatus(COACH, GYM_A, false, 'platform');
      expect(await off()).toMatchObject({ status: 200, body: { this_gym_only: false } });
      expect([await login(), (await seat())?.active_flag]).toEqual([{ ...AT_HOME, active_flag: false }, false]);
      // So restoring puts them back in their own gym, and in no other.
      await setAccountActiveStatus(COACH, GYM_A, true, 'platform');
      expect([await login(), (await seat())?.active_flag]).toEqual([AT_HOME, false]);
    });
  });

  test.each([['by email', byEmail], ['by login', byLogin]])('%s: a volunteer no open gym has is added with their line on the roster, once', async (_how, add) => {
    await given('update pilot.organization_memberships set active_flag = false where account_id = $1', [COACH]);
    // Twice at once, both held just before the line is written, and then again.
    const token = await owner();
    await db.query('begin');
    await db.query('lock table pilot.volunteers in share mode');
    const both = Promise.all([add('volunteer', {}, token), add('volunteer', {}, token)]);
    for (let waiting = 0, tries = 0; waiting < 2 && tries < 200; tries += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      waiting = (await db.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock'`)).rowCount ?? 0;
    }
    await db.query('commit');
    expect((await both).map(({ status }) => status)).toEqual([200, 200]);
    expect((await add('volunteer')).status).toBe(200);
    expect((await db.query('select full_name, status, active_flag from pilot.volunteers where account_id = $1 and organization_id = $2', [COACH, GYM_B])).rows)
      .toEqual([{ full_name: EMAIL, status: 'pending', active_flag: false }]);
  });

  test('someone whose home that gym is, is set straight back: it is no second gym to them', async () => {
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', false)`, [COACH, GYM_B]);
    await given('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, GYM_B]);
    expect((await byLogin('coach')).status).toBe(200);
    expect(await seat()).toEqual({ role: 'coach', active_flag: true });
  });

  test.each(['organization_admin', 'board'])('a gym\'s own admin may not ask for %s', async (role) => {
    expect((await invite({ role })).status).toBe(400);
    expect(await questions()).toEqual([]);
  });

  test.each(['staff', 'organization_admin'])('a role change, to %s, for someone already in the gym is no new place, so it is set', async (role) => {
    await given(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [COACH, GYM_B]);
    const [here, there] = [await signIn(COACH, 'microsoft'), await signIn(COACH, 'microsoft', GYM_B)];
    expect(await byLogin(role)).toMatchObject({ status: 200, body: { this_gym_only: true } });
    expect(await seat()).toEqual({ role, active_flag: true });
    // Nothing of their first gym's: not the home, the role there, or the way they sign in.
    expect([await login(), await seat(COACH, GYM_A)]).toEqual([AT_HOME, { role: 'coach', active_flag: true }]);
    expect([await resolvePrincipal(request(here, 'auth/gyms', 'GET')) !== null, await resolvePrincipal(request(there, 'auth/gyms', 'GET'))]).toEqual([true, null]);
  });

  test('a login with no address cannot be asked, and is not added instead', async () => {
    await given('update pilot.accounts set login_email = null where account_id = $1', [COACH]);
    expect(await byLogin('coach')).toEqual({ status: 409, body: { code: 'MUST_ACCEPT_FIRST', error: expect.stringMatching(/only by accepting, and this login cannot be asked\. Nothing was changed\./) } });
    expect([await seat(), await questions(), await login()]).toEqual([undefined, [], AT_HOME]);
  });

  test('roster details are not lost in a question: with them, it is refused as before', async () => {
    expect(await byEmail('volunteer', { volunteer: { full_name: 'V', role_focus: 'desk' } })).toMatchObject({ status: 403 });
    expect(await questions()).toEqual([]);
  });

  test('a guardian in another gym is still refused, on the owner\'s own route', async () => {
    await given(`delete from pilot.organization_memberships where account_id = 'parent-both' and organization_id = $1`, [GYM_B]);
    await given('delete from pilot.parents where organization_id = $1', [GYM_B]);
    expect(await byLogin('coach', { account_id: 'parent-both' })).toMatchObject({ status: 409, body: { code: 'GUARDIAN_IN_ANOTHER_GYM' } });
    await given(`update pilot.accounts set login_email = 'parent-both@example.org' where account_id = 'parent-both'`);
    expect(await byEmail('coach', { login_email: 'parent-both@example.org' })).toMatchObject({ status: 409, body: { code: 'GUARDIAN_IN_ANOTHER_GYM' } });
    expect(await questions()).toEqual([]);
  });
});
