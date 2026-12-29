// Real PostgreSQL proof of ALGO-POSE-SLICE-4 (issue #3005, PLAN 8143043928, GO 8143179056), all of it through the routes: the
// pose-draft routes let nobody do more than the server functions allow, and while a draft on a video is open, no Film Study
// read shows the text of a note on that video. Only the session lookup is replaced.
//
// Every id, name, hash, clip and note is made up. The registered lists are stand-ins. Spins up the disposable local-only
// embedded Postgres the other suites use. It NEVER connects to production or staging: the staging address below is only read
// by lock 1, after the pool is already on the local server.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import * as intelligenceRoute from '../../../app/api/pilot/coach/athlete-intelligence/route';
import * as draftRoute from '../../../app/api/pilot/coach/behaviour-drafts/[draftId]/route';
import * as draftsRoute from '../../../app/api/pilot/coach/behaviour-drafts/route';
import * as reviewRoute from '../../../app/api/pilot/coach/intervention-review/route';
import * as proposalsRoute from '../../../app/api/pilot/shadow/film-study/proposals/route';
import * as jobRoute from '../../../app/api/pilot/shadow/jobs/[jobId]/route';
import * as jobsRoute from '../../../app/api/pilot/shadow/jobs/route';
import * as feedRoute from '../../../app/api/pilot/shadow/observation-projection/route';
import { addGymDays, gymDayIso } from '../../lib/gymTime';
import type { PilotPrincipal } from './auth';
import { downloadPilotVideoFile } from './blob';
import { BODY_POINTS_0_4 } from './calibration/ontology';
import { closePool, query } from './db';
import { requirePrincipal } from './http';
import { REGISTERED_CLIPS, REGISTERED_MODELS } from './poseDrafts/registered';

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));
jest.mock('./blob', () => ({ ...jest.requireActual('./blob'), downloadPilotVideoFile: jest.fn() }));
// Every statement still runs; `before` may do something first, and `seen` keeps the text of each.
const statements = { seen: [] as string[], before: null as null | ((text: string) => Promise<void>) };
jest.mock('./db', () => {
  const actual = jest.requireActual('./db');
  const first = async (text: string) => { statements.seen.push(text); await statements.before?.(text); };
  return {
    ...actual,
    query: async (text: string, params?: unknown[]) => { await first(text); return actual.query(text, params); },
    queryOne: async (text: string, params?: unknown[]) => { await first(text); return actual.queryOne(text, params); },
    withTransaction: (work: (client: object) => unknown) => actual.withTransaction((client: { query: (...args: unknown[]) => unknown }) => work(
      new Proxy(client, { get: (target, key) => (key !== 'query' ? Reflect.get(target, key) : async (...args: unknown[]) => {
        await first(String(args[0]));
        return target.query(...args);
      }) }),
    )),
  };
});
jest.mock('./poseDrafts/registered', () => ({ REGISTERED_CLIPS: [], REGISTERED_MODELS: [] }));
const signedIn = jest.mocked(requirePrincipal);

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-open-draft-videos-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_open_draft_videos';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const ORG = 'org-od-1';
const OTHER_ORG = 'org-od-2';
const ATHLETE = 'ath-od-1';
const FAR_ATHLETE = 'ath-od-2';
const KEY = 'bk_fixture_od';
const as = (accountId: string, role: string, organizationId = ORG, athleteId: string | null = null) => (
  { accountId, role, organizationId, athleteId, sessionToken: 'token', authProvider: 'microsoft' }) as unknown as PilotPrincipal;
const ADMIN = as('acct-od-admin', 'organization_admin');
const COACH = as('acct-od-coach', 'coach');
const COACH_B = as('acct-od-coach-b', 'coach');
const PARENT = as('acct-od-parent', 'parent');
const ATHLETE_LOGIN = as('acct-od-athlete', 'athlete', ORG, ATHLETE);
const FAR_ADMIN = as('acct-od-far', 'organization_admin', OTHER_ORG);
const MODEL = { name: 'made-up-model', sha256: 'a'.repeat(64), runtime: 'made-up-runtime 1.0' };
const STAGING = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgres://nobody:none@ppbf-pg-staging-0.postgres.database.azure.com:5432/ppbf_staging',
  PPBF_POSE_DRAFT_TEST_ATHLETES: `${ORG}/${ATHLETE}`,
};
const HELD = 'Film Study note, held while a draft on this video is open';

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const connectionString = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
async function connect(database = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(database) });
  await client.connect();
  return client;
}

/** One request, as somebody: the status, and the body both read and as sent. */
async function ask(who: PilotPrincipal, call: () => Promise<Response>) {
  signedIn.mockResolvedValue(who);
  const response = await call();
  const sent = await response.text();
  return { status: response.status, sent, body: JSON.parse(sent), cache: response.headers.get('cache-control') };
}
const request = (url: string, method = 'GET', body?: unknown) => new NextRequest(`http://localhost/api/pilot/${url}`, {
  method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
});
const at = (draftId: string) => ({ params: Promise.resolve({ draftId }) });
const list = (who: PilotPrincipal) => ask(who, () => draftsRoute.GET(request('coach/behaviour-drafts')));
const read = (who: PilotPrincipal, id: string) => ask(who, () => draftRoute.GET(request(`coach/behaviour-drafts/${id}`), at(id)));
const act = (who: PilotPrincipal, id: string, body: unknown) => ask(who, () => draftRoute.PATCH(request(`coach/behaviour-drafts/${id}`, 'PATCH', body), at(id)));
const make = (who: PilotPrincipal, clip: { id: string; hash: string }, over: object = {}) => ask(who, () => draftsRoute.POST(request('coach/behaviour-drafts', 'POST', {
  runFile: runFile(clip.hash), videoSessionId: clip.id, athleteId: ATHLETE, behaviourKey: KEY, attemptContext: 'film_study', taskConstraint: 'controlled', ...over,
})));
async function draftOn(clip: { id: string; hash: string }): Promise<string> {
  const made = await make(ADMIN, clip);
  expect([made.status, made.sent]).toEqual([201, expect.stringContaining('draftId')]);
  return made.body.draft.draftId;
}
const close = (id: string) => act(COACH, id, { action: 'close', evenIfOneReader: true });
const draftCount = async () => (await db.query('select count(*)::int as n from pilot.behaviour_observations_drafts')).rows[0].n as number;

let made = 0;
const stored = new Map<string, Buffer>();
async function video(org = ORG, athlete = ATHLETE, id = `video-od-${made + 1}`) {
  made += 1;
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status, recorded_at)
     values ($1, $2, $3, $4, 'Fixture clip', 'path/' || $1, 'clip.mp4', 1024, 'video/mp4', 'ready', $5)`,
    [id, org, org === ORG ? COACH.accountId : FAR_ADMIN.accountId, athlete, `${gymDayIso(addGymDays(new Date(), -5))}T22:00:00.000Z`],
  );
  const content = Buffer.from(`made-up clip ${made}`);
  stored.set(`path/${id}`, content);
  const hash = createHash('sha256').update(content).digest('hex');
  (REGISTERED_CLIPS as string[]).push(hash);
  return { id, hash };
}

/** Three chances: the rear glove above the chin, below it, and not visible. */
function runFile(hash: string): string {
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
  return JSON.stringify({
    format: 'ppbf-pose-run-1',
    model: { ...MODEL, precision: 'fp32', evidence: {}, visible_threshold: 0.5, input_size: 192, point_order: 'BODY_POINTS_0_4', decode: 'argmax+quarter-cell' },
    ontology_version: 'boxing-ontology-0.5', synthetic: true, altered: false, clip: { sha256: hash, width: 640, height: 480, length_ms: 10_000 },
    crop_from: 'truth', chances_from: 'generator', outside_count: 0, chances: [chance(1000, 0.4), chance(2000, 0.6), chance(3000, null)],
  });
}

/** A Film Study note, and its words. `state` as stored; a coach's own report of what the model missed when `coach`. */
async function note(videoId: string, state: 'pending_review' | 'accepted' = 'pending_review', { org = ORG, athlete = ATHLETE, coach = false, age = 0, id = randomUUID() as string } = {}) {
  const words = `made-up note ${id}`;
  await db.query(
    `insert into pilot.shadow_film_study_proposals
       (proposal_id, organization_id, athlete_id, video_session_id, origin, observation_text, evidence_id, model_deployment, frames_analyzed,
        reported_by_account_id, review_state, reviewed_by_account_id, reviewed_by_role, reviewed_at, created_at)
     values ($1, $2, $3, $4, $5, $6, 'film:' || $4, $7, $8, $9, $10, $11, $12, $13, now() - make_interval(mins => $14))`,
    [
      id, org, athlete, videoId, coach ? 'coach_reported' : 'model_proposed', words, coach ? null : 'made-up-deployment', coach ? null : 6,
      coach ? COACH.accountId : null, state, ...(state === 'accepted' ? [COACH.accountId, 'coach', new Date()] : [null, null, null]), age,
    ],
  );
  return { id, words };
}
async function job(who: PilotPrincipal, output: object, type = 'film_study'): Promise<string> {
  const { rows } = await db.query(
    `insert into pilot.shadow_jobs (job_type, organization_id, account_id, subject_id, role, status, output_payload, safety_status, completed_at)
     values ($1, $2, $3, $4, $5, 'completed', $6, 'passed', now()) returning job_id::text as id`, [type, ORG, who.accountId, ATHLETE, who.role, output],
  );
  return rows[0].id;
}

const readJob = (who: PilotPrincipal, jobId: string) => ask(who, () => jobRoute.GET(request(`shadow/jobs/${jobId}`), { params: Promise.resolve({ jobId }) }));
/** Every read of a Film Study note's text, by whoever may make it. */
const READS: Record<string, (who?: PilotPrincipal) => Promise<{ status: number; sent: string }>> = {
  'the waiting proposals': (who = COACH) => ask(who, () => proposalsRoute.GET(request('shadow/film-study/proposals'))),
  'every proposal': (who = COACH) => ask(who, () => proposalsRoute.GET(request('shadow/film-study/proposals?state=all'))),
  'one athlete\'s proposals': (who = COACH) => ask(who, () => proposalsRoute.GET(request(`shadow/film-study/proposals?state=all&athlete_id=${ATHLETE}`))),
  'athlete intelligence': (who = COACH) => ask(who, () => intelligenceRoute.GET(request(`coach/athlete-intelligence?athlete_id=${ATHLETE}`))),
  'the athlete\'s own feed': () => ask(ATHLETE_LOGIN, () => feedRoute.POST(request('shadow/observation-projection', 'POST', {}))),
  'the records that may be linked': (who = COACH) => ask(who, () => reviewRoute.GET(request('coach/intervention-review?eligible_for=exec-od-1'))),
  'the records already linked': (who = COACH) => ask(who, () => reviewRoute.GET(request('coach/intervention-review'))),
  'the job list': (who = COACH) => ask(who, () => jobsRoute.GET(request('shadow/jobs?limit=100'))),
};
const PENDING_ONLY = 'the waiting proposals';
const link = (noteId: string) => db.query(
  `insert into pilot.intervention_evidence_links
     (organization_id, link_id, execution_id, evidence_role, source_kind, source_id, status, removed_reason, linked_by_account_id)
   values ($1, $2, 'exec-od-1', 'immediate_post', 'film_study', $3, 'active', '', $4)`, [ORG, `link-${noteId}`, noteId, COACH.accountId],
);
/** The notes on one video, one in each place a note can be read. */
async function notesOn(videoId: string) {
  const [waiting, accepted] = [await note(videoId), await note(videoId, 'accepted')];
  await link(accepted.id);
  const jobId = await job(COACH, { proposalId: accepted.id, videoSessionId: videoId, athleteId: ATHLETE, observation: accepted.words });
  return { waiting, accepted, jobId, wordsIn: (name: string) => (name === PENDING_ONLY ? waiting.words : accepted.words) };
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
  for (const { accountId, role, organizationId } of [ADMIN, COACH, COACH_B, PARENT, FAR_ADMIN]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, organizationId]);
    await db.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [accountId, organizationId, role]);
  }
  await db.query(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-od', $2, 'Fixture Guardian')`, [ORG, PARENT.accountId]);
  for (const [org, athlete, coach] of [[ORG, ATHLETE, COACH.accountId], [OTHER_ORG, FAR_ATHLETE, FAR_ADMIN.accountId]]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '2014-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [org, athlete, coach],
    );
  }
  await db.query(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-od', $2, 'mother')`, [ORG, ATHLETE]);
  await db.query(
    `insert into pilot.waivers (organization_id, waiver_id, athlete_id, parent_id, waiver_type, signed_by_name, signed_by_role, signed_at, consent_version, status, covers_video)
     values ($1, gen_random_uuid(), $2, 'parent-od', 'photo_media', 'Fixture Guardian', 'parent', clock_timestamp(), 'v1', 'signed', true)`, [ORG, ATHLETE],
  );
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, athlete_id, auth_provider) values ($1, 'athlete', $2, $3, 'microsoft')`, [ATHLETE_LOGIN.accountId, ORG, ATHLETE],
  );
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3)`,
    [ORG, KEY, COACH.accountId],
  );
  await db.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, version, title, target_problem, hypothesis, intervention_description, expected_outcome, created_by_account_id)
     values ($1, 'proto-od-1', 'proto-od-1', 1, 'Fixture block', 'fixture', 'fixture', 'fixture', 'fixture', $2)`, [ORG, ADMIN.accountId],
  );
  await db.query(
    `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, version, athlete_id, protocol_id, protocol_version, recorded_by_account_id, status)
     values ($1, 'exec-od-1', 'exec-od-1', 1, $2, 'proto-od-1', 1, $3, 'completed')`, [ORG, ATHLETE, ADMIN.accountId],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  await query('select 1'); // the pool is now on the local server, whatever lock 1 reads later
  Object.assign(process.env, STAGING);
  (REGISTERED_MODELS as unknown[]).push(MODEL);
  jest.mocked(downloadPilotVideoFile).mockImplementation(async (blobPath) => stored.get(blobPath)!);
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

describe('the pose-draft routes, over the real server functions', () => {
  test('an admin makes one, two coaches tap it blind, and closing shows what each read', async () => {
    const clip = await video();
    const created = await make(ADMIN, clip);
    expect([created.status, created.body]).toEqual([201, { ok: true, draft: { draftId: expect.any(String), chances: 3 } }]);
    const id = created.body.draft.draftId;
    expect((await act(COACH, id, { action: 'tap', chance: 1, polarity: 'occurrence' })).body).toEqual({ ok: true, tap: { chance: 1, polarity: 'occurrence' } });

    const seen = await read(COACH_B, id);
    expect([seen.status, seen.cache]).toEqual([200, 'no-store']);
    expect(seen.body.draft).toMatchObject({ state: 'open', mayTap: true, canTapNow: true });
    expect(seen.body.draft.chances.map(({ mine, taps, reading }: Record<string, unknown>) => [mine, taps, reading])).toEqual(Array(3).fill([null, null, null]));
    for (const secret of ['occurrence', 'shown', 'cannot_tell', COACH.accountId, ADMIN.accountId, clip.hash, MODEL.name]) expect(seen.sent).not.toContain(secret);
    const listed = await list(COACH_B);
    expect([listed.status, listed.cache]).toEqual([200, 'no-store']);
    expect(listed.body.drafts.find((draft: { draftId: string }) => draft.draftId === id)).toEqual({
      draftId: id, athleteId: ATHLETE, behaviourKey: KEY, filmedOn: expect.any(String), state: 'open', mayTap: true, canTapNow: true,
    });
    expect((await read(ADMIN, id)).body.draft).toMatchObject({ mayTap: false, canTapNow: false });

    const asked = await act(COACH, id, { action: 'close', evenIfOneReader: false });
    expect([asked.status, asked.body.code]).toEqual([409, 'POSE_DRAFT_ONE_READER']);
    await act(COACH_B, id, { action: 'tap', chance: 1, polarity: 'counterexample' });
    expect((await act(COACH, id, { action: 'close', evenIfOneReader: false })).body).toEqual({ ok: true, closed: true, stopped: false });
    expect((await read(COACH_B, id)).body.draft.chances[0]).toMatchObject({ mine: 'counterexample', taps: { shown: 1, notShown: 1 }, reading: 'shown' });
  });

  test('a coach and the legacy admin name can neither make nor withdraw; the organization admin can do both', async () => {
    const clip = await video();
    const before = await draftCount();
    for (const who of [COACH, { ...ADMIN, role: 'admin' } as PilotPrincipal]) {
      const refused = await make(who, clip);
      expect([refused.status, refused.body.error]).toEqual([403, 'Only an organization admin of this gym can make or withdraw a draft.']);
    }
    expect(await draftCount()).toBe(before);
    const id = await draftOn(clip);
    expect((await act(COACH, id, { action: 'withdraw' })).status).toBe(403);
    expect((await read(COACH, id)).body.draft.state).toBe('open');
    expect((await act(ADMIN, id, { action: 'withdraw' })).body).toEqual({ ok: true });
    expect((await read(COACH, id)).body.draft.state).toBe('withdrawn');
  });

  test('another gym\'s admin finds no such draft, by any verb, and nothing changes', async () => {
    const id = await draftOn(await video());
    for (const answer of [
      await read(FAR_ADMIN, id),
      await act(FAR_ADMIN, id, { action: 'tap', chance: 1, polarity: 'occurrence' }),
      await act(FAR_ADMIN, id, { action: 'close', evenIfOneReader: true }),
      await act(FAR_ADMIN, id, { action: 'withdraw' }),
    ]) expect([answer.status, answer.body]).toEqual([400, { error: 'That draft is not in this gym.' }]);
    expect((await list(FAR_ADMIN)).body.drafts).toEqual([]);
    expect((await read(COACH, id)).body.draft.state).toBe('open');
  });

  test('outside staging every verb is refused in the function\'s own words, and the draft is left as it was', async () => {
    const [clip, spare] = [await video(), await video()];
    const id = await draftOn(clip);
    const before = await draftCount();
    process.env.CONTAINER_APP_NAME = 'app-ppbf-production';
    try {
      for (const answer of [
        await list(COACH), await read(COACH, id), await make(ADMIN, spare),
        await act(COACH, id, { action: 'tap', chance: 1, polarity: 'occurrence' }),
        await act(COACH, id, { action: 'close', evenIfOneReader: true }),
        await act(ADMIN, id, { action: 'withdraw' }),
      ]) expect([answer.status, answer.body]).toEqual([403, { error: 'Pose drafts are not open here.' }]);
    } finally {
      process.env.CONTAINER_APP_NAME = STAGING.CONTAINER_APP_NAME;
    }
    expect([await draftCount(), (await read(COACH, id)).body.draft.state]).toEqual([before, 'open']);
  });

  test('a run file the reader refuses makes nothing, and none of its own text is answered or logged', async () => {
    const clip = await video();
    const before = await draftCount();
    const logs = (['log', 'info', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => {}));
    try {
      const file = JSON.parse(runFile(clip.hash));
      const answers = [
        await make(ADMIN, clip, { runFile: 'made-up secret words' }),
        await make(ADMIN, clip, { runFile: JSON.stringify({ ...file, synthetic: 'made-up secret words' }) }),
        await make(ADMIN, clip, { runFile: JSON.stringify({ ...file, 'made-up secret words': 1 }) }),
      ];
      expect(answers.map(({ status, body }) => [status, body.error])).toEqual([
        [400, 'The run file was refused: not_json.'], [400, 'The run file was refused: wrong_value at synthetic.'], [400, 'The run file was refused: unknown_key.'],
      ]);
      expect(JSON.stringify([answers, logs.map((log) => log.mock.calls)])).not.toContain('secret');
    } finally {
      logs.forEach((log) => log.mockRestore());
    }
    expect(await draftCount()).toBe(before);
  });
});

describe('a Film Study note\'s text while a draft on its video is open', () => {
  test.each(Object.keys(READS))('%s: shown before the draft, held while it is open from whoever asks, shown again once it is closed', async (name) => {
    const clip = await video();
    const { wordsIn } = await notesOn(clip.id);
    const other = await notesOn((await video()).id);
    const words = wordsIn(name);
    const answers = async (who?: PilotPrincipal) => {
      const { status, sent } = await READS[name](who);
      expect(status).toBe(200);
      expect(sent).toContain(other.wordsIn(name)); // another video's note is never held
      return sent;
    };
    expect(await answers()).toContain(words);
    const id = await draftOn(clip);
    expect(await answers()).not.toContain(words);
    expect(await answers(ADMIN)).not.toContain(words); // the maker too
    await close(id);
    expect(await answers()).toContain(words);
  });

  test('a withdrawn draft holds nothing', async () => {
    const clip = await video();
    const { waiting } = await notesOn(clip.id);
    const id = await draftOn(clip);
    expect((await READS[PENDING_ONLY]()).sent).not.toContain(waiting.words);
    await act(ADMIN, id, { action: 'withdraw' });
    expect((await READS[PENDING_ONLY]()).sent).toContain(waiting.words);
  });

  test('a coach\'s own report on the video is held too', async () => {
    const clip = await video();
    const { words } = await note(clip.id, 'pending_review', { coach: true });
    const id = await draftOn(clip);
    expect((await READS[PENDING_ONLY]()).sent).not.toContain(words);
    await close(id);
    expect((await READS[PENDING_ONLY]()).sent).toContain(words);
  });

  test('one job, read by the coach who asked for it and by an admin: its output is null, and the rest is as it was', async () => {
    const clip = await video();
    const { jobId, accepted } = await notesOn(clip.id);
    const before = await readJob(COACH, jobId);
    expect(before.body.output).toMatchObject({ observation: accepted.words });
    const id = await draftOn(clip);
    for (const who of [COACH, ADMIN]) expect((await readJob(who, jobId)).body).toEqual({ ...before.body, output: null });
    await close(id);
    expect((await readJob(COACH, jobId)).body).toEqual(before.body);
  });

  test('while any video is held, a Film Study output that names no video is held; another kind of job never is', async () => {
    const nameless = await job(COACH, { observation: 'made-up nameless note' });
    const clip = await video();
    const board = await job(COACH, { videoSessionId: clip.id, summary: 'made-up summary' }, 'board_summary');
    const id = await draftOn(clip);
    expect((await readJob(COACH, nameless)).body.output).toBeNull();
    expect((await readJob(COACH, board)).body.output).toMatchObject({ summary: 'made-up summary' });
    await close(id);
    // Every other test here closes or withdraws what it opened, or this would still be held.
    const left = await db.query('select draft_id::text as id from pilot.behaviour_observations_drafts where closed_at is null and withdrawn_at is null');
    for (const { id: open } of left.rows) await close(open);
    expect((await readJob(COACH, nameless)).body.output).toMatchObject({ observation: 'made-up nameless note' });
  });

  test('a linked record keeps its place and its date, with its words held', async () => {
    const clip = await video();
    const { accepted } = await notesOn(clip.id);
    const linked = async () => (await ask(COACH, () => reviewRoute.GET(request('coach/intervention-review')))).body.items[0].evidence
      .find((link: { source_id: string }) => link.source_id === accepted.id).source_record;
    const before = await linked();
    expect(before.description).toBe(accepted.words);
    const id = await draftOn(clip);
    expect(await linked()).toEqual({ ...before, description: HELD });
    await close(id);
    expect(await linked()).toEqual(before);
  });

  test('a verdict is still recorded, and its answer leaves the words out', async () => {
    const clip = await video();
    const verdict = (proposal_id: string, body: object) => ask(COACH, () => proposalsRoute.PATCH(request('shadow/film-study/proposals', 'PATCH', { proposal_id, ...body })));
    const [first, second] = [await note(clip.id), await note(clip.id)];
    const id = await draftOn(clip);
    const corrected = await verdict(first.id, { verdict: 'corrected', corrected_observation_text: 'made-up correction' });
    expect(corrected.body.proposal).toMatchObject({ review_state: 'corrected', observation_text: null, corrected_observation_text: null });
    const accepted = await verdict(first.id, { verdict: 'accepted' });
    expect([accepted.status, accepted.body.proposal.review_state]).toEqual([200, 'accepted']);
    expect(accepted.sent).not.toMatch(/made-up (note|correction)/);
    expect((await db.query('select review_state, observation_text, corrected_observation_text from pilot.shadow_film_study_proposals where proposal_id = $1', [first.id])).rows)
      .toEqual([{ review_state: 'accepted', observation_text: first.words, corrected_observation_text: 'made-up correction' }]);
    await close(id);
    expect((await verdict(second.id, { verdict: 'accepted' })).body.proposal).toMatchObject({ observation_text: second.words });
  });

  test('held notes take no place in a list that is cut short', async () => {
    const [held, shown] = [await video(), await video()];
    // Older than everything else, so an unfiltered queue (oldest first, 100 rows) would hold nothing but these.
    for (let i = 0; i < 100; i += 1) await note(held.id, 'pending_review', { age: 100_000 + i });
    const { words } = await note(shown.id, 'pending_review', { age: 90_000 });
    expect((await READS[PENDING_ONLY]()).sent).not.toContain(words);
    const id = await draftOn(held);
    expect((await READS[PENDING_ONLY]()).sent).toContain(words);
    await close(id);
    await db.query('delete from pilot.shadow_film_study_proposals where video_session_id = $1', [held.id]);
  });

  test('one gym\'s draft holds nothing in another', async () => {
    const { words } = await note((await video(OTHER_ORG, FAR_ATHLETE)).id, 'pending_review', { org: OTHER_ORG, athlete: FAR_ATHLETE });
    const clip = await video();
    const id = await draftOn(clip);
    // Not a real state, since a video is one gym's: a note of the other gym that names this gym's video.
    const crossed = await note(clip.id, 'pending_review', { org: OTHER_ORG, athlete: FAR_ATHLETE });
    const theirs = (await READS[PENDING_ONLY](FAR_ADMIN)).sent;
    expect([theirs.includes(words), theirs.includes(crossed.words)]).toEqual([true, true]);
    await close(id);
  });

  // What a list of held videos read beforehand would let through: a draft opened, and then a new note written, after a request
  // began and just before the statement that reads the notes.
  const justBefore = (reads: RegExp, happens: () => Promise<unknown>) => {
    let times = 0;
    statements.before = async (text) => {
      if (!reads.test(text)) return;
      statements.before = null;
      times += 1;
      await happens();
    };
    return () => { statements.before = null; return times; };
  };
  const NOTE_READS = Object.keys(READS).filter((name) => name !== 'the job list');
  test.each(NOTE_READS)('%s: a note written once a draft is open is held, though the request began before the draft', async (name) => {
    const clip = await video();
    const id = randomUUID();
    await link(id);
    let draftId = '';
    const done = justBefore(/observation_text/, async () => {
      draftId = await draftOn(clip);
      await note(clip.id, name === PENDING_ONLY ? 'pending_review' : 'accepted', { id });
    });
    const during = await READS[name]();
    expect([done(), during.status]).toEqual([1, 200]);
    expect(during.sent).not.toContain(`made-up note ${id}`);
    await close(draftId);
    expect((await READS[name]()).sent).toContain(`made-up note ${id}`);
  });

  test('a verdict given as a draft opens leaves the words out', async () => {
    const clip = await video();
    const { id, words } = await note(clip.id);
    let draftId = '';
    const done = justBefore(/update pilot\.shadow_film_study_proposals/, async () => { draftId = await draftOn(clip); });
    const answer = await ask(COACH, () => proposalsRoute.PATCH(request('shadow/film-study/proposals', 'PATCH', { proposal_id: id, verdict: 'accepted' })));
    expect([done(), answer.status, answer.body.proposal.observation_text]).toEqual([1, 200, null]);
    expect(answer.sent).not.toContain(words);
    await close(draftId);
  });

  test('a verdict that waited while a draft opened and the note was reworded leaves the new words out', async () => {
    const clip = await video();
    const { id } = await note(clip.id);
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from pilot.shadow_film_study_proposals where proposal_id = $1 for update', [id]);
      const verdict = ask(COACH, () => proposalsRoute.PATCH(request('shadow/film-study/proposals', 'PATCH', { proposal_id: id, verdict: 'accepted' })));
      const { rows: [{ pid }] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      let waits = false;
      for (let i = 0; i < 100 && !waits; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waits = (await db.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows.length > 0;
      }
      expect(waits).toBe(true);
      const draftId = await draftOn(clip);
      await holder.query(
        `update pilot.shadow_film_study_proposals
            set review_state = 'corrected', corrected_observation_text = 'reworded while open', reviewed_by_account_id = $2, reviewed_by_role = 'coach', reviewed_at = now()
          where proposal_id = $1`, [id, COACH_B.accountId],
      );
      await holder.query('commit');
      const answer = await verdict;
      expect([answer.status, answer.body.proposal.review_state, answer.body.proposal.corrected_observation_text]).toEqual([200, 'accepted', null]);
      expect(answer.sent).not.toMatch(/reworded|made-up note/);
      await close(draftId);
    } finally {
      await holder.end();
    }
  });

  test('every read asks for the draft in the one statement that reads the text, and in no other', async () => {
    const { waiting, jobId } = await notesOn((await video()).id);
    const asked: Record<string, () => Promise<unknown>> = {
      ...READS,
      'one job': () => readJob(COACH, jobId),
      'a verdict': () => ask(COACH, () => proposalsRoute.PATCH(request('shadow/film-study/proposals', 'PATCH', { proposal_id: waiting.id, verdict: 'accepted' }))),
    };
    for (const [name, call] of Object.entries(asked)) {
      statements.seen = [];
      await call();
      const holding = statements.seen.filter((text) => /behaviour_observations_drafts d\b/.test(text));
      expect([name, holding.length, holding.every((text) => /observation_text|output_payload/.test(text))]).toEqual([name, 1, true]);
    }
  });

  test('a job\'s output is the one read with the draft\'s state, not the one the job came with', async () => {
    const clip = await video();
    const { jobId, accepted } = await notesOn(clip.id);
    let draftId = '';
    const done = justBefore(/output_payload as output/, async () => { draftId = await draftOn(clip); });
    const answer = await readJob(COACH, jobId);
    expect([done(), answer.body.output]).toEqual([1, null]);
    expect(answer.sent).not.toContain(accepted.words);
    await close(draftId);
  });

  test('where the draft tables are not applied, every note is shown as before', async () => {
    const { wordsIn } = await notesOn((await video()).id);
    await db.query('alter table pilot.behaviour_observations_drafts rename to drafts_not_applied');
    try {
      for (const name of Object.keys(READS)) expect([name, (await READS[name]()).sent]).toEqual([name, expect.stringContaining(wordsIn(name))]);
    } finally {
      await db.query('alter table pilot.drafts_not_applied rename to behaviour_observations_drafts');
    }
  });
});
