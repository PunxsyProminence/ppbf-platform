import fs from 'node:fs';
import path from 'node:path';
import { Pool, type QueryResultRow } from 'pg';

/* Where the running offline copy is, and its own database. Both come from the state file its launcher writes
   (docs/OFFLINE_RUNTIME.md), never from an environment variable, so a walk cannot be pointed at a real gym. */

const REPO = path.resolve(__dirname, '..', '..', '..');
const STATE_FILE = path.join(REPO, '.ppbf-offline', 'runtime-state.json');

/** Screenshots and the written list. Ignored by git and wiped by the next --reset. */
export const OUT_DIR = path.join(REPO, '.ppbf-offline', 'walk');

interface RuntimeState {
  readonly appPort: number;
  readonly databasePort: number;
}

function runtimeState(): RuntimeState {
  if (!fs.existsSync(STATE_FILE)) {
    throw new Error('The offline copy is not running. Start the walk with: node apps/web/e2e-walk/run.mjs');
  }
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as RuntimeState;
}

export const appUrl = () => `http://127.0.0.1:${runtimeState().appPort}`;

let pool: Pool | null = null;

async function offlineDatabase(): Promise<Pool> {
  if (pool) return pool;
  const { databasePort } = runtimeState();
  const opened = new Pool({
    host: '127.0.0.1', port: databasePort, user: 'postgres', password: 'postgres', database: 'postgres', ssl: false, max: 2,
  });
  const marker = await opened.query("select to_regclass('pilot.offline_runtime_metadata') is not null as offline");
  if (marker.rows[0]?.offline !== true) {
    await opened.end();
    throw new Error('This database is not the offline copy (its marker table is missing). Nothing was written.');
  }
  pool = opened;
  return opened;
}

/** Read or write the offline copy's own database. */
export async function sql<Row extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []): Promise<Row[]> {
  return (await (await offlineDatabase()).query<Row>(text, values)).rows;
}

export async function closeDatabase(): Promise<void> {
  const open = pool;
  pool = null;
  await open?.end();
}
