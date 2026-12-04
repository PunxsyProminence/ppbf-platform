// CL-C10 (2026-10-05 audit): a SHADOW memory "forget" or "replace" request was
// stored as `pending` and nothing ever acted on it -- no caller of
// forgetRememberedFact, no reader of the correction rows, no reviewer -- so
// the fact kept feeding the person's prompts (shadowContextBuilder.ts). For an
// account that may belong to a child that is a privacy defect, not a missing
// feature.
//
// Fixed per overwatch's ruling (lane relay 2026-10-05, option A): both
// actions remove the named fact from the requester's OWN profile at once, in
// the same transaction as the correction row, which is written `applied`. A
// replace's corrected value stays on the correction row only and is never
// written into remembered_facts, because the prompt header calls those facts
// "observations, not settings this person chose".
//
// Against real Postgres because the removal is a jsonb statement; a mock
// would prove only that some SQL was sent.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('BEGIN');
    try {
      const result = await fn(activeClient);
      await activeClient.query('COMMIT');
      return result;
    } catch (error) {
      await activeClient.query('ROLLBACK');
      throw error;
    }
  }),
}));

import { listOwnRememberedFacts, submitMemoryCorrection } from './shadowConversations';
import { upsertRememberedFact } from './shadowUserProfile';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-memory-correction-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const ORG = 'org-memory';
const OTHER_ORG = 'org-memory-other';
const ACCOUNT = 'acct-memory';
const OTHER_ACCOUNT = 'acct-memory-other';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let baseSchemaSql: string;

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

const fact = (key: string, value: string) => ({
  key, value, confidence: 0.7, observationCount: 1, updatedAt: '2026-10-01T00:00:00.000Z',
});

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  for (const organization of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [organization],
    );
  }
  for (const account of [ACCOUNT, OTHER_ACCOUNT]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'athlete', $2, 'microsoft') on conflict do nothing`,
      [account, ORG],
    );
  }
  // The same two facts on three profiles: the requester's, another account in
  // the same gym, and the requester's account id under another gym (a profile
  // is keyed by both). Only the first may change.
  const facts = JSON.stringify([fact('stance', 'orthodox'), fact('prefers_concise_answers', 'true')]);
  for (const [account, organization] of [[ACCOUNT, ORG], [OTHER_ACCOUNT, ORG], [ACCOUNT, OTHER_ORG]]) {
    await client.query(
      `insert into pilot.shadow_user_profiles (account_id, organization_id, role, remembered_facts)
       values ($1, $2, 'athlete', $3::jsonb)`,
      [account, organization, facts],
    );
  }
  activeClient = client;
  return client;
}

async function factKeys(client: Client, account: string, organization: string): Promise<string[]> {
  const result = await client.query(
    `select remembered_facts from pilot.shadow_user_profiles where account_id = $1 and organization_id = $2`,
    [account, organization],
  );
  return (result.rows[0].remembered_facts as Array<{ key: string }>).map((f) => f.key);
}

async function corrections(client: Client) {
  const result = await client.query(
    `select account_id, fact_key, corrected_value, action, status from pilot.shadow_chat_memory_corrections`,
  );
  return result.rows;
}

const actor = { accountId: ACCOUNT, organizationId: ORG, athleteId: null, role: 'athlete' as const };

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
    }, 120_000);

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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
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
});

describe('SHADOW memory corrections are applied, against real Postgres', () => {
  const withDatabase = async (name: string, body: (client: Client) => Promise<void>) => {
    const client = await freshDatabase(name);
    try {
      await body(client);
    } finally {
      activeClient = null;
      await client.end();
    }
  };

  test('forget removes the named fact from the requester\'s own profile, and only there', async () => {
    await withDatabase('ppbf_test_memory_forget', async (client) => {
      const result = await submitMemoryCorrection({ actor, factKey: 'stance', action: 'forget' });

      expect(result).toEqual({ correctionId: expect.any(String), status: 'applied', factRemoved: true });
      expect(await factKeys(client, ACCOUNT, ORG)).toEqual(['prefers_concise_answers']);
      expect(await factKeys(client, OTHER_ACCOUNT, ORG)).toEqual(['stance', 'prefers_concise_answers']);
      expect(await factKeys(client, ACCOUNT, OTHER_ORG)).toEqual(['stance', 'prefers_concise_answers']);
      expect(await corrections(client)).toEqual([
        { account_id: ACCOUNT, fact_key: 'stance', corrected_value: null, action: 'forget', status: 'applied' },
      ]);
    });
  });

  test('replace removes the wrong fact and keeps the corrected value on the correction row only', async () => {
    await withDatabase('ppbf_test_memory_replace', async (client) => {
      const result = await submitMemoryCorrection({
        actor, factKey: 'stance', correctedValue: 'southpaw', action: 'replace',
      });

      expect(result).toEqual({ correctionId: expect.any(String), status: 'applied', factRemoved: true });
      expect(await factKeys(client, ACCOUNT, ORG)).toEqual(['prefers_concise_answers']);
      const stored = await client.query(
        `select remembered_facts::text as facts from pilot.shadow_user_profiles
          where account_id = $1 and organization_id = $2`,
        [ACCOUNT, ORG],
      );
      expect(stored.rows[0].facts).not.toContain('southpaw');
      expect(await corrections(client)).toEqual([
        { account_id: ACCOUNT, fact_key: 'stance', corrected_value: 'southpaw', action: 'replace', status: 'applied' },
      ]);
    });
  });

  // MEM-1 (#2393): the read behind the screen's list. Against real Postgres
  // because the scope is the where clause; the mocked tests only read the SQL.
  test('the read returns the requester\'s own facts, without the stored weight, and follows a forget', async () => {
    await withDatabase('ppbf_test_memory_read', async (client) => {
      const setFacts = `update pilot.shadow_user_profiles set remembered_facts = $3::jsonb
                         where account_id = $1 and organization_id = $2`;
      await client.query(setFacts, [OTHER_ACCOUNT, ORG, JSON.stringify([fact('other_person_fact', 'x')])]);
      await client.query(setFacts, [ACCOUNT, OTHER_ORG, JSON.stringify([fact('other_gym_fact', 'y')])]);

      const own = { support: 'single observation', firstObservedAt: null, updatedAt: '2026-10-01T00:00:00.000Z' };
      expect(await listOwnRememberedFacts(actor)).toEqual([
        { key: 'stance', value: 'orthodox', ...own },
        { key: 'prefers_concise_answers', value: 'true', ...own },
      ]);

      await submitMemoryCorrection({ actor, factKey: 'stance', action: 'forget' });
      expect((await listOwnRememberedFacts(actor)).map((item) => item.key)).toEqual(['prefers_concise_answers']);
    });
  });

  // The scope proof, independent of the order Postgres returns rows in (the
  // reader takes the first): each caller below has no profile of their own,
  // while another account in the same gym and the same account in another
  // gym do. A dropped account or organization condition returns their facts
  // instead of [].
  test('the read never falls through to another person in the gym, or the same account in another gym', async () => {
    await withDatabase('ppbf_test_memory_read_scope', async () => {
      expect(await listOwnRememberedFacts({ ...actor, accountId: 'acct-memory-no-profile' })).toEqual([]);
      expect(await listOwnRememberedFacts({ ...actor, organizationId: 'org-memory-no-profile' })).toEqual([]);
    });
  });

  test('a key that is not remembered removes nothing and says so', async () => {
    await withDatabase('ppbf_test_memory_absent', async (client) => {
      const result = await submitMemoryCorrection({ actor, factKey: 'weight_class', action: 'forget' });

      expect(result).toEqual({ correctionId: expect.any(String), status: 'applied', factRemoved: false });
      expect(await factKeys(client, ACCOUNT, ORG)).toEqual(['stance', 'prefers_concise_answers']);
      expect(await corrections(client)).toHaveLength(1);
    });
  });

  test('an account with no profile row yet records the request and removes nothing', async () => {
    await withDatabase('ppbf_test_memory_no_profile', async (client) => {
      await client.query(
        `delete from pilot.shadow_user_profiles where account_id = $1 and organization_id = $2`,
        [ACCOUNT, ORG],
      );
      const result = await submitMemoryCorrection({ actor, factKey: 'stance', action: 'forget' });

      expect(result).toEqual({ correctionId: expect.any(String), status: 'applied', factRemoved: false });
      expect(await corrections(client)).toHaveLength(1);
    });
  });

  // Reviewer B, 2026-10-06. upsertRememberedFact read the facts with a plain
  // SELECT and wrote the whole array back, so a learning-loop write for ANY
  // key that read before a correction committed put the forgotten fact back
  // after it -- with the correction row saying 'applied' and the person told
  // "SHADOW no longer remembers this". Here the correction's removal is held
  // open on a second connection while the upsert starts; the upsert must wait
  // for it and keep the removal.
  test('a learning-loop write racing a forget does not bring the forgotten fact back', async () => {
    await withDatabase('ppbf_test_memory_race', async (client) => {
      const other = new Client({ connectionString: connectionStringFor('ppbf_test_memory_race') });
      await other.connect();
      try {
        await other.query('BEGIN');
        await other.query(
          `update pilot.shadow_user_profiles
              set remembered_facts = (select coalesce(jsonb_agg(f), '[]'::jsonb)
                                        from jsonb_array_elements(remembered_facts) f
                                       where f->>'key' <> 'stance')
            where account_id = $1 and organization_id = $2`,
          [ACCOUNT, ORG],
        );
        const learning = upsertRememberedFact(ACCOUNT, ORG, { key: 'asks_follow_up_questions', value: 'true', confidence: 0.6 });
        await new Promise((resolve) => setTimeout(resolve, 750));
        await other.query('COMMIT');
        await learning;
      } finally {
        await other.end();
      }
      const keys = await factKeys(client, ACCOUNT, ORG);
      expect(keys).not.toContain('stance');
      expect(keys).toEqual(expect.arrayContaining(['prefers_concise_answers', 'asks_follow_up_questions']));
    });
  });

  // Overwatch ruling D1 (a), 2026-10-06: a forget or replace that the next
  // matching signal undoes does not close CL-C10. The learning loop writes
  // only a few keys (engaged_topic_*, prefers_deep_analysis,
  // asks_follow_up_questions) and every one comes back on the next click, so
  // a key the person corrected is not learned again for that account in that
  // gym. Other keys, and other people, learn as before.
  test('a corrected key is not learned again; other keys and other people still are', async () => {
    await withDatabase('ppbf_test_memory_relearn', async (client) => {
      await submitMemoryCorrection({ actor, factKey: 'stance', action: 'forget' });
      await submitMemoryCorrection({ actor, factKey: 'prefers_concise_answers', correctedValue: 'false', action: 'replace' });

      await upsertRememberedFact(ACCOUNT, ORG, { key: 'stance', value: 'orthodox', confidence: 0.6 });
      await upsertRememberedFact(ACCOUNT, ORG, { key: 'prefers_concise_answers', value: 'true', confidence: 0.6 });
      await upsertRememberedFact(ACCOUNT, ORG, { key: 'asks_follow_up_questions', value: 'true', confidence: 0.7 });
      await upsertRememberedFact(OTHER_ACCOUNT, ORG, { key: 'stance', value: 'southpaw', confidence: 0.6 });
      await upsertRememberedFact(ACCOUNT, OTHER_ORG, { key: 'stance', value: 'southpaw', confidence: 0.6 });

      expect(await factKeys(client, ACCOUNT, ORG)).toEqual(['asks_follow_up_questions']);
      expect(await factKeys(client, OTHER_ACCOUNT, ORG)).toContain('stance');
      expect(await factKeys(client, ACCOUNT, OTHER_ORG)).toContain('stance');
    });
  });
});
