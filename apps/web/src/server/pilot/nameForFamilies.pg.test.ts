// Real PostgreSQL test for the name other families see (WORK ITEM FAMILY-NAME-1
// PR b): pilot_slice_postgres_name_for_families_migration.sql, its runner, and
// the real routes that confirm it, correct the recorded name and read pairings.
//
// WHAT IT PROVES: an unconfirmed athlete has no name for other families; a
// confirmed one is sent exactly as confirmed; any write that changes the
// recorded name clears it; another gym's staff, athletes and parents cannot set
// it; and a family's answer never holds the other child's recorded name.
//
// The routes and db.ts are real; only the signed-in principal is stood in.
// Disposable, local-only embedded Postgres. It NEVER connects to production or
// staging. Made-up names only.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

jest.setTimeout(240_000);

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here; built through Function it stays a real import. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { requirePrincipal } from './http';

const ORG = 'org-nff';
const OTHER_ORG = 'org-nff-other';
const OWN = 'ath-nff-own';
const PARTNER = 'ath-nff-partner';
const RECORDED = 'Rowan Sampleton';

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-name-for-families-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-name-for-families-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_name_for_families';

type Handler = (request: NextRequest) => Promise<Response>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let confirmPOST: Handler;
let updatePOST: Handler;
let pairingsGET: Handler;
let applyRunner: (client: Client, sql: string) => Promise<void>;
let migrationSql: string;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 240_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as typeof applyRunner;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_name_for_families_migration.sql'), 'utf8');

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    for (const role of ['organization_admin', 'coach', 'parent']) {
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag) values ($1, $2, $3, 'microsoft', true)`,
        [`${org}-${role}`, role, org]);
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
        [`${org}-${role}`, org, role]);
    }
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  ({ POST: confirmPOST } = await import('../../../app/api/pilot/athletes/name-for-families/route'));
  ({ POST: updatePOST } = await import('../../../app/api/pilot/athletes/update/route'));
  ({ GET: pairingsGET } = await import('../../../app/api/pilot/achievements/mentorships/route'));
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();
  await client?.end();
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

function as(role: string, organizationId = ORG) {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: `${organizationId}-${role}`, role, organizationId, athleteId: role === 'athlete' ? OWN : null,
    sessionToken: 't', authProvider: 'microsoft',
  });
}

const post = (body: unknown) => new NextRequest('http://localhost/x', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const confirm = (name: string, shown: string | null = null) =>
  confirmPOST(post({ athlete_id: PARTNER, name, recorded_name: RECORDED, shown_name: shown }));

const FORM = {
  full_name: RECORDED, dob: '2012-04-07', weight_class: '106', gym_status: 'training',
  emergency_contact: 'contact 555-0100', active_flag: true, coach_id: `${ORG}-coach`,
};
const correct = (changes: Partial<typeof FORM>) =>
  updatePOST(post({ athlete_id: PARTNER, ...FORM, ...changes, opened: FORM }));

async function stored(org = ORG) {
  return (await client.query(
    `select name_for_families as name, name_for_families_confirmed_by as by, name_for_families_confirmed_at as at
       from pilot.athletes where organization_id = $1 and athlete_id = $2`, [org, PARTNER])).rows[0];
}
const NONE = { name: null, by: null, at: null };

/** The whole answer a family member gets for their own child, and the partner's name in it. */
async function familySees(role: 'parent' | 'athlete'): Promise<{ text: string; names: Array<string | null> }> {
  as(role);
  const response = await pairingsGET(new NextRequest(`http://localhost/x?athlete_id=${OWN}`));
  expect(response.status).toBe(200);
  const text = await response.text();
  const items = JSON.parse(text).items as Array<{ mentorship_id: string; mentor_name: string | null; mentee_name: string | null }>;
  expect(items).toHaveLength(2);
  const by = (id: string) => items.find((item) => item.mentorship_id === id)!;
  return { text, names: [by('m-up').mentor_name, by('m-down').mentee_name] };
}

beforeEach(async () => {
  await client.query('delete from pilot.audit_events');
  await client.query('delete from pilot.athletes');
  await client.query('delete from pilot.parents');
  for (const [org, athlete, name] of [[ORG, OWN, 'Own Childexample'], [ORG, PARTNER, RECORDED], [OTHER_ORG, PARTNER, RECORDED]]) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, emergency_contact_note, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7, true, $8, now(), now())`,
      [org, athlete, name, FORM.dob, FORM.weight_class, FORM.gym_status, FORM.emergency_contact, `${org}-coach`]);
  }
  await client.query(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-nff', $2, 'Made Up')`, [ORG, `${ORG}-parent`]);
  await client.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-nff', $2, 'mother')`, [ORG, OWN]);
  for (const [id, mentor, mentee] of [['m-up', PARTNER, OWN], ['m-down', OWN, PARTNER]]) {
    await client.query(
      `insert into pilot.mentorships (organization_id, mentorship_id, mentor_athlete_id, mentee_athlete_id, note) values ($1, $2, $3, $4, 'coach words')`,
      [ORG, id, mentor, mentee]);
  }
});

describe('what a family is sent', () => {
  test.each(['parent', 'athlete'] as const)('as %s: no name until confirmed, then exactly the confirmed text, never the recorded name', async (role) => {
    expect(await stored()).toEqual(NONE);
    const before = await familySees(role);
    expect(before.names).toEqual([null, null]);
    expect(before.text).not.toMatch(/rowan|sampleton/i);

    as('organization_admin');
    expect((await confirm('  Ro-Ro S. ')).status).toBe(200);

    const after = await familySees(role);
    expect(after.names).toEqual(['Ro-Ro S.', 'Ro-Ro S.']);
    expect(after.text).not.toMatch(/rowan|sampleton|coach words/i);
    expect(after.text).not.toContain(PARTNER);
  });

  test('staff keep the whole rows, with recorded names and no new field', async () => {
    as('coach');
    await confirm('Rowan S.');
    const { items } = await (await pairingsGET(new NextRequest(`http://localhost/x?athlete_id=${OWN}`))).json();
    expect(items.map((item: { mentor_name: string }) => item.mentor_name).sort()).toEqual(['Own Childexample', RECORDED]);
    expect(Object.keys(items[0]).sort()).toEqual([
      'ended_on', 'mentee_athlete_id', 'mentee_name', 'mentor_athlete_id', 'mentor_name', 'mentorship_id', 'note', 'started_on',
    ]);
  });
});

test('a deleted athlete has no name for other families, confirmed or not', async () => {
  as('coach');
  await confirm('Rowan S.');
  const { confirmedNamesForFamilies } = await import('./nameForFamilies');
  expect(await confirmedNamesForFamilies(ORG, [PARTNER, OWN])).toEqual(new Map([[PARTNER, 'Rowan S.']]));
  await client.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [PARTNER]);
  expect(await confirmedNamesForFamilies(ORG, [PARTNER, OWN])).toEqual(new Map());
});

describe('confirming', () => {
  test.each(['organization_admin', 'coach'])('%s of the gym: the text, who and when are stored, and the audit row holds no name', async (role) => {
    as(role);
    const response = await confirm('Rowan S.');
    expect(response.status).toBe(200);
    const row = await stored();
    expect(row).toEqual({ name: 'Rowan S.', by: `${ORG}-${role}`, at: expect.any(Date) });
    // The database's time, as the next read sends it: never the browser's clock.
    expect(await response.json()).toEqual({ ok: true, confirmed_at: row.at.toISOString() });
    expect(await stored(OTHER_ORG)).toEqual(NONE);
    const audit = (await client.query('select * from pilot.audit_events')).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_account_id: `${ORG}-${role}`, entity_id: PARTNER, details: { name_for_families: 'confirmed' } });
    expect(JSON.stringify(audit)).not.toMatch(/rowan|sampleton/i);
  });

  test("another gym's staff are refused an athlete who is only in this gym", async () => {
    await client.query('delete from pilot.athletes where organization_id = $1', [OTHER_ORG]);
    for (const role of ['organization_admin', 'coach']) {
      as(role, OTHER_ORG);
      expect((await confirm('Rowan S.')).status).toBeGreaterThanOrEqual(400);
    }
    expect(await stored()).toEqual(NONE);
    expect((await client.query('select 1 from pilot.audit_events')).rowCount).toBe(0);
  });

  test("another gym's staff, with an athlete of the same id, change only their own", async () => {
    as('coach', OTHER_ORG);
    expect((await confirm('Rowan S.')).status).toBe(200);
    expect(await stored()).toEqual(NONE);
    expect((await familySees('parent')).names).toEqual([null, null]);
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'])('%s is refused, also for their own child', async (role) => {
    as(role);
    expect((await confirm('Rowan S.')).status).toBe(403);
    expect((await confirmPOST(post({ athlete_id: OWN, name: 'Own C.', recorded_name: 'Own Childexample', shown_name: null }))).status).toBe(403);
    expect(await stored()).toEqual(NONE);
  });

  const FORMAT = 'Other families see a first name and one last initial, like Sam K.';
  const WHOLE = 'That is the whole recorded name. Other families see a first name and last initial.';

  const LAST = 'That shows the last name. Other families see a first name and last initial.';

  // The message is asserted, not only the 400: each check has to do its own refusing.
  test.each([
    [RECORDED, WHOLE],
    ['sampleton ROWAN', WHOLE],
    ['Rowan  Sampleton Jr', WHOLE],
    ['RowanSampleton', WHOLE],
    ['SampletonRowan', WHOLE],
    ['R\u00F3wan Sampl\u00E9ton', WHOLE],
    ['Rowan Sampleton S.', WHOLE],
    ['Sampleton Rowan R.', WHOLE],
    ['Rowan Sampleton Jr S.', WHOLE],
    ['Ro Sampleton S.', LAST],
    ['Ro-Sampleton S.', LAST],
    ['Sam Sampleton K.', LAST],
    ['Sampleton S.', LAST],
    ['Ro Sampleton', LAST],
    ['Sampleton', LAST],
  ])('the whole recorded name or the last name is refused (%s), nothing is stored and a family is shown no name', async (typed, message) => {
    as('coach');
    const response = await confirm(typed);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(message);
    expect(await stored()).toEqual(NONE);
    expect((await client.query('select 1 from pilot.audit_events')).rowCount).toBe(0);
    expect((await familySees('parent')).names).toEqual([null, null]);
  });

  // Fix order 8100807850, item 1: only a first name and one last initial.
  test.each([
    ['an email address', 'rowan.s@example.test'],
    ['a login id', 'rowan_s2'],
    ['a uuid', '3f0c9a52-7b1e-4d0a-9c55-0a1b2c3d4e5f'],
    ['a written-out last name', 'Ro Kay'],
    ['no initial', 'Sam'],
    ['two initials', 'Sam K. L.'],
    ['initials only', 'S. K.'],
    ['a digit', 'Sam2 K.'],
    ['a slash', 'Sam/Ro K.'],
    ['a colon', 'Sam: K.'],
  ])('%s is refused, nothing is stored and a family is shown no name', async (_case, typed) => {
    as('organization_admin');
    const response = await confirm(typed);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(FORMAT);
    expect(await stored()).toEqual(NONE);
    expect((await client.query('select 1 from pilot.audit_events')).rowCount).toBe(0);
    const seen = await familySees('parent');
    expect(seen.names).toEqual([null, null]);
    expect(seen.text).not.toContain(typed);
  });

  test.each(['Mary Ann S.', 'Jos\u00E9 L'])('%s is accepted and sent as it is', async (typed) => {
    as('coach');
    expect((await confirm(typed)).status).toBe(200);
    expect((await familySees('parent')).names).toEqual([typed, typed]);
  });

  test('a body that is not JSON is refused with 400, nothing is stored', async () => {
    as('coach');
    const response = await confirmPOST(new NextRequest('http://localhost/x', { method: 'POST', body: '{' }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('Send athlete_id, name, recorded_name and shown_name.');
    expect(await stored()).toEqual(NONE);
  });

  test('a record with a comma: the last name before it is refused, the first name after it is not', async () => {
    await client.query('update pilot.athletes set full_name = $1 where organization_id = $2 and athlete_id = $3', ['Sampleton, Rowan', ORG, PARTNER]);
    as('coach');
    const send = (name: string) => confirmPOST(post({ athlete_id: PARTNER, name, recorded_name: 'Sampleton, Rowan', shown_name: null }));
    const refused = await send('Ro Sampleton S.');
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe(LAST);
    expect(await stored()).toEqual(NONE);
    expect((await send('Rowan S.')).status).toBe(200);
    expect((await familySees('parent')).names).toEqual(['Rowan S.', 'Rowan S.']);
  });

  // Fix orders 8109383194 and 8111368868: a last "Senior" or "Junior" is a suffix or the
  // last name, and a comma beside a suffix or inside brackets does not split the record.
  test.each([
    ['Mary Ann Senior', 'Mary Senior S.', WHOLE, 'Mary S.'],
    ['Rowan Lee Senior', 'Rowan Senior S.', WHOLE, 'Rowan S.'],
    ['Rowan Lee Junior', 'Rowan Junior S.', WHOLE, 'Rowan J.'],
    ['Rowan Lee Senior', 'Ro Senior S.', LAST, 'Rowan S.'],
    ['Rowan Sampleton Junior', 'Ro Sampleton S.', LAST, 'Rowan S.'],
    ['Rowan Lee Senior, Jr', 'Rowan Senior S.', WHOLE, 'Rowan S.'],
    ['Mary Ann Senior (Mae, 7)', 'Mary Senior S.', WHOLE, 'Mary S.'],
    // Fix order 5 (8119725010): one folded form, for each letter NFKD leaves alone.
    ['Rowan Wa\u0142teston', 'Rowan Walteston W.', WHOLE, 'Rowan W.'],
    ['Rowan Wa\u0142teston', 'Ro Walteston W.', LAST, 'Rowan W.'],
    ['Rowan \u0141ampleton', 'Rowan Lampleton L.', WHOLE, 'Rowan \u0141.'],
    ['Rowan J\u00F8rsampleton', 'Rowan Jorsampleton J.', WHOLE, 'Rowan J.'],
    ['Minh \u0110\u1EB7mleton', 'Minh Damleton D.', WHOLE, 'Minh \u0110.'],
    ['Rowan Sa\u00DFleton', 'Rowan Sassleton S.', WHOLE, 'Rowan S.'],
    ['Rowan Y\u0131ldeton', 'Rowan Yildeton Y.', WHOLE, 'Rowan Y.'],
    ['Rowan \u00C6rleton', 'Rowan Aerleton A.', WHOLE, 'Rowan \u00C6.'],
    ['Rowan \u0152rleton', 'Rowan Oerleton O.', WHOLE, 'Rowan \u0152.'],
    ['Rowan \u00DEorleton', 'Rowan Thorleton T.', WHOLE, 'Rowan \u00DE.'],
    ['Rowan Bor\u0127leton', 'Rowan Borhleton B.', WHOLE, 'Rowan B.'],
    ['Rowan O\u02BCTesta', "Rowan O'Testa O.", WHOLE, 'Rowan O.'],
    ['Rowan \u02BBAulaton', 'Rowan Aulaton A.', WHOLE, 'Rowan A.'],
    ['\u039D\u03AF\u03BA\u03B7 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C2', '\u039D\u03B9 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C3 \u03A3.', LAST, '\u039D\u03AF\u03BA\u03B7 \u03A3.'],
    ['Rowan M\u00FClleton', 'Ro Muelleton M.', LAST, 'Rowan M.'],
    ['Rowan Lee Sampleton (Ro, 7)', 'Rowan Sampleton S.', WHOLE, 'Rowan S.'],
  ])('%s: "%s" is refused, "%s"; "%s" is accepted', async (recorded, typed, message, honest) => {
    await client.query('update pilot.athletes set full_name = $1 where organization_id = $2 and athlete_id = $3', [recorded, ORG, PARTNER]);
    as('coach');
    const send = (name: string) => confirmPOST(post({ athlete_id: PARTNER, name, recorded_name: recorded, shown_name: null }));
    const refused = await send(typed);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe(message);
    expect(await stored()).toEqual(NONE);
    expect((await client.query('select 1 from pilot.audit_events')).rowCount).toBe(0);
    expect((await familySees('parent')).names).toEqual([null, null]);
    as('coach');
    expect((await send(honest)).status).toBe(200);
    expect((await familySees('parent')).names).toEqual([honest, honest]);
  });

  // Fix order item 2. The deletion holds the row when the access check reads it
  // as live; the confirm is seen waiting for the lock before the deletion commits.
  test('a deletion between the access check and the lock: refused as any deleted athlete, nothing written', async () => {
    as('organization_admin');
    const deleter = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await deleter.connect();
    try {
      await deleter.query('begin');
      await deleter.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, PARTNER]);
      const pending = confirm('Rowan S.');
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i += 1) {
        waiting = Boolean((await client.query(
          `select 1 from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%for update%'`, [TEST_DB_NAME])).rowCount);
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(waiting).toBe(true);
      await deleter.query('commit');
      const raced = await pending;
      const plain = await confirm('Rowan S.');
      expect(raced.status).toBe(plain.status);
      expect(await raced.json()).toEqual(await plain.json());
      expect(raced.status).toBe(403);
    } finally {
      await deleter.end();
    }
    expect(await stored()).toEqual(NONE);
    expect((await client.query('select 1 from pilot.audit_events')).rowCount).toBe(0);
  });

  test('a deleted athlete is refused, for the gym\'s own staff too', async () => {
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, PARTNER]);
    as('organization_admin');
    expect((await confirm('Rowan S.')).status).toBeGreaterThanOrEqual(400);
    expect(await stored()).toEqual(NONE);
  });

  test('a confirm from a screen that does not show the name another member of staff confirmed is refused 409', async () => {
    as('coach');
    await confirm('Ro S.');
    as('organization_admin');
    expect((await confirm('Rowan S.')).status).toBe(409);
    expect((await confirm('')).status).toBe(409);
    expect(await stored()).toMatchObject({ name: 'Ro S.', by: `${ORG}-coach` });
    expect((await confirm('Rowan S.', 'Ro S.')).status).toBe(200);
    expect(await stored()).toMatchObject({ name: 'Rowan S.', by: `${ORG}-organization_admin` });
  });

  test('a character that does not show is refused; a joiner between letters is not', async () => {
    as('coach');
    expect((await confirm('Ro\u200Bwan S.')).status).toBe(400);
    expect((await confirm('Rowan\u200D S.')).status).toBe(400);
    expect((await confirm('\u0639\u0644\u06CC\u200C\u0631\u0636\u0627 \u0645.')).status).toBe(200);
  });

  test('a blank takes the name away, and families see none again', async () => {
    as('coach');
    await confirm('Rowan S.');
    expect((await confirm('   ', 'Rowan S.')).status).toBe(200);
    expect(await stored()).toEqual(NONE);
    expect((await familySees('parent')).names).toEqual([null, null]);
  });
});

describe('the recorded name changes', () => {
  beforeEach(async () => {
    as('organization_admin');
    expect((await confirm('Rowan S.')).status).toBe(200);
  });

  test('correcting it clears the confirmation', async () => {
    expect((await correct({ full_name: 'Rowan Fixturely' })).status).toBe(200);
    expect(await stored()).toEqual(NONE);
    expect((await familySees('parent')).names).toEqual([null, null]);
  });

  test('correcting anything else keeps it', async () => {
    expect((await correct({ weight_class: '112' })).status).toBe(200);
    expect(await stored()).toMatchObject({ name: 'Rowan S.' });
  });

  // The write review-action makes when it promotes an intake over a record that exists.
  test('intake writing a different name clears it; intake writing the same name keeps it', async () => {
    const { writePromotedAthleteRecord } = await import('./intake');
    const at = '2026-12-26T12:00:00.000Z';
    const promote = (fullName: string) => writePromotedAthleteRecord({
      organizationId: ORG,
      athlete: { athlete_id: PARTNER, ...FORM, full_name: fullName, created_at: at, updated_at: at },
    });
    await promote(RECORDED);
    expect(await stored()).toMatchObject({ name: 'Rowan S.' });
    await promote('Rowan Fixturely');
    expect(await stored()).toEqual(NONE);
    expect((await familySees('parent')).names).toEqual([null, null]);
  });

  test('any other writer clears it too, even one that sets both at once', async () => {
    await client.query(`update pilot.athletes set full_name = 'Rowan Fixturely', name_for_families = 'Rowan F.' where organization_id = $1 and athlete_id = $2`, [ORG, PARTNER]);
    expect(await stored()).toEqual(NONE);
  });

  test('a confirm from a screen that shows the old recorded name is refused 409', async () => {
    await correct({ full_name: 'Rowan Fixturely' });
    const response = await confirm('Rowan S.');
    expect(response.status).toBe(409);
    expect(await stored()).toEqual(NONE);
  });

  test('a confirm and a correction at once never leave a confirmed name on the new record', async () => {
    for (let round = 0; round < 5; round += 1) {
      await client.query('update pilot.athletes set full_name = $1', [RECORDED]);
      await Promise.all([confirm('Rowan S.'), correct({ full_name: 'Rowan Fixturely' })]);
      expect(await stored()).toEqual(NONE);
    }
  });
});

describe('the migration', () => {
  test('a second run changes nothing and keeps a confirmation', async () => {
    as('coach');
    await confirm('Rowan S.');
    const before = await stored();
    await applyRunner(client, migrationSql);
    expect(await stored()).toEqual(before);
  });

  test('a name with nobody or no time against it, or a blank one, cannot be stored', async () => {
    for (const set of [
      `name_for_families = 'Rowan S.'`,
      `name_for_families_confirmed_at = now()`,
      `name_for_families = ' ', name_for_families_confirmed_by = 'x', name_for_families_confirmed_at = now()`,
    ]) {
      await expect(client.query(`update pilot.athletes set ${set}`)).rejects.toMatchObject({ code: '23514' });
    }
  });

  test.each([
    ['trigger_ready', migrationSqlWithout('execute function pilot.athletes_clear_name_for_families()', "execute function pilot.athletes_clear_name_for_families('x')")],
    ['trigger_ready', migrationSqlWithout('new.name_for_families := null;', '')],
    ['check_ready', (sql: string) => `alter table pilot.athletes drop constraint pilot_athletes_name_for_families_check; ${sql.replace('<= 80', '<= 81')}`],
    ['columns_ready', (sql: string) => `${sql} alter table pilot.athletes alter column name_for_families set default null; alter table pilot.athletes alter column name_for_families_confirmed_by set default 'x';`],
  ])('the runner refuses and rolls back when the result is not this migration\'s (%s)', async (piece, change) => {
    await expect(applyRunner(client, change(migrationSql))).rejects.toThrow(`NAME_FOR_FAMILIES_NOT_READY: ${piece}`);
    await applyRunner(client, migrationSql);
  });
});

function migrationSqlWithout(from: string, to: string) {
  return (sql: string) => {
    if (!sql.includes(from)) throw new Error('test bug: nothing replaced');
    return sql.replace(from, to);
  };
}
