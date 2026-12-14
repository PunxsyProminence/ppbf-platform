// Real PostgreSQL-backed contract test for the block-review migration AND for
// the plan-versus-actual evidence read.
//
// The schema is built by applyFullSchema, for the reason its header gives:
// the evidence read touches SEVEN tables this slice does not own, across five
// different migrations, and hand-picking that chain is how a suite ends up
// testing a database that has never existed. The runner-readiness REFUSAL
// case is the one thing applyFullSchema cannot give, so it uses a
// base-schema-only database.
//
// What needs proving that reading SQL cannot prove:
//   * the five human-selected adherence states are a DATABASE fact, and
//     'unknown' is the default -- a coach who has not decided has not decided;
//   * SAYING "delivered with deviations" MEANS SAYING WHAT THEY WERE. The
//     constraint is copied from the intervention ledger and has to bite here
//     too, or an unreviewable judgement is storable;
//   * the table holds no percentage, ratio, score or completion column;
//   * every evidence source actually reads the table it claims to, against
//     real rows -- six SELECTs across seven tables is where a column name is
//     silently wrong and a source quietly returns nothing forever;
//   * a source with nothing in the window returns ZERO rather than throwing,
//     and a zero is a count of records rather than a judgement;
//   * the window is a window: rows outside the block's dates are excluded,
//     and rows belonging to another athlete or another gym never appear;
//   * a review does not survive its block, and does not block the retention
//     purge.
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
}));

import { blockEvidence, listBlockReviews, recordBlockReview } from './blockReview';
import { ValidationError } from './errors';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-block-review-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_block_review_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-block-review-migration.mjs',
);

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-review';
const OTHER_ORG_ID = 'org-elsewhere';
const COACH_ID = 'acct-review-coach';
const OTHER_COACH_ID = 'acct-review-other';
const ATHLETE_ID = 'ath-review-1';
const OTHER_ATHLETE_ID = 'ath-review-2';

// The block's window. Every evidence fixture below is placed relative to
// these two dates on purpose.
const STARTS_ON = '2026-08-01';
const ENDS_ON = '2026-09-30';
const INSIDE = '2026-08-15';
const BEFORE = '2026-07-01';
const AFTER = '2026-11-01';
/* THE TWO INSTANTS THAT TELL THE GYM'S DAY FROM UTC'S, and the only fixtures
   that can. A timestamptz reduced with a bare `::date` resolves in UTC, so:

     LAST_EVENING  -- 8:30pm on the window's LAST day, gym time. Already the
                      NEXT day in UTC, so a UTC cast drops it OUT of a window
                      it belongs in.
     EVE_OF_START  -- 8:30pm the night BEFORE the window opens, gym time.
                      Already the FIRST day in UTC, so a UTC cast pulls it IN
                      to a window it is not part of.

   Written with an explicit zone rather than an offset, so they stay correct
   either side of a daylight-saving change instead of being right only while
   the offset in them happens to be the one in force. */
const LAST_EVENING = '2026-09-30 20:30:00 America/New_York';
const EVE_OF_START = '2026-07-31 20:30:00 America/New_York';
/* An ordinary evening well inside the window, so the plain cases carry a real
   time of day rather than a midnight that only ever meant "this date". */
const INSIDE_EVENING = '2026-08-15 18:00:00 America/New_York';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let baseSchemaSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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

async function emptyDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

async function seededDatabase(name: string): Promise<Client> {
  const client = await emptyDatabase(name);
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
    await client.query(
      `insert into pilot.disciplines
         (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')
       on conflict do nothing`,
      [org],
    );
  }

  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $3, 'microsoft'), ($2, 'coach', $4, 'microsoft')
     on conflict do nothing`,
    [COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $3, 'coach', true), ($2, $4, 'coach', true)
     on conflict do nothing`,
    [COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );

  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, OTHER_ATHLETE_ID, COACH_ID],
    [OTHER_ORG_ID, 'ath-elsewhere', OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Review Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }

  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis,
        starts_on, ends_on, status, created_by_account_id)
     values ($1, 'blk-1', $2, 'Late summer block', 'Round-three work rate.',
             $3::date, $4::date, 'active', $5)
     on conflict do nothing`,
    [ORG_ID, ATHLETE_ID, STARTS_ON, ENDS_ON, COACH_ID],
  );

  activeClient = client;
  return client;
}

/**
 * One row in every evidence source: inside the window for this athlete, plus
 * a decoy outside the window, a decoy for another athlete, and a decoy in
 * another gym wherever the table allows one.
 *
 * The decoys are the point. A read that returned everything, or that dropped
 * its window, would still show 1 for each source against a fixture with only
 * the wanted row -- so each source gets something it must NOT return.
 */
async function seedEvidence(client: Client) {
  // A script and three delivered runs; one linked to the block, two not.
  await client.query(
    `insert into pilot.session_scripts
       (organization_id, script_id, lineage_id, version, name, created_by_account_id)
     values ($1, 'scr-1', 'scr-1', 1, 'Tuesday Technical', $2)
     on conflict do nothing`,
    [ORG_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on)
     values ($1, 'run-linked', 'scr-1', 1, $2, $3::date),
            ($1, 'run-unlinked', 'scr-1', 1, $2, $3::date)
     on conflict do nothing`,
    [ORG_ID, COACH_ID, INSIDE],
  );
  await client.query(
    `insert into pilot.session_run_development_block_links
       (organization_id, run_id, block_id, linked_by_account_id)
     values ($1, 'run-linked', 'blk-1', $2) on conflict do nothing`,
    [ORG_ID, COACH_ID],
  );

  /* Training attempts: one inside, one before, one for the other athlete --
     and the two evening instants that separate the gym's day from UTC's.

     attempted_at is a TIMESTAMPTZ, so these carry a time of day. They used to
     be written as `$4::date`, which stores midnight and therefore only ever
     meant "this date" -- a value no reduction can get wrong, and so a fixture
     that could not tell a correct cast from a broken one. */
  for (const [attemptId, athleteId, when] of [
    ['att-in', ATHLETE_ID, INSIDE_EVENING],
    ['att-before', ATHLETE_ID, `${BEFORE} 18:00:00 America/New_York`],
    ['att-other', OTHER_ATHLETE_ID, INSIDE_EVENING],
    // 8:30pm on the last night of the block. Tomorrow, in UTC.
    ['att-last-evening', ATHLETE_ID, LAST_EVENING],
    // 8:30pm the night before it opened. The first day, in UTC.
    ['att-eve-of-start', ATHLETE_ID, EVE_OF_START],
  ] as const) {
    await client.query(
      `insert into pilot.training_attempts
         (organization_id, attempt_id, athlete_id, context_type, metric_kind,
          achieved_value, attempted_at, recorded_by_account_id)
       values ($1, $2, $3, 'session', 'reps', 8, $4::timestamptz, $5)
       on conflict do nothing`,
      [ORG_ID, attemptId, athleteId, when, COACH_ID],
    );
  }

  /* Activity log: one boxing entry inside the window, one after it, and one
     SCHOOLWORK entry inside it.

     The schoolwork row is the decoy that matters most in this fixture.
     pilot.activity_log is cross-domain -- tutoring, community service and
     work-study hours sit in it beside training -- and every domain a block's
     objectives can name is athletic. A read that counted it would report a
     tutoring session as evidence that a TRAINING plan was carried out: a true
     record answering a question nobody asked, which is the quietest way this
     panel could mislead. */
  for (const [activityId, domain, when] of [
    ['act-in', 'boxing_training', INSIDE],
    ['act-after', 'boxing_training', AFTER],
    ['act-schoolwork', 'schoolwork', INSIDE],
  ] as const) {
    await client.query(
      `insert into pilot.activity_log
         (organization_id, activity_id, person_account_id, athlete_id,
          activity_domain, activity_type, occurred_on, duration_minutes,
          what_was_worked_on, capture_method, recorded_by_role,
          recorded_by_account_id)
       values ($1, $2, $6, $3, $4, 'technical_session', $5::date,
               60, 'Guard recovery', 'coach_override', 'coach', $6)
       on conflict do nothing`,
      [ORG_ID, activityId, ATHLETE_ID, domain, when, COACH_ID],
    );
  }

  /* Assessments: one administered inside the window, one before it, and one
     SCHEDULED AND NEVER ADMINISTERED -- administered_on null, created inside
     the window.

     That third row is the one that matters. Its created_at sits squarely in
     the block, so a read windowed on when the ROW was written would count a
     test nobody has given as evidence that a plan was carried out: the most
     flattering possible way to be wrong about a child's training record. It
     is not evidence the plan was carried out, so it stays out of `recorded`.

     WHERE IT GOES INSTEAD IS DECIDED BY due_on, not by created_at and not by
     the window it happens to be read against. The three unadministered rows
     below are the three cases:

       due inside  -> counted as openInWindow: this window was meant to
                      contain it and does not.
       due after   -> counted nowhere here: it belongs to a later window, and
                      putting it in this one is the per-athlete-total bug
                      this read used to have.
       due null    -> counted nowhere at all: nothing can place it, and a
                      window chosen FOR it rather than BY it is the same
                      defect in a smaller costume. */
  for (const [assessmentId, administeredOn, dueOn] of [
    ['11111111-1111-1111-1111-111111111111', INSIDE, null],
    ['22222222-2222-2222-2222-222222222222', BEFORE, null],
    ['33333333-3333-3333-3333-333333333333', null, INSIDE],
    ['44444444-4444-4444-4444-444444444444', null, AFTER],
    ['55555555-5555-5555-5555-555555555555', null, null],
  ] as const) {
    await client.query(
      `insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessment_type,
          administered_on, due_on, created_at, updated_at)
       values ($1, $2::uuid, $3, 'movement_screen', $4::date, $5::date, $6::date, $6::date)
       on conflict do nothing`,
      [ORG_ID, assessmentId, ATHLETE_ID, administeredOn, dueOn, INSIDE],
    );
  }

  /* Intervention executions: one started inside the window, one before it,
     and one NOT YET STARTED -- actual_start null, created inside the window.
     Same shape and same reason as the assessments above: a plan that has not
     begun is not evidence that it was delivered. Each execution heads its own
     lineage, because idx_intervention_executions_one_current admits only one
     live row per lineage. */
  await client.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, title, target_problem,
        hypothesis, intervention_description, expected_outcome, created_by_account_id)
     values ($1, 'prot-1', 'prot-1', 'Round three work rate',
             'Output falls away in the third.', 'Pacing, not conditioning.',
             'Constrained live rounds with an output floor.',
             'Third-round output holds within ten percent of the first.', $2)
     on conflict do nothing`,
    [ORG_ID, COACH_ID],
  );
  for (const [executionId, actualStart, plannedStart] of [
    ['exec-in', INSIDE_EVENING, null],
    ['exec-before', `${BEFORE} 18:00:00 America/New_York`, null],
    // Started at 8:30pm on the last night of the block -- tomorrow, in UTC.
    ['exec-last-evening', LAST_EVENING, null],
    // Planned inside, never started: what this window was meant to contain.
    ['exec-unstarted', null, INSIDE_EVENING],
    // Planned for a later window: not this window's to report.
    ['exec-planned-after', null, `${AFTER} 18:00:00 America/New_York`],
    // Neither date. Nothing can place it, so nothing does.
    ['exec-unplaceable', null, null],
  ] as const) {
    await client.query(
      `insert into pilot.intervention_executions
         (organization_id, execution_id, lineage_id, athlete_id, protocol_id,
          protocol_version, recorded_by_account_id, adherence, actual_start,
          planned_start, created_at, updated_at)
       values ($1, $2, $2, $3, 'prot-1', 1, $4, 'delivered_as_planned',
               $5::timestamptz, $6::timestamptz, $7::date, $7::date)
       on conflict do nothing`,
      [ORG_ID, executionId, ATHLETE_ID, COACH_ID, actualStart, plannedStart, INSIDE],
    );
  }

  // A session and a coach review of it, windowed on the SESSION's date.
  await client.query(
    `insert into pilot.sessions
       (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
        completed_flag, created_at, updated_at)
     values ($1, 'ses-1', $2, $3::date, 6, 'athlete_post_session_self_report', '',
             true, now(), now())
     on conflict do nothing`,
    [ORG_ID, ATHLETE_ID, INSIDE],
  );
  await client.query(
    `insert into pilot.coach_reviews
       (organization_id, review_id, session_id, coach_id, decision, notes,
        approved_flag, created_at, updated_at)
     values ($1, 'crev-1', 'ses-1', $2, 'approved', '', true, now(), now())
     on conflict do nothing`,
    [ORG_ID, COACH_ID],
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as typeof applyMigrationTransaction;

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
});

afterEach(() => {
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

describe('the judgement the order asked for, and the number it refused', () => {
  test('the five human-selected states are a database fact, and unknown is the default', async () => {
    const client = await seededDatabase('br_vocab');
    try {
      for (const state of [
        'delivered_as_planned', 'under_delivered', 'not_delivered', 'unknown',
      ]) {
        await client.query(
          `insert into pilot.athlete_development_block_reviews
             (organization_id, review_id, block_id, adherence_state, reviewed_by_account_id)
           values ($1, $2, 'blk-1', $3, $4)`,
          [ORG_ID, `rev-${state}`, state, COACH_ID],
        );
      }
      // A state from outside the vocabulary -- including a plausible-sounding
      // one -- is refused by the database, not by a caller remembering.
      await expect(client.query(
        `insert into pilot.athlete_development_block_reviews
           (organization_id, review_id, block_id, adherence_state, reviewed_by_account_id)
         values ($1, 'rev-bad', 'blk-1', 'partially_delivered', $2)`,
        [ORG_ID, COACH_ID],
      )).rejects.toMatchObject({ code: '23514' });

      await client.query(
        `insert into pilot.athlete_development_block_reviews
           (organization_id, review_id, block_id, reviewed_by_account_id)
         values ($1, 'rev-default', 'blk-1', $2)`,
        [ORG_ID, COACH_ID],
      );
      const defaulted = await client.query(
        `select adherence_state from pilot.athlete_development_block_reviews
         where review_id = 'rev-default'`,
      );
      // Not 'not_delivered'. A coach who has not decided has not decided.
      expect(defaulted.rows[0].adherence_state).toBe('unknown');
    } finally {
      await client.end();
    }
  });

  test('saying "delivered with deviations" means saying what they were', async () => {
    const client = await seededDatabase('br_deviations');
    try {
      const insert = (reviewId: string, deviations: string) => client.query(
        `insert into pilot.athlete_development_block_reviews
           (organization_id, review_id, block_id, adherence_state, deviations,
            reviewed_by_account_id)
         values ($1, $2, 'blk-1', 'delivered_with_deviations', $3, $4)`,
        [ORG_ID, reviewId, deviations, COACH_ID],
      );

      await expect(insert('rev-blank', '')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('rev-spaces', '   ')).rejects.toMatchObject({ code: '23514' });
      // The tab case: btrim/1 trims spaces only, so the one-argument spelling
      // would accept this while every JavaScript caller calls it empty.
      await expect(insert('rev-tab', '\t\n')).rejects.toMatchObject({ code: '23514' });

      await insert('rev-ok', 'Dropped the Thursday session two weeks running.');

      // And the rule applies ONLY to that state: an under-delivered block with
      // no deviations text is a legitimate thing to record.
      await client.query(
        `insert into pilot.athlete_development_block_reviews
           (organization_id, review_id, block_id, adherence_state, reviewed_by_account_id)
         values ($1, 'rev-under', 'blk-1', 'under_delivered', $2)`,
        [ORG_ID, COACH_ID],
      );
    } finally {
      await client.end();
    }
  });

  test('the table holds no percentage, ratio, score or completion column', async () => {
    const client = await seededDatabase('br_columns');
    try {
      const columns = await client.query(
        `select column_name from information_schema.columns
         where table_schema = 'pilot' and table_name = 'athlete_development_block_reviews'`,
      );
      const names = columns.rows.map((row) => row.column_name);
      /* The order's own refusal: "Do not invent an adherence percentage." A
         column that could hold one is how it comes back. */
      for (const forbidden of [
        'adherence_percent', 'adherence_pct', 'percent', 'percentage', 'ratio',
        'coverage', 'completion', 'completion_pct', 'score', 'rating', 'grade',
        'sessions_delivered', 'sessions_planned', 'compliance',
      ]) {
        expect(names).not.toContain(forbidden);
      }
      expect(names).toContain('adherence_state');
      expect(names).toContain('next_adjustment');
    } finally {
      await client.end();
    }
  });

  test('a review does not outlive its block, or block the retention purge', async () => {
    const client = await seededDatabase('br_purge');
    try {
      await recordBlockReview({
        organizationId: ORG_ID, blockId: 'blk-1',
        adherenceState: 'delivered_as_planned', reviewedByAccountId: COACH_ID,
      });
      await client.query(
        `update pilot.athletes set deleted_at = now() - interval '3 years'
         where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, ATHLETE_ID],
      );

      // The purge's exact statement. It relies entirely on cascades.
      const purged = await client.query(
        `delete from pilot.athletes
         where deleted_at is not null and deleted_at < (now() - interval '2 years')
         returning athlete_id`,
      );
      expect(purged.rows.map((row) => row.athlete_id)).toEqual([ATHLETE_ID]);

      const reviews = await client.query(
        `select count(*)::int as n from pilot.athlete_development_block_reviews`,
      );
      expect(reviews.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });
});

describe('the module recording a review', () => {
  test('a coach records one, and the words come back exactly as written', async () => {
    const client = await seededDatabase('br_mod_write');
    try {
      const review = await recordBlockReview({
        organizationId: ORG_ID,
        blockId: 'blk-1',
        adherenceState: 'delivered_with_deviations',
        deviations: '  Dropped the Thursday session twice.  ',
        reason: 'Hall was double-booked.',
        whatWorked: 'The Tuesday work held up.',
        whatDidNot: 'Volume never recovered.',
        nextAdjustment: 'Move the second session to Friday.',
        reviewedByAccountId: COACH_ID,
      });

      expect(review).toMatchObject({
        adherence_state: 'delivered_with_deviations',
        deviations: 'Dropped the Thursday session twice.',
        reason: 'Hall was double-booked.',
        what_worked: 'The Tuesday work held up.',
        what_did_not: 'Volume never recovered.',
        next_adjustment: 'Move the second session to Friday.',
        reviewed_by_account_id: COACH_ID,
      });
    } finally {
      await client.end();
    }
  });

  test('an unsound review is refused before it reaches the database', async () => {
    const client = await seededDatabase('br_mod_shape');
    try {
      await expect(recordBlockReview({
        organizationId: ORG_ID, blockId: 'blk-1',
        adherenceState: 'delivered_with_deviations', deviations: '   ',
        reviewedByAccountId: COACH_ID,
      })).rejects.toBeInstanceOf(ValidationError);

      await expect(recordBlockReview({
        organizationId: ORG_ID, blockId: 'blk-1',
        adherenceState: 'mostly_fine' as never, reviewedByAccountId: COACH_ID,
      })).rejects.toBeInstanceOf(ValidationError);

      const rows = await client.query(
        `select count(*)::int as n from pilot.athlete_development_block_reviews`,
      );
      expect(rows.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('reviews accumulate rather than overwrite, newest first', async () => {
    const client = await seededDatabase('br_mod_history');
    try {
      /* A block reviewed mid-way and again at the end has two true readings.
         Showing only the second erases the more useful half -- which is why
         nothing here amends a review in place. */
      await recordBlockReview({
        organizationId: ORG_ID, blockId: 'blk-1',
        adherenceState: 'under_delivered', reason: 'Hall closed for two weeks.',
        reviewedByAccountId: COACH_ID,
      });
      await client.query(
        `update pilot.athlete_development_block_reviews
         set created_at = now() - interval '10 days'`,
      );
      await recordBlockReview({
        organizationId: ORG_ID, blockId: 'blk-1',
        adherenceState: 'delivered_as_planned', reason: 'Recovered in September.',
        reviewedByAccountId: COACH_ID,
      });

      const reviews = await listBlockReviews(ORG_ID, 'blk-1');
      expect(reviews).toHaveLength(2);
      expect(reviews[0].adherence_state).toBe('delivered_as_planned');
      expect(reviews[1].adherence_state).toBe('under_delivered');
      // The earlier judgement is untouched.
      expect(reviews[1].reason).toBe('Hall closed for two weeks.');

      // Another organization's read sees none of it.
      expect(await listBlockReviews(OTHER_ORG_ID, 'blk-1')).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('the evidence read: what was actually recorded', () => {
  test('every source reads its own table, against real rows', async () => {
    const client = await seededDatabase('br_evidence');
    try {
      await seedEvidence(client);

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const by = Object.fromEntries(sources.map((s) => [s.key, s]));

      /* Six SELECTs across seven tables is exactly where a column name is
         silently wrong and a source returns nothing forever. Each is asserted
         to have found its ONE seeded row -- not merely to have not thrown. */
      expect(by.sessions.recorded).toBe(1);
      expect(by.sessions.recent[0]).toMatchObject({ when: INSIDE, detail: 'Tuesday Technical' });
      /* TWO, and the second one is the gym-time case. att-in is an ordinary
         evening well inside the window; att-last-evening is 8:30pm on the
         block's last night, which is already tomorrow in UTC and fell out of
         a window it belongs in while the cast was a bare ::date. */
      expect(by.training_attempts.recorded).toBe(2);
      expect(by.training_attempts.recent.map((entry) => entry.when))
        .toEqual([ENDS_ON, INSIDE]);
      expect(by.training_attempts.recent[1]).toMatchObject({ when: INSIDE, detail: 'session' });
      expect(by.activity_log.recorded).toBe(1);
      expect(by.activity_log.recent[0]).toMatchObject({ when: INSIDE, detail: 'Guard recovery' });
      expect(by.assessments.recorded).toBe(1);
      expect(by.assessments.recent[0]).toMatchObject({ when: INSIDE, detail: 'movement_screen' });
      expect(by.coach_reviews.recorded).toBe(1);
      expect(by.coach_reviews.recent[0]).toMatchObject({ when: INSIDE, detail: 'approved' });
      // Same pair, same reason: one ordinary evening, one on the last night.
      expect(by.intervention_executions.recorded).toBe(2);
      expect(by.intervention_executions.recent.map((entry) => entry.when))
        .toEqual([ENDS_ON, INSIDE]);
      expect(by.intervention_executions.recent[1])
        .toMatchObject({ when: INSIDE, detail: 'delivered_as_planned' });
    } finally {
      await client.end();
    }
  });

  test('a plain session linked to the block is counted and reads as "Plain session" (issue #1523)', async () => {
    const client = await seededDatabase('br_plain');
    try {
      await seedEvidence(client);
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
            run_state, started_at, ended_at)
         values ($1, 'run-plain', null, null, $2, $3::date, 'completed',
                 $3::date + time '17:00', $3::date + time '18:00')`,
        [ORG_ID, COACH_ID, ENDS_ON],
      );
      await client.query(
        `insert into pilot.session_run_development_block_links
           (organization_id, run_id, block_id, linked_by_account_id)
         values ($1, 'run-plain', 'blk-1', $2)`,
        [ORG_ID, COACH_ID],
      );

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const sessions = sources.find((s) => s.key === 'sessions');
      expect(sessions?.recorded).toBe(2);
      expect(sessions?.recent).toEqual([
        expect.objectContaining({ when: ENDS_ON, detail: 'Plain session' }),
        expect.objectContaining({ when: INSIDE, detail: 'Tuesday Technical' }),
      ]);
    } finally {
      await client.end();
    }
  });

  // WEEKONE-1 PR a: a 9:42 PM class on Aug 20 (01:42 UTC on Aug 21), stored by the old writer on
  // the UTC day, reads and sorts as Aug 20; a morning class on Aug 21 stays Aug 21.
  test('a linked session is dated and ordered by its night, not the UTC day', async () => {
    const client = await seededDatabase('br_night');
    try {
      await seedEvidence(client);
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
            run_state, started_at, ended_at)
         values ($1, 'run-a-evening', null, null, $2, '2026-08-21', 'completed', '2026-08-21T01:42:00Z', '2026-08-21T02:40:00Z'),
                ($1, 'run-b-morning', null, null, $2, '2026-08-21', 'completed', '2026-08-21T14:00:00Z', '2026-08-21T15:00:00Z')`,
        [ORG_ID, COACH_ID],
      );
      for (const runId of ['run-a-evening', 'run-b-morning']) {
        await client.query(
          `insert into pilot.session_run_development_block_links
             (organization_id, run_id, block_id, linked_by_account_id)
           values ($1, $2, 'blk-1', $3)`,
          [ORG_ID, runId, COACH_ID],
        );
      }

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const sessions = sources.find((s) => s.key === 'sessions');
      expect(sessions?.recent.map((row) => row.when)).toEqual(['2026-08-21', '2026-08-20', INSIDE]);
    } finally {
      await client.end();
    }
  });

  test('the window is a window, and the athlete is the athlete', async () => {
    const client = await seededDatabase('br_window');
    try {
      await seedEvidence(client);

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const by = Object.fromEntries(sources.map((s) => [s.key, s]));

      /* Each source was seeded with a decoy it must NOT return: an attempt
         before the window and one for another athlete, a boxing activity entry
         after the window AND a schoolwork entry inside it, an assessment and
         an intervention execution before it, and a delivered session that was
         never linked to this block. A read that dropped its filters would
         show more than these. */
      /* TWO in, and the decoys stay out. The sharpest decoy here is
         att-eve-of-start: 8:30pm the night BEFORE the block opened, which is
         already the block's first day in UTC. A bare ::date pulled it in --
         evidence for a window it is not part of -- so this 2 is a 3 the
         moment the gym-time reduction goes. */
      expect(by.training_attempts.recorded).toBe(2);
      /* One, not two. The schoolwork entry sits inside the window, for this
         athlete, and is not evidence about a training plan -- the same rule
         CT-13's reconciled view applies at rank 1, for the same reason. */
      expect(by.activity_log.recorded).toBe(1);
      expect(by.assessments.recorded).toBe(1);
      expect(by.intervention_executions.recorded).toBe(2);
      // The unlinked run is the sessions decoy: this source is scoped by the
      // coach's LINK, not by the date, so a date-scoped read would return 2.
      expect(by.sessions.recorded).toBe(1);

      // Another gym's read of the same block id finds nothing at all.
      const elsewhere = await blockEvidence(OTHER_ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      for (const source of elsewhere) {
        expect([source.key, source.recorded]).toEqual([source.key, 0]);
        // The openInWindow counts are org-scoped too, and their window
        // predicate is not what holds them here -- the tenancy one is.
        expect([source.key, source.openInWindow]).toEqual([source.key, 0]);
      }
    } finally {
      await client.end();
    }
  });

  test('a count is of every row, not of the few it shows', async () => {
    const client = await seededDatabase('br_count');
    try {
      /* SEVEN attempts, against a RECENT_LIMIT of five. The gap is the whole
         test: `recorded` answers "how many are on record" and `recent`
         answers "show me some", and a count quietly capped at the number of
         entries it displays would report seven attempts as five. That is not
         a rendering bug -- it is the surface understating a child's training
         record while looking exactly as authoritative as the truth. A
         mutation that computed the count from the shown slice survived every
         other test here, because nothing else seeded more than five. */
      for (let index = 1; index <= 7; index += 1) {
        await client.query(
          `insert into pilot.training_attempts
             (organization_id, attempt_id, athlete_id, context_type, metric_kind,
              achieved_value, attempted_at, recorded_by_account_id)
           values ($1, $2, $3, 'session', 'reps', 8, $4::timestamptz, $5)`,
          // A real time of day, in the gym's zone. Written as a bare date
          // these were midnight UTC, which is the evening BEFORE in the gym
          // -- so every `when` below came back a day early.
          [ORG_ID, `att-${index}`, ATHLETE_ID,
           `2026-09-0${index} 18:00:00 America/New_York`, COACH_ID],
        );
      }

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const attempts = sources.find((item) => item.key === 'training_attempts');

      expect(attempts?.recorded).toBe(7);
      // Five shown, newest first -- and the count above still says seven.
      expect(attempts?.recent).toHaveLength(5);
      expect(attempts?.recent.map((entry) => entry.when)).toEqual([
        '2026-09-07', '2026-09-06', '2026-09-05', '2026-09-04', '2026-09-03',
      ]);
    } finally {
      await client.end();
    }
  });

  test('an empty record is six zeroes, not an error and not a judgement', async () => {
    const client = await seededDatabase('br_empty');
    try {
      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);

      expect(sources).toHaveLength(6);
      for (const source of sources) {
        expect([source.key, source.recorded]).toEqual([source.key, 0]);
        expect([source.key, source.openInWindow]).toEqual([source.key, 0]);
        expect(source.recent).toEqual([]);
        // The label says "recorded" on every source. A zero means nobody
        // recorded anything -- never that the athlete did not train.
        expect(source.label.toLowerCase()).not.toMatch(/missing|none|gap|neglect|failed/);
      }
    } finally {
      await client.end();
    }
  });

  test('a row with no event date is counted apart, never in and never gone', async () => {
    const client = await seededDatabase('br_undated');
    try {
      await seedEvidence(client);

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const by = Object.fromEntries(sources.map((s) => [s.key, s]));

      /* THE THIRD STATE. pilot.assessments.administered_on is null for a test
         that was scheduled and never given, and
         pilot.intervention_executions.actual_start is null for a plan that
         has not begun. All of these fixtures were CREATED inside the window,
         so a read windowed on created_at would count them -- reporting work
         that has not happened as evidence that a plan was carried out.

         They are also not nothing: the rows exist and a coach looking for
         them should see them. So neither count absorbs the other.

         AND WHICH WINDOW THEY BELONG TO IS DECIDED BY THEIR OWN PLANNED DATE.
         Each source is seeded with three unstarted rows -- one due or planned
         INSIDE this window, one for a LATER window, and one with no planned
         date at all. Only the first is this window's to report. Counted
         without a window, as this read once did, all three would land here
         and every block for this athlete would show the same number. */
      expect(by.assessments.recorded).toBe(1);
      expect(by.assessments.openInWindow).toBe(1);
      expect(by.intervention_executions.recorded).toBe(2);
      expect(by.intervention_executions.openInWindow).toBe(1);

      /* The two that must NOT be here, read back from the database so this
         asserts against rows that exist rather than against a fixture I
         remember writing. Three unadministered assessments are seeded; one is
         counted. */
      const unadministered = await client.query(
        `select count(*)::int as n from pilot.assessments
         where organization_id = $1 and athlete_id = $2 and administered_on is null`,
        [ORG_ID, ATHLETE_ID],
      );
      expect(unadministered.rows[0].n).toBe(3);

      const unstarted = await client.query(
        `select count(*)::int as n from pilot.intervention_executions
         where organization_id = $1 and athlete_id = $2 and actual_start is null`,
        [ORG_ID, ATHLETE_ID],
      );
      expect(unstarted.rows[0].n).toBe(3);

      /* A LATER WINDOW REPORTS ITS OWN. The row due in November is this
         read's proof that the count is per-window rather than per-athlete:
         windowed, it moves; unwindowed, both windows say the same thing. */
      const later = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', '2026-10-01', '2026-12-31');
      const byLater = Object.fromEntries(later.map((item) => [item.key, item]));
      expect(byLater.assessments.openInWindow).toBe(1);
      expect(byLater.assessments.recorded).toBe(0);
      expect(byLater.intervention_executions.openInWindow).toBe(1);

      // The four sources whose event date is NOT NULL can never have one.
      for (const key of ['sessions', 'training_attempts', 'activity_log', 'coach_reviews']) {
        expect([key, by[key].openInWindow]).toEqual([key, 0]);
      }

      // And an openInWindow row is never shown as a dated entry.
      expect(by.assessments.recent.every((entry) => entry.when)).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('a corrected execution is one execution, not two', async () => {
    const client = await seededDatabase('br_corrected');
    try {
      await seedEvidence(client);

      /* What correctExecution leaves behind (interventionExecutions.ts): the
         original stamped superseded, and a new version in the same lineage
         carrying the same dates. Both rows stay in the table for good -- the
         original is the history of the record, not a second delivery.

         One started execution and the one planned-and-unstarted execution are
         each corrected here, so both halves of the read are exercised. */
      for (const [original, adherence] of [
        ['exec-in', 'under_delivered'],
        ['exec-unstarted', 'unknown'],
      ] as const) {
        await client.query(
          `update pilot.intervention_executions set status = 'superseded'
           where organization_id = $1 and execution_id = $2`,
          [ORG_ID, original],
        );
        await client.query(
          `insert into pilot.intervention_executions
             (organization_id, execution_id, lineage_id, version, supersedes_execution_id,
              athlete_id, protocol_id, protocol_version, recorded_by_account_id, adherence,
              actual_start, planned_start, status, correction_reason, created_at, updated_at)
           select organization_id, $3, lineage_id, 2, execution_id,
                  athlete_id, protocol_id, protocol_version, recorded_by_account_id, $4,
                  actual_start, planned_start, 'in_progress', 'logged the wrong adherence', now(), now()
           from pilot.intervention_executions
           where organization_id = $1 and execution_id = $2`,
          [ORG_ID, original, `${original}-v2`, adherence],
        );
      }

      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);
      const by = Object.fromEntries(sources.map((s) => [s.key, s]));

      // Still two started executions and one planned one, exactly as before
      // the corrections -- and the started one reads as its CORRECTED self.
      expect(by.intervention_executions.recorded).toBe(2);
      expect(by.intervention_executions.openInWindow).toBe(1);
      expect(by.intervention_executions.recent.map((entry) => entry.detail))
        .toEqual(['delivered_as_planned', 'under_delivered']);

      // Nothing was removed to get there: four rows across the two lineages.
      const kept = await client.query(
        `select count(*)::int as n from pilot.intervention_executions
         where organization_id = $1 and lineage_id in ('exec-in', 'exec-unstarted')`,
        [ORG_ID],
      );
      expect(kept.rows[0].n).toBe(4);
    } finally {
      await client.end();
    }
  });

  test('nothing in the evidence read computes a ratio or a verdict', async () => {
    const client = await seededDatabase('br_no_verdict');
    try {
      await seedEvidence(client);
      const sources = await blockEvidence(ORG_ID, ATHLETE_ID, 'blk-1', STARTS_ON, ENDS_ON);

      for (const source of sources) {
        const keys = Object.keys(source);
        for (const forbidden of [
          'percent', 'percentage', 'ratio', 'expected', 'planned', 'target',
          'shortfall', 'coverage', 'adherence', 'score', 'verdict', 'status',
        ]) {
          expect([source.key, forbidden, keys.includes(forbidden)])
            .toEqual([source.key, forbidden, false]);
        }
        /* `recorded` is a count of rows and there is no denominator anywhere
           in this shape to divide it by -- which is the structural reason no
           percentage can be assembled from what this returns. */
        expect(typeof source.recorded).toBe('number');
      }
    } finally {
      await client.end();
    }
  });
});

describe('block review runner readiness assertion', () => {
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await emptyDatabase('br_rdy_no');
    try {
      await client.query(baseSchemaSql);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /BLOCK_REVIEW_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await seededDatabase('br_rdy_ok');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
    } finally {
      await client.end();
    }
  });

  test('the readiness gate refuses a table missing the deviations rule', async () => {
    /* Without that constraint a coach can record "delivered with deviations"
       and never say what they were -- an unreviewable judgement, storable.
       The runner checks for it; this proves the check bites rather than
       decorating the query. */
    const client = await seededDatabase('br_rdy_deviations');
    try {
      await client.query(
        `alter table pilot.athlete_development_block_reviews
         drop constraint pilot_adb_reviews_deviations_check`,
      );
      // The migration is idempotent, so `create table if not exists` leaves
      // the weakened table in place -- exactly the state the gate must catch.
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        /BLOCK_REVIEW_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });
});
