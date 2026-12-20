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
//   5. LADDER A: plank from the start; canvas, hide and brass each with the
//      first live award of their kind; re-checked on the write (change 3);
//   6. THE PIN: one of this athlete's own-words goals, reached or not, or none
//      (change 3, call (c)); the guardian gets its words, never why it matters.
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
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('begin');
    try {
      const result = await fn(activeClient);
      await activeClient.query('commit');
      return result;
    } catch (error) {
      await activeClient.query('rollback');
      throw error;
    }
  }),
}));

import {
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

async function completedSessions(client: Client, athleteId: string, count: number, organizationId = ORG) {
  for (let n = 1; n <= count; n += 1) {
    await client.query(
      `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
         completed_flag, created_at, updated_at)
       values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', '', true, now(), now())`,
      [organizationId, `${athleteId}-s-${n}`, athleteId, new Date(Date.UTC(2026, 8, n)).toISOString().slice(0, 10)],
    );
  }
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
      await completedSessions(client, ATHLETE, 5);
      await completedSessions(client, OTHER_ATHLETE, 40);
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
        item('session_seal', '13', false), // not crossed: 5 sessions
        item('session_seal', '34', false), // crossed by the other athlete only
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

      await expect(write(item('recognition', recognitionId, false))).resolves.toEqual({ changed: true });
      await expect(write(item('recognition', recognitionId, false))).resolves.toEqual({ changed: false });
      await expect(write({ field: 'finish', finish: 'hide' })).resolves.toEqual({ changed: true });
      await expect(write({ field: 'finish', finish: 'hide' })).resolves.toEqual({ changed: false });
      await expect(write({ field: 'pinned_goal_id', goalId: goal.goal_id })).resolves.toEqual({ changed: true });
      await expect(write({ field: 'pinned_goal_id', goalId: goal.goal_id })).resolves.toEqual({ changed: false });

      expect(await auditRows(client)).toEqual([
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['on_display'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['finish'] } },
        { entity_id: ATHLETE, details: { athlete_id: ATHLETE, fields: ['pinned_goal_id'] } },
      ]);

      // The finish and the pin are separate fields: neither write touches the other.
      const row = await client.query(`select finish, pinned_goal_id from pilot.athlete_earned_choices`);
      expect(row.rows).toEqual([{ finish: 'hide', pinned_goal_id: goal.goal_id }]);
    });
  });

  test('a choice affects display only while its award is live, and resumes when the same award returns', async () => {
    await withDatabase(async (client) => {
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self', awardedByAccountId: ATHLETE_ACCOUNT });
      await write(item('milestone', MILE, false));
      await write({ field: 'finish', finish: 'canvas' });
      expect((await read()).finish).toBe('canvas');

      await undoSelfMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, actorAccountId: ATHLETE_ACCOUNT });
      const undone = await read();
      expect(undone.milestones).toEqual([]);
      // The finish it unlocked falls back on display; the stored choices stay.
      expect(undone.finish).toBe('plank');
      expect(undone.finishes_unlocked).toEqual(['plank']);
      const stored = await client.query(
        `select (select on_display from pilot.athlete_earned_item_display) as on_display,
                (select finish from pilot.athlete_earned_choices) as finish`,
      );
      expect(stored.rows).toEqual([{ on_display: false, finish: 'canvas' }]);
      // No new choice for an award that is not live.
      await refusedWith404(write(item('milestone', MILE, true)));

      // The same award comes back (a coach's mark brings the same row back).
      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'coach', awardedByAccountId: COACH });
      const back = await read();
      expect(back.milestones.map((entry) => [entry.milestone_key, entry.out])).toEqual([[MILE, false]]);
      expect(back.finish).toBe('canvas');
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
      expect(earned.finish).toBe('plank');
      expect(earned.finishes_unlocked).toEqual(['plank']);
    });
  });

  test('ladder A: each finish is chosen only once the first live award of its kind is there', async () => {
    await withDatabase(async (client) => {
      expect((await read()).finishes_unlocked).toEqual(['plank']);
      await expect(write({ field: 'finish', finish: 'plank' })).resolves.toEqual({ changed: true });
      for (const finish of ['canvas', 'hide', 'brass'] as const) {
        await refusedWith404(write({ field: 'finish', finish }));
      }

      // An open nomination and another athlete's awards unlock nothing here.
      await nomination(client, { id: 'nom-open', status: 'open' });
      await awardMilestone({ organizationId: ORG, athleteId: OTHER_ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      await recognition(OTHER_ATHLETE);
      await recognition(ATHLETE, OTHER_ORG);
      await nomination(client, { id: 'nom-other-gym', status: 'confirmed', organizationId: OTHER_ORG });
      expect((await read()).finishes_unlocked).toEqual(['plank']);
      await refusedWith404(write({ field: 'finish', finish: 'brass' }));

      await awardMilestone({ organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach', awardedByAccountId: COACH });
      expect((await read()).finishes_unlocked).toEqual(['plank', 'canvas']);
      await expect(write({ field: 'finish', finish: 'canvas' })).resolves.toEqual({ changed: true });

      await recognition();
      expect((await read()).finishes_unlocked).toEqual(['plank', 'canvas', 'hide']);
      await expect(write({ field: 'finish', finish: 'hide' })).resolves.toEqual({ changed: true });

      await nomination(client, { id: 'nom-confirmed', status: 'confirmed' });
      const all = await read('parent');
      expect(all.finishes_unlocked).toEqual(['plank', 'canvas', 'hide', 'brass']);
      await expect(write({ field: 'finish', finish: 'brass' })).resolves.toEqual({ changed: true });
      expect((await read('parent')).finish).toBe('brass');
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

  test('another gym\'s choices for the same athlete id never reach this Locker', async () => {
    await withDatabase(async (client) => {
      const recognitionId = await recognition();
      await client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'recognition', $3, false)`,
        [OTHER_ORG, ATHLETE, recognitionId],
      );
      await client.query(`insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish) values ($1, $2, 'hide')`, [OTHER_ORG, ATHLETE]);
      const earned = await read();
      expect(earned.recognitions.map((entry) => entry.out)).toEqual([true]);
      expect(earned.finish).toBe('plank');
    });
  });
});
