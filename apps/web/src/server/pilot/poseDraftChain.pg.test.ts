// Real PostgreSQL proof of ALGO-POSE-SLICE-6 (PR #3141; PLAN parts 1 to 3, GO 8154060519): the pose chain end to end, through
// the routes. Design section 7.2's positive control runs from registered run files to `emerging` on the knowledge ladder, with
// the coach pair calibrated by the draft taps alone, and every refusal of the chain leaves no reading, tier or ladder row
// behind: each is compared, row by row, before and after (trace).
//
// Every id, name, hash and clip is made up, and every athlete is invented: two of them under 18, with an invented guardian's
// consent. The control's clips carry the real registered hashes of the six synthetic test clips (poseDrafts/registered.ts), given
// to stand-in files by one hash spy, as slice 3c's suite does. Only the session lookup, the blob download and that hash are
// replaced, and the registered clip list gains this suite's own made-up clips (outside the control); the real list and model
// stay in it. Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to production or
// staging: the staging address below is only read by lock 1, after the pool is already on the local server, which is checked.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import nodeCrypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import * as draftRoute from '../../../app/api/pilot/coach/behaviour-drafts/[draftId]/route';
import * as draftsRoute from '../../../app/api/pilot/coach/behaviour-drafts/route';
import * as keysRoute from '../../../app/api/pilot/coach/behaviour-keys/route';
import * as reportsRoute from '../../../app/api/pilot/coach/behaviour-observations/route';
import * as patternsRoute from '../../../app/api/pilot/coach/behaviour-patterns/route';
import * as knowledgeRoute from '../../../app/api/pilot/shadow/knowledge-projection/route';
import * as feedRoute from '../../../app/api/pilot/shadow/observation-projection/route';
import type { PilotPrincipal } from './auth';
import { downloadPilotVideoFile } from './blob';
import { BODY_POINTS_0_4 } from './calibration/ontology';
import { closePool, query } from './db';
import { requirePrincipal } from './http';
import { lastClosedReviewPoint, writePatternSnapshots } from './knowledgeLadderWriter';
import { ratifyLearningPolicy } from './learningPolicies';
import { APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from './learningPolicyApprovedV1';
import { evaluatePatternStanding } from './patternStanding';
import { REGISTERED_CLIPS } from './poseDrafts/registered';

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));
jest.mock('./blob', () => ({ ...jest.requireActual('./blob'), downloadPilotVideoFile: jest.fn() }));
// The real six clips and the real model; the fixture clips outside the control are pushed below.
jest.mock('./poseDrafts/registered', () => {
  const real = jest.requireActual('./poseDrafts/registered');
  return { REGISTERED_CLIPS: [...real.REGISTERED_CLIPS], REGISTERED_MODELS: [...real.REGISTERED_MODELS] };
});
const signedIn = jest.mocked(requirePrincipal);
const download = jest.mocked(downloadPilotVideoFile);
const REAL = jest.requireActual<typeof import('./poseDrafts/registered')>('./poseDrafts/registered');
const MODEL = REAL.REGISTERED_MODELS[0];
const CONTROL_CLIPS = REAL.REGISTERED_CLIPS.slice(0, 3); // the adult set, 01 to 03

jest.setTimeout(240_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-pose-draft-chain-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_pose_draft_chain';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

type Row = Record<string, unknown>;
const ORG = 'org-pc-1';
const OTHER_ORG = 'org-pc-2';
const as = (accountId: string, role: string, organizationId = ORG, athleteId: string | null = null) => (
  { accountId, role, organizationId, athleteId, sessionToken: 'token', authProvider: 'microsoft' }) as unknown as PilotPrincipal;
const ADMIN = as('acct-pc-admin', 'organization_admin');
const SECOND_ADMIN = as('acct-pc-admin-b', 'organization_admin');
const GONE_ADMIN = as('acct-pc-admin-gone', 'organization_admin');
const COACH_A = as('acct-pc-coach-a', 'coach');
const COACH_B = as('acct-pc-coach-b', 'coach');
const LAPSED = as('acct-pc-lapsed', 'coach');
const SWITCHED_OFF = as('acct-pc-off', 'coach');
const FAR_ADMIN = as('acct-pc-far', 'organization_admin', OTHER_ORG);
/** YOUTH's guardian, who signed YOUTH's consent. */
const PARENT = as('acct-pc-parent', 'parent');
/** The control's athlete: an adult, with their own signed consent covering video. */
const ADULT = 'ath-pc-adult';
/** Group C's athlete: under 18, with their guardian's signed consent covering video. */
const YOUTH = 'ath-pc-youth';
/** Under 18, with one guardian whose signed consent covers video, but for inside R17c and section E. */
const OTHER = 'ath-pc-other';
const ATHLETE_LOGIN = as('acct-pc-adult', 'athlete', ORG, ADULT);
const KEY = 'bk_fixture_pc';
const KEY_C = 'bk_fixture_pc_c';
const LABELS: Record<string, string> = { [KEY]: 'Fixture chain behaviour', [KEY_C]: 'Fixture group C behaviour' };
const ON = { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' };
const STAGING = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgres://nobody:none@ppbf-pg-staging-0.postgres.database.azure.com:5432/ppbf_staging',
  PPBF_POSE_DRAFT_TEST_ATHLETES: [ADULT, YOUTH, OTHER].map((athlete) => `${ORG}/${athlete}`).join(', '),
};
// Fixed instants (Q1 A): 18:00 UTC on three gym days, the first and last exactly 7 days apart; Group C's day; the review day.
const FILMED = ['2026-11-30', '2026-12-03', '2026-12-07'].map((day) => `${day}T18:00:00.000Z`);
const FILMED_C = '2026-12-05T18:00:00.000Z';
const REVIEW_DAY = '2026-12-08';
const REVIEW = lastClosedReviewPoint(new Date('2026-12-09T17:00:00.000Z'))!;
// Design 7.2: in jabs 3, 8, 15, 20, 27 and 31 of the 36 the rear glove is not at the chin. The altered copy of the third run
// file reads its chances 3 and 7 (jabs 27 and 31) as shown.
const NOT_SHOWN = new Set([3, 8, 15, 20, 27, 31]);
const truth = (clip: number, chance: number) => (NOT_SHOWN.has(12 * clip + chance) ? 'counterexample' : 'occurrence');
const ALTERED = [3, 7];

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
const connectionString = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
async function connect(database = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(database) });
  await client.connect();
  return client;
}
/** The app's own pool is on the local test server (S6R-06): built once, from the setting at that moment (db.ts). */
async function poolIsLocal(): Promise<void> {
  expect(await query('select current_database() as db, inet_server_port() as port')).toEqual([{ db: DB_NAME, port }]);
}

// ---- Clips, run files and the one hash spy -----------------------------------------------------------------------------
const hashOf = nodeCrypto.createHash;
const sha256 = (data: Buffer | string) => hashOf('sha256').update(data).digest('hex');
const stored = new Map<string, Buffer>();
/** Stand-in bytes, and the registered hash each one is given. Nothing else is hashed differently. */
const standIns = new Map<Buffer, string>();
let made = 0;
async function video(athlete: string, recordedAt: string, registered?: string) {
  made += 1;
  const id = `video-pc-${made}`;
  const bytes = Buffer.from(`made-up clip ${made}`);
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status, recorded_at)
     values ($1, $2, $3, $4, 'Fixture clip', 'path/' || $1, 'clip.mp4', 1024, 'video/mp4', 'ready', $5)`, [id, ORG, COACH_A.accountId, athlete, recordedAt],
  );
  stored.set(`path/${id}`, bytes);
  if (registered) standIns.set(bytes, registered);
  const hash = registered ?? sha256(bytes);
  if (!registered) (REGISTERED_CLIPS as string[]).push(hash);
  return { id, hash };
}
type Reading = 'shown' | 'not_shown';
/** A run file of the registered model, one chance per reading: the rear glove above the chin when shown, below it when not. */
function runFile(hash: string, readings: Reading[], change: (file: Row) => void = () => {}): string {
  const moment = (pts: number, gloveY: number) => ({
    crop_cx: 320, crop_cy: 240, crop_side: 200, frame_pts_ms: pts,
    points: BODY_POINTS_0_4.map((point) => ({ point, state: 'placed', x: 0.5, y: point === 'right_glove' ? gloveY : 0.5, p_visible: 0.9 })),
  });
  const chance = (start: number, gloveY: number) => ({
    start_ms: start, middle_ms: start + 100, end_ms: start + 200, punch_type: 'lead_straight', lead_side: 'orthodox',
    moments: { start: moment(start, 0.5), middle: moment(start + 100, gloveY), end: moment(start + 200, 0.5) },
  });
  const file: Row = {
    format: 'ppbf-pose-run-1',
    model: { ...MODEL, precision: 'fp32', evidence: {}, visible_threshold: 0.5, input_size: 192, point_order: 'BODY_POINTS_0_4', decode: 'argmax+quarter-cell' },
    ontology_version: 'boxing-ontology-0.5', synthetic: true, altered: false,
    clip: { sha256: hash, width: 640, height: 480, length_ms: 1000 * (readings.length + 1) },
    crop_from: 'truth', chances_from: 'generator', outside_count: 0,
    chances: readings.map((reading, i) => chance(1000 * (i + 1), reading === 'shown' ? 0.4 : 0.6)),
  };
  change(file);
  return JSON.stringify(file);
}
/** The control's run file of clip k (0 to 2): the truth, but on the altered copy of the third. */
const controlReadings = (k: number): Reading[] => Array.from({ length: 12 }, (_, i) => (
  truth(k, i + 1) === 'occurrence' || (k === 2 && ALTERED.includes(i + 1)) ? 'shown' : 'not_shown'));

// ---- The routes, as somebody ---------------------------------------------------------------------------------------------
async function ask(who: PilotPrincipal, call: () => Promise<Response>) {
  signedIn.mockResolvedValue(who);
  const response = await call();
  const sent = await response.text();
  return { status: response.status, sent, body: JSON.parse(sent) };
}
const request = (url: string, method = 'GET', body?: unknown) => new NextRequest(`http://localhost/api/pilot/${url}`, {
  method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
});
const at = (draftId: string) => ({ params: Promise.resolve({ draftId }) });
const list = (who: PilotPrincipal) => ask(who, () => draftsRoute.GET(request('coach/behaviour-drafts')));
const read = (who: PilotPrincipal, id: string) => ask(who, () => draftRoute.GET(request(`coach/behaviour-drafts/${id}`), at(id)));
const act = (who: PilotPrincipal, id: string, body: unknown) => ask(who, () => draftRoute.PATCH(request(`coach/behaviour-drafts/${id}`, 'PATCH', body), at(id)));
const tap = (who: PilotPrincipal, id: string, chance: number, polarity = 'occurrence') => act(who, id, { action: 'tap', chance, polarity });
const close = (who: PilotPrincipal, id: string, evenIfOneReader: boolean) => act(who, id, { action: 'close', evenIfOneReader });
const make = (who: PilotPrincipal, clip: { id: string }, run: string, over: Row = {}) => ask(who, () => draftsRoute.POST(request('coach/behaviour-drafts', 'POST', {
  runFile: run, videoSessionId: clip.id, athleteId: ADULT, behaviourKey: KEY, attemptContext: 'film_study', taskConstraint: 'controlled', ...over,
})));
const retire = (who: PilotPrincipal, behaviourKey: string) => ask(who, () => keysRoute.PATCH(request('coach/behaviour-keys', 'PATCH', { behaviourKey, status: 'retired' })));
const reportsOf = (who: PilotPrincipal, athlete: string) => ask(who, () => reportsRoute.GET(request(`coach/behaviour-observations?athleteId=${athlete}`)));
const review = (who: PilotPrincipal, athlete: string) => ask(who, () => patternsRoute.GET(request(`coach/behaviour-patterns?athleteId=${athlete}&reviewDate=${REVIEW_DAY}`)));
const feed = (who: PilotPrincipal) => ask(who, () => feedRoute.POST(request('shadow/observation-projection', 'POST', {})));
const knowledge = (who: PilotPrincipal) => ask(who, () => knowledgeRoute.POST(request('shadow/knowledge-projection', 'POST', {})));
const standing = (athleteId: string, behaviourKey: string) => evaluatePatternStanding({ organizationId: ORG, athleteId, behaviourKey, asOf: REVIEW.asOf });
const ladder = (athleteId: string, behaviourKey: string) => writePatternSnapshots({ organizationId: ORG, athleteId, behaviourKeys: [behaviourKey], asOf: REVIEW.asOf }, { env: ON });
const behaviourOf = (answer: { body: { behaviours: Row[] } }, key: string) => answer.body.behaviours.filter((row) => row.behaviourKey === key);
const keyReports = (answer: { body: { observations: Row[] } }, key: string) => answer.body.observations.filter((row) => row.behaviour_key === key);

// ---- trace(): every row a refusal could leave behind, and what the reports and the pattern review say (section F) ---------
const TABLES = [
  'behaviour_observations_drafts', 'behaviour_observations_draft_chances', 'behaviour_observations', 'behaviour_keys', 'audit_events',
  'shadow_events', 'shadow_telemetry_events', 'knowledge_ladder_snapshots', 'knowledge_ladder_supersessions',
] as const;
type Table = typeof TABLES[number];
interface Trace { rows: Record<Table, string[]>; answers: Row }
async function trace(): Promise<Trace> {
  const rows = {} as Record<Table, string[]>;
  for (const table of TABLES) rows[table] = (await db.query<{ row: string }>(`select to_jsonb(t)::text as row from pilot.${table} t order by 1`)).rows.map(({ row }) => row);
  const answers: Row = {};
  for (const athlete of [ADULT, YOUTH]) {
    const [reports, said] = [await reportsOf(ADMIN, athlete), await review(ADMIN, athlete)];
    expect([reports.status, said.status]).toEqual([200, 200]); // or two equal errors would pass as "nothing changed"
    answers[athlete] = { reports: reports.body, review: said.body };
  }
  return { rows, answers };
}
/** The rows each table lost and gained, as stored. */
function changes(before: Trace, after: Trace): Partial<Record<Table, { gone: Row[]; added: Row[] }>> {
  const out: Partial<Record<Table, { gone: Row[]; added: Row[] }>> = {};
  for (const table of TABLES) {
    const [was, now] = [new Set(before.rows[table]), new Set(after.rows[table])];
    const gone = before.rows[table].filter((row) => !now.has(row)).map((row) => JSON.parse(row) as Row);
    const added = after.rows[table].filter((row) => !was.has(row)).map((row) => JSON.parse(row) as Row);
    if (gone.length > 0 || added.length > 0) out[table] = { gone, added };
  }
  return out;
}
/**
 * A refusal: its exact answer, and nothing anywhere changed. `first`, when given, runs after the baseline and before the
 * attempt: a block applied there must not change what the tables, the reports route or the pattern review show.
 */
async function refusedWith(expected: { status: number; body: Row }, attempt: () => Promise<{ status: number; body: Row }>, first?: () => Promise<unknown>): Promise<Trace> {
  const before = await trace();
  await first?.();
  const answer = await attempt();
  expect([answer.status, answer.body]).toEqual([expected.status, expected.body]);
  const after = await trace();
  expect(changes(before, after)).toEqual({});
  expect(after.answers).toEqual(before.answers);
  return before;
}
/** The three rows an end of a draft writes: its audit row and the audit's two copies (audit.ts). */
const endRows = (draftId: string, actor: PilotPrincipal, stopped: boolean) => {
  const details = { closed: true, stopped };
  return {
    audit_events: { gone: [], added: [expect.objectContaining({ event_type: 'update', entity_type: 'behaviour_draft', entity_id: draftId, actor_account_id: actor.accountId, details })] },
    shadow_events: { gone: [], added: [expect.objectContaining({ event_name: 'SHADOW_AUDIT_UPDATE_BEHAVIOUR_DRAFT', entity_id: draftId, actor_account_id: actor.accountId, payload: { event_type: 'update', details } })] },
    shadow_telemetry_events: { gone: [], added: [expect.objectContaining({ metric_name: 'shadow.audit.update', actor_account_id: actor.accountId, dimensions: { entity_type: 'behaviour_draft' } })] },
  };
};
const draftRow = async (id: string) => (await db.query<Row>('select to_jsonb(d) as row from pilot.behaviour_observations_drafts d where draft_id = $1', [id])).rows[0].row as Row;

const consent = (athlete: string, parentId: string, status: 'signed' | 'withdrawn', coversVideo: boolean) => db.query(
  `insert into pilot.waivers (organization_id, waiver_id, athlete_id, parent_id, waiver_type, signed_by_name, signed_by_role, signed_at, consent_version, status, covers_video)
   values ($1, gen_random_uuid(), $2, $3, 'photo_media', 'Fixture Guardian', 'parent', clock_timestamp(), 'v1', $4, $5)`, [ORG, athlete, parentId, status, coversVideo],
);

beforeAll(async () => {
  port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  server = spawn(process.execPath, [path.join(SCRIPTS, 'test-embedded-pg-server.mjs'), DATA_DIR, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    lines.on('line', (line) => {
      if (!line.includes('EMBEDDED_PG_READY')) return;
      lines.close();
      server.stdout.resume(); // or its log fills the pipe and Postgres blocks
      resolve();
    });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const admin = await connect('postgres');
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = await connect();
  const helper = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client, opts: object) => Promise<unknown>)(db, { infraDir: path.resolve(__dirname, '../../../../../infra/azure') });

  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG]);
  const guardians = [as('acct-pc-guardian-other', 'parent'), as('acct-pc-guardian-new', 'parent')];
  for (const { accountId, role, organizationId } of [ADMIN, SECOND_ADMIN, GONE_ADMIN, COACH_A, COACH_B, LAPSED, SWITCHED_OFF, FAR_ADMIN, PARENT, ...guardians]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, organizationId]);
    await db.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)', [accountId, organizationId, role, accountId !== LAPSED.accountId]);
  }
  await db.query('update pilot.accounts set active_flag = false where account_id = $1', [SWITCHED_OFF.accountId]);
  for (const [parentId, account] of [['parent-pc', PARENT.accountId], ['parent-pc-other', guardians[0].accountId], ['parent-pc-new', guardians[1].accountId]]) {
    await db.query(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, 'Fixture Guardian')`, [ORG, parentId, account]);
  }
  for (const [athlete, dob] of [[ADULT, '1996-04-03'], [YOUTH, '2014-04-03'], [OTHER, '2013-04-03']]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', $3, 'fixture', 'active', 'Fixture', true, $4, now(), now())`, [ORG, athlete, dob, COACH_A.accountId],
    );
  }
  for (const [parentId, athlete] of [['parent-pc', YOUTH], ['parent-pc-other', OTHER]]) {
    await db.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, $2, $3, 'mother')`, [ORG, parentId, athlete]);
    await consent(athlete, parentId, 'signed', true);
  }
  await db.query(`insert into pilot.accounts (account_id, role, organization_id, athlete_id, auth_provider) values ($1, 'athlete', $2, $3, 'microsoft')`, [ATHLETE_LOGIN.accountId, ORG, ADULT]);
  // The adult's own decision (OD-2026-10-08-015), as the merged suite records it.
  await db.query(
    `insert into pilot.waivers (organization_id, waiver_id, athlete_id, parent_id, waiver_type, signed_by_name, signed_by_role, signed_at, consent_version, status, covers_video, recorded_by_account_id)
     values ($1, gen_random_uuid(), $2, null, 'photo_media', 'Fixture Adult', 'athlete_self', clock_timestamp(), 'v1', 'signed', true, $3)`, [ORG, ADULT, ATHLETE_LOGIN.accountId],
  );
  for (const key of [KEY, KEY_C]) {
    await db.query(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, $3, 'SK-JAB-01', $4)`, [ORG, key, LABELS[key], COACH_A.accountId]);
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  await poolIsLocal(); // the pool is now on the local server, whatever lock 1 reads later
  for (const [who, athlete] of [[PARENT, YOUTH], [ATHLETE_LOGIN, ADULT]] as const) {
    const [row] = await query<{ id: string }>(
      `insert into pilot.shadow_events (organization_id, event_name, entity_type, entity_id, payload)
       values ($1, 'SHADOW_ATHLETE_TEST_EVENT', 'athlete', $2, '{}'::jsonb) returning shadow_event_id::text as id`, [ORG, athlete]);
    ownEvent[who.accountId] = row.id;
  }
  for (const [kind, parameters] of [['pattern_formation', APPROVED_PATTERN_FORMATION_V1], ['observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1]] as const) {
    await ratifyLearningPolicy({ organizationId: ORG, kind, parameters, citations: APPROVED_CITATIONS_V1[kind], ratifiedByAccountId: ADMIN.accountId, ratifiedByRole: 'organization_admin' });
  }
  Object.assign(process.env, STAGING);
  download.mockImplementation(async (blobPath) => stored.get(blobPath)!);
  // One spy, for the whole suite (S6-08): a stand-in's bytes answer its registered hash, in hex, and nothing else changes.
  jest.spyOn(nodeCrypto, 'createHash').mockImplementation((...args) => {
    const hasher = hashOf(...args);
    const [update, digest] = [hasher.update.bind(hasher), hasher.digest.bind(hasher)] as unknown as [(...a: unknown[]) => unknown, (...a: unknown[]) => unknown];
    let [given, inputs] = [undefined as string | undefined, 0];
    Object.assign(hasher, {
      // Only a stand-in that is the hasher's one input: anything hashed with it, or after it, gets its real hash.
      update: (data: unknown, ...rest: unknown[]) => { inputs += 1; given = inputs === 1 ? standIns.get(data as Buffer) : undefined; update(data, ...rest); return hasher; },
      digest: (...rest: unknown[]) => (given !== undefined && rest[0] === 'hex' ? given : digest(...rest)),
    });
    return hasher;
  });
});

afterAll(async () => {
  jest.restoreAllMocks();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  if (!server || server.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
});

const NOT_OPEN = { status: 403, body: { error: 'Pose drafts are not open here.' } };
/** R5, lock 1: production's app name, none, and a database that is not staging's (the pool stays on the local server). */
const OFF_STAGING = [['CONTAINER_APP_NAME', 'app-ppbf-production'], ['CONTAINER_APP_NAME', undefined], ['AZURE_POSTGRES_CONNECTION_STRING', 'local']] as const;
async function offStaging(setting: string, value: string | undefined, run: () => Promise<void>): Promise<void> {
  const before = process.env[setting];
  if (value === undefined) delete process.env[setting]; else process.env[setting] = value === 'local' ? connectionString(DB_NAME) : value;
  try {
    await run();
  } finally {
    process.env[setting] = before;
  }
  await poolIsLocal();
}
/** The two consent refusals' words (guardianConsent.ts:235; videoPlaybackConsent.ts:282), each for one guardian. */
const UNSIGNED_GUARDIAN = "Blocked: guardian media consent is missing or withdrawn for 1 of this athlete's guardians. Every guardian must have a current, signed photo/video consent on file before this can be approved.";
const WITHDRAWN_GUARDIAN = "Blocked: 1 of this athlete's guardians has withdrawn media consent. Video of this athlete cannot be played back while a withdrawal stands. That is a decision on file, not missing paperwork -- only a newly signed consent from that guardian restores playback.";
const STAFF_ONLY = { status: 403, body: { error: 'Only staff of this gym can use a draft.' } };
const ADMINS_ONLY = { status: 403, body: { error: 'Only an organization admin of this gym can make or withdraw a draft.' } };
const NOT_HERE = { status: 400, body: { error: 'That draft is not in this gym.' } };
const WRONG_ROLE = { status: 403, body: { error: 'Forbidden: role not allowed' } };
const invalid = (error: string) => ({ status: 400, body: { error } });

// The control's state, step to step.
const clips: { id: string; hash: string }[] = [];
const runs: string[] = [];
const control: string[] = [];
let wrongDraft = '';
const tapsOf = async (draftIds: string[]) => (await db.query<{ observation_id: string }>(
  'select observation_id::text from pilot.behaviour_observations where draft_id = any($1::uuid[])', [draftIds])).rows.map((row) => row.observation_id).sort();

/** What the parent and the athlete are sent before any draft exists: C14 holds their answers to it. */
const unseen: Record<string, Row[]> = {};
/**
 * One event each family reader may see, about their own athlete (R3141-11), written as the merged shadowEventAthleteScope
 * suite writes one; named with SHADOW so the knowledge projection lists it too (shadowReadModels.ts:1178-1184).
 */
const ownEvent: Record<string, string> = {};
/** Which rows a family reader's two answers hold: the feed's ids and the knowledge items' event names. */
const ownRows = (answers: { body: { items: Row[] } }[]) => [answers[0].body.items.map((item) => item.id), answers[1].body.items.map((item) => item.source_event_name)];
const ownRow = (who: PilotPrincipal) => [[`event-${ownEvent[who.accountId]}`], ['SHADOW_ATHLETE_TEST_EVENT']];
async function projections(who: PilotPrincipal) {
  process.env.PPBF_KNOWLEDGE_LADDER_READER_ENABLED = 'true';
  try {
    return [await feed(who), await knowledge(who)];
  } finally {
    delete process.env.PPBF_KNOWLEDGE_LADDER_READER_ENABLED;
  }
}

describe('the chain, from run file to emerging (design 7.2)', () => {
  test('C0 and C1: the app is on the local test server, and the registered lists are the real ones', async () => {
    await poolIsLocal();
    for (const who of [PARENT, ATHLETE_LOGIN]) {
      const answers = await projections(who);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      // Each read returns a row about its own athlete, and only that one: an always-empty answer cannot pass C14.
      expect(ownRows(answers)).toEqual(ownRow(who));
      unseen[who.accountId] = answers.map((answer) => answer.body.items as Row);
    }
    expect(REGISTERED_CLIPS.slice(0, 6)).toEqual(REAL.REGISTERED_CLIPS);
    expect(REAL.REGISTERED_MODELS).toHaveLength(1);
    expect(REVIEW.reviewDate).toBe(REVIEW_DAY);
  });

  test('C2 and C3, then every make-time refusal on clip 01, each leaving nothing behind (R2, R4 to R8, R15)', async () => {
    for (let k = 0; k < 3; k += 1) {
      clips.push(await video(ADULT, FILMED[k], CONTROL_CLIPS[k]));
      runs.push(runFile(CONTROL_CLIPS[k], controlReadings(k), k === 2 ? (file) => { file.altered = ALTERED; } : undefined));
    }
    const [clip] = clips;
    // R5, lock 1, before any draft exists; the verbs that need one are run in C6.
    for (const [setting, value] of OFF_STAGING) {
      await offStaging(setting, value, async () => {
        await refusedWith(NOT_OPEN, () => make(ADMIN, clip, runs[0]));
        await refusedWith(NOT_OPEN, () => list(COACH_A));
      });
    }
    // R6, lock 2: unset, empty, another athlete, the gym alone.
    for (const value of [undefined, '', `${ORG}/${YOUTH}`, ORG]) {
      const before = process.env.PPBF_POSE_DRAFT_TEST_ATHLETES;
      if (value === undefined) delete process.env.PPBF_POSE_DRAFT_TEST_ATHLETES; else process.env.PPBF_POSE_DRAFT_TEST_ATHLETES = value;
      try {
        await refusedWith(NOT_OPEN, () => make(ADMIN, clip, runs[0]));
      } finally {
        process.env.PPBF_POSE_DRAFT_TEST_ATHLETES = before;
      }
    }
    // R7, lock 3 and the hash: each in its own words (behaviourDrafts.ts:173, :181, :182, :167).
    const unregistered = { id: `video-pc-${made + 1}` };
    await db.query(
      `insert into pilot.video_sessions (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status, recorded_at)
       values ($1, $2, $3, $4, 'Fixture clip', 'path/' || $1, 'clip.mp4', 1024, 'video/mp4', 'ready', $5)`, [unregistered.id, ORG, COACH_A.accountId, ADULT, FILMED[0]],
    );
    made += 1;
    stored.set(`path/${unregistered.id}`, Buffer.from('made-up clip, never registered'));
    await refusedWith(invalid('The run file is about a clip that is not registered.'), () => make(ADMIN, clip, runFile('b'.repeat(64), controlReadings(0))));
    await refusedWith(invalid('That video is not a registered test clip.'), () => make(ADMIN, unregistered, runs[0]));
    await refusedWith(invalid('The run file is about another clip.'), () => make(ADMIN, clip, runs[1]));
    await refusedWith(invalid('The run file names a model that is not registered.'), () => make(ADMIN, clip, runFile(CONTROL_CLIPS[0], controlReadings(0), (file) => { (file.model as Row).sha256 = 'c'.repeat(64); })));
    // R8, lock 4.
    await refusedWith(invalid('The run file was refused: wrong_value at synthetic.'), () => make(ADMIN, clip, runFile(CONTROL_CLIPS[0], controlReadings(0), (file) => { file.synthetic = false; })));
    for (const from of ['coach', 'model']) {
      await refusedWith(invalid('The run file was refused: wrong_value at chances_from.'), () => make(ADMIN, clip, runFile(CONTROL_CLIPS[0], controlReadings(0), (file) => { file.chances_from = from; })));
    }
    // R2 and R4: a coach, the older name `admin`, another gym's admin.
    await refusedWith(ADMINS_ONLY, () => make(COACH_A, clip, runs[0]));
    await refusedWith(ADMINS_ONLY, () => make({ ...ADMIN, role: 'admin' } as PilotPrincipal, clip, runs[0]));
    await refusedWith(NOT_OPEN, () => make(FAR_ADMIN, clip, runs[0]));
    // R15: a field missing.
    await refusedWith({ status: 400, body: { ok: false, error: 'runFile (its text), videoSessionId, athleteId, behaviourKey, taskConstraint, and one of drillId, blockId or attemptContext are required.' } },
      () => make(ADMIN, clip, runs[0], { behaviourKey: undefined }));
  });

  test('R10: a wrong draft of clip 01 is withdrawn, a tap on it is refused, and the clip is drafted again (C4); a second draft is refused (R9)', async () => {
    const wrong = await make(ADMIN, clips[0], runs[0], { taskConstraint: 'constrained_live' });
    expect(wrong.status).toBe(201);
    wrongDraft = wrong.body.draft.draftId;
    // R2's withdraw half: a coach, and the older name `admin`, on an open draft nobody has tapped.
    await refusedWith(ADMINS_ONLY, () => act(COACH_A, wrongDraft, { action: 'withdraw' }));
    await refusedWith(ADMINS_ONLY, () => act({ ...ADMIN, role: 'admin' } as PilotPrincipal, wrongDraft, { action: 'withdraw' }));
    expect(await act(ADMIN, wrongDraft, { action: 'withdraw' })).toMatchObject({ status: 200, body: { ok: true } });
    await refusedWith(invalid('That draft was withdrawn.'), () => tap(COACH_A, wrongDraft, 1));
    await refusedWith({ status: 409, body: { error: 'That draft was already withdrawn.' } }, () => act(ADMIN, wrongDraft, { action: 'withdraw' }));

    for (let k = 0; k < 3; k += 1) {
      const created = await make(ADMIN, clips[k], runs[k]);
      expect([created.status, created.body]).toEqual([201, { ok: true, draft: { draftId: expect.any(String), chances: 12 } }]);
      control.push(created.body.draft.draftId);
    }
    expect((await db.query('select clip_sha256, altered from pilot.behaviour_observations_drafts where draft_id = any($1::uuid[]) order by filmed_on', [control])).rows)
      .toEqual(CONTROL_CLIPS.map((hash, k) => ({ clip_sha256: hash, altered: k === 2 ? ALTERED : [] })));
    await refusedWith({ status: 409, body: { error: 'This clip already has a draft, and another would show the same readings.' } }, () => make(ADMIN, clips[0], runs[0]));
  });

  test('C5: nothing counts yet', async () => {
    expect(keyReports(await reportsOf(ADMIN, ADULT), KEY)).toEqual([]);
    expect(behaviourOf(await review(ADMIN, ADULT), KEY)).toEqual([]);
    expect(await ladder(ADULT, KEY)).toEqual({ notEvaluated: null, writes: [{ behaviourKey: KEY, outcome: 'no_readings', superseded: 0 }] });
  });

  test('C6: coach 1 reads and taps all 36; the maker, bad taps, an early close, a withdraw, a retire and the wrong staff are refused (R3, R4, R11, R12, R14, R23, R24)', async () => {
    for (const [k, id] of control.entries()) {
      expect((await read(COACH_A, id)).body.draft).toMatchObject({ state: 'open', mayTap: true, canTapNow: true });
      for (let chance = 1; chance <= 12; chance += 1) {
        expect(await tap(COACH_A, id, chance, truth(k, chance))).toEqual({ status: 200, sent: expect.any(String), body: { ok: true, tap: { chance, polarity: truth(k, chance) } } });
      }
    }
    const [id] = control;
    await refusedWith({ status: 403, body: { error: 'You made a draft of this clip, so you cannot tap it: your reading would not be blind.' } }, () => tap(ADMIN, id, 1));
    for (const chance of [0, 13]) await refusedWith(invalid('That chance is not in this draft.'), () => tap(COACH_B, id, chance));
    await refusedWith({ status: 400, body: { ok: false, error: 'A tap takes a whole-number chance and a polarity.' } }, () => act(COACH_B, id, { action: 'tap', chance: 1.5, polarity: 'occurrence' }));
    await refusedWith(invalid('polarity must be one of: occurrence, counterexample.'), () => tap(COACH_B, id, 1, 'maybe'));
    await refusedWith({ status: 409, body: { error: 'No chance in this draft has been read by two coaches. Once it is closed, none can be. Close it anyway?', code: 'POSE_DRAFT_ONE_READER' } },
      () => close(COACH_A, id, false));
    await refusedWith(invalid('A coach has already tapped in this draft, so it cannot be withdrawn.'), () => act(ADMIN, id, { action: 'withdraw' }));
    await refusedWith({ status: 409, body: { error: 'A draft is open on this behaviour. Close or withdraw it first.' } }, () => retire(ADMIN, KEY));
    for (const who of [LAPSED, SWITCHED_OFF, { ...COACH_A, role: 'admin' } as PilotPrincipal]) {
      for (const attempt of [() => list(who), () => read(who, id), () => tap(who, id, 1), () => close(who, id, true)]) await refusedWith(STAFF_ONLY, attempt);
    }
    for (const attempt of [() => read(FAR_ADMIN, id), () => tap(FAR_ADMIN, id, 1), () => close(FAR_ADMIN, id, true), () => act(FAR_ADMIN, id, { action: 'withdraw' })]) await refusedWith(NOT_HERE, attempt);
    // R4's list, with this gym's three open drafts in place: this gym's list holds exactly them, the other gym's none.
    const listed = await list(COACH_B);
    expect([listed.status, listed.body.drafts.map((draft: Row) => draft.draftId).sort()]).toEqual([200, [...control].sort()]);
    await refusedWith({ status: 200, body: { ok: true, drafts: [] } }, () => list(FAR_ADMIN)); // answered, and nothing changed
    // R5 on every verb, with drafts in place: outside staging, each is refused and the drafts are left as they were.
    for (const [setting, value] of OFF_STAGING) {
      await offStaging(setting, value, async () => {
        for (const attempt of [() => list(COACH_B), () => read(COACH_B, id), () => tap(COACH_B, id, 1), () => close(COACH_A, id, true), () => act(ADMIN, id, { action: 'withdraw' }), () => make(ADMIN, clips[0], runs[0])]) {
          await refusedWith(NOT_OPEN, attempt);
        }
      });
    }
  });

  test('C7: coach 2 reads each draft blind before their first tap, then taps all 36', async () => {
    for (const [k, id] of control.entries()) {
      const seen = await read(COACH_B, id);
      expect(seen.status).toBe(200);
      expect(seen.body.draft).toMatchObject({ state: 'open', mayTap: true, canTapNow: true });
      expect(seen.body.draft.chances.map(({ mine, taps, reading }: Row) => [mine, taps, reading])).toEqual(Array(12).fill([null, null, null]));
      for (const secret of ['occurrence', 'counterexample', '"shown"', 'not_shown', 'cannot_tell', COACH_A.accountId, ADMIN.accountId, MODEL.name, ...CONTROL_CLIPS]) {
        expect(seen.sent).not.toContain(secret);
      }
      for (let chance = 1; chance <= 12; chance += 1) expect((await tap(COACH_B, id, chance, truth(k, chance))).status).toBe(200);
    }
  });

  test('C8: still nothing counts, in any reader', async () => {
    expect(await tapsOf(control)).toHaveLength(72);
    expect(keyReports(await reportsOf(ADMIN, ADULT), KEY)).toEqual([]);
    expect(behaviourOf(await review(ADMIN, ADULT), KEY)).toEqual([]);
    const { evaluation } = await standing(ADULT, KEY);
    expect([evaluation?.counts.codedChances, evaluation?.unverifiedCounts.codedChances, evaluation?.tier]).toEqual([0, 0, null]);
    expect(await ladder(ADULT, KEY)).toEqual({ notEvaluated: null, writes: [{ behaviourKey: KEY, outcome: 'no_readings', superseded: 0 }] });
  });

  test('C9 and C10: a coach closes the three; each reading shows beside both coaches\' taps; a closed draft takes nothing more (R13, R15)', async () => {
    for (const id of control) expect((await close(COACH_A, id, false)).body).toEqual({ ok: true, closed: true, stopped: false });
    for (const [k, id] of control.entries()) {
      const { chances } = (await read(COACH_B, id)).body.draft as { chances: Row[] };
      expect(chances.map(({ chance, mine, taps, reading }) => ({ chance, mine, taps, reading }))).toEqual(Array.from({ length: 12 }, (_, i) => {
        const shown = truth(k, i + 1) === 'occurrence';
        return { chance: i + 1, mine: truth(k, i + 1), taps: { shown: shown ? 2 : 0, notShown: shown ? 0 : 2 }, reading: controlReadings(k)[i] };
      }));
    }
    // Draft 3's altered chances read shown, against two coaches' "not shown".
    const third = (await read(COACH_A, control[2])).body.draft.chances as Row[];
    expect(ALTERED.map((chance) => third[chance - 1])).toEqual(ALTERED.map(() => expect.objectContaining({ reading: 'shown', taps: { shown: 0, notShown: 2 } })));
    expect(keyReports(await reportsOf(ADMIN, ADULT), KEY).map((row) => row.observation_id).sort()).toEqual(await tapsOf(control));
    await refusedWith(invalid('That draft is closed.'), () => tap(COACH_B, control[0], 1));
    await refusedWith({ status: 409, body: { error: 'That draft is closed, so it cannot be withdrawn.' } }, () => act(ADMIN, control[0], { action: 'withdraw' }));
    await refusedWith({ status: 400, body: { ok: false, error: 'evenIfOneReader is true or false.' } }, () => act(COACH_A, control[0], { action: 'close' }));
    await refusedWith({ status: 400, body: { ok: false, error: 'action is one of tap, close, withdraw.' } }, () => act(COACH_A, control[0], { action: 'open' }));
  });

  test('C11: the tier is emerging, and the pair is calibrated by the draft taps alone', async () => {
    expect(behaviourOf(await review(COACH_A, ADULT), KEY)).toEqual([expect.objectContaining({
      behaviourKey: KEY, tier: 'emerging',
      counts: { sessions: 3, codedChances: 36, occurrences: 30, share: 30 / 36, contexts: 1, spanDays: 7, coaches: 2, trailingMisses: 0 },
      withheld: [], disputedAttempts: 0, uncountedDissentAttempts: 0, heldForRulingConflictAttempts: 0, calibrationBarInForce: true,
      unverifiedCounts: { codedChances: 0, occurrences: 0 },
    })]);
    const { evaluation } = await standing(ADULT, KEY);
    expect(evaluation?.unverifiedObservationIds).toEqual([]);
    const [pair, ...others] = evaluation!.pairCalibrations;
    expect(others).toEqual([]);
    // Kappa on the latest 30 judgments (jabs 7 to 36, five of them not shown); the ongoing double-coded share met in every phase.
    expect(pair).toMatchObject({
      observers: [COACH_A.accountId, COACH_B.accountId].sort(), pairedJudgments: 36, observedAgreement: 1, kappa: 1,
      recent: { pairedJudgments: 30, observedAgreement: 1, kappa: 1 }, ongoing: { current: true, reason: 'met' }, calibrated: true,
    });
    expect(pair.ongoing!.shares).toEqual([1]); // one phase, fully double-coded (patterns/tiers.ts:268-277)
  });

  test('C12: the ladder writes emerging, and admits exactly the control\'s 72 reports', async () => {
    expect(await ladder(ADULT, KEY)).toEqual({ notEvaluated: null, writes: [{ behaviourKey: KEY, outcome: 'written', superseded: 0 }] });
    const { rows } = await db.query<{ tier: string; ids: string[] }>(
      `select tier, admitted_observation_ids::text[] as ids from pilot.knowledge_ladder_snapshots where athlete_id = $1 and behaviour_key = $2`, [ADULT, KEY]);
    expect(rows.map(({ tier, ids }) => ({ tier, ids: [...ids].sort() }))).toEqual([{ tier: 'emerging', ids: await tapsOf(control) }]);
  });

  test('C13: a stored report names its draft and chance, and the coach', async () => {
    const { rows } = await db.query<Row>(
      `select draft_id::text, draft_chance, observer_account_id, source_type, interpretation from pilot.behaviour_observations
        where draft_id = $1 and draft_chance = 3 order by observer_account_id`, [control[2]]);
    expect(rows).toEqual([COACH_A, COACH_B].map((coach) => ({
      draft_id: control[2], draft_chance: 3, observer_account_id: coach.accountId, source_type: 'coach_tag', interpretation: 'human_observed',
    })));
  });
});

// ---- Section D: after a draft exists, on YOUTH under KEY_C, one case after another (part 3, section 5) -------------------
const youthDrafts: string[] = [];
const released: string[] = [];
async function groupC(maker = ADMIN) {
  const clip = await video(YOUTH, FILMED_C);
  const created = await make(maker, clip, runFile(clip.hash, ['shown', 'not_shown', 'shown']), { athleteId: YOUTH, behaviourKey: KEY_C });
  expect(created.status).toBe(201);
  const id = created.body.draft.draftId as string;
  youthDrafts.push(id);
  expect(await tap(COACH_A, id, 1)).toMatchObject({ status: 200 });
  return { clip, id };
}
const youthReview = async () => behaviourOf(await review(ADMIN, YOUTH), KEY_C);
/**
 * Section D's cleanup (part 3, section 5, step 4), in `finally` after the fixture's restore: closes the draft with `true`
 * if it is still open and collects its released reports. It never throws, so a case's own failure stays the one reported;
 * finished() then checks the close on the normal path.
 */
const failedClose = new Map<string, unknown>();
async function finish(id: string): Promise<void> {
  try {
    if ((await draftRow(id)).closed_at === null) {
      const answer = await close(COACH_A, id, true);
      if (answer.status !== 200) throw new Error(`close answered ${answer.status}: ${answer.sent}`);
    }
    released.push(...await tapsOf([id]));
  } catch (error) {
    failedClose.set(id, error);
  }
}
async function finished(id: string): Promise<void> {
  if (failedClose.has(id)) throw failedClose.get(id);
  expect((await draftRow(id)).closed_at).not.toBeNull();
}
/** What a release of one more tap changes: the reports route lists it, and the review counts it unverified, nowhere else. */
async function releasedOne(before: Trace, after: Trace, id: string): Promise<void> {
  const [report] = await tapsOf([id]);
  type Said = { reports: { observations: Row[] }; review: { behaviours: Row[] } };
  const [was, now] = [before.answers[YOUTH] as Said, after.answers[YOUTH] as Said];
  expect(keyReports({ body: now.reports }, KEY_C).map((row) => row.observation_id).sort()).toEqual([...keyReports({ body: was.reports }, KEY_C).map((row) => row.observation_id), report].sort());
  // Counted unverified, and nothing else in the row moves: counts, tier and standings stay as they were (part 3, section 1).
  const [old] = behaviourOf({ body: was.review }, KEY_C);
  const prior = (old?.unverifiedCounts ?? { codedChances: 0, occurrences: 0 }) as { codedChances: number; occurrences: number };
  const unverifiedCounts = { codedChances: prior.codedChances + 1, occurrences: prior.occurrences + 1 };
  expect(behaviourOf({ body: now.review }, KEY_C)).toEqual([old ? { ...old, unverifiedCounts } : expect.objectContaining({ unverifiedCounts })]);
  expect(after.answers[ADULT]).toEqual(before.answers[ADULT]);
  expect((await standing(YOUTH, KEY_C)).evaluation?.unverifiedObservationIds).toEqual([...released, report].sort());
}

describe('after a draft exists: each refusal through the routes, with its whole change (section D)', () => {
  test('R25: the maker\'s account is removed; taps are refused, an early close asks, and the close releases the first tap', async () => {
    const { id } = await groupC(GONE_ADMIN);
    try {
      expect(await youthReview()).toEqual([]);
      await db.query('delete from pilot.accounts where account_id = $1', [GONE_ADMIN.accountId]);
      expect((await draftRow(id)).created_by_account_id).toBeNull();
      // The baseline is taken after the removal (S6R3-02).
      const gone = { status: 409, body: { error: 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.' } };
      await refusedWith(gone, () => tap(COACH_B, id, 1));
      await refusedWith(gone, () => tap(ADMIN, id, 1));
      await refusedWith({ status: 409, body: { error: 'No chance in this draft has been read by two coaches. Once it is closed, none can be. Close it anyway?', code: 'POSE_DRAFT_ONE_READER' } },
        () => close(ADMIN, id, false));
      const [before, row] = [await trace(), await draftRow(id)];
      expect(await close(ADMIN, id, true)).toMatchObject({ status: 200, body: { ok: true, closed: true, stopped: false } });
      const after = await trace();
      expect(changes(before, after)).toEqual({
        behaviour_observations_drafts: { gone: [row], added: [{ ...row, closed_at: expect.any(String) }] },
        ...endRows(id, ADMIN, false),
      });
      // The first release: a KEY_C row appears, its one reading unverified (S6R3-01).
      expect(behaviourOf({ body: (after.answers[YOUTH] as { review: { behaviours: Row[] } }).review }, KEY_C)).toEqual([expect.objectContaining({
        tier: null, counts: expect.objectContaining({ codedChances: 0 }), unverifiedCounts: { codedChances: 1, occurrences: 1 },
      })]);
      await releasedOne(before, after, id);
    } finally {
      await finish(id);
    }
    await finished(id);
  });

  test('R26: the maker of an earlier, withdrawn draft of the clip may not tap it', async () => {
    const clip = await video(YOUTH, FILMED_C);
    const run = runFile(clip.hash, ['shown', 'not_shown', 'shown']);
    const first = await make(SECOND_ADMIN, clip, run, { athleteId: YOUTH, behaviourKey: KEY_C });
    youthDrafts.push(first.body.draft.draftId);
    expect((await act(SECOND_ADMIN, first.body.draft.draftId, { action: 'withdraw' })).status).toBe(200);
    const again = await make(ADMIN, clip, run, { athleteId: YOUTH, behaviourKey: KEY_C });
    const id = again.body.draft.draftId as string;
    youthDrafts.push(id);
    try {
      expect((await tap(COACH_A, id, 1)).status).toBe(200);
      await refusedWith({ status: 403, body: { error: 'You made a draft of this clip, so you cannot tap it: your reading would not be blind.' } }, () => tap(SECOND_ADMIN, id, 1));
      expect((await read(SECOND_ADMIN, id)).body.draft).toMatchObject({ state: 'open', mayTap: false, canTapNow: false });
    } finally {
      await finish(id);
    }
    await finished(id);
  });

  const STOPS: [string, (clip: string) => Promise<unknown>, () => Promise<unknown>][] = [
    ['R16a: the guardian withdraws consent', () => consent(YOUTH, 'parent-pc', 'withdrawn', false), () => consent(YOUTH, 'parent-pc', 'signed', true)],
    ['R16b: consent is narrowed to photos', () => consent(YOUTH, 'parent-pc', 'signed', false), () => consent(YOUTH, 'parent-pc', 'signed', true)],
    ['R16c: the video is gone', (clip) => db.query('delete from pilot.video_sessions where video_session_id = $1', [clip]), async () => {}],
    ['R16d: the video is another athlete\'s now', (clip) => db.query('update pilot.video_sessions set athlete_id = $2 where video_session_id = $1', [clip, OTHER]), async () => {}],
  ];
  test.each(STOPS)('%s: the next tap stops the draft, and the taps already made are kept and released', async (_name, lose, restore) => {
    const { clip, id } = await groupC();
    const [before, row] = [await trace(), await draftRow(id)];
    try {
      await lose(clip.id);
      const answer = await tap(COACH_B, id, 1);
      expect([answer.status, answer.body]).toEqual([409, { error: 'This video may no longer be used, so its draft is now closed. Taps already made are kept.', code: 'POSE_DRAFT_STOPPED' }]);
      const after = await trace();
      expect(changes(before, after)).toEqual({
        behaviour_observations_drafts: { gone: [row], added: [{ ...row, closed_at: expect.any(String), stopped_at: expect.any(String) }] },
        ...endRows(id, COACH_B, true),
      });
      await releasedOne(before, after, id);
      const seen = (await read(COACH_A, id)).body.draft;
      expect([seen.state, seen.chances.map((chance: Row) => chance.reading)]).toEqual(['stopped', [null, null, null]]);
    } finally {
      await restore();
      await finish(id);
    }
    await finished(id);
  });

  const BLOCKS: [string, { status: number; body: Row }, (clip: string) => Promise<unknown>, (clip: string) => Promise<unknown>][] = [
    ['R17a: the video is archived', invalid('That video is not ready to use.'),
      (clip) => db.query(`update pilot.video_sessions set status = 'archived' where video_session_id = $1`, [clip]),
      (clip) => db.query(`update pilot.video_sessions set status = 'ready' where video_session_id = $1`, [clip])],
    ['R17b: a new guardian is linked who has not signed', { status: 409, body: { error: UNSIGNED_GUARDIAN, code: 'GUARDIAN_CONSENT_MISSING' } },
      () => db.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-pc-new', $2, 'father')`, [ORG, YOUTH]),
      () => db.query(`delete from pilot.guardian_links where organization_id = $1 and parent_id = 'parent-pc-new'`, [ORG])],
    ['R17c: a tagged athlete\'s consent is withdrawn', { status: 409, body: { error: WITHDRAWN_GUARDIAN, code: 'GUARDIAN_CONSENT_WITHDRAWN' } },
      async (clip) => {
        await consent(OTHER, 'parent-pc-other', 'withdrawn', false);
        await db.query(`insert into pilot.video_clip_tags (organization_id, tag_id, video_session_id, athlete_id, event_kind, note, tagged_by_account_id)
          values ($1, 'vct_pc_' || $2, $2, $3, 'sparring', '', $4)`, [ORG, clip, OTHER, COACH_A.accountId]);
      },
      () => consent(OTHER, 'parent-pc-other', 'signed', true)],
  ];
  test.each(BLOCKS)('%s: the tap is refused, nothing changes, and once put right the same tap lands on the still open draft', async (_name, refusal, block, putRight) => {
    const { clip, id } = await groupC();
    const [openTap] = await tapsOf([id]);
    try {
      // The baseline is taken after the first tap and before the block (part 3, section 5): a read that showed the open
      // tap while blocked would differ from it.
      const before = await refusedWith(refusal, () => tap(COACH_B, id, 1), () => block(clip.id));
      expect(JSON.stringify(before.answers)).not.toContain(openTap);
      expect((await standing(YOUTH, KEY_C)).evaluation?.unverifiedObservationIds).not.toContain(openTap);
      expect((await draftRow(id))).toMatchObject({ closed_at: null, stopped_at: null });
      await putRight(clip.id);
      expect(await tap(COACH_B, id, 1)).toMatchObject({ status: 200, body: { ok: true, tap: { chance: 1, polarity: 'occurrence' } } });
      expect((await read(COACH_A, id)).body.draft.state).toBe('open');
    } finally {
      await putRight(clip.id);
      await finish(id);
    }
    await finished(id);
  });

  // Cited, not run (PLAN part 2, sections A and E; part 3, section 4), each proven at function level on real Postgres:
  //   R18, a video not ready, undated or dated in the future: behaviourDrafts.pg.test.ts:484-487.
  //   R19, teaching footage or another athlete's video: behaviourDrafts.pg.test.ts:483, :517.
  //   R20, a retired name: behaviourDrafts.pg.test.ts:490-494.
  //   R21, a same-day live report: behaviourDrafts.pg.test.ts:528-539, :612.
  //   R22, the athlete off the roster, at make: behaviourDrafts.pg.test.ts:497; at a tap: :976.
  //   A make with consent withdrawn, photo only, no guardian or an unsigned one: behaviourDrafts.pg.test.ts:541-578 (one runs here, E).
  //   The Film Study notes held while a draft is open: openDraftVideos.pg.test.ts:390 onwards.
  //   The ladder route's switch and role refusals: app/api/pilot/coach/knowledge-ladder/route.test.ts:64, :76.
  test('section D released twelve reports, one or two a case, every one unverified', async () => {
    expect(released).toHaveLength(12);
    expect((await standing(YOUTH, KEY_C)).evaluation?.unverifiedObservationIds).toEqual([...released].sort());
  });
});

describe('a make for an athlete whose consent is withdrawn, through the route (section E)', () => {
  test('409 with the withdrawn-consent code, the video never opened, and nothing changes', async () => {
    const clip = await video(OTHER, FILMED_C);
    await consent(OTHER, 'parent-pc-other', 'withdrawn', false);
    try {
      download.mockClear();
      await refusedWith({ status: 409, body: { error: WITHDRAWN_GUARDIAN, code: 'GUARDIAN_CONSENT_WITHDRAWN' } },
        () => make(ADMIN, clip, runFile(clip.hash, ['shown']), { athleteId: OTHER, behaviourKey: KEY_C }));
      expect(download).not.toHaveBeenCalled();
    } finally {
      await consent(OTHER, 'parent-pc-other', 'signed', true);
    }
  });
});

describe('who else can see any of it (C14)', () => {
  const strings = async (athlete: string, drafts: string[], reports: string[]) => {
    const snapshots = (await db.query<{ id: string }>('select snapshot_id::text as id from pilot.knowledge_ladder_snapshots where athlete_id = $1', [athlete])).rows.map((row) => row.id);
    expect(snapshots.length).toBeGreaterThan(0);
    return [
      KEY, KEY_C, ...Object.values(LABELS), ...drafts, ...reports, ...snapshots, 'emerging', '"pattern"', 'established', MODEL.name, ...REAL.REGISTERED_CLIPS,
      'behaviour_draft', 'BEHAVIOUR_DRAFT', 'behaviour_observation',
      ...(await db.query<{ hash: string }>('select clip_sha256 as hash from pilot.behaviour_observations_drafts where clip_sha256 is not null')).rows.map((row) => row.hash),
    ];
  };

  test('YOUTH\'s released reports reach the ladder: written, admitting exactly the twelve', async () => {
    expect(await ladder(YOUTH, KEY_C)).toEqual({ notEvaluated: null, writes: [{ behaviourKey: KEY_C, outcome: 'written', superseded: 0 }] });
    const { rows } = await db.query<{ ids: string[] }>('select admitted_observation_ids::text[] as ids from pilot.knowledge_ladder_snapshots where athlete_id = $1 and behaviour_key = $2', [YOUTH, KEY_C]);
    expect(rows.map(({ ids }) => [...ids].sort())).toEqual([[...released].sort()]);
  });

  test('staff, the positive control: both projections answer, and the ladder holds both snapshots', async () => {
    process.env.PPBF_KNOWLEDGE_LADDER_READER_ENABLED = 'true';
    try {
      const [fed, answer] = [await feed(ADMIN), await knowledge(ADMIN)];
      for (const each of [fed, answer]) {
        expect(each).toMatchObject({ status: 200, body: { ok: true, items: expect.any(Array) } });
        // The drafts' audit copies carry their ids and their kind (audit.ts): what the parent's and the athlete's answers must not.
        for (const id of [...control, ...youthDrafts]) expect(each.sent).toContain(id);
        expect(each.sent).toContain('behaviour_draft');
      }
      expect(answer.body.ladder.items.map(({ athlete_id, behaviour_key }: Row) => `${athlete_id}/${behaviour_key}`).sort()).toEqual([`${ADULT}/${KEY}`, `${YOUTH}/${KEY_C}`]);
    } finally {
      delete process.env.PPBF_KNOWLEDGE_LADDER_READER_ENABLED;
    }
  });

  test.each([
    ['YOUTH\'s guardian, about YOUTH', PARENT, YOUTH, () => youthDrafts, () => released, true],
    ['the adult athlete, about themselves', ATHLETE_LOGIN, ADULT, () => [...control, wrongDraft], () => tapsOf(control), false],
  ] as [string, PilotPrincipal, string, () => string[], () => string[] | Promise<string[]>, boolean][])('%s: both projections answer 200 with none of it, and every staff route refuses (R1)', async (_name, who, athlete, drafts, reports, ownChild) => {
    // For the guardian, an open draft of their own child, with a coach's tap in it (R3141-C11).
    const childDraft = ownChild ? (await groupC()).id : null;
    try {
      const secrets = await strings(athlete, drafts(), await reports());
      const answers = await projections(who);
      // Exactly what they were sent before the first draft: nothing the chain wrote reaches them, redacted or not.
      expect(answers.map((answer) => answer.body.items)).toEqual(unseen[who.accountId]);
      for (const answer of answers) {
        expect(answer).toMatchObject({ status: 200, body: { ok: true, items: expect.any(Array) } });
        expect(answer.body).not.toHaveProperty('ladder');
        for (const secret of secrets) expect(answer.sent).not.toContain(secret);
      }
      expect(ownRows(answers)).toEqual(ownRow(who)); // their own row, still, and only it
      for (const id of [control[0], ...(childDraft ? [childDraft] : [])]) {
        for (const attempt of [
          () => list(who), () => read(who, id), () => tap(who, id, 1), () => close(who, id, true), () => act(who, id, { action: 'withdraw' }),
        ]) await refusedWith(WRONG_ROLE, attempt);
      }
      for (const attempt of [() => make(who, clips[0], runs[0]), () => review(who, athlete), () => reportsOf(who, athlete)]) await refusedWith(WRONG_ROLE, attempt);
    } finally {
      if (childDraft) await finish(childDraft);
    }
    if (childDraft) await finished(childDraft);
  });
});
