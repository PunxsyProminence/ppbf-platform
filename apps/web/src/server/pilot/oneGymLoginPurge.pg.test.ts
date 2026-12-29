// Real PostgreSQL proof for pilot_slice_postgres_one_gym_login_purge_migration.sql and its runner
// (docs/current/GYM2_PLAN.md 1c): while pilot.one_gym_login_purge names a gym and a login, that
// login's name comes off what it wrote in that gym, and its read marks there go, exactly as an
// ordinary purge leaves them. Without the setting, or with it naming another login or another gym,
// or with any other column moving, the four guards refuse as they did. The rest of each guard is
// word for word the one before it.
//
// Every row exists twice, once per gym, under the same ids, so nothing passes only because the ids
// differ. Test data only, on the disposable local Postgres the other suites use. It NEVER connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { openFullSchemaDatabase, WEB_DIR } from '../../testing/referenceContentFixture';

jest.setTimeout(240_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-one-gym-login-purge-pg-test-${process.pid}-${Date.now()}`);
const INFRA_DIR = path.resolve(WEB_DIR, '../../infra/azure');
const SETTING = 'pilot.one_gym_login_purge';
const SLUG = 'one_gym_login_purge';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM = 'gym-ogl';
const OTHER_GYM = 'gym-ogl-2';
const LOGIN = 'acct-ogl-guardian';
const OTHER_LOGIN = 'acct-ogl-guardian-2';
const COACH = 'acct-ogl-coach';
const CHILD = 'ath-ogl';
const NOTE = 'aaaaaaaa-0000-4000-8000-000000000001';
const id = (kind: number, n: number) => `aaaaaaaa-0000-4000-8000-0000000${kind}000${n}`;
const thread = (n: number) => id(1, n);
const reply = (n: number) => id(2, n);
const goal = (n: number) => id(3, n);

let port: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
const migrationSql = (slug: string) => fs.readFileSync(path.join(INFRA_DIR, `pilot_slice_postgres_${slug}_migration.sql`), 'utf8');

async function startServer(): Promise<void> {
  port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  serverProcess = spawn(process.execPath, [path.join(WEB_DIR, 'scripts/test-embedded-pg-server.mjs'), DATA_DIR, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderr = '';
  serverProcess.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: serverProcess.stdout });
    const timer = setTimeout(() => reject(new Error(`Embedded Postgres was not ready in time:\n${stderr}`)), 120_000);
    lines.on('line', (line) => {
      if (!line.includes('EMBEDDED_PG_READY')) return;
      clearTimeout(timer);
      lines.close();
      resolve();
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Embedded Postgres exited early (code ${code}):\n${stderr}`));
    });
  });
}

/** Both guardians' rows in both gyms, each written as the app writes it, through the guards' own INSERT rules. */
async function seed(): Promise<void> {
  for (const gym of [GYM, OTHER_GYM]) {
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [gym]);
  }
  for (const [account, role] of [[LOGIN, 'parent'], [OTHER_LOGIN, 'parent'], [COACH, 'coach']]) {
    // The login's home is the other gym: it lives on there.
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'ppbf_local')`, [account, role, OTHER_GYM],
    );
    for (const gym of [GYM, OTHER_GYM]) {
      await db.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)
         on conflict (account_id, organization_id) do nothing`, [account, gym, role],
      );
    }
  }
  for (const gym of [GYM, OTHER_GYM]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Child', '2013-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`, [gym, CHILD, COACH],
    );
    await db.query(
      `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text)
       values ($1, $2, $3, $4, 'parent_message', 'Bring gloves Thursday.')`, [gym, NOTE, CHILD, COACH],
    );
    for (const [n, login] of [[1, LOGIN], [2, OTHER_LOGIN]] as const) {
      await db.query('insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, $2)', [gym, `parent-${n}`, login]);
      await db.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, $2, $3, 'guardian')`,
        [gym, `parent-${n}`, CHILD],
      );
      await db.query(
        `insert into pilot.family_message_reads (organization_id, note_id, athlete_id, reader_account_id, reader_role) values ($1, $2, $3, $4, 'parent')`,
        [gym, NOTE, CHILD, login],
      );
      for (const [post, author, role] of [[thread(n), login, 'parent'], [reply(n), COACH, 'coach']]) {
        await db.query(
          `insert into pilot.family_thread_posts (organization_id, post_id, thread_id, athlete_id, author_account_id, author_role, post_text)
           values ($1, $2, $3, $4, $5, $6, 'What time is class?')`, [gym, post, thread(n), CHILD, author, role],
        );
      }
      for (const [post, reader, role] of [[reply(n), login, 'parent'], [thread(n), COACH, 'coach']]) {
        await db.query(
          'insert into pilot.family_thread_reads (organization_id, post_id, reader_account_id, reader_role) values ($1, $2, $3, $4)',
          [gym, post, reader, role],
        );
      }
    }
    // 1: written, edited and retired by the login. 2: written by it, edited by the coach.
    // 3: the other guardian's. 4: written and edited by the coach. 5: written and edited by the login, still live.
    for (const [n, author, role] of [[1, LOGIN, 'parent'], [2, LOGIN, 'parent'], [3, OTHER_LOGIN, 'parent'], [4, COACH, 'coach'], [5, LOGIN, 'parent']] as const) {
      await db.query(
        `insert into pilot.family_goals (organization_id, goal_id, athlete_id, title, support_action, created_by_account_id, created_by_role)
         values ($1, $2, $3, 'Twice a week', 'Drive Tuesday', $4, $5)`, [gym, goal(n), CHILD, author, role],
      );
      const [editor, editorRole] = n === 2 ? [COACH, 'coach'] : [author, role];
      await db.query(
        `update pilot.family_goals set title = 'Three a week', updated_by_account_id = $3, updated_by_role = $4,
                retired_at = case when $5 then now() end
          where organization_id = $1 and goal_id = $2`, [gym, goal(n), editor, editorRole, n === 1],
      );
    }
  }
}

beforeAll(async () => {
  await startServer();
  db = await openFullSchemaDatabase(Client, connectionStringFor, 'ppbf_test_one_gym_login_purge');
  await seed();
});
afterAll(async () => {
  await db?.end().catch(() => {});
  if (!serverProcess) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    serverProcess.once('exit', () => { clearTimeout(timer); resolve(); });
    serverProcess.kill('SIGTERM');
  });
});

// Each test runs in a transaction that is rolled back, so each starts from the same rows.
beforeEach(() => db.query('begin'));
afterEach(() => db.query('rollback'));

/** Names one gym and one login for this transaction, the way the purge will. */
const nameSide = (gym: string, login: string) =>
  db.query(`select set_config('${SETTING}', jsonb_build_array($1::text, $2::text)::text, true)`, [gym, login]);
const nameRaw = (value: string) => db.query(`select set_config('${SETTING}', $1, true)`, [value]);

const KEYS: Record<string, string> = {
  family_message_reads: 'note_id, reader_account_id',
  family_thread_posts: 'post_id',
  family_thread_reads: 'post_id, reader_account_id',
  family_goals: 'goal_id',
};
type Row = Record<string, unknown>;
async function rows(gym: string): Promise<Record<string, Row[]>> {
  const found: Record<string, Row[]> = {};
  for (const [table, key] of Object.entries(KEYS)) {
    found[table] = (await db.query<{ r: Row }>(
      `select to_jsonb(t) as r from pilot.${table} t where organization_id = $1 order by ${key}`, [gym],
    )).rows.map(({ r }) => r);
  }
  return found;
}

/** The five changes the purge needs, as it will send them, with the refusal each guard gives. */
const CLEARINGS: Array<[string, string, string]> = [
  ['message read marks', 'delete from pilot.family_message_reads where organization_id = $1 and reader_account_id = $2',
    'pilot_family_message_reads_no_delete'],
  ['thread read marks', 'delete from pilot.family_thread_reads where organization_id = $1 and reader_account_id = $2',
    'pilot_family_thread_reads_no_delete'],
  ['thread posts', 'update pilot.family_thread_posts set author_account_id = null where organization_id = $1 and author_account_id = $2',
    'pilot_family_thread_posts_append_only'],
  ['goals written', 'update pilot.family_goals set created_by_account_id = null where organization_id = $1 and created_by_account_id = $2',
    'pilot_family_goals_fixed_writer'],
  // The live one only: a retired goal is refused by another name, and which comes first is not fixed.
  ['goals edited',
    'update pilot.family_goals set updated_by_account_id = null where organization_id = $1 and updated_by_account_id = $2 and retired_at is null',
    'pilot_family_goals_editor_named'],
];

/** The constraint a refused statement names; the transaction goes on. */
async function refusal(sql: string, values: unknown[]): Promise<string | undefined> {
  await db.query('savepoint refused');
  try {
    const { rowCount } = await db.query(sql, values);
    return `not refused, ${rowCount} rows`;
  } catch (error) {
    return (error as { constraint?: string; message: string }).constraint ?? (error as Error).message;
  } finally {
    await db.query('rollback to savepoint refused');
  }
}

describe("with the gym and login named, that login's side of that gym clears", () => {
  test('exactly as deleting the login leaves that gym, and nothing in the other gym moves', async () => {
    const before = [await rows(GYM), await rows(OTHER_GYM)];

    await db.query('savepoint ordinary');
    await db.query('update pilot.parents set account_id = null where account_id = $1', [LOGIN]);
    await db.query('delete from pilot.accounts where account_id = $1', [LOGIN]);
    const ordinary = await rows(GYM);
    await db.query('rollback to savepoint ordinary');
    expect(ordinary).not.toEqual(before[0]);

    await nameSide(GYM, LOGIN);
    const counts = [];
    for (const [, sql] of CLEARINGS) counts.push((await db.query(sql.replace(' and retired_at is null', ''), [GYM, LOGIN])).rowCount);
    expect(counts).toEqual([1, 1, 1, 3, 2]);
    expect(await rows(GYM)).toEqual(ordinary);
    expect(JSON.stringify(await rows(GYM))).not.toContain(`"${LOGIN}"`);
    expect(await rows(OTHER_GYM)).toEqual(before[1]);

    // A second run finds nothing left to do.
    for (const [, sql] of CLEARINGS) expect((await db.query(sql, [GYM, LOGIN])).rowCount).toBe(0);
  });

  test('both writer columns of one goal clear in one statement', async () => {
    await nameSide(GYM, LOGIN);
    const [before] = (await rows(GYM)).family_goals;
    await db.query(
      'update pilot.family_goals set created_by_account_id = null, updated_by_account_id = null where organization_id = $1 and goal_id = $2',
      [GYM, goal(1)],
    );
    expect((await rows(GYM)).family_goals[0]).toEqual({ ...before, created_by_account_id: null, updated_by_account_id: null });
  });
});

describe('everything else is refused as before', () => {
  test.each(CLEARINGS)('%s: with nothing named, or anything but this gym and this login', async (_what, sql, constraint) => {
    expect(await refusal(sql, [GYM, LOGIN])).toBe(constraint);
    for (const [gym, login] of [[OTHER_GYM, LOGIN], [GYM, OTHER_LOGIN], [LOGIN, GYM], [GYM, '%'], [GYM, '']]) {
      await nameSide(gym, login);
      expect([gym, login, await refusal(sql, [GYM, LOGIN])]).toEqual([gym, login, constraint]);
    }
    for (const value of ['', 'on', LOGIN, GYM, `${GYM},${LOGIN}`, `["${GYM}"]`, `["${GYM}", null]`, `[null, "${LOGIN}"]`, `["${GYM}", "${LOGIN}", 1]`, '[', 'null']) {
      await nameRaw(value);
      expect([value, await refusal(sql, [GYM, LOGIN])]).toEqual([value, constraint]);
    }
    // One statement that reaches past the named side takes nothing.
    await nameSide(GYM, LOGIN);
    expect(await refusal(sql.replace('organization_id = $1', '$1::text is not null'), [GYM, LOGIN])).toBe(constraint);
  });

  test("read marks: another reader's, a mark handed over, and a changed time", async () => {
    await nameSide(GYM, LOGIN);
    for (const table of ['family_message_reads', 'family_thread_reads']) {
      expect(await refusal(`delete from pilot.${table} where organization_id = $1`, [GYM])).toBe(`pilot_${table}_no_delete`);
      for (const change of [`reader_account_id = '${OTHER_LOGIN}'`, 'first_read_at = now()']) {
        expect(await refusal(`update pilot.${table} set ${change} where organization_id = $1 and reader_account_id = $2`, [GYM, LOGIN]))
          .toBe(`pilot_${table}_first_read_kept`);
      }
    }
  });

  test("posts: another author's, a new author, a second column moving with it, and a deletion", async () => {
    await nameSide(GYM, LOGIN);
    const update = (set: string, post: string) =>
      refusal(`update pilot.family_thread_posts set ${set} where organization_id = $1 and post_id = $2`, [GYM, post]);
    for (const post of [thread(2), reply(1)]) {
      expect(await update('author_account_id = null', post)).toBe('pilot_family_thread_posts_append_only');
    }
    for (const change of [
      `author_account_id = '${OTHER_LOGIN}'`, `post_text = 'Changed.'`,
      `author_account_id = null, post_text = 'Changed.'`, `author_account_id = null, author_role = 'coach'`,
      'author_account_id = null, created_at = now()', `author_account_id = null, organization_id = '${OTHER_GYM}'`,
      'author_account_id = null, post_id = gen_random_uuid()',
    ]) {
      expect([change, await update(change, thread(1))]).toEqual([change, 'pilot_family_thread_posts_append_only']);
    }
    expect(await refusal('delete from pilot.family_thread_posts where organization_id = $1 and post_id = $2', [GYM, reply(1)]))
      .toBe('pilot_family_thread_posts_no_delete');
    // A post whose author has gone is not handed to anyone.
    await db.query('update pilot.family_thread_posts set author_account_id = null where organization_id = $1 and post_id = $2', [GYM, thread(1)]);
    expect(await update(`author_account_id = '${LOGIN}'`, thread(1))).toBe('pilot_family_thread_posts_append_only');
  });

  test("goals: another writer's or editor's, a new writer, a second column moving with it, and a deletion", async () => {
    await nameSide(GYM, LOGIN);
    const update = (set: string, n: number) =>
      refusal(`update pilot.family_goals set ${set} where organization_id = $1 and goal_id = $2`, [GYM, goal(n)]);
    for (const [n, change, constraint] of [
      [2, 'updated_by_account_id = null', 'pilot_family_goals_editor_named'],
      [2, 'created_by_account_id = null, updated_by_account_id = null', 'pilot_family_goals_fixed_writer'],
      [3, 'created_by_account_id = null', 'pilot_family_goals_fixed_writer'],
      [3, 'updated_by_account_id = null', 'pilot_family_goals_editor_named'],
      [4, 'created_by_account_id = null, updated_by_account_id = null', 'pilot_family_goals_fixed_writer'],
      [5, `updated_by_account_id = null, title = 'Changed'`, 'pilot_family_goals_editor_named'],
      [2, `created_by_account_id = '${OTHER_LOGIN}'`, 'pilot_family_goals_fixed_writer'],
      [2, `created_by_account_id = null, title = 'Changed'`, 'pilot_family_goals_fixed_writer'],
      [2, `created_by_account_id = null, created_by_role = 'coach'`, 'pilot_family_goals_fixed_writer'],
      [2, `created_by_account_id = null, updated_at = now() + interval '1 day'`, 'pilot_family_goals_fixed_writer'],
      [2, `created_by_account_id = null, updated_by_account_id = '${OTHER_LOGIN}'`, 'pilot_family_goals_fixed_writer'],
      [1, 'created_by_account_id = null, retired_at = null', 'pilot_family_goals_fixed_writer'],
      [1, `updated_by_account_id = null, title = 'Changed'`, 'pilot_family_goals_retired_kept'],
      [1, `updated_by_account_id = '${OTHER_LOGIN}'`, 'pilot_family_goals_retired_kept'],
    ] as const) {
      expect([n, change, await update(change, n)]).toEqual([n, change, constraint]);
    }
    expect(await refusal('delete from pilot.family_goals where organization_id = $1 and goal_id = $2', [GYM, goal(2)]))
      .toBe('pilot_family_goals_no_delete');
  });

  test('an ordinary edit with the side named still follows the ordinary rules', async () => {
    await nameSide(GYM, LOGIN);
    expect(await refusal(
      `insert into pilot.family_thread_posts (organization_id, post_id, thread_id, athlete_id, author_role, post_text)
       values ($1, gen_random_uuid(), $2, $3, 'parent', 'No author')`, [GYM, thread(1), CHILD],
    )).toBe('pilot_family_thread_posts_author_required');
    const edited = await db.query<{ bumped: boolean }>(
      `update pilot.family_goals set title = 'Four a week', updated_by_account_id = $3, updated_by_role = 'parent'
        where organization_id = $1 and goal_id = $2 returning updated_at = now() as bumped`, [GYM, goal(2), LOGIN],
    );
    expect(edited.rows).toEqual([{ bumped: true }]);
  });
});

/** The guarded tables that name an account and pass only a foreign key's own action. */
const GUARDIAN_CAN_WRITE = ['family_goals', 'family_message_reads', 'family_message_replies', 'family_thread_posts', 'family_thread_reads'];
// Rows here come only from staff: each route takes staff roles only, and each guard or role check refuses a parent.
const STAFF_ONLY = [
  'behaviour_keys', 'behaviour_observations', 'behaviour_observations_drafts', 'behaviour_observations_windows', 'confidence_entries',
  'drill_easier_links', 'family_reply_reads', 'family_support_records', 'frustration_responses', 'goal_links', 'independent_executions',
  'learning_policies', 'parent_resources', 'reset_entries', 'session_run_objective_outcomes', 'skill_rating_pair_reviews',
];

test('every such table is on one of the two lists, so a new one is looked at', async () => {
  const found = await db.query<{ table: string }>(
    `select distinct c.relname as table from pg_trigger t
       join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
      where not t.tgisinternal and c.relnamespace = 'pilot'::regnamespace and position('pg_trigger_depth()' in p.prosrc) > 0
        and exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'f' and k.confrelid = 'pilot.accounts'::regclass)
      order by 1`,
  );
  expect(found.rows.map((row) => row.table)).toEqual([...GUARDIAN_CAN_WRITE, ...STAFF_ONLY].sort());
});

test('nothing but this runner and the purge names the setting', () => {
  const named: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && fs.readFileSync(file, 'utf8').includes(SLUG)) {
        named.push(path.relative(WEB_DIR, file));
      }
    }
  };
  for (const dir of ['app', 'src', 'scripts']) walk(path.join(WEB_DIR, dir));
  const allowed = ['scripts/pilot-apply-one-gym-login-purge-migration.mjs', 'scripts/pilot-cleanup-deleted-data.mjs'];
  expect(named.filter((file) => !allowed.includes(file))).toEqual([]);
  expect(named).toContain(allowed[0]);
});

test('each guard is the latest one before it, with only the admission added', async () => {
  const order = await nativeDynamicImport(pathToFileURL(path.join(WEB_DIR, 'scripts/migration-apply-order.mjs')).href);
  const files = (order.migrationApplyOrder as () => string[])();
  const mine = files.findIndex((file) => file.endsWith(`_${SLUG}_migration.sql`));
  expect(mine).toBeGreaterThan(0);
  const bodyIn = (file: string, guard: string) =>
    new RegExp(`create or replace function pilot\\.${guard}\\(\\)[\\s\\S]*?\\n\\$${guard}\\$;`).exec(fs.readFileSync(file, 'utf8'))?.[0];
  for (const table of Object.keys(KEYS)) {
    const guard = `${table}_guard`;
    const before = files.slice(0, mine).map((file) => bodyIn(file, guard)).filter(Boolean).pop() as string;
    const after = (bodyIn(files[mine], guard) as string).split('\n');
    let at = 0;
    const changed = before.split('\n').filter((line) => {
      const next = after.indexOf(line, at);
      if (next >= 0) at = next + 1;
      return next < 0;
    });
    expect([table, changed]).toEqual([table, table.endsWith('_reads') ? ['    if pg_trigger_depth() = 1 then'] : []]);
  }
});

describe('the runner', () => {
  test('applying it again is harmless, and an older guard put back is named', async () => {
    await db.query('rollback');
    const runner = await nativeDynamicImport(pathToFileURL(path.join(WEB_DIR, 'scripts/pilot-apply-one-gym-login-purge-migration.mjs')).href);
    const apply = runner.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>;
    const guards = async () => (await db.query(
      `select proname, prosrc from pg_proc where pronamespace = 'pilot'::regnamespace and proname like 'family%guard' order by 1`,
    )).rows;
    const before = [await guards(), await rows(GYM), await rows(OTHER_GYM)];
    await apply(db, migrationSql(SLUG));
    await apply(db, migrationSql(SLUG));
    expect([await guards(), await rows(GYM), await rows(OTHER_GYM)]).toEqual(before);

    await expect(apply(db, migrationSql('family_threads'))).rejects.toThrow(
      'ONE_GYM_LOGIN_PURGE_NOT_READY: family_thread_posts_guard_ready, family_thread_reads_guard_ready',
    );
    await expect(apply(db, `${migrationSql('family_goals')}\n${migrationSql('family_message_reads')}`)).rejects.toThrow(
      'ONE_GYM_LOGIN_PURGE_NOT_READY: family_message_reads_guard_ready, family_goals_guard_ready',
    );
    await expect(apply(db, 'drop trigger trg_family_goals_guard on pilot.family_goals')).rejects.toThrow(
      'ONE_GYM_LOGIN_PURGE_NOT_READY: family_goals_trigger_ready',
    );
    // Each refusal rolled back.
    expect(await guards()).toEqual(before[0]);
    await db.query('begin');
  });
});
