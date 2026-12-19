// Real PostgreSQL test for NUTRI-2 N2-7 part c1: readLongRoadRules (longRoadSupplementTable.ts) over pilot.training_tracks. It proves the SQL half of the
// reader: only the CURRENT (not superseded), ACTIVE row of THIS organization that cites LR-160 is read; two tables are ambiguous and give nothing; and a
// missing, superseded, inactive or other-gym row gives no rules rather than a guess. The pure half (every malformed shape) is longRoadSupplementTable.test.ts.
// './db' is routed into a disposable embedded Postgres; it never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

import { readLongRoadRules } from './longRoadSupplementTable';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-long-road-table-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');


const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;


let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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


const ORG = 'org-lr';
const OTHER_ORG = 'org-lr-other';
const CELLS = [
  { Supplement: 'Creatine monohydrate', Dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' },
  { Supplement: 'Caffeine', Dosing: '3–6 mg/kg, 45–60 min pre-competition' },
  { Supplement: 'Vitamin D', Dosing: 'Per blood results' },
];
const details = (rows: unknown[] = CELLS) => ({ groups: [{ blocks: [{ type: 'table', rows }] }] });

let nextTrack = 1;
async function addTrack(client: Client, over: { org?: string; sources?: string[]; details?: unknown; active?: boolean; superseded?: boolean } = {}): Promise<void> {
  const id = `trk_${String(nextTrack).padStart(14, '0').replace(/0/g, 'a').slice(0, 14)}${''}`.slice(0, 18);
  nextTrack += 1;
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, version, name, lane, status, sources, details, active, superseded_at)
     values ($1, $2, $2, 1, 'Nutrition', 'standard', 'REPORTED', $3, $4::jsonb, $5, $6)`,
    [over.org ?? ORG, id, over.sources ?? ['LR-154', 'LR-160'], JSON.stringify(over.details ?? details()), over.active ?? true, over.superseded ? new Date() : null],
  );
}

async function useFreshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  activeClient = client;
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  nextTrack = 1;
  return client;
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
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) {
    await activeClient.end();
    activeClient = null;
  }
});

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



describe('readLongRoadRules', () => {
  const names = async (org = ORG) => {
    const read = await readLongRoadRules(org);
    return read.available ? read.rules.map((rule) => rule.supplement) : `unavailable:${read.reason}`;
  };

  test('reads the numeric rows of the current, active track that cites LR-160', async () => {
    const client = await useFreshDatabase('lr_reads');
    await addTrack(client);
    expect(await names()).toEqual(['Creatine monohydrate', 'Caffeine']);
  });

  test('a gym with no such track, a superseded one, an inactive one, or only another gym\'s gets nothing', async () => {
    const client = await useFreshDatabase('lr_none');
    expect(await names()).toBe('unavailable:no_current_track');
    await addTrack(client, { superseded: true });
    await addTrack(client, { active: false });
    await addTrack(client, { sources: ['LR-154', 'LR-161'] });
    await addTrack(client, { org: OTHER_ORG });
    expect(await names()).toBe('unavailable:no_current_track');
    expect(await names(OTHER_ORG)).toEqual(['Creatine monohydrate', 'Caffeine']);
  });

  test('two current tables, an unreadable cell or a table with no numbers all give nothing, never a guess', async () => {
    const client = await useFreshDatabase('lr_bad');
    await addTrack(client, { details: details([{ Supplement: 'Creatine', Dosing: 'Take 12 or so' }]) });
    expect(await names()).toBe('unavailable:malformed_table');
    await client.query('delete from pilot.training_tracks');
    await addTrack(client, { details: details([{ Supplement: 'Vitamin D', Dosing: 'Per blood results' }]) });
    expect(await names()).toBe('unavailable:no_numeric_rows');
    await client.query('delete from pilot.training_tracks');
    await addTrack(client);
    await addTrack(client);
    expect(await names()).toBe('unavailable:ambiguous_table');
  });
});
