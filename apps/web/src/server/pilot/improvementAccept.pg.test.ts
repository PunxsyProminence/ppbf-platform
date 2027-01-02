// Real PostgreSQL proof of accepting one option of a list (improvementOutcomes.ts acceptImprovementOption;
// SHADOW_IMPROVE_DESIGN.md 5, 6 and 7.2, "Accept, once"; App Overwatch's GO 8299864730 and REVIEW 8299813540 on #3005),
// over the full schema, on lists the app's own gather makes (improvementDrafts.ts askImprovementDraft):
//
//   - what is stored: the recommendation, the decision on it, the coach's decision record, the outcome and one audit row,
//     or none of them;
//   - which option: one of the list as it is today, or a drill of the library; never one that was replaced, a hidden drill
//     the list does not hold, another gym's, or work at a level nobody recorded;
//   - the limits, read again: what the coach has not seen or answered comes back and nothing is written; what stops a
//     minor's list stops the acceptance; being past a limit refuses nothing;
//   - each lock of 7.2: a change made before it is seen, and one that comes after it waits;
//   - once, two at once, and the final purge with its real script, whichever is first.
//
// Every id is made up. Spins up the disposable local-only embedded Postgres the other suites use. It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import type { ActorIdentity } from './access';
import type { LimitName } from './improvementLimits';
import type { AcceptAnswer, AcceptOptionRequest } from './improvementOutcomes';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-accept-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_accept';
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const GYM = 'org-ac-a';
const OTHER_GYM = 'org-ac-b';
const COACH = 'acct-ac-coach';
const ADMIN = 'acct-ac-admin';
const LEAVING = 'acct-ac-leaving';
const OTHER_COACH = 'acct-ac-other-coach';
const PARENT = 'acct-ac-parent';
const ADULT = 'ath-ac-adult';
const KEY = 'bk_ac_jab';
const CODE = 'SK-AC-01';
const HIDDEN_DRILL = Object.keys(PARKED_DRILL_LINEAGES)[0];

const actor = (accountId: string, organizationId: string, role: ActorIdentity['role']): ActorIdentity => ({ accountId, organizationId, role, athleteId: null });
const coach = actor(COACH, GYM, 'coach');

type Row = Record<string, unknown>;
type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };
let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let pilotDb: typeof import('./db');
let outcomes: typeof import('./improvementOutcomes');
let drafts: typeof import('./improvementDrafts');
let limitsLoader: typeof import('./improvementLimitsLoader');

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
/** A workout whose steps are drills at a level or at none, each with the contact level stored on the step (none), or words. */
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

// ---- Asking and accepting.

type Listed = { identity: AcceptOptionRequest['option']; currentVersion: number | null; limits: { status: string; pastLimits: Array<{ limit: LimitName }> } };
interface List { id: string; rows: Record<LimitName, string>; find: (kind: string, lineage: string, level?: string | null) => Listed }
/** A list the app makes and keeps for this athlete. */
async function listFor(athlete: string): Promise<List> {
  const asked = await drafts.askImprovementDraft(coach, { athleteId: athlete, target: { kind: 'behaviour', behaviourKey: KEY }, harderThan: null, gapId: null, requestKey: `ask-${randomUUID()}` });
  if (asked.kind !== 'listed') throw new Error(`not listed: ${JSON.stringify(asked)}`);
  const { options, pastALimit } = asked.draft.list as unknown as { options: Listed[]; pastALimit: Listed[] };
  return {
    id: asked.draft.draftId, rows: asked.draft.limitRows,
    find: (kind, lineage, level = null) => {
      const found = [...options, ...pastALimit].find((o) => o.identity.kind === kind && o.identity.lineage === lineage && o.identity.demandLevel === level);
      if (!found) throw new Error(`not on the list: ${kind} ${lineage} ${level}`);
      return found;
    },
  };
}
const drillAt = (lineage: string, demandLevel: 'A' | 'B' | 'C' = 'B', version = 1) => ({ kind: 'drill' as const, lineage, version, demandLevel });
const workout = (lineage: string, version = 1) => ({ kind: 'workout' as const, lineage, version, demandLevel: null });
const request = (list: Pick<List, 'id' | 'rows'>, over: Partial<AcceptOptionRequest> = {}): AcceptOptionRequest => ({
  draftId: list.id, requestKey: `accept-${randomUUID()}`, option: drillAt('jab'), limitRows: list.rows, confirmations: [], withoutSevenDayNumber: false,
  recommendationText: 'Work on the jab with this drill.', expectedOutcome: 'Better readings on the jab.', ...over,
});
const accept = (list: Pick<List, 'id' | 'rows'>, over: Partial<AcceptOptionRequest> = {}, who = coach) => outcomes.acceptImprovementOption(who, request(list, over));
const FITS = [{ limit: 'heat_exposure_minutes_per_session', answer: 'fits' }, { limit: 'supervision', answer: 'fits' }] as AcceptOptionRequest['confirmations'];

type Answer = { value?: AcceptAnswer; refused?: { status?: number; code?: string; message?: string } };
/** How a request ended: its value, or its refusal as a person is told it. */
const answer = (run: Promise<AcceptAnswer>): Promise<Answer> => run.then((value) => ({ value }), (error: { status?: number; code?: string; message?: string }) => (
  { refused: { status: error.status, code: error.code, message: error.message } }));
const refused = (status: number, code: string) => ({ refused: expect.objectContaining({ status, code }) });
const HIDDEN = { refused: { status: 404, code: 'IMPROVEMENT_DRAFT_NOT_FOUND', message: 'That list of options was not found.' } };
const REPLACED = { refused: { status: 409, code: 'IMPROVEMENT_OPTION_REPLACED', message: 'This option has changed since the list was made. Nothing was saved. Ask for a new list.' } };
const NOT_THERE = { refused: { status: 404, code: 'IMPROVEMENT_OPTION_NOT_FOUND', message: "That drill or workout is not on this list or in the gym's library." } };
const TRY_AGAIN = { refused: { status: 409, code: 'IMPROVEMENT_DRAFT_TRY_AGAIN', message: 'Something else was being saved at the same moment. Nothing was saved. Try again.' } };
const NOT_READ = { refused: { status: 409, code: 'IMPROVEMENT_DRAFT_TRY_AGAIN', message: 'Something could not be read just now. Nothing was saved. Try again.' } };
const NOT_CURRENT = { refused: { status: 409, code: 'IMPROVEMENT_OPTION_NOT_CURRENT', message: 'This is not the version of the drill that the library has. Nothing was saved. Pick it again.' } };
const ACCEPTED = { value: expect.objectContaining({ kind: 'accepted', created: true }) };

/** Everything an acceptance writes, for one athlete and one list. */
const written = async (athlete: string, draftId: string) => ({
  recommendations: await sql('select * from pilot.shadow_recommendations where organization_id = $1 and athlete_id = $2', [GYM, athlete]),
  decisions: await sql('select * from pilot.shadow_decisions where organization_id = $1 and athlete_id = $2', [GYM, athlete]),
  outcomes: await sql(`select * from pilot.improvement_drafts where draft_id = $1::uuid and row_kind = 'outcome'`, [draftId]),
  audit: await sql(`select * from pilot.audit_events where entity_type = 'improvement_draft' and entity_id = $1 and event_type = 'update'`, [draftId]),
  // The log names a recommendation or a decision by its id; one that was undone has none, so these are read by what they say.
  log: await sql(`select entity_type, action, actor_account_id, actor_role from pilot.shadow_audit_entries e where organization_id = $1 and (
      entity_id in (select recommendation_id::text from pilot.shadow_recommendations where athlete_id = $2 union all select decision_id::text from pilot.shadow_decisions where athlete_id = $2)
      or not exists (select 1 from pilot.shadow_recommendations where recommendation_id::text = e.entity_id union all select 1 from pilot.shadow_decisions where decision_id::text = e.entity_id))`, [GYM, athlete]),
});
const NOTHING = { recommendations: [], decisions: [], outcomes: [], audit: [], log: [] };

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
/** The answer, or 'waits' when there is none after a second and a half: a lock that is waited for takes two. */
const atOnce = <T,>(run: Promise<T>): Promise<T | 'waits'> => Promise.race([run, new Promise<'waits'>((resolve) => { setTimeout(() => resolve('waits'), 1_500).unref(); })]);
const ON_THE_DRAFT = '%from pilot.improvement_drafts%for update%';
/** Runs `change` in a transaction left open, sends the acceptance, and ends the transaction once the acceptance waits for it, after a `look` at what it holds by then. */
async function changedMeanwhile(waitsOn: string, change: (on: Db) => Promise<unknown>, run: () => Promise<AcceptAnswer>, look?: () => Promise<void>): Promise<Answer> {
  const other = await connect();
  try {
    await other.query('begin');
    await change(other);
    const accepting = answer(run());
    await waiting(waitsOn);
    await look?.();
    await other.query('commit');
    return await accepting;
  } finally {
    await other.end();
  }
}

/** Sends the acceptance while `change` is under way: it is told to try again at once, and writes nothing. */
async function tryAgainDuring(athlete: string, list: Pick<List, 'id'>, change: (on: Db) => Promise<unknown>, run: () => Promise<AcceptAnswer>): Promise<void> {
  const other = await connect();
  try {
    await other.query('begin');
    await change(other);
    expect(await atOnce(answer(run()))).toEqual(TRY_AGAIN);
    await other.query('commit');
  } finally {
    await other.end();
  }
  expect(await written(athlete, list.id)).toEqual(NOTHING);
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
    await sql(`insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model) values ($1, 'conditioning', 'Conditioning', 'non_contact', 'none')`, [org]);
  }
  for (const [account, role, org] of [[COACH, 'coach', GYM], [ADMIN, 'organization_admin', GYM], [LEAVING, 'coach', GYM], [OTHER_COACH, 'coach', OTHER_GYM], [PARENT, 'parent', GYM]]) {
    await sql(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    if (role !== 'parent') await sql('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [account, org, role]);
  }
  await sql(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture key', $3, $4)`, [GYM, KEY, CODE, COACH]);
  await addAthlete(ADULT);
  await addDrill('jab');
  await addDrill('hook');
  await addWorkout('t-pads', [['jab', 'A'], ['hook', 'B']]);
  await addWorkout('t-words', [['jab', 'A'], 'Skip rope']);
  // Not on this target's lists: another skill.
  await addDrill('feint', { skill: 'SK-AC-02' });
  await addWorkout('t-other', [['feint', 'A']]);
  await addDrill('theirs', { org: OTHER_GYM, skill: 'SK-AC-02' });
  await addDrill(HIDDEN_DRILL);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pilotDb = await import('./db');
  drafts = await import('./improvementDrafts');
  limitsLoader = await import('./improvementLimitsLoader');
  outcomes = await import('./improvementOutcomes');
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


describe('what an acceptance stores', () => {
  // The signed-in role says coach, the seat says organization admin: what is stored is the seat's.
  test('a drill of the list: the recommendation, the decision on it, the coach\'s record, the outcome and one audit row', async () => {
    const athlete = await addAthlete('ath-ac-store');
    await addGymDrill('g-jab', 'jab');
    const list = await listFor(athlete);
    const sent = request(list);
    const answered = await outcomes.acceptImprovementOption(actor(ADMIN, GYM, 'coach'), sent);
    const [{ day }] = await sql(`select pilot.improvement_drafts_gym_day(created_at)::text as day from pilot.improvement_drafts where draft_id = $1::uuid and row_kind = 'outcome'`, [list.id]);
    const stored = await written(athlete, list.id);
    const [[recommendation], [decision], [outcome], [audit]] = [stored.recommendations, stored.decisions, stored.outcomes, stored.audit];
    expect([stored.recommendations.length, stored.decisions.length, stored.outcomes.length, stored.audit.length]).toEqual([1, 1, 1, 1]);
    expect(answered).toEqual({
      kind: 'accepted', created: true, acceptanceId: outcome.row_id, draftId: list.id, decisionId: decision.decision_id, reason: null, acceptedOn: day,
      option: { kind: 'drill', lineage: 'jab', version: 1, demandLevel: 'B', contactLevel: 'conditioned', fromFullList: false },
      standing: {
        drills: [{ lineage: 'jab', version: 1, gym: 'runs_this_version', needsCue: false }],
        limits: { key: JSON.stringify(['drill', 'jab', 1, 'B']), kind: 'drill', contactLevel: 'conditioned', status: 'clear', pastLimits: [], notOrdered: [], toConfirm: [] },
      },
    });
    expect(recommendation).toEqual(expect.objectContaining({ status: 'accepted', recommendation_text: sent.recommendationText, expected_outcome: sent.expectedOutcome,
      created_by_account_id: ADMIN, decided_by_account_id: ADMIN }));
    expect(decision).toEqual(expect.objectContaining({ recommendation_id: recommendation.recommendation_id, decision_text: sent.recommendationText, expected_outcome: sent.expectedOutcome,
      decided_by_account_id: ADMIN, decided_by_role: 'organization_admin' }));
    expect(outcome).toEqual(expect.objectContaining({
      athlete_id: athlete, created_by_account_id: ADMIN, request_key: sent.requestKey, limit_rows: list.rows, outcome: 'accepted', option_kind: 'drill', option_lineage: 'jab',
      option_version: 1, option_demand_level: 'B', option_contact_level: 'conditioned', option_from_full_list: false, closed_as: null, reason: null, confirmations: [],
      without_7_day_number: null, decision_id: decision.decision_id,
    }));
    // No decision, recommendation, limit or athlete, and no key (REVIEW 8299813540, point 1).
    expect(audit).toEqual(expect.objectContaining({ actor_account_id: ADMIN, actor_role: 'organization_admin', organization_id: GYM, details: { outcome: 'accepted', option_kind: 'drill' } }));
    const kept = JSON.stringify(audit);
    for (const text of [athlete, decision.decision_id, recommendation.recommendation_id, outcome.row_id, sent.requestKey]) expect(kept).not.toContain(text);
    expect(stored.log.map((entry) => `${entry.entity_type} ${entry.action}`).sort()).toEqual(['decision recorded', 'recommendation created_provisional', 'recommendation decided_accepted']);
    expect(stored.log.map((entry) => `${entry.actor_account_id} ${entry.actor_role}`)).toEqual(Array(3).fill(`${ADMIN} organization_admin`));
  });

  test.each(['done_it_before', 'fits_what_we_work_on', 'right_level_now'] as const)('accepted with the reason %s: its code is on the row and in the answer, and nowhere else', async (reason) => {
    const athlete = await addAthlete(`ath-ac-why-${reason.length}`);
    const list = await listFor(athlete);
    const sent = request(list, { reason });
    const first = await outcomes.acceptImprovementOption(coach, sent);
    expect(first).toEqual(expect.objectContaining({ kind: 'accepted', created: true, reason }));
    const stored = await written(athlete, list.id);
    expect(stored.outcomes).toEqual([expect.objectContaining({ outcome: 'accepted', reason })]);
    expect(stored.audit.map((row) => row.details)).toEqual([{ outcome: 'accepted', option_kind: 'drill' }]);
    expect(await tablesNaming(reason)).toEqual(['improvement_drafts']);
    // The same request with another reason, or none, gets the first one back.
    for (const other of ['done_it_before', 'right_level_now', null, undefined] as const) {
      expect(await outcomes.acceptImprovementOption(coach, { ...sent, reason: other })).toEqual({ ...first, created: false, standing: null });
    }
    expect((await written(athlete, list.id)).outcomes).toEqual(stored.outcomes);
  });

  test('a drill of the library that the list does not hold is accepted as from the full list, with how the gym stands to it', async () => {
    const list = await listFor(ADULT);
    expect(await accept(list, { option: drillAt('feint', 'C') })).toEqual(expect.objectContaining({
      kind: 'accepted', option: { kind: 'drill', lineage: 'feint', version: 1, demandLevel: 'C', contactLevel: 'controlled_sparring', fromFullList: true },
      standing: expect.objectContaining({ drills: [{ lineage: 'feint', version: 1, gym: 'not_in_gym_drills_yet', needsCue: true }] }),
    }));
    expect((await written(ADULT, list.id)).outcomes).toEqual([expect.objectContaining({ option_from_full_list: true })]);
  });

  test('a workout of the list is accepted at the highest level of its steps, with each of its drills', async () => {
    const athlete = await addAthlete('ath-ac-workout');
    const list = await listFor(athlete);
    list.find('workout', 't-pads');
    expect(await accept(list, { option: workout('t-pads') })).toEqual(expect.objectContaining({
      kind: 'accepted', option: { kind: 'workout', lineage: 't-pads', version: 1, demandLevel: null, contactLevel: 'conditioned', fromFullList: false },
      standing: expect.objectContaining({ drills: expect.arrayContaining([expect.objectContaining({ lineage: 'jab' }), expect.objectContaining({ lineage: 'hook', gym: 'not_in_gym_drills_yet' })]) }),
    }));
    expect((await written(athlete, list.id)).audit).toEqual([expect.objectContaining({ details: { outcome: 'accepted', option_kind: 'workout' } })]);
  });

  test('the level stored is the highest of the three: the drill\'s own, its level\'s, and the one stored on a workout\'s step', async () => {
    const athlete = await addAthlete('ath-ac-highest');
    await addDrill('own-high', { contact: 'controlled_sparring', levels: [['A', 'none'], ['B', 'conditioned']] });
    await addDrill('low', { contact: 'none', levels: [['A', 'none'], ['B', 'light_technical']] });
    await addWorkout('t-own-high', [['low', 'B'], ['own-high', 'A']]);
    await addWorkout('t-step-high', [['low', 'A', 'conditioned'], ['low', 'B']]);
    await addWorkout('t-level-high', [['low', 'B'], ['low', 'A']]);
    // No level picked for the step: it can be given at any the drill has, so the highest of them counts.
    await addWorkout('t-no-level', [['low', null]]);
    for (const [option, level] of [
      [drillAt('own-high', 'A'), 'controlled_sparring'], [drillAt('low', 'B'), 'light_technical'],
      [workout('t-own-high'), 'controlled_sparring'], [workout('t-step-high'), 'conditioned'], [workout('t-level-high'), 'light_technical'],
      [workout('t-no-level'), 'light_technical'],
    ] as const) {
      const list = await listFor(athlete);
      expect([option.lineage, await accept(list, { option })]).toEqual([option.lineage, expect.objectContaining({ kind: 'accepted', option: expect.objectContaining({ contactLevel: level }) })]);
      expect((await written(athlete, list.id)).outcomes).toEqual([expect.objectContaining({ option_contact_level: level })]);
    }
  });

  test('another gym that holds the same drill ids changes nothing here', async () => {
    const athlete = await addAthlete('ath-ac-two-gyms');
    await addDrill('both-gyms', { contact: 'none', levels: [['A', 'none']], skill: 'SK-AC-02' });
    await addDrill('both-gyms', { org: OTHER_GYM, contact: 'open_sparring', levels: [['A', 'open_sparring']], skill: 'SK-AC-02', cue: 'Theirs' });
    await addDrill('both-gyms', { org: OTHER_GYM, version: 2, skill: 'SK-AC-02' });
    await addGymDrill('g-both-gyms-theirs', 'both-gyms', true, OTHER_GYM);
    expect(await accept(await listFor(athlete), { option: drillAt('both-gyms', 'A') })).toEqual(expect.objectContaining({
      option: expect.objectContaining({ version: 1, contactLevel: 'none' }), standing: expect.objectContaining({ drills: [{ lineage: 'both-gyms', version: 1, gym: 'not_in_gym_drills_yet', needsCue: true }] }) }));
  });

  // One fault in each thing it writes: what came before is undone.
  test.each([
    ['the recommendation', 'pilot.shadow_recommendations', 'insert'], ['the decision on it', 'pilot.shadow_recommendations', 'update'], ['the coach\'s record', 'pilot.shadow_decisions', 'insert'],
    ['the log', 'pilot.shadow_audit_entries', 'insert'], ['the outcome', 'pilot.improvement_drafts', 'insert'], ['the audit row', 'pilot.audit_events', 'insert'],
  ])('a fault in %s leaves nothing behind', async (_name, table, on) => {
    const athlete = `ath-ac-fault-${table.split('.')[1]}-${on}`;
    await addAthlete(athlete);
    const list = await listFor(athlete);
    await sql(`create or replace function pilot.fixture_fault() returns trigger language plpgsql as $f$ begin raise exception 'fixture fault'; end $f$`);
    await sql(`create trigger zz_fixture_fault before ${on} on ${table} for each row execute function pilot.fixture_fault()`);
    try {
      expect(await answer(accept(list))).toEqual({ refused: { status: undefined, code: 'P0001', message: 'fixture fault' } });
    } finally {
      await sql(`drop trigger zz_fixture_fault on ${table}`);
    }
    expect(await written(athlete, list.id)).toEqual(NOTHING);
    expect(await accept(list)).toEqual(ACCEPTED.value);
  });

  test('asks for no second connection while it holds one: it accepts on the last one the app has', async () => {
    const list = await listFor(await addAthlete('ath-ac-last'));
    const sent = request(list, { option: workout('t-pads') });
    let giveBack: () => void = () => {};
    const held = new Promise<void>((resolve) => { giveBack = resolve; });
    const holders: Promise<void>[] = [];
    // db.ts gives the app ten; the close's suite checks that number.
    for (let n = 0; n < 9; n += 1) await new Promise<void>((taken, failed) => { holders.push(pilotDb.withTransaction(async () => { taken(); await held; }).catch(failed)); });
    const accepting = answer(outcomes.acceptImprovementOption(coach, sent));
    try {
      expect(await Promise.race([accepting, new Promise((resolve) => { setTimeout(() => resolve('waits for a second connection'), 8_000).unref(); })])).toEqual(ACCEPTED);
    } finally {
      giveBack();
      await Promise.all([...holders, accepting]);
    }
    // The short wait for a lock was for this acceptance only: no connection goes back to the app with it.
    const waits = await Promise.all(Array.from({ length: 10 }, () => pilotDb.withTransaction(async (client) => (await client.query('show lock_timeout')).rows[0].lock_timeout)));
    expect(waits).toEqual(Array(10).fill('0'));
  });
});

describe('who may accept, and what', () => {
  test('each person the read refuses gets the read\'s own answer, and nothing is written', async () => {
    const athlete = await addAthlete('ath-ac-who');
    const list = await listFor(athlete);
    for (const who of [actor(PARENT, GYM, 'parent'), actor(OTHER_COACH, OTHER_GYM, 'coach'), actor(OTHER_COACH, GYM, 'coach'), actor(COACH, GYM, 'board')]) {
      expect([who.accountId, await answer(accept(list, {}, who))]).toEqual([who.accountId, HIDDEN]);
    }
    expect(await answer(accept({ id: randomUUID(), rows: list.rows }))).toEqual(HIDDEN);
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  test.each<[string, Row, string]>([
    ['a reason of the other list', { reason: 'not_right_now' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason in words', { reason: 'Because' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason with a space after it', { reason: 'right_level_now ' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['a reason every object has', { reason: 'toString' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['an empty reason', { reason: '' }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['two reasons', { reason: ['right_level_now'] }, 'IMPROVEMENT_OUTCOME_REASON'],
    ['an athlete', { athleteId: ADULT }, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD'],
    ['a claim of where the option is from', { fromFullList: false }, 'IMPROVEMENT_OUTCOME_UNKNOWN_FIELD'],
    ['no option', { option: undefined }, 'IMPROVEMENT_OPTION_INVALID'],
    ['an option with a word more', { option: { ...drillAt('jab'), name: 'Jab' } }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a kind of option that is not one', { option: { ...drillAt('jab'), kind: 'nutrition' } }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a name with a character the database cannot hold', { option: drillAt('jab\u0000') }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a version that is not a number', { option: { ...drillAt('jab'), version: '1' } }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a level the app does not have', { option: { ...drillAt('jab'), demandLevel: 'D' } }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a workout at a level', { option: { ...workout('t-pads'), demandLevel: 'A' } }, 'IMPROVEMENT_OPTION_INVALID'],
    ['a drill at no level', { option: { ...drillAt('jab'), demandLevel: null } }, 'IMPROVEMENT_OPTION_HAS_NO_LEVEL'],
    ['no limits', { limitRows: undefined }, 'IMPROVEMENT_OPTION_LIMITS_INVALID'],
    ['a limit missing', { limitRows: { supervision: 'not_set' } }, 'IMPROVEMENT_OPTION_LIMITS_INVALID'],
    ['no list of answers', { confirmations: null }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['an answer the coach cannot give', { confirmations: [{ limit: 'supervision', answer: 'confirmed' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['an answer about a limit no option is compared with', { confirmations: [{ limit: 'weight_cut_max_percent_body_weight', answer: 'fits' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['an answer whose limit is in a list', { confirmations: [{ limit: ['supervision'], answer: 'does_not_fit' }, { limit: 'supervision', answer: 'fits' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['an answer whose limit is no text at all', { confirmations: [{ limit: { toString: 1, valueOf: 1 }, answer: 'fits' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['two answers about one limit', { confirmations: [{ limit: 'supervision', answer: 'fits' }, { limit: 'supervision', answer: 'does_not_fit' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['an answer with a word more', { confirmations: [{ limit: 'supervision', answer: 'fits', note: 'ok' }] }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['no word on the 7-day number', { withoutSevenDayNumber: undefined }, 'IMPROVEMENT_OPTION_CONFIRMATIONS_INVALID'],
    ['no text of what to work on', { recommendationText: '  ' }, 'IMPROVEMENT_OPTION_TEXT'],
    ['no text of what is expected', { expectedOutcome: undefined }, 'IMPROVEMENT_OPTION_TEXT'],
    ['a text longer than the app keeps', { recommendationText: 'x'.repeat(4001) }, 'IMPROVEMENT_OPTION_TEXT'],
    ['a longer text of what is expected than the app keeps', { expectedOutcome: 'x'.repeat(2001) }, 'IMPROVEMENT_OPTION_TEXT'],
    ['a text with a character the database cannot hold', { recommendationText: 'Jab\u0000' }, 'IMPROVEMENT_OPTION_TEXT'],
    ['an expected outcome with one', { expectedOutcome: 'Jab\u0000' }, 'IMPROVEMENT_OPTION_TEXT'],
    ['a key with a space', { requestKey: 'a key' }, 'IMPROVEMENT_DRAFT_REQUEST_KEY'],
  ])('a request with %s is refused, and nothing is written', async (_name, over, code) => {
    const list = { id: shared.id, rows: shared.rows };
    expect(await answer(accept(list, over as Partial<AcceptOptionRequest>))).toEqual(refused(400, code));
    expect((await written(SHARED, list.id)).outcomes).toEqual([]);
  });
  test.each([null, undefined, 'accept', 7, []])('a request that is %p is refused, to accept and to close', async (request) => {
    for (const run of [outcomes.acceptImprovementOption, outcomes.closeImprovementDraft]) {
      expect(await answer(run(coach, request as never) as never)).toEqual(refused(400, 'IMPROVEMENT_OUTCOME_REQUEST_INVALID'));
    }
  });
  const SHARED = 'ath-ac-shared';
  let shared: List;
  beforeAll(async () => {
    await addAthlete(SHARED);
    shared = await listFor(SHARED);
  });

  test.each<[string, AcceptOptionRequest['option']]>([
    ['a drill nobody has', drillAt('no-such-drill')], ['a version the drill does not have', drillAt('jab', 'B', 9)], ['another gym\'s drill', drillAt('theirs')],
    ['a hidden drill that the list does not hold', drillAt(HIDDEN_DRILL)], ['a workout nobody has', workout('no-such-workout')],
    ['a workout that is not on the list, which only the list offers', workout('t-other')],
  ])('%s is not found, and nothing is written', async (_name, option) => {
    expect(await answer(accept(shared, { option }))).toEqual(NOT_THERE);
    expect(await written(SHARED, shared.id)).toEqual(NOTHING);
  });

  test('a level the drill does not have is not found', async () => {
    await addDrill('two-levels', { skill: 'SK-AC-02', levels: [['A', 'none'], ['B', 'conditioned']] });
    expect(await answer(accept(shared, { option: drillAt('two-levels', 'C') }))).toEqual(NOT_THERE);
  });

  test('a workout with a step typed in words, whose level nobody recorded, is refused in its own words', async () => {
    shared.find('workout', 't-words');
    expect(await answer(accept(shared, { option: workout('t-words') }))).toEqual({ refused: { status: 409, code: 'IMPROVEMENT_OPTION_LEVEL_NOT_KNOWN',
      message: 'The contact level of this workout is not known, so it cannot be accepted here.' } });
    expect(await written(SHARED, shared.id)).toEqual(NOTHING);
  });
});

describe('the option as it is today', () => {
  // Its own target and skill would make a list of its own; the same skill keeps these drills on the usual list.
  const onList = async (athlete: string) => listFor(await addAthlete(athlete));

  test('a drill with a newer version since the list was made was replaced: refused, at either version', async () => {
    await addDrill('slip');
    const list = await onList('ath-ac-newer');
    await addDrill('slip', { version: 2 });
    expect(await answer(accept(list, { option: drillAt('slip', 'B', 1) }))).toEqual(REPLACED);
    expect(await answer(accept(list, { option: drillAt('slip', 'B', 2) }))).toEqual(ACCEPTED);
  });

  test('a drill withdrawn since the list was made was replaced: refused', async () => {
    await addDrill('withdrawn');
    const list = await onList('ath-ac-withdrawn');
    await sql(`update pilot.drill_library set active = false where organization_id = $1 and drill_id = 'withdrawn'`, [GYM]);
    expect(await answer(accept(list, { option: drillAt('withdrawn') }))).toEqual(REPLACED);
    // And one that was never on the list is not offered from the library.
    expect(await answer(accept(await onList('ath-ac-withdrawn-2'), { option: drillAt('withdrawn') }))).toEqual(NOT_THERE);
  });

  test('from the full list, only the version the library has now', async () => {
    await addDrill('parry', { skill: 'SK-AC-02' });
    await addDrill('parry', { skill: 'SK-AC-02', version: 2 });
    const list = await onList('ath-ac-full-old');
    expect(await answer(accept(list, { option: drillAt('parry', 'B', 1) }))).toEqual(NOT_CURRENT);
    expect(await accept(list, { option: drillAt('parry', 'B', 2) })).toEqual(expect.objectContaining({ option: expect.objectContaining({ version: 2, fromFullList: true }) }));
  });

  // The list holds an older version when the athlete's earlier work was on it: it keeps what it showed as the current one.
  const withOption = async (list: List, identity: AcceptOptionRequest['option'], currentVersion: number | null): Promise<List> => {
    const id = randomUUID();
    await sql(
      `insert into pilot.improvement_drafts (organization_id, row_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, limit_rows, target_kind, behaviour_key,
         algorithm_version, ordering, list)
       select organization_id, $2::uuid, $2::uuid, 'asked', athlete_id, created_by_account_id, $2, limit_rows, target_kind, behaviour_key, algorithm_version, ordering,
              jsonb_set(list, '{options}', list->'options' || $3::jsonb) from pilot.improvement_drafts where row_id = $1::uuid`,
      [list.id, id, JSON.stringify([{ key: JSON.stringify([identity.kind, identity.lineage, identity.version, identity.demandLevel]), identity, currentVersion, workout: null, limits: { pastLimits: [] } }])]);
    return { ...list, id };
  };

  test('an older version that the list showed beside the current one is accepted, and refused once that one is replaced too', async () => {
    await addDrill('weave', { skill: 'SK-AC-02' });
    await addDrill('weave', { skill: 'SK-AC-02', version: 2 });
    const list = await onList('ath-ac-older');
    const [first, second] = [await withOption(list, drillAt('weave', 'B', 1), 2), await withOption(list, drillAt('weave', 'B', 1), 2)];
    expect(await accept(first, { option: drillAt('weave', 'B', 1) })).toEqual(expect.objectContaining({
      option: expect.objectContaining({ version: 1, fromFullList: false }), standing: expect.objectContaining({ drills: [expect.objectContaining({ gym: 'cannot_be_picked' })] }) }));
    await addDrill('weave', { skill: 'SK-AC-02', version: 3 });
    expect(await answer(accept(second, { option: drillAt('weave', 'B', 1) }))).toEqual(REPLACED);
  });

  // REVIEW 8299813540, point 4: a list stores no current version for a hidden drill, though the library still has one.
  test('a hidden drill that the list holds from earlier work is accepted: it has no current version, there or here', async () => {
    const list = await withOption(await onList('ath-ac-hidden'), drillAt(HIDDEN_DRILL), null);
    expect(await accept(list, { option: drillAt(HIDDEN_DRILL) })).toEqual(expect.objectContaining({ kind: 'accepted', option: expect.objectContaining({ lineage: HIDDEN_DRILL, fromFullList: false }),
      standing: expect.objectContaining({ drills: [expect.objectContaining({ gym: 'cannot_be_picked' })] }) }));
  });

  test.each<[string, string, () => Promise<unknown>]>([
    ['a newer version of the workout', 'newer', () => addWorkout('t-newer', [['jab', 'A']], 2)],
    ['a newer version of a drill in it', 'step', () => addDrill('step-step', { version: 2, skill: CODE })],
  ])('a workout with %s was replaced: refused', async (_name, which, change) => {
    await addDrill(`step-${which}`);
    await addWorkout(`t-${which}`, [['jab', 'A'], [`step-${which}`, 'B']]);
    const list = await onList(`ath-ac-workout-${which}`);
    list.find('workout', `t-${which}`);
    await change();
    expect(await answer(accept(list, { option: workout(`t-${which}`) }))).toEqual(REPLACED);
    expect(await written(`ath-ac-workout-${which}`, list.id)).toEqual(NOTHING);
  });

  test.each<[string, () => Promise<unknown>, string, boolean]>([
    ['runs this version', () => addGymDrill('g-st-this', 'st-this'), 'runs_this_version', false],
    ['retired it', () => addGymDrill('g-st-retired', 'st-retired', false), 'retired_by_gym', true],
    ['runs another version', async () => { await addGymDrill('g-st-other', 'st-other'); await addDrill('st-other', { version: 2, skill: 'SK-AC-02' }); }, 'runs_another_version', true],
  ])('a gym that %s: accepted, and the answer says so', async (_name, arrange, gym, needsCue) => {
    const lineage = gym === 'runs_this_version' ? 'st-this' : gym === 'retired_by_gym' ? 'st-retired' : 'st-other';
    await addDrill(lineage, { skill: 'SK-AC-02' });
    await arrange();
    const version = lineage === 'st-other' ? 2 : 1;
    expect(await accept(await onList(`ath-ac-${lineage}`), { option: drillAt(lineage, 'B', version) })).toEqual(expect.objectContaining({
      standing: expect.objectContaining({ drills: [{ lineage, version, gym, needsCue }] }) }));
  });

  test.each<[string, string, { discipline?: string; cue?: string }]>([['a cue in the library', 'cue-lib', { cue: 'Hands home' }], ['conditioning work', 'cue-cond', { discipline: 'conditioning' }]])(
    'a drill the gym does not hold, %s: no cue is needed', async (_name, lineage, over) => {
      await addDrill(lineage, { skill: 'SK-AC-02', ...over });
      expect(await accept(await listFor(await addAthlete(`ath-ac-${lineage}`)), { option: drillAt(lineage) })).toEqual(expect.objectContaining({
        standing: expect.objectContaining({ drills: [{ lineage, version: 1, gym: 'not_in_gym_drills_yet', needsCue: false }] }) }));
    });
});

describe('the limits, read again', () => {
  const asks = (over: Row) => ({ value: { kind: 'to_confirm', limitRows: expect.anything(), changed: [], pastLimits: [], toAnswer: [], noSevenDayNumber: false, ...over } });

  test('a minor: heat and supervision are asked for, nothing is written, and the same request with the answers accepts', async () => {
    const athlete = 'ath-ac-minor';
    const rows = await addMinor(athlete);
    const list = await listFor(athlete);
    expect(list.rows).toEqual(rows);
    const sent = request(list);
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: rows, toAnswer: ['heat_exposure_minutes_per_session', 'supervision'] }));
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, confirmations: [FITS[0]] }))).toEqual(asks({ limitRows: rows, toAnswer: ['supervision'] }));
    expect(await written(athlete, list.id)).toEqual(NOTHING);
    // "Does not fit" refuses nothing: it is kept as the coach's answer, and the option is past that limit (OD-2026-10-10-004, ruling 2).
    const confirmations = [FITS[0], { limit: 'supervision', answer: 'does_not_fit' }] as AcceptOptionRequest['confirmations'];
    expect(await outcomes.acceptImprovementOption(coach, { ...sent, confirmations })).toEqual(expect.objectContaining({
      kind: 'accepted', standing: expect.objectContaining({ limits: expect.objectContaining({ status: 'past_limit', pastLimits: [{ limit: 'supervision', limitId: rows.supervision, answer: 'does_not_fit' }] }) }) }));
    expect((await written(athlete, list.id)).outcomes).toEqual([expect.objectContaining({ confirmations, limit_rows: rows, without_7_day_number: null })]);
  });

  test('an adult with a heat limit is not held up by it, and an answer about it is kept', async () => {
    const athlete = await addAthlete('ath-ac-adult-heat');
    await setHeat(athlete, 20);
    expect(await answer(accept(await listFor(athlete)))).toEqual(ACCEPTED);
    const list = await listFor(athlete);
    expect(await answer(accept(list, { confirmations: [...FITS, { limit: 'highest_allowed_stage', answer: 'confirmed' }] }))).toEqual(ACCEPTED);
    // Supervision is not set, so an answer about it was about nothing. So is one about a contact limit it does not pass.
    expect((await written(athlete, list.id)).outcomes).toEqual([expect.objectContaining({ confirmations: [FITS[0]] })]);
  });

  test('a limit changed since the list was made comes back by name, and an answer about the old one does not count', async () => {
    const athlete = 'ath-ac-changed';
    const rows = await addMinor(athlete);
    const list = await listFor(athlete);
    const heat = await setHeat(athlete, 10);
    const sent = request(list, { confirmations: FITS });
    const today = { ...rows, heat_exposure_minutes_per_session: heat };
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: today, changed: ['heat_exposure_minutes_per_session'], toAnswer: ['heat_exposure_minutes_per_session'] }));
    expect(await written(athlete, list.id)).toEqual(NOTHING);
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, limitRows: today }))).toEqual(ACCEPTED);
    expect((await written(athlete, list.id)).outcomes).toEqual([expect.objectContaining({ limit_rows: today })]);
  });

  // The two contact limits are one row, so one that is set again brings both.
  test.each<[string, LimitName[], (athlete: string) => Promise<string>]>([
    ['heat', ['heat_exposure_minutes_per_session'], (athlete) => setHeat(athlete, 10)],
    ['weight cut', ['weight_cut_max_percent_body_weight'], (athlete) => setLimit(athlete, 'weight_cut_max_percent_body_weight', 1, null, 'percent_body_weight')],
    ['supervision', ['supervision'], (athlete) => setLimit(athlete, 'supervision', null, 'Other made-up words', 'text')],
    ['the contact limits', ['highest_allowed_stage', 'max_hard_open_sessions_per_7_days'], (athlete) => setCap(athlete, 'open_sparring', 4)],
  ])('each limit set again since comes back by name: %s', async (what, names, again) => {
    const athlete = `ath-ac-again-${what.replaceAll(' ', '-')}`;
    const rows = await addMinor(athlete, 'open_sparring', 3);
    const list = await listFor(athlete);
    const row = await again(athlete);
    const answered = await answer(accept(list, { confirmations: FITS }));
    expect(answered).toEqual({ value: expect.objectContaining({ kind: 'to_confirm', limitRows: { ...rows, ...Object.fromEntries(names.map((name) => [name, row])) } }) });
    expect([...(answered.value as unknown as { changed: LimitName[] }).changed].sort()).toEqual([...names].sort());
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  test('a limit set since, on an adult who had none, comes back by name', async () => {
    const athlete = await addAthlete('ath-ac-set-since');
    const list = await listFor(athlete);
    const cap = await setCap(athlete, 'open_sparring', null);
    expect(await answer(accept(list))).toEqual(asks({ limitRows: { ...list.rows, highest_allowed_stage: cap }, changed: ['highest_allowed_stage'] }));
  });

  // REVIEW 8299813540, point 2: named before the save, not after it.
  test('past a contact limit: what the list showed needs no answer, and what it did not show comes back first', async () => {
    const athlete = await addAthlete('ath-ac-past');
    const cap = await setCap(athlete, 'light_technical', null);
    const [list, other] = [await listFor(athlete), await listFor(athlete)];
    expect(list.find('drill', 'jab', 'C').limits.pastLimits.map((past) => past.limit)).toEqual(['highest_allowed_stage']);
    const past = { limit: 'highest_allowed_stage', limitId: cap, highestAllowedStage: 'light_technical', optionLevel: 'controlled_sparring' };
    expect(await accept(list, { option: drillAt('jab', 'C') })).toEqual(expect.objectContaining({
      kind: 'accepted', standing: expect.objectContaining({ limits: expect.objectContaining({ status: 'past_limit', pastLimits: [past] }) }) }));
    // From the full list, which shows no limits.
    const sent = request(other, { option: drillAt('feint', 'C') });
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: list.rows, pastLimits: [past] }));
    expect((await written(athlete, other.id)).outcomes).toEqual([]);
    const confirmations = [{ limit: 'highest_allowed_stage', answer: 'confirmed' }] as AcceptOptionRequest['confirmations'];
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, confirmations }))).toEqual(ACCEPTED);
    expect((await written(athlete, other.id)).outcomes).toEqual([expect.objectContaining({ confirmations, option_from_full_list: true })]);
  });

  test('a hard day logged since the list was made puts the option past the 7-day number: it comes back, with no limit changed', async () => {
    const athlete = await addAthlete('ath-ac-hard-day');
    const cap = await setCap(athlete, 'open_sparring', 1);
    const list = await listFor(athlete);
    expect(list.find('drill', 'jab', 'C').limits.pastLimits).toEqual([]);
    await addHardDay(athlete);
    const sent = request(list, { option: drillAt('jab', 'C') });
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: list.rows, pastLimits: [{ limit: 'max_hard_open_sessions_per_7_days', limitId: cap, most: 1 }] }));
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, confirmations: [{ limit: 'max_hard_open_sessions_per_7_days', answer: 'confirmed' }] }))).toEqual(ACCEPTED);
  });

  test('an option past a limit that changed to another one it is past too: the coach is asked again', async () => {
    const athlete = await addAthlete('ath-ac-past-again');
    await setCap(athlete, 'conditioned', null);
    const list = await listFor(athlete);
    const cap = await setCap(athlete, 'light_technical', null);
    const today = { ...list.rows, highest_allowed_stage: cap };
    const sent = request(list, { option: drillAt('jab', 'C'), confirmations: [{ limit: 'highest_allowed_stage', answer: 'confirmed' }] });
    const past = [{ limit: 'highest_allowed_stage', limitId: cap, highestAllowedStage: 'light_technical', optionLevel: 'controlled_sparring' }];
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: today, changed: ['highest_allowed_stage'], pastLimits: past }));
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, limitRows: today, confirmations: [] }))).toEqual(asks({ limitRows: today, pastLimits: past }));
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, limitRows: today }))).toEqual(ACCEPTED);
  });

  test('a minor, work at a sparring level and no 7-day number: the coach says they go on without one, and only then is that kept', async () => {
    const athlete = 'ath-ac-no-number';
    const rows = await addMinor(athlete);
    const list = await listFor(athlete);
    const sent = request(list, { option: drillAt('jab', 'C'), confirmations: FITS });
    expect(await answer(outcomes.acceptImprovementOption(coach, sent))).toEqual(asks({ limitRows: rows, noSevenDayNumber: true }));
    expect(await written(athlete, list.id)).toEqual(NOTHING);
    expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, withoutSevenDayNumber: true }))).toEqual(ACCEPTED);
    expect((await written(athlete, list.id)).outcomes).toEqual([expect.objectContaining({ without_7_day_number: true })]);
    // Below a sparring level the number is about nothing, so nothing is kept about it.
    const below = await listFor(athlete);
    expect(await answer(accept(below, { confirmations: FITS, withoutSevenDayNumber: true }))).toEqual(ACCEPTED);
    expect((await written(athlete, below.id)).outcomes).toEqual([expect.objectContaining({ without_7_day_number: null })]);
  });

  test('a minor whose limit was taken away since: the answer is what is missing, and nothing is written', async () => {
    const athlete = 'ath-ac-missing';
    await addMinor(athlete);
    const list = await listFor(athlete);
    await sql('delete from pilot.athlete_contact_caps where athlete_id = $1', [athlete]).catch(() => setCap(athlete, null, 3));
    expect(await answer(accept(list, { confirmations: FITS }))).toEqual({ value: { kind: 'stopped', stop: { kind: 'stopped', reason: 'limits_not_set', missing: ['highest_allowed_stage'], unreadable: [] } } });
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  test('a limit that could not be read: a minor is stopped; an adult\'s goes on only if the coach saw that it was not read', async () => {
    const [minor, adult] = ['ath-ac-unread-minor', await addAthlete('ath-ac-unread-adult')];
    await addMinor(minor);
    for (const athlete of [minor, adult]) {
      const list = await listFor(athlete);
      const read = limitsLoader.loadImprovementLimits;
      jest.spyOn(limitsLoader, 'loadImprovementLimits').mockImplementation(async (...args) => {
        const limits = await read(...args);
        return { ...limits, reading: limits.reading && { ...limits.reading, contactCap: 'unavailable' as const } };
      });
      const unread = { highest_allowed_stage: 'not_read', max_hard_open_sessions_per_7_days: 'not_read' };
      const sent = request(list, { confirmations: FITS });
      const first = await answer(outcomes.acceptImprovementOption(coach, sent));
      if (athlete === minor) {
        expect(first).toEqual({ value: { kind: 'stopped', stop: expect.objectContaining({ reason: 'limits_unavailable', unreadable: Object.keys(unread) }) } });
        expect(await written(minor, list.id)).toEqual(NOTHING);
      } else {
        expect(first).toEqual(asks({ limitRows: { ...list.rows, ...unread }, changed: Object.keys(unread) }));
        expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, limitRows: { ...list.rows, ...unread } as AcceptOptionRequest['limitRows'] }))).toEqual(ACCEPTED);
      }
      jest.restoreAllMocks();
    }
  });

  // A read that fails ends the transaction, and the loader goes on as if the limit were only unread: never saved, never answered as such.
  test.each([['a limit', 'pilot.athlete_contact_caps', null], ['the count of hard days', 'pilot.sparring_exposure', 2]] as const)(
    'a read of %s that fails in the database: try again, and nothing is written', async (_name, table, days) => {
      const athlete = await addAthlete(`ath-ac-failed-${days}`);
      await setCap(athlete, 'open_sparring', days);
      const list = await listFor(athlete);
      await sql(`alter table ${table} rename to fixture_away`);
      try {
        expect(await answer(accept(list, { option: drillAt('jab', 'C') }))).toEqual(NOT_READ);
      } finally {
        await sql(`alter table pilot.fixture_away rename to ${table.split('.')[1]}`);
      }
      expect(await written(athlete, list.id)).toEqual(NOTHING);
    });
});

describe('the locks of 7.2, in its order', () => {
  const ON = {
    library: '%from pilot.drill_library%for share%', workouts: '%from pilot.workout_templates%for share%', athlete: '%from pilot.athletes%for update%', restrictions: '%from pilot.medical_restrictions%for share%',
  };
  const restrict = (athlete: string) => sql(
    `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'other', 'none', current_date, current_date + 30, $3, 'coach')`, [GYM, athlete, COACH]);

  // Stopped at each lock in turn: what comes before it is held, what comes after it is free. Another order could deadlock with the writers of today.
  test('the library, the workout, the gym\'s drills, the athlete, the restrictions: one after the other, and the library in id order', async () => {
    const athlete = await addAthlete('ath-ac-lk-order');
    for (const lineage of ['lk-order-1', 'lk-order-2']) await addDrill(lineage);
    await addGymDrill('g-lk-order', 'lk-order-1');
    await addWorkout('t-lk-order', [['lk-order-2', 'A'], ['lk-order-1', 'A']]);
    await restrict(athlete);
    const LOCKS = {
      first: `pilot.drill_library where drill_id = 'lk-order-1'`, second: `pilot.drill_library where drill_id = 'lk-order-2'`, workout: `pilot.workout_templates where template_id = 't-lk-order'`,
      gym: `pilot.drills where drill_id = 'g-lk-order'`, athlete: `pilot.athletes where athlete_id = '${athlete}'`, restriction: `pilot.medical_restrictions where athlete_id = '${athlete}'`,
    };
    const ORDER = Object.keys(LOCKS) as Array<keyof typeof LOCKS>;
    for (const [at, waitsOn] of [['first', ON.library], ['second', ON.library], ['workout', ON.workouts], ['restriction', ON.restrictions]] as const) {
      const list = await listFor(athlete);
      const looker = await connect();
      const held: string[] = [];
      try {
        expect(await changedMeanwhile(waitsOn, (on) => sql(`select 1 from ${LOCKS[at]} for update`, [], on), () => accept(list, { option: workout('t-lk-order') }), async () => {
          for (const name of ORDER) {
            if (name !== at && (await answer(sql(`select 1 from ${LOCKS[name]} for update nowait`, [], looker) as never)).refused?.code === '55P03') held.push(name);
          }
        })).toEqual(ACCEPTED);
      } finally {
        await looker.end();
      }
      expect([at, held]).toEqual([at, ORDER.slice(0, ORDER.indexOf(at))]);
    }
    // The athlete is not waited for: today's assign holds them while it waits for a drill, which this would hold.
    const another = await addAthlete('ath-ac-lk-order-2');
    const list = await listFor(another);
    await tryAgainDuring(another, list, (on) => sql('select 1 from pilot.athletes where athlete_id = $1 for key share', [another], on), () => accept(list, { option: workout('t-lk-order') }));
  });

  // A change that was under way when the acceptance came is waited for, and then seen.
  test('a drill edited meanwhile was replaced', async () => {
    await addDrill('lk-edit');
    const list = await listFor(await addAthlete('ath-ac-lk-edit'));
    expect(await changedMeanwhile(ON.library, (on) => addDrill('lk-edit', { version: 2 }, on), () => accept(list, { option: drillAt('lk-edit') }))).toEqual(REPLACED);
    expect(await written('ath-ac-lk-edit', list.id)).toEqual(NOTHING);
  });

  test('a drill that comes into the library meanwhile was not locked: try again, and then it is accepted', async () => {
    const athlete = await addAthlete('ath-ac-lk-late');
    const list = await listFor(athlete);
    await restrict(athlete);
    expect(await changedMeanwhile(ON.restrictions, async (on) => {
      await sql('select 1 from pilot.medical_restrictions where athlete_id = $1 for update', [athlete], on);
      await addDrill('lk-late', {}, on);
    }, () => accept(list, { option: drillAt('lk-late') }))).toEqual(TRY_AGAIN);
    expect(await written(athlete, list.id)).toEqual(NOTHING);
    expect(await answer(accept(list, { option: drillAt('lk-late') }))).toEqual(ACCEPTED);
  });

  test('a workout edited meanwhile was replaced', async () => {
    await addWorkout('t-lk-edit', [['jab', 'A']]);
    const list = await listFor(await addAthlete('ath-ac-lk-workout'));
    expect(await changedMeanwhile(ON.workouts, (on) => addWorkout('t-lk-edit', [['jab', 'A']], 2, on), () => accept(list, { option: workout('t-lk-edit') }))).toEqual(REPLACED);
  });

  test('a gym drill that is being changed is not waited for: try again, and then the answer says what the gym did', async () => {
    await addDrill('lk-gym');
    await addGymDrill('g-lk-gym', 'lk-gym');
    const list = await listFor(await addAthlete('ath-ac-lk-gym'));
    const other = await connect();
    try {
      await other.query('begin');
      await other.query(`update pilot.drills set active = false where drill_id = 'g-lk-gym'`);
      expect(await atOnce(answer(accept(list, { option: drillAt('lk-gym') })))).toEqual(TRY_AGAIN);
      await other.query('commit');
    } finally {
      await other.end();
    }
    expect(await written('ath-ac-lk-gym', list.id)).toEqual(NOTHING);
    expect(await accept(list, { option: drillAt('lk-gym') })).toEqual(expect.objectContaining({
      kind: 'accepted', standing: expect.objectContaining({ drills: [expect.objectContaining({ gym: 'retired_by_gym' })] }) }));
  });

  // Today's workout issue moves the gym's drills to a newer version in the library's order, whatever their own ids are. It holds the first and wants the second.
  test('a workout issue that holds one gym drill and wants another is not held up by an acceptance', async () => {
    for (const [lineage, gym] of [['lk-issue-1', 'g-lk-issue-z'], ['lk-issue-2', 'g-lk-issue-a']]) {
      await addDrill(lineage);
      await addGymDrill(gym, lineage);
    }
    await addWorkout('t-lk-issue', [['lk-issue-1', 'A'], ['lk-issue-2', 'A']]);
    const list = await listFor(await addAthlete('ath-ac-lk-issue'));
    const issue = await connect();
    try {
      await issue.query('begin');
      await issue.query(`select 1 from pilot.drills where drill_id = 'g-lk-issue-z' for update`);
      // It would hold the other one while it waited, until the database ended one of the two.
      expect(await atOnce(answer(accept(list, { option: workout('t-lk-issue') })))).toEqual(TRY_AGAIN);
      expect(await answer(issue.query(`select 1 from pilot.drills where drill_id = 'g-lk-issue-a' for update`) as never)).toEqual({ value: expect.anything() });
      await issue.query('commit');
    } finally {
      await issue.end();
    }
    expect(await answer(accept(list, { option: workout('t-lk-issue') }))).toEqual(ACCEPTED);
  });

  test('a limit set meanwhile comes back by name', async () => {
    const athlete = await addAthlete('ath-ac-lk-limit');
    const list = await listFor(athlete);
    await tryAgainDuring(athlete, list, (on) => setCap(athlete, 'light_technical', null, on), () => accept(list));
    expect(await answer(accept(list)))
      .toEqual({ value: expect.objectContaining({ kind: 'to_confirm', changed: ['highest_allowed_stage'], pastLimits: [expect.objectContaining({ limit: 'highest_allowed_stage' })] }) });
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  test('a hard day logged meanwhile counts', async () => {
    const athlete = await addAthlete('ath-ac-lk-day');
    await setCap(athlete, 'open_sparring', 1);
    const list = await listFor(athlete);
    await tryAgainDuring(athlete, list, (on) => addHardDay(athlete, on), () => accept(list, { option: drillAt('jab', 'C') }));
    expect(await answer(accept(list, { option: drillAt('jab', 'C') })))
      .toEqual({ value: expect.objectContaining({ kind: 'to_confirm', changed: [], pastLimits: [expect.objectContaining({ limit: 'max_hard_open_sessions_per_7_days' })] }) });
  });

  // A restriction refuses nothing here (OD-2026-10-10-004): it is waited for, and the coach's record is made after it.
  test('a restriction changed meanwhile is waited for, and refuses nothing', async () => {
    const athlete = await addAthlete('ath-ac-lk-restriction');
    await restrict(athlete);
    const list = await listFor(athlete);
    expect(await changedMeanwhile(ON.restrictions, (on) => sql('update pilot.medical_restrictions set updated_at = now() where athlete_id = $1', [athlete], on), () => accept(list))).toEqual(ACCEPTED);
  });

  test('an athlete deleted meanwhile: try again, then not found, and nothing is written', async () => {
    const athlete = await addAthlete(`ath-ac-gone-${randomUUID()}`);
    const list = await listFor(athlete);
    await tryAgainDuring(athlete, list, (on) => sql('update pilot.athletes set deleted_at = now() where athlete_id = $1', [athlete], on), () => accept(list));
    expect(await answer(accept(list))).toEqual(HIDDEN);
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  // A direct delete takes the drafts first, so that one is waited for at the draft.
  test('an athlete who was being deleted for good: not found, and nothing is written', async () => {
    const athlete = await addAthlete(`ath-ac-gone-${randomUUID()}`);
    const list = await listFor(athlete);
    expect(await changedMeanwhile(ON_THE_DRAFT, (on) => sql('delete from pilot.athletes where athlete_id = $1', [athlete], on), () => accept(list))).toEqual(HIDDEN);
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  test('a seat that ends while the acceptance waits: not found, before any word on the option or the limits', async () => {
    await addDrill('lk-seat');
    const athlete = await addAthlete('ath-ac-lk-seat');
    const list = await listFor(athlete);
    expect(await changedMeanwhile(ON.library, async (on) => {
      await addDrill('lk-seat', { version: 2 }, on);
      await sql('update pilot.organization_memberships set active_flag = false where account_id = $1', [LEAVING], on);
    }, () => accept(list, { option: drillAt('lk-seat') }, actor(LEAVING, GYM, 'coach')))).toEqual(HIDDEN);
    await sql('update pilot.organization_memberships set active_flag = true where account_id = $1', [LEAVING]);
  });

  test('a wait of more than two seconds: try again, and nothing is written', async () => {
    const athlete = await addAthlete('ath-ac-lk-long');
    const list = await listFor(athlete);
    const other = await connect();
    try {
      await other.query('begin');
      await other.query(`select 1 from pilot.drill_library where drill_id = 'jab' for update`);
      expect(await answer(accept(list))).toEqual(TRY_AGAIN);
    } finally {
      await other.end();
    }
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });

  // And one that comes after the acceptance looked waits until it is stored. The acceptance is stopped at its first write.
  test('what it checked holds until it is stored: an edit, a limit, a hard day, a retired drill and a restriction all wait', async () => {
    const athlete = await addAthlete('ath-ac-lk-held');
    await addDrill('lk-held', { skill: 'SK-AC-02' });
    await addDrill('lk-held', { version: 2, skill: 'SK-AC-02' });
    await addGymDrill('g-lk-held', 'lk-held');
    await addDrill('lk-held-step');
    await addGymDrill('g-lk-held-step', 'lk-held-step');
    await addWorkout('t-lk-held', [['lk-held-step', 'A']]);
    await addWorkout('t-lk-held', [['lk-held-step', 'A']], 2);
    await restrict(athlete);
    const [list, other] = [await listFor(athlete), await listFor(athlete)];
    const held = async (change: Promise<unknown>) => answer(change as never).then((ended) => ended.refused?.code ?? 'did not wait');
    const CHANGES: Record<string, string> = {
      // The version on the list, the one the library has now, and the gym's own row of the drill.
      version: `update pilot.drill_library set superseded_at = now() where drill_id = 'lk-held'`, current: `update pilot.drill_library set superseded_at = now() where drill_id = 'lk-held-v2'`,
      gym: `update pilot.drills set active = false where drill_id = 'g-lk-held'`,
      step: `update pilot.drill_library set superseded_at = now() where drill_id = 'lk-held-step'`, stepGym: `update pilot.drills set active = false where drill_id = 'g-lk-held-step'`,
      workoutBefore: `update pilot.workout_templates set superseded_at = now() where template_id = 't-lk-held'`, workout: `update pilot.workout_templates set superseded_at = now() where template_id = 't-lk-held-v2'`,
      limit: `insert into pilot.athlete_contact_caps (organization_id, cap_id, athlete_id, highest_allowed_stage, note, set_by_account_id, set_by_role)
                values ('${GYM}', gen_random_uuid(), '${athlete}', 'none', '', '${COACH}', 'coach')`,
      birthday: `update pilot.athletes set dob = '2012-01-01' where athlete_id = '${athlete}'`,
      restriction: `update pilot.medical_restrictions set updated_at = now() where athlete_id = '${athlete}'`,
    };
    const ABOUT_ALL = ['limit', 'day', 'birthday', 'restriction'];
    for (const [of, option, waits] of [
      [list, drillAt('lk-held', 'B', 2), ['version', 'current', 'gym', ...ABOUT_ALL]], [other, workout('t-lk-held', 2), ['step', 'stepGym', 'workoutBefore', 'workout', ...ABOUT_ALL]],
    ] as const) {
      const [gate, editor] = [await connect(), await connect()];
      try {
        await gate.query('begin');
        await gate.query('lock table pilot.shadow_recommendations in share mode');
        const accepting = answer(accept(of, { option }));
        await waiting('%insert into pilot.shadow_recommendations%');
        await editor.query(`set lock_timeout = '150ms'`);
        const ended: Row = {};
        for (const name of waits) ended[name] = await held(name === 'day' ? addHardDay(athlete, editor) : sql(CHANGES[name], [], editor));
        expect(ended).toEqual(Object.fromEntries(waits.map((name) => [name, '55P03'])));
        await gate.query('commit');
        expect(await accepting).toEqual(ACCEPTED);
      } finally {
        await gate.end();
        await editor.end();
      }
    }
  });
});

describe('once', () => {
  const already = (words: string, outcomeId: unknown) => ({ refused: { status: 409, code: 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED', message: `${words} (${outcomeId}).` } });
  const ONE = 'An option on this list was already accepted';
  const CLOSED = 'This list was already closed: none of the options';
  const close = (list: List, requestKey = `close-${randomUUID()}`) => outcomes.closeImprovementDraft(coach, { draftId: list.id, requestKey, closedAs: 'none' });

  test('the same request again gets the first result, whatever has changed since; any other is a conflict that names it', async () => {
    await addDrill('once');
    const athlete = await addAthlete('ath-ac-once');
    const list = await listFor(athlete);
    const sent = request(list, { option: drillAt('once') });
    const first = await outcomes.acceptImprovementOption(coach, sent);
    if (first.kind !== 'accepted') throw new Error('not accepted');
    await addDrill('once', { version: 2 });
    await setCap(athlete, 'none', null);
    expect(await outcomes.acceptImprovementOption(coach, sent)).toEqual({ ...first, created: false, standing: null });
    for (const over of [{ requestKey: 'another-key' }, { option: drillAt('once', 'A') }, { option: drillAt('once', 'B', 2) }, { option: workout('t-pads') }]) {
      expect(await answer(outcomes.acceptImprovementOption(coach, { ...sent, ...over }))).toEqual(already(ONE, first.acceptanceId));
    }
    expect(await answer(close(list) as never)).toEqual(already(ONE, first.acceptanceId));
    expect(await answer(close(list, sent.requestKey) as never)).toEqual(already(ONE, first.acceptanceId));
    const stored = await written(athlete, list.id);
    expect([stored.recommendations.length, stored.decisions.length, stored.outcomes.length, stored.audit.length]).toEqual([1, 1, 1, 1]);
  });

  test('a closed list takes no acceptance, and a key used for another list is a conflict that names that one', async () => {
    const athlete = await addAthlete('ath-ac-closed');
    const [list, other] = [await listFor(athlete), await listFor(athlete)];
    const closed = await close(list);
    expect(await answer(accept(list))).toEqual(already(CLOSED, closed.outcomeId));
    const requestKey = `two-lists-${randomUUID()}`;
    await accept(other, { requestKey });
    const third = await listFor(athlete);
    expect(await answer(accept(third, { requestKey }))).toEqual({ refused: { status: 409, code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED', message: `This request was already used for another list of options (${other.id}).` } });
    expect((await written(athlete, third.id)).outcomes).toEqual([]);
  });

  test('two acceptances at once: with one key, one result; with two, the second names the first', async () => {
    const athlete = await addAthlete('ath-ac-two');
    for (const sameKey of [true, false]) {
      const list = await listFor(athlete);
      const before = await written(athlete, list.id);
      const sent = [request(list), request(list)];
      if (sameKey) sent[1].requestKey = sent[0].requestKey;
      const holder = await connect();
      await holder.query('begin');
      await holder.query('select 1 from pilot.improvement_drafts where row_id = $1::uuid for update', [list.id]);
      const both = Promise.all(sent.map((one) => answer(outcomes.acceptImprovementOption(coach, one))));
      await waiting(ON_THE_DRAFT, 2);
      await holder.query('commit');
      await holder.end();
      const ended = await both;
      const after = await written(athlete, list.id);
      expect([after.outcomes.length, after.decisions.length - before.decisions.length, after.recommendations.length - before.recommendations.length]).toEqual([1, 1, 1]);
      const second = ended.find((one) => !(one.value?.kind === 'accepted' && one.value.created));
      expect(second).toEqual(sameKey ? { value: expect.objectContaining({ kind: 'accepted', created: false, acceptanceId: after.outcomes[0].row_id }) } : already(ONE, after.outcomes[0].row_id));
    }
  });

  test('an acceptance and a close at once: one of them, and the other names it', async () => {
    const athlete = await addAthlete('ath-ac-or-close');
    const list = await listFor(athlete);
    const ended = await Promise.all([answer(accept(list)), answer(close(list) as never)]);
    const { outcomes: [stored], decisions } = await written(athlete, list.id);
    expect(ended.filter((one) => one.value)).toHaveLength(1);
    expect(ended.find((one) => one.refused)).toEqual(already(stored.outcome === 'accepted' ? ONE : CLOSED, stored.row_id));
    expect(decisions).toHaveLength(stored.outcome === 'accepted' ? 1 : 0);
  });

  test('one key for two lists at once: the second undoes its recommendation and decision, and names the first', async () => {
    const athlete = await addAthlete('ath-ac-one-key');
    const [list, other] = [await listFor(athlete), await listFor(await addAthlete('ath-ac-one-key-2'))];
    const requestKey = `one-key-${randomUUID()}`;
    const first = await connect();
    try {
      await first.query('begin');
      await first.query(
        `insert into pilot.improvement_drafts (organization_id, draft_id, row_kind, athlete_id, created_by_account_id, request_key, outcome, closed_as)
         values ($1, $2::uuid, 'outcome', 'ath-ac-one-key-2', $3, $4, 'closed', 'none')`, [GYM, other.id, COACH, requestKey]);
      const run = answer(accept(list, { requestKey }));
      await waiting('%insert into pilot.improvement_drafts%');
      await first.query('commit');
      expect(await run).toEqual({ refused: expect.objectContaining({ code: 'IMPROVEMENT_DRAFT_REQUEST_KEY_REUSED', message: `This request was already used for another list of options (${other.id}).` }) });
    } finally {
      await first.end();
    }
    expect(await written(athlete, list.id)).toEqual(NOTHING);
  });
});

describe('the final purge', () => {
  const COMPLETED = expect.objectContaining({ event: 'retention.cleanup.completed' });
  const accepted = async (athlete: string) => {
    const list = await listFor(athlete);
    const sent = request(list, { confirmations: FITS, option: drillAt('jab', 'B'), reason: 'right_level_now' });
    const value = await outcomes.acceptImprovementOption(coach, sent);
    if (value.kind !== 'accepted') throw new Error(JSON.stringify(value));
    return { list, sent, value };
  };

  test('an accepted list: no table names the athlete, and no id or time its audit row holds leads back to them', async () => {
    const athlete = 'ath-ac-purged';
    const rows = await addMinor(athlete);
    const { list, sent, value } = await accepted(athlete);
    // What the app keeps about a run and a limit already pairs these ids with the athlete (intervention-executions/route.ts, athleteMinorLimits.ts).
    for (const id of [value.decisionId, rows.supervision]) {
      await sql(`insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
                 values ('update', $1, 'coach', $2, 'fixture', $3, $4::jsonb)`, [COACH, GYM, id, JSON.stringify({ athlete_id: athlete })]);
    }
    expect((await written(athlete, list.id)).audit).toHaveLength(1);
    const [{ time }] = await sql(`select to_jsonb(created_at) #>> '{}' as time from pilot.improvement_drafts where row_id = $1::uuid`, [value.acceptanceId]);

    await deletedLongAgo(athlete);
    expect(await purge()).toEqual(COMPLETED);
    // The two rows above are the app's own, kept by its rule on audit rows (docs/DATA_RETENTION.md); nothing else names them.
    expect(await tablesNaming(athlete)).toEqual(['audit_events']);
    const naming = await sql(`select entity_type from pilot.audit_events a where to_jsonb(a)::text like $1`, [`%${athlete}%`]);
    expect(naming).toEqual([{ entity_type: 'fixture' }, { entity_type: 'fixture' }]);
    // The acceptance stays, under the draft's token, and so does the reason (docs/DATA_RETENTION.md).
    const kept = await sql(`select row_kind, reason, athlete_id, deidentified_at is not null as gone, decision_id, limit_rows, request_key from pilot.improvement_drafts where draft_id = $1::uuid`, [list.id]);
    expect(kept).toHaveLength(2);
    for (const row of kept) expect(row).toEqual(expect.objectContaining({ athlete_id: expect.stringMatching(/^anon_/), gone: true, decision_id: null, limit_rows: null, request_key: null }));
    expect(kept.map((row) => [row.row_kind, row.reason]).sort()).toEqual([['asked', null], ['outcome', 'right_level_now']]);
    // From what the draft, the outcome and the audit row hold, over any number of rows.
    expect(await leadsTo(athlete, [list.id, value.acceptanceId, time as string, sent.requestKey])).toEqual([]);
    // The search does find a way where there is one.
    expect(await leadsTo(athlete, [value.decisionId as string])).toEqual(['audit_events']);
  });

  test('the acceptance first, and the athlete is marked deleted while it is being stored: that waits, and the purge then takes the acceptance too', async () => {
    const athlete = await addAthlete('ath-ac-first');
    const list = await listFor(athlete);
    const [gate, deleter] = [await connect(), await connect()];
    try {
      await gate.query('begin');
      await gate.query('lock table pilot.shadow_recommendations in share mode');
      const accepting = answer(accept(list));
      await waiting('%insert into pilot.shadow_recommendations%');
      // Marked deleted as the app does it: that waits for the acceptance.
      const deleting = deletedLongAgo(athlete, deleter);
      await waiting('%update pilot.athletes set active_flag%');
      await gate.query('commit');
      expect(await accepting).toEqual(ACCEPTED);
      await deleting;
    } finally {
      await gate.end();
      await deleter.end();
    }
    expect(await purge()).toEqual(COMPLETED);
    expect(await tablesNaming(athlete)).toEqual([]);
  });

  test.each<[string, string, string | null]>([
    ['and completes', 'done', null], ['and is ended while the acceptance waits', 'ended', 'pg_cancel_backend'],
  ])('the purge first, with the draft in hand, %s: the acceptance finds nothing, and no table names the athlete once a purge completes', async (_name, which, end) => {
    const athlete = await addAthlete(`ath-ac-purge-${which}`);
    await sql(`insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
               values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation')`, [`gap-${athlete}`, GYM, athlete, COACH]);
    const list = await listFor(athlete);
    const holder = await connect();
    try {
      // The purge gives the draft its token, then deletes the athlete, which takes the gap: held here, it stops there.
      await holder.query('begin');
      await holder.query('select 1 from pilot.progression_gaps where gap_id = $1 for update', [`gap-${athlete}`]);
      const before = jest.spyOn(pilotDb, 'withTransaction').mockImplementationOnce(async (run) => {
        await deletedLongAgo(athlete);
        running = purge();
        await waiting('%delete from pilot.athletes%');
        return pilotDb.withTransaction(run);
      });
      let running: Promise<Row> | undefined;
      const accepting = answer(accept(list));
      await waiting(ON_THE_DRAFT);
      if (end) await sql(`select ${end}(pid) from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and query like '%delete from pilot.athletes%'`, [DB_NAME]);
      else await holder.query('commit');
      expect(await accepting).toEqual(HIDDEN);
      expect(before).toHaveBeenCalled();
      if (end) {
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
