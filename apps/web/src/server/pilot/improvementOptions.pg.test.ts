// Real PostgreSQL proof of "Show options" (SHADOW_IMPROVE_DESIGN.md 7.2, slice 15b; App Overwatch's GO 8299302130 on
// #3005): app/api/pilot/shadow/options, and what improvementOptionsAnswer.ts puts beside a list. How a list is gathered and
// kept is proven in improvementGather*.test.ts and improvementDrafts.pg.test.ts. This suite is about the route:
//
//   - who is refused, that nothing is written for any of them, and one answer for what is not there and what is not theirs;
//   - the limits come first every time: a list whose limits would stop it today comes back as that stop, with no option, for
//     a repeat and for a list opened again;
//   - the answer, field by field: the limits as they are now and which changed, each drill's stop rules and the gym's at
//     that level (the same as the coach's drill page gives), what spars, a hold, a restriction, and what could not be read;
//   - what it may be asked for: each field refused on its own, a gap marked done or deferred, a retired behaviour name.
//
// Every person has a real session, and the route resolves it. Every id and word is made up. Spins up the disposable
// local-only embedded Postgres the other suites use. It NEVER connects to production or staging.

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

import { gymDrillsInWords, type Listed as List, lookFirstInWords, optionsInWords, pickedDrillInWords } from '@/components/gapOptionsWords';

import { PILOT_SESSION_COOKIE } from './env';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-options-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_options';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-op-a';
const OTHER_GYM = 'org-op-b';
const KEY = 'bk_op_jab';
const ATHLETE = 'ath-op-shared';
/** A drill that is hidden in the library. */
const PARKED = Object.keys(PARKED_DRILL_LINEAGES)[0];
/** Who signs in: the role and the gym. */
const PEOPLE = {
  coach: ['coach', GYM], 'next coach': ['coach', GYM], 'organization admin': ['organization_admin', GYM], admin: ['admin', GYM], 'leaving coach': ['coach', GYM],
  'coach of the other gym': ['coach', OTHER_GYM],
  athlete: ['athlete', GYM], parent: ['parent', GYM], 'platform owner': ['platform_owner', GYM], 'board member': ['board', GYM], volunteer: ['volunteer', GYM], 'staff member': ['staff', GYM],
} as const;
type Person = keyof typeof PEOPLE;
const accountOf = (person: Person) => `acct-op-${person.replaceAll(' ', '-')}`;
const COACH = accountOf('coach');

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let library: typeof import('./drillLibraryV3');
let route: typeof import('@/app/api/pilot/shadow/options/route');
let accept: typeof import('@/app/api/pilot/shadow/options/accept/route');
const sql = async (text: string, params: unknown[] = []): Promise<Row[]> => (await db.query(text, params)).rows;

async function addAthlete(athlete: string, { org = GYM, dob = '1990-01-01' } = {}): Promise<string> {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', $3, 'fixture', 'active', 'Fixture', true, $4, now(), now())`, [org, athlete, dob, org === GYM ? COACH : accountOf('coach of the other gym')]);
  return athlete;
}
/** A library drill: its own contact level, each level's, and its own stop rules. */
async function addDrill(lineage: string, { org = GYM, version = 1, name = lineage, contact = 'light_technical', levels = { A: 'none', B: 'conditioned' } as Record<string, string>, stops = [] as string[], skill = 'SK-OP-01' } = {}): Promise<void> {
  const id = version === 1 ? lineage : `${lineage}-v${version}`;
  if (version > 1) await sql('update pilot.drill_library set superseded_at = now() where organization_id = $1 and lineage_id = $2', [org, lineage]);
  await sql(
    `insert into pilot.drill_library (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $3, $4, $5, $6, 'boxing', 'offense', 'beginner', $7, $8, 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`, [org, id, lineage, version, version === 2 ? lineage : null, name, skill, contact]);
  for (const [level, at] of Object.entries(levels)) {
    await sql(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
       values ($1, $2, $3, $4, $5, $6, $7)`, [org, `scl_${id}_${level}`, id, level, level === 'B', `${name} asks ${level}.`, at]);
  }
  for (const [at, text] of stops.entries()) {
    await sql(`insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind) values ($1, $2, $3, $4, $5, 'drill_specific', 'safety')`,
      [org, `stp-${id}-${at}`, id, at + 1, text]);
  }
}
/** Each step: a library drill at a level, or words. */
async function addWorkout(lineage: string, name: string, steps: Array<[drill: string | null, words: string | null, level: string | null]>): Promise<void> {
  await sql(`insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, name, session_type, duration_minutes, intent) values ($1, $2, $2, 1, $3, 'technical', 30, 'intent')`, [GYM, lineage, name]);
  for (const [at, [drill, words, level]] of steps.entries()) {
    await sql(`insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill, scale_level, contact_level) values ($1, $2, $3, $4, 'main', $5, $6, $7, 'none')`,
      [GYM, `${lineage}-${at + 1}`, lineage, at + 1, drill, words, level]);
  }
}
const addGymRule = (id: string, ordinal: number, text: string, levels: string[] | null, org = GYM) => sql(
  `insert into pilot.universal_stop_rules (organization_id, universal_rule_id, lineage_id, ordinal, condition_text, rule_kind, applies_to_contact_levels) values ($1, $2, $2, $3, $4, 'safety', $5)`, [org, id, ordinal, text, levels]);
const setLimit = async (athlete: string, type: string, number: number | null, text: string | null, unit: string) => (await sql(
  `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, '', $7, 'coach') returning limit_id::text as id`, [GYM, athlete, type, number, text, unit, COACH]))[0].id as string;
const setHeat = (athlete: string, minutes: number) => setLimit(athlete, HEAT, minutes, null, 'minutes');
const setCap = async (athlete: string, stage: string | null, days: number | null) => (await sql(
  `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, $4, '', $5, 'organization_admin') returning cap_id::text as id`, [GYM, athlete, stage, days, accountOf('organization admin')]))[0].id as string;
const DAYS = 'max_hard_open_sessions_per_7_days';
const HEAT = 'heat_exposure_minutes_per_session';
const LIMITS_PAGE = '/coach/sparring-exposure#athlete-limits';
const CAPS_PAGE = '/coach/sparring-exposure#sparring-caps';
/** A minor with every limit an option needs. */
async function addMinor(athlete: string): Promise<{ athlete: string; heat: string; cut: string; supervision: string; cap: string }> {
  await addAthlete(athlete, { dob: '2012-04-03' });
  return { athlete, heat: await setHeat(athlete, 20), cut: await setLimit(athlete, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight'),
    supervision: await setLimit(athlete, 'supervision', null, 'Made-up supervision words', 'text'), cap: await setCap(athlete, 'conditioned', 2) };
}
/** Takes it away, as the coach's page does: a newer row with nothing in it. */
const clearHeat = (athlete: string) => setLimit(athlete, HEAT, null, null, 'minutes');
async function addGap(athlete: string, status = 'identified'): Promise<string> {
  const gap = `gap-${randomUUID()}`;
  await sql(`insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, status)
    values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation', $5)`, [gap, GYM, athlete, COACH, status]);
  return gap;
}

const ask = (athleteId: string, over: Body = {}): Body => ({ athleteId, target: { kind: 'behaviour', behaviourKey: KEY }, gapId: null, harderThan: null, requestKey: `ask-${randomUUID()}`, ...over });
interface Answer { status: number; cache: string | null; body: Body }
const signedIn = (person: Person | null): Record<string, string> => (person ? { cookie: `${PILOT_SESSION_COOKIE}=session-${person.replaceAll(' ', '-')}` } : {});
const answerOf = async (response: Response): Promise<Answer> => {
  const body = await response.json() as Body;
  // Each list and each stop this suite gets is one the coach's card (slice 15c-1) can put into words.
  if ('listed' in body) expect([body, optionsInWords(body, new Date())]).toEqual([body, expect.objectContaining({ kind: body.listed ? 'listed' : 'stopped' })]);
  return { status: response.status, cache: response.headers.get('cache-control'), body };
};
const URL_OF = 'http://localhost/api/pilot/shadow/options';
const post = async (person: Person | null, body: unknown) => answerOf(await route.POST(new NextRequest(URL_OF, {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...signedIn(person) } })));
const open = async (person: Person | null, draftId?: unknown) => answerOf(await route.GET(new NextRequest(draftId === undefined ? URL_OF : `${URL_OF}?draftId=${encodeURIComponent(String(draftId))}`, { headers: signedIn(person) })));

const NO_STORE = 'private, no-store';
const NOT_FOUND = { status: 404, cache: NO_STORE, body: { error: 'Not found' } };
const refused = (status: number, code?: string, error: unknown = expect.any(String)) => ({ status, cache: NO_STORE, body: { error, ...(code ? { code } : {}) } });
const stopped = (reason: string, missing: string[], unreadable: string[] = []) => {
  const where = (limits: string[]) => limits.map((limit) => ({ limit, whereSet: limit.startsWith('highest') || limit.startsWith('max') ? CAPS_PAGE : LIMITS_PAGE }));
  return { status: 200, cache: NO_STORE, body: { ok: true, listed: false, read_by_account_id: COACH, reason, missing: where(missing), unreadable: where(unreadable) } };
};
/** Every table this route, or what it calls, could write. */
const WRITES = ['improvement_drafts', 'audit_events', 'shadow_audit_entries', 'shadow_recommendations', 'shadow_events', 'shadow_telemetry_events', 'drill_assignments'];
const stored = async () => Object.fromEntries(await Promise.all(WRITES.map(async (table) => [table, (await sql(`select to_jsonb(t)::text as row from pilot.${table} t order by 1`)).map(({ row }) => row)])));
async function nothingWritten(work: () => Promise<Answer>): Promise<Answer> {
  const before = await stored();
  const answer = await work();
  expect(await stored()).toEqual(before);
  return answer;
}
async function listed(person: Person, body: Body): Promise<Body> {
  const answer = await post(person, body);
  if (answer.body.listed !== true) throw new Error(`not listed: ${JSON.stringify(answer)}`);
  return answer.body;
}
type Option = { identity: { lineage: string; demandLevel: string | null }; name: string | null; spars: boolean | null };
const optionsOf = (body: Body) => [...body.options as Option[], ...body.pastALimit as Option[]];
const optionOf = (body: Body, lineage: string, level: string | null) => optionsOf(body).find((one) => one.identity.lineage === lineage && one.identity.demandLevel === level);
const drillOf = (body: Body, lineage: string, level: string | null) => (body.drills as Array<{ lineage: string; level: string | null; held: Body | null }>).find((one) => one.lineage === lineage && one.level === level);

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
  await addAthlete('ath-op-theirs', { org: OTHER_GYM });
  // The athlete who signs in is this one, and the parent is theirs.
  await sql('update pilot.accounts set athlete_id = $2 where account_id = $1', [accountOf('athlete'), ATHLETE]);
  await sql(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-op', $2, 'Fixture Parent')`, [GYM, accountOf('parent')]);
  await sql(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-op', $2, 'parent')`, [GYM, ATHLETE]);
  for (const org of [GYM, OTHER_GYM]) {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture key', 'SK-OP-01', $3)`,
      [org, KEY, org === GYM ? COACH : accountOf('coach of the other gym')]);
  }
  await addGymRule('ust_all', 1, 'Stop on any injury.', null);
  await addGymRule('ust_light', 2, 'Stop if it gets hard.', ['light_technical']);
  await addGymRule('ust_contact', 3, 'Stop when a mouthguard is out.', ['conditioned', 'controlled_sparring']);
  await addGymRule('ust_open', 4, 'Stop without a referee.', ['open_sparring']);
  await addGymRule('ust_gone', 5, 'An old rule.', null);
  await sql(`update pilot.universal_stop_rules set active = false where universal_rule_id = 'ust_gone'`);
  await addGymRule('ust_replaced', 6, 'A replaced rule.', null);
  await sql(`update pilot.universal_stop_rules set superseded_at = now() where universal_rule_id = 'ust_replaced'`);
  await addGymRule('ust_theirs', 1, 'The other gym stops here.', null, OTHER_GYM);
  await addDrill('jab', { name: 'Jab on the line', stops: ['Stop when the guard drops.', 'Stop when breath goes.'] });
  await addDrill('spar', { name: 'Body sparring', contact: 'none', levels: { B: 'none', C: 'controlled_sparring' } });
  await addDrill('jab', { org: OTHER_GYM, name: 'Their jab', stops: ['Their own rule.'] });
  await addWorkout('w-mix', 'Mixed rounds', [['jab', null, 'A'], [null, 'Skip rope', null]]);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  library = await import('./drillLibraryV3');
  route = await import('@/app/api/pilot/shadow/options/route');
  accept = await import('@/app/api/pilot/shadow/options/accept/route');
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
const quiet = () => jest.spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => jest.restoreAllMocks());

// First: once it has seen the table, the check does not look again.
test('while its table is not there it says so, and when the database fails it says nothing of it; neither is cached', async () => {
  quiet();
  const away = { status: 503, cache: NO_STORE, body: { error: 'SHADOW is temporarily unavailable. Please try again later.' } };
  expect(await whileAway('improvement_drafts', () => post('coach', ask(ATHLETE)))).toEqual(away);
  expect(await whileAway('improvement_drafts', () => open('coach', randomUUID()))).toEqual(away);
  expect(await open('coach', randomUUID())).toEqual(NOT_FOUND);
  expect(await whileAway('improvement_drafts', () => post('coach', ask(ATHLETE)))).toEqual({ status: 500, cache: NO_STORE, body: { error: 'Internal server error' } });
});

describe('who', () => {
  test('nobody signed in is refused', async () => {
    const list = await listed('coach', ask(ATHLETE));
    expect(await nothingWritten(() => post(null, ask(ATHLETE)))).toEqual({ ...refused(401), body: { error: 'Unauthorized' } });
    expect(await nothingWritten(() => open(null, list.draftId))).toEqual({ ...refused(401), body: { error: 'Unauthorized' } });
  });

  // The athlete is the list's own, and the parent is theirs.
  test.each(['athlete', 'parent', 'platform owner', 'board member', 'volunteer', 'staff member'] as const)('the %s of this gym is refused', async (person) => {
    const list = await listed('coach', ask(ATHLETE));
    expect(await nothingWritten(() => post(person, ask(ATHLETE)))).toEqual(refused(403));
    expect(await nothingWritten(() => open(person, list.draftId))).toEqual(refused(403));
  });

  test.each(['coach', 'organization admin', 'admin'] as const)('the %s of this gym can, and the list is kept as theirs', async (person) => {
    const list = await listed(person, ask(ATHLETE));
    expect(await sql('select organization_id, athlete_id, created_by_account_id from pilot.improvement_drafts where row_id = $1::uuid', [list.draftId]))
      .toEqual([{ organization_id: GYM, athlete_id: ATHLETE, created_by_account_id: accountOf(person) }]);
    expect(await open('next coach', list.draftId)).toEqual({ status: 200, cache: NO_STORE, body: { ...list, created: false, read_by_account_id: accountOf('next coach') } });
  });

  test("asking for an athlete who is not there, another gym's and a deleted one: one answer, and nothing is written", async () => {
    await addAthlete('ath-op-deleted');
    await sql(`update pilot.athletes set active_flag = false, deleted_at = now() where athlete_id = 'ath-op-deleted'`);
    for (const athlete of ['ath-op-nobody', 'ath-op-theirs', 'ath-op-deleted']) {
      expect([athlete, await nothingWritten(() => post('coach', ask(athlete)))]).toEqual([athlete, NOT_FOUND]);
    }
  });

  test("opening a list that is not there, another gym's, a deleted athlete's, and what is no id: the same answer", async () => {
    const mine = await listed('coach', ask(ATHLETE));
    const theirs = await listed('coach of the other gym', ask(ATHLETE));
    const gone = await listed('coach', ask(await addAthlete('ath-op-later-deleted')));
    await sql(`update pilot.athletes set active_flag = false, deleted_at = now() where athlete_id = 'ath-op-later-deleted'`);
    for (const [person, id] of [['coach', randomUUID()], ['coach', theirs.draftId], ['coach of the other gym', mine.draftId], ['coach', gone.draftId], ['coach', 'not-an-id']] as Array<[Person, unknown]>) {
      expect([person, id, await nothingWritten(() => open(person, id))]).toEqual([person, id, NOT_FOUND]);
    }
    expect(await open('coach')).toEqual(refused(400));
  });

  test('a seat that ends after the list was read, before its limits are: no list', async () => {
    const limits = await import('./improvementLimitsLoader');
    const list = await listed('leaving coach', ask(ATHLETE));
    const real = limits.loadImprovementLimits;
    jest.spyOn(limits, 'loadImprovementLimits').mockImplementation(async (...args) => {
      await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [accountOf('leaving coach')]);
      return real(...args);
    });
    expect(await open('leaving coach', list.draftId)).toEqual(NOT_FOUND);
  });

  test('two gyms with the same athlete and drill ids: each is given its own, in its own words', async () => {
    const key = `both-${randomUUID()}`;
    const mine = await listed('coach', ask(ATHLETE, { requestKey: key }));
    const theirs = await listed('coach of the other gym', ask(ATHLETE, { requestKey: key }));
    expect([mine.created, theirs.created, mine.draftId === theirs.draftId]).toEqual([true, true, false]);
    expect([optionOf(mine, 'jab', 'A')?.name, optionOf(theirs, 'jab', 'A')?.name]).toEqual(['Jab on the line', 'Their jab']);
    expect(drillOf(theirs, 'jab', 'A')?.held).toEqual({ name: 'Their jab', contactLevel: 'light_technical', atLevel: { asks: 'Their jab asks A.', contactLevel: 'none' }, stopRules: ['Their own rule.'], gymStopRules: ['ust_theirs'] });
    expect(theirs.gymStopRules).toEqual([{ id: 'ust_theirs', text: 'The other gym stops here.', contactLevels: null }]);
  });

  test('two gyms with the same list id: each opens its own', async () => {
    const mine = await listed('coach', ask(ATHLETE));
    const copied = (await sql(`select string_agg(quote_ident(column_name), ', ') as names from information_schema.columns
      where table_schema = 'pilot' and table_name = 'improvement_drafts' and column_name <> 'organization_id' and is_generated = 'NEVER'`))[0].names as string;
    await sql(`insert into pilot.improvement_drafts (organization_id, ${copied}) select $2, ${copied.replace('created_by_account_id', '$4')} from pilot.improvement_drafts where organization_id = $1 and row_id = $3::uuid`,
      [GYM, OTHER_GYM, mine.draftId, accountOf('coach of the other gym')]);
    const [a, b] = [await open('coach', mine.draftId), await open('coach of the other gym', mine.draftId)];
    expect([optionOf(a.body, 'jab', 'A')?.name, optionOf(b.body, 'jab', 'A')?.name]).toEqual(['Jab on the line', 'Their jab']);
    // A drill only the first gym has is one the other does not hold.
    expect([drillOf(a.body, 'spar', 'B')?.held?.name, drillOf(b.body, 'spar', 'B')?.held]).toEqual(['Body sparring', null]);
  });
});

describe('the answer', () => {
  test('field by field, for an adult with no limit set', async () => {
    const request = ask(ATHLETE, { gapId: await addGap(ATHLETE) });
    const body = await listed('coach', request);
    const [row] = await sql(`select row_id::text as id, to_char(asked_on, 'YYYY-MM-DD') as asked_on, list from pilot.improvement_drafts where request_key = $1`, [request.requestKey]);
    const kept = row.list as Record<string, Array<Body & { key: string }>>;
    const notSet = (whereSet: string) => ({ row: 'not_set', value: null, setOn: null, setByRole: null, whereSet });
    const jab = { name: 'Jab on the line', contactLevel: 'light_technical', stopRules: ['Stop when the guard drops.', 'Stop when breath goes.'] };
    const spar = { name: 'Body sparring', contactLevel: 'none', stopRules: [] };
    expect(body).toEqual({
      ok: true, listed: true, read_by_account_id: COACH, created: true, draftId: row.id, athleteId: ATHLETE, createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), askedOn: row.asked_on,
      target: { kind: 'behaviour', behaviourKey: KEY }, gapId: request.gapId, harderThan: null, ordering: 'unordered',
      athleteIsMinor: false, askFor: [], notes: kept.notes,
      options: kept.options.map((option) => ({ ...option, name: expect.any(String), spars: option.key === '["workout","w-mix",1,null]' ? null : option.key === '["drill","spar",1,"C"]' })),
      pastALimit: [],
      limits: {
        heat_exposure_minutes_per_session: notSet(LIMITS_PAGE), weight_cut_max_percent_body_weight: notSet(LIMITS_PAGE), supervision: notSet(LIMITS_PAGE),
        highest_allowed_stage: notSet(CAPS_PAGE), max_hard_open_sessions_per_7_days: notSet(CAPS_PAGE),
      },
      changed: [],
      drills: expect.any(Array),
      gymStopRules: [{ id: 'ust_all', text: 'Stop on any injury.', contactLevels: null }, { id: 'ust_light', text: 'Stop if it gets hard.', contactLevels: ['light_technical'] }, { id: 'ust_contact', text: 'Stop when a mouthguard is out.', contactLevels: ['conditioned', 'controlled_sparring'] }, { id: 'ust_open', text: 'Stop without a referee.', contactLevels: ['open_sparring'] }],
      hold: null, restriction: null,
    });
    expect(optionsOf(body).map((option) => [option.identity.lineage, option.identity.demandLevel, option.name]).sort()).toEqual([
      ['jab', 'A', 'Jab on the line'], ['jab', 'B', 'Jab on the line'], ['spar', 'B', 'Body sparring'], ['spar', 'C', 'Body sparring'], ['w-mix', null, 'Mixed rounds']]);
    // The workout's own step is the jab at A, which is there once.
    expect((body.drills as Body[]).length).toBe(4);
    expect(body.drills).toEqual(expect.arrayContaining([
      { lineage: 'jab', version: 1, level: 'A', held: { ...jab, atLevel: { asks: 'Jab on the line asks A.', contactLevel: 'none' }, gymStopRules: ['ust_all', 'ust_light'] } },
      { lineage: 'jab', version: 1, level: 'B', held: { ...jab, atLevel: { asks: 'Jab on the line asks B.', contactLevel: 'conditioned' }, gymStopRules: ['ust_all', 'ust_light', 'ust_contact'] } },
      { lineage: 'spar', version: 1, level: 'B', held: { ...spar, atLevel: { asks: 'Body sparring asks B.', contactLevel: 'none' }, gymStopRules: ['ust_all'] } },
      { lineage: 'spar', version: 1, level: 'C', held: { ...spar, atLevel: { asks: 'Body sparring asks C.', contactLevel: 'controlled_sparring' }, gymStopRules: ['ust_all', 'ust_contact'] } },
    ]));
  });

  test("the stop rules are the ones the coach's drill page gives at that level", async () => {
    const body = await listed('coach', ask(ATHLETE));
    for (const [lineage, level] of [['jab', 'A'], ['jab', 'B'], ['spar', 'B'], ['spar', 'C']] as const) {
      const page = await library.getDrillWithDetail(GYM, lineage, level);
      const held = drillOf(body, lineage, level)?.held;
      expect([lineage, level, held?.stopRules, held?.gymStopRules]).toEqual([lineage, level, page?.stop_rules.map((rule) => rule.condition_text), page?.universal_stop_rules.map((rule) => rule.universal_rule_id)]);
    }
  });

  test("a minor's limits in the coach's own numbers and words, each with its row, its day, who set it and where", async () => {
    const minor = await addMinor('ath-op-words');
    await sql(`update pilot.athlete_minor_limits set set_at = '2026-11-03T03:30:00Z' where limit_id = $1::uuid`, [minor.heat]);
    const body = await listed('coach', ask(minor.athlete));
    expect(body.athleteIsMinor).toBe(true);
    const day = expect.stringMatching(/^\d{4}-\d\d-\d\d$/);
    expect(body.limits).toEqual({
      heat_exposure_minutes_per_session: { row: minor.heat, value: 20, setOn: '2026-11-02', setByRole: 'coach', whereSet: LIMITS_PAGE },
      weight_cut_max_percent_body_weight: { row: minor.cut, value: 2, setOn: day, setByRole: 'coach', whereSet: LIMITS_PAGE },
      supervision: { row: minor.supervision, value: 'Made-up supervision words', setOn: day, setByRole: 'coach', whereSet: LIMITS_PAGE },
      highest_allowed_stage: { row: minor.cap, value: 'conditioned', setOn: day, setByRole: 'organization_admin', whereSet: CAPS_PAGE },
      max_hard_open_sessions_per_7_days: { row: minor.cap, value: 2, setOn: day, setByRole: 'organization_admin', whereSet: CAPS_PAGE },
    });
    // Past the cap, and as whole as the rest: its name, whether it spars and its stop rules.
    expect(body.pastALimit).toEqual([expect.objectContaining({ identity: expect.objectContaining({ lineage: 'spar', demandLevel: 'C' }), name: 'Body sparring', spars: true })]);
    expect(drillOf(body, 'spar', 'C')?.held).toEqual(expect.objectContaining({ name: 'Body sparring', gymStopRules: ['ust_all', 'ust_contact'] }));
  });

  test('a cap that sets the contact level only: the 7-day number is not set', async () => {
    const athlete = await addAthlete('ath-op-half-cap');
    const cap = await setCap(athlete, 'conditioned', null);
    const { limits } = await listed('coach', ask(athlete)) as { limits: Record<string, Body> };
    expect([limits.highest_allowed_stage.row, limits.max_hard_open_sessions_per_7_days]).toEqual([cap, { row: 'not_set', value: null, setOn: null, setByRole: null, whereSet: CAPS_PAGE }]);
  });

  test('a limit that could not be read, for an adult: said as that, never as not set', async () => {
    quiet();
    const list = await listed('coach', ask(ATHLETE));
    const { body } = await whileAway('athlete_contact_caps', () => open('coach', list.draftId));
    const notRead = { row: 'not_read', value: null, setOn: null, setByRole: null, whereSet: CAPS_PAGE };
    expect([body.listed, body.limits, body.changed]).toEqual([true, expect.objectContaining({ highest_allowed_stage: notRead, max_hard_open_sessions_per_7_days: notRead }), []]);
    // Nor the other way round: whether it changed since, nobody can tell.
    const blind = await whileAway('athlete_contact_caps', () => listed('coach', ask(ATHLETE)));
    const later = await open('coach', blind.draftId);
    expect([later.body.limits, later.body.changed]).toEqual([expect.objectContaining({ highest_allowed_stage: expect.objectContaining({ row: 'not_set' }) }), []]);
  });

  test("a minor's 7-day number is asked for while there is none and something spars, as it is now and not as when the list was made", async () => {
    const { athlete } = await addMinor('ath-op-days');
    await setCap(athlete, 'open_sparring', null);
    const list = await listed('coach', ask(athlete));
    const asked = async () => { const { body } = await open('coach', list.draftId); return [body.athleteIsMinor, body.askFor]; };
    expect([list.askFor, await asked()]).toEqual([[DAYS], [true, [DAYS]]]);
    await setCap(athlete, 'open_sparring', 3);
    expect(await asked()).toEqual([true, []]);
    await setCap(athlete, 'open_sparring', null);
    expect(await asked()).toEqual([true, [DAYS]]);
    expect((await listed('coach', ask(athlete, { harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' } }))).askFor).toEqual([]);
    await sql(`update pilot.athletes set dob = '1990-01-01' where athlete_id = $1`, [athlete]);
    expect(await asked()).toEqual([false, []]);
  });

  test('a workout with a step typed in words: it spars when another step does, and otherwise nobody can tell', async () => {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, 'bk_op_words', 'Fixture key', 'SK-OP-04', $2)`, [GYM, COACH]);
    await addDrill('slip', { skill: 'SK-OP-04' });
    await addDrill('round', { skill: 'SK-OP-04', contact: 'controlled_sparring', levels: { A: 'none' } });
    await addDrill('round-at-c', { skill: 'SK-OP-04', contact: 'none', levels: { A: 'none', C: 'controlled_sparring' } });
    for (const [name, drill, level] of [['w-slip', 'slip', 'A'], ['w-round', 'round', 'A'], ['w-at-c', 'round-at-c', 'C'], ['w-at-a', 'round-at-c', 'A']]) await addWorkout(name, name, [[null, 'Skip rope', null], [drill, null, level]]);
    const body = await listed('coach', ask(ATHLETE, { target: { kind: 'behaviour', behaviourKey: 'bk_op_words' } }));
    expect(['w-slip', 'w-round', 'w-at-c', 'w-at-a'].map((name) => optionOf(body, name, null)?.spars)).toEqual([null, true, true, null]);
    // Also by the contact written on a step, which the list keeps only where the option is past a cap.
    await sql(`update pilot.workout_template_items set contact_level = 'open_sparring' where item_id = 'w-slip-2'`);
    const capped = await addAthlete('ath-op-capped');
    await setCap(capped, 'conditioned', null);
    expect(optionOf(await listed('coach', ask(capped, { target: { kind: 'behaviour', behaviourKey: 'bk_op_words' } })), 'w-slip', null)?.spars).toBe(true);
  });

  // Giving it out asks about the level a workout names, and where it names none about the drill itself (improvementIssue.ts asPicked).
  test('a workout that names no level of a drill with levels: it spars when the drill itself does; when only a level does, nobody can tell', async () => {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, 'bk_op_unpicked', 'Fixture key', 'SK-OP-06', $2)`, [GYM, COACH]);
    await addDrill('itself', { skill: 'SK-OP-06', contact: 'controlled_sparring', levels: { A: 'none' } });
    await addDrill('at-its-c', { skill: 'SK-OP-06', contact: 'none', levels: { A: 'none', C: 'controlled_sparring' } });
    await addDrill('never', { skill: 'SK-OP-06', contact: 'none', levels: { A: 'none', B: 'none' } });
    await addWorkout('w-itself', 'w-itself', [['itself', null, null]]);
    await addWorkout('w-its-c', 'w-its-c', [['at-its-c', null, null]]);
    await addWorkout('w-its-c-beside', 'w-its-c-beside', [['at-its-c', null, null], ['itself', null, 'A']]);
    await addWorkout('w-never', 'w-never', [['never', null, null]]);
    const names = ['w-itself', 'w-its-c', 'w-its-c-beside', 'w-never'];
    const about = { target: { kind: 'behaviour', behaviourKey: 'bk_op_unpicked' } };
    const body = await listed('coach', ask(ATHLETE, about));
    expect(names.map((name) => optionOf(body, name, null)?.spars)).toEqual([true, null, true, false]);
    // Past a cap by that level: a limit, and still nothing on whether it spars.
    const capped = await addAthlete('ath-op-unpicked');
    await setCap(capped, 'conditioned', null);
    const past = await listed('coach', ask(capped, about));
    expect(names.map((name) => [optionOf(past, name, null)?.spars, (past.pastALimit as Option[]).some((option) => option.identity.lineage === name)])).toEqual([[true, true], [null, true], [true, true], [false, false]]);
  });

  test("a minor's 7-day number is asked for too where nobody can tell whether something spars", async () => {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, 'bk_op_maybe', 'Fixture key', 'SK-OP-05', $2)`, [GYM, COACH]);
    await addDrill('maybe', { skill: 'SK-OP-05' });
    await addWorkout('w-maybe', 'Maybe', [[null, 'Something in words', null], ['maybe', null, 'A']]);
    const { athlete } = await addMinor('ath-op-maybe');
    await setCap(athlete, 'conditioned', null);
    const body = await listed('coach', ask(athlete, { target: { kind: 'behaviour', behaviourKey: 'bk_op_maybe' } }));
    expect([optionsOf(body).map((option) => option.spars).sort(), body.askFor]).toEqual([[false, false, null], [DAYS]]);
  });

  test('a hold and a restriction are given, and take nothing off the list; one that could not be read is said as that', async () => {
    quiet();
    const athlete = await addAthlete('ath-op-held-back');
    const before = await listed('coach', ask(athlete));
    await sql(`insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role, status)
               values ($1, $2, $3, 'contact_only', 'medical', 'Made-up reason.', $4, 'coach', 'active')`, [GYM, randomUUID(), athlete, COACH]);
    await sql(`insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
               values ($1, gen_random_uuid(), $2, 'training_knockout_or_concussion', 'none', current_date - 2, current_date + 30, $3, 'coach')`, [GYM, athlete, COACH]);
    const { body } = await open('coach', before.draftId);
    expect(body).toEqual({
      ...before, created: false, hold: expect.objectContaining({ scope: 'contact_only', athlete_explanation: 'Made-up reason.' }),
      restriction: { on_file: true, minimum_end_date: expect.any(String), release_needed: true, message: expect.stringContaining('No sparring until') },
    });
    // A table that is there and cannot be read: a column of another kind than the read expects.
    await sql('alter table pilot.medical_restrictions rename column minimum_end_date to minimum_end_date_away');
    await sql(`alter table pilot.medical_restrictions add column minimum_end_date boolean`);
    await sql('alter table pilot.training_holds rename column status to status_away');
    await sql('alter table pilot.training_holds add column status integer');
    const notRead = await open('coach', before.draftId);
    await sql('alter table pilot.medical_restrictions drop column minimum_end_date');
    await sql('alter table pilot.medical_restrictions rename column minimum_end_date_away to minimum_end_date');
    await sql('alter table pilot.training_holds drop column status');
    await sql('alter table pilot.training_holds rename column status_away to status');
    expect([notRead.status, notRead.body.hold, notRead.body.restriction]).toEqual([200, 'unreadable', 'unreadable']);
  });

  test("a workout's own drills are there too, and a list opened after a newer version came has the stop rules of the one it names", async () => {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, 'bk_op_two', 'Fixture key', 'SK-OP-02', $2)`, [GYM, COACH]);
    await addDrill('hook', { name: 'Hook', skill: 'SK-OP-02', stops: ['The first rule.'] });
    await addDrill('warm', { name: 'Warm up', skill: 'SK-OP-03', stops: ['Stop when dizzy.'] });
    await addWorkout('w-hook', 'Hook rounds', [['warm', null, 'B'], ['hook', null, 'A']]);
    const list = await listed('coach', ask(ATHLETE, { target: { kind: 'behaviour', behaviourKey: 'bk_op_two' } }));
    // The warm up is on the list only as a step.
    expect([optionOf(list, 'warm', 'B'), drillOf(list, 'warm', 'B')?.held]).toEqual([undefined,
      { name: 'Warm up', contactLevel: 'light_technical', atLevel: { asks: 'Warm up asks B.', contactLevel: 'conditioned' }, stopRules: ['Stop when dizzy.'], gymStopRules: ['ust_all', 'ust_light', 'ust_contact'] }]);
    await addDrill('hook', { version: 2, name: 'Hook, newer', skill: 'SK-OP-02', contact: 'none', stops: ['The newer rule.'] });
    const { body } = await open('coach', list.draftId);
    expect([optionOf(body, 'hook', 'A')?.name, body.drills]).toEqual(['Hook', list.drills]);
    expect(drillOf(body, 'hook', 'A')).toEqual({ lineage: 'hook', version: 1, level: 'A', held: expect.objectContaining({ name: 'Hook', stopRules: ['The first rule.'], gymStopRules: ['ust_all', 'ust_light'] }) });
    // Both versions on one list: each with its own.
    const both = await listed('coach', ask(ATHLETE, { target: { kind: 'behaviour', behaviourKey: 'bk_op_two' }, harderThan: { lineage: 'hook', version: 1, demandLevel: 'A' } }));
    expect((both.drills as Array<{ version: number; held: Body }>).filter((one) => one.held.name !== 'Warm up').map((one) => [one.version, one.held.name, one.held.stopRules]).sort())
      .toEqual([[1, 'Hook', ['The first rule.']], [2, 'Hook, newer', ['The newer rule.']]]);
  });

  test('a drill version the gym no longer holds: said as that, with no stop rules made up for it', async () => {
    await addDrill('leaves', { name: 'Leaves', stops: ['Stop.'] });
    const list = await listed('coach', ask(ATHLETE));
    await sql(`delete from pilot.drill_library where drill_id = 'leaves'`);
    const { body } = await open('coach', list.draftId);
    expect([optionOf(body, 'leaves', 'A')?.name, drillOf(body, 'leaves', 'A')]).toEqual([null, { lineage: 'leaves', version: 1, level: 'A', held: null }]);
  });

  test('something harder than one drill at one level: the field is sent back, and the next level is on the list', async () => {
    const harderThan = { lineage: 'jab', version: 1, demandLevel: 'A' };
    const body = await listed('coach', ask(ATHLETE, { harderThan }));
    expect(body.harderThan).toEqual(harderThan);
    expect(optionsOf(body).map((option) => option.identity)).toEqual([expect.objectContaining({ lineage: 'jab', demandLevel: 'B' })]);
    expect(await nothingWritten(() => post('coach', ask(ATHLETE, { harderThan: { ...harderThan, lineage: 'nothing' } })))).toEqual(refused(404, 'DRILL_NOT_FOUND'));
  });

  test('energy: an empty list that says why', async () => {
    const body = await listed('coach', ask(ATHLETE, { target: { kind: 'energy' } }));
    expect([body.target, optionsOf(body), body.drills, body.notes]).toEqual([{ kind: 'energy' }, [], [], expect.arrayContaining([{ note: 'energy_has_no_skill_code' }])]);
  });
});

describe('the limits come first, every time', () => {
  test('a minor with a limit missing: what is missing and where it is set, no option, and nothing is kept', async () => {
    const athlete = await addAthlete('ath-op-unset', { dob: '2012-04-03' });
    await setHeat(athlete, 20);
    expect(await nothingWritten(() => post('coach', ask(athlete)))).toEqual(stopped('limits_not_set', ['weight_cut_max_percent_body_weight', 'supervision', 'highest_allowed_stage']));
  });

  test("a minor's limit withdrawn since: the same request again, and the list opened again, give that stop and no option; set again, the list is back and names it", async () => {
    const { athlete } = await addMinor('ath-op-cleared');
    const request = ask(athlete);
    const first = await listed('coach', request);
    await clearHeat(athlete);
    const missing = stopped('limits_not_set', [HEAT]);
    expect(await nothingWritten(() => post('next coach', request))).toEqual({ ...missing, body: { ...missing.body, read_by_account_id: accountOf('next coach') } });
    expect(await nothingWritten(() => open('coach', first.draftId))).toEqual(missing);
    const heat = await setHeat(athlete, 15);
    const limits = { ...first.limits as Body, [HEAT]: { ...(first.limits as Record<string, Body>)[HEAT], row: heat, value: 15 } };
    for (const again of [() => post('coach', request), () => open('coach', first.draftId)]) {
      expect(await nothingWritten(again)).toEqual({ status: 200, cache: NO_STORE, body: { ...first, created: false, changed: [HEAT], limits } });
    }
  });

  test("a minor's limits that cannot be read today: a stop, for a list opened again too", async () => {
    quiet();
    const { athlete } = await addMinor('ath-op-unread');
    const list = await listed('coach', ask(athlete));
    const answer = await whileAway('athlete_contact_caps', () => open('coach', list.draftId));
    expect(answer).toEqual(stopped('limits_unavailable', [], ['highest_allowed_stage', 'max_hard_open_sessions_per_7_days']));
  });

  test('the rows given now are what an acceptance takes as the limits the coach was shown', async () => {
    const { athlete } = await addMinor('ath-op-accepts');
    const list = await listed('coach', ask(athlete));
    await setHeat(athlete, 10);
    const rowsOf = (body: Body) => Object.fromEntries(Object.entries(body.limits as Record<string, Body>).map(([name, limit]) => [name, limit.row]));
    const taking = async (rows: Body) => answerOf(await accept.POST(new NextRequest(`${URL_OF}/accept`, { method: 'POST', headers: { 'content-type': 'application/json', ...signedIn('coach') }, body: JSON.stringify({
      made_by_account_id: COACH, draftId: list.draftId, requestKey: `take-${randomUUID()}`, option: { kind: 'drill', lineage: 'jab', version: 1, demandLevel: 'A' }, limitRows: rows,
      confirmations: [{ limit: HEAT, answer: 'fits' }, { limit: 'supervision', answer: 'fits' }], withoutSevenDayNumber: false, recommendationText: 'Work on the jab.', expectedOutcome: 'Better readings.' }) })));
    expect(await taking(rowsOf(list))).toEqual(expect.objectContaining({ status: 409, body: expect.objectContaining({ changed: [HEAT] }) }));
    expect(await taking(rowsOf((await open('coach', list.draftId)).body))).toEqual(expect.objectContaining({ status: 200, body: expect.objectContaining({ ok: true, created: true }) }));
  });
});

describe('what it may be asked for', () => {
  test.each([
    ['not JSON', 'nothing', undefined],
    ['a list', [], undefined],
    ['a field it does not use', { extra: 1 }, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD'],
    ['a day of its own', { askedOn: '2026-01-01' }, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD'],
    ['no athlete', { athleteId: undefined }, 'IMPROVEMENT_OPTIONS_ATHLETE'],
    ['an athlete with a character the database cannot hold', { athleteId: 'a\u0000b' }, 'IMPROVEMENT_OPTIONS_ATHLETE'],
    ['an athlete id past any length', { athleteId: 'a'.repeat(201) }, 'IMPROVEMENT_OPTIONS_ATHLETE'],
    ['no target', { target: undefined }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['a target of no kind', { target: { behaviourKey: KEY } }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['a target of another kind', { target: { kind: 'weight' } }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['a behaviour with no name', { target: { kind: 'behaviour', behaviourKey: '' } }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['energy with a behaviour', { target: { kind: 'energy', behaviourKey: KEY } }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['a target with another field', { target: { kind: 'behaviour', behaviourKey: KEY, skillId: 'SK' } }, 'IMPROVEMENT_OPTIONS_TARGET'],
    ['nothing about a gap', { gapId: undefined }, 'IMPROVEMENT_OPTIONS_GAP'],
    ['a gap that is a number', { gapId: 7 }, 'IMPROVEMENT_OPTIONS_GAP'],
    ['nothing about a harder option', { harderThan: undefined }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['a harder option as a tick', { harderThan: true }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['a harder option without a level', { harderThan: { lineage: 'jab', version: 1 } }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['a harder option at no such level', { harderThan: { lineage: 'jab', version: 1, demandLevel: 'D' } }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['a harder option at version 0', { harderThan: { lineage: 'jab', version: 0, demandLevel: 'A' } }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['a harder option at a version past any', { harderThan: { lineage: 'jab', version: 2 ** 31, demandLevel: 'A' } }, 'IMPROVEMENT_OPTIONS_HARDER'],
    ['no request key', { requestKey: undefined }, 'IMPROVEMENT_DRAFT_REQUEST_KEY'],
  ])('%s: refused, and nothing is written', async (_label, over, code) => {
    const body = typeof over === 'string' || Array.isArray(over) ? over : ask(ATHLETE, over as Body);
    expect(await nothingWritten(() => post('coach', body))).toEqual(refused(400, code ?? 'IMPROVEMENT_OUTCOME_REQUEST_INVALID'));
  });

  test('a behaviour this gym does not have is not found', async () => {
    expect(await nothingWritten(() => post('coach', ask(ATHLETE, { target: { kind: 'behaviour', behaviourKey: 'bk_nothing' } })))).toEqual(refused(404, 'BEHAVIOUR_KEY_NOT_FOUND'));
  });

  test.each(['identified', 'assigned', 'in_progress'])('a gap that is %s can be asked from', async (status) => {
    const gapId = await addGap(ATHLETE, status);
    expect((await listed('coach', ask(ATHLETE, { gapId }))).gapId).toBe(gapId);
  });

  test.each([
    ['completed', 'This gap is marked done, so no new list is made from it. Nothing was saved.'],
    ['deferred', 'This gap is deferred. Reopen it to ask from it. Nothing was saved.'],
  ])('a gap that is %s: no new list; one asked for before is given again', async (status, words) => {
    const gapId = await addGap(ATHLETE);
    const request = ask(ATHLETE, { gapId });
    const first = await listed('coach', request);
    await sql('update pilot.progression_gaps set status = $2 where gap_id = $1', [gapId, status]);
    expect(await nothingWritten(() => post('coach', ask(ATHLETE, { gapId })))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_GAP_NOT_OPEN', words));
    expect(await nothingWritten(() => post('coach', request))).toEqual({ status: 200, cache: NO_STORE, body: { ...first, created: false } });
  });

  test("another athlete's gap is not found, whatever it is at", async () => {
    const other = await addAthlete('ath-op-other-gap');
    for (const status of ['identified', 'completed']) {
      const gapId = await addGap(other, status);
      expect([status, await nothingWritten(() => post('coach', ask(ATHLETE, { gapId })))]).toEqual([status, refused(404, 'GAP_NOT_FOUND')]);
    }
  });

  test('a retired behaviour name: no new list; one asked for before is given again', async () => {
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, 'bk_op_old', 'Old key', 'SK-OP-01', $2)`, [GYM, COACH]);
    // The other gym has retired its own of the same name.
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id, status) values ($1, 'bk_op_old', 'Old key', 'SK-OP-01', $2, 'retired')`, [OTHER_GYM, accountOf('coach of the other gym')]);
    const request = ask(ATHLETE, { target: { kind: 'behaviour', behaviourKey: 'bk_op_old' } });
    const first = await listed('coach', request);
    await sql(`update pilot.behaviour_keys set status = 'retired' where behaviour_key = 'bk_op_old'`);
    expect(await nothingWritten(() => post('coach', { ...request, requestKey: `new-${randomUUID()}` }))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_BEHAVIOUR_RETIRED', 'That behaviour name is retired. Nothing was saved. Pick an active one.'));
    expect(await nothingWritten(() => post('coach', request))).toEqual({ status: 200, cache: NO_STORE, body: { ...first, created: false } });
  });

  test('the same request twice at once, and the gap is closed in between: the second is given the list the first one kept', async () => {
    const gatherer = await import('./improvementGatherLoader');
    const real = gatherer.loadImprovementGatherWithLimits;
    const request = ask(ATHLETE, { gapId: await addGap(ATHLETE) });
    let first: Body = {};
    jest.spyOn(gatherer, 'loadImprovementGatherWithLimits').mockImplementationOnce(async (...args) => {
      const gathered = await real(...args);
      first = await listed('coach', request);
      await sql(`update pilot.progression_gaps set status = 'completed' where gap_id = $1`, [request.gapId]);
      return gathered;
    });
    expect(await post('coach', request)).toEqual({ status: 200, cache: NO_STORE, body: { ...first, created: false } });
    expect(await nothingWritten(() => post('coach', { ...request, requestKey: `new-${randomUUID()}` }))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_GAP_NOT_OPEN'));
  });

  test('one request key for another request is a conflict', async () => {
    const request = ask(ATHLETE);
    await listed('coach', request);
    expect(await nothingWritten(() => post('coach', { ...request, harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' } }))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED'));
  });
});

// What the coach's form (slice 15c-2a) sends is put together from these words, so they are put through the real routes: the
// option, the rows and the account as the list gave them, and the refusal to look first as the form reads it.
describe('a choice made from the answer', () => {
  const wordsOf = (body: Body): List => { const words = optionsInWords(body, new Date()); if (words?.kind !== 'listed') throw new Error('no list'); return words; };
  const choice = (list: List, title: string, over: Body = {}): Body => {
    const option = [...list.options, ...list.pastALimit].find((each) => each.title === title);
    if (!option || typeof option.choosing === 'string') throw new Error(`${title}: ${option?.choosing}`);
    return {
      draftId: list.draftId, requestKey: `answer-${randomUUID()}`, made_by_account_id: list.readBy, option: option.choosing.option, limitRows: Object.fromEntries(Object.entries(list.limitsNow).map(([limit, { row }]) => [limit, row])),
      confirmations: [], withoutSevenDayNumber: false, recommendationText: 'Made-up words.', expectedOutcome: 'Made-up words.', reason: null, ...over,
    };
  };
  const send = async (to: 'accept' | 'close', person: Person, body: Body) => {
    const { POST } = await (to === 'accept' ? import('@/app/api/pilot/shadow/options/accept/route') : import('@/app/api/pilot/shadow/options/close/route'));
    return answerOf(await POST(new NextRequest(`${URL_OF}/${to}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...signedIn(person) } })));
  };

  test('each read names who read it, and a choice is saved only as theirs', async () => {
    const athlete = await addAthlete('ath-op-reader');
    const list = await listed('coach', ask(athlete));
    const theirs = (await open('admin', list.draftId as string)).body;
    expect([list.read_by_account_id, theirs.read_by_account_id]).toEqual([COACH, accountOf('admin')]);
    expect(await nothingWritten(() => send('accept', 'admin', choice(wordsOf(list), 'Jab on the line, Easier (A)')))).toEqual(refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT'));
    expect((await send('accept', 'admin', choice(wordsOf(theirs), 'Jab on the line, Easier (A)'))).body).toEqual(expect.objectContaining({ ok: true, created: true }));
  });

  test('a limit set after the list was made: the refusal in words, the list read again, and the same choice with the coach\'s answer', async () => {
    const athlete = await addAthlete('ath-op-look');
    const list = await listed('coach', ask(athlete));
    const title = 'Body sparring, Harder (C)';
    const first = choice(wordsOf(list), title);
    await setCap(athlete, 'conditioned', null);
    const refusal = await nothingWritten(() => send('accept', 'coach', first));
    const look = lookFirstInWords(refusal.body);
    expect([refusal.status, refusal.body.code, look]).toEqual([409, 'IMPROVEMENT_OPTION_TO_CONFIRM', {
      limitRows: refusal.body.limitRows, changed: ['highest_allowed_stage'], noSevenDayNumber: false,
      past: [{ limit: 'highest_allowed_stage', words: expect.stringMatching(/^The highest stage set is “Conditioned contact”\. This is “/) }],
    }]);
    const again = wordsOf((await open('coach', list.draftId as string)).body);
    expect([again.changed, again.limitsNow.highest_allowed_stage.row]).toEqual([['highest_allowed_stage'], look!.limitRows.highest_allowed_stage]);
    const saved = await send('accept', 'coach', choice(again, title, { confirmations: [{ limit: 'highest_allowed_stage', answer: 'confirmed' }] }));
    expect(saved).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ ok: true, created: true, acceptedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }) });
  });

  test('every option with a button is one the route takes, and each without one is refused', async () => {
    const athlete = await addAthlete('ath-op-buttons');
    const seen: string[] = [];
    for (let at = 0; ; at += 1) {
      const body = await listed('coach', ask(athlete));
      const list = wordsOf(body);
      const option = list.options[at];
      if (!option) break;
      const { identity } = optionsOf(body).find((each) => (each as unknown as Body).key === option.key)! as { identity: Body };
      const answer = await send('accept', 'coach', { ...choice(list, list.options.find((each) => typeof each.choosing !== 'string')!.title), option: identity });
      expect([option.title, answer.status]).toEqual([option.title, typeof option.choosing === 'string' ? 409 : 200]);
      seen.push(typeof option.choosing);
    }
    expect([new Set(seen).size, seen.length]).toEqual([2, 5]);
  });

  test('a drill that is not on the list: picked as the drill routes give it, with the stop rules it is given out with, and saved', async () => {
    const adopt = (id: string, from: string | null, over: { active?: boolean; cues?: string[] } = {}) => sql(
      `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues, reference_drill_id) values ($1, $2, $2, 'offense', 'F.', 'beginner', $3, $4, $5)`,
      [GYM, id, over.active ?? true, over.cues ?? ['Hands up.'], from]);
    const other = { skill: 'SK-OP-09' };
    await addDrill('pick', { ...other, name: 'Picked drill', contact: 'none', levels: { A: 'none', B: 'light_technical', C: 'open_sparring' }, stops: ['Its own rule.'] });
    for (const name of ['older', 'not-run', 'retired', 'no-cue', PARKED]) await addDrill(name, { ...other, name: `Drill ${name}` });
    await adopt('gym-pick', 'pick');
    await adopt('gym-older', 'older');
    await addDrill('older', { ...other, version: 2, name: 'Drill older' });
    await adopt('gym-retired', 'retired', { active: false });
    await adopt('gym-no-cue', 'no-cue', { cues: [] });
    await adopt('gym-parked', PARKED);
    await adopt('gym-typed', null);

    const [drillRoute, libraryRoute] = [await import('@/app/api/pilot/drills/route'), await import('@/app/api/pilot/drill-library/route')];
    const read = async (handler: { GET: (request: NextRequest) => Promise<Response> }, at: string) => await (await handler.GET(new NextRequest(`http://localhost/api/pilot/${at}`, { headers: signedIn('coach') }))).json() as Body;
    const gym = gymDrillsInWords(await read(libraryRoute, 'drill-library'), await read(drillRoute, 'drills'));
    expect(gym).toEqual({ drills: [{ id: 'no-cue', name: 'Drill no-cue', here: 'gym-no-cue', needsCue: true }, { id: 'pick', name: 'Picked drill', here: 'gym-pick', needsCue: false }], older: ['Drill older (your gym calls it gym-older)'] });

    const athlete = await addAthlete('ath-op-other-drill');
    await setCap(athlete, 'conditioned', null);
    const list = wordsOf(await listed('coach', ask(athlete)));
    const levels = (pickedDrillInWords(await read(libraryRoute, 'drill-library?drill_id=pick'), false, list) as Array<{ option: List['options'][number] }>).map(({ option }) => option);
    expect(pickedDrillInWords(await read(libraryRoute, 'drill-library?drill_id=older'), false, list)).toBe('moved_on');
    for (const [at, level] of (['A', 'B', 'C'] as const).entries()) {
      const page = await library.getDrillWithDetail(GYM, 'pick', level);
      expect([level, levels[at].stopRules]).toEqual([level, [...page!.stop_rules, ...page!.universal_stop_rules].map((rule) => rule.condition_text)]);
    }
    const sent = (confirmations: Body[]) => choice({ ...list, options: [levels[2]], pastALimit: [] }, 'Picked drill, Harder (C)', { confirmations });
    const refusal = await nothingWritten(() => send('accept', 'coach', sent([])));
    expect([refusal.status, lookFirstInWords(refusal.body)?.past.map(({ limit }) => limit)]).toEqual([409, ['highest_allowed_stage']]);
    expect((await send('accept', 'coach', sent([{ limit: 'highest_allowed_stage', answer: 'confirmed' }]))).body).toEqual(expect.objectContaining({ ok: true, created: true }));
    expect(await sql('select option_lineage, option_version, option_demand_level, option_from_full_list from pilot.improvement_drafts where draft_id = $1::uuid and outcome = \'accepted\'', [list.draftId]))
      .toEqual([{ option_lineage: 'pick', option_version: 1, option_demand_level: 'C', option_from_full_list: true }]);
  });

  test('a list closed from its answer', async () => {
    const list = wordsOf(await listed('coach', ask(await addAthlete('ath-op-close'))));
    const answer = await send('close', 'coach', { draftId: list.draftId, requestKey: `answer-${randomUUID()}`, made_by_account_id: list.readBy, closedAs: 'something_else', reason: 'nothing_here_fits' });
    expect(answer).toEqual({ status: 200, cache: NO_STORE, body: expect.objectContaining({ ok: true, created: true, closedAs: 'something_else', closedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }) });
  });
});
