// Real PostgreSQL contract test for readEarnedItems (lane FLOORCARD, FC-1a; plan
// docs/current/FLOORCARD_PLAN.md). What the page shows follows the award, at read time:
//
//   1. SESSION SEALS: one per rung of the ladder the athlete's COMPLETED sessions have crossed,
//      dated by the crossing session; an incomplete session never counts;
//   2. MILESTONES: the athlete's own mark taken back inside the ten minutes (OD-2026-10-17-003)
//      is gone on the next read; a coach's award stays;
//   3. GOALS REACHED: an own-words goal whose "I did it" was taken back is gone; a goal still being
//      worked on was never there; "why it matters" goes to the athlete and the coach, never the
//      guardian (OD-2026-10-12-011);
//   4. RECOGNITIONS: the athlete's, signed with the coach's name, never the account;
//   5. 1% CLUB: only a CONFIRMED membership, never an open, withdrawn or expired nomination, and
//      never the nominator or the votes;
//   6. ONE ATHLETE: nothing of another athlete's reaches the page.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER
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
}));

import {
  awardMilestone,
  createPersonalGoal,
  createRecognition,
  getCoachDisplayName,
  listRecognitionsForAthlete,
  type RecognitionCursor,
  markPersonalGoalReached,
  undoPersonalGoalReached,
  undoSelfMilestone,
} from './achievements';
import { readEarnedItems } from './earnedItems';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-earned-items-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const TEMPLATE_DB = 'earned_items_template';

const ORG = 'org-earned-items';
const COACH = 'acct-earned-coach';
const ATHLETE_ACCOUNT = 'acct-earned-athlete';
const ATHLETE = 'ATH-EARNED-1';
const OTHER_ATHLETE = 'ATH-EARNED-2';
// A second gym whose roster import gave one of its children the same athlete id
// (pilot.athletes is keyed by organization and athlete).
const OTHER_ORG = 'org-earned-items-other';
const OTHER_ORG_COACH = 'acct-earned-other-coach';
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
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [ORG],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $3, 'microsoft'), ($2, 'athlete', $3, 'microsoft')`,
      [COACH, ATHLETE_ACCOUNT, ORG],
    );
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [OTHER_ORG],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [OTHER_ORG_COACH, OTHER_ORG],
    );
    for (const [organizationId, athleteId, coachId] of [
      [ORG, ATHLETE, COACH],
      [ORG, OTHER_ATHLETE, COACH],
      [OTHER_ORG, ATHLETE, OTHER_ORG_COACH],
    ]) {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
           emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Earned Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [organizationId, athleteId, coachId],
      );
    }
  } finally {
    await client.end();
  }
}

async function withDatabase(run: (client: Client) => Promise<void>): Promise<void> {
  databaseCounter += 1;
  const client = await createDatabase(`earned_items_${databaseCounter}`, TEMPLATE_DB);
  activeClient = client;
  try {
    await run(client);
  } finally {
    activeClient = null;
    await client.end();
  }
}

/** One session on a calendar day; completed or not. */
async function session(
  client: Client, athleteId: string, sessionId: string, day: string, completed: boolean, organizationId = ORG,
) {
  await client.query(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
       completed_flag, created_at, updated_at)
     values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', '', $5, now(), now())`,
    [organizationId, sessionId, athleteId, day, completed],
  );
}

/** Day N of a run of consecutive days from 2026-09-01. */
function dayOf(n: number): string {
  const date = new Date(Date.UTC(2026, 8, 1 + n));
  return date.toISOString().slice(0, 10);
}

async function nomination(
  client: Client,
  params: {
    id: string;
    athleteId?: string;
    status: 'open' | 'confirmed' | 'withdrawn' | 'expired';
    organizationId?: string;
    milestoneKey?: string;
  },
) {
  await client.query(
    `insert into pilot.one_percent_nominations (organization_id, nomination_id, athlete_id, source,
       nominated_by_account_id, nominated_by_role, nominated_by_display_name, nominator_note, milestone_key,
       status, withdrawal_reason, expires_at, decided_at)
     values ($1, $2, $3, $8, $4, 'coach', 'Coach Earned', 'a private note', $9,
       $5, $6, now() + interval '30 days', $7)`,
    [
      params.organizationId ?? ORG,
      params.id,
      params.athleteId ?? ATHLETE,
      params.organizationId === OTHER_ORG ? OTHER_ORG_COACH : COACH,
      params.status,
      params.status === 'withdrawn' ? 'moved away' : null,
      params.status === 'open' ? null : '2026-11-23T18:00:00Z',
      params.milestoneKey ? 'milestone_surfaced' : 'coach_nomination',
      params.milestoneKey ?? null,
    ],
  );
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

function read(readerRole: 'athlete' | 'coach' | 'parent' = 'athlete', athleteId = ATHLETE) {
  return readEarnedItems({ organizationId: ORG, athleteId, readerRole });
}

describe('readEarnedItems against the real schema (FLOORCARD FC-1a)', () => {
  test('session seals: completed sessions only, dated by the crossing session', async () => {
    await withDatabase(async (client) => {
      // 14 completed sessions, with an incomplete one the day before each of the 1st, 5th and 13th:
      // if incomplete sessions counted, every crossing would land a day earlier.
      for (let n = 1; n <= 14; n += 1) {
        if (n === 1 || n === 5 || n === 13) await session(client, ATHLETE, `s-skip-${n}`, dayOf(n * 2 - 1), false);
        await session(client, ATHLETE, `s-${String(n).padStart(2, '0')}`, dayOf(n * 2), true);
      }
      // Another athlete's 40 completed sessions must not lend this one a seal.
      for (let n = 1; n <= 40; n += 1) await session(client, OTHER_ATHLETE, `o-${n}`, dayOf(n), true);

      const earned = await read();
      expect(earned.session_seals).toEqual([
        // Out: no stored choice (FC-2b, call (b)).
        { sessions: 13, earned_on: dayOf(26), out: true },
        { sessions: 5, earned_on: dayOf(10), out: true },
        // "Walked in": the first completed session (Q-W A).
        { sessions: 1, earned_on: dayOf(2), out: true },
      ]);

      const other = await read('coach', OTHER_ATHLETE);
      expect(other.session_seals.map((s) => s.sessions)).toEqual([34, 13, 5, 1]);
    });
  });

  test('milestones: an athlete\'s own mark taken back is gone; a coach\'s award stays', async () => {
    await withDatabase(async () => {
      await awardMilestone({
        organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self',
        awardedByAccountId: ATHLETE_ACCOUNT,
      });
      await awardMilestone({
        organizationId: ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach',
        awardedByAccountId: COACH, note: 'Wrapped clean',
      });
      await awardMilestone({
        organizationId: ORG, athleteId: OTHER_ATHLETE, milestoneKey: MILE, awardedByRole: 'coach',
        awardedByAccountId: COACH,
      });

      expect((await read()).milestones.map((m) => m.milestone_key).sort()).toEqual([MILE, WRAPS].sort());

      expect(await undoSelfMilestone({
        organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, actorAccountId: ATHLETE_ACCOUNT,
      })).not.toBeNull();

      const after = await read();
      expect(after.milestones).toEqual([
        expect.objectContaining({
          milestone_key: WRAPS,
          awarded_by_role: 'coach',
          // Signed the way every other screen signs this coach, never with the account.
          coach_display_name: await getCoachDisplayName(ORG, COACH),
          note: 'Wrapped clean',
        }),
      ]);
      expect(JSON.stringify(after)).not.toContain(COACH);
      expect(JSON.stringify(after)).not.toContain(ATHLETE_ACCOUNT);
    });
  });

  test('goals reached: a taken-back "I did it" is gone; why it matters never reaches the guardian', async () => {
    await withDatabase(async () => {
      const reached = await createPersonalGoal({
        organizationId: ORG, athleteId: ATHLETE, ownWords: 'Skip rope for five minutes',
        whyItMatters: 'Because I quit last time', setByRole: 'athlete',
      });
      const slip = await createPersonalGoal({
        organizationId: ORG, athleteId: ATHLETE, ownWords: 'Run a mile', setByRole: 'athlete',
      });
      await createPersonalGoal({
        organizationId: ORG, athleteId: ATHLETE, ownWords: 'Still working on this', setByRole: 'athlete',
      });
      const othersGoal = await createPersonalGoal({
        organizationId: ORG, athleteId: OTHER_ATHLETE, ownWords: 'Somebody else', setByRole: 'athlete',
      });

      expect(await markPersonalGoalReached(ORG, reached.goal_id, ATHLETE)).not.toBeNull();
      expect(await markPersonalGoalReached(ORG, slip.goal_id, ATHLETE)).not.toBeNull();
      expect(await markPersonalGoalReached(ORG, othersGoal.goal_id, OTHER_ATHLETE)).not.toBeNull();
      expect((await read()).goals_reached.map((g) => g.goal_id).sort())
        .toEqual([reached.goal_id, slip.goal_id].sort());

      expect(await undoPersonalGoalReached(ORG, slip.goal_id, ATHLETE)).not.toBeNull();

      const athleteView = await read('athlete');
      expect(athleteView.goals_reached).toEqual([
        expect.objectContaining({
          goal_id: reached.goal_id,
          title: 'Skip rope for five minutes',
          why_it_matters: 'Because I quit last time',
        }),
      ]);
      expect((await read('coach')).goals_reached[0].why_it_matters).toBe('Because I quit last time');

      const guardianView = await read('parent');
      expect(guardianView.goals_reached.map((g) => g.goal_id)).toEqual([reached.goal_id]);
      expect(Object.keys(guardianView.goals_reached[0]).sort()).toEqual(['goal_id', 'out', 'reached_at', 'title']);
      expect(JSON.stringify(guardianView)).not.toContain('Because I quit last time');
    });
  });

  test('recognitions: this athlete\'s, signed with the coach\'s name and never the account', async () => {
    await withDatabase(async () => {
      await createRecognition({
        organizationId: ORG, athleteId: ATHLETE, coachAccountId: COACH, coachDisplayName: 'Coach Earned',
        kind: 'helped_someone', note: 'Held pads for the new kid',
      });
      await createRecognition({
        organizationId: ORG, athleteId: OTHER_ATHLETE, coachAccountId: COACH, coachDisplayName: 'Coach Earned',
        kind: 'good_partner',
      });

      const earned = await read('parent');
      expect(earned.recognitions).toEqual([
        expect.objectContaining({
          coach_display_name: 'Coach Earned', kind: 'helped_someone', note: 'Held pads for the new kid',
        }),
      ]);
      expect(earned.recognitions_capped).toBe(false);
      expect(JSON.stringify(earned)).not.toContain(COACH);
    });
  });

  test('1% Club: only a confirmed membership, with no nominator, note or vote', async () => {
    await withDatabase(async (client) => {
      await nomination(client, { id: 'nom-open', status: 'open' });
      await nomination(client, { id: 'nom-withdrawn', status: 'withdrawn' });
      await nomination(client, { id: 'nom-expired', status: 'expired' });
      await nomination(client, { id: 'nom-confirmed', status: 'confirmed' });
      await nomination(client, { id: 'nom-other-confirmed', athleteId: OTHER_ATHLETE, status: 'confirmed' });

      const earned = await read('parent');
      expect(earned.one_percent_club).toHaveLength(1);
      expect(earned.one_percent_club[0]).toMatchObject({
        nomination_id: 'nom-confirmed', source: 'coach_nomination', milestone_key: null,
      });
      expect(Object.keys(earned.one_percent_club[0]).sort())
        .toEqual(['decided_at', 'milestone_key', 'nomination_id', 'out', 'source']);
      // An ISO instant in UTC, whatever the server's DateStyle.
      expect(earned.one_percent_club[0].decided_at).toBe('2026-11-23T18:00:00.000Z');
      const text = JSON.stringify(earned);
      expect(text).not.toContain('a private note');
      expect(text).not.toContain('Coach Earned');
      expect(text).not.toContain(COACH);
    });
  });

  test('1% Club: a membership raised from a milestone stops naming it once the athlete takes the mark back', async () => {
    await withDatabase(async (client) => {
      await awardMilestone({
        organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, awardedByRole: 'self',
        awardedByAccountId: ATHLETE_ACCOUNT,
      });
      await nomination(client, { id: 'nom-from-mile', status: 'confirmed', milestoneKey: MILE });
      expect((await read()).one_percent_club).toEqual([
        expect.objectContaining({ nomination_id: 'nom-from-mile', source: 'milestone_surfaced', milestone_key: MILE }),
      ]);

      expect(await undoSelfMilestone({
        organizationId: ORG, athleteId: ATHLETE, milestoneKey: MILE, actorAccountId: ATHLETE_ACCOUNT,
      })).not.toBeNull();

      // The membership is permanent; the milestone it names is not shown once it is gone.
      expect((await read()).one_percent_club).toEqual([
        expect.objectContaining({ nomination_id: 'nom-from-mile', source: 'milestone_surfaced', milestone_key: null }),
      ]);
    });
  });

  test('another gym\'s child with the same athlete id lends this athlete nothing', async () => {
    await withDatabase(async (client) => {
      for (let n = 1; n <= 6; n += 1) await session(client, ATHLETE, `x-${n}`, dayOf(n), true, OTHER_ORG);
      await awardMilestone({
        organizationId: OTHER_ORG, athleteId: ATHLETE, milestoneKey: WRAPS, awardedByRole: 'coach',
        awardedByAccountId: OTHER_ORG_COACH,
      });
      await createRecognition({
        organizationId: OTHER_ORG, athleteId: ATHLETE, coachAccountId: OTHER_ORG_COACH,
        coachDisplayName: 'Coach Elsewhere', kind: 'helped_someone',
      });
      const goal = await createPersonalGoal({
        organizationId: OTHER_ORG, athleteId: ATHLETE, ownWords: 'Elsewhere goal', setByRole: 'athlete',
      });
      expect(await markPersonalGoalReached(OTHER_ORG, goal.goal_id, ATHLETE)).not.toBeNull();
      await nomination(client, { id: 'nom-elsewhere', status: 'confirmed', organizationId: OTHER_ORG });

      // The other gym's read sees its own child's record, so the rows are really there.
      const elsewhere = await readEarnedItems({ organizationId: OTHER_ORG, athleteId: ATHLETE, readerRole: 'coach' });
      expect(elsewhere.session_seals.map((s) => s.sessions)).toEqual([5, 1]);
      expect(elsewhere.milestones).toHaveLength(1);
      expect(elsewhere.recognitions).toHaveLength(1);
      expect(elsewhere.goals_reached).toHaveLength(1);
      expect(elsewhere.one_percent_club).toHaveLength(1);

      // This gym's child with the same id has earned none of it.
      expect(await read('coach')).toEqual({
        athlete_id: ATHLETE,
        session_seals: [],
        milestones: [],
        recognitions: [],
        recognitions_capped: false,
        recognitions_next: null,
        goals_reached: [],
        one_percent_club: [],
        // FC-2b: nothing earned unlocks nothing past the starting finish, and nothing is pinned.
        finish: 'plank',
        finishes_unlocked: ['plank'],
        finish_waiting: false,
        pinned_goal: null,
      });
    });
  });

  test('an athlete with nothing yet gets empty lists, not an error and not a zero count', async () => {
    await withDatabase(async () => {
      const earned = await read();
      expect(earned).toEqual({
        athlete_id: ATHLETE,
        session_seals: [],
        milestones: [],
        recognitions: [],
        recognitions_capped: false,
        recognitions_next: null,
        goals_reached: [],
        one_percent_club: [],
        // FC-2b: nothing earned unlocks nothing past the starting finish, and nothing is pinned.
        finish: 'plank',
        finishes_unlocked: ['plank'],
        finish_waiting: false,
        pinned_goal: null,
      });
    });
  });
});

describe('CAPS-2 23F-F8: recognitions past the newest page can be read, by an exact position', () => {
  /** `count` recognitions for one athlete, one second apart, ids rec-000.. newest has the highest number. */
  async function seed(client: Client, organizationId: string, athleteId: string, count: number, prefix = 'rec') {
    await client.query(
      `insert into pilot.recognitions
         (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, created_at)
       select $1, $3 || '-' || lpad(i::text, 3, '0'), $2, $4, 'Coach Earned', 'good_partner', '',
              timestamptz '2026-01-01 00:00:00+00' + (i * interval '1 second')
       from generate_series(0, $5::int - 1) as i`,
      [organizationId, athleteId, prefix, COACH, count],
    );
  }

  async function readAll(athleteId: string, limit: number, between?: () => Promise<void>) {
    const pages: string[][] = [];
    let after: RecognitionCursor | null = null;
    for (let n = 0; n < 12; n += 1) {
      const page = await listRecognitionsForAthlete(ORG, athleteId, limit, after);
      pages.push(page.items.map((row) => row.recognition_id));
      if (!page.next) break;
      after = page.next;
      if (between && n === 0) await between();
    }
    return pages;
  }

  test('130 for one athlete read as 100 and 30, every one once, newest first, never another athlete\'s or gym\'s', async () => {
    await withDatabase(async (client) => {
      await seed(client, ORG, ATHLETE, 130);
      await seed(client, ORG, OTHER_ATHLETE, 40, 'other');
      await seed(client, OTHER_ORG, ATHLETE, 40, 'gym2'); // the same athlete id in another gym

      const pages = await readAll(ATHLETE, 100);

      expect(pages.map((page) => page.length)).toEqual([100, 30]);
      const all = pages.flat();
      expect(new Set(all).size).toBe(130);
      expect(all[0]).toBe('rec-129');
      expect(all[129]).toBe('rec-000');
      expect(all.every((id) => id.startsWith('rec-'))).toBe(true);
      const earned = await read('athlete');
      expect(earned.recognitions).toHaveLength(100);
      expect(earned.recognitions_capped).toBe(true);
      expect(earned.recognitions_next).toEqual({
        created_at: expect.stringContaining('2026-01-01'),
        recognition_id: 'rec-030',
      });
    });
  });

  test('rows that differ only in microseconds, and rows with one instant, page without a skip or a repeat', async () => {
    await withDatabase(async (client) => {
      // Five rows inside one millisecond, three rows at one exact instant.
      await client.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, created_at)
         select $1, 'micro-' || i, $2, $3, 'Coach Earned', 'good_partner', '',
                timestamptz '2026-03-01 12:00:00.123000+00' + (i * interval '1 microsecond')
         from generate_series(1, 5) as i
         union all
         select $1, 'same-' || i, $2, $3, 'Coach Earned', 'good_partner', '', timestamptz '2026-03-01 12:00:00.000000+00'
         from generate_series(1, 3) as i`,
        [ORG, ATHLETE, COACH],
      );

      for (const limit of [1, 2, 3]) {
        const all = (await readAll(ATHLETE, limit)).flat();
        expect(all).toEqual(['micro-5', 'micro-4', 'micro-3', 'micro-2', 'micro-1', 'same-3', 'same-2', 'same-1']);
      }

      // The position is the database's own text, with the microseconds in it.
      const first = await listRecognitionsForAthlete(ORG, ATHLETE, 2);
      expect(first.next?.created_at).toMatch(/\.123004/);
    });
  });

  test('one recognition filed between two pages neither skips a row nor repeats one', async () => {
    await withDatabase(async (client) => {
      await seed(client, ORG, ATHLETE, 25);

      const pages = await readAll(ATHLETE, 10, async () => {
        // Newer than everything read: it lands before the position.
        await client.query(
          `insert into pilot.recognitions
             (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, created_at)
           values ($1, 'late-newest', $2, $3, 'Coach Earned', 'good_partner', '', timestamptz '2026-06-01 00:00:00+00')`,
          [ORG, ATHLETE, COACH],
        );
      });

      const all = pages.flat();
      const seeded = Array.from({ length: 25 }, (_v, i) => `rec-${String(24 - i).padStart(3, '0')}`);
      expect(all).toEqual(seeded);
      expect(all).not.toContain('late-newest');
    });
  });

  test('exactly a page and nothing older has no next; the rows carry no coach account id', async () => {
    await withDatabase(async (client) => {
      await seed(client, ORG, ATHLETE, 20);

      const page = await listRecognitionsForAthlete(ORG, ATHLETE, 20);

      expect(page.items).toHaveLength(20);
      expect(page.next).toBeNull();
      expect(Object.keys(page.items[0]).sort()).toEqual(
        ['athlete_id', 'coach_display_name', 'created_at', 'kind', 'note', 'recognition_id'],
      );
      expect(JSON.stringify(page)).not.toContain(COACH);
    });
  });
});
