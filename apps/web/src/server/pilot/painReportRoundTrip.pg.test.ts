// The write and the read of a child's pain report, against real PostgreSQL.
//
// WHY THIS FILE EXISTS
//   The path is complete and live: AthleteWorkspace posts an observation, the
//   route calls alertCoachToPainReport BEFORE persisting it, that writes a
//   near-miss row and emits a SHADOW event, and CoachWorkspace reads it back
//   through /api/pilot/coach/pain-reports.
//
//   Nothing had ever executed the read against a database. Every existing test
//   mocks flagNearMiss, emitShadowEvent and query, so the strongest assertion
//   in the suite was that the writer was CALLED with the right arguments --
//   not that a row comes back. The two halves live in different modules and
//   meet only through jsonb: painReportAlert.ts writes `trigger` into a
//   metadata object, shadowNearMisses.ts serialises it with JSON.stringify,
//   and the coach's read finds it again with `metadata->>'trigger' = $2`.
//   A mock cannot see that seam at all.
//
//   This is a minor's health information. "The function was called correctly"
//   is not the assertion that matters; "the coach can retrieve it" is.
//
// WHAT IS REAL HERE
//   Everything except the database's address. alertCoachToPainReport runs
//   unmocked, so flagNearMiss's transaction, its audit entry, the automatic
//   escalation for high/critical, and emitShadowEvent all execute. The reads
//   are the same two exported functions the coach route calls.
//
// Spins up the same disposable, local-only embedded Postgres every other
// migration suite uses. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-pain-report-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_pain_report';

// Mirror of MIGRATION_FILES in scripts/pilot-apply-shadow-runtime-migration.mjs.
// pilot.safety_escalations comes from the base schema, which matters here:
// a pain score of 4 or more escalates automatically inside flagNearMiss's
// transaction, so a missing escalations table would fail the WRITE rather
// than the read and disguise which half is broken.
const SHADOW_RUNTIME_MIGRATION_FILES = [
  'pilot_slice_postgres_shadow_runtime_migration.sql',
  'pilot_slice_postgres_shadow_formula_foundation_migration.sql',
  'pilot_slice_postgres_shadow_evidence_migration.sql',
  'pilot_slice_postgres_shadow_job_lease_migration.sql',
  'pilot_slice_postgres_board_role_migration.sql',
  'pilot_slice_postgres_shadow_decision_loop_migration.sql',
  'pilot_slice_postgres_shadow_chunk_embedding_migration.sql',
  // DR-25: the coach list reads the note and review columns.
  'pilot_slice_postgres_pain_report_review_migration.sql',
];

const ORG_A = 'org-pain-a';
const ORG_B = 'org-pain-b';
const COACH_A = 'acct-pain-coach-a';
const COACH_B = 'acct-pain-coach-b';
const ATHLETE_A = 'ATH-PAIN-1';
const ATHLETE_A2 = 'ATH-PAIN-2';
const ATHLETE_B = 'ATH-PAIN-B1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let painReport: typeof import('./formulas/painReportAlert');
let nearMisses: typeof import('./shadowNearMisses');
let db: typeof import('./db');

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

/** One athlete self-reporting pain, exactly as the observations route submits it. */
function report(overrides: {
  organizationId?: string;
  athleteId?: string;
  actorAccountId?: string;
  actorRole?: string;
  value: number;
  location?: string;
  painType?: string;
  observedAt?: string;
}) {
  return painReport.alertCoachToPainReport({
    organizationId: overrides.organizationId ?? ORG_A,
    athleteId: overrides.athleteId ?? ATHLETE_A,
    kind: painReport.PAIN_REPORT_KIND,
    value: overrides.value,
    dimensions: {
      location: overrides.location ?? 'left shoulder',
      painType: overrides.painType ?? 'aching',
    },
    actorAccountId: overrides.actorAccountId ?? COACH_A,
    actorRole: overrides.actorRole ?? 'athlete',
    contextId: 'ctx-pain-round-trip',
    observedAt: overrides.observedAt ?? '2026-08-26T18:30:00.000Z',
  });
}

async function insertOrganization(client: Client, organizationId: string): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [organizationId],
  );
}

async function insertAccount(client: Client, accountId: string, organizationId: string): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
    [accountId, organizationId],
  );
}

async function insertAthlete(
  client: Client,
  organizationId: string,
  athleteId: string,
  fullName: string,
  coachId: string,
): Promise<void> {
  // pilot.athletes declares created_at/updated_at NOT NULL with no defaults.
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, '2012-03-04', 'fly', 'active', 'contact', true, $4, now(), now())`,
    [organizationId, athleteId, fullName, coachId],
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
  for (const file of SHADOW_RUNTIME_MIGRATION_FILES) {
    await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }

  // Two gyms, because the coach read is organization-scoped and a suite with
  // one organization cannot tell a working predicate from a missing one.
  await insertOrganization(migrateClient, ORG_A);
  await insertOrganization(migrateClient, ORG_B);
  await insertAccount(migrateClient, COACH_A, ORG_A);
  await insertAccount(migrateClient, COACH_B, ORG_B);
  await insertAthlete(migrateClient, ORG_A, ATHLETE_A, 'Pain Athlete One', COACH_A);
  await insertAthlete(migrateClient, ORG_A, ATHLETE_A2, 'Pain Athlete Two', COACH_A);
  await insertAthlete(migrateClient, ORG_B, ATHLETE_B, 'Other Gym Athlete', COACH_B);
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  db = await import('./db');
  nearMisses = await import('./shadowNearMisses');
  painReport = await import('./formulas/painReportAlert');
});

afterEach(async () => {
  await db.query('delete from pilot.safety_escalations');
  await db.query('delete from pilot.shadow_near_misses');
  await db.query('delete from pilot.shadow_events');
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();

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

describe('a pain report written by an athlete is retrievable by their coach', () => {
  test('the whole round trip, through both reads the coach route makes', async () => {
    const outcome = await report({ value: 6, location: 'right wrist', painType: 'sharp' });
    expect(outcome).toEqual({ raised: true, severity: 'high' });

    // First read: which athletes have a report at all. The route runs each id
    // past access.ts before asking for any detail, so this half must work on
    // its own.
    const athleteIds = await painReport.listAthletesWithRecentPainReports(ORG_A);
    expect(athleteIds).toEqual([ATHLETE_A]);

    // Second read: the reports themselves, for the ids that survived access.
    const page = await painReport.listPainReportsForAthletes(ORG_A, athleteIds, { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.truncated).toBe(false);
    expect(page.reports).toHaveLength(1);

    const [only] = page.reports;
    expect(only.athleteId).toBe(ATHLETE_A);
    expect(only.athleteName).toBe('Pain Athlete One');
    expect(only.severity).toBe('high');
    expect(only.painScore).toBe(6);
    expect(only.location).toBe('right wrist');
    expect(only.painType).toBe('sharp');
    expect(only.observedAt).toBe('2026-08-26T18:30:00.000Z');
    expect(only.reporter).toBe('athlete');
    expect(only.recordedAt).not.toBeNull();
  });

  test('the second write lands too: the report reaches the coach observation feed', async () => {
    await report({ value: 8 });

    // alertCoachToPainReport writes twice on purpose -- the near miss is the
    // reviewable record, the event is what surfaces it in the feed the coach
    // workspace loads without being told to look. Asserting only the near miss
    // would leave half the contract unmeasured.
    const events = await db.query<{ event_name: string; entity_id: string; payload: Record<string, unknown> }>(
      `select event_name, entity_id, payload from pilot.shadow_events where organization_id = $1`,
      [ORG_A],
    );
    expect(events).toHaveLength(1);
    expect(events[0].event_name).toBe(painReport.PAIN_REPORT_PENDING_REVIEW_EVENT_NAME);
    expect(events[0].entity_id).toBe(ATHLETE_A);
    expect(events[0].payload).toMatchObject({
      athlete_id: ATHLETE_A,
      severity_1_10: 8,
      near_miss_severity: 'critical',
      reporter_role: 'athlete',
    });
  });

  test('a report at 4 or above escalates in the same transaction as the near miss', async () => {
    await report({ value: 7 });

    // flagNearMiss files the escalation inside its own transaction precisely so
    // a report severe enough to escalate cannot commit without one. Read it
    // back rather than trusting the comment.
    const escalations = await db.query<{ source_type: string; severity: string; athlete_id: string }>(
      `select source_type, severity, athlete_id from pilot.safety_escalations where organization_id = $1`,
      [ORG_A],
    );
    expect(escalations).toEqual([
      { source_type: 'near_miss', severity: 'critical', athlete_id: ATHLETE_A },
    ]);
  });
});

describe('the jsonb predicate that separates a pain report from any other near miss', () => {
  test('a hand-flagged near miss is not returned as a pain report', async () => {
    // This is the seam a mock cannot see. painReportAlert.ts puts `trigger`
    // into a metadata object, shadowNearMisses.ts serialises it with
    // JSON.stringify, and the coach read finds it again with
    // `metadata->>'trigger'`. If that predicate stopped discriminating, every
    // near miss in the gym would render on a coach's screen as a child
    // reporting pain -- so prove it excludes as well as includes.
    await nearMisses.flagNearMiss({
      organizationId: ORG_A,
      athleteId: ATHLETE_A2,
      description: 'Sparring intensity above the agreed plan',
      severity: 'high',
      detectedByAccountId: COACH_A,
      detectedByRole: 'coach',
    });
    await report({ value: 5, athleteId: ATHLETE_A });

    const athleteIds = await painReport.listAthletesWithRecentPainReports(ORG_A);
    expect(athleteIds).toEqual([ATHLETE_A]);

    // Ask for BOTH athletes explicitly, so the exclusion is the predicate's
    // doing and not a side effect of the first read having already dropped one.
    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A, ATHLETE_A2], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports.map((row) => row.athleteId)).toEqual([ATHLETE_A]);
  });

  test('a coach reporting on the athlete\'s behalf is labelled as the coach, not the child', async () => {
    await report({ value: 5, actorRole: 'coach' });

    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports[0].reporter).toBe('coach');
  });
});

describe('the window, the ordering and the cap the coach panel depends on', () => {
  test('a report older than the alert window drops out of both reads', async () => {
    const outcome = await report({ value: 5 });
    expect(outcome.raised).toBe(true);

    await db.query(
      `update pilot.shadow_near_misses set created_at = now() - interval '30 days'
       where organization_id = $1`,
      [ORG_A],
    );

    expect(await painReport.listAthletesWithRecentPainReports(ORG_A)).toEqual([]);
    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports).toEqual([]);

    // Widening the window brings the same row back, which is what proves the
    // interval arithmetic is doing the excluding rather than the row being
    // absent.
    const widened = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A], {
      limit: 20,
      windowDays: 90,
      viewerReadsAdminOnlyNotes: false,
    });
    expect(widened.reports).toHaveLength(1);
    expect(await painReport.listAthletesWithRecentPainReports(ORG_A, 90)).toEqual([ATHLETE_A]);
  });

  test('severity outranks recency, so a critical report is never pushed off the end', async () => {
    await report({ value: 2, athleteId: ATHLETE_A });
    await report({ value: 9, athleteId: ATHLETE_A2 });

    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A, ATHLETE_A2], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports.map((row) => [row.severity, row.painScore])).toEqual([
      ['critical', 9],
      ['moderate', 2],
    ]);
  });

  test('a capped list says it is partial rather than reading as the whole set', async () => {
    await report({ value: 5, athleteId: ATHLETE_A });
    await report({ value: 6, athleteId: ATHLETE_A2 });

    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A, ATHLETE_A2], { limit: 1, viewerReadsAdminOnlyNotes: false });
    expect(page.reports).toHaveLength(1);
    expect(page.truncated).toBe(true);

    const full = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A, ATHLETE_A2], { limit: 2, viewerReadsAdminOnlyNotes: false });
    expect(full.reports).toHaveLength(2);
    expect(full.truncated).toBe(false);
  });
});

describe('one gym only', () => {
  test('another gym\'s pain report is invisible, by id and by organization', async () => {
    await report({
      organizationId: ORG_B,
      athleteId: ATHLETE_B,
      actorAccountId: COACH_B,
      value: 9,
    });

    expect(await painReport.listAthletesWithRecentPainReports(ORG_A)).toEqual([]);

    // Naming the other gym's athlete id explicitly is the case that matters:
    // the organization predicate has to refuse it even when the caller asks
    // for it directly.
    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_B], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports).toEqual([]);

    // And the report really was written -- so the empty results above are the
    // scope predicate working, not the write having failed.
    const theirs = await painReport.listPainReportsForAthletes(ORG_B, [ATHLETE_B], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(theirs.reports.map((row) => row.athleteId)).toEqual([ATHLETE_B]);
  });
});

describe('what is not a pain report', () => {
  test('a non-pain observation writes nothing at all', async () => {
    const outcome = await painReport.alertCoachToPainReport({
      organizationId: ORG_A,
      athleteId: ATHLETE_A,
      kind: 'rpe',
      value: 9,
      dimensions: {},
      actorAccountId: COACH_A,
      actorRole: 'athlete',
      contextId: 'ctx-not-pain',
      observedAt: '2026-08-26T18:30:00.000Z',
    });

    expect(outcome).toEqual({ raised: false });
    const rows = await db.query<{ n: string }>(
      `select count(*)::text as n from pilot.shadow_near_misses where organization_id = $1`,
      [ORG_A],
    );
    expect(rows[0].n).toBe('0');
  });
});

/**
 * OBS-1 PR a (REVIEW-3P 19A-F1, Overwatch Q2 A): one pain report raises one
 * coach alert however often it is sent, against a real lock. A retry is the
 * same report from the same account under the same key; the observations
 * route sends its idempotency key as requestKey.
 */
describe('OBS-1: one pain report, one alert, however often it is sent', () => {
  // A disclosure that names no one at the gym (painReportNotes.pg.test.ts's,
  // from shadowDisclosureRoute.pg.test.ts), so the note files an escalation.
  const DISCLOSING_NOTE = 'My dad hits me';

  function send(overrides: { requestKey?: string; note?: string | null; value?: number } = {}) {
    return painReport.alertCoachToPainReport({
      organizationId: ORG_A,
      athleteId: ATHLETE_A,
      kind: painReport.PAIN_REPORT_KIND,
      value: overrides.value ?? 6,
      dimensions: { location: 'left knee', painType: 'sharp', injuryFlag: true },
      actorAccountId: COACH_A,
      actorRole: 'athlete',
      contextId: 'pain_1765400000000',
      observedAt: '2026-12-10T18:00:00.000Z',
      requestKey: overrides.requestKey ?? 'pain_1765400000000-pain_report',
      note: overrides.note ?? null,
    });
  }

  async function written() {
    const nearMissRows = await db.query<{ near_miss_id: string }>(
      `select near_miss_id from pilot.shadow_near_misses where organization_id = $1 and athlete_id = $2`,
      [ORG_A, ATHLETE_A],
    );
    const ids = nearMissRows.map((row) => row.near_miss_id);
    const [events, escalations, noteEscalations, audit] = await Promise.all([
      db.query(`select 1 from pilot.shadow_events where organization_id = $1 and event_name = $2`, [ORG_A, painReport.PAIN_REPORT_PENDING_REVIEW_EVENT_NAME]),
      db.query(`select 1 from pilot.safety_escalations where organization_id = $1 and source_type = 'near_miss'`, [ORG_A]),
      db.query(`select 1 from pilot.safety_escalations where organization_id = $1 and metadata->>'channel' = 'pain_report_note'`, [ORG_A]),
      db.query(`select 1 from pilot.shadow_audit_entries where organization_id = $1 and entity_type = 'near_miss' and entity_id = any($2::text[])`, [ORG_A, ids]),
    ]);
    return {
      nearMisses: ids.length,
      events: events.length,
      escalations: escalations.length,
      noteEscalations: noteEscalations.length,
      auditEntries: audit.length,
    };
  }

  test('the same report sent three times: one near miss, one event, one escalation, one audit entry', async () => {
    expect(await send()).toEqual({ raised: true, severity: 'high' });
    expect(await send()).toEqual({ raised: true, severity: 'high' });
    expect(await send()).toEqual({ raised: true, severity: 'high' });

    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 0, auditEntries: 1 });
    // The coach's list shows it once.
    const page = await painReport.listPainReportsForAthletes(ORG_A, [ATHLETE_A], { limit: 20, viewerReadsAdminOnlyNotes: false });
    expect(page.reports).toHaveLength(1);
  });

  test('five sends at once still raise one alert', async () => {
    const outcomes = await Promise.all([send(), send(), send(), send(), send()]);

    expect(outcomes).toEqual(Array(5).fill({ raised: true, severity: 'high' }));
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 0, auditEntries: 1 });
  });

  test('a different request key, or a different value, is a different report', async () => {
    await send();
    await send({ requestKey: 'pain_1765400000001-pain_report' });
    await send({ value: 7 });

    expect((await written()).nearMisses).toBe(3);
  });

  test('a resend with a different note raises its own alert; the same note again does not', async () => {
    await send({ note: 'clicks when I squat' });
    await send({ note: 'clicks when I squat' });
    expect((await written()).nearMisses).toBe(1);

    await send({ note: 'swells after running' });
    await send({ note: 'swells after running' });
    // Its own near miss and its own feed event (second reviewer, finding 1).
    expect(await written()).toMatchObject({ nearMisses: 2, events: 2, escalations: 2 });
    const notes = await db.query<{ athlete_note: string }>(
      `select athlete_note from pilot.shadow_near_misses where organization_id = $1 order by created_at`,
      [ORG_A],
    );
    expect(notes.map((row) => row.athlete_note)).toEqual(['clicks when I squat', 'swells after running']);
  });

  test('Overwatch condition: a first send that committed its near miss but no note escalation; the retry files exactly one, a second retry none', async () => {
    await send({ note: DISCLOSING_NOTE });
    expect((await written()).noteEscalations).toBe(1);
    // The state the first send leaves when it dies between the near miss's
    // commit and filePainNoteEscalation: the near miss and its note, no
    // note escalation.
    await db.query(`delete from pilot.safety_escalations where organization_id = $1 and metadata->>'channel' = 'pain_report_note'`, [ORG_A]);
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 0, auditEntries: 1 });

    await send({ note: DISCLOSING_NOTE });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 1, auditEntries: 1 });

    await send({ note: DISCLOSING_NOTE });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 1, auditEntries: 1 });

    // The retry's escalation points at the stored near miss and carries no words of the note.
    const [escalation] = await db.query<{ metadata: Record<string, unknown>; reason: string }>(
      `select metadata, reason from pilot.safety_escalations where organization_id = $1 and metadata->>'channel' = 'pain_report_note'`,
      [ORG_A],
    );
    const [nearMiss] = await db.query<{ near_miss_id: string }>(`select near_miss_id from pilot.shadow_near_misses where organization_id = $1`, [ORG_A]);
    expect(escalation!.metadata).toEqual({ channel: 'pain_report_note', near_miss_id: nearMiss!.near_miss_id });
    expect(escalation!.reason).not.toMatch(/dad|hits/i);
  });

  test('19A-F2: an event insert that fails keeps the near miss; the retry writes the event, once', async () => {
    const shadowEvents = await import('./shadowEvents');
    const failing = jest.spyOn(shadowEvents, 'emitShadowEvent').mockRejectedValueOnce(new Error('event insert failed'));
    try {
      await expect(send()).rejects.toBeInstanceOf(painReport.PainReportAlertIncompleteError);
      expect(await written()).toEqual({ nearMisses: 1, events: 0, escalations: 1, noteEscalations: 0, auditEntries: 1 });
    } finally {
      failing.mockRestore();
    }

    expect(await send()).toEqual({ raised: true, severity: 'high' });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 0, auditEntries: 1 });
    expect(await send()).toEqual({ raised: true, severity: 'high' });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 0, auditEntries: 1 });
  });

  test('19A-F2: a real database error on the event insert rolls back to its savepoint, and the near miss still commits', async () => {
    // Every new pain-report event is refused by the database itself while this constraint stands.
    await db.query(`alter table pilot.shadow_events add constraint obs1_refuse_pain_event
                    check (event_name <> 'SHADOW_ATHLETE_PAIN_REPORT_PENDING_REVIEW') not valid`);
    try {
      await expect(send({ note: DISCLOSING_NOTE })).rejects.toBeInstanceOf(painReport.PainReportAlertIncompleteError);
      // The near miss, its note, its automatic escalation and the note's escalation all committed.
      expect(await written()).toEqual({ nearMisses: 1, events: 0, escalations: 1, noteEscalations: 1, auditEntries: 1 });
    } finally {
      await db.query('alter table pilot.shadow_events drop constraint obs1_refuse_pain_event');
    }

    expect(await send({ note: DISCLOSING_NOTE })).toEqual({ raised: true, severity: 'high' });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 1, auditEntries: 1 });
  });

  // Another server instance has its own in-process queue, so only the
  // database try-lock keeps two instances from both filing (rework reviewer A,
  // finding 2). Here a separate connection plays the other instance.
  test('another instance holding the note escalation lock: this retry files none; once it lets go, the next retry files exactly one', async () => {
    await send({ note: DISCLOSING_NOTE });
    await db.query(`delete from pilot.safety_escalations where organization_id = $1 and metadata->>'channel' = 'pain_report_note'`, [ORG_A]);
    const [nearMiss] = await db.query<{ near_miss_id: string }>(`select near_miss_id from pilot.shadow_near_misses where organization_id = $1`, [ORG_A]);

    const otherInstance = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await otherInstance.connect();
    try {
      await otherInstance.query('begin');
      await otherInstance.query(
        `select pg_advisory_xact_lock(hashtextextended('pilot.pain_report_note_escalation|' || $1 || '|' || $2, 0))`,
        [ORG_A, nearMiss!.near_miss_id],
      );

      await send({ note: DISCLOSING_NOTE });
      expect((await written()).noteEscalations).toBe(0);

      await otherInstance.query('rollback');
    } finally {
      await otherInstance.end();
    }

    await send({ note: DISCLOSING_NOTE });
    await send({ note: DISCLOSING_NOTE });
    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 1, auditEntries: 1 });
  });

  test('three sends at once with a disclosing note file one note escalation', async () => {
    await Promise.all([send({ note: DISCLOSING_NOTE }), send({ note: DISCLOSING_NOTE }), send({ note: DISCLOSING_NOTE })]);

    expect(await written()).toEqual({ nearMisses: 1, events: 1, escalations: 1, noteEscalations: 1, auditEntries: 1 });
  });

  // More disclosing reports at once than the pool has connections (db.ts:
  // max 10, no acquire timeout). Each note escalation check holds one
  // connection while its filing takes another; run side by side they hung
  // the pool for good (first reviewer, finding 1). One at a time, they finish.
  test('sixteen different disclosing reports at once all finish, each with one note escalation', async () => {
    await Promise.all(Array.from({ length: 16 }, (_, i) => send({ note: DISCLOSING_NOTE, requestKey: `pool-${i}` })));

    expect(await written()).toMatchObject({ nearMisses: 16, events: 16, noteEscalations: 16 });
  }, 30_000);
});
