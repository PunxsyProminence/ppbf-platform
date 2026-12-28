// A guardian in two gyms, deleted by one of them (OD-2026-12-28-002): the gym
// that deletes them ends its own side, and the other gym's is untouched. On the
// two-gym database the isolation suites use (src/testing/twoGyms.ts), where
// every table of both gyms holds rows and parent-both is a guardian in each.
//
// This gym's guardian record, membership and profile go to a closed login of
// their own, which is what is marked deleted (loginLeavesGym.ts). So what is
// proved here is that every page this gym's staff can open answers as it does
// after an ordinary deletion, that everything of the other gym's is as it was,
// and that the real purge a year later clears the record and nothing of the
// other gym's.
//
// Test data only. It NEVER connects to production or staging.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { Client } from 'pg';

import {
  ATHLETE, GYM_A, GYM_B, WEB_ROOT, call, isKey, keyValue, snake, startTwoGyms, stopTwoGyms, type DropRule, type Gym, type Handler,
} from '@/src/testing/twoGyms';

import inventory from './apiRouteInventory.json';

jest.setTimeout(600_000);

const dropRule: DropRule = (client, table, rule) => client.query(
  `alter table pilot.${table} drop constraint if exists "${rule}" cascade; drop index if exists pilot."${rule}"`,
);

const PARENT = 'parent-both';
const ONLY_CHILD = ATHLETE;
/** What moves to the closed login. The rest of what names the login in this gym is what the person wrote or read, and stays. */
const MOVED = [
  'account_profiles.account_id', 'coach_development_activities.coach_account_id', 'coach_development_goals.coach_account_id', 'email_alert_sends.account_id',
  'email_alert_switches.account_id', 'labeller_credentials.account_id', 'organization_memberships.account_id', 'parents.account_id', 'push_alert_sends.account_id',
  'push_subscriptions.account_id',
];

let db: Client;
type LoginColumn = { table: string; column: string };
let columns: LoginColumn[];
let tables: string[];

beforeAll(async () => {
  db = await startTwoGyms(dropRule);
  // Found here by its own rule, wider than the code's: any text column of a gym's table, whatever its name.
  columns = (await db.query<LoginColumn>(
    `select c.relname as table, a.attname as column from pg_attribute a join pg_class c on c.oid = a.attrelid
      where c.relnamespace = 'pilot'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
        and a.atttypid in ('text'::regtype, 'varchar'::regtype)
        and exists (select 1 from pg_attribute o where o.attrelid = c.oid and o.attname = 'organization_id' and not o.attisdropped)
      order by 1, 2`,
  )).rows;
  tables = [...new Set(columns.map(({ table }) => table))];
  // Each test starts from the same two gyms.
  await db.query('create schema kept');
  await db.query('set session_replication_role = replica');
  for (const table of tables) await db.query(`create table kept."${table}" as select * from pilot."${table}"`);
  // The deletion's children, trigger and purge need the ordinary rules back on.
  await db.query('set session_replication_role = origin');
});
afterAll(stopTwoGyms);

async function reset(): Promise<void> {
  await db.query('set session_replication_role = replica');
  for (const table of tables) {
    const cols = (await db.query<{ cols: string }>(
      `select string_agg(quote_ident(attname), ', ' order by attnum) as cols from pg_attribute
        where attrelid = format('pilot.%I', $1::text)::regclass and attnum > 0 and not attisdropped and attgenerated = ''`, [table],
    )).rows[0].cols;
    await db.query(`delete from pilot."${table}"`);
    await db.query(`insert into pilot."${table}" (${cols}) overriding system value select ${cols} from kept."${table}"`);
  }
  await db.query('set session_replication_role = origin');
}
beforeEach(reset);

const other = (gym: Gym): Gym => (gym === GYM_A ? GYM_B : GYM_A);

/** Where in the gym's rows the login is still named, audit trail aside. */
async function named(gym: Gym, accountId: string): Promise<string[]> {
  const found: string[] = [];
  for (const { table, column } of columns) {
    if (table === 'accounts' || table === 'audit_events') continue;
    const { rowCount } = await db.query(`select 1 from pilot."${table}" where organization_id = $1 and "${column}" = $2 limit 1`, [gym, accountId]);
    if (rowCount) found.push(`${table}.${column}`);
  }
  return found;
}

/** Every row of the gym's, table by table. The shared login row is compared on its own. */
async function prints(gym: Gym): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const table of tables.filter((name) => name !== 'accounts')) {
    found[table] = (await db.query<{ print: string }>(
      `select count(*) || ':' || coalesce(md5(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text))), '') as print
         from pilot."${table}" t where organization_id = $1`, [gym],
    )).rows[0].print;
  }
  return found;
}

const login = async (accountId: string) => (await db.query(
  `select organization_id, role, active_flag, deleted_at is not null as deleted, login_email from pilot.accounts where account_id = $1`, [accountId],
)).rows[0];
const closedLogins = async (gym: Gym) => (await db.query<{ account_id: string; deleted: boolean; login_email: string | null }>(
  `select account_id, deleted_at is not null as deleted, login_email from pilot.accounts where organization_id = $1 and account_id like 'closed-%'`, [gym],
)).rows;

const liveSessions = async (gym: Gym) => (await db.query(
  `select 1 from pilot.session_tokens where account_id = $1 and organization_id = $2 and revoked_at is null`, [PARENT, gym],
)).rowCount;

const adminOf = (gym: Gym) => ({ accountId: gym === GYM_A ? 'admin-a' : 'admin-b', role: 'organization_admin' as const, organizationId: gym });
async function deleteFrom(gym: Gym) {
  const { deleteGuardianAccount } = await import('./dataDeletion');
  return deleteGuardianAccount(adminOf(gym), PARENT, 'asked');
}
/** What the person sees when they open their family page in a gym. */
async function opens(gym: Gym): Promise<string> {
  const { GET } = await import('@/app/api/pilot/athletes/list/route') as unknown as { GET: Handler };
  return (await call(GET, { id: '', path: '/api/pilot/athletes/list', file: '' }, 'parent', gym)).slice(0, 3);
}

/** Every GET route, asked by each of the gym's own people but the parent: with no id, the child's, and each id alone. */
async function staffPages(gym: Gym): Promise<Map<string, string>> {
  const answers = new Map<string, string>();
  const steady = (answer: string) => answer.replace(/closed-[0-9a-f-]{36}/g, PARENT).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '*').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d(?::?\d\d)?)?/g, '*');
  for (const entry of inventory.filter(({ method }) => method === 'GET')) {
    const file = entry.id.split('#')[0];
    const { GET } = await import(path.join(WEB_ROOT, file)) as { GET: Handler };
    const names = [...new Set([...fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').matchAll(/\.get\(\s*['"](\w+)['"]\s*\)/g)].map((match) => match[1]))].filter((name) => isKey(snake(name)));
    const athlete = names.filter((name) => /athlete/i.test(name)).map((name) => [name, ATHLETE]);
    const each = names.flatMap((name) => ['uuid', 'text'].map((type) => [...athlete.filter(([known]) => known !== name), [name, keyValue(snake(name), type, gym)]]));
    for (const search of new Set([[], athlete, ...each].map((pairs) => new URLSearchParams(pairs).toString()))) {
      for (const uuidPath of entry.path.includes('[') ? [false, true] : [false]) {
        for (const role of ['organization_admin', 'coach', 'board', 'volunteer', 'athlete']) {
          answers.set(`${entry.path} as ${role} ?${search} ${uuidPath}`, steady(await call(GET, { id: entry.id, path: entry.path, file }, role, gym, { search, uuidPath, pathGym: gym })));
        }
      }
    }
  }
  return answers;
}

describe.each([['their home gym', GYM_A], ['the gym they joined second', GYM_B]] as const)('deleted by %s', (_, gym) => {
  test('that gym ends, the other goes on, and nothing of the other gym\'s changes', async () => {
    expect([await opens(gym), await opens(other(gym))]).toEqual(['200', '200']);
    const before = await prints(other(gym));

    const result = await deleteFrom(gym);

    expect(result).toMatchObject({ deletedEntityId: PARENT, deletedRecordsCounts: { accounts: 1 } });
    expect([await opens(gym), await opens(other(gym))]).toEqual(['401', '200']);
    // Ended, not only shut out: were they added here again, the old cookie must not wake up.
    expect(await liveSessions(gym)).toBe(0);
    expect(await liveSessions(other(gym))).toBe(1);
    expect(await prints(other(gym))).toEqual(before);
    // The login lives on, in the gym that is left.
    expect(await login(PARENT)).toMatchObject({ organization_id: other(gym), role: 'parent', active_flag: true, deleted: false, login_email: `${PARENT}@example.org` });
  });

  test('their record, membership and profile go to a deleted login with no email; what they wrote stays theirs', async () => {
    // One of each thing that hangs on a membership is the parent's, so a row lost with the membership shows.
    await db.query('set session_replication_role = replica');
    for (const [table, column] of MOVED.map((one) => one.split('.'))) {
      const held = await db.query(`select 1 from pilot."${table}" where organization_id = $1 and "${column}" = $2`, [gym, PARENT]);
      if (held.rowCount === 0) await db.query(`update pilot."${table}" set "${column}" = $2 where ctid = (select ctid from pilot."${table}" where organization_id = $1 limit 1)`, [gym, PARENT]);
    }
    await db.query('set session_replication_role = origin');
    const held = await named(gym, PARENT);
    expect(held).toEqual(expect.arrayContaining([...MOVED, 'family_message_replies.author_account_id']));

    await deleteFrom(gym);

    const [closed, ...more] = await closedLogins(gym);
    expect(more).toEqual([]);
    expect(closed).toMatchObject({ deleted: true, login_email: null });
    expect(await named(gym, closed.account_id)).toEqual(MOVED);
    expect(await named(gym, PARENT)).toEqual(held.filter((column) => !MOVED.includes(column)));
    expect((await db.query(`select role, active_flag from pilot.organization_memberships where organization_id = $1 and account_id = $2`, [gym, closed.account_id])).rows).toEqual([{ role: 'parent', active_flag: false }]);
    expect(await closedLogins(other(gym))).toEqual([]);
  });

  test('every page that gym\'s staff can open answers as after an ordinary deletion', async () => {
    // Ordinary: the other gym never used the login. The home gym is this one either way.
    await db.query('set session_replication_role = replica');
    await db.query(`update pilot.accounts set organization_id = $1 where account_id = $2`, [gym, PARENT]);
    await db.query(`delete from pilot.organization_memberships where organization_id = $1 and account_id = $2`, [other(gym), PARENT]);
    await db.query(`update pilot.parents set account_id = null where organization_id = $1 and account_id = $2`, [other(gym), PARENT]);
    await db.query('set session_replication_role = origin');
    await deleteFrom(gym);
    expect(await login(PARENT)).toMatchObject({ deleted: true });
    const ordinary = await staffPages(gym);

    await reset();
    await deleteFrom(gym);
    expect(await login(PARENT)).toMatchObject({ deleted: false });
    const oneGym = await staffPages(gym);

    expect(ordinary.size).toBeGreaterThan(1000);
    expect([...ordinary].filter(([request, answer]) => oneGym.get(request) !== answer).map(([request]) => request)).toEqual([]);
  });

  test('a year later the purge clears that gym\'s side and leaves the other\'s', async () => {
    await deleteFrom(gym);
    const [closed] = await closedLogins(gym);
    const before = await prints(other(gym));
    await db.query(`update pilot.accounts set deleted_at = now() - interval '3 years' where account_id = $1`, [closed.account_id]);
    // Only the guardian is due here: the children are another purge's.
    await db.query(`update pilot.athletes set deleted_at = null where organization_id = $1`, [gym]);

    const event = await purge();

    expect(event).toMatchObject({ event: 'retention.cleanup.completed', accounts: 1 });
    expect(await login(closed.account_id)).toBeUndefined();
    expect(await named(gym, closed.account_id)).toEqual([]);
    expect((await db.query(`select 1 from pilot.parents where organization_id = $1 and parent_id = $2`, [gym, PARENT])).rowCount).toBe(0);
    // NOT cleared: what the person wrote here, which still names the login that lives on. GYM2_PLAN.md, 1c.
    expect(await named(gym, PARENT)).toContain('family_thread_posts.author_account_id');
    expect(await prints(other(gym))).toEqual(before);
    expect(await opens(other(gym))).toBe('200');
  });

  test('the same gym deleting them again is told when they were deleted', async () => {
    await deleteFrom(gym);
    await expect(deleteFrom(gym)).rejects.toMatchObject({ status: 409, code: 'ALREADY_DELETED' });
    expect(await closedLogins(gym)).toHaveLength(1);
  });
});

test('everything that would be deleted with a membership is on the list that moves', async () => {
  const hangs = (await db.query<{ link: string }>(
    `select f.relname || '.' || a.attname as link from pg_constraint c join pg_class f on f.oid = c.conrelid
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and c.confrelid = 'pilot.organization_memberships'::regclass and a.attname <> 'organization_id' order by 1`,
  )).rows.map(({ link }) => link);
  expect(hangs.length).toBeGreaterThan(0);
  expect(hangs.filter((link) => !MOVED.includes(link))).toEqual([]);
});

/** The parent has one child in each gym, the same child, and nobody else does. */
async function oneChildEach(): Promise<void> {
  await db.query(`delete from pilot.guardian_links where parent_id <> $1 or athlete_id <> $2`, [PARENT, ONLY_CHILD]);
}

test('a child with no other guardian is withdrawn in that gym only', async () => {
  await oneChildEach();
  const child = async (gym: Gym) => (await db.query(`select deleted_at is not null as withdrawn from pilot.athletes where organization_id = $1 and athlete_id = $2`, [gym, ONLY_CHILD])).rows[0].withdrawn;

  expect((await deleteFrom(GYM_B)).deletedRecordsCounts.athletes).toBe(1);

  expect([await child(GYM_A), await child(GYM_B)]).toEqual([false, true]);
});

test('a child with another guardian in that gym stays', async () => {
  await oneChildEach();
  await db.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-duplicate-1', $2, 'aunt')`, [GYM_B, ONLY_CHILD]);
  expect((await deleteFrom(GYM_B)).deletedRecordsCounts.athletes).toBe(0);
});

test('when the second gym lets go too, the login itself is deleted', async () => {
  await deleteFrom(GYM_A);
  await deleteFrom(GYM_B);
  expect(await login(PARENT)).toMatchObject({ active_flag: false, deleted: true });
  expect([await opens(GYM_A), await opens(GYM_B)]).toEqual(['401', '401']);
  expect(await closedLogins(GYM_B)).toEqual([]);
});

test('both gyms at once: one keeps its side closed, the other closes the login, neither waits forever', async () => {
  await Promise.all([deleteFrom(GYM_A), deleteFrom(GYM_B)]);
  expect(await login(PARENT)).toMatchObject({ deleted: true });
  expect([...await closedLogins(GYM_A), ...await closedLogins(GYM_B)]).toHaveLength(1);
});

test('a guardian here who coaches in the other gym goes on coaching there', async () => {
  await db.query(`update pilot.organization_memberships set role = 'coach' where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await db.query(`delete from pilot.parents where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await deleteFrom(GYM_A);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, role: 'coach', active_flag: true, deleted: false });
});

test('a login whose other membership has ended is deleted, and its children here are withdrawn', async () => {
  // Homed in gym A, which it has left; gym B is the only gym that still uses it.
  await db.query(`update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = $2`, [GYM_A, PARENT]);
  await db.query(`delete from pilot.parents where organization_id = $1 and account_id = $2`, [GYM_A, PARENT]);
  await oneChildEach();
  expect((await deleteFrom(GYM_B)).deletedRecordsCounts.athletes).toBe(1);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, deleted: true });
});

test('moving a guardian to a new email ends the old login in this gym only', async () => {
  const { moveGuardianToLogin } = await import('./guardianLoginMove');
  await db.query(`update pilot.parents set account_id = null where organization_id = $1 and parent_id <> $2`, [GYM_A, PARENT]);
  const moved = await moveGuardianToLogin({
    organizationId: GYM_A, parentId: PARENT, fromAccountId: PARENT, toEmail: 'new@example.org', actor: { accountId: 'admin-a', role: 'organization_admin' },
  });
  // The same answer as when the login is switched off for good: this gym is not told about the other.
  expect(moved.oldLoginLeftGym).toBe(true);
  expect([await opens(GYM_A), await opens(GYM_B)]).toEqual(['401', '200']);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, active_flag: true });
});

/** The real purge script, applied, as the scheduled job runs it. */
async function purge(): Promise<Record<string, unknown>> {
  const target = new URL(process.env.AZURE_POSTGRES_CONNECTION_STRING!);
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(WEB_ROOT, 'scripts/pilot-cleanup-deleted-data.mjs')], {
      env: {
        ...process.env, PPBF_EXPECTED_POSTGRES_HOSTNAME: target.hostname, PPBF_EXPECTED_POSTGRES_DATABASE: target.pathname.slice(1),
        PPBF_POSTGRES_DISABLE_SSL: 'true', PPBF_RETENTION_APPLY: 'true',
      },
    }, (error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').find((entry) => entry.trim().startsWith('{'));
      if (line) resolve(JSON.parse(line) as Record<string, unknown>);
      else reject(new Error(`no answer from the purge: ${stdout} ${stderr} ${String(error)}`));
    });
  });
}
