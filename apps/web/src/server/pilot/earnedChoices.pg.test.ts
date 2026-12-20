// Real PostgreSQL contract test for the athlete's Locker choices (lane FLOORCARD,
// FC-2b; plan docs/current/FLOORCARD_PLAN.md section 3; App Overwatch comment
// 7896013464 on PR 2408). Against the whole schema, including the FC-2a tables:
//
//   1. OUT OR IN THE BAG: an item with no stored choice reads as out (call (b));
//      a write is stored per item, by its own kind and key (change 1);
//   2. ONLY LIVE, EARNED ITEMS OF THIS ATHLETE: anything else is one plain 404
//      and stores nothing (change 2);
//   3. AN IDENTICAL RETRY changes no row and writes no second audit event;
//      a change writes one, field names only (change 1);
//   4. THE READ FOLLOWS THE AWARD: a choice affects display only while its
//      award is live, and resumes if the same award returns (change 6);
//   5. THE FINISHES (comment 7896095822): plank from the start; canvas with
//      the first seal or milestone, hide with the second seal or a coach
//      recognition, brass with the third seal or a confirmed 1% Club
//      membership; a milestone only once its undo window has closed; only
//      this athlete's own, in this gym; read and re-checked on the write by
//      the same SQL (change 3); a finish whose award goes waits, kept;
//   6. THE PIN: one of this athlete's own-words goals, reached or not, or none
//      (change 3, call (c)); the guardian gets its words, never why it matters;
//   7. NO ROW MEANS THE DEFAULTS (FC-2a): writing a default stores nothing;
//   8. TWO REQUESTS AT ONCE, on two connections: one change, one audit event.
//
// Spins up the same disposable, local-only embedded Postgres the other suites
// use. It NEVER connects to production or staging.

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
/** Connections the next transactions take, in order; otherwise the test's own. */
const transactionClients: Client[] = [];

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
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => {
    const client = transactionClients.shift() ?? activeClient;
    if (!client) throw new Error('test bug: no active embedded client');
    await client.query('begin');
    try {
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }),
}));

import {
  RECOGNITION_PAGE_MAX,
  awardMilestone,
  createPersonalGoal,
  createRecognition,
  markPersonalGoalReached,
  undoPersonalGoalReached,
  undoSelfMilestone,
} from './achievements';
import { writeEarnedChoice, type ChoiceWrite } from './earnedChoices';
import { readEarnedItems } from './earnedItems';
import { NotFoundError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-earned-choices-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const TEMPLATE_DB = 'earned_choices_template';

const ORG = 'org-earned-choices';
const COACH = 'acct-choices-coach';
const ATHLETE_ACCOUNT = 'acct-choices-athlete';
const ATHLETE = 'ATH-CHOICES-1';
const OTHER_ATHLETE = 'ATH-CHOICES-2';
// A second gym whose roster gave one of its children the same athlete id.
const OTHER_ORG = 'org-earned-choices-other';
const OTHER_ORG_COACH = 'acct-choices-other-coach';
const MILE = 'conditioning.mile_unbroken';
const WRAPS = 'craft.wraps_own_hands';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let databaseCounter = 0;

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

async function createDatabase(name: string, template?: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(template ? `create database ${name} template ${template}` : `create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The whole schema (in the `all` order) and the people, built once; each test gets a copy. */
async function buildTemplate(): Promise<void> {
  const client = await createDatabase(TEMPLATE_DB);
  try {
    await applyFullSchema(client, { infraDir: INFRA_DIR });
    for (const organizationId of [ORG, OTHER_ORG]) {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [organizationId],
      );
    }
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $4, 'microsoft'), ($2, 'athlete', $4, 'microsoft'), ($3, 'coach', $5, 'microsoft')`,
      [COACH, ATHLETE_ACCOUNT, OTHER_ORG_COACH, ORG, OTHER_ORG],
    );
    for (const [organizationId, athleteId, coachId] of [
      [ORG, ATHLETE, COACH],
      [ORG, OTHER_ATHLETE, COACH],
      [OTHER_ORG, ATHLETE, OTHER_ORG_COACH],
    ]) {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
           emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Choices Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [organizationId, athleteId, coachId],
      );
    }
  } finally {
    await client.end();
  }
}

async function withDatabase(run: (client: Client) => Promise<void>): Promise<void> {
  databaseCounter += 1;
  const client = await createDatabase(`earned_choices_${databaseCounter}`, TEMPLATE_DB);
  activeClient = client;
  try {
    await run(client);
  } finally {
    activeClient = null;
    await client.end();
  }
}

/** Brings the athlete's completed sessions up to `count` (sessions already there are kept). */
async function completedSessions(client: Client, athleteId: string, count: number, organizationId = ORG, completed = true) {
  for (let n = 1; n <= count; n += 1) {
    await client.query(
      `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
         completed_flag, created_at, updated_at)
       values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', '', $5, now(), now())
       on conflict do nothing`,
      [
        organizationId,
        `${athleteId}-${completed ? 's' : 'open'}-${n}`,
        athleteId,
        new Date(Date.UTC(completed ? 2026 : 2025, 8, n)).toISOString().slice(0, 10),
        completed,
      ],
    );
  }
}

/** Moves a milestone mark back in time, as if it had been made `minutes` ago. */
async function markedAgo(client: Client, milestoneKey: string, minutes: number, athleteId = ATHLETE, organizationId = ORG) {
  await client.query(
    `update pilot.athlete_milestones set awarded_at = now() - $4 * interval '1 minute'
     where organization_id = $1 and athlete_id = $2 and milestone_key = $3`,
    [organizationId, athleteId, milestoneKey, minutes],
  );
}

/** Tries canvas, hide and brass in turn (one connection: one at a time); true where the write was taken. */
async function writeFinishes(): Promise<Array<true | 'not found'>> {
  const taken: Array<true | 'not found'> = [];
  for (const finish of ['canvas', 'hide', 'brass'] as const) {
    taken.push(await write({ field: 'finish', finish }).then(() => true as const, (error: unknown) => {
      if (error instanceof NotFoundError) return 'not found' as const;
      throw error;
    }));
  }
  return taken;
}

async function nomination(
  client: Client,
  params: { id: string; status: 'open' | 'confirmed' | 'withdrawn' | 'expired'; athleteId?: string; organizationId?: string },
) {
  await client.query(
    `insert into pilot.one_percent_nominations (organization_id, nomination_id, athlete_id, source,
       nominated_by_account_id, nominated_by_role, nominated_by_display_name, nominator_note, milestone_key,
       status, withdrawal_reason, expires_at, decided_at)
     values ($1, $2, $3, 'coach_nomination', $4, 'coach', 'Coach Choices', 'a private note', null,
       $5, $6, now() + interval '30 days', $7)`,
    [
      params.organizationId ?? ORG,
      params.id,
      params.athleteId ?? ATHLETE,
      params.organizationId === OTHER_ORG ? OTHER_ORG_COACH : COACH,
      params.status,
      params.status === 'withdrawn' ? 'moved away' : null,
      params.status === 'open' ? null : '2026-11-23T18:00:00Z',
    ],
  );
}

async function recognition(athleteId = ATHLETE, organizationId = ORG): Promise<string> {
  const created = await createRecognition({
    organizationId,
    athleteId,
    coachAccountId: organizationId === OTHER_ORG ? OTHER_ORG_COACH : COACH,
    coachDisplayName: 'Coach Choices',
    kind: 'helped_someone',
  });
  return created.recognition_id;
}

function write(choice: ChoiceWrite, athleteId = ATHLETE) {
  return writeEarnedChoice({
    organizationId: ORG, athleteId, actorAccountId: ATHLETE_ACCOUNT, actorRole: 'athlete', write: choice,
  });
}

function item(kind: string, key: string, out: boolean): ChoiceWrite {
  return { field: 'item', kind, key, out } as ChoiceWrite;
}

function read(readerRole: 'athlete' | 'coach' | 'parent' = 'athlete') {
  return readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole });
}

async function refusedWith404(attempt: Promise<unknown>): Promise<void> {
  const error = await attempt.then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(NotFoundError);
  expect((error as NotFoundError).message).toBe('Not found');
}

async function storedRows(client: Client) {
  const display = await client.query(`select count(*)::int as n from pilot.athlete_earned_item_display`);
  const choices = await client.query(`select count(*)::int as n from pilot.athlete_earned_choices`);
  return { display: display.rows[0].n as number, choices: choices.rows[0].n as number };
}

async function auditRows(client: Client) {
  const result = await client.query(
    `select entity_id, details from pilot.audit_events where entity_type = 'athlete_earned_choices' order by audit_id`,
  );
  return result.rows as Array<{ entity_id: string; details: Record<string, unknown> }>;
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
  await buildTemplate();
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

describe('the Locker choices against the real schema (FLOORCARD FC-2b)', () => {
  test('every item reads as out until the athlete puts it in the bag; each kind is stored by its own key', async () => {
    await withDatabase(async () => {
      await completedSessions(activeClient as Client, ATHLETE, 5);
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      const recognitionId = await recognition();
      const goal = await createPersonalGoal({ organizationId: ORG, athleteId: ATHLETE, ownWords: 'Skip for five minutes', setByRole: 'athlete' });
      await markPersonalGoalReached(ORG, goal.goal_id, ATHLETE);
      await nomination(activeClient as Client, { id: 'nom-confirmed', status: 'confirmed' });

      const before = await read();
      for (const list of [before.session_seals, before.milestones, before.recognitions, before.goals_reached, before.one_percent_club]) {
        expect(list.length).toBeGreaterThan(0);
        expect(list.every((entry) => entry.out === true)).toBe(true);
      }

      for (const choice of [
        item('session_seal', '5', false),
        item('milestone', WRAPS, false),
        item('recognition', recognitionId, false),
        item('goal', goal.goal_id, false),
        item('one_percent_club', 'nom-confirmed', false),
      ]) {
        await expect(write(choice)).resolves.toEqual({ changed: true });
      }

      const after = await read();
      expect(after.session_seals.map((seal) => [seal.sessions, seal.out])).toEqual([[5, false], [1, true]]);
      expect(after.milestones.map((entry) => entry.out)).toEqual([false]);
      expect(after.recognitions.map((entry) => entry.out)).toEqual([false]);
      expect(after.goals_reached.map((entry) => entry.out)).toEqual([false]);
      expect(after.one_percent_club.map((entry) => entry.out)).toEqual([false]);

      // Out again, stated explicitly.
      await expect(write(item('milestone', WRAPS, true))).resolves.toEqual({ changed: true });
      expect((await read()).milestones.map((entry) => entry.out)).toEqual([true]);

      // Everyone who may open the Locker sees the same Locker.
      expect((await read('parent')).recognitions.map((entry) => entry.out)).toEqual([false]);
      expect((await read('coach')).session_seals.map((seal) => seal.out)).toEqual([false, true]);
    });
  });

  test('anything that is not a live, earned item of this athlete is one plain 404 and stores nothing', async () => {
    await withDatabase(async (client) => {
      await completedSessions(client, ATHLETE, 12);
      // Sessions that must not count toward this athlete's thirteenth: not completed, another athlete's, another gym's.
      await completedSessions(client, ATHLETE, 1, ORG, false);
      await completedSessions(client, OTHER_ATHLETE, 40);
      await completedSessions(client, ATHLETE, 40, OTHER_ORG);
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self', awardedByAccountId: ATHLETE_ACCOUNT });
      await undoSelfMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, actorAccountId: ATHLETE_ACCOUNT });
      await awardMilestone({ organizationId: ORG, athleteId: OTHER_ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      const othersRecognition = await recognition(OTHER_ATHLETE);
      // The same athlete id in another gym.
      const otherGymRecognition = await recognition(ATHLETE, OTHER_ORG);
      const ownRecognition = await recognition();
      const unreached = await createPersonalGoal({ organizationId: ORG, athleteId: ATHLETE, ownWords: 'Run a mile', setByRole: 'athlete' });
      const undone = await createPersonalGoal({ organizationId: ORG, athleteId: ATHLETE, ownWords: 'Wrap my own hands', setByRole: 'athlete' });
      await markPersonalGoalReached(ORG, undone.goal_id, ATHLETE);
      await undoPersonalGoalReached(ORG, undone.goal_id, ATHLETE);
      await client.query(
        `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, created_at, updated_at)
         values ($1, 'goal-smart', $2, 'Make weight', current_date, 'kg', 'completed', now(), now())`,
        [ORG, ATHLETE],
      );
      await nomination(client, { id: 'nom-open', status: 'open' });
      await nomination(client, { id: 'nom-withdrawn', status: 'withdrawn' });
      await nomination(client, { id: 'nom-expired', status: 'expired' });
      await nomination(client, { id: 'nom-others', status: 'confirmed', athleteId: OTHER_ATHLETE });
      await nomination(client, { id: 'nom-other-gym', status: 'confirmed', organizationId: OTHER_ORG });

      for (const choice of [
        item('session_seal', '13', false), // not crossed: 12 completed sessions here
        item('session_seal', '34', false), // crossed by the other athlete, and by the other gym's child, only
        item('session_seal', '6', false), // no rung of the ladder
        item('milestone', MILE, false), // taken back
        item('milestone', WRAPS, false), // another athlete's
        item('milestone', 'conditioning.not_a_milestone', false),
        item('recognition', othersRecognition, false),
        item('recognition', otherGymRecognition, false),
        item('goal', ownRecognition, false), // a real key under the wrong kind
        item('goal', unreached.goal_id, false), // still being worked on
        item('goal', undone.goal_id, false), // "I did it" taken back
        item('goal', 'goal-smart', false), // a SMART goal is not an own-words goal
        item('one_percent_club', 'nom-open', false),
        item('one_percent_club', 'nom-withdrawn', false),
        item('one_percent_club', 'nom-expired', false),
        item('one_percent_club', 'nom-others', false),
        item('one_percent_club', 'nom-other-gym', false),
      ]) {
        await refusedWith404(write(choice));
      }
      expect(await storedRows(client)).toEqual({ display: 0, choices: 0 });
      expect(await auditRows(client)).toEqual([]);
    });
  });

  test('a recognition older than the page the read gives choices to takes none', async () => {
    await withDatabase(async (client) => {
      await client.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, created_at)
         select $1, 'rec-' || lpad(i::text, 3, '0'), $2, $3, 'Coach Choices', 'good_partner', '',
                timestamptz '2026-01-01 00:00:00+00' + (i * interval '1 second')
         from generate_series(0, $4::int) as i`,
        [ORG, ATHLETE, COACH, RECOGNITION_PAGE_MAX],
      );
      const earned = await read();
      expect(earned.recognitions).toHaveLength(RECOGNITION_PAGE_MAX);
      expect(earned.recognitions.map((entry) => entry.recognition_id)).not.toContain('rec-000');
      await refusedWith404(write(item('recognition', 'rec-000', false)));
      await expect(write(item('recognition', 'rec-001', false))).resolves.toEqual({ changed: true });
      expect((await read()).recognitions.at(-1)).toMatchObject({ recognition_id: 'rec-001', out: false });
    });
  });

  test('a deleted athlete\'s record takes no write, even with a live award', async () => {
    await withDatabase(async (client) => {
      const recognitionId = await recognition();
      await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE]);
      await refusedWith404(write(item('recognition', recognitionId, false)));
      await refusedWith404(write({ field: 'finish', finish: 'plank' }));
      await refusedWith404(write({ field: 'pinned_goal_id', goalId: null }));
      expect(await storedRows(client)).toEqual({ display: 0, choices: 0 });
    });
  });

  test('an identical retry changes nothing and writes no second audit event; each change writes one, field names only', async () => {
    await withDatabase(async (client) => {
      const recognitionId = await recognition();
      const goal = await createPersonalGoal({ organizationId: ORG, athleteId: ATHLETE, ownWords: 'Skip for five minutes', setByRole: 'athlete' });

      // Rows of another athlete here, and of this athlete id in another gym: none is this athlete's row.
      for (const [organizationId, athleteId] of [[ORG, OTHER_ATHLETE], [OTHER_ORG, ATHLETE]]) {
        await client.query(
          `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
           values ($1, $2, 'recognition', $3, false)`,
          [organizationId, athleteId, recognitionId],
        );
        await client.query(`insert into pilot.athlete_earned_choices (organization_id, athlete_id) values ($1, $2)`, [organizationId, athleteId]);
      }

      // No row means the defaults: writing one stores nothing and is no change.
      await expect(write(item('recognition', recognitionId, true))).resolves.toEqual({ changed: false });
      await expect(write({ field: 'finish', finish: 'plank' })).resolves.toEqual({ changed: false });
      await expect(write({ field: 'pinned_goal_id', goalId: null })).resolves.toEqual({ changed: false });
      expect(await storedRows(client)).toEqual({ display: 2, choices: 2 });

      await expect(write(item('recognition', recognitionId, false))).resolves.toEqual({ changed: true });
      await expect(write(item('recognition', recognitionId, false))).resolves.toEqual({ changed: false });
      await expect(write({ field: 'finish', finish: 'hide' })).resolves.toEqual({ changed: true });
      await expect(write({ field: 'finish', finish: 'hide' })).resolves.toEqual({ changed: false });
      await expect(write({ field: 'pinned_goal_id', goalId: goal.goal_id })).resolves.toEqual({ changed: true });
      await expect(write({ field: 'pinned_goal_id', goalId: goal.goal_id })).resolves.toEqual({ changed: false });
      // Once a row exists, a default is a change like any other.
      await expect(write(item('recognition', recognitionId, true))).resolves.toEqual({ changed: true });
      await expect(write({ field: 'pinned_goal_id', goalId: null })).resolves.toEqual({ changed: true });

      expect(await auditRows(client)).toEqual([
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['on_display'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['finish'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['pinned_goal_id'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['on_display'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['pinned_goal_id'] } },
      ]);

      // The finish and the pin are separate fields: neither write touches the other.
      const row = await client.query(
        `select finish, pinned_goal_id from pilot.athlete_earned_choices where organization_id = $1 and athlete_id = $2`,
        [ORG, ATHLETE],
      );
      expect(row.rows).toEqual([{ finish: 'hide', pinned_goal_id: null }]);
    });
  });

  test('two identical requests at once, on two connections: one change, one audit event, no error', async () => {
    await withDatabase(async (client) => {
      const recognitionId = await recognition();
      const second = new Client({ connectionString: connectionStringFor(client.database as string) });
      await second.connect();
      try {
        for (const choice of [item('recognition', recognitionId, false), { field: 'finish', finish: 'hide' } as ChoiceWrite]) {
          transactionClients.push(client, second);
          const results = await Promise.all([write(choice), write(choice)]);
          expect(results.map((result) => result.changed).sort()).toEqual([false, true]);
        }
      } finally {
        transactionClients.length = 0;
        await second.end();
      }
      expect((await auditRows(client)).map((row) => row.details.fields)).toEqual([['on_display'], ['finish']]);
    });
  });

  test('a choice affects display only while its award is live, and resumes when the same award returns', async () => {
    await withDatabase(async (client) => {
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self', awardedByAccountId: ATHLETE_ACCOUNT });
      await write(item('milestone', MILE, false));

      await undoSelfMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, actorAccountId: ATHLETE_ACCOUNT });
      expect((await read()).milestones).toEqual([]);
      // The stored choice stays.
      const stored = await client.query(`select on_display from pilot.athlete_earned_item_display`);
      expect(stored.rows).toEqual([{ on_display: false }]);
      // No new choice for an award that is not live.
      await refusedWith404(write(item('milestone', MILE, true)));

      // The same award comes back (a coach's mark brings the same row back).
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'coach', awardedByAccountId: COACH });
      expect((await read()).milestones.map((entry) => [entry.milestone_key, entry.out])).toEqual([[MILE, false]]);
    });
  });

  test('a stored choice that won a race with an undo still shows nothing for the undone award (the read is authoritative)', async () => {
    await withDatabase(async (client) => {
      const goal = await createPersonalGoal({ organizationId: ORG, athleteId: ATHLETE, ownWords: 'Skip for five minutes', setByRole: 'athlete' });
      // As if the write landed just after the "I did it" was taken back.
      await client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'goal', $3, false)`,
        [ORG, ATHLETE, goal.goal_id],
      );
      await client.query(`insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish) values ($1, $2, 'brass')`, [ORG, ATHLETE]);
      const earned = await read();
      expect(earned.goals_reached).toEqual([]);
      expect([earned.finish, earned.finishes_unlocked, earned.finish_waiting]).toEqual(['plank', ['plank'], true]);
    });
  });

  test('the seals: the first, second and third unlock canvas, hide and brass; a finish whose seal goes waits, kept', async () => {
    await withDatabase(async (client) => {
      expect((await read()).finishes_unlocked).toEqual(['plank']);
      expect(await writeFinishes()).toEqual(['not found', 'not found', 'not found']);

      for (const [sessions, unlocked] of [
        [1, ['plank', 'canvas']],
        [4, ['plank', 'canvas']],
        [5, ['plank', 'canvas', 'hide']],
        [12, ['plank', 'canvas', 'hide']],
        [13, ['plank', 'canvas', 'hide', 'brass']],
      ] as const) {
        await completedSessions(client, ATHLETE, sessions);
        expect((await read()).finishes_unlocked).toEqual(unlocked);
        expect(await writeFinishes()).toEqual(['canvas', 'hide', 'brass'].map((finish) => (unlocked as readonly string[]).includes(finish) || 'not found'));
      }
      expect((await read('parent')).finish).toBe('brass');

      // The thirteenth session is no longer a completed one: plank shows, no new finish, the choice is kept.
      await client.query(`update pilot.sessions set completed_flag = false where organization_id = $1 and session_id = $2`, [ORG, `${ATHLETE}-s-13`]);
      const fell = await read();
      expect([fell.finish, fell.finishes_unlocked, fell.finish_waiting]).toEqual(['plank', ['plank', 'canvas', 'hide'], true]);
      expect((await client.query(`select finish from pilot.athlete_earned_choices`)).rows).toEqual([{ finish: 'brass' }]);

      await client.query(`update pilot.sessions set completed_flag = true where organization_id = $1 and session_id = $2`, [ORG, `${ATHLETE}-s-13`]);
      const back = await read();
      expect([back.finish, back.finish_waiting]).toEqual(['brass', false]);
    });
  });

  test('the awards: a milestone once its undo window has closed, a coach recognition, a confirmed 1% Club membership', async () => {
    await withDatabase(async (client) => {
      // Nothing of this athlete's own, in this gym, unlocks anything.
      await completedSessions(client, ATHLETE, 1, ORG, false);
      await completedSessions(client, OTHER_ATHLETE, 13);
      await completedSessions(client, ATHLETE, 13, OTHER_ORG);
      await awardMilestone({ organizationId: ORG, athleteId: OTHER_ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      await awardMilestone({ organizationId: OTHER_ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: OTHER_ORG_COACH });
      await recognition(OTHER_ATHLETE);
      await recognition(ATHLETE, OTHER_ORG);
      await nomination(client, { id: 'nom-others', status: 'confirmed', athleteId: OTHER_ATHLETE });
      await nomination(client, { id: 'nom-other-gym', status: 'confirmed', organizationId: OTHER_ORG });
      await nomination(client, { id: 'nom-open', status: 'open' });
      await nomination(client, { id: 'nom-withdrawn', status: 'withdrawn' });
      // A mark of the athlete's own, taken back inside its window, then aged: still taken back.
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'self', awardedByAccountId: ATHLETE_ACCOUNT });
      await undoSelfMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, actorAccountId: ATHLETE_ACCOUNT });
      await markedAgo(client, WRAPS, 60);
      expect((await read('coach')).finishes_unlocked).toEqual(['plank']);
      expect(await writeFinishes()).toEqual(['not found', 'not found', 'not found']);

      // The athlete's own mark counts only once it can no longer be taken back.
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self', awardedByAccountId: ATHLETE_ACCOUNT });
      expect((await read()).milestones.map((entry) => entry.milestone_key)).toEqual([MILE]);
      expect((await read()).finishes_unlocked).toEqual(['plank']);
      await markedAgo(client, MILE, 9);
      expect(await writeFinishes()).toEqual(['not found', 'not found', 'not found']);
      await markedAgo(client, MILE, 11);
      expect((await read()).finishes_unlocked).toEqual(['plank', 'canvas']);
      expect(await writeFinishes()).toEqual([true, 'not found', 'not found']);

      await recognition();
      expect((await read()).finishes_unlocked).toEqual(['plank', 'canvas', 'hide']);
      await nomination(client, { id: 'nom-confirmed', status: 'confirmed' });
      expect((await read('parent')).finishes_unlocked).toEqual(['plank', 'canvas', 'hide', 'brass']);
      expect(await writeFinishes()).toEqual([true, true, true]);
    });
  });

  test('a coach\'s milestone counts at once: only the athlete\'s own mark can be taken back', async () => {
    await withDatabase(async () => {
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      expect((await read()).finishes_unlocked).toEqual(['plank', 'canvas']);
      await expect(write({ field: 'finish', finish: 'canvas' })).resolves.toEqual({ changed: true });
    });
  });

  test('the pin: this athlete\'s own-words goal, reached or not, or none; its words only, to every reader', async () => {
    await withDatabase(async (client) => {
      expect((await read()).pinned_goal).toBeNull();
      const goal = await createPersonalGoal({
        organizationId: ORG, athleteId: ATHLETE, ownWords: 'Skip for five minutes', whyItMatters: 'Because I quit last time', setByRole: 'athlete',
      });
      const others = await createPersonalGoal({ organizationId: ORG, athleteId: OTHER_ATHLETE, ownWords: 'Not mine', setByRole: 'athlete' });
      const otherGym = await createPersonalGoal({ organizationId: OTHER_ORG, athleteId: ATHLETE, ownWords: 'Other gym', setByRole: 'athlete' });
      await client.query(
        `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, created_at, updated_at)
         values ($1, 'goal-smart', $2, 'Make weight', current_date, 'kg', 'open', now(), now())`,
        [ORG, ATHLETE],
      );

      for (const goalId of [others.goal_id, otherGym.goal_id, 'goal-smart', 'goal-never-made']) {
        await refusedWith404(write({ field: 'pinned_goal_id', goalId }));
      }

      // Still being worked on: pinned all the same (call (c)); the page words it "Working toward:".
      await expect(write({ field: 'pinned_goal_id', goalId: goal.goal_id })).resolves.toEqual({ changed: true });
      for (const reader of ['athlete', 'coach', 'parent'] as const) {
        expect((await read(reader)).pinned_goal).toEqual({ goal_id: goal.goal_id, title: 'Skip for five minutes', reached: false });
      }
      expect(JSON.stringify(await read('parent'))).not.toContain('Because I quit last time');

      await markPersonalGoalReached(ORG, goal.goal_id, ATHLETE);
      expect((await read()).pinned_goal).toEqual({ goal_id: goal.goal_id, title: 'Skip for five minutes', reached: true });

      // Unpinned.
      await expect(write({ field: 'pinned_goal_id', goalId: null })).resolves.toEqual({ changed: true });
      expect((await read()).pinned_goal).toBeNull();

      // A goal that goes takes the pin with it on the read.
      await write({ field: 'pinned_goal_id', goalId: goal.goal_id });
      await client.query(`delete from pilot.goals where organization_id = $1 and goal_id = $2`, [ORG, goal.goal_id]);
      expect((await read()).pinned_goal).toBeNull();
    });
  });

  test('another athlete\'s choices, or another gym\'s for the same athlete id, never reach this Locker', async () => {
    await withDatabase(async (client) => {
      await completedSessions(client, ATHLETE, 1);
      const recognitionId = await recognition();
      for (const [organizationId, athleteId] of [[OTHER_ORG, ATHLETE], [ORG, OTHER_ATHLETE]]) {
        await client.query(
          `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
           values ($1, $2, 'recognition', $3, false), ($1, $2, 'session_seal', '1', false)`,
          [organizationId, athleteId, recognitionId],
        );
        await client.query(
          `insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish, pinned_goal_id) values ($1, $2, 'hide', 'goal-x')`,
          [organizationId, athleteId],
        );
      }
      const earned = await read();
      expect(earned.recognitions.map((entry) => entry.out)).toEqual([true]);
      expect(earned.session_seals.map((seal) => [seal.sessions, seal.out])).toEqual([[1, true]]);
      // Hide is unlocked here too (a recognition), and still the other rows' 'hide' is not this athlete's choice.
      expect([earned.finish, earned.finishes_unlocked, earned.finish_waiting, earned.pinned_goal]).toEqual(['plank', ['plank', 'canvas', 'hide'], false, null]);
    });
  });
});
