// adultPathway.ts against real rows (map item 17, B1b; Backbone P3 and P10):
// the production functions run their own SQL, inside real transactions,
// against the full schema in deploy order (scripts/lib/full-schema.mjs), so
// the access chokepoint, the membership gate, the stage catalog lookup, the
// dob read, the row locks and the append-only stamps are all the real thing. './db' routes into one embedded
// Postgres client; withTransaction runs a real BEGIN/COMMIT/ROLLBACK on it.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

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

import type { ActorIdentity } from './access';
import {
  confirmPathwayCheckpoint,
  getAthletePathway,
  listPathwayStages,
  pathwayAccessibleAthleteIds,
  placeAthleteOnStage,
  withdrawPathwayCheckpoint,
} from './adultPathway';
import type { PilotRole } from './contracts';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-adult-pathway-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-path';
const OTHER_ORG_ID = 'org-path-elsewhere';
const ADMIN_ID = 'acct-path-admin';
const OTHER_ADMIN_ID = 'acct-path-other-admin';
const COACH_ID = 'acct-path-coach'; // coach of record for both athletes
const UNASSIGNED_COACH_ID = 'acct-path-unassigned'; // active coach here, coach of record for nobody (reaches the whole gym, issue #1480)
const LAPSED_COACH_ID = 'acct-path-lapsed'; // coach of record for LAPSED_ATHLETE_ID; membership inactive
const ATHLETE_ACCOUNT_ID = 'acct-path-athlete';
const PARENT_ACCOUNT_ID = 'acct-path-parent';
const ADULT_ID = 'ath-path-adult';
const MINOR_ID = 'ath-path-minor';
const LAPSED_ATHLETE_ID = 'ath-path-lapsed-coach';

const SPINE: ReadonlyArray<readonly [string, string]> = [
  ['Y1', 'youth'], ['Y2', 'youth'], ['Y3', 'youth'], ['Y4', 'youth'], ['Y5', 'youth'],
  ['T1', 'trunk'], ['T2', 'trunk'],
  ['AM1', 'amateur'], ['AM2', 'amateur'], ['AM3', 'amateur'],
  ['PR1', 'pro'], ['PR2', 'pro'], ['PR3', 'pro'], ['PR4', 'pro'], ['PR5', 'pro'],
  ['RC1', 'recreational'], ['FT1', 'recreational'], ['EX1', 'exit'],
];

function actorFor(accountId: string, role: PilotRole, organizationId: string = ORG_ID, athleteId: string | null = null): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const OTHER_ADMIN = actorFor(OTHER_ADMIN_ID, 'organization_admin', OTHER_ORG_ID);
const COACH = actorFor(COACH_ID, 'coach');
const UNASSIGNED_COACH = actorFor(UNASSIGNED_COACH_ID, 'coach');
// The same account in a coach session at ANOTHER gym (issue #1480's refused case).
const UNASSIGNED_COACH_ELSEWHERE = actorFor(UNASSIGNED_COACH_ID, 'coach', OTHER_ORG_ID);
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ADULT_ID);
const GUARDIAN = actorFor(PARENT_ACCOUNT_ID, 'parent');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $7, 'microsoft', null),
            ($2, 'organization_admin', $8, 'microsoft', null),
            ($3, 'coach',              $7, 'microsoft', null),
            ($4, 'coach',              $7, 'microsoft', null),
            ($5, 'athlete',            $7, 'microsoft', $9),
            ($6, 'parent',             $7, 'microsoft', null),
            ($10, 'coach',             $7, 'microsoft', null)
     on conflict do nothing`,
    [ADMIN_ID, OTHER_ADMIN_ID, COACH_ID, UNASSIGNED_COACH_ID, ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID,
     ORG_ID, OTHER_ORG_ID, ADULT_ID, LAPSED_COACH_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $7, 'organization_admin', true),
            ($2, $8, 'organization_admin', true),
            ($3, $7, 'coach',              true),
            ($4, $7, 'coach',              true),
            ($5, $7, 'athlete',            true),
            ($6, $7, 'parent',             true),
            ($9, $7, 'coach',              false)
     on conflict do nothing`,
    [ADMIN_ID, OTHER_ADMIN_ID, COACH_ID, UNASSIGNED_COACH_ID, ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID,
     ORG_ID, OTHER_ORG_ID, LAPSED_COACH_ID],
  );
  for (const [athleteId, dob, coachId] of [
    [ADULT_ID, '1990-01-01', COACH_ID],
    [MINOR_ID, '2012-01-01', COACH_ID],
    [LAPSED_ATHLETE_ID, '1990-01-01', LAPSED_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Pathway Athlete', $3, '100', 'active', 'contact', true, $4, now(), now())
       on conflict do nothing`,
      [ORG_ID, athleteId, dob, coachId],
    );
  }
  // This gym's stage catalog: the 18 spine keys in spine order. The other gym
  // has none loaded.
  for (const [ordinal, [stageKey, segment]] of SPINE.entries()) {
    await client.query(
      `insert into pilot.pathway_stages (organization_id, stage_key, segment, ordinal, name, contact_default, ppbf_name)
       values ($1, $2, $3, $4, $5, 'none', $6)`,
      [ORG_ID, stageKey, segment, ordinal + 1, `Stage ${stageKey}`, `NAME-${stageKey}`],
    );
  }
  activeClient = client;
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
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(async () => {
  if (activeClient) await activeClient.end().catch(() => {});
  activeClient = null;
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

describe('adultPathway.ts against real rows', () => {
  test('placing again replaces: the old row is stamped and chained, history kept; the lane is part of the placement', async () => {
    const client = await freshDatabase('path_replace');
    const first = await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' });
    const second = await placeAthleteOnStage({ actor: ADMIN, athleteId: ADULT_ID, stageKey: 'T2', note: 'Ready.' });
    await expect(placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T2' }))
      .rejects.toMatchObject({ code: 'PATHWAY_ALREADY_PLACED' });
    const third = await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T2', lane: 'non_contact' });

    const old = await client.query(
      `select end_reason, ended_by_account_id, ended_by_role, superseded_by_placement_id::text as next
         from pilot.athlete_pathway_stages where placement_id = $1`,
      [first.placement_id],
    );
    expect(old.rows[0]).toEqual({
      end_reason: 'replaced', ended_by_account_id: ADMIN_ID, ended_by_role: 'organization_admin', next: second.placement_id,
    });
    const lanes = await client.query(
      'select placement_id::text as id, stage_key, lane from pilot.athlete_pathway_stages order by set_at',
    );
    expect(lanes.rows).toEqual([
      { id: first.placement_id, stage_key: 'T1', lane: 'standard' },
      { id: second.placement_id, stage_key: 'T2', lane: 'standard' },
      { id: third.placement_id, stage_key: 'T2', lane: 'non_contact' },
    ]);

    const pathway = await getAthletePathway(COACH, ADULT_ID);
    expect(pathway.current).toMatchObject({ stage_key: 'T2', lane: 'non_contact', set_by_role: 'coach' });
    expect(pathway.history).toHaveLength(3);
    expect(pathway.ageBasis).toBe('adult');
    expect(pathway).not.toHaveProperty('allowance');
  });

  test("only an active stage of this gym's catalog is accepted; nothing is written otherwise", async () => {
    const client = await freshDatabase('path_catalog');
    await client.query(`update pilot.pathway_stages set active_flag = false where organization_id = $1 and stage_key = 'PR5'`, [ORG_ID]);
    for (const stageKey of ['PR5', 'ZZ9']) {
      await expect(placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey }))
        .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    }
    expect((await client.query('select count(*)::int as n from pilot.athlete_pathway_stages')).rows[0]).toEqual({ n: 0 });

    const stages = await listPathwayStages(COACH);
    expect(stages.map((s) => s.stage_key)).toEqual(SPINE.filter(([key]) => key !== 'PR5').map(([key]) => key));
    expect(stages[0]).toEqual({ stage_key: 'Y1', segment: 'youth', ordinal: 1, name: 'Stage Y1', ppbf_name: 'NAME-Y1' });
    // The other gym has no catalog loaded: an empty list, not someone else's.
    expect(await listPathwayStages(OTHER_ADMIN)).toEqual([]);

    // ...and its own athlete cannot be placed on this gym's T1.
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, 'ath-path-elsewhere', 'Pathway Athlete', '1990-01-01', '100', 'active', 'contact', true, $2, now(), now())`,
      [OTHER_ORG_ID, OTHER_ADMIN_ID],
    );
    await expect(placeAthleteOnStage({ actor: OTHER_ADMIN, athleteId: 'ath-path-elsewhere', stageKey: 'T1' }))
      .rejects.toMatchObject({ code: 'PATHWAY_INVALID' });
    expect((await client.query('select count(*)::int as n from pilot.athlete_pathway_stages')).rows[0]).toEqual({ n: 0 });
  });

  test('D3: an under-18 or an unknown dob needs a reason outside Y1-Y5, FT1 and RC1; an adult never does', async () => {
    const client = await freshDatabase('path_reason');
    for (const stageKey of ['T1', 'AM3', 'PR1', 'EX1']) {
      await expect(placeAthleteOnStage({ actor: COACH, athleteId: MINOR_ID, stageKey, note: '  ' }))
        .rejects.toMatchObject({ code: 'PATHWAY_REASON_REQUIRED' });
    }
    expect((await client.query('select count(*)::int as n from pilot.athlete_pathway_stages')).rows[0]).toEqual({ n: 0 });

    for (const stageKey of ['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'FT1', 'RC1']) {
      await placeAthleteOnStage({ actor: COACH, athleteId: MINOR_ID, stageKey });
    }
    const withReason = await placeAthleteOnStage({
      actor: COACH, athleteId: MINOR_ID, stageKey: 'T2', note: ' Spars with adults; guardian agreed. ',
    });
    expect(withReason.coach_note).toBe('Spars with adults; guardian agreed.');
    // A lane change on the same stage keeps the reason on file.
    const laneOnly = await placeAthleteOnStage({ actor: COACH, athleteId: MINOR_ID, stageKey: 'T2', lane: 'non_contact' });
    expect(laneOnly).toMatchObject({ stage_key: 'T2', lane: 'non_contact', coach_note: 'Spars with adults; guardian agreed.' });
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'PR5' });
    // pilot.athletes.dob is NOT NULL in this schema, so "no date of birth"
    // cannot be staged here; adultPathway.test.ts proves it counts as under 18.
  });

  test('a dob corrected to a minor: the placement stays, the read says so, ticks still work; the next move asks for a reason', async () => {
    const client = await freshDatabase('path_dob_fix');
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' });
    await client.query(`update pilot.athletes set dob = '2012-06-01' where athlete_id = $1`, [ADULT_ID]);

    const pathway = await getAthletePathway(COACH, ADULT_ID);
    expect(pathway.current?.stage_key).toBe('T1');
    expect(pathway.ageBasis).toBe('under_18');
    await confirmPathwayCheckpoint({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1', goalKey: 'footwork' });
    await expect(placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T2' }))
      .rejects.toMatchObject({ code: 'PATHWAY_REASON_REQUIRED', status: 400 });
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T2', note: 'Already competing.' });
  });

  test('a goal ticked under a spine stage is stored under its goal set; confirmed once, undone by a stamp, confirmed again', async () => {
    const client = await freshDatabase('path_checkpoints');
    const tick = await confirmPathwayCheckpoint({ actor: COACH, athleteId: MINOR_ID, stageKey: 'T1', goalKey: 'footwork' });
    expect(tick.stage_key).toBe('foundation');
    await expect(confirmPathwayCheckpoint({ actor: COACH, athleteId: MINOR_ID, stageKey: 'foundation', goalKey: 'footwork' }))
      .rejects.toMatchObject({ code: 'PATHWAY_ALREADY_CONFIRMED' });
    await withdrawPathwayCheckpoint({ actor: ADMIN, athleteId: MINOR_ID, goalKey: 'footwork' });
    await expect(withdrawPathwayCheckpoint({ actor: ADMIN, athleteId: MINOR_ID, goalKey: 'footwork' }))
      .rejects.toMatchObject({ code: 'PATHWAY_NOT_CONFIRMED' });
    await confirmPathwayCheckpoint({ actor: COACH, athleteId: MINOR_ID, stageKey: 'T1', goalKey: 'footwork' });
    await confirmPathwayCheckpoint({ actor: COACH, athleteId: MINOR_ID, stageKey: 'AM2', goalKey: 'elite_competition' });
    const rows = await client.query(
      `select stage_key, count(*)::int as n, count(withdrawn_at)::int as w
         from pilot.athlete_pathway_checkpoints group by stage_key order by stage_key`,
    );
    expect(rows.rows).toEqual([{ stage_key: 'elite', n: 1, w: 0 }, { stage_key: 'foundation', n: 2, w: 1 }]);
  });

  test('the allowance table is left as history: nothing reads, writes or ends anything through it', async () => {
    const client = await freshDatabase('path_allowance_history');
    await client.query(
      `insert into pilot.athlete_pathway_minor_allowances
         (organization_id, allowance_id, athlete_id, reason, granted_by_account_id, granted_by_role, granted_at)
       values ($1, gen_random_uuid(), $2, 'Granted before D3.', $3, 'coach', now())`,
      [ORG_ID, MINOR_ID, COACH_ID],
    );
    const snapshot = 'select * from pilot.athlete_pathway_minor_allowances order by allowance_id';
    const before = (await client.query(snapshot)).rows;
    await placeAthleteOnStage({ actor: COACH, athleteId: MINOR_ID, stageKey: 'Y4' });
    await confirmPathwayCheckpoint({ actor: COACH, athleteId: MINOR_ID, stageKey: 'T1', goalKey: 'footwork' });
    const pathway = await getAthletePathway(COACH, MINOR_ID);
    expect(pathway.current?.stage_key).toBe('Y4');
    expect(JSON.stringify(pathway)).not.toContain('Granted before D3.');
    expect((await client.query(snapshot)).rows).toEqual(before);
  });

  test('only staff who reach the athlete, with an ACTIVE membership, may read or write', async () => {
    const client = await freshDatabase('path_access');
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' });
    await confirmPathwayCheckpoint({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1', goalKey: 'footwork' });
    const counts = `select (select count(*) from pilot.athlete_pathway_stages)::int as s,
              (select count(*) from pilot.athlete_pathway_checkpoints where withdrawn_at is null)::int as c`;
    const before = await client.query(counts);

    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym. The
    // same-gym unassigned coach left this list (see the next test); a coach
    // session at ANOTHER gym stays on it.
    const refusals: Array<[ActorIdentity, string]> = [
      [ATHLETE, ADULT_ID], [GUARDIAN, ADULT_ID], [UNASSIGNED_COACH_ELSEWHERE, ADULT_ID], [OTHER_ADMIN, ADULT_ID],
      // Coach of record, but the membership here is inactive: only the membership gate refuses.
      [LAPSED_COACH, LAPSED_ATHLETE_ID],
    ];
    const denied = { code: 'PATHWAY_NOT_PERMITTED' };
    for (const [actor, athleteId] of refusals) {
      await expect(getAthletePathway(actor, athleteId)).rejects.toMatchObject(denied);
      await expect(placeAthleteOnStage({ actor, athleteId, stageKey: 'T2' })).rejects.toMatchObject(denied);
      await expect(confirmPathwayCheckpoint({ actor, athleteId, stageKey: 'T1', goalKey: 'aerobic_base' }))
        .rejects.toMatchObject(denied);
      await expect(withdrawPathwayCheckpoint({ actor, athleteId, goalKey: 'footwork' })).rejects.toMatchObject(denied);
      expect(await pathwayAccessibleAthleteIds(actor, [ADULT_ID, MINOR_ID, LAPSED_ATHLETE_ID])).toEqual(new Set());
    }
    // The stage list needs an active staff membership in the session's own gym.
    for (const actor of [ATHLETE, GUARDIAN, UNASSIGNED_COACH_ELSEWHERE, LAPSED_COACH]) {
      await expect(listPathwayStages(actor)).rejects.toMatchObject(denied);
    }

    expect((await client.query(counts)).rows[0]).toEqual(before.rows[0]);
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym --
    // LAPSED_ATHLETE_ID is a live athlete of this gym too.
    expect(await pathwayAccessibleAthleteIds(COACH, [ADULT_ID, MINOR_ID, LAPSED_ATHLETE_ID]))
      .toEqual(new Set([ADULT_ID, MINOR_ID, LAPSED_ATHLETE_ID]));
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test('a coach of this gym who is not the athlete\'s coach may read and write their pathway', async () => {
    const client = await freshDatabase('path_gym_coach');
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' });

    expect((await getAthletePathway(UNASSIGNED_COACH, ADULT_ID)).current?.stage_key).toBe('T1');
    expect(await pathwayAccessibleAthleteIds(UNASSIGNED_COACH, [ADULT_ID, MINOR_ID, LAPSED_ATHLETE_ID]))
      .toEqual(new Set([ADULT_ID, MINOR_ID, LAPSED_ATHLETE_ID]));

    await confirmPathwayCheckpoint({ actor: UNASSIGNED_COACH, athleteId: ADULT_ID, stageKey: 'T1', goalKey: 'footwork' });
    await placeAthleteOnStage({ actor: UNASSIGNED_COACH, athleteId: MINOR_ID, stageKey: 'Y3' });
    const checkpoints = await client.query(
      'select athlete_id, goal_key, confirmed_by_account_id from pilot.athlete_pathway_checkpoints where withdrawn_at is null',
    );
    expect(checkpoints.rows).toEqual([{ athlete_id: ADULT_ID, goal_key: 'footwork', confirmed_by_account_id: UNASSIGNED_COACH_ID }]);
    const placed = await client.query(
      'select stage_key, set_by_account_id from pilot.athlete_pathway_stages where athlete_id = $1',
      [MINOR_ID],
    );
    expect(placed.rows).toEqual([{ stage_key: 'Y3', set_by_account_id: UNASSIGNED_COACH_ID }]);
  });

  test('a write waits for the athlete row lock another transaction holds', async () => {
    await freshDatabase('path_lock');
    const other = new Client({ connectionString: connectionStringFor('path_lock') });
    await other.connect();
    try {
      await other.query('begin');
      // FOR NO KEY UPDATE conflicts with the module's FOR UPDATE but NOT with
      // the FOR KEY SHARE a foreign-key check takes, so this blocks only
      // because the module locks the athlete row itself.
      await other.query('select 1 from pilot.athletes where athlete_id = $1 for no key update', [ADULT_ID]);

      let settled = false;
      const pending = placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' })
        .finally(() => {
          settled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(settled).toBe(false);

      await other.query('commit');
      const placed = await pending;
      expect(placed.stage_key).toBe('T1');
    } finally {
      await other.end().catch(() => {});
    }
  });

  test("the current stage's gates and criteria come back in order; another stage's, another gym's and retired rows do not (28A-F4)", async () => {
    const client = await freshDatabase('path_gates');
    // The other gym has the same stage key and its own gate, so a missing organization filter would show.
    await client.query(
      `insert into pilot.pathway_stages (organization_id, stage_key, segment, ordinal, name, contact_default)
       values ($1, 'T1', 'trunk', 6, 'Other T1', 'none')`,
      [OTHER_ORG_ID],
    );
    const gate = (org: string, id: string, stage: string, kind: string, active = true) =>
      client.query(
        `insert into pilot.pathway_gates (organization_id, gate_id, stage_key, gate_kind, status, active_flag)
         values ($1, $2, $3, $4, 'OBSERVED', $5)`,
        [org, id, stage, kind, active],
      );
    const criterion = (org: string, gateId: string, id: string, ordinal: number, extra: { text?: string; active?: boolean } = {}) =>
      client.query(
        `insert into pilot.pathway_gate_criteria (organization_id, criterion_id, gate_id, ordinal, kind, criterion_text, active_flag)
         values ($1, $2, $3, $4, 'text', $5, $6)`,
        [org, id, gateId, ordinal, extra.text ?? `criterion ${id}`, extra.active ?? true],
      );
    // Inserted out of order on purpose: exit before entry, ordinal 2 before 1.
    await gate(ORG_ID, 'pgt_00000000000001', 'T1', 'exit');
    await gate(ORG_ID, 'pgt_00000000000002', 'T1', 'entry');
    await gate(ORG_ID, 'pgt_00000000000003', 'T1', 'contact_readiness', false); // retired
    await gate(ORG_ID, 'pgt_00000000000004', 'T2', 'entry'); // another stage
    await gate(OTHER_ORG_ID, 'pgt_00000000000005', 'T1', 'exit'); // another gym
    await criterion(ORG_ID, 'pgt_00000000000001', 'pgc_00000000000002', 2, { text: 'second' });
    await criterion(ORG_ID, 'pgt_00000000000001', 'pgc_00000000000001', 1, { text: 'first' });
    await criterion(ORG_ID, 'pgt_00000000000001', 'pgc_00000000000003', 3, { text: 'retired', active: false });
    await criterion(ORG_ID, 'pgt_00000000000002', 'pgc_00000000000004', 1, { text: 'entry one' });
    await criterion(ORG_ID, 'pgt_00000000000004', 'pgc_00000000000005', 1, { text: 'T2 only' });
    await criterion(OTHER_ORG_ID, 'pgt_00000000000005', 'pgc_00000000000006', 1, { text: 'other gym' });

    // A scorecard minimum names one real item and one that does not exist: the
    // real one is named, the other is counted as unnamed, and 2.5 stays a number.
    await client.query(
      `insert into pilot.scorecard_items (organization_id, scorecard_item_id, name, definition, scale, status)
       values ($1, 'sci_00000000000001', 'Footwork', 'd', 's', 'OBSERVED')`,
      [ORG_ID],
    );
    await client.query(
      `insert into pilot.pathway_gate_criteria
         (organization_id, criterion_id, gate_id, ordinal, kind, scorecard_item_ids, min_score, contexts, combine, active_flag)
       values ($1, 'pgc_00000000000007', 'pgt_00000000000002', 2, 'scorecard_min',
               array['sci_00000000000001', 'sci_0000000000000f'], 2.5, array['drill', 'live'], 'all', true)`,
      [ORG_ID],
    );

    // An adult with no placement: an empty list, not an error.
    expect((await getAthletePathway(COACH, ADULT_ID)).gates).toEqual([]);

    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T1' });
    const { gates } = await getAthletePathway(COACH, ADULT_ID);
    expect(gates.map((g) => [g.gate_kind, g.criteria.map((c) => c.criterion_text)])).toEqual([
      ['entry', ['entry one', null]],
      ['exit', ['first', 'second']],
    ]);

    expect(gates[0].criteria[1]).toMatchObject({
      kind: 'scorecard_min', scorecard_item_names: ['Footwork'], scorecard_items_unnamed: 1,
      min_score: 2.5, contexts: ['drill', 'live'], combine: 'all',
    });

    // The other gym's admin has no placement here and sees none of this gym's rows.
    await expect(getAthletePathway(OTHER_ADMIN, ADULT_ID)).rejects.toMatchObject({ code: 'PATHWAY_NOT_PERMITTED' });

    // A stage with no gate rows (T2 is another stage; move there and retire its gate).
    await client.query(`update pilot.pathway_gates set active_flag = false where gate_id = 'pgt_00000000000004'`);
    await placeAthleteOnStage({ actor: COACH, athleteId: ADULT_ID, stageKey: 'T2' });
    expect((await getAthletePathway(COACH, ADULT_ID)).gates).toEqual([]);
  });
});
