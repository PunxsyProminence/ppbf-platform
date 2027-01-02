// Real PostgreSQL proof that an accepted option is given out once, as it stands at that moment, or not at all (ALGO-IMPROVE
// slice 14b-2a; SHADOW_IMPROVE_DESIGN.md 7.2, "Issue the work"; App Overwatch's GO 8302087470 on #3005): improvementIssue.ts
// through its route, app/api/pilot/shadow/options/issue.
//
//   - what is stored, and that it is all or nothing;
//   - who is refused, and one answer for what is not there and what is not theirs;
//   - one acceptance, one piece of work, whatever meets it: a repeat, another person, the same moment, cancelled work;
//   - the drill, the medical check and every limit as they are now, each refusal and each question in its own words;
//   - the locks of 7.2, each with a second connection, the two other ways work is given out, and the final purge;
//   - what was accepted and is not given out or not started, found again by its athlete (slice 15c-3a; GO 8306688496):
//     improvementOpenChoices.ts through app/api/pilot/shadow/options, and that it says before the press what the press says.
//
// Every person has a real session, and the route resolves it. Every id is made up. Spins up the disposable local-only embedded
// Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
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
import type { LimitName } from './improvementLimits';
import type { AcceptOptionRequest } from './improvementOutcomes';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-issue-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_issue';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-is-a';
const OTHER_GYM = 'org-is-b';
const KEY = 'bk_is_jab';
const CODE = 'SK-IS-01';
const ATHLETE = 'ath-is-shared';
/** The athlete who signs in, a minor: an adult's record is not their parent's to read. */
const CHILD = 'ath-is-child';
const HIDDEN_DRILL = Object.keys(PARKED_DRILL_LINEAGES)[0];
/** Who signs in, by the name their session goes by here: the role and the gym. */
const PEOPLE = {
  coach: ['coach', GYM], 'next coach': ['coach', GYM], leaving: ['coach', GYM], 'organization admin': ['organization_admin', GYM], admin: ['admin', GYM],
  'coach of the other gym': ['coach', OTHER_GYM],
  athlete: ['athlete', GYM], parent: ['parent', GYM], 'platform owner': ['platform_owner', GYM], 'board member': ['board', GYM], volunteer: ['volunteer', GYM], 'staff member': ['staff', GYM],
} as const;
type Person = keyof typeof PEOPLE;
const accountOf = (person: Person) => `acct-is-${person.replaceAll(' ', '-')}`;
const COACH = accountOf('coach');
const OTHER_COACH = accountOf('coach of the other gym');
const actorOf = (person: Person) => ({ accountId: accountOf(person), organizationId: PEOPLE[person][1], role: PEOPLE[person][0], athleteId: null }) as import('./access').ActorIdentity;

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;
type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };
let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let drafts: typeof import('./improvementDrafts');
let outcomes: typeof import('./improvementOutcomes');
let progression: typeof import('./progression');
let issues: typeof import('./improvementIssue');
let templates: typeof import('./workoutTemplates');
type Handler = (request: NextRequest) => Promise<Response>;
const routes = {} as Record<'issue' | 'assign' | 'assignments' | 'choices', Handler>;

const connectionString = (name: string) => `postgres://postgres:postgres@localhost:${port}/${name}`;
async function connect(name = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(name) });
  // A session this suite ends reports an error on its client.
  client.on('error', () => {});
  await client.connect();
  return client;
}
const sql = async (text: string, params: unknown[] = [], on: Db = db): Promise<Row[]> => (await on.query(text, params)).rows;

// ---- What the gym holds.

async function addAthlete(athlete: string, dob = '1990-01-01', org = GYM): Promise<string> {
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', $3, 'fixture', 'active', 'Fixture', true, $4, now(), now())`, [org, athlete, dob, org === GYM ? COACH : OTHER_COACH]);
  return athlete;
}
/** A library drill: light technical itself, with A at none, B at conditioned and C at controlled sparring. */
async function addDrill(lineage: string, over: { version?: number; org?: string; contact?: string; levels?: Array<[string, string]>; skill?: string; discipline?: string; cue?: string } = {}, on: Db = db): Promise<string> {
  const { version = 1, org = GYM, contact = 'light_technical', levels = [['A', 'none'], ['B', 'conditioned'], ['C', 'controlled_sparring']], skill = CODE, discipline = 'boxing', cue } = over;
  const id = version === 1 ? lineage : `${lineage}-v${version}`;
  if (version > 1) await sql('update pilot.drill_library set superseded_at = now() where organization_id = $1 and lineage_id = $2 and superseded_at is null', [org, lineage], on);
  await sql(
    `insert into pilot.drill_library (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, discipline, category, difficulty, skill_id, contact_level,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $3, $4, $5, $3, $8, 'offense', 'beginner', $6, $7, 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`,
    [org, id, lineage, version, version === 1 ? null : version === 2 ? lineage : `${lineage}-v${version - 1}`, skill, contact, discipline], on);
  if (cue) await sql('insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text) values ($1, $2, $3, $4)', [org, `cue_${id}`, id, cue], on);
  for (const [level, at] of levels) {
    await sql(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, contact_level)
       values ($1, $2, $3, $4, $5, 'Level.', $6)`, [org, `scl_${id}_${level}`, id, level, level === 'B', at], on);
  }
  return id;
}
/** The gym's own row of a library drill. */
const addGymDrill = (id: string, reference: string, active = true, org = GYM) => sql(
  `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues, reference_drill_id)
   values ($1, $2, $2, 'technical', 'focus', 'intermediate', $3, '{"Hands home"}', $4)`, [org, id, active, reference]);
/** A workout whose steps are drills at a level, each with the contact level stored on the step (none), or words. */
async function addWorkout(lineage: string, steps: Array<[string, string | null, string?] | string>, version = 1, on: Db = db): Promise<void> {
  const id = version === 1 ? lineage : `${lineage}-v${version}`;
  if (version > 1) await sql('update pilot.workout_templates set superseded_at = now(), active = false where organization_id = $1 and lineage_id = $2 and superseded_at is null', [GYM, lineage], on);
  await sql(
    `insert into pilot.workout_templates (organization_id, template_id, lineage_id, version, supersedes_template_id, name, session_type, duration_minutes, intent)
     values ($1, $2, $3, $4, $5, $3, 'technical', 30, 'intent')`, [GYM, id, lineage, version, version === 1 ? null : lineage], on);
  for (const [at, step] of steps.entries()) {
    const [drill, level, words, stored] = typeof step === 'string' ? [null, null, step] : [step[0], step[1], null, step[2]];
    await sql(
      `insert into pilot.workout_template_items (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill, scale_level, contact_level)
       values ($1, $2, $3, $4, 'main', $5, $6, $7, $8)`, [GYM, `${id}-${at + 1}`, id, at + 1, drill, words, level, stored ?? 'none'], on);
  }
}
const setLimit = async (athlete: string, type: string, number: number | null, text: string | null, unit: string, on: Db = db) => (await sql(
  `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, '', $7, 'coach') returning limit_id::text as id`, [GYM, athlete, type, number, text, unit, COACH], on))[0].id as string;
const setHeat = (athlete: string, minutes: number, on: Db = db) => setLimit(athlete, 'heat_exposure_minutes_per_session', minutes, null, 'minutes', on);
const setCap = async (athlete: string, stage: string | null, days: number | null, on: Db = db) => (await sql(
  `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note, set_by_account_id, set_by_role)
   values ($1, gen_random_uuid(), $2, $3, $4, '', $5, 'coach') returning cap_id::text as id`, [GYM, athlete, stage, days, COACH], on))[0].id as string;
/** A minor with all four limits, and no 7-day number unless one is given. */
async function addMinor(athlete: string, stage = 'open_sparring', days: number | null = null): Promise<Record<LimitName, string>> {
  await addAthlete(athlete, '2012-04-03');
  const cap = await (async () => setCap(athlete, stage, days))();
  return {
    heat_exposure_minutes_per_session: await setHeat(athlete, 20), weight_cut_max_percent_body_weight: await setLimit(athlete, 'weight_cut_max_percent_body_weight', 2, null, 'percent_body_weight'),
    supervision: await setLimit(athlete, 'supervision', null, 'Made-up supervision words', 'text'), highest_allowed_stage: cap, max_hard_open_sessions_per_7_days: days === null ? 'not_set' : cap,
  };
}
const addHardDay = (athlete: string, on: Db = db) => sql(
  `insert into pilot.sparring_exposure (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec, coach_observed_intensity,
     coach_observed_head_contact, supervising_coach_account_id, session_date)
   values ($1, gen_random_uuid()::text, $2, (select coalesce(max(segment_number), 0) + 1 from pilot.sparring_exposure), 'hard', 60, 'light', 'none', $3, pilot.improvement_drafts_gym_day(now()))`,
  [GYM, athlete, COACH], on);

const restrict = (athlete: string, on: Db = db) => sql(
  `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
   values ($1, gen_random_uuid(), $2, 'training_knockout_or_concussion', 'none', current_date - 2, current_date + 30, $3, 'coach')`, [GYM, athlete, COACH], on);
async function addGap(athlete: string): Promise<string> {
  const gap = `gap-${randomUUID()}`;
  await sql(`insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
    values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation')`, [gap, GYM, athlete, COACH]);
  return gap;
}

// ---- Asking, accepting and giving out.

const drillAt = (lineage: string, demandLevel: 'A' | 'B' | 'C' = 'B', version = 1) => ({ kind: 'drill' as const, lineage, version, demandLevel });
const FITS = [{ limit: 'heat_exposure_minutes_per_session', answer: 'fits' }, { limit: 'supervision', answer: 'fits' }] as AcceptOptionRequest['confirmations'];
interface Accepted { id: string; draftId: string; rows: Record<LimitName, string> }
/** An option of a list the app makes for this athlete, accepted. */
async function accepted(athlete: string, over: Partial<AcceptOptionRequest> & { gap?: string; by?: Person; listedFromEarlierWork?: { currentVersion: number | null } } = {}): Promise<Accepted> {
  const { gap = null, by = 'coach', listedFromEarlierWork, ...rest } = over;
  const who = actorOf(by);
  const asked = await drafts.askImprovementDraft(who, { athleteId: athlete, target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: gap, requestKey: `ask-${randomUUID()}` });
  if (asked.kind !== 'listed') throw new Error(`not listed: ${JSON.stringify(asked)}`);
  let { draftId } = asked.draft;
  const { limitRows } = asked.draft;
  const option = rest.option ?? drillAt('jab');
  if (listedFromEarlierWork) {
    // The same list, with an option it holds only when the athlete's earlier work was on it.
    const listed = { key: JSON.stringify([option.kind, option.lineage, option.version, option.demandLevel]), identity: option, ...listedFromEarlierWork, workout: null, limits: { pastLimits: [] } };
    const id = randomUUID();
    await sql(
      `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, limit_rows, target_kind, behaviour_key, algorithm_version, ordering, list)
       select organization_id, $2::uuid, $2::uuid, 'asked', athlete_id, created_by_account_id, $2, limit_rows, target_kind, behaviour_key, algorithm_version, ordering,
              jsonb_set(list, '{options}', list->'options' || $3::jsonb) from pilot.improvement_drafts where row_id = $1::uuid`, [draftId, id, JSON.stringify([listed])]);
    draftId = id;
  }
  const value = await outcomes.acceptImprovementOption(who, {
    draftId, requestKey: `accept-${randomUUID()}`, option, limitRows, confirmations: [], withoutSevenDayNumber: false,
    recommendationText: 'Work on the jab with this drill.', expectedOutcome: 'Better readings on the jab.', ...rest,
  });
  if (value.kind !== 'accepted') throw new Error(`not accepted: ${JSON.stringify(value)}`);
  return { id: value.acceptanceId, draftId, rows: limitRows };
}
interface Answer { status: number; cache: string | null; body: Body }
async function call(route: keyof typeof routes, person: Person | null, body: unknown, query = ''): Promise<Answer> {
  const response = await routes[route](new NextRequest(`http://localhost/api/pilot/${route}${query}`, {
    ...(body === undefined ? {} : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(person ? { cookie: `${PILOT_SESSION_COOKIE}=session-${person.replaceAll(' ', '-')}` } : {}) },
  }));
  return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() as Body };
}
/** What a page sends to give this acceptance out. */
const ask = (of: Accepted, by: Person = 'coach', over: Body = {}): Body => ({ made_by_account_id: accountOf(by), acceptanceId: of.id, limitRows: of.rows, confirmations: [], shownAsPassed: [], ...over });
const give = (of: Accepted, over: Body = {}, by: Person = 'coach') => call('issue', by, ask(of, by, over));
const NO_STORE = 'private, no-store';
/** What was accepted for this athlete and not given out yet, and what was given out and not started. */
const choicesFor = (athlete: string, by: Person | null = 'coach') => call('choices', by, undefined, `?athleteId=${encodeURIComponent(athlete)}`);
interface Choice extends Row { acceptanceId: string; not?: { why: string; code: string; over: boolean } | null; untested?: string[] | null }
const athleteOf = async (of: Accepted) => (await sql('select athlete_id from pilot.improvement_drafts where row_id = $1::uuid', [of.id]))[0].athlete_id as string;
/** Gives it out after a look at that list, which has to say before the press what the press then says. */
async function giveAsListed(of: Accepted): Promise<Answer> {
  const { body } = await choicesFor(await athleteOf(of));
  const { not, untested } = (body.notGivenOut as Choice[]).find((choice) => choice.acceptanceId === of.id) as Choice;
  const answer = await give(of);
  const said = not ? [`${not.why} Nothing was given out.${not.over ? ' Ask for a new list.' : ''}`, not.code] : 'it can be given out';
  expect(said).toEqual(answer.status === 201 ? 'it can be given out' : [answer.body.error, answer.body.code]);
  expect(untested).toEqual(((answer.body.untested_drills ?? []) as Array<{ name: string }>).map((drill) => drill.name));
  return answer;
}
const NOT_FOUND = { status: 404, cache: NO_STORE, body: { error: 'Not found' } };
const TRY_AGAIN = { status: 409, cache: NO_STORE, body: { error: 'Something else was being saved at the same moment. Nothing was saved. Try again.', code: 'IMPROVEMENT_DRAFT_TRY_AGAIN' } };
const refused = (status: number, code: string, error: unknown = expect.any(String)) => ({ status, cache: NO_STORE, body: { error, code } });
const LOOK_FIRST = "Nothing was given out yet. Look at this athlete's limits as they are now before you go on.";
const toConfirm = (over: Body) => ({ status: 409, cache: NO_STORE, body: { error: LOOK_FIRST, code: 'IMPROVEMENT_ISSUE_TO_CONFIRM', limitRows: expect.any(Object), changed: [], pastLimits: [], toAnswer: [], noSevenDayNumber: false, ...over } });
const issued = (of: Accepted, over: Body = {}) => ({ status: 201, cache: NO_STORE, body: { ok: true, created: true, acceptanceId: of.id, assignmentId: expect.any(String), status: 'assigned', ...over } });

const workOf = (athlete: string, org = GYM) => sql('select * from pilot.drill_assignments where organization_id = $1 and athlete_id = $2 order by assigned_at', [org, athlete]);
const linkOf = (of: Accepted) => sql('select * from pilot.improvement_issues where acceptance_id = $1::uuid', [of.id]);
/** Every row giving work out can write, in both gyms. */
const WRITES = ['drill_assignments', 'improvement_issues', 'improvement_drafts', 'progression_gaps', 'drills', 'audit_events', 'shadow_audit_entries', 'app_note_events', 'workout_issues'];
const stored = async () => Object.fromEntries(await Promise.all(WRITES.map(async (table) => [table, (await sql(`select to_jsonb(t)::text as row from pilot.${table} t order by 1`)).map(({ row }) => row)])));
/** Runs this, and checks that not one row was written or changed. */
async function nothingWritten<T>(run: () => Promise<T>): Promise<T> {
  const before = await stored();
  const answer = await run();
  expect(await stored()).toEqual(before);
  return answer;
}

/** Waits until `n` sessions whose statement looks like `like` wait for a lock. */
async function waiting(like: string, n = 1): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    const [{ count }] = await sql(
      `select count(*)::int as count from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like $2`, [DB_NAME, like]);
    if ((count as number) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`nothing waited: ${like}`);
}
const ON = {
  acceptance: '%from pilot.improvement_drafts%for update%', library: '%from pilot.drill_library%for share%', athlete: '%from pilot.athletes%for update%',
  restrictions: '%from pilot.medical_restrictions%for share%', link: '%insert into pilot.improvement_issues%',
};
/** Runs `change` in a transaction left open, sends the request, and ends the transaction once the request waits for it. */
async function changedMeanwhile(waitsOn: string, change: (on: Db) => Promise<unknown>, run: () => Promise<Answer>): Promise<Answer> {
  const other = await connect();
  try {
    await other.query('begin');
    await change(other);
    const giving = run();
    await waiting(waitsOn);
    await other.query('commit');
    return await giving;
  } finally {
    await other.end();
  }
}
/** Sends the request while `change` is under way: it is told to try again at once, and writes nothing. */
async function tryAgainDuring(change: (on: Db) => Promise<unknown>, run: () => Promise<Answer>): Promise<void> {
  const other = await connect();
  try {
    await other.query('begin');
    await change(other);
    const from = Date.now();
    expect(await run()).toEqual(TRY_AGAIN);
    expect(Date.now() - from).toBeLessThan(1_800);
    await other.query('commit');
  } finally {
    await other.end();
  }
}
/** Stops the request just before the link is stored, runs `meanwhile`, and lets it end. */
async function heldBeforeItsLink(run: () => Promise<Answer>, meanwhile: () => Promise<unknown>): Promise<Answer> {
  const gate = await connect();
  try {
    await gate.query('begin');
    await gate.query('lock table pilot.improvement_issues in share mode');
    const giving = run();
    await waiting(ON.link);
    await meanwhile();
    await gate.query('commit');
    return await giving;
  } finally {
    await gate.end();
  }
}

const deletedLongAgo = (athlete: string, on: Db = db) => sql(
  `update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [GYM, athlete], on);
/** Runs the real purge. Its result line, or what it said when it ended without one. */
function purge(): Promise<Row> {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(SCRIPTS, 'pilot-cleanup-deleted-data.mjs')], {
      env: {
        ...process.env, AZURE_POSTGRES_CONNECTION_STRING: connectionString(DB_NAME), PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: DB_NAME, PPBF_POSTGRES_DISABLE_SSL: 'true', PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
        PPBF_RETENTION_BLOB_STUB_DIR: DATA_DIR, PPBF_RETENTION_APPLY: 'true',
      },
    }, (_error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').find((entry) => entry.trim().startsWith('{'));
      resolve(line ? JSON.parse(line) as Row : { ended: `${stdout}${stderr}` });
    });
  });
}
/** Every table of the schema with a row that holds this text anywhere. */
async function tablesNaming(text: string): Promise<string[]> {
  const tables = await sql(`select table_name from information_schema.tables where table_schema = 'pilot' and table_type = 'BASE TABLE' order by 1`);
  const found: string[] = [];
  for (const { table_name } of tables) {
    const [{ n }] = await sql(`select count(*)::int as n from pilot."${table_name}" t where to_jsonb(t)::text like '%' || $1 || '%'`, [text]);
    if ((n as number) > 0) found.push(table_name as string);
  }
  return found;
}
/**
 * Every table that names the athlete and can be reached from these values: from row to row, by any id or exact time two rows
 * share. The gym, the accounts, days and words are common to all rows, so they lead nowhere.
 */
async function leadsTo(athlete: string, from: string[]): Promise<string[]> {
  const tables = await sql(`select table_name from information_schema.tables where table_schema = 'pilot' and table_type = 'BASE TABLE' order by 1`);
  const rows: Array<{ table: string; row: string }> = [];
  for (const { table_name } of tables) {
    for (const { row } of await sql(`select to_jsonb(t)::text as row from pilot."${table_name}" t`)) rows.push({ table: table_name as string, row: row as string });
  }
  const links = (row: string) => row.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[\d:]+\.\d+/g) ?? [];
  const [seen, next, named] = [new Set(from), [...from], new Set<string>()];
  for (let value = next.pop(); value !== undefined; value = next.pop()) {
    for (const { table, row } of rows) {
      if (!row.includes(value)) continue;
      if (row.includes(athlete)) named.add(table);
      for (const link of links(row)) if (!seen.has(link)) { seen.add(link); next.push(link); }
    }
  }
  return [...named];
}

beforeAll(async () => {
  port = await new Promise((resolve, reject) => {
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
  const maker = await connect('postgres');
  await maker.query(`create database ${DB_NAME}`);
  await maker.end();
  db = await connect();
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
  for (const org of [GYM, OTHER_GYM]) {
    await addAthlete(ATHLETE, '1990-01-01', org);
    await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture key', $3, $4)`, [org, KEY, CODE, org === GYM ? COACH : OTHER_COACH]);
    // The same drill id in both gyms, and each gym's own row of it.
    await addDrill('jab', { org });
    await addGymDrill(org === GYM ? 'g-jab' : 'g-jab-b', 'jab', true, org);
  }
  await addMinor(CHILD);
  await sql('update pilot.accounts set athlete_id = $2 where account_id = $1', [accountOf('athlete'), CHILD]);
  await sql(`insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-is', $2, 'Fixture Parent')`, [GYM, accountOf('parent')]);
  await sql(`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-is', $2, 'parent')`, [GYM, CHILD]);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  drafts = await import('./improvementDrafts');
  outcomes = await import('./improvementOutcomes');
  progression = await import('./progression');
  issues = await import('./improvementIssue');
  templates = await import('./workoutTemplates');
  routes.issue = (await import('@/app/api/pilot/shadow/options/issue/route')).POST;
  routes.choices = (await import('@/app/api/pilot/shadow/options/route')).GET;
  const assignments = await import('@/app/api/pilot/progression/assignments/route');
  routes.assign = assignments.POST;
  routes.assignments = assignments.GET;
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

afterEach(() => jest.restoreAllMocks());


/** What this answers while that table is not there. */
async function whileAway<T>(table: string, work: () => Promise<T>): Promise<T> {
  await sql(`alter table pilot.${table} rename to ${table}_away`);
  return work().finally(() => sql(`alter table pilot.${table}_away rename to ${table}`));
}

// First: once it has seen the tables, the check does not look again.
test('while one of its tables is not there it says so', async () => {
  const of = { id: randomUUID(), draftId: '', rows: {} } as unknown as Accepted;
  for (const table of ['improvement_drafts', 'improvement_issues']) {
    for (const ask of [() => give(of), () => choicesFor(ATHLETE)]) {
      expect([table, await whileAway(table, ask)]).toEqual([table, { status: 503, cache: NO_STORE, body: { error: 'SHADOW is temporarily unavailable. Please try again later.' } }]);
    }
  }
});

describe('what is stored', () => {
  test('without a gap: one assignment of the gym\'s own drill at the accepted level, and the link; and no audit row', async () => {
    const athlete = await addAthlete('ath-is-card');
    const of = await accepted(athlete);
    const before = await stored();
    const answer = await give(of);
    expect(answer).toEqual(issued(of));
    const [work, ...more] = await workOf(athlete);
    expect(more).toEqual([]);
    expect(work).toEqual(expect.objectContaining({
      assignment_id: answer.body.assignmentId, drill_id: 'g-jab', demand_level: 'B', gap_id: null, assigned_by_account_id: COACH, status: 'assigned', rep_count: null, duration_minutes: null, due_date: null,
    }));
    expect(await linkOf(of)).toEqual([{
      organization_id: GYM, acceptance_id: of.id, athlete_id: athlete, assignment_id: work.assignment_id, workout_issue_id: null, issued_by_account_id: COACH, issued_at: expect.any(Date), limit_rows: of.rows, confirmations: [],
    }]);
    const after = await stored();
    expect(Object.keys(after).filter((table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]))).toEqual(['drill_assignments', 'improvement_issues']);
  });

  test('for a gap: the assignment is for that gap, which is then assigned', async () => {
    const athlete = await addAthlete('ath-is-gap');
    const gap = await addGap(athlete);
    const of = await accepted(athlete, { gap, option: drillAt('jab', 'A') });
    expect(await give(of)).toEqual(issued(of));
    expect(await workOf(athlete)).toEqual([expect.objectContaining({ gap_id: gap, drill_id: 'g-jab', demand_level: 'A' })]);
    expect(await sql('select status from pilot.progression_gaps where gap_id = $1', [gap])).toEqual([{ status: 'assigned' }]);
  });

  test.each([['the assignment', 'drill_assignments'], ['the link', 'improvement_issues']])('a fault in %s leaves nothing behind', async (_name, table) => {
    const athlete = await addAthlete(`ath-is-fault-${table}`);
    const of = await accepted(athlete, { gap: await addGap(athlete) });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await sql(`create or replace function pilot.fixture_fault() returns trigger language plpgsql as $f$ begin raise exception 'fixture fault'; end $f$`);
    await sql(`create trigger zz_fixture_fault before insert on pilot.${table} for each row execute function pilot.fixture_fault()`);
    try {
      expect(await nothingWritten(() => give(of))).toEqual({ status: 500, cache: NO_STORE, body: { error: 'Internal server error' } });
    } finally {
      await sql(`drop trigger zz_fixture_fault on pilot.${table}`);
    }
    expect(await give(of)).toEqual(issued(of));
  });

  test('another gym with the same athlete id and the same drill id is not touched', async () => {
    const [here, there] = [await accepted(ATHLETE), await accepted(ATHLETE, { by: 'coach of the other gym' })];
    expect(await nothingWritten(() => give(there))).toEqual(NOT_FOUND);
    expect(await nothingWritten(() => give(here, {}, 'coach of the other gym'))).toEqual(NOT_FOUND);
    expect(await give(here)).toEqual(issued(here));
    expect([(await workOf(ATHLETE)).map((row) => row.drill_id), await workOf(ATHLETE, OTHER_GYM)]).toEqual([['g-jab'], []]);
    expect(await give(there, {}, 'coach of the other gym')).toEqual(issued(there));
    expect((await workOf(ATHLETE, OTHER_GYM)).map((row) => row.drill_id)).toEqual(['g-jab-b']);
  });

  test('the athlete and the parent see the level, and nothing of the list, the acceptance or a limit', async () => {
    const of = await accepted(CHILD, { confirmations: FITS });
    expect(await give(of)).toEqual(issued(of));
    for (const person of ['athlete', 'parent'] as const) {
      const { status, body } = await call('assignments', person, undefined, `?athlete_id=${CHILD}`);
      const seen = JSON.stringify(body);
      expect([person, status, seen.includes('"demand_level":"B"')]).toEqual([person, 200, true]);
      for (const word of [of.id, of.draftId, ...Object.values(of.rows), 'limit', 'acceptance', 'draft', 'option']) expect([person, word, seen.includes(word)]).toEqual([person, word, false]);
    }
  });
});

describe('who may, and what is asked', () => {
  test('each person the routes refuse, and nobody: nothing is written', async () => {
    const of = await accepted(await addAthlete('ath-is-who'));
    expect((await nothingWritten(() => call('issue', null, ask(of)))).status).toBe(401);
    for (const person of ['athlete', 'parent', 'platform owner', 'board member', 'volunteer', 'staff member'] as const) {
      expect([person, (await nothingWritten(() => give(of, {}, person))).status]).toEqual([person, 403]);
    }
    for (const person of ['next coach', 'organization admin', 'admin'] as const) {
      const theirs = await accepted(await addAthlete(`ath-is-who-${person.replaceAll(' ', '-')}`));
      expect([person, (await give(theirs, {}, person)).status]).toEqual([person, 201]);
    }
  });

  test('one answer for what is not there, a list nobody answered, a closed one, and a deleted athlete\'s', async () => {
    const gone = await accepted(await addAthlete('ath-is-gone'));
    await sql('update pilot.athletes set active_flag = false, deleted_at = now() where athlete_id = $1', ['ath-is-gone']);
    const open = await accepted(await addAthlete('ath-is-open'));
    const asked = await drafts.askImprovementDraft(actorOf('coach'), { athleteId: 'ath-is-open', target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: 'ask-is-closed' });
    if (asked.kind !== 'listed') throw new Error('not listed');
    const closed = await outcomes.closeImprovementDraft(actorOf('coach'), { draftId: asked.draft.draftId, requestKey: 'close-is', closedAs: 'none' });
    for (const id of [randomUUID(), 'not-an-id', '', null, 7, gone.id, open.draftId, asked.draft.draftId, closed.outcomeId]) {
      expect([id, await nothingWritten(() => give(open, { acceptanceId: id }))]).toEqual([id, NOT_FOUND]);
    }
    // And it is asked before the acceptance is waited for: "try again" would say that there is one.
    const other = await connect();
    try {
      await other.query('begin');
      await other.query('select 1 from pilot.improvement_drafts where row_id = $1::uuid for update', [gone.id]);
      expect(await give(gone)).toEqual(NOT_FOUND);
    } finally {
      await other.end();
    }
  });

  test('a request that is not one is refused before anything is read', async () => {
    const of = await accepted(await addAthlete('ath-is-shape'));
    for (const body of ['', 'null', '[]', '"x"', '{"made_by_account_id":']) expect((await nothingWritten(() => call('issue', 'coach', body))).status).toBe(400);
    expect((await nothingWritten(() => give(of, { made_by_account_id: undefined }))).status).toBe(400);
    expect(await nothingWritten(() => give(of, { made_by_account_id: accountOf('next coach') }))).toEqual(refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT'));
    for (const field of ['athleteId', 'organizationId', 'drillId', 'demandLevel', 'repCount', 'dueDate', 'requestKey', 'note']) {
      expect([field, await nothingWritten(() => give(of, { [field]: 'x' }))]).toEqual([field, refused(400, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD')]);
    }
    const four = Object.fromEntries(Object.entries(of.rows).filter(([name]) => name !== 'supervision'));
    for (const limitRows of [undefined, null, {}, four, { ...of.rows, other: 'not_set' }, { ...of.rows, supervision: 3 }]) {
      expect(await nothingWritten(() => give(of, { limitRows }))).toEqual(refused(400, 'IMPROVEMENT_OPTION_LIMITS_INVALID'));
    }
    for (const shownAsPassed of [undefined, null, 'supervision', {}, ['other'], [null]]) {
      expect([shownAsPassed, await nothingWritten(() => give(of, { shownAsPassed }))]).toEqual([shownAsPassed, refused(400, 'IMPROVEMENT_ISSUE_SHOWN_AS_PASSED_INVALID')]);
    }
    for (const confirmations of [undefined, null, {}, [null], [{ limit: 'supervision' }], [{ limit: 'supervision', answer: 'yes' }], [{ limit: 'highest_allowed_stage', answer: 'fits' }],
      [{ limit: 'weight_cut_max_percent_body_weight', answer: 'fits' }], [{ limit: 'other', answer: 'confirmed' }], [{ limit: 'supervision', answer: 'fits', note: 'x' }],
      [{ limit: 'supervision', answer: 'fits' }, { limit: 'supervision', answer: 'does_not_fit' }]]) {
      expect([confirmations, await nothingWritten(() => give(of, { confirmations }))]).toEqual([confirmations, refused(400, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID')]);
    }
  });
});

describe('once', () => {
  const repeat = (of: Accepted, first: Answer, status = 'assigned') => ({ ...issued(of, { created: false, assignmentId: first.body.assignmentId, status, app_notes: null }), status: 200 });

  test('the same again, from anyone who may, is the work it has: whatever changed since, nothing is written', async () => {
    const athlete = await addAthlete('ath-is-once');
    await addDrill('once');
    await addGymDrill('g-once', 'once');
    const of = await accepted(athlete, { option: drillAt('once') });
    const first = await give(of);
    expect(first).toEqual(issued(of));
    expect(await nothingWritten(() => give(of))).toEqual(repeat(of, first));
    await setCap(athlete, 'none', null);
    await sql(`update pilot.drills set active = false where drill_id = 'g-once'`);
    await addDrill('once', { version: 2 });
    expect(await nothingWritten(() => give(of, {}, 'next coach'))).toEqual(repeat(of, first));
    for (const status of ['in_progress', 'completed', 'incomplete']) {
      await sql('update pilot.drill_assignments set status = $2 where assignment_id = $1', [first.body.assignmentId, status]);
      expect(await nothingWritten(() => give(of))).toEqual(repeat(of, first, status));
    }
  });

  test('work that was cancelled: it says so, and that a new list is needed', async () => {
    const of = await accepted(await addAthlete('ath-is-cancelled'));
    const { body: { assignmentId } } = await give(of);
    await sql(`update pilot.drill_assignments set status = 'cancelled' where assignment_id = $1`, [assignmentId]);
    expect(await nothingWritten(() => give(of))).toEqual({ status: 409, cache: NO_STORE, body: {
      error: 'This work was given out and then cancelled. Nothing was given out now. To give work out again, ask for a new list.',
      code: 'IMPROVEMENT_ISSUE_WORK_CANCELLED', acceptanceId: of.id, assignmentId, status: 'cancelled',
    } });
  });

  test('five at once from two people: one piece of work, and every answer names it', async () => {
    const athlete = await addAthlete('ath-is-five');
    const of = await accepted(athlete);
    const answers = await Promise.all((['coach', 'next coach', 'coach', 'next coach', 'coach'] as const).map((person) => give(of, {}, person)));
    const [work, ...more] = await workOf(athlete);
    expect([more, (await linkOf(of)).length]).toEqual([[], 1]);
    expect(answers.map(({ body }) => body.assignmentId)).toEqual(Array(5).fill(work.assignment_id));
    expect(answers.filter(({ body }) => body.created)).toHaveLength(1);
  });

  test('a second request waits for the first, and a first that failed leaves it free', async () => {
    const athlete = await addAthlete('ath-is-second');
    const of = await accepted(athlete);
    let second: Promise<Answer> = Promise.reject(new Error('never sent'));
    second.catch(() => {});
    const first = await heldBeforeItsLink(() => give(of), async () => {
      second = give(of, {}, 'next coach');
      await waiting(ON.acceptance);
      // The database ends the first one before it is stored.
      await sql(`select pg_cancel_backend(pid) from pg_stat_activity where datname = $1 and query like '%insert into pilot.improvement_issues%' and wait_event_type = 'Lock'`, [DB_NAME]);
      jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    expect(first.status).toBe(500);
    expect(await second).toEqual(issued(of));
    expect(await workOf(athlete)).toHaveLength(1);
  });
});

describe('the drill, as it is now', () => {
  const library = { REPLACED: 'This drill has been changed or withdrawn since it was accepted. Nothing was given out. Ask for a new list.' };
  async function ofDrill(lineage: string, over: { gym?: boolean; drill?: Parameters<typeof addDrill>[1]; level?: 'A' | 'B' | 'C' } = {}): Promise<Accepted> {
    await addDrill(lineage, over.drill);
    if (over.gym !== false) await addGymDrill(`g-${lineage}`, lineage);
    return accepted(await addAthlete(`ath-is-${lineage}`), { option: drillAt(lineage, over.level) });
  }

  test.each<[string, string, () => Promise<unknown>]>([
    ['a newer version', 'now-newer', () => addDrill('now-newer', { version: 2 })],
    ['a withdrawal', 'now-withdrawn', () => sql(`update pilot.drill_library set active = false where drill_id = 'now-withdrawn'`)],
  ])('%s since it was accepted: refused, with a new list as the way on', async (_name, lineage, change) => {
    const of = await ofDrill(lineage);
    await change();
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', library.REPLACED));
  });

  test('one the gym does not run: the words send the coach to adopt it, nothing is adopted here, and then the same acceptance gives it out', async () => {
    const of = await ofDrill('now-none', { gym: false });
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS',
      "This drill is not in the gym's own drills yet. To give it out, adopt it in the Drill Library first, with Promote. Nothing was given out."));
    await addGymDrill('g-now-none', 'now-none');
    expect(await giveAsListed(of)).toEqual(issued(of));
  });

  test('one the gym has retired: to bring it back first', async () => {
    const of = await ofDrill('now-retired');
    await sql(`update pilot.drills set active = false where drill_id = 'g-now-retired'`);
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS',
      'The gym has retired this drill. To give it out, bring it back in the Drill Library first, with Restore, and then press Update to newer version if that is there. Nothing was given out.'));
  });

  test('a gym that still runs the version before: to adopt this one first', async () => {
    await addDrill('now-behind');
    await addGymDrill('g-now-behind', 'now-behind');
    await addDrill('now-behind', { version: 2 });
    const athlete = await addAthlete('ath-is-now-behind');
    const earlier = { option: drillAt('now-behind'), listedFromEarlierWork: { currentVersion: 2 } };
    const [newer, older, oldToo] = [await accepted(athlete, { option: drillAt('now-behind', 'B', 2) }), await accepted(athlete, earlier), await accepted(athlete, earlier)];
    expect(await nothingWritten(() => giveAsListed(newer))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS',
      'The gym runs an older version of this drill. To give this one out, press Update to newer version on it in the Drill Library first. Nothing was given out.'));
    // The version the gym runs, which the list showed beside it, goes out as that version.
    expect(await giveAsListed(older)).toEqual(issued(older));
    expect((await workOf(athlete)).map((row) => row.drill_id)).toEqual(['g-now-behind']);
    // Once the gym has moved on, that one cannot be adopted again.
    await sql(`update pilot.drills set active = false where drill_id = 'g-now-behind'`);
    await addGymDrill('g-now-behind-v2', 'now-behind-v2');
    expect(await nothingWritten(() => giveAsListed(oldToo))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', 'The gym does not run this version of the drill any more. Nothing was given out. Ask for a new list.'));
    expect(await giveAsListed(newer)).toEqual(issued(newer));
  });

  test('a hidden drill is said as hidden; one the gym runs is given out, as from the gym\'s own drills today', async () => {
    await addDrill(HIDDEN_DRILL);
    await addGymDrill('g-hidden', HIDDEN_DRILL);
    const athlete = await addAthlete('ath-is-hidden');
    const of = await accepted(athlete, { option: drillAt(HIDDEN_DRILL), listedFromEarlierWork: { currentVersion: null } });
    await sql(`update pilot.drills set active = false where drill_id = 'g-hidden'`);
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_DRILL_HIDDEN', 'This drill is hidden in the app for now. Nothing was given out. Ask for a new list.'));
    await sql(`update pilot.drills set active = true where drill_id = 'g-hidden'`);
    expect(await giveAsListed(of)).toEqual(issued(of));
    expect((await workOf(athlete)).map((row) => row.drill_id)).toEqual(['g-hidden']);
  });

  test('a drill hidden since it was accepted: given out while the gym runs it, and not once the library has a newer version', async () => {
    const hiddenLater = Object.keys(PARKED_DRILL_LINEAGES)[1];
    await addDrill(hiddenLater);
    await addGymDrill('g-hidden-later', hiddenLater);
    const listedFromEarlierWork = { currentVersion: null };
    const one = await accepted(await addAthlete('ath-is-hidden-1'), { option: drillAt(hiddenLater), listedFromEarlierWork });
    const two = await accepted(await addAthlete('ath-is-hidden-2'), { option: drillAt(hiddenLater), listedFromEarlierWork });
    // As a list made before it was hidden holds it: with its version in use. Which drills are hidden is in the code, so the lists are changed here.
    await sql('set session_replication_role = replica');
    await sql(`update pilot.improvement_drafts set list = jsonb_set(list, array['options', (jsonb_array_length(list->'options') - 1)::text, 'currentVersion'], '1') where row_id = any($1::uuid[])`, [[one.draftId, two.draftId]]);
    await sql('set session_replication_role = origin');
    expect(await giveAsListed(one)).toEqual(issued(one));
    await addDrill(hiddenLater, { version: 2 });
    expect(await nothingWritten(() => giveAsListed(two))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', 'This drill has been changed or withdrawn since it was accepted. Nothing was given out. Ask for a new list.'));
  });

  test('a level that is not there any more, and a drill with no cue', async () => {
    const level = await ofDrill('now-level', { level: 'C' });
    await sql(`delete from pilot.drill_scale_levels where drill_id = 'now-level' and scale_level = 'C'`);
    expect(await nothingWritten(() => giveAsListed(level))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_LEVEL_GONE', 'This drill no longer has the level that was accepted. Nothing was given out. Ask for a new list.'));
    const cue = await ofDrill('now-cue');
    await sql(`update pilot.drills set cues = '{}' where drill_id = 'g-now-cue'`);
    expect(await nothingWritten(() => giveAsListed(cue))).toEqual(refused(409, 'DRILL_CUE_REQUIRED', expect.stringMatching(/cue.* Nothing was given out\.$/)));
  });

});

describe('a workout', () => {
  const workoutAt = (lineage: string, version = 1) => ({ kind: 'workout' as const, lineage, version, demandLevel: null });
  const workoutIssued = (of: Accepted, steps: number, over: Body = {}) => ({ status: 201, cache: NO_STORE, body: {
    ok: true, created: true, acceptanceId: of.id, workoutIssueId: expect.any(String), steps, status: 'given_out', adopted_drills: [], updated_drills: [], untested_drills: [], ...over } });
  /** A workout of its own, whose first step brings it on the list, accepted for an athlete of its own. */
  async function ofWorkout(name: string, steps: Parameters<typeof addWorkout>[1], over: Parameters<typeof accepted>[1] = {}): Promise<{ of: Accepted; athlete: string }> {
    await addWorkout(`t-${name}`, steps);
    const athlete = await addAthlete(`ath-is-t-${name}`);
    return { athlete, of: await accepted(athlete, { option: workoutAt(`t-${name}`), ...over }) };
  }

  test('each step at its level, in one issued workout, and the link to it; what today\'s button writes, and nothing that names the acceptance', async () => {
    await addDrill('w-two');
    await addGymDrill('g-w-two', 'w-two');
    const { of, athlete } = await ofWorkout('plain', [['jab', 'A'], ['w-two', 'B', 'light_technical']]);
    const before = await stored();
    const answer = await give(of);
    expect(answer).toEqual(workoutIssued(of, 2));
    const issue = answer.body.workoutIssueId;
    expect(await linkOf(of)).toEqual([expect.objectContaining({ acceptance_id: of.id, athlete_id: athlete, assignment_id: null, workout_issue_id: issue, issued_by_account_id: COACH, limit_rows: of.rows, confirmations: [] })]);
    expect(await sql('select template_id, athlete_id, request_key from pilot.workout_issues where issue_id = $1::uuid', [issue])).toEqual([{ template_id: 't-plain', athlete_id: athlete, request_key: null }]);
    expect(await sql(`select w.drill_id, s.scale_level, s.contact_level, w.demand_level, w.gap_id from pilot.workout_issue_steps s join pilot.drill_assignments w on w.assignment_id = s.assignment_id
      where s.issue_id = $1::uuid order by s.ordinal`, [issue])).toEqual([
      { drill_id: 'g-jab', scale_level: 'A', contact_level: 'none', demand_level: null, gap_id: null }, { drill_id: 'g-w-two', scale_level: 'B', contact_level: 'light_technical', demand_level: null, gap_id: null }]);
    const after = await stored();
    const changed = Object.keys(after).filter((table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]));
    expect(changed).toEqual(['drill_assignments', 'improvement_issues', 'audit_events', 'workout_issues']);
    const audited = (after.audit_events as string[]).filter((row) => !(before.audit_events as string[]).includes(row));
    expect([audited.length, audited.filter((row) => row.includes(of.id) || row.includes(of.draftId))]).toEqual([1, []]);
  });

  test("today's own audit rows name the person and the role they hold here", async () => {
    const { of } = await ofWorkout('roles', await toBringIn('wr'), { by: 'organization admin' });
    const before = (await sql('select coalesce(max(audit_id), 0)::text as at from pilot.audit_events'))[0].at;
    // The session says coach, the seat says organization admin: it is the seat's.
    const request = { acceptanceId: of.id, limitRows: of.rows, confirmations: [], shownAsPassed: [] };
    expect(await issues.issueImprovementOption({ ...actorOf('organization admin'), role: 'coach' }, request)).toEqual(expect.objectContaining({ kind: 'issued', created: true }));
    // The drill brought in, the one brought up, and the workout.
    expect(await sql('select distinct entity_type, actor_account_id, actor_role from pilot.audit_events where audit_id > $1::bigint order by 1', [before]))
      .toEqual(['drill', 'workout_template_issue'].map((entity_type) => ({ entity_type, actor_account_id: accountOf('organization admin'), actor_role: 'organization_admin' })));
  });

  /** A drill today's button can adopt: with a cue and a stop rule. */
  async function addReady(lineage: string, version = 1): Promise<string> {
    const id = await addDrill(lineage, { version, cue: 'Hands home' });
    await sql(`insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind) values ($1, $2, $3, 1, 'Stop if dizzy.', 'drill_specific', 'safety')`, [GYM, `stp-${id}`, id]);
    return id;
  }
  /** A new drill, and one the gym runs at the version before: the steps of a workout that brings in both. */
  async function toBringIn(name: string): Promise<Parameters<typeof addWorkout>[1]> {
    await addReady(`${name}-new`);
    await addReady(`${name}-behind`);
    await addGymDrill(`g-${name}-behind`, `${name}-behind`);
    await addReady(`${name}-behind`, 2);
    return [['jab', 'A'], [`${name}-new`, 'B'], [`${name}-behind-v2`, 'B']];
  }

  test('past a limit the list showed: not asked again', async () => {
    await addWorkout('t-past', [['jab', 'B', 'conditioned']]);
    const athlete = await addAthlete('ath-is-t-past');
    await setCap(athlete, 'light_technical', null);
    const of = await accepted(athlete, { option: workoutAt('t-past') });
    expect(await giveAsListed(of)).toEqual(workoutIssued(of, 1));
  });

  test('a drill the gym has not adopted, and one it runs at the version before, are brought in as today\'s button does, and the answer names them', async () => {
    const { of, athlete } = await ofWorkout('brings', await toBringIn('w'));
    expect(await giveAsListed(of)).toEqual(workoutIssued(of, 3, { adopted_drills: [{ name: 'w-new' }], updated_drills: [{ name: 'w-behind' }] }));
    expect(await sql(`select l.drill_id, count(*)::int as n from pilot.drill_assignments w join pilot.drills d on d.organization_id = w.organization_id and d.drill_id = w.drill_id
      join pilot.drill_library l on l.organization_id = d.organization_id and l.drill_id = d.reference_drill_id where w.athlete_id = $1 group by 1 order by 1`, [athlete]))
      .toEqual([{ drill_id: 'jab', n: 1 }, { drill_id: 'w-behind-v2', n: 1 }, { drill_id: 'w-new', n: 1 }]);
    expect(await nothingWritten(() => give(of))).toEqual(expect.objectContaining({ status: 200, body: expect.objectContaining({ created: false, steps: 3, status: 'given_out', app_notes: null }) }));
  });

  // OD-2026-10-11-005, ruling 1: it is given out, and the coach is told.
  test('a drill nobody here has floor-tested is given out, and the answer names it as today\'s does', async () => {
    await addReady('w-untested');
    await sql(`update pilot.drill_library set field_provenance = 'COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION' where drill_id = 'w-untested'`);
    const { of } = await ofWorkout('untested', [['jab', 'A'], ['w-untested', 'B']]);
    await sql(`update pilot.drill_library set name = 'A name of its own' where drill_id = 'w-untested'`);
    const named = [{ name: 'A name of its own' }];
    expect(await giveAsListed(of)).toEqual(workoutIssued(of, 2, { adopted_drills: named, untested_drills: named }));
  });

  test('one that today\'s button refuses: each drill and why, and nothing is brought in', async () => {
    await addReady('w-fine');
    await addDrill('w-unready');
    const { of } = await ofWorkout('unready', [['jab', 'A'], ['w-fine', 'B'], ['w-unready', 'B']]);
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_WORKOUT_REFUSED',
      expect.stringMatching(/^This workout cannot be given out as it stands\. w-unready: It has no stop rules\. .* Nothing was given out\.$/)));
  });

  test('a fault in the link takes back the work and the drills it brought in', async () => {
    const { of } = await ofWorkout('fault', await toBringIn('wf'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await sql(`create or replace function pilot.fixture_fault() returns trigger language plpgsql as $f$ begin raise exception 'fixture fault'; end $f$`);
    await sql(`create trigger zz_fixture_fault before insert on pilot.improvement_issues for each row execute function pilot.fixture_fault()`);
    try {
      expect((await nothingWritten(() => give(of))).status).toBe(500);
    } finally {
      await sql('drop trigger zz_fixture_fault on pilot.improvement_issues');
    }
  });

  const REPLACED = 'This workout, one of its drills, or the way the gym runs one of them has changed since it was accepted. Nothing was given out. Ask for a new list.';
  test.each<[string, string, () => Promise<unknown>]>([
    ['a newer version of it', 'new-version', () => addWorkout('t-new-version', [['jab', 'A']], 2)],
    ['its withdrawal', 'withdrawn', () => sql(`update pilot.workout_templates set active = false where template_id = 't-withdrawn'`)],
    ['a newer version of a drill in it, ready to use', 'new-step', () => addReady('s-new-step', 2)],
    ['the gym retiring the older version it ran of a drill in it', 'fell-back', () => sql(`update pilot.drills set active = false where drill_id = 'g-s-fell-back'`)],
  ])('%s since it was accepted: refused, with a new list as the way on', async (_name, name, change) => {
    await addDrill(`s-${name}`);
    await addGymDrill(`g-s-${name}`, `s-${name}`);
    // Its newer version is not ready to use, so the list has the one the gym runs.
    if (name === 'fell-back') await addDrill(`s-${name}`, { version: 2 });
    const { of } = await ofWorkout(name, [['jab', 'A'], [`s-${name}`, 'B']]);
    await change();
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', REPLACED));
  });

  test('an older version, which the list had from earlier work: only the one in use is given out', async () => {
    await addWorkout('t-older', [['jab', 'A']]);
    await addWorkout('t-older', [['jab', 'B']], 2);
    const of = await accepted(await addAthlete('ath-is-t-older'), { option: workoutAt('t-older'), listedFromEarlierWork: { currentVersion: 2 } });
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', 'This is an older version of the workout, and only the one in use can be given out. Nothing was given out. Ask for a new list.'));
  });

  test.each<[string, string, Parameters<typeof addDrill>[1], 'A' | 'B' | 'C', string]>([
    ['a step\'s level', 'r-level', { contact: 'light_technical' }, 'C', 'none'], ['a step\'s drill', 'r-drill', { contact: 'controlled_sparring' }, 'A', 'none'],
    ['a step\'s own contact', 'r-step', { contact: 'light_technical' }, 'B', 'controlled_sparring'],
  ])('%s spars: a restricted athlete is refused before anything is asked, and anyone else gets it with the app notes', async (_name, name, drill, level, own) => {
    await addDrill(name, drill);
    await addGymDrill(`g-${name}`, name);
    const { of, athlete } = await ofWorkout(name, [['jab', 'A'], [name, level, own]]);
    await restrict(athlete);
    await setCap(athlete, 'none', null);
    expect(await nothingWritten(() => give(of))).toEqual(expect.objectContaining({ status: 403, body: expect.objectContaining({ code: 'MEDICAL_RESTRICTION' }) }));
    const another = await addAthlete(`ath-is-t-${name}-other`);
    const other = await accepted(another, { option: workoutAt(`t-${name}`) });
    const answer = await give(other);
    expect(answer).toEqual(workoutIssued(other, 2, { app_notes: { notes: expect.arrayContaining([expect.objectContaining({ key: 'no_current_physical' })]), unchecked: expect.any(Array) } }));
    // Each note is kept as shown with this workout.
    expect(await sql('select distinct source_kind, source_id from pilot.app_note_events where athlete_id = $1', [another])).toEqual([{ source_kind: 'workout_issue', source_id: answer.body.workoutIssueId }]);
  });

  test('below sparring a restricted athlete gets it, with the restriction said and no app notes; and a changed limit is asked for first', async () => {
    const { of, athlete } = await ofWorkout('below', [['jab', 'B']]);
    await restrict(athlete);
    const cap = await setCap(athlete, 'none', null);
    const asked = await nothingWritten(() => give(of));
    expect(asked).toEqual(toConfirm({ changed: ['highest_allowed_stage'], pastLimits: [expect.objectContaining({ limit: 'highest_allowed_stage' })] }));
    const sure = { limitRows: asked.body.limitRows, confirmations: [{ limit: 'highest_allowed_stage', answer: 'confirmed' }], shownAsPassed: ['highest_allowed_stage'] };
    expect(await give(of, sure)).toEqual(workoutIssued(of, 1, { medical_restriction_note: expect.any(Object) }));
    expect(await linkOf(of)).toEqual([expect.objectContaining({ limit_rows: expect.objectContaining({ highest_allowed_stage: cap }), confirmations: sure.confirmations })]);
  });

  test('a repeat is the same workout; with one step cancelled it is still given out, and with each it was cancelled', async () => {
    const { of, athlete } = await ofWorkout('again', [['jab', 'A'], ['jab', 'B']]);
    const { body: { workoutIssueId } } = await give(of);
    const again = (status: string) => ({ acceptanceId: of.id, workoutIssueId, steps: 2, status });
    const [one] = await workOf(athlete);
    await sql(`update pilot.drill_assignments set status = 'cancelled' where assignment_id = $1`, [one.assignment_id]);
    expect(await nothingWritten(() => give(of))).toEqual({ status: 200, cache: NO_STORE, body: { ok: true, created: false, ...again('given_out'), app_notes: null } });
    await sql(`update pilot.drill_assignments set status = 'cancelled' where athlete_id = $1`, [athlete]);
    expect(await nothingWritten(() => give(of))).toEqual({ status: 409, cache: NO_STORE, body: {
      error: 'This work was given out and then cancelled. Nothing was given out now. To give work out again, ask for a new list.', code: 'IMPROVEMENT_ISSUE_WORK_CANCELLED', ...again('cancelled') } });
  });

  test('pressed five times at once: one workout, and each press is told of it', async () => {
    const { of, athlete } = await ofWorkout('five', await toBringIn('w5'));
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => give(of)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(answers.map((answer) => answer.body.workoutIssueId)).size).toBe(1);
    expect([(await workOf(athlete)).length, (await sql('select 1 from pilot.workout_issues where athlete_id = $1', [athlete])).length]).toEqual([3, 1]);
  });

  test('the workout being edited meanwhile is waited for, and seen', async () => {
    const { of } = await ofWorkout('edited', [['jab', 'A']]);
    expect(await changedMeanwhile('%from pilot.workout_templates%for share%', (on) => addWorkout('t-edited', [['jab', 'B']], 2, on), () => give(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED', REPLACED));
  });

  test('a drill another coach brings up meanwhile: try again, and then it is given out as it stands', async () => {
    const { of } = await ofWorkout('moved', await toBringIn('wm'));
    expect(await changedMeanwhile(ON.library, async (on) => {
      await sql(`select 1 from pilot.drill_library where lineage_id = 'wm-behind' for update`, [], on);
      await sql(`update pilot.drills set reference_drill_id = 'wm-behind-v2' where drill_id = 'g-wm-behind'`, [], on);
    }, () => give(of))).toEqual(TRY_AGAIN);
    expect(await give(of)).toEqual(workoutIssued(of, 3, { adopted_drills: [{ name: 'wm-new' }] }));
  });

  test('a drill it only gives out, being retired by another coach meanwhile: try again at once, and then the answer says so', async () => {
    await addDrill('w-going');
    await addGymDrill('g-w-going', 'w-going');
    const { of } = await ofWorkout('going', [['jab', 'A'], ['w-going', 'B']]);
    await tryAgainDuring((on) => on.query(`update pilot.drills set active = false where drill_id = 'g-w-going'`), () => nothingWritten(() => give(of)));
    expect(await nothingWritten(() => give(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_WORKOUT_REFUSED', expect.stringContaining('w-going: This gym adopted this drill and then retired it.')));
  });

  // The library's newest is not ready, so a step that names the first version is given out on the one the gym runs, at other levels.
  test('a drill whose own version at the gym is past the one the workout names: refused, never given out past a limit nobody was told of', async () => {
    await addReady('w-past-it');
    await addGymDrill('g-w-past-it', 'w-past-it');
    await addWorkout('t-past-it', [['jab', 'A'], ['w-past-it', 'B']]);
    const second = await addReady('w-past-it', 2);
    await sql(`update pilot.drill_library set contact_level = 'controlled_sparring' where drill_id = $1`, [second]);
    const { updateDrillToReferenceVersion } = await import('./drillVersioning');
    await updateDrillToReferenceVersion({ organizationId: GYM, drillId: 'g-w-past-it', referenceDrillId: second, actorAccountId: COACH, actorRole: 'coach',
      content: { name: 'w-past-it', category: 'technical', focus: 'focus', cues: ['Hands home'], difficulty: 'intermediate' } });
    await addDrill('w-past-it', { version: 3 });
    const athlete = await addAthlete('ath-is-past-it');
    await setCap(athlete, 'conditioned', null);
    const of = await accepted(athlete, { option: workoutAt('t-past-it') });
    expect(await nothingWritten(() => giveAsListed(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_GYM_RUNS_NEWER', expect.stringMatching(/^The gym runs a newer version .* Nothing was given out\.$/)));
  });

  // Design section 6: that counts for the limits, where the coach decides, and never for the medical refusal.
  test('a step whose level nobody has picked, on a drill that could be given at a sparring level: given out to a restricted athlete, and with no app notes, as today\'s button does', async () => {
    await addDrill('w-unpicked');
    await addGymDrill('g-w-unpicked', 'w-unpicked');
    await addWorkout('t-unpicked', [['jab', 'A'], ['w-unpicked', null]]);
    const [free, restricted, capped] = [await addAthlete('ath-is-up-1'), await addAthlete('ath-is-up-2'), await addAthlete('ath-is-up-3')];
    const of = await accepted(free, { option: workoutAt('t-unpicked') });
    expect(await give(of)).toEqual(workoutIssued(of, 2));
    const held = await accepted(restricted, { option: workoutAt('t-unpicked') });
    await restrict(restricted);
    expect(await give(held)).toEqual(workoutIssued(held, 2, { medical_restriction_note: expect.objectContaining({ on_file: true }) }));
    const over = await accepted(capped, { option: workoutAt('t-unpicked') });
    await setCap(capped, 'conditioned', null);
    expect(await nothingWritten(() => give(over))).toEqual(toConfirm({ changed: ['highest_allowed_stage'], pastLimits: [expect.objectContaining({ limit: 'highest_allowed_stage' })] }));
  });

  test('two workouts that bring up the same drill at the same moment: the second is told to try again, and finds it done', async () => {
    const steps = await toBringIn('wt');
    const [first, second] = [await ofWorkout('up-one', steps), await ofWorkout('up-two', steps)];
    let other: Answer | undefined;
    expect(await heldBeforeItsLink(() => give(first.of), async () => { other = await give(second.of); })).toEqual(workoutIssued(first.of, 3, { adopted_drills: [{ name: 'wt-new' }], updated_drills: [{ name: 'wt-behind' }] }));
    expect(other).toEqual(TRY_AGAIN);
    expect(await give(second.of)).toEqual(workoutIssued(second.of, 3));
  });

  test('a drill it brings up is taken for itself: while anyone holds it, even to read it, it is try again at once', async () => {
    const { of } = await ofWorkout('held', await toBringIn('wh'));
    const other = await connect();
    try {
      await other.query('begin');
      await other.query(`select 1 from pilot.drills where drill_id = 'g-wh-behind' for share`);
      const from = Date.now();
      expect(await nothingWritten(() => give(of))).toEqual(TRY_AGAIN);
      expect(Date.now() - from).toBeLessThan(1_800);
      // One it only gives out may be read by others meanwhile.
      await other.query('rollback');
      await other.query('begin');
      await other.query(`select 1 from pilot.drills where drill_id = 'g-jab' for share`);
      expect(await give(of)).toEqual(workoutIssued(of, 3, { adopted_drills: [{ name: 'wh-new' }], updated_drills: [{ name: 'wh-behind' }] }));
    } finally {
      await other.end();
    }
  });

  test('asked for a gap, it leaves the gap as it was, as today\'s button does; and the athlete and the parent are told nothing of the list', async () => {
    await addWorkout('t-child', [['jab', 'B']]);
    const gap = await addGap(CHILD);
    const of = await accepted(CHILD, { option: workoutAt('t-child'), confirmations: FITS, gap });
    expect(await give(of)).toEqual(workoutIssued(of, 1));
    expect(await sql('select status from pilot.progression_gaps where gap_id = $1', [gap])).toEqual([{ status: 'identified' }]);
    for (const person of ['athlete', 'parent'] as const) {
      const { status, body } = await call('assignments', person, undefined, `?athlete_id=${CHILD}`);
      const seen = JSON.stringify(body);
      expect([person, status, seen.includes('t-child')]).toEqual([person, 200, true]);
      for (const word of [of.id, of.draftId, ...Object.values(of.rows), 'acceptance', 'draft', 'option']) expect([person, word, seen.includes(word)]).toEqual([person, word, false]);
    }
  });
});

describe('a medical restriction, and the notes', () => {
  test.each<[string, string, Parameters<typeof addDrill>[1], 'A' | 'B' | 'C']>([
    ['the level spars, the drill does not', 'med-level', { contact: 'none' }, 'C'], ['the drill spars, the level does not', 'med-drill', { contact: 'controlled_sparring' }, 'A'],
  ])('%s: a restricted athlete is refused before anything is asked, and anyone else is not', async (_name, lineage, drill, level) => {
    await addDrill(lineage, drill);
    await addGymDrill(`g-${lineage}`, lineage);
    const athlete = await addAthlete(`ath-is-${lineage}`);
    const of = await accepted(athlete, { option: drillAt(lineage, level) });
    await restrict(athlete);
    await setCap(athlete, 'none', null);
    const answer = await nothingWritten(() => give(of));
    expect([answer.status, answer.body.code]).toEqual([403, 'MEDICAL_RESTRICTION']);
    const other = await accepted(await addAthlete(`ath-is-${lineage}-other`), { option: drillAt(lineage, level) });
    // At a sparring level of either, the athlete's app notes come with it.
    expect(await give(other)).toEqual(issued(other, { app_notes: { notes: expect.arrayContaining([expect.objectContaining({ key: 'no_current_physical' })]), unchecked: expect.any(Array) } }));
  });

  test('below sparring: given out, with the restriction and the hold said, again on a repeat; and no app notes', async () => {
    const athlete = await addAthlete('ath-is-notes');
    await restrict(athlete);
    await sql(`insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role, status)
               values ($1, $2, $3, 'contact_only', 'medical', 'Made-up reason.', $4, 'coach', 'active')`, [GYM, randomUUID(), athlete, COACH]);
    const of = await accepted(athlete);
    const notes = { medical_restriction_note: expect.objectContaining({ on_file: true, message: expect.any(String) }), hold_warning: expect.objectContaining({ scope: 'contact_only' }) };
    const first = await give(of);
    expect(first).toEqual(issued(of, notes));
    expect(await give(of)).toEqual({ ...issued(of, { ...notes, created: false, assignmentId: first.body.assignmentId, app_notes: null }), status: 200 });
  });
});

describe('the limits, as they are now', () => {
  const STAGE = 'highest_allowed_stage'; const DAYS = 'max_hard_open_sessions_per_7_days'; const HEAT = 'heat_exposure_minutes_per_session'; const CUT = 'weight_cut_max_percent_body_weight';
  const say = (limit: string, answer = 'confirmed') => ({ limit, answer });
  const confirmed = async (of: Accepted) => (await linkOf(of)).map(({ limit_rows, confirmations }) => ({ limit_rows, confirmations }));

  test('a minor with nothing changed is not asked again about heat and supervision', async () => {
    const athlete = 'ath-is-minor';
    await addMinor(athlete);
    const of = await accepted(athlete, { confirmations: FITS });
    expect(await give(of)).toEqual(issued(of));
    expect(await confirmed(of)).toEqual([{ limit_rows: of.rows, confirmations: [] }]);
  });

  test('a minor\'s heat limit changed: the coach says whether it fits; having seen it is not enough, and an answer about the old one does not count', async () => {
    const athlete = 'ath-is-heat';
    await addMinor(athlete);
    const of = await accepted(athlete, { confirmations: FITS });
    const heat = await setHeat(athlete, 10);
    const now = { ...of.rows, [HEAT]: heat };
    const asks = toConfirm({ limitRows: now, changed: [HEAT], toAnswer: [HEAT] });
    expect(await nothingWritten(() => give(of))).toEqual(asks);
    expect(await nothingWritten(() => give(of, { confirmations: [say(HEAT, 'fits')] }))).toEqual(asks);
    expect(await nothingWritten(() => give(of, { limitRows: now, confirmations: [say(HEAT)] }))).toEqual(toConfirm({ limitRows: now, toAnswer: [HEAT] }));
    // Supervision has not changed: what was said when it was accepted stands, and saying it again is kept.
    expect(await give(of, { limitRows: now, confirmations: [say(HEAT, 'does_not_fit'), say('supervision', 'fits')] })).toEqual(issued(of));
    expect(await confirmed(of)).toEqual([{ limit_rows: now, confirmations: [say(HEAT, 'does_not_fit'), say('supervision', 'fits')] }]);
  });

  test('a limit that changed, was set or was ended since is named, for an adult too, and goes out once the coach has seen it', async () => {
    const athlete = await addAthlete('ath-is-changed');
    await setHeat(athlete, 20);
    const of = await accepted(athlete);
    const [cap, heat] = [await setCap(athlete, 'open_sparring', 4), await setHeat(athlete, 30)];
    const now = { ...of.rows, [STAGE]: cap, [DAYS]: cap, [HEAT]: heat };
    expect(await nothingWritten(() => give(of))).toEqual(toConfirm({ limitRows: now, changed: [HEAT, STAGE, DAYS] }));
    expect(await nothingWritten(() => give(of, { limitRows: now, confirmations: [say(STAGE), say(DAYS)] }))).toEqual(toConfirm({ limitRows: now, changed: [HEAT] }));
    // It changes again while the coach looks: what they saw is not what is in force.
    const again = { ...now, [HEAT]: await setHeat(athlete, 40) };
    const all = [say(HEAT), say(STAGE), say(DAYS), say(CUT)];
    expect(await nothingWritten(() => give(of, { limitRows: now, confirmations: all }))).toEqual(toConfirm({ limitRows: again, changed: [HEAT] }));
    expect(await give(of, { limitRows: again, confirmations: all })).toEqual(issued(of));
    // The answer about the weight cut was about nothing: it is not set, and was not.
    expect(await confirmed(of)).toEqual([{ limit_rows: again, confirmations: [say(HEAT), say(STAGE), say(DAYS)] }]);
  });

  test('past a limit: what the list showed or the coach confirmed when they accepted is not asked again', async () => {
    const athlete = await addAthlete('ath-is-past');
    await setCap(athlete, 'light_technical', null);
    const shown = await accepted(athlete);
    expect(await give(shown)).toEqual(issued(shown));
    await addDrill('elsewhere', { skill: 'SK-IS-02' });
    await addGymDrill('g-elsewhere', 'elsewhere');
    const picked = await accepted(athlete, { option: drillAt('elsewhere'), confirmations: [{ limit: STAGE, answer: 'confirmed' }] });
    expect(await give(picked)).toEqual(issued(picked));
  });

  test('past a limit that changed to another one it is past too: named, and asked again', async () => {
    const athlete = await addAthlete('ath-is-past-again');
    await setCap(athlete, 'light_technical', null);
    const of = await accepted(athlete);
    const cap = await setCap(athlete, 'none', null);
    const now = { ...of.rows, [STAGE]: cap };
    expect(await nothingWritten(() => give(of))).toEqual(toConfirm({ limitRows: now, changed: [STAGE], pastLimits: [{ limit: STAGE, limitId: cap, highestAllowedStage: 'none', optionLevel: 'conditioned' }] }));
    expect(await give(of, { limitRows: now, confirmations: [say(STAGE)], shownAsPassed: [STAGE] })).toEqual(issued(of));
  });

  test('having seen that a limit changed is not having seen that the option passes it', async () => {
    const athlete = await addAthlete('ath-is-seen-not-past');
    await addDrill('seen', { levels: [['B', 'open_sparring']] });
    await addGymDrill('g-seen', 'seen');
    await setCap(athlete, 'open_sparring', 3);
    const of = await accepted(athlete, { option: drillAt('seen') });
    const cap = await setCap(athlete, 'open_sparring', 1);
    const now = { ...of.rows, [STAGE]: cap, [DAYS]: cap };
    expect(await nothingWritten(() => give(of))).toEqual(toConfirm({ limitRows: now, changed: [STAGE, DAYS] }));
    // A hard day is logged before the coach answers: now the option passes the new number too, which nobody has said.
    await addHardDay(athlete);
    const seen = { limitRows: now, confirmations: [say(STAGE), say(DAYS)] };
    expect(await nothingWritten(() => give(of, seen))).toEqual(toConfirm({ limitRows: now, pastLimits: [{ limit: DAYS, limitId: cap, most: 1 }] }));
    expect((await give(of, { ...seen, shownAsPassed: [DAYS] })).status).toBe(201);
  });

  test('a coach who was shown older limits than the ones in force: each is named, with what the option passes, though another coach had seen them', async () => {
    const athlete = 'ath-is-older';
    await addMinor(athlete);
    const old = await accepted(athlete, { confirmations: FITS });
    const [heat, cap] = [await setHeat(athlete, 5), await setCap(athlete, 'light_technical', null)];
    const of = await accepted(athlete, { confirmations: [...FITS], by: 'next coach' });
    expect(of.rows).toEqual({ ...old.rows, [HEAT]: heat, [STAGE]: cap });
    const asks = toConfirm({ limitRows: of.rows, changed: [HEAT, STAGE], pastLimits: [{ limit: STAGE, limitId: cap, highestAllowedStage: 'light_technical', optionLevel: 'conditioned' }], toAnswer: [HEAT] });
    expect(await nothingWritten(() => give(of, { limitRows: old.rows }))).toEqual(asks);
    expect(await nothingWritten(() => give(of, { limitRows: old.rows, confirmations: [say(HEAT, 'fits'), say(STAGE)], shownAsPassed: [STAGE] }))).toEqual(asks);
    // Shown the ones in force: what was said at the acceptance stands.
    expect(await give(of)).toEqual(issued(of));
    expect(await confirmed(of)).toEqual([{ limit_rows: of.rows, confirmations: [] }]);
  });

  test('past the 7-day number only now, by a hard day logged since: asked, with no limit changed', async () => {
    const athlete = await addAthlete('ath-is-days');
    await addDrill('days', { levels: [['B', 'open_sparring']] });
    await addGymDrill('g-days', 'days');
    const cap = await setCap(athlete, 'open_sparring', 1);
    const of = await accepted(athlete, { option: drillAt('days') });
    await addHardDay(athlete);
    expect(await nothingWritten(() => give(of))).toEqual(toConfirm({ limitRows: of.rows, pastLimits: [{ limit: DAYS, limitId: cap, most: 1 }] }));
    expect((await give(of, { confirmations: [say(DAYS)], shownAsPassed: [DAYS] })).status).toBe(201);
    expect(await confirmed(of)).toEqual([{ limit_rows: of.rows, confirmations: [say(DAYS)] }]);
  });

  test('a minor, work at a sparring level and no 7-day number: asked only when the coach did not go on without one before', async () => {
    const athlete = 'ath-is-number';
    await addMinor(athlete);
    const option = drillAt('jab', 'C');
    const without = await accepted(athlete, { option, confirmations: FITS, withoutSevenDayNumber: true });
    // To a coach who was shown a number, it is said that there is none.
    expect(await nothingWritten(() => give(without, { limitRows: { ...without.rows, [DAYS]: randomUUID() } }))).toEqual(toConfirm({ limitRows: without.rows, changed: [DAYS], noSevenDayNumber: true }));
    expect((await give(without)).status).toBe(201);
    // One that had a number, which is taken away.
    await setCap(athlete, 'open_sparring', 3);
    const had = await accepted(athlete, { option, confirmations: FITS });
    const cap = await setCap(athlete, 'open_sparring', null);
    const now = { ...had.rows, [STAGE]: cap, [DAYS]: 'not_set' };
    expect(await nothingWritten(() => give(had))).toEqual(toConfirm({ limitRows: now, changed: [STAGE, DAYS], noSevenDayNumber: true }));
    expect((await give(had, { limitRows: now, confirmations: [say(STAGE), say(DAYS)] })).status).toBe(201);
    // One accepted for an adult, whose birth date was then corrected.
    const adult = await addAthlete('ath-is-number-adult');
    await setHeat(adult, 20);
    await setLimit(adult, CUT, 2, null, 'percent_body_weight');
    await setLimit(adult, 'supervision', null, 'Made-up words', 'text');
    await setCap(adult, 'open_sparring', null);
    const of = await accepted(adult, { option });
    await sql(`update pilot.athletes set dob = '2012-04-03' where athlete_id = $1`, [adult]);
    expect(await nothingWritten(() => give(of))).toEqual(toConfirm({ limitRows: of.rows, toAnswer: [HEAT, 'supervision'], noSevenDayNumber: true }));
    expect((await give(of, { confirmations: [...FITS, say(DAYS)] })).status).toBe(201);
    expect(await confirmed(of)).toEqual([{ limit_rows: of.rows, confirmations: [...FITS, say(DAYS)] }]);
  });

  test.each(['athlete_contact_caps', 'athlete_minor_limits'])('a limit that cannot be read (%s): try again, never that it changed', async (table) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const of = await accepted(await addAthlete(`ath-is-unread-${table}`));
    expect(await whileAway(table, () => give(of))).toEqual(refused(409, 'IMPROVEMENT_DRAFT_TRY_AGAIN', 'Something could not be read just now. Nothing was saved. Try again.'));
    log.mockRestore();
    expect(await linkOf(of)).toEqual([]);
    expect(await give(of)).toEqual(issued(of));
  });

  test('a minor whose limit is gone: the answer is what is missing, whatever is confirmed', async () => {
    const athlete = 'ath-is-missing';
    await addMinor(athlete);
    const of = await accepted(athlete, { confirmations: FITS });
    await sql('delete from pilot.athlete_contact_caps where athlete_id = $1', [athlete]);
    expect(await nothingWritten(() => give(of, { limitRows: { ...of.rows, [STAGE]: 'not_set' }, confirmations: [say(STAGE)] }))).toEqual({ status: 409, cache: NO_STORE, body: {
      error: 'Nothing was given out. The limits for this athlete are not all set, or could not be checked.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_not_set', missing: [STAGE], unreadable: [],
    } });
  });
});

describe('the locks of 7.2, in its order', () => {
  const STAGE = 'highest_allowed_stage';
  let n = 0;
  /** A drill and an athlete of its own, and that drill accepted for them. */
  async function fresh(over: { level?: 'A' | 'B' | 'C'; by?: Person; gap?: boolean } = {}) {
    n += 1;
    const [drill, athlete] = [`lk-${n}`, `ath-is-lk-${n}`];
    await addDrill(drill);
    await addGymDrill(`g-${drill}`, drill);
    await addAthlete(athlete);
    const gap = over.gap ? await addGap(athlete) : undefined;
    return { drill, athlete, gap, of: await accepted(athlete, { option: drillAt(drill, over.level), by: over.by, gap }) };
  }

  test('the acceptance, the library, the restrictions: one after the other, and the gym\'s drill and the athlete without waiting', async () => {
    const { drill, athlete, of } = await fresh();
    await restrict(athlete);
    const HOLD: Array<[string, string]> = [
      [ON.acceptance, `select 1 from pilot.improvement_drafts where row_id = '${of.id}' for update`], [ON.library, `select 1 from pilot.drill_library where drill_id = '${drill}' for update`],
      [ON.restrictions, `select 1 from pilot.medical_restrictions where athlete_id = '${athlete}' for update`],
    ];
    const holders = await Promise.all(HOLD.map(() => connect()));
    try {
      for (const [at, [, text]] of HOLD.entries()) { await holders[at].query('begin'); await holders[at].query(text); }
      const giving = give(of);
      for (const [at, [waitsOn]] of HOLD.entries()) { await waiting(waitsOn); await holders[at].query('commit'); }
      expect(await giving).toEqual(issued(of, { medical_restriction_note: expect.any(Object) }));
    } finally {
      for (const holder of holders) await holder.end();
    }
    const other = await fresh();
    for (const [table, key, id] of [['drills', 'drill_id', `g-${other.drill}`], ['athletes', 'athlete_id', other.athlete]]) {
      await tryAgainDuring((on) => on.query(`select 1 from pilot.${table} where ${key} = $1 for update`, [id]), () => nothingWritten(() => give(other.of)));
    }
    expect(await give(other.of)).toEqual(issued(other.of));
  });

  test('a newer version being stored meanwhile is waited for, and seen', async () => {
    const { drill, athlete, of } = await fresh();
    expect(await changedMeanwhile(ON.library, (on) => addDrill(drill, { version: 2 }, on), () => give(of))).toEqual(refused(409, 'IMPROVEMENT_ISSUE_REPLACED'));
    expect([await workOf(athlete), await linkOf(of)]).toEqual([[], []]);
  });

  test.each<[string, (athlete: string, on: Db) => Promise<unknown>, 'A' | 'B' | 'C', unknown]>([
    ['a contact limit', (athlete, on) => setCap(athlete, 'light_technical', null, on), 'B', toConfirm({ changed: [STAGE], pastLimits: [expect.objectContaining({ limit: STAGE })] })],
    ['a heat limit', (athlete, on) => setHeat(athlete, 5, on), 'B', toConfirm({ changed: ['heat_exposure_minutes_per_session'] })],
    ['a restriction', (athlete, on) => restrict(athlete, on), 'C', expect.objectContaining({ status: 403, body: expect.objectContaining({ code: 'MEDICAL_RESTRICTION' }) })],
  ])('%s being stored meanwhile: try again at once, and then it is seen', async (_name, change, level, answer) => {
    const { athlete, of } = await fresh({ level });
    await tryAgainDuring((on) => change(athlete, on), () => give(of));
    expect(await give(of)).toEqual(answer);
    expect([await workOf(athlete), await linkOf(of)]).toEqual([[], []]);
  });

  test('a hard day being logged meanwhile counts', async () => {
    const { drill, athlete } = await fresh();
    await sql(`update pilot.drill_scale_levels set contact_level = 'open_sparring' where drill_id = $1 and scale_level = 'C'`, [drill]);
    await setCap(athlete, 'open_sparring', 1);
    const of = await accepted(athlete, { option: drillAt(drill, 'C') });
    await tryAgainDuring((on) => addHardDay(athlete, on), () => give(of));
    expect(await give(of)).toEqual(toConfirm({ pastLimits: [expect.objectContaining({ most: 1 })] }));
  });

  test.each([['the acceptance', ON.acceptance, 'improvement_drafts', 'row_id'], ['the library', ON.library, 'drill_library', 'drill_id']])(
    'a seat that ends while it waits for %s: not found, before any word on the drill', async (_name, waitsOn, table, key) => {
      const { drill, athlete, of } = await fresh({ by: 'leaving' });
      await sql(`update pilot.drills set active = false where drill_id = $1`, [`g-${drill}`]);
      expect(await changedMeanwhile(waitsOn, async (on) => {
        await sql(`select 1 from pilot.${table} where ${key}::text = $1 for update`, [key === 'row_id' ? of.id : drill], on);
        await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [accountOf('leaving')], on);
      }, () => give(of, {}, 'leaving'))).toEqual(NOT_FOUND);
      await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [accountOf('leaving')]);
      expect(await workOf(athlete)).toEqual([]);
    });

  test('a seat that ends while a repeat waits for the acceptance: not found, and not told what was given out', async () => {
    const { of } = await fresh({ by: 'leaving' });
    expect(await give(of, {}, 'leaving')).toEqual(issued(of));
    expect(await changedMeanwhile(ON.acceptance, async (on) => {
      await sql('select 1 from pilot.improvement_drafts where row_id = $1::uuid for update', [of.id], on);
      await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [accountOf('leaving')], on);
    }, () => give(of, {}, 'leaving'))).toEqual(NOT_FOUND);
    await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [accountOf('leaving')]);
  });

  test('a seat that ends while the work is being written: not found, and none of it stays', async () => {
    const { athlete, gap, of } = await fresh({ by: 'leaving', gap: true });
    expect(await changedMeanwhile('%insert into pilot.drill_assignments%', async (on) => {
      await sql('select 1 from pilot.accounts where account_id = $1 for update', [accountOf('leaving')], on);
      await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [accountOf('leaving')], on);
    }, () => give(of, {}, 'leaving'))).toEqual(NOT_FOUND);
    await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [accountOf('leaving')]);
    expect([await workOf(athlete), await linkOf(of), await sql('select status from pilot.progression_gaps where gap_id = $1', [gap])]).toEqual([[], [], [{ status: 'identified' }]]);
  });

  // The link's own trigger looks at the seat before the row is stored; this is after that.
  test('a seat that ends once the link is stored, before the end: not found, and none of it stays', async () => {
    const { athlete, of } = await fresh({ by: 'leaving' });
    await sql('create function pilot.test_waits() returns trigger language plpgsql as $f$ begin perform pg_advisory_xact_lock(14002); return null; end $f$');
    await sql('create trigger test_waits after insert on pilot.improvement_issues for each row execute function pilot.test_waits()');
    try {
      expect(await changedMeanwhile(ON.link, async (on) => {
        await sql('select pg_advisory_xact_lock(14002)', [], on);
        await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [accountOf('leaving')], on);
      }, () => give(of, {}, 'leaving'))).toEqual(NOT_FOUND);
    } finally {
      await sql('drop function pilot.test_waits() cascade');
      await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [accountOf('leaving')]);
    }
    expect([await workOf(athlete), await linkOf(of)]).toEqual([[], []]);
  });

  test.each([['a deadlock', '40P01'], ['a change under it', '40001']])('ended by the database for %s: try again, and nothing is written', async (_why, code) => {
    const of = await accepted(ATHLETE);
    await sql(`create function pilot.test_ends_it() returns trigger language plpgsql as $f$ begin raise exception 'made up' using errcode = '${code}'; end $f$`);
    await sql('create trigger test_ends_it before insert on pilot.improvement_issues for each row execute function pilot.test_ends_it()');
    const answer = await nothingWritten(() => give(of)).finally(() => sql('drop function pilot.test_ends_it() cascade'));
    expect(answer).toEqual(TRY_AGAIN);
    expect((await give(of)).status).toBe(201);
  });

  test('a wait of more than two seconds: try again, and nothing is written', async () => {
    const { drill, of } = await fresh();
    const other = await connect();
    try {
      await other.query('begin');
      await other.query('select 1 from pilot.drill_library where drill_id = $1 for update', [drill]);
      const from = Date.now();
      expect(await nothingWritten(() => give(of))).toEqual(TRY_AGAIN);
      expect(Date.now() - from).toBeLessThan(6_000);
    } finally {
      await other.end();
    }
  });

  // And one that comes after it looked waits until the work is stored.
  test('what it checked holds until it is stored: an edit, a retired drill, a limit, a hard day, a birth date and a restriction all wait', async () => {
    const { drill, athlete, of } = await fresh();
    await restrict(athlete);
    const CHANGES: Record<string, (on: Db) => Promise<unknown>> = {
      version: (on) => sql('update pilot.drill_library set superseded_at = now() where drill_id = $1', [drill], on), gym: (on) => sql('update pilot.drills set active = false where drill_id = $1', [`g-${drill}`], on),
      limit: (on) => setCap(athlete, 'none', null, on), day: (on) => addHardDay(athlete, on), birthday: (on) => sql(`update pilot.athletes set dob = '2012-01-01' where athlete_id = $1`, [athlete], on),
      restriction: (on) => sql('update pilot.medical_restrictions set updated_at = now() where athlete_id = $1', [athlete], on), another: (on) => restrict(athlete, on),
    };
    const ended: Row = {};
    const answer = await heldBeforeItsLink(() => give(of), async () => {
      const editor = await connect();
      await editor.query(`set lock_timeout = '150ms'`);
      for (const [name, change] of Object.entries(CHANGES)) ended[name] = await change(editor).then(() => 'did not wait', (error: { code?: string }) => error.code);
      await editor.end();
    });
    expect(ended).toEqual(Object.fromEntries(Object.keys(CHANGES).map((name) => [name, '55P03'])));
    expect(answer.status).toBe(201);
  });

  test('two athletes with the same drill at the same moment: each gets theirs', async () => {
    const { drill, of } = await fresh();
    const other = await accepted(await addAthlete('ath-is-lk-two'), { option: drillAt(drill) });
    let second: Answer | undefined;
    const first = await heldBeforeItsLink(() => give(of), async () => {
      const giving = give(other);
      await waiting(ON.link, 2);
      second = undefined;
      void giving.then((answer) => { second = answer; });
    });
    for (let tries = 0; tries < 200 && !second; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect([first, second]).toEqual([issued(of), issued(other)]);
  });

  test('today\'s own assign and today\'s own workout, for the same athlete, gap and drill at the same moment: each of the three is given out', async () => {
    const { drill, athlete, gap, of } = await fresh({ gap: true });
    await addWorkout(`t-${drill}`, [[drill, 'A']]);
    const others: Array<Promise<unknown>> = [];
    const answer = await heldBeforeItsLink(() => give(of), async () => {
      others.push(call('assign', 'next coach', { gap_id: gap, athlete_id: athlete, drill_id: `g-${drill}` }));
      others.push(templates.issueWorkoutTemplate({ organizationId: GYM, templateId: `t-${drill}`, athleteId: athlete, actorAccountId: accountOf('next coach'), actorRole: 'coach', requestKey: randomUUID() }));
      await waiting('%insert into pilot.drill_assignments%', 2);
    });
    expect(answer).toEqual(issued(of));
    expect(await Promise.all(others)).toEqual([expect.objectContaining({ status: 201 }), expect.objectContaining({ outcome: 'issued' })]);
    expect((await workOf(athlete)).map((row) => row.demand_level).sort()).toEqual(['B', null, null]);
    expect(await linkOf(of)).toHaveLength(1);
  });

  // Today's buttons take the same rows in another order. Whoever would wait for this request while it waits for them gets
  // through: this one says try again, and theirs never ends in the database's own error.
  describe('a workout against today\'s buttons, at the same moment', () => {
    const ready = async (drill: string, version = 1) => {
      const id = await addDrill(drill, { version, cue: 'Hands home' });
      await sql(`insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind) values ($1, $2, $3, 1, 'Stop if dizzy.', 'drill_specific', 'safety')`, [GYM, `stp-${id}`, id]);
      return id;
    };
    const workoutOf = async (athlete: string, steps: string[]) => {
      await addWorkout(`t-${athlete}`, [['jab', 'A'], ...steps.map((step): [string, 'B'] => [step, 'B'])]);
      return accepted(athlete, { option: { kind: 'workout', lineage: `t-${athlete}`, version: 1, demandLevel: null } });
    };
    const todays = (athlete: string, of: { athlete: string }) => templates.issueWorkoutTemplate({ organizationId: GYM, templateId: `t-${of.athlete}`, athleteId: athlete, actorAccountId: accountOf('next coach'), actorRole: 'coach', requestKey: randomUUID() });

    test.each([['another athlete', true], ['the same athlete', false]])('the same workout for %s, with a drill new to the gym: theirs is given out, and this one is try again', async (_who, another) => {
      const athlete = await addAthlete(`ath-is-dl-${another}`);
      const fresher = await ready(`${athlete}-new`);
      const steps = [fresher];
      if (another) { await ready(`${athlete}-old`); await addGymDrill(`g-${athlete}-old`, `${athlete}-old`); steps.push(await ready(`${athlete}-old`, 2)); }
      const of = { athlete, ...await workoutOf(athlete, steps) };
      let theirs: Promise<unknown> = Promise.resolve();
      // Held after its locks, before it writes: the limits are read there.
      const gate = await connect();
      let answer: Answer;
      try {
        await gate.query('begin');
        await gate.query('lock table pilot.athlete_contact_caps in access exclusive mode');
        const giving = give(of);
        await waiting('%athlete_contact_caps%');
        theirs = todays(another ? await addAthlete(`${athlete}-two`) : athlete, of).catch((error: unknown) => error);
        await waiting(another ? '%from pilot.drills%for update%' : '%insert into pilot.drill_assignments%');
        await gate.query('commit');
        answer = await giving;
      } finally {
        await gate.end();
      }
      expect([answer, await theirs]).toEqual([TRY_AGAIN, expect.objectContaining({ outcome: 'issued' })]);
      expect(await linkOf(of)).toEqual([]);
      expect((await give(of)).status).toBe(201);
    });

    test('a card for the same athlete on the drill being brought up: the card is given out, and this one is try again', async () => {
      const athlete = await addAthlete('ath-is-dl-card');
      await ready(`${athlete}-old`);
      await addGymDrill(`g-${athlete}-old`, `${athlete}-old`);
      const of = await workoutOf(athlete, [await ready(`${athlete}-old`, 2)]);
      // The card's own row locks, in the order its keys are checked: the athlete, then the drill.
      const card = await connect();
      try {
        await card.query('begin');
        await card.query('select 1 from pilot.athletes where athlete_id = $1 for key share', [athlete]);
        expect(await give(of)).toEqual(TRY_AGAIN);
        await card.query(`set local lock_timeout = '500ms'`);
        await card.query('select 1 from pilot.drills where drill_id = $1 for key share', [`g-${athlete}-old`]);
        await card.query('commit');
        expect((await give(of)).status).toBe(201);
      } finally {
        await card.end();
      }
    });

    // Three at once: today's workout for another athlete has one drill and wants the next; today's assign holds this athlete and
    // wants the first drill; this request would hold the next drill and want this athlete. It lets go, so neither of theirs ends in an error.
    test('with today\'s assign and today\'s workout in a circle: theirs are given out, and this one is try again', async () => {
      const athlete = await addAthlete('ath-is-dl-three');
      const [first, next] = ['dl-3-a', 'dl-3-b'];
      for (const drill of [first, next]) { await ready(drill); await addGymDrill(`g-${drill}`, drill); }
      const of = await workoutOf(athlete, [next]);
      const [issue, assign] = [await connect(), await connect()];
      try {
        for (const other of [issue, assign]) { await other.query('begin'); await other.query(`set local lock_timeout = '5s'`); }
        await issue.query('select 1 from pilot.drills where drill_id = $1 for update', [`g-${first}`]);
        await assign.query('select 1 from pilot.athletes where athlete_id = $1 for key share', [athlete]);
        const assigning = assign.query('select 1 from pilot.drills where drill_id = $1 for key share', [`g-${first}`]);
        await waiting('select 1 from pilot.drills where drill_id = $1 for key share');
        expect(await give(of)).toEqual(TRY_AGAIN);
        await issue.query('select 1 from pilot.drills where drill_id = $1 for update', [`g-${next}`]);
        await issue.query('commit');
        await assigning;
        await assign.query('commit');
      } finally {
        await issue.end();
        await assign.end();
      }
      expect((await give(of)).status).toBe(201);
    });
  });

  test.each(['a drill', 'a workout'])('asks for no second connection while it holds one: it gives %s out on the last one the app has', async (what) => {
    const { of, drill, athlete } = await fresh({ gap: true });
    if (what === 'a workout') {
      await addDrill(`${drill}-new`, { cue: 'Hands home' });
      await sql(`insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind) values ($1, $2, $3, 1, 'Stop if dizzy.', 'drill_specific', 'safety')`, [GYM, `stp-${drill}`, `${drill}-new`]);
      await addWorkout(`t-${drill}`, [[drill, 'A'], [`${drill}-new`, 'B']]);
      Object.assign(of, await accepted(athlete, { option: { kind: 'workout', lineage: `t-${drill}`, version: 1, demandLevel: null } }));
    }
    let giveBack: () => void = () => {};
    const held = new Promise<void>((resolve) => { giveBack = resolve; });
    const holders: Promise<void>[] = [];
    for (let taken = 0; taken < 9; taken += 1) await new Promise<void>((resolve, failed) => { holders.push(pilotDb.withTransaction(async () => { resolve(); await held; }).catch(failed)); });
    const giving = give(of);
    try {
      expect(await Promise.race([giving, new Promise((resolve) => { setTimeout(() => resolve('waits for a second connection'), 8_000).unref(); })])).toEqual(expect.objectContaining({ status: 201 }));
    } finally {
      giveBack();
      await Promise.all([...holders, giving]);
    }
  });
});

describe('the final purge', () => {
  const COMPLETED = expect.objectContaining({ event: 'retention.cleanup.completed' });

  test('work given out: no table names the athlete, the link is gone, and nothing leads from the acceptance to them', async () => {
    const athlete = 'ath-is-purged';
    await addMinor(athlete);
    const of = await accepted(athlete, { confirmations: FITS, gap: await addGap(athlete) });
    const { body: { assignmentId } } = await give(of);
    expect(await leadsTo(athlete, [of.id])).not.toEqual([]);
    expect((await choicesFor(athlete)).body.givenOut).toHaveLength(1);
    await deletedLongAgo(athlete);
    expect(await purge()).toEqual(COMPLETED);
    expect([await tablesNaming(athlete), await linkOf(of), await tablesNaming(String(assignmentId))]).toEqual([[], [], []]);
    // Its list of choices is not there either, by their id or by the token in its place.
    expect([await choicesFor(athlete), await choicesFor(await athleteOf(of))]).toEqual([NOT_FOUND, NOT_FOUND]);
    expect(await sql('select deidentified_at is not null as gone from pilot.improvement_drafts where row_id = $1::uuid', [of.id])).toEqual([{ gone: true }]);
    expect(await leadsTo(athlete, [of.id, of.draftId])).toEqual([]);
  });

  test('a workout given out: only the audit row of today\'s own button still names the athlete, the record that stays, and the acceptance does not lead to it', async () => {
    const athlete = 'ath-is-purged-workout';
    await addMinor(athlete);
    await addWorkout('t-purged', [['jab', 'B'], ['jab', 'A']]);
    const of = await accepted(athlete, { confirmations: FITS, option: { kind: 'workout', lineage: 't-purged', version: 1, demandLevel: null } });
    const { body: { workoutIssueId } } = await give(of);
    await deletedLongAgo(athlete);
    expect(await purge()).toEqual(COMPLETED);
    expect([await tablesNaming(athlete), await linkOf(of), await sql('select 1 from pilot.workout_issues where issue_id = $1::uuid', [workoutIssueId])]).toEqual([['audit_events'], [], []]);
    expect(await sql('select event_type, entity_type from pilot.audit_events where to_jsonb(audit_events)::text like $1', [`%${athlete}%`])).toEqual([{ event_type: 'create', entity_type: 'workout_template_issue' }]);
    expect(await leadsTo(athlete, [of.id, of.draftId])).toEqual([]);
  });

  test('the work first, and the athlete is marked deleted while it is being stored: that waits, and the purge then takes the work too', async () => {
    const athlete = await addAthlete('ath-is-purge-after');
    const of = await accepted(athlete);
    const deleter = await connect();
    let deleting: Promise<unknown> = Promise.resolve();
    try {
      expect(await heldBeforeItsLink(() => give(of), async () => {
        deleting = deletedLongAgo(athlete, deleter);
        await waiting('%update pilot.athletes set active_flag%');
      })).toEqual(issued(of));
      await deleting;
    } finally {
      await deleter.end();
    }
    expect(await purge()).toEqual(COMPLETED);
    expect([await tablesNaming(athlete), await linkOf(of)]).toEqual([[], []]);
  });

  test.each([['and completes', 'done'], ['and is ended while the request waits, then run again', 'ended']])('the purge first, with the acceptance in hand, %s: nothing is given out, and no table names the athlete', async (_name, which) => {
    const athlete = await addAthlete(`ath-is-purge-${which}`);
    const gap = await addGap(athlete);
    const of = await accepted(athlete);
    const holder = await connect();
    try {
      // The purge gives the acceptance its token, then deletes the athlete, which takes the gap: held here, it stops there.
      await holder.query('begin');
      await holder.query('select 1 from pilot.progression_gaps where gap_id = $1 for update', [gap]);
      let running: Promise<Row> | undefined;
      const before = jest.spyOn(pilotDb, 'withTransaction').mockImplementationOnce(async (run) => {
        await deletedLongAgo(athlete);
        running = purge();
        await waiting('%delete from pilot.athletes%');
        return pilotDb.withTransaction(run);
      });
      const giving = issues.issueImprovementOption(actorOf('coach'), { acceptanceId: of.id, limitRows: of.rows, confirmations: [], shownAsPassed: [] }).then((value) => value, (error: { code?: string }) => error.code);
      await waiting(ON.acceptance);
      if (which === 'ended') await sql(`select pg_cancel_backend(pid) from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%delete from pilot.athletes%'`, [DB_NAME]);
      else await holder.query('commit');
      expect(await giving).toBe('IMPROVEMENT_DRAFT_NOT_FOUND');
      expect(before).toHaveBeenCalled();
      if (which === 'ended') {
        expect(await running).not.toEqual(COMPLETED);
        await holder.query('commit');
        expect(await purge()).toEqual(COMPLETED);
      } else expect(await running).toEqual(COMPLETED);
    } finally {
      await holder.end();
    }
    expect(await tablesNaming(athlete)).toEqual([]);
  });
});

describe('what was chosen, found again by its athlete', () => {
  const ids = (choices: unknown) => (choices as Choice[]).map((choice) => choice.acceptanceId);
  /** Which of these are on each list. */
  const listed = async (athlete: string) => {
    const { status, body } = await choicesFor(athlete);
    return { status, notGivenOut: ids(body.notGivenOut), givenOut: ids(body.givenOut) };
  };
  const none = { status: 200, notGivenOut: [], givenOut: [] };
  const TEXTS = { text: 'Work on the jab with this drill.', expectedOutcome: 'Better readings on the jab.' };
  const decidedAt = async (of: Accepted) => ((await sql(
    'select d.decided_at from pilot.improvement_drafts o join pilot.shadow_decisions d on d.decision_id = o.decision_id where o.row_id = $1::uuid', [of.id]))[0].decided_at as Date).toISOString();
  const today = async () => (await sql(`select to_char(pilot.improvement_drafts_gym_day(now()), 'YYYY-MM-DD') as day`))[0].day as string;

  test('each person the route refuses, and nobody; and one answer for an athlete who is not there, another gym\'s and a deleted one', async () => {
    const of = await accepted(await addAthlete('ath-is-o-who'));
    expect((await choicesFor('ath-is-o-who', null)).status).toBe(401);
    for (const person of ['athlete', 'parent', 'platform owner', 'board member', 'volunteer', 'staff member'] as const) {
      expect([person, (await choicesFor('ath-is-o-who', person)).status]).toEqual([person, 403]);
    }
    for (const person of ['coach', 'next coach', 'organization admin', 'admin'] as const) {
      const { status, cache, body } = await nothingWritten(() => choicesFor('ath-is-o-who', person));
      expect([person, status, cache, body.read_by_account_id, ids(body.notGivenOut), (body.notGivenOut as Choice[])[0].byThisAccount]).toEqual([person, 200, NO_STORE, accountOf(person), [of.id], person === 'coach']);
    }
    await accepted(await addAthlete('ath-is-o-deleted'));
    await sql(`update pilot.athletes set active_flag = false, deleted_at = now() where athlete_id = 'ath-is-o-deleted'`);
    await addAthlete('ath-is-o-theirs', '1990-01-01', OTHER_GYM);
    for (const athlete of ['ath-is-o-nobody', 'ath-is-o-theirs', 'ath-is-o-deleted', ' ', 'a\u0000b', `${'x'.repeat(5000)}`]) expect([athlete, await choicesFor(athlete)]).toEqual([athlete, NOT_FOUND]);
    expect(await choicesFor('ath-is-o-who', 'coach of the other gym')).toEqual(NOT_FOUND);
  });

  test('it asks for a list or for an athlete, one of the two', async () => {
    const both = `?athleteId=${ATHLETE}&draftId=${randomUUID()}`;
    for (const query of ['', '?athleteId=', '?draftId=', both]) {
      expect([query, await call('choices', 'coach', undefined, query)]).toEqual([query, { status: 400, cache: NO_STORE, body: { error: 'Send draftId or athleteId, one of the two.' } }]);
    }
  });

  test('two gyms with the same athlete, drill and choice ids: each has its own', async () => {
    const mine = await accepted(ATHLETE);
    const theirs = await accepted(ATHLETE, { by: 'coach of the other gym' });
    // The drill has the same id in both, and another name. So has a workout.
    await sql(`update pilot.drill_library set name = 'Their jab' where organization_id = $1 and drill_id = 'jab'`, [OTHER_GYM]);
    await addWorkout('t-o-both', [['jab', 'A']]);
    const workout = await accepted(ATHLETE, { option: { kind: 'workout', lineage: 't-o-both', version: 1, demandLevel: null } });
    await sql(`insert into pilot.workout_templates select (jsonb_populate_record(t, jsonb_build_object('organization_id', $1::text, 'name', 'Their workout'))).* from pilot.workout_templates t where organization_id = $2 and template_id = 't-o-both'`, [OTHER_GYM, GYM]);
    const [here, there] = [await choicesFor(ATHLETE), await choicesFor(ATHLETE, 'coach of the other gym')];
    expect([ids(here.body.notGivenOut).includes(mine.id), ids(here.body.notGivenOut).includes(theirs.id)]).toEqual([true, false]);
    expect((there.body.notGivenOut as Choice[]).map((choice) => [choice.acceptanceId, choice.name])).toEqual([[theirs.id, 'Their jab']]);
    expect((here.body.notGivenOut as Choice[])[0]).toEqual(expect.objectContaining({ acceptanceId: workout.id, name: 't-o-both', not: null }));
    expect(new Set((here.body.notGivenOut as Choice[]).map((choice) => choice.name))).toEqual(new Set(['t-o-both', 'jab']));
    await give(mine);
    expect(ids((await choicesFor(ATHLETE, 'coach of the other gym')).body.notGivenOut)).toEqual([theirs.id]);
  });

  test('two gyms with every id the same, of the list, the choice, the workout and its steps: one is not the other', async () => {
    const athlete = await addAthlete('ath-is-o-same');
    await addAthlete('ath-is-o-same', '1990-01-01', OTHER_GYM);
    await addWorkout('t-o-same', [['jab', 'A'], ['jab', 'B']]);
    const of = await accepted(athlete, { option: { kind: 'workout', lineage: 't-o-same', version: 1, demandLevel: null } });
    const drill = await accepted(athlete);
    /** The other gym's own copy of these rows, with the same ids. */
    const copy = async (table: string, which: string, over = `'{}'::jsonb`) => {
      await sql('set session_replication_role = replica');
      await sql(`insert into pilot.${table} select (jsonb_populate_record(t, ${over} || jsonb_build_object('organization_id', $1::text))).* from pilot.${table} t
        where organization_id = $2 and ${which}`, [OTHER_GYM, GYM]);
      await sql('set session_replication_role = origin');
    };
    const THEIRS = `athlete_id = 'ath-is-o-same'`;
    const both = (by: Person) => async () => {
      const { body } = await choicesFor(athlete, by);
      return { notGivenOut: ids(body.notGivenOut), givenOut: (body.givenOut as Array<Choice & { steps: number | null }>).map(({ acceptanceId, steps }) => [acceptanceId, steps]) };
    };
    const [mine, theirs] = [both('coach'), both('coach of the other gym')];
    await copy('improvement_drafts', THEIRS);
    await sql('set session_replication_role = replica');
    await sql(`update pilot.improvement_drafts set target_kind = 'energy', behaviour_key = null where organization_id = $1 and athlete_id = $2 and row_kind = 'asked'`, [OTHER_GYM, athlete]);
    await sql('set session_replication_role = origin');
    await copy('workout_templates', `template_id = 't-o-same'`, `jsonb_build_object('name', 'Their other workout')`);
    await sql(`update pilot.drill_library set name = 'Their jab' where organization_id = $1 and drill_id = 'jab'`, [OTHER_GYM]);
    expect([await mine(), await theirs()]).toEqual([{ notGivenOut: [drill.id, of.id], givenOut: [] }, { notGivenOut: [drill.id, of.id], givenOut: [] }]);
    const targets = async (by: Person) => new Set(((await choicesFor(athlete, by)).body.notGivenOut as Choice[]).map(({ target, name }) => `${(target as Row).kind} ${name}`));
    expect([await targets('coach'), await targets('coach of the other gym')]).toEqual([new Set(['behaviour jab', 'behaviour t-o-same']), new Set(['energy Their jab', 'energy Their other workout'])]);

    // Given out here, and not there.
    for (const each of [of, drill]) expect((await give(each)).status).toBe(201);
    expect([await mine(), await theirs()]).toEqual([{ notGivenOut: [], givenOut: [[drill.id, null], [of.id, 2]] }, { notGivenOut: [drill.id, of.id], givenOut: [] }]);
    // The workout is given out there too, with other work for its steps, as each piece has an id of its own, and none of it open.
    await copy('improvement_issues', `acceptance_id = '${of.id}'`);
    await copy('workout_issue_steps', `issue_id = (select workout_issue_id from pilot.improvement_issues where organization_id = $2 and acceptance_id = '${of.id}')`, `jsonb_build_object('assignment_id', 'theirs-' || t.ordinal)`);
    expect([await mine(), await theirs()]).toEqual([{ notGivenOut: [], givenOut: [[drill.id, null], [of.id, 2]] }, { notGivenOut: [drill.id], givenOut: [] }]);
  });

  test('field by field: a drill for a gap by another coach, then a workout with no gap; newest first', async () => {
    const athlete = await addAthlete('ath-is-o-fields');
    const gap = await addGap(athlete);
    const drill = await accepted(athlete, { gap, by: 'next coach' });
    await addWorkout('t-o-fields', [['jab', 'A'], 'Made-up words']);
    await addWorkout('t-o-fields-2', [['jab', 'A']]);
    const workout = await accepted(athlete, { option: { kind: 'workout', lineage: 't-o-fields-2', version: 1, demandLevel: null } });
    const choice = async (of: Accepted, over: Row) => ({
      acceptanceId: of.id, draftId: of.draftId, gapId: null, target: { kind: 'behaviour', behaviourKey: KEY }, acceptedOn: await today(), byThisAccount: true, limitRows: of.rows,
      decision: { decidedAt: await decidedAt(of), ...TEXTS }, not: null, untested: [], ...over });
    expect(await choicesFor(athlete)).toEqual({ status: 200, cache: NO_STORE, body: {
      ok: true, read_by_account_id: COACH, athleteId: athlete, givenOut: [], notGivenOut: [
        await choice(workout, { option: { kind: 'workout', lineage: 't-o-fields-2', version: 1, demandLevel: null }, name: 't-o-fields-2' }),
        await choice(drill, { option: drillAt('jab'), name: 'jab', gapId: gap, byThisAccount: false })] } });

    // Given out, each is on the other list, with the day and, for a workout, how many steps it has.
    for (const of of [drill, workout]) expect((await give(of)).status).toBe(201);
    const given = async (of: Accepted, over: Row) => {
      const { acceptanceId, draftId, gapId, target, acceptedOn, byThisAccount, decision } = await choice(of, over) as Row;
      return { acceptanceId, draftId, gapId, target, acceptedOn, byThisAccount, decision, givenOutOn: await today(), ...over };
    };
    expect((await choicesFor(athlete)).body).toEqual({ ok: true, read_by_account_id: COACH, athleteId: athlete, notGivenOut: [], givenOut: [
      await given(workout, { option: { kind: 'workout', lineage: 't-o-fields-2', version: 1, demandLevel: null }, name: 't-o-fields-2', steps: 1 }),
      await given(drill, { option: drillAt('jab'), name: 'jab', gapId: gap, byThisAccount: false, steps: null })] });
  });

  test('a choice stays when its gap is closed, and when the gap is gone; a list that was closed, or that nobody answered, is none', async () => {
    const athlete = await addAthlete('ath-is-o-gap');
    const gap = await addGap(athlete);
    const of = await accepted(athlete, { gap });
    const asked = async () => {
      const list = await drafts.askImprovementDraft(actorOf('coach'), { athleteId: athlete, target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: `ask-${randomUUID()}` });
      return list.kind === 'listed' ? list.draft.draftId : '';
    };
    await asked();
    await outcomes.closeImprovementDraft(actorOf('coach'), { draftId: await asked(), requestKey: `close-${randomUUID()}`, closedAs: 'something_else' });
    await sql(`update pilot.progression_gaps set status = 'completed' where gap_id = $1`, [gap]);
    expect(await listed(athlete)).toEqual({ ...none, notGivenOut: [of.id] });
    await sql('delete from pilot.progression_gaps where gap_id = $1', [gap]);
    expect((await choicesFor(athlete)).body.notGivenOut).toEqual([expect.objectContaining({ acceptanceId: of.id, gapId: null })]);
  });

  test('a choice whose decision is gone: still there, and it has no time and no words', async () => {
    const athlete = await addAthlete('ath-is-o-undecided');
    const [one, two] = [await accepted(athlete), await accepted(athlete)];
    await give(two);
    await sql('delete from pilot.shadow_decisions where athlete_id = $1', [athlete]);
    const { body } = await choicesFor(athlete);
    expect([body.notGivenOut, body.givenOut]).toEqual([[expect.objectContaining({ acceptanceId: one.id, decision: null })], [expect.objectContaining({ acceptanceId: two.id, decision: null })]]);
  });

  test.each(['completed', 'incomplete', 'cancelled'])('work that was given out is there while it is open, and not once it is %s', async (status) => {
    const athlete = await addAthlete(`ath-is-o-${status}`);
    const drill = await accepted(athlete);
    await addWorkout(`t-o-${status}`, [['jab', 'A'], ['jab', 'B']]);
    const workout = await accepted(athlete, { option: { kind: 'workout', lineage: `t-o-${status}`, version: 1, demandLevel: null } });
    await give(drill);
    await give(workout);
    const both = { ...none, givenOut: [workout.id, drill.id] };
    expect(await listed(athlete)).toEqual(both);
    await sql(`update pilot.drill_assignments set status = 'in_progress' where athlete_id = $1`, [athlete]);
    expect(await listed(athlete)).toEqual(both);
    const [{ assignment_id: own }] = await linkOf(drill);
    await sql('update pilot.drill_assignments set status = $2 where assignment_id = $1', [own, status]);
    expect(await listed(athlete)).toEqual({ ...none, givenOut: [workout.id] });
    // A workout is open while one of its steps is.
    const steps = (await sql('select s.assignment_id from pilot.workout_issue_steps s join pilot.improvement_issues i on i.workout_issue_id = s.issue_id where i.acceptance_id = $1::uuid order by s.ordinal', [workout.id])).map((row) => row.assignment_id);
    await sql('update pilot.drill_assignments set status = $2 where assignment_id = $1', [steps[0], status]);
    expect(await listed(athlete)).toEqual({ ...none, givenOut: [workout.id] });
    await sql('update pilot.drill_assignments set status = $2 where assignment_id = $1', [steps[1], status]);
    expect(await listed(athlete)).toEqual(none);
  });

  test('work on its decision that was started: not there any more; on another decision, or when no record of it stands, it is', async () => {
    const athlete = await addAthlete('ath-is-o-started');
    const [of, other] = [await accepted(athlete), await accepted(athlete)];
    await give(of);
    const [{ decision_id: mine }] = await sql('select decision_id::text from pilot.improvement_drafts where row_id = $1::uuid', [of.id]);
    const [{ decision_id: theirs }] = await sql('select decision_id::text from pilot.improvement_drafts where row_id = $1::uuid', [other.id]);
    const plan = await (await import('./interventionProtocols')).createProtocol({
      organizationId: GYM, athleteId: athlete, createdByAccountId: COACH, title: 'Made-up plan', targetProblem: 'P.', hypothesis: 'H.', interventionDescription: 'I.', expectedOutcome: 'O.', behaviourKey: KEY });
    const start = async (decisionId: unknown) => (await (await import('./interventionExecutions')).startExecution({
      organizationId: GYM, athleteId: athlete, protocolId: plan!.protocol_id, decisionId: decisionId as string, recordedByAccountId: COACH }))!.execution_id;
    await start(theirs);
    expect(await listed(athlete)).toEqual({ ...none, notGivenOut: [other.id], givenOut: [of.id] });
    const execution = await start(mine);
    expect(await listed(athlete)).toEqual({ ...none, notGivenOut: [other.id] });
    await sql(`update pilot.intervention_executions set status = 'superseded' where execution_id = $1`, [execution]);
    expect(await listed(athlete)).toEqual({ ...none, notGivenOut: [other.id], givenOut: [of.id] });
  });

  test('the name is the one of the version that was chosen, also after a newer one has another', async () => {
    const athlete = await addAthlete('ath-is-o-named');
    await addDrill('o-named');
    await addGymDrill('g-o-named', 'o-named');
    const drill = await accepted(athlete, { option: drillAt('o-named') });
    await addWorkout('t-o-named', [['jab', 'A']]);
    const workout = await accepted(athlete, { option: { kind: 'workout', lineage: 't-o-named', version: 1, demandLevel: null } });
    await addDrill('o-named', { version: 2 });
    await addWorkout('t-o-named', [['jab', 'A']], 2);
    for (const table of ['drill_library', 'workout_templates']) await sql(`update pilot.${table} set name = 'Renamed' where lineage_id in ('o-named', 't-o-named') and version = 2`);
    expect(((await choicesFor(athlete)).body.notGivenOut as Choice[]).map(({ acceptanceId, name }) => [acceptanceId, name])).toEqual([[workout.id, 't-o-named'], [drill.id, 'o-named']]);
  });

  test('a workout that was chosen twice is read once; and an athlete who is deleted while it is read is not there', async () => {
    const athlete = await addAthlete('ath-is-o-twice');
    await addWorkout('t-o-twice', [['jab', 'A']]);
    const option = { kind: 'workout' as const, lineage: 't-o-twice', version: 1, demandLevel: null };
    const [one, two] = [await accepted(athlete, { option }), await accepted(athlete, { option })];
    const plan = jest.spyOn(templates, 'planTemplateIssue');
    expect(await listed(athlete)).toEqual({ ...none, notGivenOut: [two.id, one.id] });
    expect(plan).toHaveBeenCalledTimes(1);
    plan.mockImplementation(async () => {
      await sql(`update pilot.athletes set active_flag = false, deleted_at = now() where athlete_id = $1`, [athlete]);
      throw new Error('made up');
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await choicesFor(athlete)).toEqual(NOT_FOUND);
    expect([plan.mock.calls.length, error.mock.calls.length]).toEqual([2, 1]);
    plan.mockRestore();
  });

  test('a check that fails for another reason is no answer about the drill: the read fails', async () => {
    const athlete = await addAthlete('ath-is-o-fails');
    await accepted(athlete);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const check of [jest.spyOn(outcomes, 'optionToday'), jest.spyOn(progression, 'assertNewAssignmentMeetsCueRule')]) {
      check.mockRejectedValueOnce(new Error('made up'));
      expect((await choicesFor(athlete)).status).toBe(500);
      check.mockRestore();
    }
    error.mockRestore();
    expect((await choicesFor(athlete)).status).toBe(200);
  });

  test('a version the library no longer holds has no name, and one whose workout plan cannot be read is not said to have no untested drill', async () => {
    const athlete = await addAthlete('ath-is-o-plan');
    await addWorkout('t-o-plan', [['jab', 'A']]);
    const of = await accepted(athlete, { option: { kind: 'workout', lineage: 't-o-plan', version: 1, demandLevel: null } });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const plan = jest.spyOn(templates, 'planTemplateIssue').mockRejectedValue(new Error('made up'));
    expect((await choicesFor(athlete)).body.notGivenOut).toEqual([expect.objectContaining({ acceptanceId: of.id, not: null, untested: null })]);
    expect(error).toHaveBeenCalledWith({ event: 'improvement-open-choices-plan-not-read', name: 'Error' });
    plan.mockRestore();
    await sql(`delete from pilot.workout_template_items where template_id = 't-o-plan'`);
    await sql(`delete from pilot.workout_templates where template_id = 't-o-plan'`);
    expect((await choicesFor(athlete)).body.notGivenOut).toEqual([expect.objectContaining({ acceptanceId: of.id, name: null, not: expect.objectContaining({ code: 'IMPROVEMENT_ISSUE_REPLACED', over: true }) })]);
  });
});
