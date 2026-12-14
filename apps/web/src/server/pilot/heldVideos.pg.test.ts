// Real PostgreSQL-backed test for the review screen's two views (VIDREVIEW-1
// PR a; heldVideos.ts).
//
// './db' is mocked to route into an embedded server, so listHeldVideos runs its
// production SQL against real rows. Decisions are written by the production
// reviewVideoSessionScan, and a coach's release by the same update the
// release route runs, so the test fails if those writes stop recording what
// the predicates read.
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs/promises';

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
}));

import { listHeldVideos, type HeldVideoRow } from './heldVideos';
import { countRefusedTeamClips, listRefusedTeamClips } from './refusedTeamClips';
import { reviewVideoSessionScan } from './videoSessions';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-held-videos-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-gym';
const OTHER_ORG = 'org-elsewhere';
const COACH = 'acct-coach';
const ADMIN = 'acct-admin';
const ATHLETE = 'ath-1';
const GONE_ATHLETE = 'ath-gone';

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

interface VideoFixture {
  id: string;
  organizationId?: string;
  athleteId?: string | null;
  status: string;
  scanState: string;
  scanDetail?: Record<string, unknown>;
  createdAt: string;
}

async function insertVideo(client: Client, video: VideoFixture): Promise<void> {
  await client.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path,
        file_name, file_size_bytes, mime_type, status, scan_state, scan_detail, created_at)
     values ($1, $2, $3, $4, $1, 'blob/' || $1, $1 || '.mp4', 1024, 'video/mp4', $5, $6, $7::jsonb, $8::timestamptz)`,
    [
      video.id,
      video.organizationId ?? ORG,
      COACH,
      video.athleteId ?? null,
      video.status,
      video.scanState,
      JSON.stringify(video.scanDetail ?? {}),
      video.createdAt,
    ],
  );
}


beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });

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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(() => { activeClient = null; });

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

async function seededDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, 'coach@ppbf.test', 'coach', $3, 'microsoft'),
            ($2, 'admin@ppbf.test', 'organization_admin', $3, 'microsoft')`,
    [COACH, ADMIN, ORG],
  );
  for (const [athleteId, fullName] of [[ATHLETE, 'Scanned Athlete'], [GONE_ATHLETE, 'Gone Athlete']]) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class,
         gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, '2011-05-06', 'fly', 'active', 'contact', true, $4, now(), now())`,
      [ORG, athleteId, fullName, COACH],
    );
  }
  await client.query(
    `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
    [ORG, GONE_ATHLETE],
  );

  activeClient = client;
  return client;
}

function decide(videoSessionId: string, decision: 'approve' | 'block', priorScanState: string, notes?: string) {
  return reviewVideoSessionScan({
    organizationId: ORG,
    videoSessionId,
    decision,
    priorScanState,
    reviewedByAccountId: ADMIN,
    reviewedByRole: 'organization_admin',
    notes,
  });
}

/** The coach's release, as video/[videoId]/release writes it: ready, scan_state left as it was. */
async function release(client: Client, videoSessionId: string, scanState: string) {
  const result = await client.query(
    `update pilot.video_sessions
       set status = 'ready', updated_at = now()
       where video_session_id = $1 and organization_id = $2 and status = 'quarantined'
         and scan_state = $3
       returning status`,
    [videoSessionId, ORG, scanState],
  );
  expect(result.rowCount).toBe(1);
}

const ids = (rows: HeldVideoRow[]) => rows.map((row) => row.video_session_id);

describe('the review views: held film read by the server', () => {
  test('a held video older than 60 newer ready ones is waiting for a decision', async () => {
    const client = await seededDatabase('hv_old');
    try {
      await insertVideo(client, { id: 'v-held-old', athleteId: ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-01T00:00:00Z' });
      for (let index = 0; index < 60; index += 1) {
        await insertVideo(client, { id: `v-ready-${index}`, athleteId: ATHLETE, status: 'ready', scanState: 'passed', createdAt: `2026-02-01T00:${String(index).padStart(2, '0')}:00Z` });
      }
      const waiting = await listHeldVideos(ORG, 'waiting', 100);
      expect(ids(waiting.rows)).toEqual(['v-held-old']);
      expect(waiting.hasMore).toBe(false);
      expect(waiting.rows[0]!.athlete_name).toBe('Scanned Athlete');
    } finally {
      await client.end();
    }
  });

  test('every held clip is in exactly one view; released, approved, archived, infected and foreign ones in neither', async () => {
    const client = await seededDatabase('hv_partition');
    try {
      const fixtures: VideoFixture[] = [
        { id: 'v-unsure', athleteId: ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-01' },
        // Refused by the content screen, no human_review: NULL decision must count as not blocked.
        { id: 'v-refused-athlete', athleteId: ATHLETE, status: 'quarantined', scanState: 'blocked', createdAt: '2026-01-02' },
        { id: 'v-refused-team', status: 'quarantined', scanState: 'blocked', createdAt: '2026-01-03' },
        { id: 'v-scanning', status: 'quarantined', scanState: 'scanning', createdAt: '2026-01-04' },
        { id: 'v-to-block', athleteId: ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-05' },
        { id: 'v-to-block-team', status: 'quarantined', scanState: 'blocked', createdAt: '2026-01-06' },
        { id: 'v-to-approve', athleteId: ATHLETE, status: 'quarantined', scanState: 'blocked', createdAt: '2026-01-07' },
        { id: 'v-to-release', athleteId: ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-08' },
        { id: 'v-infected', status: 'infected', scanState: 'infected', createdAt: '2026-01-09' },
        { id: 'v-archived', status: 'archived', scanState: 'blocked', createdAt: '2026-01-10' },
        { id: 'v-ready', athleteId: ATHLETE, status: 'ready', scanState: 'passed', createdAt: '2026-01-11' },
        { id: 'v-foreign', organizationId: OTHER_ORG, status: 'quarantined', scanState: 'blocked', createdAt: '2026-01-12' },
        { id: 'v-gone-athlete', athleteId: GONE_ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-13' },
      ];
      for (const video of fixtures) await insertVideo(client, video);

      expect(await decide('v-to-block', 'block', 'needs_human_review', 'Wrong gym in frame')).not.toBeNull();
      expect(await decide('v-to-block-team', 'block', 'blocked')).not.toBeNull();
      expect(await decide('v-to-approve', 'approve', 'blocked')).not.toBeNull();
      await release(client, 'v-to-release', 'needs_human_review');

      const waiting = await listHeldVideos(ORG, 'waiting', 100);
      const blocked = await listHeldVideos(ORG, 'blocked_by_person', 100);

      expect(ids(waiting.rows)).toEqual(['v-unsure', 'v-refused-athlete', 'v-refused-team', 'v-scanning']);
      expect(ids(blocked.rows).sort()).toEqual(['v-to-block', 'v-to-block-team']);
      // Exactly one view each.
      expect(ids(waiting.rows).filter((id) => ids(blocked.rows).includes(id))).toEqual([]);

      const byPerson = blocked.rows.find((row) => row.video_session_id === 'v-to-block')!;
      expect(byPerson.human_review_by).toBe(ADMIN);
      expect(byPerson.human_review_notes).toBe('Wrong gym in frame');
      expect(Number.isNaN(Date.parse(byPerson.human_review_at ?? ''))).toBe(false);
      expect(byPerson.athlete_name).toBe('Scanned Athlete');
      const team = blocked.rows.find((row) => row.video_session_id === 'v-to-block-team')!;
      expect(team.athlete_id).toBeNull();
      expect(team.athlete_name).toBeNull();
      expect(team.human_review_notes).toBeNull();

      // The other organization sees only its own.
      expect(ids((await listHeldVideos(OTHER_ORG, 'waiting', 100)).rows)).toEqual(['v-foreign']);

      // The badge's set and count do not move: the team clip still undecided, and only it.
      expect(await countRefusedTeamClips(ORG)).toBe(1);
      expect((await listRefusedTeamClips(ORG, 101)).map((row) => row.video_session_id)).toEqual(['v-refused-team']);
    } finally {
      await client.end();
    }
  });

  test('a released clip that still says needs_human_review is in neither view', async () => {
    const client = await seededDatabase('hv_released');
    try {
      await insertVideo(client, { id: 'v-released', athleteId: ATHLETE, status: 'quarantined', scanState: 'needs_human_review', createdAt: '2026-01-01' });
      await release(client, 'v-released', 'needs_human_review');
      const row = await client.query(`select status, scan_state from pilot.video_sessions where video_session_id = 'v-released'`);
      expect(row.rows[0]).toEqual({ status: 'ready', scan_state: 'needs_human_review' });
      expect((await listHeldVideos(ORG, 'waiting', 100)).rows).toEqual([]);
      expect((await listHeldVideos(ORG, 'blocked_by_person', 100)).rows).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('cut at the limit: the oldest waiting are kept and it says there are more; blocked is newest decision first', async () => {
    const client = await seededDatabase('hv_cut');
    try {
      for (let index = 0; index < 102; index += 1) {
        await insertVideo(client, {
          id: `v-wait-${String(index).padStart(3, '0')}`,
          status: 'quarantined',
          scanState: 'needs_human_review',
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        });
      }
      const waiting = await listHeldVideos(ORG, 'waiting', 100);
      expect(waiting.rows).toHaveLength(100);
      expect(waiting.hasMore).toBe(true);
      expect(waiting.rows[0]!.video_session_id).toBe('v-wait-000');
      expect(waiting.rows[99]!.video_session_id).toBe('v-wait-099');

      await decide('v-wait-005', 'block', 'needs_human_review');
      await new Promise((resolve) => setTimeout(resolve, 5));
      await decide('v-wait-001', 'block', 'needs_human_review');
      const blocked = await listHeldVideos(ORG, 'blocked_by_person', 1);
      expect(ids(blocked.rows)).toEqual(['v-wait-001']);
      expect(blocked.hasMore).toBe(true);
      const afterBlocks = await listHeldVideos(ORG, 'waiting', 100);
      expect(afterBlocks.hasMore).toBe(false);
      expect(afterBlocks.rows).toHaveLength(100);
    } finally {
      await client.end();
    }
  });
});
