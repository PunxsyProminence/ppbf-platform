// Real PostgreSQL proof of ALGO-POSE-SLICE-3B-1 (issue #3005, PLAN 8134691118, GO 8134910539): a pose draft is made only
// behind all four locks, from the athlete's own Film Study video with consent that covers it; it holds the rule's reading of
// every chance; a withdrawal, an archive, a tag or a retire at the same moment is waited for and then seen; and a wrong draft
// can be withdrawn until somebody taps it.
//
// Every id, name, hash and clip is made up. The registered lists are stand-ins: the real ones are pinned empty. Spins up the
// disposable local-only embedded Postgres the other suites use. It NEVER connects to production or staging: the staging
// address below is only read by lock 1, after the pool is already on the local server.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import { downloadPilotVideoFile } from './blob';
import { BODY_POINTS_0_4 } from './calibration/ontology';
import { closePool, query } from './db';
import { REGISTERED_CLIPS, REGISTERED_MODELS } from './poseDrafts/registered';

jest.mock('./blob', () => ({ ...jest.requireActual('./blob'), downloadPilotVideoFile: jest.fn() }));
jest.mock('./poseDrafts/registered', () => ({ REGISTERED_CLIPS: [], REGISTERED_MODELS: [] }));
const download = downloadPilotVideoFile as jest.MockedFunction<typeof downloadPilotVideoFile>;

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-drafts-make-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_behaviour_drafts_make';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const ORG = 'org-bm-1';
const OTHER_ORG = 'org-bm-2';
const COACH = 'acct-bm-coach';
const LAPSED = 'acct-bm-lapsed';
const SWITCHED_OFF = 'acct-bm-off';
const REMOVED = 'acct-bm-removed';
const GUARDIAN = 'acct-bm-guardian';
const ATHLETE = 'ath-bm-1';
const TEAMMATE = 'ath-bm-2';
const KEY = 'bk_fixture_bm';
const ADMIN: ActorIdentity = { accountId: 'acct-bm-admin', role: 'organization_admin', organizationId: ORG, athleteId: null };
const FAR_ADMIN: ActorIdentity = { ...ADMIN, accountId: 'acct-bm-far', organizationId: OTHER_ORG };
const SECOND_MODEL = { name: 'another-made-up-model', sha256: 'e'.repeat(64), runtime: 'another-runtime 2.0' };
const MODEL = { name: 'made-up-model', sha256: 'a'.repeat(64), runtime: 'made-up-runtime 1.0' };
const STAGING = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgres://nobody:none@ppbf-pg-staging-0.postgres.database.azure.com:5432/ppbf_staging',
  PPBF_POSE_DRAFT_TEST_ATHLETES: `${ORG}/${ATHLETE}, ${ORG}/${TEAMMATE}`,
};
const FILMED = gymDayIso(addGymDays(new Date(), -5))!;
const DAY_BEFORE = gymDayIso(addGymDays(new Date(), -6))!;
const RECORDED_AT = `${FILMED}T22:00:00.000Z`;

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let drafts: typeof import('./behaviourDrafts');
let reports: typeof import('./behaviourObservations');

type Row = Record<string, unknown>;
const connectionString = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
async function connect(database = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(database) });
  await client.connect();
  return client;
}
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

let made = 0;
/** A new video whose stored bytes are its own; registered as a test clip unless told otherwise. */
async function video({ athlete = ATHLETE as string | null, status = 'ready', recordedAt = RECORDED_AT as string | null, registered = true, bytes = '' } = {}) {
  made += 1;
  const id = `video-bm-${made}`;
  const content = bytes || `made-up clip ${made}`;
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status, recorded_at)
     values ($1, $2, $3, $4, 'Fixture clip', 'path/' || $1, 'clip.mp4', 1024, 'video/mp4', $5, $6)`, [id, ORG, COACH, athlete, status, recordedAt],
  );
  stored.set(`path/${id}`, Buffer.from(content));
  const hash = sha256(content);
  if (registered) (REGISTERED_CLIPS as string[]).push(hash);
  return { id, hash };
}
const stored = new Map<string, Buffer>();

type File = Row & { model: Row; clip: Row; chances: { lead_side: string; moments: { middle: { points: Row[] } } }[] };
/** A run file of three chances: rear glove above the chin, below it, and not visible. */
function runFile(hash: string, change: (file: File) => void = () => {}): string {
  const moment = (pts: number, gloveY: number | null) => ({
    crop_cx: 320, crop_cy: 240, crop_side: 200, frame_pts_ms: pts,
    points: BODY_POINTS_0_4.map((point) => (point === 'right_glove' && gloveY === null
      ? { point, state: 'not_visible', x: null, y: null, p_visible: 0.1 }
      : { point, state: 'placed', x: 0.5, y: point === 'right_glove' ? gloveY : 0.5, p_visible: 0.9 })),
  });
  const chance = (start: number, gloveY: number | null) => ({
    start_ms: start, middle_ms: start + 100, end_ms: start + 200, punch_type: 'lead_straight', lead_side: 'orthodox',
    moments: { start: moment(start, 0.5), middle: moment(start + 100, gloveY), end: moment(start + 200, 0.5) },
  });
  const file = {
    format: 'ppbf-pose-run-1',
    model: { ...MODEL, precision: 'fp32', evidence: {}, visible_threshold: 0.5, input_size: 192, point_order: 'BODY_POINTS_0_4', decode: 'argmax+quarter-cell' },
    ontology_version: 'boxing-ontology-0.5', synthetic: true, altered: false, clip: { sha256: hash, width: 640, height: 480, length_ms: 10_000 },
    crop_from: 'truth', chances_from: 'generator', outside_count: 0, chances: [chance(1000, 0.4), chance(2000, 0.6), chance(3000, null)],
  };
  change(file as unknown as File);
  return JSON.stringify(file);
}

type Make = Parameters<typeof drafts.makeBehaviourDraft>[0];
const make = (clip: { id: string; hash: string }, over: Partial<Make> = {}) => drafts.makeBehaviourDraft({
  actor: ADMIN, runFile: runFile(clip.hash), videoSessionId: clip.id, athleteId: ATHLETE, behaviourKey: KEY,
  context: { attemptContext: 'film_study' }, taskConstraint: 'controlled', ...over,
});
const draftOf = async (id: string) => (await db.query<Row>('select * from pilot.behaviour_observations_drafts where draft_id = $1', [id])).rows[0];
const draftCount = async () => (await db.query('select count(*)::int as n from pilot.behaviour_observations_drafts')).rows[0].n as number;
/** The refusal's words, which name nobody and no video, with nothing made. */
async function refused(words: string, attempt: () => Promise<unknown>): Promise<void> {
  const before = await draftCount();
  const { message } = await attempt().then(() => new Error('made'), (error: Error) => error);
  expect(message).toContain(words);
  expect(message).not.toMatch(/ath-bm|video-bm|acct-bm|Fixture/);
  expect(await draftCount()).toBe(before);
}
const tap = (draftId: string) => reports.recordBehaviourObservation({
  organizationId: ORG, observerAccountId: COACH, authorRole: 'coach', polarity: 'occurrence', draftChance: { draftId, chance: 1, check: async () => {} },
});

const consent = (athlete: string, status: 'signed' | 'withdrawn', coversVideo: boolean, client: Client = db) => client.query(
  `insert into pilot.waivers (organization_id, waiver_id, athlete_id, parent_id, waiver_type, signed_by_name, signed_by_role, signed_at,
     consent_version, status, covers_video)
   values ($1, gen_random_uuid(), $2, 'parent-bm', 'photo_media', 'Fixture Guardian', 'parent', clock_timestamp(), 'v1', $3, $4)`, [ORG, athlete, status, coversVideo],
);
const addKey = async () => {
  made += 1;
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, $2, 'SK-JAB-01', $3)`,
    [ORG, `bk_fixture_bm_${made}`, COACH],
  );
  return `bk_fixture_bm_${made}`;
};
const retire = (behaviourKey: string) => reports.retireBehaviourKey({ organizationId: ORG, behaviourKey, accountId: ADMIN.accountId, role: ADMIN.role });

/** Makes a draft on another name as makeBehaviourDraft does: the name held for share, then the insert. */
async function copyDraft(client: Client, draftId: string, behaviourKey: string): Promise<void> {
  await client.query('select 1 from pilot.behaviour_keys where behaviour_key = $1 for share', [behaviourKey]);
  await client.query(
    `insert into pilot.behaviour_observations_drafts
     select (jsonb_populate_record(d, jsonb_build_object('draft_id', gen_random_uuid(), 'behaviour_key', $2::text))).*
       from pilot.behaviour_observations_drafts d where d.draft_id = $1`, [draftId, behaviourKey],
  );
}

/** Runs `act` while `holder` has its change uncommitted, and commits it once something waits on it. */
async function during(change: (holder: Client) => Promise<unknown>, act: () => Promise<unknown>): Promise<string> {
  const holder = await connect();
  try {
    await holder.query('begin');
    await change(holder);
    const outcome = act().then(() => 'done', (error: Error) => error.message);
    const { rows: [{ pid }] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
    let waits = false;
    for (let i = 0; i < 100 && !waits; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      waits = (await db.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows.length > 0;
    }
    expect(waits).toBe(true);
    await holder.query('commit');
    return await outcome;
  } finally {
    await holder.end();
  }
}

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

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG],
  );
  for (const [account, role, org] of [
    [ADMIN.accountId, 'organization_admin', ORG], [COACH, 'coach', ORG], [LAPSED, 'organization_admin', ORG],
    [SWITCHED_OFF, 'organization_admin', ORG], [REMOVED, 'organization_admin', ORG], [GUARDIAN, 'parent', ORG],
    [FAR_ADMIN.accountId, 'organization_admin', OTHER_ORG],
  ]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await db.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)', [account, org, role, account !== LAPSED]);
  }
  await db.query('update pilot.accounts set active_flag = false where account_id = $1', [SWITCHED_OFF]);
  await db.query('update pilot.accounts set deleted_at = now() where account_id = $1', [REMOVED]);
  await db.query(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-bm', $2, 'Fixture Guardian')`, [ORG, GUARDIAN]);
  for (const athlete of [ATHLETE, TEAMMATE]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '2014-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [ORG, athlete, COACH],
    );
    await db.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-bm', $2, 'mother')`, [ORG, athlete]);
    await consent(athlete, 'signed', true);
  }
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3)`,
    [ORG, KEY, COACH],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  await query('select 1'); // the pool is now on the local server, whatever lock 1 reads later
  Object.assign(process.env, STAGING);
  (REGISTERED_MODELS as unknown[]).push(MODEL, SECOND_MODEL);
  download.mockImplementation(async (blobPath) => stored.get(blobPath)!);
  drafts = await import('./behaviourDrafts');
  reports = await import('./behaviourObservations');
});

afterAll(async () => {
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

describe('making a draft', () => {
  test('holds the rule\'s reading of every chance, the server\'s own hash, and who made it', async () => {
    const clip = await video();
    const text = runFile(clip.hash, (file) => { file.altered = [2]; });
    const { draftId, chances } = await make(clip, { runFile: text });
    expect(chances).toBe(3);
    expect(await draftOf(draftId)).toMatchObject({
      organization_id: ORG, athlete_id: ATHLETE, behaviour_key: KEY, video_session_id: clip.id, clip_sha256: clip.hash, rule: 'rear-glove-chin-1',
      model_name: MODEL.name, model_sha256: MODEL.sha256, model_runtime: MODEL.runtime, model_precision: 'fp32', crop_from: 'truth', altered: [2],
      ontology_version: 'boxing-ontology-0.5', run_file_sha256: sha256(text), chances_from: 'generator', synthetic: true,
      task_context_key: 'context:film_study', task_constraint: 'controlled', created_by_account_id: ADMIN.accountId,
      closed_at: null, stopped_at: null, withdrawn_at: null,
    });
    expect((await db.query(`select to_char(filmed_on, 'YYYY-MM-DD') as day from pilot.behaviour_observations_drafts where draft_id = $1`, [draftId])).rows).toEqual([{ day: FILMED }]);
    expect((await db.query('select chance, start_ms, middle_ms, end_ms, reading from pilot.behaviour_observations_draft_chances where draft_id = $1 order by chance', [draftId])).rows).toEqual([
      { chance: 1, start_ms: 1000, middle_ms: 1100, end_ms: 1200, reading: 'shown' },
      { chance: 2, start_ms: 2000, middle_ms: 2100, end_ms: 2200, reading: 'not_shown' },
      { chance: 3, start_ms: 3000, middle_ms: 3100, end_ms: 3200, reading: 'cannot_tell' },
    ]);
    // The audit says who and which draft, and nothing that names the athlete or the video.
    const audit = (await db.query('select event_type, actor_account_id, entity_type, details from pilot.audit_events where entity_id = $1', [draftId])).rows;
    expect(audit).toEqual([{ event_type: 'create', actor_account_id: ADMIN.accountId, entity_type: 'behaviour_draft', details: {} }]);
    // Written in the draft's own transaction, so neither is kept without the other.
    expect((await db.query(
      `select a.xmin::text = d.xmin::text as same from pilot.audit_events a, pilot.behaviour_observations_drafts d where a.entity_id = $1 and d.draft_id = $1::uuid`, [draftId],
    )).rows).toEqual([{ same: true }]);
    // Nor do its mirrors.
    for (const table of ['audit_events', 'shadow_events', 'shadow_telemetry_events']) {
      const rows = JSON.stringify((await db.query(`select to_jsonb(t) as row from pilot.${table} t where to_jsonb(t)::text like '%' || $1 || '%'`, [draftId])).rows);
      for (const text of [ATHLETE, clip.id, clip.hash, MODEL.name]) expect(rows).not.toContain(text);
    }
  });

  test('a clip filmed late in the evening is that gym day\'s, not the next UTC day\'s', async () => {
    const { draftId } = await make(await video({ recordedAt: parseInstantAsGymTime(`${FILMED}T23:30:00`)!.toISOString() }));
    expect((await db.query(`select to_char(filmed_on, 'YYYY-MM-DD') as day from pilot.behaviour_observations_drafts where draft_id = $1`, [draftId])).rows).toEqual([{ day: FILMED }]);
  });
});

describe('the four locks, each shut on its own', () => {
  test('the real lists are empty: nothing can be made anywhere yet', () => {
    expect(jest.requireActual('./poseDrafts/registered')).toEqual({ REGISTERED_CLIPS: [], REGISTERED_MODELS: [] });
  });

  test.each<[string, Record<string, string | undefined>]>([
    ['1: production\'s app name', { CONTAINER_APP_NAME: 'app-ppbf-production' }],
    ['1: no app name', { CONTAINER_APP_NAME: undefined }],
    ['1: a database that is not staging\'s', { AZURE_POSTGRES_CONNECTION_STRING: 'postgres://nobody:none@ppbf-pg-0.postgres.database.azure.com:5432/postgres' }],
    ['2: the setting is not there', { PPBF_POSE_DRAFT_TEST_ATHLETES: undefined }],
    ['2: the setting is empty', { PPBF_POSE_DRAFT_TEST_ATHLETES: '' }],
    ['2: only commas', { PPBF_POSE_DRAFT_TEST_ATHLETES: ' , ,' }],
    ['2: another athlete', { PPBF_POSE_DRAFT_TEST_ATHLETES: `${ORG}/${TEAMMATE}` }],
    ['2: the same athlete id in another gym', { PPBF_POSE_DRAFT_TEST_ATHLETES: `${OTHER_ORG}/${ATHLETE}` }],
    ['2: the gym alone', { PPBF_POSE_DRAFT_TEST_ATHLETES: ORG }],
  ])('lock %s', async (_name, env) => {
    const clip = await video();
    download.mockClear();
    const before = { ...process.env };
    try {
      for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      await refused('Pose drafts are not open here.', () => make(clip));
      expect(download).not.toHaveBeenCalled();
    } finally {
      Object.assign(process.env, before);
    }
    await expect(make(clip)).resolves.toMatchObject({ chances: 3 });
  });

  test('lock 2: an id holding a separator is nobody\'s, even when the text matches', async () => {
    const before = process.env.PPBF_POSE_DRAFT_TEST_ATHLETES;
    process.env.PPBF_POSE_DRAFT_TEST_ATHLETES = `${ORG}/a/b`;
    try {
      await refused('Pose drafts are not open here.', async () => make(await video(), { athleteId: 'a/b' }));
    } finally {
      process.env.PPBF_POSE_DRAFT_TEST_ATHLETES = before;
    }
  });

  test('lock 3: an unregistered clip is refused even when its run file says synthetic', async () => {
    const clip = await video({ registered: false });
    await refused('The run file is about a clip that is not registered.', () => make(clip));
    // Nor does claiming a registered clip's hash help: the server goes by the stored video.
    const registered = await video();
    await refused('That video is not a registered test clip.', () => make({ id: clip.id, hash: registered.hash }));
    const other = await video();
    await refused('The run file is about another clip.', () => make({ id: registered.id, hash: other.hash }));
  });

  test.each<[string, (file: File) => void]>([
    ['does not say synthetic', (file) => { file.synthetic = false; }],
    ['has times marked by a coach', (file) => { file.chances_from = 'coach'; }],
    ['has times found by the model', (file) => { file.chances_from = 'model'; }],
  ])('lock 4: a run file that %s', async (_name, change) => {
    const clip = await video();
    await refused('The run file was refused: wrong_value', () => make(clip, { runFile: runFile(clip.hash, change) }));
  });
});

describe('what else is refused, in plain words', () => {
  const adminsOnly = 'Only an organization admin of this gym can make or withdraw a draft.';
  test.each<[string, string, () => Promise<unknown>]>([
    ['a coach', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, accountId: COACH, role: 'coach' } })],
    ['a coach who says admin', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, accountId: COACH } })],
    ['an admin acting as a coach', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, role: 'coach' } })],
    ['an admin no longer in this gym', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, accountId: LAPSED } })],
    ['an admin whose account is off', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, accountId: SWITCHED_OFF } })],
    ['an admin whose account is removed', adminsOnly, async () => make(await video(), { actor: { ...ADMIN, accountId: REMOVED } })],
    ['another gym\'s admin', adminsOnly, async () => make(await video(), { actor: { ...FAR_ADMIN, organizationId: ORG } })],
    ['a run file that is not JSON', 'The run file was refused: not_json.', async () => make(await video(), { runFile: 'Fixture Athlete' })],
    ['a run file too long to store', 'out_of_range at clip.length_ms', async () => {
      const clip = await video();
      return make(clip, { runFile: runFile(clip.hash, (file) => { file.clip.length_ms = 2 ** 31; }) });
    }],
    ...(['name', 'sha256', 'runtime'] as const).map((part): [string, string, () => Promise<unknown>] => [
      `a model that matches in all but its ${part}`, 'The run file names a model that is not registered.', async () => {
        const clip = await video();
        return make(clip, { runFile: runFile(clip.hash, (file) => { file.model[part] = 'c'.repeat(64); }) });
      }]),
    ['a mix of two registered models', 'The run file names a model that is not registered.', async () => {
      const clip = await video();
      return make(clip, { runFile: runFile(clip.hash, (file) => { file.model.runtime = SECOND_MODEL.runtime; }) });
    }],
    ['a video id with a NUL after it', 'That is not a Film Study video of this athlete.', async () => {
      const clip = await video();
      return make({ ...clip, id: `${clip.id}\0` });
    }],
    ['a name with a NUL after it', 'That behaviour name is not on the active list.', async () => make(await video(), { behaviourKey: `${KEY}\0` })],
    ['a video whose file cannot be read', 'That video\'s file could not be read.', async () => {
      download.mockRejectedValueOnce(new Error('BlobNotFound path/video-bm-0'));
      return make(await video());
    }],
    ['a task that is not one', 'taskConstraint must be one of', async () => make(await video(), { taskConstraint: 'hard' })],
    ['a context that is not one', 'context must be one of', async () => make(await video(), { context: { attemptContext: 'backyard' } })],
    ['a drill this gym does not have', 'That drill is not in this gym\'s library.', async () => make(await video(), { context: { drillId: 'drill-nowhere' } })],
    ['a video that does not exist', 'That is not a Film Study video of this athlete.', async () => make({ ...(await video()), id: 'video-nowhere' })],
    ['another athlete\'s video', 'That is not a Film Study video of this athlete.', async () => make(await video({ athlete: TEAMMATE }))],
    ['a video of nobody', 'That is not a Film Study video of this athlete.', async () => make(await video({ athlete: null }))],
    ...['quarantined', 'infected', 'archived', 'processing'].map((status): [string, string, () => Promise<unknown>] => [
      `a video that is ${status}`, 'That video is not ready to use.', async () => make(await video({ status }))]),
    ['a video with no recording time', 'has no recording time', async () => make(await video({ recordedAt: null }))],
    ['a recording time still to come', 'recording time in the future', async () => make(await video({ recordedAt: addGymDays(new Date(), 2).toISOString() }))],
    ['a name not on the list', 'That behaviour name is not on the active list.', async () => make(await video(), { behaviourKey: 'bk_nowhere' })],
    ['a retired name', 'That behaviour name is not on the active list.', async () => {
      const behaviourKey = await addKey();
      await retire(behaviourKey);
      return make(await video(), { behaviourKey });
    }],
  ])('%s', async (_name, words, attempt) => refused(words, attempt));

  test('an athlete deleted from the roster', async () => {
    const clip = await video();
    await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [ATHLETE]);
    try {
      await refused('athlete does not belong to organization', () => make(clip));
    } finally {
      await db.query('update pilot.athletes set deleted_at = null where athlete_id = $1', [ATHLETE]);
    }
  });

  test('another child\'s video is refused as that, never by that child\'s consent', async () => {
    const clip = await video({ athlete: TEAMMATE });
    await consent(TEAMMATE, 'withdrawn', false);
    try {
      await refused('That is not a Film Study video of this athlete.', () => make(clip));
    } finally {
      await consent(TEAMMATE, 'signed', true);
    }
  });

  test('teaching footage', async () => {
    const clip = await video();
    await db.query(
      `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, training_context, join_code)
       values ('rec-bm-1', $1, $2, 'shadowboxing', 'FIXTURE1')`, [ORG, COACH],
    );
    await db.query(`insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number) values ('take-bm-1', 'rec-bm-1', $1, 1)`, [ORG]);
    await db.query(`update pilot.video_sessions set recording_session_id = 'rec-bm-1', capture_take_id = 'take-bm-1' where video_session_id = $1`, [clip.id]);
    await refused('That is not a Film Study video of this athlete.', () => make(clip));
  });

  test.each([
    ['filed under the filmed day and written on another', FILMED, undefined],
    ['of a moment that day, filed under another', DAY_BEFORE, RECORDED_AT],
  ])('a live report %s', async (_name, date, observedAt) => {
    const behaviourKey = await addKey();
    await reports.recordBehaviourObservation({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey, observerAccountId: COACH, authorRole: 'coach', session: { date },
      context: { attemptContext: 'open_floor' }, taskConstraint: 'live', polarity: 'occurrence', attributionTarget: 'athlete', attributionCertainty: 'stated',
      observedAt,
    });
    await refused('This athlete already has a report on that behaviour from the day this was filmed.', async () => make(await video(), { behaviourKey }));
  });

  test.each<[string, 'signed' | 'withdrawn', string]>([
    ['withdrawn', 'withdrawn', 'withdrawn media consent'], ['photo only', 'signed', 'photo-only media consent'],
  ])('consent that is %s, and the video is never opened', async (_name, status, words) => {
    const clip = await video();
    download.mockClear();
    await consent(ATHLETE, status, false);
    try {
      await refused(words, () => make(clip));
      expect(download).not.toHaveBeenCalled();
    } finally {
      await consent(ATHLETE, 'signed', true);
    }
  });

  test('a clip that already has a draft for that behaviour, under any video; another behaviour is another draft', async () => {
    const clip = await video({ bytes: 'one clip uploaded twice' });
    const again = await video({ bytes: 'one clip uploaded twice' });
    await make(clip);
    await refused('This clip already has a draft for that behaviour.', () => make(clip));
    await refused('This clip already has a draft for that behaviour.', () => make(again));
    await expect(make(clip, { behaviourKey: await addKey() })).resolves.toMatchObject({ chances: 3 });
  });

  test('an athlete with a report on that behaviour from the day it was filmed; a tap in another draft, or a report from another day, is no bar', async () => {
    const behaviourKey = await addKey();
    const report = (day: string, time: string) => reports.recordBehaviourObservation({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey, observerAccountId: COACH, authorRole: 'coach', session: { date: day },
      context: { attemptContext: 'open_floor' }, taskConstraint: 'live', polarity: 'occurrence', attributionTarget: 'athlete', attributionCertainty: 'stated',
      observedAt: parseInstantAsGymTime(`${day}T${time}`)!.toISOString(),
    });
    const { draftId } = await make(await video(), { behaviourKey });
    await tap(draftId);
    await report(DAY_BEFORE, '23:30:00'); // the filmed day already, in UTC
    await expect(make(await video(), { behaviourKey })).resolves.toMatchObject({ chances: 3 });
    await report(FILMED, '23:30:00');
    await refused('This athlete already has a report on that behaviour from the day this was filmed.', async () => make(await video(), { behaviourKey }));
  });
});

describe('something changing at the same moment is waited for, then seen', () => {
  test('a guardian withdrawing consent', async () => {
    const clip = await video();
    const before = await draftCount();
    try {
      expect(await during(async (holder) => {
        await holder.query('select 1 from pilot.guardian_links where organization_id = $1 and athlete_id = $2 for update', [ORG, ATHLETE]);
        await consent(ATHLETE, 'withdrawn', false, holder);
      }, () => make(clip))).toContain('withdrawn media consent');
    } finally {
      await consent(ATHLETE, 'signed', true);
    }
    expect(await draftCount()).toBe(before);
  });

  test('the video being archived', async () => {
    const clip = await video();
    expect(await during((holder) => holder.query(`update pilot.video_sessions set status = 'archived' where video_session_id = $1`, [clip.id]), () => make(clip)))
      .toBe('That video is not ready to use.');
  });

  test('an athlete being tagged on it, whose consent was not asked', async () => {
    const clip = await video();
    const tag = (client: Client) => client.query(
      `insert into pilot.video_clip_tags (organization_id, tag_id, video_session_id, athlete_id, event_kind, note, tagged_by_account_id)
       values ($1, $2, $3, $4, 'sparring', '', $5)`, [ORG, `vct_${randomUUID()}`, clip.id, TEAMMATE, COACH],
    );
    expect(await during(async (holder) => {
      await holder.query('select 1 from pilot.video_sessions where video_session_id = $1 for update', [clip.id]);
      await tag(holder);
    }, () => make(clip))).toBe('Someone has just changed who is in that video. Try again.');
    // Asked again, that athlete's consent counts.
    await consent(TEAMMATE, 'withdrawn', false);
    try {
      await refused('withdrawn media consent', () => make(clip));
    } finally {
      await consent(TEAMMATE, 'signed', true);
    }
    await expect(make(clip)).resolves.toMatchObject({ chances: 3 });
  });

  test('the video\'s file changing while it is read', async () => {
    const clip = await video();
    download.mockImplementationOnce(async (blobPath) => {
      await db.query(`update pilot.video_sessions set blob_path = 'path/elsewhere' where video_session_id = $1`, [clip.id]);
      return stored.get(blobPath)!;
    });
    await refused('That video has just changed. Try again.', () => make(clip));
  });

  test('the maker losing the role while the video is read', async () => {
    const clip = await video();
    const role = (to: string) => db.query('update pilot.organization_memberships set role = $2 where account_id = $1', [ADMIN.accountId, to]);
    download.mockImplementationOnce(async (blobPath) => {
      await role('coach');
      return stored.get(blobPath)!;
    });
    try {
      await refused('Only an organization admin of this gym', () => make(clip));
    } finally {
      await role('organization_admin');
    }
  });

  test('two makes of one clip: one draft, and one audit event', async () => {
    const clip = await video();
    const audits = async () => (await db.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'behaviour_draft'`)).rows[0].n as number;
    const before = await audits();
    const results = await Promise.allSettled([make(clip), make(clip)]);
    expect(await audits()).toBe(before + 1);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('This clip already has a draft for that behaviour.');
  });

  test('its name being retired: the make waits, and finds it retired', async () => {
    const behaviourKey = await addKey();
    const clip = await video();
    expect(await during((holder) => holder.query(`update pilot.behaviour_keys set status = 'retired' where behaviour_key = $1`, [behaviourKey]), () => make(clip, { behaviourKey })))
      .toBe('That behaviour name is not on the active list.');
  });

  test('its own READ COMMITTED, whatever the database\'s default, for a make and for a retire', async () => {
    const clip = await video();
    await db.query(`alter database ${DB_NAME} set default_transaction_isolation = 'repeatable read'`);
    process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
    await closePool();
    await query('select 1');
    Object.assign(process.env, STAGING);
    try {
      expect(await during((holder) => holder.query(`update pilot.video_sessions set status = 'archived' where video_session_id = $1`, [clip.id]), () => make(clip)))
        .toBe('That video is not ready to use.');
      const behaviourKey = await addKey();
      const { draftId } = await make(await video());
      expect(await during((holder) => copyDraft(holder, draftId, behaviourKey), () => retire(behaviourKey))).toBe('A draft is open on this behaviour. Close or withdraw it first.');
    } finally {
      await db.query(`alter database ${DB_NAME} reset default_transaction_isolation`);
      process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
      await closePool();
      await query('select 1');
      Object.assign(process.env, STAGING);
    }
  });
});

describe('withdrawing a draft', () => {
  const withdraw = (draftId: string, actor = ADMIN) => drafts.withdrawBehaviourDraft({ actor, draftId });

  test('frees its clip for another, and says who', async () => {
    const clip = await video();
    const { draftId } = await make(clip);
    await withdraw(draftId);
    expect((await draftOf(draftId)).withdrawn_at).toBeInstanceOf(Date);
    expect((await db.query(`select actor_account_id, entity_type, details from pilot.audit_events where entity_id = $1 and event_type = 'update'`, [draftId])).rows)
      .toEqual([{ actor_account_id: ADMIN.accountId, entity_type: 'behaviour_draft', details: { withdrawn: true } }]);
    await expect(make(clip)).resolves.toMatchObject({ chances: 3 });
    await expect(withdraw(draftId)).rejects.toThrow('That draft was already withdrawn.');
  });

  test.each<[string, string, (draftId: string) => Promise<unknown>]>([
    ['once a coach has tapped it', 'A coach has already tapped in this draft, so it cannot be withdrawn.', async (id) => { await tap(id); return withdraw(id); }],
    ['once it is closed', 'That draft is closed, so it cannot be withdrawn.', async (id) => {
      await db.query('update pilot.behaviour_observations_drafts set closed_at = now() where draft_id = $1', [id]);
      return withdraw(id);
    }],
    ['by a coach', 'Only an organization admin of this gym', (id) => withdraw(id, { ...ADMIN, accountId: COACH, role: 'coach' })],
    ['by another gym\'s admin', 'That draft is not in this gym.', (id) => withdraw(id, FAR_ADMIN)],
    ['by an id that is not one', 'draft is invalid.', (id) => withdraw(`${id}\0`)],
  ])('is refused %s', async (_name, words, attempt) => {
    const { draftId } = await make(await video());
    await expect(attempt(draftId)).rejects.toThrow(words);
    expect((await draftOf(draftId)).withdrawn_at).toBeNull();
    expect((await db.query(`select 1 from pilot.audit_events where entity_id = $1 and event_type = 'update'`, [draftId])).rows).toEqual([]);
  });

  test('waits for a close in flight, and says it is closed', async () => {
    const { draftId } = await make(await video());
    expect(await during((holder) => holder.query('update pilot.behaviour_observations_drafts set closed_at = now() where draft_id = $1', [draftId]), () => withdraw(draftId)))
      .toBe('That draft is closed, so it cannot be withdrawn.');
  });

  test('waits for a tap in flight, and is then refused', async () => {
    const { draftId } = await make(await video());
    const chance = reports.draftEpisodeId(ORG, draftId, 1);
    expect(await during((holder) => holder.query(
      `insert into pilot.behaviour_observations
         (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity, attribution_target,
          attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, draft_id, draft_chance)
       values ($1, $2, $3, $4, 'day:' || $5::text, 'context:film_study', 'controlled', 'occurrence', 'unresolved', 'uncertain', 'coach_tag', 'moderate', $6, 'coach', $7, $8, 1)`,
      [ORG, ATHLETE, KEY, chance, FILMED, COACH, RECORDED_AT, draftId],
    ), () => withdraw(draftId))).toBe('A coach has already tapped in this draft, so it cannot be withdrawn.');
  });
});

describe('retiring a name', () => {
  const words = 'A draft is open on this behaviour. Close or withdraw it first.';
  test.each<[string, (draftId: string) => Promise<unknown>]>([
    ['withdrawn', (id) => drafts.withdrawBehaviourDraft({ actor: ADMIN, draftId: id })],
    ['closed', (id) => db.query('update pilot.behaviour_observations_drafts set closed_at = now() where draft_id = $1', [id])],
  ])('is refused while a draft on it is open, and allowed once that is %s', async (_name, end) => {
    const behaviourKey = await addKey();
    const { draftId } = await make(await video(), { behaviourKey });
    await expect(retire(behaviourKey)).rejects.toThrow(words);
    await end(draftId);
    await expect(retire(behaviourKey)).resolves.toMatchObject({ status: 'retired' });
  });

  test('is not held up by a purged athlete\'s open draft', async () => {
    const behaviourKey = await addKey();
    const { draftId } = await make(await video(), { behaviourKey });
    await db.query("set session_replication_role = 'replica'");
    try {
      await db.query(
        `update pilot.behaviour_observations_drafts set athlete_id = 'anon_' || gen_random_uuid(), video_session_id = null, clip_sha256 = null,
           run_file_sha256 = null, deidentified_at = now() where draft_id = $1`, [draftId],
      );
    } finally {
      await db.query("set session_replication_role = 'origin'");
    }
    await expect(retire(behaviourKey)).resolves.toMatchObject({ status: 'retired' });
  });

  test('waits for a draft being made on it, and then sees it', async () => {
    const behaviourKey = await addKey();
    const { draftId } = await make(await video());
    const outcome = await during((holder) => copyDraft(holder, draftId, behaviourKey), () => retire(behaviourKey));
    expect(outcome).toBe(words);
  });
});
