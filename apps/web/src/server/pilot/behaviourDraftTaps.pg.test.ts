// Real PostgreSQL proof of ALGO-POSE-SLICE-3A (issue #3005, PLAN 8128138589, GO 8128272936): a coach's tap on a pose
// draft's chance is their own report, with everything but shown or not shown taken from the draft; the caller's tap-time
// check runs first, in the tap's own transaction; and a tap stays out of every read until its draft is closed, a stopped
// draft included, through each caller whose numbers it would change.
//
// Every id, name and hash is made up. Spins up the disposable local-only embedded Postgres the other suites use. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { addGymDays, gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { resolvePrincipal } from './auth';
import { closePool } from './db';
import {
  APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { REAR_GLOVE_CHIN_RULE } from './poseDrafts/rules';

jest.mock('./auth', () => ({ ...jest.requireActual('./auth'), resolvePrincipal: jest.fn() }));
const mockResolvePrincipal = resolvePrincipal as jest.MockedFunction<typeof resolvePrincipal>;

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-draft-taps-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_behaviour_draft_taps';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const ORG = 'org-dt-1';
const OTHER_ORG = 'org-dt-2';
const MAKER = 'acct-dt-maker';
const COACH_A = 'acct-dt-coach-a';
const COACH_B = 'acct-dt-coach-b';
const OTHER_GYM_COACH = 'acct-dt-other';
const ATHLETE = 'ath-dt-1';
const TEAMMATE = 'ath-dt-2';
/** Has no report but a draft's taps. */
const LONE = 'ath-dt-3';
const KEY = 'bk_fixture_dt';
const ON = { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' };

// Recent days, since the double-read route counts back from today.
const now = new Date();
const dayAgo = (days: number) => gymDayIso(addGymDays(now, -days))!;
const FILMED = dayAgo(5);
const RECORDED_AT = `${FILMED}T22:00:00.000Z`;

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let reports: typeof import('./behaviourObservations');
let ladder: typeof import('./knowledgeLadderWriter');
let sweep: typeof import('./knowledgeLadderSweep');
let observationsRoute: typeof import('../../../app/api/pilot/coach/behaviour-observations/route');
let patternsRoute: typeof import('../../../app/api/pilot/coach/behaviour-patterns/route');
let doubleReadRoute: typeof import('../../../app/api/pilot/coach/behaviour-double-read/route');

type Row = Record<string, unknown>;
const connectionString = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
async function connect(database = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(database) });
  await client.connect();
  return client;
}

/** Inserts a row built as json, so any column can be set to anything. */
const insertRow = (table: string, row: Row) =>
  db.query(`insert into pilot.${table} select * from jsonb_populate_record(null::pilot.${table}, $1::jsonb)`, [JSON.stringify(row)]);

const addKey = (key: string, org = ORG, by = COACH_A) => db.query(
  `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
   values ($1, $2, $3, 'SK-JAB-01', $4)`, [org, key, `Fixture ${key}`, by],
);

let made = 0;
/** A draft with its own video; chance n's middle is n seconds in. */
async function makeDraft(over: Row = {}, { recordedAt = RECORDED_AT, chances = 2 }: { recordedAt?: string | null; chances?: number } = {}): Promise<string> {
  made += 1;
  const id = randomUUID();
  const athlete = (over.athlete_id as string | undefined) ?? ATHLETE;
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status, recorded_at)
     values ($1, $2, $3, $4, 'Fixture clip', $1 || '/clip.mp4', 'clip.mp4', 1024, 'video/mp4', 'ready', $5)`,
    [`video-dt-${made}`, ORG, COACH_A, athlete, recordedAt],
  );
  await db.query('begin');
  try {
    await insertRow('behaviour_observations_drafts', {
      organization_id: ORG, draft_id: id, athlete_id: athlete, behaviour_key: KEY, video_session_id: `video-dt-${made}`,
      clip_sha256: made.toString(16).padStart(64, '0'), rule: REAR_GLOVE_CHIN_RULE, model_name: 'fixture-model',
      model_sha256: 'b'.repeat(64), model_precision: 'fp32', model_runtime: 'fixture runtime 1.0', crop_from: 'truth', altered: [],
      ontology_version: 'boxing-ontology-0.5', run_file_sha256: 'c'.repeat(64), chances_from: 'generator', synthetic: true,
      filmed_on: FILMED, task_context_key: 'context:film_study', task_constraint: 'constrained_live', created_by_account_id: MAKER, ...over,
    });
    for (let chance = 1; chance <= chances; chance += 1) {
      await insertRow('behaviour_observations_draft_chances', {
        organization_id: ORG, draft_id: id, chance, start_ms: chance * 1000 - 100, middle_ms: chance * 1000, end_ms: chance * 1000 + 100, reading: 'cannot_tell',
      });
    }
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
  return id;
}
const setDraft = (draftId: string, column: 'closed_at' | 'stopped_at' | 'withdrawn_at', client: Client = db) =>
  client.query(`update pilot.behaviour_observations_drafts set ${column} = now() where draft_id = $1`, [draftId]);

type Tap = Extract<Parameters<typeof reports.recordBehaviourObservation>[0], { draftChance: unknown }>;
const passes = async () => {};
const tapInput = (draftId: string, chance = 1, over: Partial<Tap> = {}): Tap => ({
  organizationId: ORG, observerAccountId: COACH_A, authorRole: 'coach', polarity: 'occurrence', draftChance: { draftId, chance, check: passes }, ...over,
});
const tap = (draftId: string, chance = 1, over: Partial<Tap> = {}) => reports.recordBehaviourObservation(tapInput(draftId, chance, over));
const tapsOf = async (draftId: string) => (await db.query<Row>(
  'select * from pilot.behaviour_observations where draft_id = $1 order by created_at', [draftId])).rows;

/** One report made without a draft, straight to the table. */
const report = (athlete: string, key: string, day: string, coach = COACH_A, episode = `ep:${randomUUID()}`, polarity = 'occurrence') => db.query(
  `insert into pilot.behaviour_observations
     (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity, attribution_target,
      attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
   values ($1, $2, $3, $4, 'day:' || $5::text, 'context:session', 'controlled', $6, 'athlete', 'probable', 'coach_tag', 'moderate', $7, 'coach', $8)`,
  [ORG, athlete, key, episode, day, polarity, coach, `${day}T22:00:00Z`],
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
      // Keep draining the server's log: unread, the pipe fills and Postgres blocks.
      server.stdout.resume();
      resolve();
    });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const admin = await connect('postgres');
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = await connect();
  const helper = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client, opts: object) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG],
  );
  for (const [account, role, org] of [
    [MAKER, 'organization_admin', ORG], [COACH_A, 'coach', ORG], [COACH_B, 'coach', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG],
  ]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await db.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [account, org, role]);
  }
  for (const athlete of [ATHLETE, TEAMMATE, LONE]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [ORG, athlete, COACH_A],
    );
  }
  await addKey(KEY);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  reports = await import('./behaviourObservations');
  ladder = await import('./knowledgeLadderWriter');
  sweep = await import('./knowledgeLadderSweep');
  observationsRoute = await import('../../../app/api/pilot/coach/behaviour-observations/route');
  patternsRoute = await import('../../../app/api/pilot/coach/behaviour-patterns/route');
  doubleReadRoute = await import('../../../app/api/pilot/coach/behaviour-double-read/route');
  const policies = await import('./learningPolicies');
  for (const [kind, parameters] of [
    ['pattern_formation', APPROVED_PATTERN_FORMATION_V1], ['observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1],
  ] as const) {
    await policies.ratifyLearningPolicy({
      organizationId: ORG, kind, parameters, citations: APPROVED_CITATIONS_V1[kind], ratifiedByAccountId: MAKER, ratifiedByRole: 'organization_admin',
    });
  }
  mockResolvePrincipal.mockResolvedValue({
    accountId: COACH_A, role: 'coach', organizationId: ORG, sessionToken: 'token', authProvider: 'microsoft',
  } as Awaited<ReturnType<typeof resolvePrincipal>>);
});

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  if (!server || server.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
});

describe('a tap on a draft\'s chance', () => {
  test('is the coach\'s own bare report, with the rest taken from the draft and its video', async () => {
    const draft = await makeDraft();
    const answer = await tap(draft, 2);
    const [row] = await tapsOf(draft);
    expect(row).toMatchObject({
      organization_id: ORG, observation_id: answer.observation_id, athlete_id: ATHLETE, behaviour_key: KEY, session_key: `day:${FILMED}`,
      task_context_key: 'context:film_study', task_constraint: 'constrained_live', polarity: 'occurrence', fatigue_context: 'unknown',
      attribution_target: 'unresolved', attribution_certainty: 'uncertain', source_type: 'coach_tag', source_quality: 'moderate',
      interpretation: 'human_observed', observer_account_id: COACH_A, author_role: 'coach', note: '', supersedes_observation_id: null,
      draft_id: draft, draft_chance: 2, episode_id: reports.draftEpisodeId(ORG, draft, 2),
    });
    // The recording time plus the chance's middle.
    expect((row.observed_at as Date).toISOString()).toBe(`${FILMED}T22:00:02.000Z`);
    expect(row.episode_id).toMatch(/^ep:[0-9a-f]{8}-[0-9a-f]{4}-5/);
    // Nothing of the model's reading comes back.
    expect(JSON.stringify(answer)).not.toContain('cannot_tell');
  });

  test('two coaches\' taps on one chance meet; a coach\'s second tap revises their own; another chance or draft is another attempt', async () => {
    const draft = await makeDraft();
    const first = await tap(draft);
    const second = await tap(draft, 1, { observerAccountId: COACH_B, polarity: 'counterexample' });
    expect([second.episode_id, second.supersedes_observation_id]).toEqual([first.episode_id, null]);
    const again = await tap(draft, 1, { polarity: 'counterexample' });
    expect([again.episode_id, again.supersedes_observation_id]).toEqual([first.episode_id, first.observation_id]);
    const others = [await tap(draft, 2), await tap(await makeDraft())].map((row) => row.episode_id);
    expect(new Set([first.episode_id, ...others]).size).toBe(3);
    // Its own namespace: a window with the same id and chance is not the same attempt.
    expect(reports.windowEpisodeId(ORG, draft, 1)).not.toBe(first.episode_id);
  });

  test('an ordinary report cannot join a draft\'s chance, open or closed', async () => {
    const draft = await makeDraft();
    const { observation_id: sameMomentAs } = await tap(draft);
    const join = () => reports.recordBehaviourObservation({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, observerAccountId: COACH_B, authorRole: 'coach', session: { date: FILMED },
      context: { attemptContext: 'film_study' }, taskConstraint: 'constrained_live', polarity: 'occurrence', attributionTarget: 'unresolved',
      attributionCertainty: 'uncertain', sameMomentAs,
    });
    await expect(join()).rejects.toThrow('That report is a tap in a sampled window or a draft; tap it there instead.');
    await setDraft(draft, 'closed_at');
    await expect(join()).rejects.toThrow('tap it there instead');
    expect(await tapsOf(draft)).toHaveLength(1);
  });

  // Each names a real draft, then breaks one thing.
  test.each<[string, string, () => Promise<unknown>]>([
    ['a closed draft', 'That draft is closed.', async () => { const id = await makeDraft(); await setDraft(id, 'closed_at'); return tap(id); }],
    ['a stopped draft', 'That draft has stopped, so it takes no more taps.', async () => { const id = await makeDraft(); await setDraft(id, 'stopped_at'); return tap(id); }],
    ['a withdrawn draft', 'That draft was withdrawn.', async () => { const id = await makeDraft(); await setDraft(id, 'withdrawn_at'); return tap(id); }],
    ['an unknown draft', 'That draft is not in this gym.', () => tap(randomUUID())],
    ['another gym\'s coach', 'That draft is not in this gym.', async () => tap(await makeDraft(), 1, { organizationId: OTHER_ORG, observerAccountId: OTHER_GYM_COACH })],
    ['an id that is not one', 'draft is invalid.', () => tap('two words')],
    ['an id with a NUL after it', 'draft is invalid.', async () => tap(`${await makeDraft()}\0`)],
    ['a chance sent as text', 'That chance is not in this draft.', async () => tap(await makeDraft(), '1' as never)],
    ['chance 0', 'That chance is not in this draft.', async () => tap(await makeDraft(), 0)],
    ['a chance past the last', 'That chance is not in this draft.', async () => tap(await makeDraft(), 3)],
    ['half a chance', 'That chance is not in this draft.', async () => tap(await makeDraft(), 1.5)],
    ['a chance too large for the column', 'That chance is not in this draft.', async () => tap(await makeDraft(), 2 ** 40)],
    ['the draft\'s own maker', 'You made this draft, so you cannot tap it', async () => tap(await makeDraft(), 1, { observerAccountId: MAKER, authorRole: 'organization_admin' })],
    ['someone who is not staff here', 'Only staff of this gym', async () => tap(await makeDraft(), 1, { observerAccountId: OTHER_GYM_COACH })],
    ['neither shown nor not shown', 'polarity must be one of', async () => tap(await makeDraft(), 1, { polarity: 'cannot_tell' })],
    ['a video with no recording time', 'has no recording time', async () => tap(await makeDraft({}, { recordedAt: null }))],
    ['a video that is gone', 'That draft\'s video is gone.', async () => {
      const id = await makeDraft();
      await db.query('delete from pilot.video_sessions where video_session_id = (select video_session_id from pilot.behaviour_observations_drafts where draft_id = $1)', [id]);
      return tap(id);
    }],
    // 03:00 UTC is still the evening before at the gym.
    ['a filming day that is the video\'s only in UTC', 'is not the day its video was recorded', async () => tap(await makeDraft({}, { recordedAt: `${FILMED}T03:00:00Z` }))],
    ['a recording time still to come', 'recording time in the future', async () => {
      const later = addGymDays(new Date(), 2);
      return tap(await makeDraft({ filmed_on: gymDayIso(later) }, { recordedAt: later.toISOString() }));
    }],
    ['a name retired since', 'That behaviour name is not on the active list.', async () => {
      await addKey('bk_fixture_dt_retiring');
      const id = await makeDraft({ behaviour_key: 'bk_fixture_dt_retiring' });
      await db.query(`update pilot.behaviour_keys set status = 'retired' where behaviour_key = 'bk_fixture_dt_retiring'`);
      return tap(id);
    }],
  ])('refused in plain words, and nothing is filed: %s', async (_name, words, attempt) => {
    const filed = async () => (await db.query('select count(*)::int as n from pilot.behaviour_observations')).rows[0].n;
    const before = await filed();
    await expect(attempt()).rejects.toMatchObject({ name: 'ValidationError', message: expect.stringContaining(words) });
    expect(await filed()).toBe(before);
  });

  test.each(['athleteId', 'behaviourKey', 'session', 'context', 'taskConstraint', 'note', 'observedAt', 'fatigueContext', 'viewQuality', 'attributionTarget', 'sameMomentAs'])(
    'a tap sent with a %s is refused, not filed without it', async (field) => {
      const draft = await makeDraft();
      await expect(tap(draft, 1, { [field]: 'x' } as Partial<Tap>)).rejects.toThrow('A draft tap is shown or not shown, with nothing else.');
      expect(await tapsOf(draft)).toEqual([]);
      await expect(tap(draft, 1, { [field]: undefined } as Partial<Tap>)).resolves.toMatchObject({ athlete_id: ATHLETE });
    },
  );

  test('a field sent inside the chance is refused too', async () => {
    const draft = await makeDraft();
    const draftChance = { draftId: draft, chance: 1, check: passes, athleteId: TEAMMATE };
    await expect(tap(draft, 1, { draftChance })).rejects.toThrow('A draft tap is shown or not shown, with nothing else.');
    expect(await tapsOf(draft)).toEqual([]);
  });

  test('the types refuse it as well: a tap that names an athlete, and an ordinary report that names a chance', () => {
    // @ts-expect-error The athlete is the draft's.
    const named: Tap = { ...tapInput('d'), athleteId: ATHLETE };
    const ordinary = {
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, observerAccountId: COACH_A, authorRole: 'coach', session: { date: FILMED },
      context: { attemptContext: 'film_study' }, taskConstraint: 'live', polarity: 'occurrence', attributionTarget: 'unresolved',
      attributionCertainty: 'uncertain', draftChance: { draftId: 'd', chance: 1 },
    };
    // @ts-expect-error A chance with no check fits neither input.
    const mixed: Parameters<typeof reports.recordBehaviourObservation>[0] = ordinary;
    expect([named, mixed]).toHaveLength(2);
  });

  test('a chance past gym midnight is still the filmed day\'s', async () => {
    const lastSecond = parseInstantAsGymTime(`${FILMED}T23:59:59`)!;
    const draft = await makeDraft({}, { recordedAt: lastSecond.toISOString() });
    await tap(draft, 2);
    const [row] = await tapsOf(draft);
    expect([row.session_key, gymDayIso(row.observed_at as Date)]).toEqual([`day:${FILMED}`, dayAgo(4)]);
  });

  test('one coach\'s taps at the same moment are one chain, each filed', async () => {
    const draft = await makeDraft();
    const taps = await Promise.all(Array.from({ length: 5 }, () => tap(draft)));
    expect(taps.filter((row) => row.supersedes_observation_id === null)).toHaveLength(1);
    expect(new Set(taps.map((row) => row.supersedes_observation_id)).size).toBe(5);
  });

  test('a tap that waited on a close is refused', async () => {
    const draft = await makeDraft();
    const closer = await connect();
    try {
      await closer.query('begin');
      await setDraft(draft, 'closed_at', closer);
      const waiting = tap(draft).then(() => 'filed', (error: Error) => error.message);
      let waits = false;
      for (let i = 0; i < 100 && !waits; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waits = (await db.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%behaviour_observations_drafts%'`)).rows.length > 0;
      }
      expect(waits).toBe(true);
      await closer.query('commit');
      expect(await waiting).toBe('That draft is closed.');
    } finally {
      await closer.end();
    }
    expect(await tapsOf(draft)).toEqual([]);
  });
});

describe('the caller\'s tap-time check', () => {
  test.each([undefined, null, true])('a tap without one (%s) is refused before anything is read', async (check) => {
    const draft = await makeDraft();
    const sent = jest.spyOn(Client.prototype, 'query');
    try {
      await expect(tap(draft, 1, { draftChance: { draftId: draft, chance: 1, check: check as never } })).rejects.toThrow('A draft tap needs its tap-time check.');
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
    // @ts-expect-error The type requires it too.
    const untyped: Tap = { ...tapInput(draft), draftChance: { draftId: draft, chance: 1 } };
    await expect(reports.recordBehaviourObservation(untyped)).rejects.toThrow('A draft tap needs its tap-time check.');
    expect(await tapsOf(draft)).toEqual([]);
  });

  test('a check that refuses stops the tap with its own reason, and what it wrote goes too', async () => {
    const draft = await makeDraft();
    const refusing: Tap['draftChance']['check'] = async (client) => {
      await client.query(`update pilot.behaviour_keys set improvement_direction = 'decrease' where organization_id = $1 and behaviour_key = $2`, [ORG, KEY]);
      throw new Error('Consent no longer covers this video.');
    };
    await expect(tap(draft, 1, { draftChance: { draftId: draft, chance: 1, check: refusing } })).rejects.toThrow('Consent no longer covers this video.');
    expect(await tapsOf(draft)).toEqual([]);
    expect((await db.query('select improvement_direction from pilot.behaviour_keys where behaviour_key = $1', [KEY])).rows).toEqual([{ improvement_direction: null }]);
  });

  test('is given READ COMMITTED whatever the database\'s own default', async () => {
    const draft = await makeDraft();
    let isolation = '';
    await db.query(`alter database ${DB_NAME} set default_transaction_isolation = 'repeatable read'`);
    await closePool(); // so the next connection takes it
    try {
      await tap(draft, 1, {
        draftChance: {
          draftId: draft, chance: 1,
          check: async (client) => { isolation = (await client.query(`select current_setting('transaction_isolation') as level`)).rows[0].level; },
        },
      });
    } finally {
      await db.query(`alter database ${DB_NAME} reset default_transaction_isolation`);
      await closePool();
    }
    expect(isolation).toBe('read committed');
  });

  test('runs first: before the draft is read or any lock is taken, in the transaction that files the tap', async () => {
    const draft = await makeDraft();
    let seen: Row = {};
    await tap(draft, 1, {
      draftChance: {
        draftId: draft, chance: 1,
        check: async (client, asked) => {
          const { rows: [held] } = await client.query(
            `select current_setting('transaction_isolation') as isolation,
                    (select count(*)::int from pg_locks where pid = pg_backend_pid() and (locktype = 'advisory' or relation::regclass::text like 'pilot.%')) as locks`,
          );
          seen = { ...held, asked, xid: (await client.query('select pg_current_xact_id()::text as xid')).rows[0].xid };
        },
      },
    });
    expect(seen).toMatchObject({ isolation: 'read committed', locks: 0, asked: { organizationId: ORG, draftId: draft, observerAccountId: COACH_A } });
    expect((await db.query('select xmin::text as xid from pilot.behaviour_observations where draft_id = $1', [draft])).rows).toEqual([{ xid: seen.xid }]);
  });
});

describe('a tap is left out of every read until its draft is closed', () => {
  const get = async (route: { GET: (request: NextRequest) => Promise<Response> }, query = '') => {
    const response = await route.GET(new NextRequest(`http://localhost/api/pilot/coach/x${query}`));
    expect(response.status).toBe(200);
    return response.json() as Promise<Record<string, unknown>>;
  };
  /** What each caller says of one behaviour. */
  async function seen(key: string) {
    const listed = async (athlete: string) => ((await get(observationsRoute, `?athleteId=${athlete}`)).observations as { behaviour_key: string }[])
      .filter((row) => row.behaviour_key === key).length;
    const pattern = async (athlete: string) => ((await get(patternsRoute, `?athleteId=${athlete}`)).behaviours as { behaviourKey: string; tier: string; counts: { codedChances: number; sessions: number } }[])
      .filter((row) => row.behaviourKey === key).map(({ tier, counts }) => ({ tier, chances: counts.codedChances, sessions: counts.sessions }));
    return {
      list: [await listed(ATHLETE), await listed(LONE)],
      patterns: [await pattern(ATHLETE), await pattern(LONE)],
      doubleRead: ((await get(doubleReadRoute)).pairs as { behaviour: string; sharedSessions: number; sessions: number }[])
        .filter((pair) => pair.behaviour === `Fixture ${key}`).map(({ sharedSessions, sessions }) => [sharedSessions, sessions]),
    };
  }
  /** The saved standing: how many reports of the athlete the current snapshot admitted. */
  async function saved(key: string, athlete: string) {
    const { writes: [{ outcome }] } = await ladder.writePatternSnapshots(
      { organizationId: ORG, athleteId: athlete, behaviourKeys: [key], asOf: ladder.lastClosedReviewPoint(now)!.asOf }, { env: ON });
    const { rows } = await db.query<{ n: number }>(
      `select cardinality(admitted_observation_ids) as n from pilot.knowledge_ladder_snapshots
        where athlete_id = $1 and behaviour_key = $2 order by ladder_sequence desc limit 1`, [athlete, key]);
    return { outcome, admitted: rows[0]?.n ?? null };
  }
  const nightly = async () => (await sweep.runKnowledgeLadderSweep({ apply: true, now, env: ON })).outcomes;

  /** A behaviour with a calibrated pair (the teammate's thirty shared attempts on one day) and four reports of the athlete on two days. */
  async function behaviour(key: string) {
    await addKey(key);
    for (let i = 0; i < 30; i += 1) {
      const episode = `ep:${randomUUID()}`;
      for (const coach of [COACH_A, COACH_B]) await report(TEAMMATE, key, dayAgo(9), coach, episode, i < 20 ? 'occurrence' : 'counterexample');
    }
    for (const day of [10, 10, 13, 13]) await report(ATHLETE, key, dayAgo(day));
  }

  test.each([[['open', 'closed']], [['open', 'stopped', 'closed']]])('through each caller, a draft that goes %j', async (states) => {
    const key = `bk_fixture_dt_${states.length}`;
    await behaviour(key);
    const before = await seen(key);
    expect(before).toEqual({ list: [4, 0], patterns: [[{ tier: null, chances: 4, sessions: 2 }], []], doubleRead: [[1, 3]] });
    expect(await saved(key, ATHLETE)).toEqual({ outcome: 'written', admitted: 4 });
    const nights = [await nightly()];

    const drafts = [await makeDraft({ behaviour_key: key }), await makeDraft({ behaviour_key: key, athlete_id: LONE })];
    // A draft with no taps changes nothing (design 5.5).
    expect(await seen(key)).toEqual(before);
    for (const draft of drafts) {
      for (const chance of [1, 2]) for (const coach of [COACH_A, COACH_B]) await tap(draft, chance, { observerAccountId: coach });
    }
    for (const state of states.slice(0, -1)) {
      if (state === 'stopped') for (const draft of drafts) await setDraft(draft, 'stopped_at');
      expect(await seen(key)).toEqual(before);
      expect(await saved(key, ATHLETE)).toEqual({ outcome: 'unchanged', admitted: 4 });
      expect(await saved(key, LONE)).toEqual({ outcome: 'no_readings', admitted: null });
      // The nightly job still finds the lone athlete, answers no_readings for them and saves nothing.
      nights.push(await nightly());
      expect(nights.at(-1)).toMatchObject({ no_readings: nights[0].no_readings + 1, written: 0 });
    }
    // Closing releases them, a stopped draft's too.
    for (const draft of drafts) await setDraft(draft, 'closed_at');
    expect(await seen(key)).toEqual({
      list: [8, 4],
      patterns: [[{ tier: 'emerging', chances: 6, sessions: 3 }], [{ tier: null, chances: 2, sessions: 1 }]],
      doubleRead: [[2, 4]],
    });
    expect(await nightly()).toMatchObject({ no_readings: nights[0].no_readings, written: expect.any(Number) });
    expect(await saved(key, ATHLETE)).toEqual({ outcome: 'unchanged', admitted: 8 });
    expect(await saved(key, LONE)).toEqual({ outcome: 'unchanged', admitted: 4 });
  });
});

test('hidden taps take no place in the reports list: its limit counts what is shown', async () => {
  const shown = (await reports.listBehaviourObservations(ORG, ATHLETE)).map((row) => row.observation_id);
  expect(shown.length).toBeGreaterThan(1);
  // Newer than every report shown.
  const day = dayAgo(2);
  const draft = await makeDraft({ filmed_on: day }, { recordedAt: `${day}T22:00:00Z` });
  await tap(draft, 1);
  await tap(draft, 2);
  expect((await reports.listBehaviourObservations(ORG, ATHLETE, 1)).map((row) => row.observation_id)).toEqual(shown.slice(0, 1));
  await setDraft(draft, 'closed_at');
  expect((await reports.listBehaviourObservations(ORG, ATHLETE, 1))[0].observation_id).not.toBe(shown[0]);
});

test.each<[string, () => Promise<unknown[]>]>([
  ['the reports list', () => reports.listBehaviourObservations(ORG, LONE)],
  ['the evidence read', () => reports.listBehaviourReadingsForEvaluation(ORG, KEY)],
])('one snapshot: a draft made and tapped between what %s hides and what it reads stays hidden', async (_name, read) => {
  const before = (await read()).length;
  const query = Client.prototype.query as (...args: unknown[]) => Promise<unknown>;
  let made: string | null = null;
  const spy = jest.spyOn(Client.prototype, 'query').mockImplementation(async function between(this: Client, ...args: unknown[]) {
    const answer = await query.apply(this, args);
    if (made === null && String(args[0]).includes('select distinct o.episode_id')) {
      made = '';
      made = await makeDraft({ athlete_id: LONE });
      await tap(made);
    }
    return answer;
  } as never);
  try {
    expect(await read()).toHaveLength(before);
  } finally {
    spy.mockRestore();
  }
  expect(await tapsOf(made!)).toHaveLength(1);
  await setDraft(made!, 'closed_at');
  expect(await read()).toHaveLength(before + 1);
});

// Last: it takes the drafts' storage away, as a database that has not had #3100's migration yet.
test('without the drafts\' tables and columns, an ordinary report is filed, listed, evaluated and saved as before', async () => {
  const key = 'bk_fixture_dt_plain';
  await addKey(key);
  await db.query('drop trigger trg_behaviour_observations_draft_tap_guard on pilot.behaviour_observations');
  await db.query('drop trigger pilot_behaviour_observations_drafts_follow_athlete on pilot.athletes');
  await db.query('drop table pilot.behaviour_observations_draft_chances, pilot.behaviour_observations_drafts');
  await db.query('alter table pilot.behaviour_observations drop column draft_id, drop column draft_chance');
  const row = await reports.recordBehaviourObservation({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: key, observerAccountId: COACH_A, authorRole: 'coach', session: { date: FILMED },
    context: { attemptContext: 'open_floor' }, taskConstraint: 'live', polarity: 'occurrence', attributionTarget: 'athlete',
    attributionCertainty: 'stated', observedAt: RECORDED_AT,
  });
  expect((await reports.listBehaviourObservations(ORG, ATHLETE)).map((listed) => listed.observation_id)).toContain(row.observation_id);
  expect(await reports.listBehaviourReadingsForEvaluation(ORG, key)).toHaveLength(1);
  const result = await ladder.writePatternSnapshots(
    { organizationId: ORG, athleteId: ATHLETE, behaviourKeys: [key], asOf: ladder.lastClosedReviewPoint(now)!.asOf }, { env: ON });
  expect(result.writes).toEqual([{ behaviourKey: key, outcome: 'written', superseded: 0 }]);
});
