// Real PostgreSQL proof of the two routes that end a list of options (SHADOW_IMPROVE_DESIGN.md 7.2, slice 13d; App Overwatch's
// GO 8302087470 on #3005): app/api/pilot/shadow/options/accept and .../close. What is stored, and when it is not, is proven
// in improvementAccept.pg.test.ts and improvementOutcomes.pg.test.ts. This suite is about the routes:
//
//   - who is refused, and that nothing is written for any of them;
//   - one answer for a list that is not there, another gym's, and one whose athlete this person may not see;
//   - the gym and the person are the session's, and a save made by one person is not stored as another's;
//   - each answer, field by field, and that none is cached.
//
// Every person has a real session, and the routes resolve it. One thing is stubbed, once: a limit that cannot be read.
// Every id is made up. Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { PILOT_SESSION_COOKIE } from './env';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-outcome-routes-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_outcome_routes';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-or-a';
const OTHER_GYM = 'org-or-b';
const KEY = 'bk_or_jab';
const ATHLETE = 'ath-or-shared';
/** Who signs in, by the name their session goes by here: the role, the gym, and whether their account is an athlete's. */
const PEOPLE = {
  coach: ['coach', GYM], 'next coach': ['coach', GYM], 'organization admin': ['organization_admin', GYM], admin: ['admin', GYM],
  'coach of the other gym': ['coach', OTHER_GYM],
  athlete: ['athlete', GYM], parent: ['parent', GYM], 'platform owner': ['platform_owner', GYM], 'board member': ['board', GYM], volunteer: ['volunteer', GYM], 'staff member': ['staff', GYM],
} as const;
type Person = keyof typeof PEOPLE;
const accountOf = (person: Person) => `acct-or-${person.replaceAll(' ', '-')}`;

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;
type Which = 'accept' | 'close';
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let drafts: typeof import('./improvementDrafts');
let limitsLoader: typeof import('./improvementLimitsLoader');
const routes = {} as Record<Which, (request: NextRequest) => Promise<Response>>;
const sql = async (text: string, params: unknown[] = []): Promise<Row[]> => (await db.query(text, params)).rows;

async function addAthlete(athlete: string, { org = GYM, dob = '1990-01-01' } = {}): Promise<string> {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', $3, 'fixture', 'active', 'Fixture', true, $4, now(), now())`, [org, athlete, dob, accountOf(org === GYM ? 'coach' : 'coach of the other gym')]);
  return athlete;
}
/** A library drill with the level B, at this contact level there. */
async function addDrill(lineage: string, org: string, atB: string): Promise<void> {
  await sql(
    `insert into pilot.drill_library (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $2, 1, $2, 'boxing', 'offense', 'beginner', 'SK-OR-01', 'light_technical', 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`, [org, lineage]);
  await sql(
    `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
     values ($1, $2, $3, 'B', true, 'Level.', $4)`, [org, `scl_${lineage}_B`, lineage, atB]);
}
const setLimit = async (athlete: string, type: string, number: number | null, text: string | null, unit: string) => (await sql(
  `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, '', $7, 'coach') returning limit_id::text as id`, [GYM, athlete, type, number, text, unit, accountOf('coach')]))[0].id as string;
const setCap = async (athlete: string, stage: string) => (await sql(
  `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, null, '', $4, 'coach') returning cap_id::text as id`, [GYM, athlete, stage, accountOf('coach')]))[0].id as string;

interface List { id: string; rows: Record<string, string> }
/** A list the app makes and keeps for this athlete, asked for by a coach of that gym. */
async function listFor(athlete: string, org = GYM): Promise<List> {
  const asked = await drafts.askImprovementDraft(
    { accountId: accountOf(org === GYM ? 'coach' : 'coach of the other gym'), organizationId: org, role: 'coach', athleteId: null },
    { athleteId: athlete, target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: `ask-${randomUUID()}` });
  if (asked.kind !== 'listed') throw new Error(`not listed: ${JSON.stringify(asked)}`);
  return { id: asked.draft.draftId, rows: asked.draft.limitRows };
}
/** A request that ends this list and works, made on this person's sign-in. */
const ending = (which: Which, list: List, by: Person = 'coach', over: Body = {}): Body => ({
  made_by_account_id: accountOf(by), draftId: list.id, requestKey: `${which}-${randomUUID()}`,
  ...(which === 'close' ? { closedAs: 'none' } : {
    option: { kind: 'drill', lineage: 'jab', version: 1, demandLevel: 'B' }, limitRows: list.rows, confirmations: [], withoutSevenDayNumber: false,
    recommendationText: 'Work on the jab with this drill.', expectedOutcome: 'Better readings on the jab.',
  }),
  ...over,
});

interface Answer { status: number; cache: string | null; body: Body }
/** Sends this to the route as the person signed in, or as nobody. */
async function send(which: Which, person: Person | null, body: unknown): Promise<Answer> {
  const response = await routes[which](new NextRequest(`http://localhost/api/pilot/shadow/options/${which}`, {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(person ? { cookie: `${PILOT_SESSION_COOKIE}=session-${person.replaceAll(' ', '-')}` } : {}) },
  }));
  return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() as Body };
}
const NO_STORE = 'private, no-store';
const NOT_FOUND = { status: 404, cache: NO_STORE, body: { error: 'Not found' } };
const refused = (status: number, code?: string) => ({ status, cache: NO_STORE, body: { error: expect.any(String), ...(code ? { code } : {}) } });

/** Every row either route can write, in both gyms. */
const WRITES = ['improvement_drafts', 'shadow_recommendations', 'shadow_decisions', 'shadow_audit_entries', 'audit_events', 'shadow_events', 'shadow_telemetry_events'];
const stored = async () => Object.fromEntries(await Promise.all(WRITES.map(async (table) => [table, (await sql(`select to_jsonb(t)::text as row from pilot.${table} t order by 1`)).map(({ row }) => row)])));
/** Sends, and checks that not one row was written or changed. */
async function sendsNothing(which: Which, person: Person | null, body: unknown): Promise<Answer> {
  const before = await stored();
  const answer = await send(which, person, body);
  expect(await stored()).toEqual(before);
  return answer;
}
const outcomesOf = (list: List) => sql(`select * from pilot.improvement_drafts where draft_id = $1::uuid and row_kind = 'outcome'`, [list.id]);

beforeAll(async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as net.AddressInfo; probe.close(() => resolve(free)); });
  });
  server = spawn(process.execPath, [path.join(SCRIPTS, 'test-embedded-pg-server.mjs'), DATA_DIR, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    lines.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) { lines.close(); server.stdout.resume(); resolve(); } });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const connectionString = (name: string) => `postgres://postgres:postgres@localhost:${port}/${name}`;
  const maker = new Client({ connectionString: connectionString('postgres') });
  await maker.connect();
  await maker.query(`create database ${DB_NAME}`);
  await maker.end();
  db = new Client({ connectionString: connectionString(DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client, opts: object) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  for (const org of [GYM, OTHER_GYM]) {
    await sql(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await sql(`insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model) values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org]);
  }
  for (const [person, [role, org]] of Object.entries(PEOPLE) as Array<[Person, readonly [string, string]]>) {
    await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider, is_platform_owner) values ($1, $2, $3, 'microsoft', $4)`, [accountOf(person), role, org, role === 'platform_owner']);
    await sql('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [accountOf(person), org, role]);
    await sql(`insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method) values ($1, $2, $3, now() + interval '1 day', 'microsoft')`,
      [createHash('sha256').update(`session-${person.replaceAll(' ', '-')}`).digest('hex'), accountOf(person), org]);
  }
  for (const org of [GYM, OTHER_GYM]) await addAthlete(ATHLETE, { org });
  // The athlete who signs in is this one, and the parent is theirs.
  await sql('update pilot.accounts set athlete_id = $2 where account_id = $1', [accountOf('athlete'), ATHLETE]);
  await sql(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-or', $2, 'Fixture Parent')`, [GYM, accountOf('parent')]);
  await sql(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-or', $2, 'parent')`, [GYM, ATHLETE]);
  for (const org of [GYM, OTHER_GYM]) {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture key', 'SK-OR-01', $3)`,
      [org, KEY, accountOf(org === GYM ? 'coach' : 'coach of the other gym')]);
  }
  await addDrill('jab', GYM, 'conditioned');
  await addDrill('spar', GYM, 'controlled_sparring');
  // The same drill id in the other gym, at another contact level there.
  await addDrill('jab', OTHER_GYM, 'open_sparring');

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  drafts = await import('./improvementDrafts');
  limitsLoader = await import('./improvementLimitsLoader');
  routes.accept = (await import('@/app/api/pilot/shadow/options/accept/route')).POST;
  routes.close = (await import('@/app/api/pilot/shadow/options/close/route')).POST;
});

afterAll(async () => {
  await pilotDb?.closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
  await fsp.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

/** What this answers while that table is not there. */
async function whileAway<T>(table: string, work: () => Promise<T>): Promise<T> {
  await sql(`alter table pilot.${table} rename to ${table}_away`);
  return work().finally(() => sql(`alter table pilot.${table}_away rename to ${table}`));
}

// First: once it has seen the tables, the check does not look again.
test.each([
  ['accept', ['improvement_drafts', 'shadow_recommendations', 'shadow_decisions', 'shadow_audit_entries', 'shadow_medical_administrative_status']],
  ['close', ['improvement_drafts']],
] as const)('%s: while one of its tables is not there it says so, and when the database fails it says nothing of it; neither is cached', async (which, tables) => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const list = await listFor(ATHLETE);
  const without = (table: string = 'improvement_drafts') => whileAway(table, () => send(which, 'coach', ending(which, list)));
  for (const table of tables) {
    expect([table, await without(table)]).toEqual([table, { status: 503, cache: NO_STORE, body: { error: 'SHADOW is temporarily unavailable. Please try again later.' } }]);
  }
  expect((await send(which, 'coach', ending(which, { ...list, id: randomUUID() }))).status).toBe(404);
  expect(await without()).toEqual({ status: 500, cache: NO_STORE, body: { error: 'Internal server error' } });
  log.mockRestore();
});

describe.each(['accept', 'close'] as const)('%s', (which) => {
  const saved = expect.objectContaining({ ok: true, created: true });

  test('nobody signed in is refused', async () => {
    const list = await listFor(ATHLETE);
    expect(await sendsNothing(which, null, ending(which, list))).toEqual({ ...refused(401), body: { error: 'Unauthorized' } });
  });

  // The athlete is the list's own, and the parent is theirs.
  test.each(['athlete', 'parent', 'platform owner', 'board member', 'volunteer', 'staff member'] as const)('the %s of this gym is refused', async (person) => {
    const list = await listFor(ATHLETE);
    expect(await sendsNothing(which, person, ending(which, list, person))).toEqual(refused(403));
    expect(await outcomesOf(list)).toEqual([]);
  });

  test.each(['coach', 'organization admin', 'admin'] as const)('the %s of this gym can', async (person) => {
    const list = await listFor(ATHLETE);
    expect(await send(which, person, ending(which, list, person))).toEqual({ status: 200, cache: NO_STORE, body: saved });
    expect(await outcomesOf(list)).toEqual([expect.objectContaining({ organization_id: GYM, athlete_id: ATHLETE, created_by_account_id: accountOf(person) })]);
  });

  test('a list that is not there, another gym\'s, and a deleted athlete\'s get one and the same answer', async () => {
    const [mine, theirs] = [await listFor(ATHLETE), await listFor(ATHLETE, OTHER_GYM)];
    const gone = await listFor(await addAthlete(`ath-or-gone-${which}`));
    await sql('update pilot.athletes set active_flag = false, deleted_at = now() where organization_id = $1 and athlete_id = $2', [GYM, `ath-or-gone-${which}`]);
    for (const [person, list] of [['coach', { ...mine, id: randomUUID() }], ['coach', theirs], ['coach of the other gym', mine], ['coach', gone], ['organization admin', gone]] as Array<[Person, List]>) {
      expect([person, list.id, await sendsNothing(which, person, ending(which, list, person))]).toEqual([person, list.id, NOT_FOUND]);
    }
  });

  test('two gyms with the same list, athlete and drill ids: only the one of the person signed in is ended', async () => {
    // The other gym's copy has no options on it, so reading the wrong gym's list shows in where the option came from.
    const list = await listFor(ATHLETE);
    const copied = (await sql(`select string_agg(quote_ident(column_name), ', ') as names from information_schema.columns
      where table_schema = 'pilot' and table_name = 'improvement_drafts' and column_name <> 'organization_id' and is_generated = 'NEVER'`))[0].names as string;
    await sql(`insert into pilot.improvement_drafts (organization_id, ${copied}) select $2, ${copied.replace('created_by_account_id', '$4').replace(/\blist\b/, `jsonb_set(list, '{options}', '[]')`)} from pilot.improvement_drafts where organization_id = $1 and row_id = $3::uuid`,
      [GYM, OTHER_GYM, list.id, accountOf('coach of the other gym')]);
    expect(await outcomesOf(list)).toEqual([]);
    const first = await send(which, 'coach', ending(which, list));
    expect(first).toEqual({ status: 200, cache: NO_STORE, body: saved });
    expect(await outcomesOf(list)).toEqual([expect.objectContaining({ organization_id: GYM })]);
    // The other gym's own list is still open, and is ended by its own coach.
    expect(await send(which, 'coach of the other gym', ending(which, list, 'coach of the other gym'))).toEqual({ status: 200, cache: NO_STORE, body: saved });
    expect((await outcomesOf(list)).map((row) => [row.organization_id, row.created_by_account_id, row.option_contact_level, row.option_from_full_list]).sort()).toEqual([
      [GYM, accountOf('coach'), ...(which === 'accept' ? ['conditioned', false] : [null, null])], [OTHER_GYM, accountOf('coach of the other gym'), ...(which === 'accept' ? ['open_sparring', true] : [null, null])]]);
  });

  test('a body that is not an object is refused', async () => {
    for (const body of ['null', '[]', '"words"', '7', 'true', '', '{', 'not JSON']) {
      expect([body, await sendsNothing(which, 'coach', body)]).toEqual([body, { status: 400, cache: NO_STORE, body: { error: 'The request body must be a JSON object.' } }]);
    }
  });

  test('a field it does not use is refused: a gym, an athlete, an account or a role', async () => {
    const list = await listFor(ATHLETE);
    for (const field of ['organizationId', 'organization_id', 'athleteId', 'athlete_id', 'accountId', 'account_id', 'role', 'decidedByAccountId']) {
      expect([field, await sendsNothing(which, 'coach', ending(which, list, 'coach', { [field]: field.startsWith('org') ? OTHER_GYM : 'made-up' }))]).toEqual([field, refused(400, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD')]);
    }
  });

  test('a reason of its own list is stored and comes back; one of the other list is refused', async () => {
    const list = await listFor(ATHLETE);
    const [own, other] = which === 'accept' ? ['right_level_now', 'not_right_now'] : ['not_right_now', 'right_level_now'];
    expect(await sendsNothing(which, 'coach', ending(which, list, 'coach', { reason: other }))).toEqual(refused(400, 'IMPROVEMENT_OUTCOME_REASON'));
    expect(await send(which, 'coach', ending(which, list, 'coach', { reason: own }))).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ created: true, reason: own }) });
    expect(await outcomesOf(list)).toEqual([expect.objectContaining({ reason: own })]);
  });

  test('the account the save was made on is required, and is the one signed in', async () => {
    const list = await listFor(ATHLETE);
    for (const by of [undefined, null, '', 7, [accountOf('coach')], { id: accountOf('coach') }]) {
      expect([by, await sendsNothing(which, 'coach', ending(which, list, 'coach', { made_by_account_id: by }))]).toEqual([by, refused(400)]);
    }
    expect(await sendsNothing(which, 'coach', ending(which, list, 'next coach'))).toEqual(refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT'));
  });

  test('the answer is lost and another coach signs in: the same request sent again is not theirs, and is the first coach\'s', async () => {
    const list = await listFor(ATHLETE);
    const request = ending(which, list);
    const first = await send(which, 'coach', request);
    expect(first).toEqual({ status: 200, cache: NO_STORE, body: saved });
    expect(await sendsNothing(which, 'next coach', request)).toEqual(refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT'));
    expect(await sendsNothing(which, 'coach', request)).toEqual({ ...first, body: { ...first.body, created: false, ...(which === 'accept' ? { standing: null } : {}) } });
  });

  test('a list that has its outcome takes no second one', async () => {
    const list = await listFor(ATHLETE);
    await send('close', 'coach', ending('close', list));
    expect(await sendsNothing(which, 'coach', ending(which, list))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED'));
  });
});

describe('each answer, field by field', () => {
  const dayOf = async (list: List) => (await sql(`select pilot.improvement_drafts_gym_day(created_at)::text as day from pilot.improvement_drafts where draft_id = $1::uuid and row_kind = 'outcome'`, [list.id]))[0].day;

  test('close', async () => {
    for (const closedAs of ['none', 'something_else']) {
      const list = await listFor(ATHLETE);
      const { body } = await send('close', 'coach', ending('close', list, 'coach', { closedAs }));
      const [outcome] = await outcomesOf(list);
      expect(body).toEqual({ ok: true, created: true, outcomeId: outcome.row_id, draftId: list.id, closedAs, reason: null, closedOn: await dayOf(list) });
    }
  });

  test('accept', async () => {
    const list = await listFor(ATHLETE);
    const { body } = await send('accept', 'coach', ending('accept', list));
    const [outcome] = await outcomesOf(list);
    expect(body).toEqual({
      ok: true, created: true, acceptanceId: outcome.row_id, draftId: list.id, decisionId: outcome.decision_id, reason: null, acceptedOn: await dayOf(list),
      option: { kind: 'drill', lineage: 'jab', version: 1, demandLevel: 'B', contactLevel: 'conditioned', fromFullList: false },
      standing: [{ lineage: 'jab', version: 1, gym: 'not_in_gym_drills_yet', needsCue: true }],
    });
  });

  test('accept: an option this gym does not have is its own answer, not the one for a list', async () => {
    const list = await listFor(ATHLETE);
    expect(await sendsNothing('accept', 'coach', ending('accept', list, 'coach', { option: { kind: 'drill', lineage: 'made-up', version: 1, demandLevel: 'B' } }))).toEqual({
      status: 404, cache: NO_STORE, body: { error: "That drill or workout is not on this list or in the gym's library.", code: 'IMPROVEMENT_OPTION_NOT_FOUND' } });
  });

  test('accept: what the coach has to look at first comes back with nothing saved, and the same request with the answers is saved once', async () => {
    const athlete = await addAthlete('ath-or-minor', { dob: '2012-04-03' });
    const old = {
      heat_exposure_minutes_per_session: await setLimit(athlete, 'heat_exposure_minutes_per_session', 20, null, 'minutes'),
      weight_cut_max_percent_body_weight: await setLimit(athlete, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight'),
      supervision: await setLimit(athlete, 'supervision', null, 'Made-up supervision words', 'text'),
      highest_allowed_stage: await setCap(athlete, 'light_technical'), max_hard_open_sessions_per_7_days: 'not_set',
    };
    const list = await listFor(athlete);
    expect(list.rows).toEqual(old);
    const heat = await setLimit(athlete, 'heat_exposure_minutes_per_session', 15, null, 'minutes');
    const stage = await setCap(athlete, 'none');
    const request = ending('accept', list);
    const asked = await sendsNothing('accept', 'coach', request);
    asked.body.changed = [...asked.body.changed as string[]].sort();
    const limitRows = { ...old, heat_exposure_minutes_per_session: heat, highest_allowed_stage: stage };
    expect(asked).toEqual({ status: 409, cache: NO_STORE, body: {
      error: "Nothing was saved yet. Look at this athlete's limits as they are now before you go on.", code: 'IMPROVEMENT_OPTION_TO_CONFIRM', limitRows,
      changed: ['heat_exposure_minutes_per_session', 'highest_allowed_stage'],
      pastLimits: [{ limit: 'highest_allowed_stage', limitId: stage, highestAllowedStage: 'none', optionLevel: 'conditioned' }],
      toAnswer: ['heat_exposure_minutes_per_session', 'supervision'], noSevenDayNumber: false,
    } });
    // The same request, so the same key.
    const again = { ...request, limitRows, confirmations: [{ limit: 'heat_exposure_minutes_per_session', answer: 'fits' }, { limit: 'supervision', answer: 'fits' }, { limit: 'highest_allowed_stage', answer: 'confirmed' }] };
    expect(await send('accept', 'coach', again)).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ ok: true, created: true }) });
    expect(await sendsNothing('accept', 'coach', again)).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ ok: true, created: false }) });
    expect(await outcomesOf(list)).toEqual([expect.objectContaining({ limit_rows: limitRows })]);
  });

  /** A minor with every limit but the 7-day number, who may go this far. */
  async function minorWithLimits(athlete: string, stage: string): Promise<string> {
    await addAthlete(athlete, { dob: '2012-04-03' });
    await setLimit(athlete, 'heat_exposure_minutes_per_session', 20, null, 'minutes');
    await setLimit(athlete, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight');
    await setLimit(athlete, 'supervision', null, 'Made-up supervision words', 'text');
    await setCap(athlete, stage);
    return athlete;
  }
  const FITS = [{ limit: 'heat_exposure_minutes_per_session', answer: 'fits' }, { limit: 'supervision', answer: 'fits' }];

  test('accept: a minor, sparring work and no 7-day number: saved only once the coach says they go on without one', async () => {
    const list = await listFor(await minorWithLimits('ath-or-no-number', 'open_sparring'));
    const request = ending('accept', list, 'coach', { option: { kind: 'drill', lineage: 'spar', version: 1, demandLevel: 'B' }, confirmations: FITS });
    expect(await sendsNothing('accept', 'coach', request)).toEqual({ status: 409, cache: NO_STORE, body: {
      error: expect.any(String), code: 'IMPROVEMENT_OPTION_TO_CONFIRM', limitRows: list.rows, changed: [], pastLimits: [], toAnswer: [], noSevenDayNumber: true } });
    expect(await send('accept', 'coach', { ...request, withoutSevenDayNumber: true })).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ ok: true, created: true }) });
  });

  test('accept: a limit that could not be read stops a minor\'s, and is named', async () => {
    const list = await listFor(await minorWithLimits('ath-or-unread', 'light_technical'));
    const read = limitsLoader.loadImprovementLimits;
    const reading = jest.spyOn(limitsLoader, 'loadImprovementLimits').mockImplementation(async (...args) => {
      const limits = await read(...args);
      return { ...limits, reading: limits.reading && { ...limits.reading, contactCap: 'unavailable' as const } };
    });
    const answer = await sendsNothing('accept', 'coach', ending('accept', list, 'coach', { confirmations: FITS })).finally(() => reading.mockRestore());
    expect(answer).toEqual({ status: 409, cache: NO_STORE, body: {
      error: 'Nothing was saved. The limits for this athlete are not all set, or could not be checked.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_unavailable', missing: [],
      unreadable: ['highest_allowed_stage', 'max_hard_open_sessions_per_7_days'],
    } });
  });

  test('accept: a limit that is missing stops a minor\'s, and is named', async () => {
    const athlete = await addAthlete('ath-or-growing', { dob: '1990-01-01' });
    const list = await listFor(athlete);
    await sql(`update pilot.athletes set dob = '2012-04-03' where organization_id = $1 and athlete_id = $2`, [GYM, athlete]);
    expect(await sendsNothing('accept', 'coach', ending('accept', list))).toEqual({ status: 409, cache: NO_STORE, body: {
      error: 'Nothing was saved. The limits for this athlete are not all set, or could not be checked.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_not_set', unreadable: [],
      missing: ['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision', 'highest_allowed_stage'],
    } });
  });
});
