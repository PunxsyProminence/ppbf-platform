// A gym switches off one of its own staff who also works in another gym: only
// that gym ends (GYM-2 step 1c). On the two-gym database the isolation suites
// use (src/testing/twoGyms.ts), through the real route. coach-both,
// volunteer-both and board-both have their home in gym A and work in both.
//
// Test data only. It NEVER connects to production or staging.

import { Client } from 'pg';

import { GYM_A, GYM_B, call, startTwoGyms, stopTwoGyms, type DropRule, type Gym, type Handler } from '@/src/testing/twoGyms';

jest.setTimeout(600_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

const COACH = 'coach-both';
const other = (gym: Gym): Gym => (gym === GYM_A ? GYM_B : GYM_A);
const CHANGED = ['accounts', 'organizations', 'organization_memberships', 'session_tokens', 'audit_events', 'parents'];
const BOTH = [['their home gym', GYM_A], ['the gym they joined second', GYM_B]] as const;

let db: Client;
let tables: string[];

beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  tables = (await db.query<{ name: string }>(
    `select c.relname as name from pg_class c where c.relnamespace = 'pilot'::regnamespace and c.relkind = 'r' and c.relname <> 'accounts'
        and exists (select 1 from pg_attribute o where o.attrelid = c.oid and o.attname = 'organization_id' and not o.attisdropped) order by 1`,
  )).rows.map(({ name }) => name);
  await db.query('create schema kept');
  for (const table of CHANGED) await db.query(`create table kept.${table} as select * from pilot.${table}`);
});
afterAll(stopTwoGyms);

// Each test starts from the same two gyms.
beforeEach(async () => {
  await db.query('set session_replication_role = replica');
  for (const table of CHANGED) {
    const { cols } = (await db.query<{ cols: string }>(
      `select string_agg(quote_ident(attname), ', ' order by attnum) as cols from pg_attribute
        where attrelid = format('pilot.%I', $1::text)::regclass and attnum > 0 and not attisdropped and attgenerated = ''`, [table],
    )).rows[0];
    await db.query(`delete from pilot.${table}`);
    await db.query(`insert into pilot.${table} (${cols}) overriding system value select ${cols} from kept.${table}`);
  }
  await db.query('set session_replication_role = origin');
});

/** Every row of the gym's, table by table. The shared login row is compared on its own. */
async function prints(gym: Gym): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const table of tables) {
    found[table] = (await db.query<{ print: string }>(
      `select count(*) || ':' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text))), '') as print
         from pilot."${table}" t where organization_id = $1`, [gym],
    )).rows[0].print;
  }
  return found;
}

async function flip(gym: Gym, accountId: string, activeFlag: boolean): Promise<string> {
  const { POST } = await import('@/app/api/pilot/admin/accounts/deactivate/route') as unknown as { POST: Handler };
  return call(POST, { id: '', path: '/api/pilot/admin/accounts/deactivate', file: '' }, 'organization_admin', gym, {
    method: 'POST', body: { account_id: accountId, active_flag: activeFlag },
  });
}
/** Whether the person's session in a gym still opens something. */
async function opens(gym: Gym, role = 'coach'): Promise<boolean> {
  const { GET } = await import('@/app/api/pilot/athletes/list/route') as unknown as { GET: Handler };
  return (await call(GET, { id: '', path: '/api/pilot/athletes/list', file: '' }, role, gym)).startsWith('200');
}
const login = async (accountId = COACH) => (await db.query(
  'select organization_id, role, active_flag from pilot.accounts where account_id = $1', [accountId],
)).rows[0];
const member = async (gym: Gym, accountId = COACH) => (await db.query<{ active_flag: boolean }>(
  'select active_flag from pilot.organization_memberships where account_id = $1 and organization_id = $2', [accountId, gym],
)).rows[0]?.active_flag;
const live = async (gym: Gym, accountId = COACH) => (await db.query(
  'select 1 from pilot.session_tokens where account_id = $1 and organization_id = $2 and revoked_at is null', [accountId, gym],
)).rowCount;
const recordOf = (gym: Gym, entity: 'account' | 'organization_membership', details: Record<string, unknown>) => ({
  event_type: 'update' as const, actor_account_id: null, actor_role: 'platform_owner' as const, organization_id: gym,
  entity_type: entity, entity_id: entity === 'account' ? COACH : `${gym}:${COACH}`, details,
});
/** The platform owner's switch, as platform/users/status makes it: the login and its audit row in one. */
async function platformOff(gym: Gym) {
  const { setAccountActiveStatus } = await import('./auth');
  await setAccountActiveStatus(COACH, gym, false, 'platform', recordOf(gym, 'account', { action: 'disable_user', active_flag: false }));
}
/** The platform owner's other switch: a membership set to off, which takes the whole login off when no other gym has them, or back to on. */
async function platformMembership(gym: Gym, activeFlag: boolean) {
  const { upsertOrganizationMembership } = await import('./auth');
  await upsertOrganizationMembership(COACH, gym, 'coach', activeFlag, recordOf(gym, 'organization_membership', { action: 'manage_organization_membership', role: 'coach', active_flag: activeFlag }));
}
/** Leaves the coach in one gym only. */
async function onlyIn(gym: Gym) {
  await db.query('delete from pilot.organization_memberships where account_id = $1 and organization_id = $2', [COACH, other(gym)]);
  await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, gym]);
}

describe.each(BOTH)('switched off by %s', (_, gym) => {
  test('that gym ends, the other goes on and none of its rows change; back on restores that gym only', async () => {
    expect([await opens(gym), await opens(other(gym))]).toEqual([true, true]);
    const before = await prints(other(gym));

    const off = await flip(gym, COACH, false);

    // The answer a one-gym coach's gets, so it says nothing of the other gym.
    expect(off).toBe(`200 ${JSON.stringify({ ok: true, account_id: COACH, active_flag: false, role: 'coach' })}`);
    expect([await opens(gym), await opens(other(gym))]).toEqual([false, true]);
    expect([await live(gym), await live(other(gym))]).toEqual([0, 1]);
    expect(await login()).toEqual({ organization_id: other(gym), role: 'coach', active_flag: true });
    const audit = await db.query(`select organization_id from pilot.audit_events where entity_id = $1 and details->>'action' = 'organization_admin_deactivate_account'`, [COACH]);
    expect(audit.rows).toEqual([{ organization_id: gym }]);

    expect(await flip(gym, COACH, true)).toMatch(/^200 /);

    expect(await member(gym)).toBe(true);
    expect(await live(gym)).toBe(0);
    expect(await login()).toEqual({ organization_id: other(gym), role: 'coach', active_flag: true });
    expect(await prints(other(gym))).toEqual(before);
  });

  test('when the other gym switches them off too, the login goes off, and either gym can bring back its own side', async () => {
    await flip(gym, COACH, false);
    await flip(other(gym), COACH, false);
    expect((await login()).active_flag).toBe(false);
    expect([await live(gym), await live(other(gym))]).toEqual([0, 0]);

    await flip(gym, COACH, true);
    expect(await login()).toEqual({ organization_id: gym, role: 'coach', active_flag: true });
    expect([await member(gym), await member(other(gym))]).toEqual([true, false]);
  });

  test.each(['staff', 'volunteer'])('%s go the same way as coaches', async (role) => {
    await db.query('update pilot.organization_memberships set role = $2 where account_id = $1', [COACH, role]);
    await db.query('update pilot.accounts set role = $2 where account_id = $1', [COACH, role]);
    expect(await flip(gym, COACH, false)).toMatch(/^200 /);
    expect([await member(gym), await member(other(gym))]).toEqual([false, true]);
    expect([await live(gym), await live(other(gym))]).toEqual([0, 1]);
    expect(await login()).toEqual({ organization_id: other(gym), role, active_flag: true });
    expect(await flip(gym, COACH, true)).toMatch(/^200 /);
    expect([await member(gym), await member(other(gym))]).toEqual([true, true]);
  });

  test('back on, a login whose home is a gym that has closed gets this one as its home', async () => {
    await db.query(`update pilot.organizations set status = 'suspended' where organization_id = $1`, [other(gym)]);
    await flip(gym, COACH, false);
    expect(await login()).toEqual({ organization_id: other(gym), role: 'coach', active_flag: true });
    await flip(gym, COACH, true);
    expect(await login()).toEqual({ organization_id: gym, role: 'coach', active_flag: true });
    expect([await member(gym), await member(other(gym))]).toEqual([true, true]);

    // One that is off as a whole is not switched on by this.
    await db.query('update pilot.accounts set organization_id = $2, active_flag = false where account_id = $1', [COACH, other(gym)]);
    await flip(gym, COACH, true);
    expect(await login()).toEqual({ organization_id: other(gym), role: 'coach', active_flag: false });
  });

  test('a login that wakes up wakes no session with it', async () => {
    await flip(gym, COACH, false);
    await flip(other(gym), COACH, false);
    await db.query('update pilot.session_tokens set revoked_at = null where account_id = $1', [COACH]);
    await flip(gym, COACH, true);
    expect([await live(gym), await live(other(gym))]).toEqual([0, 0]);
  });

  test('a login the platform owner switched off stays off, whatever the gyms switch', async () => {
    await platformOff(GYM_A);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(false);
    await flip(GYM_A, COACH, false);
    await flip(GYM_B, COACH, false);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(false);
    expect(await member(gym)).toBe(true);
  });

  test('nor one the platform owner switched off by its membership, until he switches it on', async () => {
    await flip(gym, COACH, false);
    await platformMembership(other(gym), false);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(false);
    // On again by him, then off and on by the gyms: theirs to switch once more.
    await platformMembership(other(gym), true);
    await flip(gym, COACH, false);
    await flip(other(gym), COACH, false);
    expect((await login()).active_flag).toBe(false);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(true);
  });

  test('one gym\'s side switched off by him is no word on the login: the gyms still switch their own', async () => {
    await platformMembership(other(gym), false);
    expect([await member(gym), await member(other(gym)), (await login()).active_flag]).toEqual([true, false, true]);
    await flip(gym, COACH, false);
    expect((await login()).active_flag).toBe(false);
    await flip(gym, COACH, true);
    expect(await login()).toEqual({ organization_id: gym, role: 'coach', active_flag: true });
  });

  test('the platform owner cuts a login off from either gym\'s page, and restores it from its home gym\'s only', async () => {
    const { organization_id: home } = await login();
    await platformOff(gym);
    expect([await login(), await live(GYM_A), await live(GYM_B)]).toEqual([{ organization_id: home, role: 'coach', active_flag: false }, 0, 0]);
    expect((await db.query(`select organization_id from pilot.audit_events where entity_id = $1 and details->>'action' = 'disable_user'`, [COACH])).rows).toEqual([{ organization_id: home }]);
    const { setAccountActiveStatus } = await import('./auth');
    const visited = other(home as Gym);
    await expect(setAccountActiveStatus(COACH, visited, true, 'platform')).rejects.toMatchObject({ code: 'USE_HOME_GYM_PAGE' });
    expect((await login()).active_flag).toBe(false);
    await setAccountActiveStatus(COACH, home, true, 'platform');
    expect([(await login()).active_flag, await member(GYM_A), await member(GYM_B)]).toEqual([true, true, true]);
    await expect(setAccountActiveStatus('admin-b', GYM_A, false, 'platform')).rejects.toThrow('Missing account_id or organization_id');
  });

  test('restoring on the page of one gym does not put them back in the other, which had switched them off', async () => {
    await flip(other(gym), COACH, false);
    await flip(gym, COACH, false);
    const was = [await login(), await member(GYM_A), await member(GYM_B)];
    expect(was.slice(1)).toEqual([false, false]);
    const away = other((await login()).organization_id as Gym);
    const { setAccountActiveStatus } = await import('./auth');
    await expect(setAccountActiveStatus(COACH, away, true, 'platform')).rejects.toThrow(/Restore it from that gym's page, or use Gym Membership to put them in this one\. Nothing was changed/);
    // Nor is a login cut off from the page of a gym that has let them go; he is told where.
    await flip(gym, COACH, true);
    await expect(setAccountActiveStatus(COACH, other(gym), false, 'platform')).rejects.toThrow(/home gym is .*Disable it from that gym's page\. Nothing was changed/);
    expect([(await login()).active_flag, await member(gym), await member(other(gym))]).toEqual([true, true, false]);
  });

  test('a login switched off as a whole while a gym still has them on is not switched on by that gym', async () => {
    await db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2', [COACH, other(gym)]);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(false);
  });

  test('nor by the other gym, when it was that one the login was switched off under', async () => {
    await db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2', [COACH, gym]);
    await flip(gym, COACH, true);
    expect((await login()).active_flag).toBe(false);
    expect([await member(gym), await member(other(gym))]).toEqual([true, true]);
  });

  test('ends here too for someone whose home is a gym they are no longer in', async () => {
    await db.query('delete from pilot.organization_memberships where account_id = $1 and organization_id = $2', [COACH, other(gym)]);
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [COACH, other(gym)]);
    expect(await flip(gym, COACH, false)).toMatch(/^200 /);
    expect([await member(gym), await live(gym)]).toEqual([false, 0]);
  });

  test('a one-gym login is switched as before: the login and every session, then back on', async () => {
    await onlyIn(gym);
    expect(await flip(gym, COACH, false)).toBe(`200 ${JSON.stringify({ ok: true, account_id: COACH, active_flag: false, role: 'coach' })}`);
    expect(await login()).toEqual({ organization_id: gym, role: 'coach', active_flag: false });
    expect([await live(gym), await live(other(gym))]).toEqual([0, 0]);
    await flip(gym, COACH, true);
    expect(await login()).toEqual({ organization_id: gym, role: 'coach', active_flag: true });
    expect(await member(gym)).toBe(true);
    // Not one of the other gym's people.
    expect(await flip(other(gym), COACH, false)).toMatch(/^404 /);
  });

  test('refusals: a deleted login, the platform owner, another role, an athlete, a guardian of the other gym', async () => {
    for (const person of ['parent-both', 'board-both']) expect(await flip(gym, person, false)).toMatch(/^403 /);
    expect(await flip(gym, gym === GYM_A ? 'admin-a' : 'admin-b', false)).toMatch(/^403 /);
    expect(await flip(gym, gym === GYM_A ? 'athlete-b' : 'athlete-a', false)).toMatch(/^404 /);

    // The guardian: off is allowed, back on would put a guardian in two gyms.
    await db.query(`update pilot.organization_memberships set role = 'parent' where account_id = $1 and organization_id = $2`, [COACH, other(gym)]);
    expect(await flip(gym, COACH, false)).toMatch(/^200 /);
    const refused = await flip(gym, COACH, true);
    expect(refused).toMatch(/^409 /);
    expect(refused).not.toMatch(/another gym|other gym|guardian/i);
    expect(await member(gym)).toBe(false);
    await db.query(`update pilot.organization_memberships set role = 'coach' where account_id = $1`, [COACH]);

    await db.query(`update pilot.accounts set is_platform_owner = true where account_id = $1`, [COACH]);
    const { setAccountActiveStatus } = await import('./auth');
    await expect(setAccountActiveStatus(COACH, gym, true)).rejects.toThrow(/^Forbidden/);
    // The route refuses other roles first. The switch does too: a role can change between the two.
    for (const person of ['parent-both', 'board-both']) await expect(setAccountActiveStatus(person, gym, false)).rejects.toThrow(/^Forbidden/);
    await db.query(`update pilot.accounts set is_platform_owner = false, deleted_at = now(), active_flag = false where account_id = $1`, [COACH]);
    expect(await flip(gym, COACH, true)).toMatch(/^409 /);
    expect(await member(gym)).toBe(false);
    expect((await login()).active_flag).toBe(false);
  });
});

test('two gyms switching off at once queue on the login: both end, and the login goes off', async () => {
  await db.query('begin');
  await db.query('select 1 from pilot.accounts where account_id = $1 for update', [COACH]);
  const both = Promise.all([flip(GYM_A, COACH, false), flip(GYM_B, COACH, false)]);
  for (let waiting = 0, tries = 0; waiting < 2 && tries < 200; tries += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    waiting = (await db.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock'`)).rowCount ?? 0;
  }
  await db.query('commit');
  for (const answer of await both) expect(answer).toMatch(/^200 /);
  expect((await login()).active_flag).toBe(false);
  expect([await member(GYM_A), await member(GYM_B)]).toEqual([false, false]);
  expect([await live(GYM_A), await live(GYM_B)]).toEqual([0, 0]);
});

describe('inviting again', () => {
  async function invite(role: string) {
    const { createOrUpdateMicrosoftStaffAccount } = await import('./staffProvisioning');
    await createOrUpdateMicrosoftStaffAccount({
      loginEmail: `${COACH}@example.org`, role: role as never, organizationId: GYM_A, callerInvitableRoles: ['coach', 'staff', 'volunteer', 'board', 'organization_admin'],
    } as never);
  }
  const signedInBy = (method: string) => db.query('update pilot.session_tokens set sign_in_method = $2 where account_id = $1', [COACH, method]);

  test.each(['coach', 'volunteer'])('as %s ends this gym\'s sessions, and the other gym goes on', async (role) => {
    await signedInBy('magic_link');
    const before = await prints(GYM_B);
    await invite(role);
    expect([await live(GYM_A), await live(GYM_B)]).toEqual([0, 1]);
    expect(await opens(GYM_B)).toBe(true);
    expect(await prints(GYM_B)).toEqual(before);
  });

  test('to a role that needs a stronger credential, or from one, ends every session', async () => {
    await signedInBy('magic_link');
    await invite('organization_admin');
    expect([await live(GYM_A), await live(GYM_B)]).toEqual([0, 0]);
    await db.query('update pilot.session_tokens set revoked_at = null where account_id = $1', [COACH]);
    await invite('coach');
    expect([await live(GYM_A), await live(GYM_B)]).toEqual([0, 0]);
  });

  test('at a role that needs Microsoft, a session signed in another way ends in every gym', async () => {
    await db.query(`update pilot.accounts set role = 'organization_admin' where account_id = $1`, [COACH]);
    await signedInBy('magic_link');
    await invite('organization_admin');
    expect(await live(GYM_B)).toBe(0);
  });

  test('does not bring back a login the platform owner switched off while another gym uses it; one only this gym uses, it does, as before', async () => {
    await platformOff(GYM_A);
    const before = await login();
    await expect(invite('coach')).rejects.toMatchObject({ code: 'LOGIN_NOT_SWITCHED_ON', message: expect.not.stringMatching(/another gym|other gym/i) });
    expect(await login()).toEqual(before);
    expect(before.active_flag).toBe(false);
    await onlyIn(GYM_A);
    await invite('coach');
    expect((await login()).active_flag).toBe(true);
  });

  test('does not bring one back that he switched off while the invite was on its way', async () => {
    // The invite reads the login while it is on, then waits for the row he holds.
    await db.query('begin');
    await db.query('select 1 from pilot.accounts where account_id = $1 for update', [COACH]);
    const inviting = expect(invite('coach')).rejects.toMatchObject({ code: 'LOGIN_NOT_SWITCHED_ON' });
    for (let waiting = 0, tries = 0; waiting < 1 && tries < 200; tries += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      waiting = (await db.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock'`)).rowCount ?? 0;
    }
    await db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    await db.query(
      `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details) values ('update', $1, 'account', $2, '{"action":"disable_user"}')`,
      [GYM_A, COACH],
    );
    await db.query('commit');
    await inviting;
    expect((await login()).active_flag).toBe(false);
  });

  test('his switch and the record of it stand or fall together', async () => {
    const { setAccountActiveStatus, upsertOrganizationMembership } = await import('./auth');
    const noSuchEvent = { ...recordOf(GYM_A, 'account', {}), event_type: 'no such event' as never };
    await expect(setAccountActiveStatus(COACH, GYM_A, false, 'platform', noSuchEvent)).rejects.toThrow();
    await expect(upsertOrganizationMembership(COACH, GYM_A, 'coach', false, noSuchEvent)).rejects.toThrow();
    expect((await login()).active_flag).toBe(true);
  });

  test('of a login that was switched off ends every session', async () => {
    await db.query('update pilot.accounts set active_flag = false where account_id = $1', [COACH]);
    await invite('coach');
    expect([await live(GYM_A), await live(GYM_B)]).toEqual([0, 0]);
  });
});
