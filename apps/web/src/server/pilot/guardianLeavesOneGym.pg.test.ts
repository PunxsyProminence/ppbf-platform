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

import { Client } from 'pg';

import {
  ATHLETE, GYM_A, GYM_B, WEB_ROOT, call, isKey, keyValue, snake, startTwoGyms, stopTwoGyms, type DropRule, type Gym, type Handler,
} from '@/src/testing/twoGyms';

import inventory from './apiRouteInventory.json';
import { NOT_CLEARABLE } from './loginLeavesGym';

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

async function reset(keepRefused = false): Promise<void> {
  await db.query('set session_replication_role = replica');
  for (const table of tables) {
    const cols = (await db.query<{ cols: string }>(
      `select string_agg(quote_ident(attname), ', ' order by attnum) as cols from pg_attribute
        where attrelid = format('pilot.%I', $1::text)::regclass and attnum > 0 and not attisdropped and attgenerated = ''`, [table],
    )).rows[0].cols;
    await db.query(`delete from pilot."${table}"`);
    await db.query(`insert into pilot."${table}" (${cols}) overriding system value select ${cols} from kept."${table}"`);
  }
  // What the database would not let the purge clear, the deletion refuses (tested
  // on its own below). Everything else is about a guardian who has none of it.
  if (!keepRefused) for (const { table, column } of refused()) await db.query(`delete from pilot."${table}" where "${column}" = $1`, [PARENT]);
  await db.query('set session_replication_role = origin');
}
beforeEach(() => reset());

const refused = (): LoginColumn[] => Object.entries(NOT_CLEARABLE).flatMap(([table, writers]) => writers.map((column) => ({ table, column })));

/** A browser's push address: deleted with the membership, not moved. */
const PUSH = 'push_subscriptions.account_id';
/** Pages where this gym's staff can tell a closed login by its id. In the plan, 1c. */
const SHOWS_CLOSED_ID = ['/api/pilot/admin/staff', '/api/pilot/admin/data-quality/duplicate-guardians'];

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

/** Pages that showed a closed login's id, which this gym's staff can tell from an ordinary one. */
const showedClosedId = new Set<string>();

/** Every GET route, asked by each of the gym's own people but the parent: with no id, the child's, and each id alone. */
async function staffPages(gym: Gym): Promise<Map<string, string>> {
  const answers = new Map<string, string>();
  // row_version is the database's own transaction number.
  const steady = (answer: string) => answer.replace(/closed-[0-9a-f]{32}-[0-9a-f]{8}/g, PARENT).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '*').replace(/"row_version":"\d+"/g, '').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d(?::?\d\d)?)?/g, '*');
  for (const entry of inventory.filter(({ method }) => method === 'GET')) {
    const file = entry.id.split('#')[0];
    const { GET } = await import(path.join(WEB_ROOT, file)) as { GET: Handler };
    const names = [...new Set([...fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').matchAll(/\.get\(\s*['"](\w+)['"]\s*\)/g)].map((match) => match[1]))].filter((name) => isKey(snake(name)));
    const athlete = names.filter((name) => /athlete/i.test(name)).map((name) => [name, ATHLETE]);
    const each = names.flatMap((name) => ['uuid', 'text'].map((type) => [...athlete.filter(([known]) => known !== name), [name, keyValue(snake(name), type, gym)]]));
    for (const search of new Set([[], athlete, ...each].map((pairs) => new URLSearchParams(pairs).toString()))) {
      for (const uuidPath of entry.path.includes('[') ? [false, true] : [false]) {
        for (const role of ['organization_admin', 'coach', 'board', 'volunteer', 'athlete']) {
          const answer = await call(GET, { id: entry.id, path: entry.path, file }, role, gym, { search, uuidPath, pathGym: gym });
          if (answer.includes('closed-')) showedClosedId.add(entry.path);
          answers.set(`${entry.path} as ${role} ?${search} ${uuidPath}`, steady(answer));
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
    for (const [table, column] of [...MOVED, PUSH].map((one) => one.split('.'))) {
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
    expect(held).toContain(PUSH);
    expect(await named(gym, PARENT)).toEqual(held.filter((column) => !MOVED.includes(column) && column !== PUSH));
    expect((await db.query(`select role, active_flag from pilot.organization_memberships where organization_id = $1 and account_id = $2`, [gym, closed.account_id])).rows).toEqual([{ role: 'parent', active_flag: false }]);
    expect(await closedLogins(other(gym))).toEqual([]);
  });

  test.each([['goes with them', false], ['stays with another guardian', true]])('every page that gym\'s staff can open answers as after an ordinary deletion, when the child %s', async (_child, anotherGuardian) => {
    const others = async () => {
      if (!anotherGuardian) return;
      await db.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         select organization_id, 'parent-duplicate-1', athlete_id, 'aunt' from pilot.guardian_links where organization_id = $1 and parent_id = $2
         on conflict do nothing`, [gym, PARENT],
      );
    };
    await others();
    // Ordinary: the other gym never used the login. The home gym is this one either way.
    await db.query('set session_replication_role = replica');
    await db.query(`update pilot.accounts set organization_id = $1 where account_id = $2`, [gym, PARENT]);
    await db.query(`delete from pilot.organization_memberships where organization_id = $1 and account_id = $2`, [other(gym), PARENT]);
    await db.query(`update pilot.parents set account_id = null where organization_id = $1 and account_id = $2`, [other(gym), PARENT]);
    await db.query('set session_replication_role = origin');
    expect((await deleteFrom(gym)).deletedRecordsCounts.athletes === 0).toBe(anotherGuardian);
    expect(await login(PARENT)).toMatchObject({ deleted: true });
    const ordinary = await staffPages(gym);

    await reset();
    await others();
    await deleteFrom(gym);
    expect(await login(PARENT)).toMatchObject({ deleted: false });
    const oneGym = await staffPages(gym);

    expect(ordinary.size).toBeGreaterThan(1000);
    // Row by row, whatever their order: some pages sort by a time alone, and rows made in one moment tie.
    const rows = (answer?: string) => answer?.split(/[[\]{}]/).sort().join('|');
    expect([...ordinary].filter(([request, answer]) => rows(oneGym.get(request)) !== rows(answer)).map(([request]) => request)).toEqual([]);
    // Known, and in the plan: the id itself shows on these.
    expect([...showedClosedId].filter((page) => !SHOWS_CLOSED_ID.includes(page))).toEqual([]);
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
    expect(await prints(other(gym))).toEqual(before);
    expect(await opens(other(gym))).toBe('200');
  });

  test('and leaves in that gym exactly what the purge of an ordinary deletion leaves', async () => {
    // Every row of the gym, with the ids and times that differ from run to run made the same.
    const rowsOf = async () => {
      const found: Record<string, string[]> = {};
      for (const table of tables.filter((name) => !['accounts', 'audit_events'].includes(name))) {
        found[table] = (await db.query<{ row: string }>(`select to_jsonb(t)::text as row from pilot."${table}" t where organization_id = $1`, [gym])).rows
          .map(({ row }) => row.replace(/closed-[0-9a-f]{32}-[0-9a-f]{8}/g, PARENT).replace(/anon_[0-9a-f-]{36}/g, 'anon').replace(/"chat_audit_id": (?:\d+|"[^"]+")/g, '').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(?:Z|[+-]\d\d(?::?\d\d)?)?/g, '*')).sort();
      }
      return found;
    };
    const purged = async () => {
      await deleteFrom(gym);
      await db.query(`update pilot.accounts set deleted_at = now() - interval '3 years' where deleted_at is not null`);
      await db.query(`update pilot.athletes set deleted_at = null where organization_id = $1`, [gym]);
      expect(await purge()).toMatchObject({ event: 'retention.cleanup.completed', accounts: 1 });
      return { rows: await rowsOf(), named: await named(gym, PARENT) };
    };
    // Something in the chats and the SHADOW tables that is keyed by login alone.
    const wrote = () => db.query(
      `insert into pilot.shadow_chat_audit (organization_id, user_id, user_role, athlete_id, user_message, shadow_response)
       select gym, $1, 'parent', null, 'mine', 'yours' from unnest($2::text[]) gym`, [PARENT, [GYM_A, GYM_B]],
    );
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [PARENT, gym]);
    await db.query('delete from pilot.organization_memberships where organization_id = $1 and account_id = $2', [other(gym), PARENT]);
    await db.query('update pilot.parents set account_id = null where organization_id = $1 and account_id = $2', [other(gym), PARENT]);
    await wrote();
    const ordinary = await purged();
    expect(await login(PARENT)).toBeUndefined();

    await reset();
    await wrote();
    const theirs = await prints(other(gym));
    const oneGym = await purged();
    expect(await login(PARENT)).toMatchObject({ deleted: false });
    expect(oneGym.named).toEqual(ordinary.named);
    expect(oneGym.rows).toEqual(ordinary.rows);
    // The person's own words are gone, not merely unsigned.
    expect(JSON.stringify(oneGym.rows.shadow_chat_audit)).not.toContain('"mine"');
    expect(await prints(other(gym))).toEqual(theirs);
  });

  test('a guardian with a message, goal or mark the purge could not clear is not deleted, and nothing changes', async () => {
    await reset(true);
    const before = [await prints(gym), await prints(other(gym)), await login(PARENT)];
    await expect(deleteFrom(gym)).rejects.toMatchObject({ status: 409, code: 'GUARDIAN_RECORDS_NOT_CLEARABLE' });
    expect([await prints(gym), await prints(other(gym)), await login(PARENT)]).toEqual(before);
    // The same rows do not stop an ordinary deletion.
    await db.query('update pilot.accounts set organization_id = $2 where account_id = $1', [PARENT, gym]);
    await db.query('delete from pilot.organization_memberships where organization_id = $1 and account_id = $2', [other(gym), PARENT]);
    await db.query('update pilot.parents set account_id = null where organization_id = $1 and account_id = $2', [other(gym), PARENT]);
    await deleteFrom(gym);
    expect(await login(PARENT)).toMatchObject({ deleted: true });
  });

  test('a person back in that gym is not purged from it', async () => {
    await deleteFrom(gym);
    const [closed] = await closedLogins(gym);
    await db.query(`update pilot.accounts set deleted_at = now() - interval '3 years' where account_id = $1`, [closed.account_id]);
    await db.query(`update pilot.athletes set deleted_at = null where organization_id = $1`, [gym]);
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [PARENT, gym]);
    const before = await prints(gym);
    await purge();
    expect(await prints(gym)).toEqual(before);
    expect(await login(closed.account_id)).toMatchObject({ deleted: true });
  });

  test('the same gym deleting them again is told when they were deleted', async () => {
    await deleteFrom(gym);
    await expect(deleteFrom(gym)).rejects.toMatchObject({ status: 409, code: 'ALREADY_DELETED' });
    expect(await closedLogins(gym)).toHaveLength(1);
  });

  test('two people deleting them at the same moment delete them once', async () => {
    const answers = await Promise.allSettled([deleteFrom(gym), deleteFrom(gym)]);
    expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(answers.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { status: 409, code: 'ALREADY_DELETED' } });
    expect(await closedLogins(gym)).toHaveLength(1);
  });

  test('a safeguarding flag from that gym holds their record for two years, and one from the other gym does not', async () => {
    const stillThere = async () => (await db.query(`select 1 from pilot.parents where organization_id = $1 and parent_id = $2`, [gym, PARENT])).rowCount;
    for (const [flaggedIn, months, kept] of [[gym, 15, 1], [gym, 25, 0], [other(gym), 15, 0]] as const) {
      await reset();
      await db.query('delete from pilot.shadow_human_review_queue');
      await db.query(
        `insert into pilot.shadow_human_review_queue (review_id, organization_id, account_id, category, severity, summary)
         values (gen_random_uuid(), $1, $2, 'safeguarding', 'high', 'flag')`, [flaggedIn, PARENT],
      );
      await deleteFrom(gym);
      await db.query(`update pilot.accounts set deleted_at = now() - make_interval(months => $2) where account_id = $1`, [(await closedLogins(gym))[0].account_id, months]);
      await db.query(`update pilot.athletes set deleted_at = null where organization_id = $1`, [gym]);
      await purge();
      expect([flaggedIn === gym, months, await stillThere()]).toEqual([flaggedIn === gym, months, kept]);
    }
  });
});

test('everything that would be deleted with a membership is on the list that moves', async () => {
  const hangs = (await db.query<{ link: string }>(
    `select f.relname || '.' || a.attname as link from pg_constraint c join pg_class f on f.oid = c.conrelid
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and c.confrelid = 'pilot.organization_memberships'::regclass and a.attname <> 'organization_id' order by 1`,
  )).rows.map(({ link }) => link);
  expect(hangs.length).toBeGreaterThan(0);
  expect(hangs.filter((link) => !MOVED.includes(link))).toEqual([PUSH]);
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

test('many deletions at once do not wait on each other for a second connection', async () => {
  const many = Array.from({ length: 14 }, (_, i) => `parent-many-${i}`);
  await db.query(
    `insert into pilot.accounts (account_id, login_email, auth_provider, role, organization_id, is_platform_owner, active_flag)
     select id, id || '@example.org', 'microsoft', 'parent', $2, false, true from unnest($1::text[]) id`, [many, GYM_A],
  );
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     select id, gym, 'parent', true from unnest($1::text[]) id, unnest($2::text[]) gym`, [many, [GYM_A, GYM_B]],
  );
  const { deleteGuardianAccount } = await import('./dataDeletion');
  const all = Promise.all(many.map((id) => deleteGuardianAccount(adminOf(GYM_A), id, 'asked')));
  let timer: NodeJS.Timeout;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('still waiting'), 30_000); });
  expect(await Promise.race([all.then((done) => done.length), late])).toBe(14);
  clearTimeout(timer!);
  expect(await closedLogins(GYM_A)).toHaveLength(14);
});

test('a guardian here who coaches in the other gym goes on coaching there', async () => {
  await db.query(`update pilot.organization_memberships set role = 'coach' where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await db.query(`delete from pilot.parents where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await deleteFrom(GYM_A);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, role: 'coach', active_flag: true, deleted: false });
});

test('what a guardian reported here still reads as a guardian\'s after they are only a coach elsewhere', async () => {
  const { listBarrierReports, listParentMessages } = await import('./intake');
  await db.query('delete from pilot.coach_observations');
  // The older of each was written before the role was recorded.
  for (const [type, role] of [['transportation_barrier', null], ['parent_message', null], ['transportation_barrier', 'parent'], ['parent_message', 'parent']]) {
    await db.query(
      `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, author_role, note_type, note_text, created_at)
       values ($1, gen_random_uuid(), $2, $3, $4, $5, 'no lift', now() - case when $4::text is null then interval '1 day' else interval '0' end)`,
      [GYM_A, ONLY_CHILD, PARENT, role, type],
    );
  }
  await db.query(`update pilot.organization_memberships set role = 'coach' where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await deleteFrom(GYM_A);
  expect((await listBarrierReports(GYM_A, [ONLY_CHILD], 10)).reports.map(({ reporter_role }) => reporter_role).sort()).toEqual(['parent', 'unknown']);
  expect((await listParentMessages(GYM_A, [ONLY_CHILD])).map(({ sender_role }) => sender_role).sort()).toEqual(['parent', 'unknown']);
});

test('a session signed in by email link does not open the other gym as its administrator', async () => {
  await db.query(`update pilot.organization_memberships set role = 'organization_admin' where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await db.query(`update pilot.session_tokens set sign_in_method = 'magic_link' where account_id = $1`, [PARENT]);
  expect(await opens(GYM_B)).toBe('401');
  await deleteFrom(GYM_A);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, role: 'organization_admin' });
  expect(await opens(GYM_B)).toBe('401');
});

test('someone the other gym switched off as a coach is still that gym\'s to switch on again', async () => {
  await db.query(`update pilot.organization_memberships set role = 'coach', active_flag = false where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await db.query(`delete from pilot.parents where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await deleteFrom(GYM_A);
  // Still switched off there, too.
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, role: 'coach', deleted: false, active_flag: false });
  expect(await closedLogins(GYM_A)).toHaveLength(1);
});

test('until one login can switch gyms, a guardian of one gym is not made staff of another', async () => {
  const { upsertOrganizationMembership } = await import('./auth');
  await db.query('delete from pilot.organization_memberships where organization_id = $1 and account_id = $2', [GYM_B, PARENT]);
  await db.query('update pilot.parents set account_id = null where organization_id = $1 and account_id = $2', [GYM_B, PARENT]);
  await expect(upsertOrganizationMembership(PARENT, GYM_B, 'coach', true)).rejects.toMatchObject({ status: 409, code: 'GUARDIAN_IN_ANOTHER_GYM' });
  await expect(upsertOrganizationMembership(PARENT, GYM_B, 'coach', false)).rejects.toMatchObject({ code: 'GUARDIAN_IN_ANOTHER_GYM' });
  // With the record alone, or the membership alone, too.
  await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1', [PARENT]);
  await expect(upsertOrganizationMembership(PARENT, GYM_B, 'coach', true)).rejects.toMatchObject({ code: 'GUARDIAN_IN_ANOTHER_GYM' });
  await db.query('update pilot.organization_memberships set active_flag = true where account_id = $1', [PARENT]);
  await db.query('update pilot.parents set account_id = null where account_id = $1', [PARENT]);
  await expect(upsertOrganizationMembership(PARENT, GYM_B, 'coach', true)).rejects.toMatchObject({ code: 'GUARDIAN_IN_ANOTHER_GYM' });
  expect(await opens(GYM_A)).toBe('200');
  // In their own gym as before, guardian record and all.
  await db.query('update pilot.parents set account_id = $1 where organization_id = $2 and parent_id = $1', [PARENT, GYM_A]);
  await upsertOrganizationMembership(PARENT, GYM_A, 'coach', true);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_A, role: 'coach' });
});

test('someone already a guardian in one gym and staff in the other can have that role changed, and be switched off', async () => {
  const { upsertOrganizationMembership } = await import('./auth');
  await db.query(`update pilot.organization_memberships set role = 'coach' where organization_id = $1 and account_id = $2`, [GYM_B, PARENT]);
  await upsertOrganizationMembership(PARENT, GYM_B, 'volunteer', true);
  await upsertOrganizationMembership(PARENT, GYM_B, 'volunteer', false);
  expect(await opens(GYM_B)).toBe('401');
  // Switched off and already moved here, their role can still be lowered.
  await upsertOrganizationMembership(PARENT, GYM_B, 'staff', false);
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_B, role: 'staff', active_flag: false });
});

test('someone who is staff in another gym is not made a guardian in this one', async () => {
  const { createOrUpdateMicrosoftStaffAccount } = await import('./staffProvisioning');
  // As the platform owner's route leaves a coach added to a second gym: home here, active in both.
  await db.query(`update pilot.accounts set role = 'coach' where account_id = $1`, [PARENT]);
  await db.query(`update pilot.organization_memberships set role = 'coach' where account_id = $1`, [PARENT]);
  await db.query('update pilot.parents set account_id = null where account_id = $1', [PARENT]);
  const invite = () => createOrUpdateMicrosoftStaffAccount({
    loginEmail: `${PARENT}@example.org`, role: 'parent', organizationId: GYM_A, guardian: { athleteId: ONLY_CHILD, fullName: 'Pat Example', relationshipToAthlete: 'mother' },
  });
  await expect(invite()).rejects.toMatchObject({ name: 'LoginHeldElsewhereError', reason: 'other_organization' });
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_A, role: 'coach' });
  // Switched off there, they are still that gym's to switch on again.
  await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2', [PARENT, GYM_B]);
  await expect(invite()).rejects.toMatchObject({ name: 'LoginHeldElsewhereError', reason: 'other_organization' });
  // In no other gym, as before.
  await db.query('delete from pilot.organization_memberships where account_id = $1 and organization_id = $2', [PARENT, GYM_B]);
  await invite();
  expect(await login(PARENT)).toMatchObject({ organization_id: GYM_A, role: 'parent' });
});

test('an intake save on the child at the same moment is not aborted', async () => {
  await oneChildEach();
  const intake = new Client({ connectionString: process.env.AZURE_POSTGRES_CONNECTION_STRING });
  await intake.connect();
  try {
    await intake.query('begin');
    await intake.query('update pilot.athletes set updated_at = now() where organization_id = $1 and athlete_id = $2', [GYM_A, ONLY_CHILD]);
    const deletion = deleteFrom(GYM_A);
    // Until the deletion waits on the child's row.
    for (let i = 0; i < 100 && !(await db.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock'`)).rowCount; i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
    await intake.query('update pilot.parents set updated_at = now() where organization_id = $1 and parent_id = $2', [GYM_A, PARENT]);
    await intake.query('commit');
    expect((await deletion).deletedRecordsCounts.athletes).toBe(1);
  } finally {
    await intake.end();
  }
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
  // And the old login can still be deleted here, as one switched off for good can.
  await deleteFrom(GYM_A);
  expect(await closedLogins(GYM_A)).toMatchObject([{ deleted: true }]);
  expect(await opens(GYM_B)).toBe('200');
});

test('a login this gym is home to, whose home role is not a parent\'s, is not deleted as a guardian', async () => {
  // As before one login could be in two gyms: its children would stay enrolled with no guardian.
  await db.query(`update pilot.accounts set role = 'coach' where account_id = $1`, [PARENT]);
  await expect(deleteFrom(GYM_A)).rejects.toThrow('Not found');
  expect(await login(PARENT)).toMatchObject({ role: 'coach', deleted: false });
});

test('the purge clears the email they signed in with from this gym\'s notes, and an ordinary guardian\'s only as before', async () => {
  const note = async () => (await db.query<{ summary: string }>(`select summary from pilot.shadow_human_review_queue where organization_id = $1 and category = 'noted'`, [GYM_A])).rows[0].summary;
  // 'both due': the other gym let go too, and the purge finds both in one run.
  for (const [ordinary, after] of [[false, 'gone'], ['both due', 'gone'], [true, 'kept']] as const) {
    await reset();
    await db.query('delete from pilot.shadow_human_review_queue');
    await db.query(
      `insert into pilot.shadow_human_review_queue (review_id, organization_id, account_id, category, severity, summary)
       values (gen_random_uuid(), $1, 'admin-a', 'noted', 'high', 'Told zebulon about it')`, [GYM_A],
    );
    // Ordinary: the login is gym A's alone and holds no email, only the record does. Else the login's email, which the record lacks.
    await db.query('update pilot.accounts set login_email = $2 where account_id = $1', [PARENT, ordinary === true ? null : 'zebulon@example.org']);
    await db.query('update pilot.parents set email = $2 where account_id = $1', [PARENT, ordinary === true ? 'zebulon@example.org' : null]);
    if (ordinary === true) {
      await db.query('delete from pilot.organization_memberships where organization_id = $1 and account_id = $2', [GYM_B, PARENT]);
      await db.query('update pilot.parents set account_id = null where organization_id = $1 and account_id = $2', [GYM_B, PARENT]);
    }
    await deleteFrom(GYM_A);
    if (ordinary === 'both due') await deleteFrom(GYM_B);
    await db.query(`update pilot.accounts set deleted_at = now() - interval '3 years' where deleted_at is not null`);
    await db.query(`update pilot.athletes set deleted_at = null`);
    await purge();
    expect([ordinary, (await note()).includes('zebulon')]).toEqual([ordinary, after === 'kept']);
  }
});

test('a login waits for its closed side: if that was not purged, the email to clear there is kept', async () => {
  await deleteFrom(GYM_A);
  await deleteFrom(GYM_B);
  await db.query(`update pilot.accounts set deleted_at = now() - interval '3 years' where deleted_at is not null`);
  await db.query(`update pilot.athletes set deleted_at = null`);
  await db.query(`create function pilot.refuse_closed() returns trigger language plpgsql as $$ begin raise exception 'refused' using constraint = 'test_refusal'; end $$`);
  await db.query(`create trigger refuse_closed before delete on pilot.accounts for each row when (old.account_id like 'closed-%') execute function pilot.refuse_closed()`);
  try {
    await purge();
    expect(await login(PARENT)).toMatchObject({ deleted: true });
  } finally {
    await db.query('drop function pilot.refuse_closed() cascade');
  }
  await purge();
  expect(await login(PARENT)).toBeUndefined();
  expect(await closedLogins(GYM_A)).toEqual([]);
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

test('the list of what cannot be cleared for one gym is what the database says', async () => {
  const links = (await db.query<{ table: string; column: string; rule: string }>(
    `select r.relname as table, a.attname as column, c.confdeltype as rule from pg_constraint c
       join pg_class r on r.oid = c.conrelid
       join lateral unnest(c.conkey, c.confkey) k(here, there) on true
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.here
       join pg_attribute f on f.attrelid = c.confrelid and f.attnum = k.there and f.attname = 'account_id'
      where c.contype = 'f' and c.confrelid = 'pilot.accounts'::regclass and c.confdeltype in ('n', 'c')`,
  )).rows;
  const untried: string[] = [];
  const refusals: string[] = [];
  for (const { table, column, rule } of links) {
    const row = (await db.query(`select "${column}" as who, organization_id as gym from kept."${table}" where "${column}" is not null limit 1`)).rows[0];
    if (!row) { untried.push(`${table}.${column}`); continue; }
    await reset(true);
    await db.query('begin');
    try {
      await db.query(rule === 'n' ? `update pilot."${table}" set "${column}" = null where organization_id = $1 and "${column}" = $2` : `delete from pilot."${table}" where organization_id = $1 and "${column}" = $2`, [row.gym, row.who]);
    } catch {
      refusals.push(`${table}.${column}`);
    }
    await db.query('rollback');
  }
  expect(untried).toEqual([]);
  expect(refusals.sort()).toEqual(refused().map(({ table, column }) => `${table}.${column}`).sort());
});
