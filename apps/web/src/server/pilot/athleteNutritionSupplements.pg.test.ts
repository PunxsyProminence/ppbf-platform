// Real PostgreSQL contract test for pilot_slice_postgres_athlete_nutrition_supplements_migration.sql
// (lane NUTRI-1, PR 6a: pilot.athlete_supplement_uses, the supplements half of the food and
// supplements log).
//
// What needs a real database to prove: the text lengths, the one required field, the timing values and
// the date order; no numeric column anywhere; a correction chain that is one unbranched line per
// athlete (at most one successor, no correction across athletes or gyms, none of itself, two
// concurrent corrections of one entry refused for the second); deleting an athlete removing a whole
// correction chain in one statement; a re-run that converges and leaves stored rows untouched;
// nothing destructive in the file; and the runner's readiness refusing each object it did not
// produce. Spins up the disposable local embedded Postgres the other migration suites use. It never
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(180_000);
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-nutrition-supplements-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-nutrition-supplements-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_nutrition_supplements_migration.sql';

const ORG = 'org-supplements';
const OTHER_ORG = 'org-supplements-other';
const COACH = 'acct-supplements-coach';
const OTHER_COACH = 'acct-supplements-coach-other';
const ATHLETE = 'ATH-SUPPLEMENTS-1';
const OTHER_ATHLETE = 'ATH-SUPPLEMENTS-2';

const PREFIX = 'pilot_athlete_supplement_uses_';
const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  // The whole schema in the `all` order, which includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const [org, coach] of [[ORG, COACH], [OTHER_ORG, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
    // The same athlete id in a second gym: the keys must still keep the gyms apart.
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Supplement Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, ATHLETE, coach],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Other Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG, OTHER_ATHLETE, COACH],
  );
  return client;
}

interface UseValues {
  org?: string;
  id: string;
  athlete?: string;
  product?: unknown;
  batch_number?: unknown;
  started_on?: string;
  ended_on?: unknown;
  dose_text?: unknown;
  timing?: unknown;
  note?: unknown;
  long_road_pick?: unknown;
  supersedes?: unknown;
}

function addUse(client: Client, values: UseValues) {
  return client.query(
    `insert into pilot.athlete_supplement_uses (organization_id, use_id, athlete_id, product, batch_number,
       started_on, ended_on, dose_text, timing, note, long_road_pick, supersedes_use_id, created_by_account_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())`,
    [
      values.org ?? ORG,
      values.id,
      values.athlete ?? ATHLETE,
      values.product === undefined ? 'creatine' : values.product,
      values.batch_number ?? null,
      values.started_on ?? '2026-12-01',
      values.ended_on ?? null,
      values.dose_text ?? null,
      values.timing ?? null,
      values.note ?? null,
      values.long_road_pick ?? null,
      values.supersedes ?? null,
      COACH,
    ],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}

async function useCount(client: Client): Promise<number> {
  return (await client.query('select count(*)::int as n from pilot.athlete_supplement_uses')).rows[0].n;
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
    }, STARTUP_TIMEOUT_MS);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
}, STARTUP_TIMEOUT_MS + 30_000);

afterAll(async () => {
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

describe('athlete supplement uses migration (NUTRI-1 PR 6a)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('supp_rerun');
    try {
      await addUse(client, { id: 'u1', product: 'creatine', batch_number: '', dose_text: 'as on the label', timing: 'after' });
      const before = (await client.query('select * from pilot.athlete_supplement_uses order by use_id')).rows;
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect((await client.query('select * from pilot.athlete_supplement_uses order by use_id')).rows).toEqual(before);
      // Blank is legal and is kept as blank, not turned into null.
      expect(before[0].batch_number).toBe('');
      const constraints = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.athlete_supplement_uses'::regclass and contype <> 'n' order by conname`,
      );
      expect(constraints.rows).toHaveLength(12);
      const indexes = await client.query(
        `select indexname from pg_indexes where schemaname = 'pilot' and tablename = 'athlete_supplement_uses' order by indexname`,
      );
      expect(indexes.rows.map((row) => row.indexname).filter((name) => name.startsWith('idx_'))).toEqual([
        'idx_athlete_supplement_uses_athlete',
        'idx_athlete_supplement_uses_successor',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });

  test('no column of the table is numeric: text, dates, times and keys only', async () => {
    const client = await freshDatabase('supp_types');
    try {
      const columns = await client.query(
        `select column_name, data_type from information_schema.columns
          where table_schema = 'pilot' and table_name = 'athlete_supplement_uses' order by ordinal_position`,
      );
      expect(columns.rows).toHaveLength(14);
      expect(columns.rows.filter((row) => !['text', 'date', 'timestamp with time zone'].includes(row.data_type))).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('the one required field, the text lengths, the timing values and the date order', async () => {
    const client = await freshDatabase('supp_checks');
    try {
      // Optional fields stay null, with no default invented.
      await addUse(client, { id: 'ok' });
      expect((await client.query(`select batch_number, ended_on, dose_text, timing, note, long_road_pick from pilot.athlete_supplement_uses where use_id = 'ok'`)).rows)
        .toEqual([{ batch_number: null, ended_on: null, dose_text: null, timing: null, note: null, long_road_pick: null }]);
      // At the limits.
      await addUse(client, { id: 'max', product: 'p'.repeat(120), batch_number: 'b'.repeat(80), dose_text: 'd'.repeat(120), note: 'n'.repeat(300), long_road_pick: 'l'.repeat(120) });
      // Over the limits, and an empty product.
      const bad: Array<[string, Partial<UseValues>, string]> = [
        ['empty product', { product: '' }, 'product_check'],
        ['a product of only spaces', { product: '   ' }, 'product_check'],
        ['product too long', { product: 'p'.repeat(121) }, 'product_check'],
        ['batch too long', { batch_number: 'b'.repeat(81) }, 'batch_number_check'],
        ['dose too long', { dose_text: 'd'.repeat(121) }, 'dose_text_check'],
        ['note too long', { note: 'n'.repeat(301) }, 'note_check'],
        ['pick too long', { long_road_pick: 'l'.repeat(121) }, 'long_road_pick_check'],
        ['timing not in the list', { timing: 'with breakfast' }, 'timing_check'],
        ['ended before started', { started_on: '2026-12-05', ended_on: '2026-12-04' }, 'dates_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addUse(client, { id: `bad-${label}`, ...values }))) })
          .toEqual({ label, code: CHECK_VIOLATION, constraint: `${PREFIX}${check}` });
      }
      for (const timing of ['before', 'during', 'after', 'other']) await addUse(client, { id: `t-${timing}`, timing });
      // A single day is ended_on = started_on.
      await addUse(client, { id: 'one-day', started_on: '2026-12-05', ended_on: '2026-12-05' });
      // The product is required: a missing one is refused as a null (23502), not stored.
      expect((await refusal(addUse(client, { id: 'null-product', product: null })))?.code).toBe('23502');
    } finally {
      await client.end();
    }
  });

  test('the correction chain: one successor, the same athlete, the same gym, never itself', async () => {
    const client = await freshDatabase('supp_chain');
    try {
      await addUse(client, { id: 'first' });
      await addUse(client, { id: 'fix1', supersedes: 'first', product: 'creatine monohydrate' });
      // A second correction of the same entry is refused (one successor); a correction of the current head by
      // another athlete is refused by the key (the head has no successor yet, so the key is what stops it).
      expect(await refusal(addUse(client, { id: 'fix1b', supersedes: 'first' })))
        .toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_supplement_uses_successor' });
      expect(await refusal(addUse(client, { id: 'cross', athlete: OTHER_ATHLETE, supersedes: 'fix1' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // Another gym's entry with the same id is not this gym's entry.
      await addUse(client, { org: OTHER_ORG, id: 'first' });
      expect(await refusal(addUse(client, { org: OTHER_ORG, id: 'cross-gym', supersedes: 'fix1' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // An entry cannot correct itself, and cannot correct one that is not there.
      expect(await refusal(addUse(client, { id: 'self', supersedes: 'self' })))
        .toEqual({ code: CHECK_VIOLATION, constraint: `${PREFIX}not_self_check` });
      expect(await refusal(addUse(client, { id: 'ghost', supersedes: 'no-such-entry' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // The chain goes on: a correction of the correction.
      await addUse(client, { id: 'fix2', supersedes: 'fix1' });
      expect(await useCount(client)).toBe(4);
      // The original stays.
      expect((await client.query(`select product from pilot.athlete_supplement_uses where use_id = 'first' and organization_id = $1`, [ORG])).rows)
        .toEqual([{ product: 'creatine' }]);
    } finally {
      await client.end();
    }
  });

  test('two concurrent corrections of one entry: one is saved and the other is refused', async () => {
    const client = await freshDatabase('supp_race');
    const second = new Client({ connectionString: connectionStringFor('supp_race') });
    await second.connect();
    try {
      await addUse(client, { id: 'head' });
      const results = await Promise.all([
        refusal(addUse(client, { id: 'racer-a', supersedes: 'head' })),
        refusal(addUse(second, { id: 'racer-b', supersedes: 'head' })),
      ]);
      expect(results.filter((result) => result === null)).toHaveLength(1);
      expect(results.filter((result) => result !== null)).toEqual([{ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_supplement_uses_successor' }]);
      expect(await useCount(client)).toBe(2);
    } finally {
      await second.end();
      await client.end();
    }
  });

  test('deleting an athlete removes the whole correction chain in one cascade, and only theirs', async () => {
    const client = await freshDatabase('supp_cascade');
    try {
      await addUse(client, { id: 'a1' });
      await addUse(client, { id: 'a2', supersedes: 'a1' });
      await addUse(client, { id: 'a3', supersedes: 'a2' });
      await addUse(client, { id: 'b1', athlete: OTHER_ATHLETE });
      await addUse(client, { org: OTHER_ORG, id: 'a1' });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query('select organization_id, use_id from pilot.athlete_supplement_uses order by organization_id, use_id')).rows)
        .toEqual([{ organization_id: ORG, use_id: 'b1' }, { organization_id: OTHER_ORG, use_id: 'a1' }]);
    } finally {
      await client.end();
    }
  });

  test('an entry cannot name an athlete that is not there or is another gym\'s', async () => {
    const client = await freshDatabase('supp_tenancy');
    try {
      expect(await refusal(addUse(client, { id: 'nobody', athlete: 'ATH-NOT-THERE' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}athlete_fk` });
      expect(await refusal(addUse(client, { id: 'other-gym', athlete: OTHER_ATHLETE, org: OTHER_ORG })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}athlete_fk` });
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, string]> = [
      ['a product check that admits an empty product', `${PREFIX}product_check`, 'check (char_length(product) between 0 and 120)'],
      ['a timing check that admits any word', `${PREFIX}timing_check`, 'check (timing is null or char_length(timing) <= 40)'],
      ['a date check that admits an end before the start', `${PREFIX}dates_check`, 'check (ended_on is null or ended_on >= started_on - 3)'],
    ];
    for (const [label, name, replacement] of weakened) {
      const client = await freshDatabase('supp_ready');
      try {
        await client.query(`alter table pilot.athlete_supplement_uses drop constraint ${name}`);
        await client.query(`alter table pilot.athlete_supplement_uses add constraint ${name} ${replacement}`);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(/ATHLETE_SUPPLEMENT_USES_NOT_READY/);
        expect({ label, stillThere: (await client.query('select 1 from pilot.athlete_supplement_uses')).rowCount }).toEqual({ label, stillThere: 0 });
      } finally {
        await client.end();
      }
    }
    // A table that gained the successor index without being unique is refused too.
    const client = await freshDatabase('supp_ready_index');
    try {
      await client.query('drop index pilot.idx_athlete_supplement_uses_successor');
      await client.query(
        'create index idx_athlete_supplement_uses_successor on pilot.athlete_supplement_uses (organization_id, supersedes_use_id) where supersedes_use_id is not null',
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/successor_index_ready/);
    } finally {
      await client.end();
    }
  });
});
